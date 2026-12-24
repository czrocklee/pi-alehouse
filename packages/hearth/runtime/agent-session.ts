import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import type {
  AgentSession,
  AgentSessionEventListener,
  ExtensionFactory,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  modelStopError,
  type DrainWait,
  type ExecutionFacts,
  type Output,
  type RunExecutionIdentity,
} from "../core/contracts.ts";
import { discardNativePromise } from "../core/discard-async-result.ts";
import {
  SessionUnavailableError,
  type AgentSessionPort,
  type InputOrigin,
  type RunCallbacks,
} from "../core/ports.ts";
import { boundedOutput, OutputBuffer } from "../core/result-text.ts";
import { addToLedger, USAGE_COMPONENTS, type UsageLedger } from "../core/usage-ledger.ts";
import { COMPACTION_MODEL_PREFIX, attributeUsage } from "../../../src/shared/usage-attribution.mjs";
import { assertUnsubscribe, checkSync, observe } from "./callbacks.ts";
import { DiscardedSteering } from "./discarded-steering.ts";
import { InputOriginCapture } from "./input-origin.ts";

interface Ticket {
  prefix: string;
  valid(): boolean;
  passed: boolean;
}

/** Unlike a host assertion, a Run callback may return an incidental value. */
function callRunCallback(invoke: () => unknown): void {
  const result = invoke();
  if (result !== undefined && discardNativePromise(result))
    throw new Error("Run callbacks must be synchronous");
}

/** Diagnostics must not skip drain when an extension throws an opaque object. */
const printableFailure = (cause: unknown): unknown => {
  try {
    String(cause);
    return cause;
  } catch {
    return new Error("Unprintable failure", { cause });
  }
};

/** Bound only the stop request's wait for Pi's abort(), which itself waits
 * for idle. On timeout the Owner records stop uncertainty; execution and
 * disposal still need independent confirmation. */
export const STOP_ABORT_TIMEOUT_MS = 30_000;

/** Child Run gate, loaded LAST by the trusted child assembly.
 * The input hook is not atomic with queue mutation: the SDK awaits its result
 * before enqueueing. We drain every delivery, close early, and quarantine
 * crossings; the cooperative contract does not eliminate this race.
 */
export class ChildRunGate {
  readonly tickets = new Set<Ticket>();
  accepting = false;
  stopped = false;
  uncertain = false;
  toolsContinue = false;
  onTerminatingBatch?: (explicit: boolean) => void;
  private checkCurrent?: () => boolean;

  /** Bind once to the adapter for the assembled child; a replacement must get a new gate. */
  bindReadiness(checkCurrent: () => boolean): void {
    if (this.checkCurrent) throw new Error("RUN_GATE_ALREADY_BOUND");
    this.checkCurrent = checkCurrent;
  }

  private allows(): boolean {
    if (!this.accepting || this.stopped) return false;
    // A previous async SDK hook can outlive the binding. Check after it,
    // and refuse if that synchronous check sealed the gate itself.
    if (this.checkCurrent?.() === false) return false;
    return this.accepting && !this.stopped;
  }

