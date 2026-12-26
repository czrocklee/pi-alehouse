import type { EventBus, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  STATS_SOURCE_ATTACH,
  type SourceStatsAttachment,
  type SourceStatsMessage,
  type SourceStatsSink,
} from "../../../src/shared/stats-protocol.mjs";
import { observeDisplay } from "../presentation/observe-display.ts";

type RunKind = "success" | "error" | "aborted";

/** SDK outcome categories are metrics; arbitrary strings are not diagnostics. */
const stopReasons = new Set([
  "pending",
  "stop",
  "length",
  "toolUse",
  "error",
  "aborted",
  "deferred",
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function callId(value: unknown): string | undefined {
  return typeof value === "string" && value.length <= 1024 ? value : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** A missing label or timing sample must not drop the start or end itself. */
function optionalMetric<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

/** Construct a new metadata-only object; never give the parent an SDK message. */
function assistantMetadata(
  message: unknown,
  configured: { id: string; provider: string } | undefined,
): SourceStatsMessage | undefined {
  if (!isObject(message) || message.role !== "assistant") return undefined;

  const result: SourceStatsMessage = { role: "assistant" };
  // Use the child host's configured identity, not provider-controlled labels
  // from the response. Some adapters retain even a failed stream's model text.
  const provider = stringValue(configured?.provider);
  const model = stringValue(configured?.id);
  const stopReason = stringValue(message.stopReason);
  if (provider !== undefined) result.provider = provider;
  if (model !== undefined) result.model = model;
  if (stopReason !== undefined && stopReasons.has(stopReason)) result.stopReason = stopReason;
  // Never read the provider's free-form diagnostic. Even a short single line
  // can contain request headers, a prompt excerpt or a result body.
  if (stopReason === "error") result.errorMessage = "Provider request failed";

  const usage = message.usage;
  if (!isObject(usage)) return result;
  const output = numberValue(usage.output);
  const cost = usage.cost;
  const total = isObject(cost) ? numberValue(cost.total) : undefined;
  if (output !== undefined || total !== undefined) {
    result.usage = {
      ...(output !== undefined ? { output } : {}),
      ...(total !== undefined ? { cost: { total } } : {}),
    };
  }
  return result;
}

/**
 * Optional, metadata-only bridge from one child SDK session to the owning
 * parent's Stats extension. It owns neither the child session nor Run state.
 */
export class SourceStatsObserver {
  private attached = false;
  private disposed = false;
  private sink: SourceStatsSink | undefined;
  private readonly tools: ReadonlySet<string>;
  // Provider call IDs are untrusted correlation keys, not public labels.
  private readonly calls = new Map<string, { token: string; pending: number }>();
  private inActivity = false;
  private overflow = false;
  private ordinal = 0;

  constructor(
    private readonly parentBus: EventBus,
    private readonly parentId: string,
    private readonly sourceId: string,
    admittedTools: readonly string[],
  ) {
    this.tools = new Set(admittedTools);
  }

  /** Share a local token until every overlapping call ends. An empty ID tells
   * the sink to mark tracking partial without inventing an attributable call. */
  private startCall(id: string | undefined): string {
    if (!id) return "";
    const group = this.calls.get(id);
    if (group) {
      group.pending++;
      return group.token;
    }
    if (this.overflow || this.calls.size >= 128) {
      this.overflow = true; // A dropped ID might recur before settlement.
      return "";
    }
    // The sink ignores starts before agent_start. Drain those IDs too, so a
    // late end cannot be mistaken for the first call of the activity.
    const token = this.inActivity ? `call:${++this.ordinal}` : "";
    this.calls.set(id, { token, pending: 1 });
    return token;
  }

  private clearCalls(): void {
    this.calls.clear();
    this.inActivity = false;
    this.overflow = false;
    this.ordinal = 0;
  }

  private observe(operation: (sink: SourceStatsSink) => unknown): void {
    const sink = this.sink;
    if (!this.disposed && sink) observeDisplay(() => operation(sink));
  }

  readonly extension: ExtensionFactory = (pi) => {
    observeDisplay(
      () =>
        pi.on("agent_start", () =>
          this.observe((sink) => {
            this.inActivity = true;
            return sink.startActivity();
          }),
        ),
      () =>
        pi.on("agent_settled", () => {
          this.clearCalls();
          this.observe((sink) => sink.settleActivity());
        }),
      // before_provider_request also sees cache warming outside a Run.
      () =>
        pi.on("turn_start", (_event, ctx) =>
          this.observe((sink) => {
            const model = ctx.model;
            const id = stringValue(model?.id);
            if (id === undefined) return;
            const provider = stringValue(model?.provider);
            return sink.requestStart(id, provider);
          }),
        ),
      () =>
        pi.on("message_update", (event) =>
          this.observe((sink) => {
            const update = event.assistantMessageEvent;
            if (
              update.type !== "text_delta" &&
              update.type !== "thinking_delta" &&
              update.type !== "toolcall_delta"
            )
              return;
            if (typeof update.delta === "string" && update.delta.length > 0)
              return sink.delta(update.type);
          }),
        ),
      () =>
        pi.on("message_end", (event, ctx) =>
          this.observe((sink) => {
            const message = assistantMetadata(event.message, ctx.model);
            if (message) return sink.messageEnd(message);
          }),
        ),
      () =>
        pi.on("tool_execution_start", (event) =>
          this.observe((sink) => {
            const token = this.startCall(callId(event.toolCallId));
            if (!this.inActivity) return;
            const name = optionalMetric(() => stringValue(event.toolName));
            return sink.toolStart(
              token,
              name !== undefined && this.tools.has(name) ? name : "(unknown)",
            );
          }),
        ),
      // An unexecuted Pi tool has no timing sample; never average it as a timed zero.
      () =>
        pi.on("tool_execution_end", (event) =>
          this.observe((sink) => {
            const id = callId(event.toolCallId);
            if (!id) return;
            const group = this.calls.get(id);
            if (!group) return;
            const isError = event.isError;
            if (typeof isError !== "boolean") return;
            if (--group.pending === 0) this.calls.delete(id);
            if (!group.token) return;
            const duration = optionalMetric(() => numberValue(event.durationMs));
            return sink.toolEnd(group.token, isError, duration);
          }),
        ),
      () => pi.on("session_shutdown", () => this.dispose()),
    );
  };

  beginRun(): void {
    if (this.disposed) return;
    this.clearCalls();
    if (!this.attached) {
      this.attached = true;
      const attachment: SourceStatsAttachment = {
        sessionId: this.parentId,
        sourceId: this.sourceId,
      };
      observeDisplay(
        () => this.parentBus.emit(STATS_SOURCE_ATTACH, attachment),
        () => {
          const sink = attachment.sink;
          // The synchronous handoff may itself retire the child.
          if (this.disposed) return sink?.dispose();
          this.sink = sink;
        },
      );
    }
    this.observe((sink) => sink.beginRun());
  }

  endRun(kind: RunKind): void {
    this.clearCalls();
    this.observe((sink) => sink.endRun(kind));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearCalls();
    const sink = this.sink;
    this.sink = undefined;
    observeDisplay(() => sink?.dispose());
  }
}