  readonly extension: ExtensionFactory = (pi) => {
    // Child-only: warming can issue billed model calls outside the Run's turns
    // and assistant-message ledger, including while a resident Agent is idle.
    // The SDK reads this setting from globalSettings, so applyOverrides({
    // cacheWarming: "off" }) would not disable it. Stop at the public decision
    // hook instead, without changing the parent's persisted warming policy.
    pi.on("cache_warming_decision", () => ({ action: "stop" }));
    // Pi continues if any model-issued call did not terminate. Nested calls
    // have no vote, and persisted tool results omit terminate.
    let unwatch: (() => void) | undefined;
    const stopWatching = () => {
      unwatch?.();
      unwatch = undefined;
    };
    pi.on("tool_execution_end", (event) => {
      if (event.parentToolCallId !== undefined || this.toolsContinue) return;
      const result = event.result as { terminate?: unknown } | undefined;
      if (result?.terminate !== true) {
        this.toolsContinue = true;
        stopWatching();
        return;
      }
      // Joining turn_end makes Pi project the full branch. Only watch while
      // an earlier extension could be what keeps a terminating batch going.
      unwatch ??= pi.on("turn_end", (boundary) => {
        stopWatching();
        if (boundary.outcome === "completed")
          this.onTerminatingBatch?.(boundary.continue && boundary.context.canContinue);
      });
    });
    pi.on("input", (event) => {
      const ticket = [...this.tickets].find((t) => event.text.startsWith(t.prefix));
      if (!ticket || !this.accepting || this.stopped) return { action: "handled" };
      try {
        if (!ticket.valid() || !this.allows()) return { action: "handled" };
      } catch {
        // Pi can recover from a hook throw by passing through the input.
        // Never let a refusal send an untransformed ticket to the model.
        return { action: "handled" };
      }
      ticket.passed = true;
      return { action: "transform", text: event.text.slice(ticket.prefix.length) };
    });
    pi.on("tool_call", () => {
      try {
        if (this.allows()) return;
      } catch {
        // Pi's hook error recovery is not a tool refusal.
      }
      return {
        block: true,
        reason: "This task is no longer accepting tool calls; end your turn.",
      };
    });
  };
}

/** The production Pi SDK AgentSessionPort; SDK/module instances are injected. */
export class PiAgentSessionAdapter implements AgentSessionPort {
  private active = false;
  private task?: number;
  private unavailable?: SessionUnavailableError;
  private disposal?: ReturnType<AgentSessionPort["dispose"]>;
  private readonly deliveries = new Set<Promise<boolean>>();
  private readonly discarded: string[] = [];
  private readonly steering = new DiscardedSteering();
  private readonly origins?: InputOriginCapture;
  readonly session_id: string;
  constructor(
    private readonly options: {
      session: AgentSession;
      gate: ChildRunGate;
      readiness(): void;
      /** The owning assembly disposes the child and its binding after SDK execution exits. */
      dispose: AgentSessionPort["dispose"];
      /** Optional, read-only-to-execution message attribution for the supervision view. */
      observeInput?(message: object, origin: InputOrigin): void;
      outputChars?: number;
      /** Bound for the SDK abort in stop(); a timeout is reported, never awaited forever. */
      stopTimeoutMs?: number;
    },
  ) {
    this.session_id = options.session.sessionId;
    options.gate.bindReadiness(() => {
      try {
        this.assertReady();
        return true;
      } catch {
        return false;
      }
    });
    if (options.observeInput) {
      try {
        this.origins = new InputOriginCapture(options.session.agent, (message, origin) =>
          options.observeInput?.(message, origin),
        );
      } catch {
        // A missing/changed public Agent leaves labels neutral, not unusable.
      }
    }
  }

  private abortTracked(): void {
    // Resolve first: a synchronous throw from the SDK abort would otherwise
    // escape before the rejection handler below can mark the gate uncertain,
    // and the emitter swallows handler errors.
    const stopping = Promise.resolve()
      .then(() => this.options.session.abort())
      .then(
        () => false,
        () => {
          this.options.gate.uncertain = true;
          return false;
        },
      );
    this.deliveries.add(stopping);
    // Abort rejection already marks uncertainty above; observe settlement
    // without creating an unhandled rejection through a detached finally().
    void stopping.then(
      () => this.deliveries.delete(stopping),
      () => this.deliveries.delete(stopping),
    );
  }
  private assertReady(): void {
    if (this.unavailable) throw this.unavailable;
    try {
      checkSync(this.options.readiness(), "Readiness");
    } catch (cause) {
      this.unavailable = new SessionUnavailableError("readiness_failed", cause);
      this.options.gate.accepting = false;
      this.options.gate.stopped = true;
      if (this.active) this.abortTracked();
      throw this.unavailable;
    }
  }
  canInput(): boolean {
    try {
      return (
        !this.unavailable &&
        this.active &&
        this.options.gate.accepting &&
        !this.options.gate.stopped &&
        this.options.session.isStreaming
      );
    } catch (cause) {
      // A throwing SDK getter means the session state is unknowable; treat it
      // like a readiness failure rather than letting it escape into the core.
      // Deliberately no abort here, unlike run_callback_failed: this probe is
      // called synchronously from many call sites (acceptsInput, send
      // targeting), where a tracked abort could reenter; the sticky
      // unavailable + closed gate already makes the port fail closed.
      this.quarantine("can_input_failed", cause);
      return false;
    }
  }
  private clear(): void {
    this.discarded.push(...this.steering.clear(() => this.options.session.clearQueue()));
  }
  clearInputs(): string[] {
    if (this.disposal) throw new Error("SESSION_DISPOSING");
    if (this.active || this.deliveries.size || !this.options.session.isIdle)
      throw new Error("INPUT_DRAIN_NOT_FINISHED");
    this.clear();
    if (this.unavailable) throw this.unavailable;
    if (
      this.options.session.getSteeringMessages().length ||
      this.options.session.getFollowUpMessages().length
    )
      throw new Error("INPUT_QUEUE_NOT_EMPTY");
    if (this.options.gate.uncertain) throw new Error("INPUT_BOUNDARY_UNCERTAIN");
    return this.discarded.splice(0);
  }
  private async send(
    text: string,
    valid: () => boolean,
    steer: boolean,
    origin?: InputOrigin,
    literal = text,
  ): Promise<boolean> {
    const { session, gate } = this.options;
    if (!valid() || !gate.accepting || gate.stopped) return false;
    this.assertReady();
    const ticket: Ticket = {
      prefix: `[alehouse-input:${randomUUID()}]\n`,
      valid,
      passed: false,
    };
    const admitted = () => ticket.passed && gate.tickets.has(ticket);
    const steering = steer ? this.steering.capture({ wire: text, literal, admitted }) : undefined;
    gate.tickets.add(ticket);
    try {
      // prompt() traverses permission input and supplies the Run-owned ticket.
      // The SDK also routes direct steer()/followUp() through input handlers.
      const invoke = (started?: () => void) =>
        session.prompt(ticket.prefix + text, {
          expandPromptTemplates: false,
          source: "extension",
          ...(steer ? { streamingBehavior: "steer" as const } : {}),
          ...(started
            ? {
                preflightResult: (disposition) => {
                  if (disposition === "started") started();
                },
              }
            : {}),
        });
      const deliver = () =>
        this.origins && origin
          ? this.origins.deliver({ origin, text, steer, admitted }, invoke)
          : invoke();
      await (steering ? steering.run(deliver) : deliver());
      if (steer && ticket.passed && (!gate.accepting || gate.stopped)) gate.uncertain = true;
      return ticket.passed;
    } finally {
      steering?.seal();
      gate.tickets.delete(ticket);
    }
  }
  async steer(
    text: string,
    valid: () => boolean,
    origin?: InputOrigin,
    afterReports?: number,
  ): Promise<boolean> {
    if (!this.canInput() || !valid()) return false;
    // Use the ordering captured at Owner admission, not the SDK's eventual
    // delivery order. Put the note in model-visible text, not UI attribution.
    const message =
      origin === "parent" && afterReports !== undefined && this.task !== undefined
        ? `[Alehouse timing: When this parent instruction was accepted for task #${this.task}, child updates queued on that task: ${afterReports}. This does not acknowledge or approve later updates.]\n\n${text}`
        : text;
    const delivery = this.send(message, valid, true, origin, text);
    this.deliveries.add(delivery);
    try {
      return await delivery;
    } finally {
      this.deliveries.delete(delivery);
    }
  }
  async stop(): Promise<void> {
    if (this.disposal) throw new Error("SESSION_DISPOSING");
    const errors: unknown[] = [];
    this.options.gate.accepting = false;
    this.options.gate.stopped = true;
    // A queue failure must neither suppress abort nor erase another failure.
    const clear = () => {
      try {
        this.clear();
      } catch (error) {
        errors.push(printableFailure(error));
      }
    };
    clear();
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const exited = await Promise.race([
          this.options.session.abort(),
          new Promise<false>((resolve) => {
            timer = setTimeout(
              () => resolve(false),
              this.options.stopTimeoutMs ?? STOP_ABORT_TIMEOUT_MS,
            );
          }),
        ]);
        if (exited === false) throw new Error("SDK_ABORT_TIMEOUT");
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      errors.push(printableFailure(error));
    }
    clear();
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(errors, `SDK stop failed: ${errors.map(String).join("; ")}`);
  }

  /** Execution and drain failures share one exit, including both diagnostics
   * when cleanup fails after the SDK already rejected the prompt. */
  private quarantine(reason: string, cause: unknown): SessionUnavailableError {
    cause = printableFailure(cause);
    const previous = this.unavailable;
    this.unavailable = new SessionUnavailableError(
      previous?.reason ?? reason,
      previous
        ? new AggregateError(
            [previous, cause],
            `${previous.message}; ${reason}: ${String(cause)}`,
            { cause: previous },
          )
        : cause,
    );
    this.options.gate.accepting = false;
    this.options.gate.stopped = true;
    return this.unavailable;
  }

  async run(
    prompt: string,
    callbacks: RunCallbacks,
    identity: Pick<RunExecutionIdentity, "task">,
  ): Promise<ExecutionFacts> {
    const { session, gate } = this.options;
    if (this.disposal) throw new Error("SESSION_DISPOSING");
    if (this.active || !session.isIdle || this.deliveries.size) throw new Error("SESSION_NOT_IDLE");
    this.assertReady();
    this.clearInputs(); // Check previous Run, never silently revive a quarantined port.
    const cap = this.options.outputChars ?? 1_048_576;
    let revision = 0;
    let output: Output = { text: "", total_chars: 0, truncated: false, revision };
    let stream = new OutputBuffer(cap, revision);
    let lastReason: string | undefined, lastError: string | undefined;
    let inputEntered = false;
    let usage: UsageLedger | undefined;
    let compaction: { model: string; retried: boolean } | undefined;
    let retrying = false;
    const tools = new Set<string>();
    const accrue = (raw: unknown, model?: string): void => {
      const { rows, partial } = attributeUsage(raw, model, "unknown/tools");
      for (const row of rows) {
        usage = addToLedger(
          usage,
          {
            input: row.input,
            output: row.output,
            cache_read: row.cacheRead,
            cache_write: row.cacheWrite,
            cost: row.cost,
          },
          row.model,
          partial,
        );
      }
    };
    // Pi stores standalone usage before notifying listeners. Keep live updates,
    // then reconcile just this Run's appends in case an earlier listener threw.
    const journal = session.sessionManager;
    let firstEntry: number | undefined;
    try {
      firstEntry = journal.getEntryCount();
    } catch {
      // Without a boundary we can report a floor, never replay a previous Run.
    }
    const seenUsage = new Set<string>();
    const accrueStandalone = (entry: SessionEntry): boolean => {
      if (entry.type !== "usage" || seenUsage.has(entry.id)) return false;
      accrue(entry.usage, `${entry.provider}/${entry.model}`);
      seenUsage.add(entry.id);
      return true;
    };
    const publish = (): void => {
      // This is SDK context occupancy, not the Run's cumulative billed tokens.
      // Immediately after compaction Pi may report unknown until a new response.
      let context: { tokens: number | null; context_window: number } | undefined;
      try {
        const current = session.getContextUsage();
        if (current) context = { tokens: current.tokens, context_window: current.contextWindow };
      } catch {
        /* Telemetry is optional; it cannot break execution or accounting. */
      }
      observe(() =>
        callbacks.runtime?.({
          activity: retrying
            ? "retrying"
            : compaction
              ? "compacting"
              : tools.size
                ? "tool"
                : "generating",
          ...(context ? { context } : {}),
          ...(usage ? { usage } : {}),
        }),
      );
    };
    let callbackFailed = false;
    const control = (invoke: () => unknown): void => {
      if (callbackFailed) return;
      try {
        callRunCallback(invoke);
      } catch (error) {
        // Unlike optional telemetry, these callbacks maintain Owner state.
        // Do not let SDK error recovery turn their failure into a reusable Run,
        // or skip the rest of a message_end event's already-observed usage.
        callbackFailed = true;
        this.quarantine("run_callback_failed", error);
        this.abortTracked();
      }
    };
    const endMessage = (message: AgentSession["messages"][number]) => {
      // Nested tools are already rolled into the final tool result by Pi.
      if (message.role === "toolResult" && message.usage) accrue(message.usage);
      // SDK accepts messages at message_end; this callback is NOT a disk receipt.
      if (message.role === "user" && !inputEntered) {
        inputEntered = true;
        control(() => callbacks.inputEntered());
      }
      if (message.role === "assistant") {
        const final = boundedOutput(
          message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join(""),
          cap,
        );
        // Pi's final content is in block order. A done-only block or SDK
        // correction can replace, rather than extend, the delta preview.
        if (final.total_chars < output.total_chars || !final.text.startsWith(output.text))
          revision++;
        output = { ...final, revision };
        control(() => callbacks.output(output));
        lastReason = message.stopReason;
        lastError = message.errorMessage;
        // Per-request SDK-observed cost (catalog estimate or provider total):
        // cache reads can be charged on every call that re-reads the prefix,
        // so costs accrue even when token counts repeat that prefix. The
        // ledger does not retain Pi's totalFromProvider source flag.
        //
        // Accrued per response, and against the model that actually answered:
        // a router alias is not a model, and billing one response's silence to
        // the whole Run would discard what every other response did report.
        const model = `${message.provider}/${message.responseModel ?? message.model}`;
        accrue(message.usage, model);
        // Failed/aborted streams may retain SDK-initialized zero usage without
        // receiving a provider usage frame. Preserve figures, not false certainty.
        if (message.stopReason === "error" || message.stopReason === "aborted")
          accrue(undefined, model);
      }
    };
    let unsubscribe: (() => void) | undefined;
    let turnEnded = false;
    const onEvent: AgentSessionEventListener = (event) => {
      // A failed registration might have retained this listener without
      // returning its removal handle. Keep it inert unless registration succeeded.
      if (!unsubscribe) return;
      // Publish once after each activity boundary, not for every streaming delta.
      switch (event.type) {
        case "queue_update":
          this.steering.observe(event.steering);
          return;
        case "entry_appended":
          if (!accrueStandalone(event.entry)) return;
          break;
        case "message_start":
          if (event.message.role === "assistant") {
            // A recovered response emits auto_retry_end only at message_end.
            // Clear stale retry state before the output callbacks see it.
            retrying = false;
            publish();
            // A new attempt replaces the previous candidate, not a transcript.
            output = { text: "", total_chars: 0, truncated: false, revision: ++revision };
            stream = new OutputBuffer(cap, revision);
            lastReason = lastError = undefined;
            control(() => callbacks.outputDelta({ type: "reset", revision, max_chars: cap }));
          } else if (event.message.role === "user" && !gate.accepting) {
            // An escaped public-API prompt still needs a tracked abort and drain.
            gate.uncertain = true;
            this.abortTracked();
          }
          return;
        case "message_update":
          if (event.assistantMessageEvent.type === "text_delta") {
            const delta = event.assistantMessageEvent.delta;
            control(() => {
              stream.append(delta);
              output = stream;
              return callbacks.outputDelta({ type: "append", revision, text: delta });
            });
          }
          return;
        case "message_end":
          endMessage(event.message);
          break;
        case "compaction_start": {
          // Pi exposes no responseModel for summaries. Keep the requested model
          // separate, even when its getter throws (Pi swallows listener errors).
          let model: { provider: string; id: string } | undefined;
          try {
            model = session.model;
          } catch {
            model = undefined;
          }
          compaction = {
            model: `${COMPACTION_MODEL_PREFIX}${model ? `${model.provider}/${model.id}` : "unknown"}`,
            retried: false,
          };
          retrying = false;
          break;
        }
        case "compaction_end":
          // Success combines both split summaries. Retried attempts can have
          // hidden usage. An unpaired end made no summary call.
          if (compaction) {
            accrue(event.result?.usage, compaction.model);
            if (compaction.retried && event.result?.usage) accrue(undefined, compaction.model);
            compaction = undefined;
            retrying = false;
          }
          break;
        case "summarization_retry_scheduled":
          if (compaction) {
            compaction.retried = true;
            retrying = true;
          }
          break;
        case "auto_retry_start":
          retrying = true;
          break;
        case "auto_retry_end":
        case "summarization_retry_attempt_start":
        case "summarization_retry_finished":
          retrying = false;
          break;
        case "tool_execution_start":
          tools.add(event.toolCallId);
          break;
        case "tool_execution_end":
          tools.delete(event.toolCallId);
          break;
        case "turn_start":
          turnEnded = gate.toolsContinue = false;
          control(() => callbacks.turnStart());
          break;
        case "turn_end":
          if (!turnEnded) control(() => callbacks.turnEnd(gate.toolsContinue));
          break;
        default:
          return;
      }
      publish();
    };
    this.active = true;
    gate.accepting = false;
    gate.stopped = false;
    try {
      const remove = session.subscribe(onEvent);
      assertUnsubscribe(remove, "SDK_SUBSCRIBE_NO_UNSUBSCRIBE");
      unsubscribe = remove;
    } catch (caught) {
      try {
        // Registration alone does not send a prompt. Do not retry it or
        // enter the prompt drain; disposal still requires SDK idle confirmation.
        throw this.quarantine("sdk_subscribe_failed", caught);
      } finally {
        this.active = false;
      }
    }
    // Untimed, JS-only SDK fixtures may omit identity. Owner Runs always
    // supply Hearth's ordinal, never a count of sessions or executions.
    this.task = identity?.task;
    gate.accepting = !gate.stopped;
    // Signal once at Pi's extension boundary, before it polls queued messages.
    // Waiting for the session event can put the reminder a whole turn late.
    gate.onTerminatingBatch = (explicit) => {
      turnEnded = true;
      control(() => callbacks.turnEnd(explicit || session.agent.hasQueuedMessages()));
    };
    try {
      publish();
      await this.send(
        prompt,
        () => this.active && gate.accepting && !gate.stopped,
        false,
        "parent",
      );
    } catch (caught) {
      // An unexpected SDK rejection may leave its in-memory log ahead of disk.
      // Do not retry the writer or call it a known filesystem fault; quarantine.
      this.quarantine("sdk_error", caught);
    } finally {
      // Root prompt exit closes admission before any drain await.
      // agent_end alone is insufficient (SDK retry/post-run loops can continue).
      gate.accepting = false;
      // A failed queue clear is diagnostic, never execution-exit evidence.
      try {
        this.clear();
      } catch (caught) {
        this.quarantine("sdk_drain_failed", caught);
      }
      let waitingFor: DrainWait | undefined;
      const reportDrain = (next: DrainWait): void => {
        if (waitingFor === next) return;
        waitingFor = next;
        observe(() => callbacks.drain?.(next));
      };
      while (this.deliveries.size) {
        reportDrain("deliveries");
        await Promise.allSettled([...this.deliveries]);
      }
      reportDrain("sdk_idle");
      try {
        await session.waitForIdle();
      } catch (caught) {
        this.quarantine("sdk_drain_failed", caught);
      }
      let idleErrorReported = false;
      const idle = (): boolean => {
        try {
          return session.isIdle;
        } catch (caught) {
          if (!idleErrorReported) this.quarantine("sdk_drain_failed", caught);
          idleErrorReported = true;
          return false;
        }
      };
      // If the SDK wait itself fails, keep the Run, controls and usage listener
      // alive until public idle state proves exit. This observes a quarantined
      // session; it does not retry execution, disposal or owner release.
      for (;;) {
        // Tracked aborts/input can arrive during waitForIdle(). They are our
        // drain obligation, not evidence that the SDK's idle wait was wrong.
        while (this.deliveries.size) {
          reportDrain("deliveries");
          await Promise.allSettled([...this.deliveries]);
        }
        reportDrain("sdk_idle");
        // A diagnostic observer may reenter; its new work must also drain.
        if (this.deliveries.size) continue;
        if (idle()) {
          if (!this.deliveries.size) break;
          continue;
        }
        if (!idleErrorReported)
          this.quarantine("sdk_drain_failed", new Error("SDK_IDLE_NOT_CONFIRMED"));
        idleErrorReported = true;
        await pause(25);
      }
      try {
        try {
          this.clear();
        } catch (caught) {
          this.quarantine("sdk_drain_failed", caught);
        }
      } finally {
        // A rejected SDK operation may leave no terminal compaction event.
        if (compaction) {
          accrue(undefined, compaction.model);
          compaction = undefined;
          retrying = false;
          publish();
        }
        const remove = unsubscribe;
        gate.onTerminatingBatch = undefined;
        unsubscribe = undefined;
        try {
          callRunCallback(remove);
        } catch (caught) {
          this.quarantine("sdk_unsubscribe_failed", caught);
        } finally {
          this.task = undefined;
          this.active = false;
        }
      }
    }
    // After input and SDK drain, even on failure. Branch changes move the leaf,
    // not the append boundary. Messages and compactions keep their own accounting.
    let reconciled = false;
    try {
      if (firstEntry !== undefined && session.sessionId === this.session_id) {
        const entries = journal.getEntries();
        for (let i = firstEntry; i < entries.length; i++) accrueStandalone(entries[i]!);
        reconciled = entries.length >= firstEntry;
      }
    } catch {
      // Journal failure must not discard observed usage or mask a Run failure.
    }
    if (!reconciled && usage) usage = { ...usage, partial: [...USAGE_COMPONENTS] };
    // Whatever the responses billed before the session went bad is still owed;
    // the throw path returns no facts, so it rides out on the error instead.
    if (this.unavailable) {
      this.unavailable.usage ??= usage;
      throw this.unavailable;
    }
    // Pi must supply a final message. Explicit aborts and errors carry their
    // own diagnostics, unlike a port claiming success with an abnormal reason.
    const failure = lastReason ? modelStopError(lastReason) : "NO_FINAL_ASSISTANT";
    const kind =
      gate.stopped || lastReason === "aborted" ? "aborted" : failure ? "error" : "success";
    return {
      kind,
      output: output instanceof OutputBuffer ? output.snapshot() : output,
      ...(lastReason ? { model_stop_reason: lastReason } : {}),
      error:
        lastError ?? (lastReason === "error" || lastReason === "aborted" ? undefined : failure),
      ...(usage ? { usage } : {}),
    };
  }

  async dispose(): ReturnType<AgentSessionPort["dispose"]> {
    if (this.active || this.deliveries.size) throw new Error("EXECUTION_NOT_EXITED");
    if (!this.disposal) {
      const { session, gate } = this.options;
      if (!session.isIdle) throw new Error("EXECUTION_NOT_EXITED");
      gate.accepting = false;
      gate.stopped = true;
      // Publish before calling the owner of disposal; even a failure is not retried.
      this.disposal = Promise.resolve().then(async () => {
        const { shutdownExited, errors } = await this.options.dispose();
        if (typeof shutdownExited !== "boolean" || !Array.isArray(errors))
          throw new Error("INVALID_SHUTDOWN_REPORT");
        return { shutdownExited, errors: [...errors] };
      });
    }
    const { shutdownExited, errors } = await this.disposal;
    return { shutdownExited, errors: [...errors] };
  }
}
