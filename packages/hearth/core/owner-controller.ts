import { randomUUID } from "node:crypto";
import { discardNativePromise, projectPortResult } from "./discard-async-result.ts";
import { projectHistoryBegin, projectHistoryFinish } from "./history-ref.ts";
import {
  normalizeFacts,
  normalizeRuntime,
  terminal,
  validSpec,
  type AgentSpec,
  type ExecutionFacts,
  type StopSource,
  type HistoryRef,
  type ModelStopReason,
  type Outcome,
  type Output,
  type OutputDelta,
  type Phase,
  type ResultPage,
  type ResultRef,
  type RunStatus,
  type RunTelemetry,
  type RunView,
  type StopReason,
  type SubmitRequest,
} from "./contracts.ts";
import {
  OrchestrationError,
  ParentHistoryError,
  portErrorCode,
  type SessionUnavailableError,
  errorText,
  type AgentSessionPort,
  type HistoryPort,
  type OwnerLease,
  type RunCallbacks,
} from "./ports.ts";
import { boundedOutput, describeResult, OutputBuffer, sha256, validOutput } from "./result-text.ts";
import {
  clonePendingUsage,
  emptyLedger,
  mergeLedgers,
  normalizeLedger,
  USAGE_COMPONENTS,
  type UsageLedger,
} from "./usage-ledger.ts";
import {
  ObservationScheduler,
  synchronousObservationPort,
  validateLifecycleWait,
  type LifecycleObservationResult,
} from "./observation-scheduler.ts";
import {
  actionableQuestionId,
  applyCommunicationCommit,
  canAnswerQuestion,
  communicationReadiness,
  defaultObservationTargets,
  enqueueUpdate,
  enqueueHostFeedback,
  finishedCandidates,
  isCommunicationSettled,
  owesObservation,
  recordFirstQuestion,
  scopedUpdates,
  taskOrdinal,
  taskOrdinals,
  validateCommunicationCommit,
  type UpdateScope,
  type CommunicationCommitPlan,
  type CommunicationCommitSnapshot,
  type PendingUpdate,
} from "./communication-state.ts";
import { packCommunication } from "./communication-packer.ts";
import {
  AGENT_EXISTS_RESOLUTION,
  COMMUNICATION_LIMITS,
  MODEL_WAIT_MAX_MS,
  isModelAgentName,
  modelQueueWait,
  type CommunicationAction,
  type CommunicationEnvelope,
  type SendDelivery,
  type ThinTaskEntry,
} from "./communication-envelope.ts";
import type {
  CommunicationSnapshot,
  CommunicationToolResult,
  ResultWindow,
  TaskSnapshot,
} from "./communication-snapshot.ts";
import {
  stopSource,
  cumulativeUsage,
  handoffText,
  historySpec,
  specView,
  stable,
  updatesText,
} from "./owner-helpers.ts";
import {
  communicationRow,
  communicationTask,
  includeRun,
  projectResultRef,
  projectRun,
  type AgentRunTotals,
} from "./owner-projection.ts";
import { sliceResultWindow, splitsSurrogatePair } from "./result-window.ts";
import { isQuestionId } from "./question-id.ts";
import { taskMetadata } from "./task-metadata.ts";
import {
  decodeResultCursor,
  encodeResultCursor,
  invalidResultCursor,
  resultCursorKey,
  type ResultCursorIdentity,
} from "./result-cursor.ts";

interface RunRecord {
  owner_id: string;
  generation: string;
  run_id: string;
  agent_id: string;
  request_id: string;
  request_digest: string;
  enqueue_sequence: number;
  name: string;
  spec: AgentSpec;
  prompt: string;
  description: string;
  max_turns: number;
  input_entered: boolean;
  status: RunStatus;
  phase: Phase;
  execution_exited: boolean;
  history_ref?: HistoryRef;
  history_error?: string;
  elapsed_ms?: number;
  execution_elapsed_ms?: number;
  turns: number;
  limit_reached: boolean;
  stop_reason?: StopReason;
  stop_source?: StopSource;
  user_steered?: true;
  model_stop_reason?: ModelStopReason;
  outcome?: Outcome;
  result?: ResultRef;
  usage?: ExecutionFacts["usage"];
  cleanup_errors: string[];
  discarded_inputs: string[];
  after?: string[];
  delivered_updates?: number;
}
type ProviderActivity = ReadonlyMap<string, { readonly active: number }>;
interface Agent<Extra extends object = object> {
  id: string;
  name: string;
  spec: AgentSpec;
  resident: boolean;
  specView: RunView<Extra>["spec"];
  current?: string;
  session?: AgentSessionPort;
  unavailable?: string;
  /** Host diagnostic for a session_unavailable quarantine, never a lifecycle reason. */
  sessionDiagnostic?: string;
  release?: Promise<void>;
  /** Confirmed disposal; the reservation can still await current Run finalization. */
  cleanupComplete?: true;
  question?: { run_id: string; reserved_by?: string };
  /** Messages joined to the current Run; pending until input entry or exit. */
  inbox: string[];
  /** Default per-task turn limit chosen at creation; individual tasks may override it. */
  limits: { max_turns?: number };
  /** kill() on a busy Agent: release once its task settles. */
  exiting?: true;
  /** A prompt has been composed; the inherited context snapshot went with it. */
  prompted?: true;
}
function unavailableReason(agent: Agent, reason = agent.unavailable): string | undefined {
  return reason === "session_unavailable" ? agent.sessionDiagnostic || reason : reason;
}
// Keep both origins when a host supplies a diagnostic clock. A broken sample
// can then fall back to an actual native interval, never a mixed-origin delta.
interface RunInstant {
  native: number;
  host?: number;
}
interface LiveRun<Extra extends object = object> {
  record: RunRecord;
  output: Output;
  submittedMono: RunInstant;
  specView: RunView<Extra>["spec"];
  executionStartedMono?: RunInstant;
  /** Crossed the session.run boundary; missing usage reports can now hide cost. */
  sessionRunAttempted?: true;
  turnStarted?: RunInstant;
  inputOpen: boolean;
  /** Sticky even if a later fault changes the reason for retiring the Agent. */
  sessionInputClosed?: true;
  active: boolean;
  outputReserved: boolean;
  inputs: Set<Promise<void>>;
  inputCount: number;
  /** Accepted child-authored reports on this Run; publication does not rewind this count. */
  reportCount: number;
  question?: string;
  finished_presented: boolean;
  settled_seq?: number;
  runtime?: RunTelemetry;
  session?: AgentSessionPort;
  /** Exact writer selected for this Run's START; never resolve another for END. */
  history?: HistoryPort;
  hadSession: boolean;
  quarantine?: string;
  cleanup?: Promise<void>;
  /** Installed but its own submit/resume notification has not returned. The
   * scheduler never starts or dependency-fails it: no Run acts before it is announced. */
  announcing?: true;
  drain?: { waiting_for: NonNullable<RunView["drain"]>["waiting_for"]; startedMono: RunInstant };
  /** Diagnostics only: which settle-path await this Run is parked on. Never
   * gates release — a stuck wait keeps ownership exactly as before. */
  finalizeWait?: { wait: "inputs" | "release" | "history"; startedMono: RunInstant };
  /** Diagnostics only: when the stop was requested, for stats().stopping. */
  stopRequestedMono?: RunInstant;
  /** The prompt includes the inbox; later updates need steering. */
  promptComposed?: true;
  /** A prestart rejection must not retire an otherwise reusable Agent. */
  prestartFailure?: {
    reason: "owner_blocked" | "dependency_not_completed";
    error: string;
  };
}
type ValidatedRequest<Extra extends object> =
  | Extract<SubmitRequest, { resume: string }>
  | (Extract<SubmitRequest, { spec: AgentSpec }> & {
      specView: RunView<Extra>["spec"];
    });
// Replay needs only the kind. New answers additionally carry the retained
// original Run, captured at invocation and never supplied by a public request.
type AdmissionState = { enabled: boolean; revision: number };
type AdmissionIntent =
  { kind: "submit" } | { kind: "answer"; original?: LiveRun; admission?: AdmissionState };

interface AdmissionPlan<Extra extends object = object> {
  agent: Agent<Extra>;
  run: LiveRun<Extra>;
  reuse: boolean;
}
export interface ContextChange {
  event_id: string;
  owner_id: string;
  generation: string;
  agent_id: string;
  run_id: string;
  session_id?: string;
  kind: "submit" | "resume" | "steer" | "soft_budget" | "stop" | "hard_budget";
}
interface OwnerPortsAndLimits {
  owner: OwnerLease;
  createSession: (agent: {
    agent_id: string;
    name: string;
    spec: AgentSpec;
  }) => Promise<AgentSessionPort>;
  /** Synchronous post-accept/pre-start effect, not an admission transaction.
   * Must return undefined; failure prevents the start, never rolls back a Run ID. */
  onContextChange?: (event: ContextChange) => undefined;
  /** Maximum executing Runs per admitted provider, including initialization and
   * stop/drain until actual execution exit. Default 4; Owner-local, not a rate
   * limiter. Resident and queue limits remain Owner-wide. */
  concurrency?: number;
  /** Optional exact provider overrides of concurrency, snapshotted at open.
   * Neither a model map nor a shared account quota. */
  concurrency_by_provider?: Readonly<Record<string, number>>;
  resident_limit?: number;
  queue_limit?: number;
  grace_turns?: number;
  output_chars?: number;
  /** Cumulative Run count, not a byte/RSS quota; no eviction is performed. */
  history_run_limit?: number;
  /** Retained/reserved RESULT text only, in UTF-16 code units; must fit output_chars.
   * Excludes prompts, spec/context snapshots, other metadata and SDK heap. */
  history_output_chars?: number;
  /** Real-time bound, default 10 s, for a new admission blocked only by an
   * Agent whose explicit kill/release is already under way. 0 disables it. */
  release_wait_ms?: number;
  /** Only mono() measures elapsed time. Observation and cleanup timeouts use
   * real event-loop timers. */
  clock?: { mono(): number };
  /** Read-only host admission state. Omission retains always-enabled behavior.
   * Broken readers fail command admission closed but reject observations without
   * publishing; only a valid enabled=false snapshot represents delegation Off. */
  admission?: () => { enabled: boolean; revision: number };
}
interface SpecDescription<Extra extends object> {
  /** Validate a detached creation spec and return plain, publicly readable
   * fields. Must be synchronous; never called for reads, reuse or replay. */
  describeSpec: (spec: AgentSpec) => Extra & { then?: never };
}
export type OwnerControllerOptions<Extra extends object = never> = OwnerPortsAndLimits &
  ([Extra] extends [never] ? { describeSpec?: never } : SpecDescription<Extra>);
export type Delivery = "joined" | "steered" | "not_delivered";
type SendDisposition = Delivery | "updates_pending";
export interface SendOptions {
  settle_ms?: number;
  signal?: AbortSignal;
  prepare?: () => void;
  /** Model callers return queued reports before steering this exact Run. */
  deferIfUpdates?: true;
}
interface RunWaitOptions {
  mode: "any" | "all";
  timeout_ms?: number;
  signal?: AbortSignal;
}
export interface SettleOptions {
  agent_id: string;
  ms?: number;
  /** Interrupt the settle wait (also a release wait if no command signal is
   * supplied). Unlike the command signal, this alone does not gate admission. */
  signal?: AbortSignal;
}
export type ModelPublicationRequest =
  | { kind: "wait"; agent_ids?: string[]; mode?: "all" | "any"; wait_ms?: number }
  | { kind: "read"; agent_id: string; task?: number; cursor?: string; max_chars?: number }
  | { kind: "unsent"; run_id: string }
  | {
      kind: "action";
      run_id: string;
      wait_ms?: number;
      action:
        | { type: "agent_spawn" | "agent_run" | "agent_answer" }
        | { type: "agent_send"; delivery: Delivery };
    };
function modelSendDelivery(delivery: Delivery): SendDelivery {
  if (delivery === "joined") return "added_to_brief";
  if (delivery === "steered") return "steered";
  if (delivery === "not_delivered") return "input_closed";
  throw new OrchestrationError("INVALID_COMMUNICATION_SNAPSHOT", {
    error: "Invalid send delivery fact",
  });
}
// Capture a fresh command's hook now, but surface a failed lookup only if the
// command still needs preparation after checking for same-batch replay.
function capturePrepare(options: { prepare?: () => void }): (() => void) | undefined {
  try {
    const prepare = options.prepare;
    return prepare === undefined
      ? undefined
      : () => synchronousObservationPort(Reflect.apply(prepare, options, []));
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

function captureWaitScope(ids: string[] | undefined): string[] | undefined {
  if (ids === undefined) return undefined;
  if (!Array.isArray(ids)) throw new OrchestrationError("INVALID_WAIT");
  const length = ids.length;
  if (!positive(length)) throw new OrchestrationError("INVALID_WAIT");
  const copy: string[] = [];
  for (let i = 0; i < length; i++) {
    const id = ids[i];
    if (typeof id !== "string") throw new OrchestrationError("INVALID_WAIT");
    copy.push(id);
  }
  return copy;
}

// Capture the protocol fields before any host callback can change the caller's
// records. The validator and signal, in contrast, must still report live state.
function capturePublication(input: ModelPublicationRequest): ModelPublicationRequest {
  const kind = input.kind;
  if (kind === "wait")
    return {
      kind,
      agent_ids: captureWaitScope(input.agent_ids),
      mode: input.mode,
      wait_ms: input.wait_ms,
    };
  if (kind === "read")
    return {
      kind,
      agent_id: input.agent_id,
      task: input.task,
      cursor: input.cursor,
      max_chars: input.max_chars,
    };
  if (kind === "unsent") return { kind, run_id: input.run_id };
  if (kind === "action")
    return { kind, run_id: input.run_id, action: { ...input.action }, wait_ms: input.wait_ms };
  throw new OrchestrationError("INVALID_PARAMETERS", { key: "kind" });
}
interface ModelPublicationOptions {
  validate: () => void;
  signal?: AbortSignal;
}
/** Owner-bound model tool output. Successful publication may consume the
 * updates and completion notices included in the serialized result. */
export interface ModelPublisher {
  readonly publishModelResult: (
    request: ModelPublicationRequest,
    options: ModelPublicationOptions,
  ) => Promise<CommunicationToolResult>;
}
/** Synchronous snapshots only, backed by a separate runtime object. It cannot
 * register a waiter, publish messages, drain usage, or control execution. */
export type OwnerReader<Extra extends object = object> = Readonly<
  Pick<
    OwnerController<Extra>,
    | "identity"
    | "presentationRevision"
    | "view"
    | "listAgents"
    | "stats"
    | "getResult"
    | "pendingUpdates"
    | "pendingQuestion"
  >
>;

function makeReader<Extra extends object>(
  owner: OwnerController<Extra>,
  snapshot: <T>(read: () => T) => T,
): OwnerReader<Extra> {
  return Object.freeze<OwnerReader<Extra>>({
    get identity() {
      return snapshot(() => owner.identity);
    },
    get presentationRevision() {
      return owner.presentationRevision;
    },
    view: (id) => snapshot(() => owner.view(id)),
    listAgents: (options) => snapshot(() => owner.listAgents(options)),
    stats: () => snapshot(() => owner.stats()),
    getResult: (id, options) => snapshot(() => owner.getResult(id, options)),
    pendingUpdates: (id) => snapshot(() => owner.pendingUpdates(id)),
    pendingQuestion: (id) => snapshot(() => owner.pendingQuestion(id)),
  });
}

// structuredClone flattens class instances, drops hidden keys, and retains
// shared memory (including buffer views). Neither hidden fields nor mutable
// backing stores are suitable for a typed, detached public description.
function plainSpecData(root: object): boolean {
  const pending: object[] = [root],
    seen = new Set<object>();
  while (pending.length) {
    const value = pending.pop()!;
    if (seen.has(value)) continue;
    seen.add(value);
    const array = Array.isArray(value),
      proto: unknown = Object.getPrototypeOf(value);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
      return false;
    for (const key of Reflect.ownKeys(value)) {
      if (array && key === "length") continue;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== "string" || !desc?.enumerable || !("value" in desc)) return false;
      const child: unknown = desc.value;
      if (typeof child === "symbol" || typeof child === "function") return false;
      if (child !== null && typeof child === "object") pending.push(child);
    }
  }
  return true;
}
// Called under the Owner's synchronous read guard, before any allocation. Only
// this explicitly returned allowlist decorates views; execution and history
// never consume the decoration as spec or a principal.
function hostSpecView<Extra extends object>(
  spec: AgentSpec,
  describe: (spec: AgentSpec) => Extra,
): RunView<Extra>["spec"] {
  const publicFields = synchronousObservationPort(describe(structuredClone(spec)));
  if (
    !publicFields ||
    typeof publicFields !== "object" ||
    Array.isArray(publicFields) ||
    !plainSpecData(publicFields)
  )
    throw new OrchestrationError("INVALID_AGENT_SPEC");
  const extra = structuredClone(publicFields);
  if (
    !plainSpecData(extra) ||
    ["context_snapshot", "context_mode", "context_digest", "context_bytes"].some((key) =>
      Object.hasOwn(extra, key),
    ) ||
    (["provider", "cwd", "role"] as const).some(
      (key) => Object.hasOwn(extra, key) && Reflect.get(extra, key) !== spec[key],
    )
  )
    throw new OrchestrationError("INVALID_AGENT_SPEC");
  return { ...extra, ...specView(spec) };
}
const staleAnswer = (agent_id?: string) =>
  new OrchestrationError("STALE_ANSWER", {
    agent_id,
    resolution:
      "Read this Agent's current pending question; answer only its exact question_id. Do not redirect an old answer.",
  });
const emptyOutput = (): Output => ({ text: "", total_chars: 0, truncated: false });
const positive = (value: number): boolean => Number.isSafeInteger(value) && value > 0;

/** Detach host input once. Scheduling must never run host code to look up a limit. */
function snapshotProviderLimits(table: OwnerPortsAndLimits["concurrency_by_provider"]) {
  const limits = new Map<string, number>();
  if (table === undefined) return limits;
  if (!table || typeof table !== "object") throw new OrchestrationError("INVALID_LIMIT");
  let prototype: unknown;
  let fields: Record<string, PropertyDescriptor>;
  try {
    prototype = Object.getPrototypeOf(table);
    fields = Object.getOwnPropertyDescriptors(table);
  } catch {
    throw new OrchestrationError("INVALID_LIMIT");
  }
  if (prototype !== null && prototype !== Object.prototype)
    throw new OrchestrationError("INVALID_LIMIT");
  for (const key of Reflect.ownKeys(fields)) {
    const entry = typeof key === "string" ? fields[key] : undefined;
    const limit: unknown = entry && Object.hasOwn(entry, "value") ? entry.value : undefined;
    if (
      typeof key !== "string" ||
      !key ||
      !entry?.enumerable ||
      typeof limit !== "number" ||
      !positive(limit)
    )
      throw new OrchestrationError("INVALID_LIMIT");
    limits.set(key, limit);
  }
  return limits;
}

/** Single source for shipped capacity and retention defaults, also used by UI assembly. */
export const DEFAULT_OWNER_LIMITS = Object.freeze({
  concurrency: 4,
  resident: 16,
  queue: 16,
  grace: 5,
  output: 1_048_576,
  historyRuns: 512,
  historyOutput: 64 * 1024 * 1024,
  releaseWait: 10_000,
});
/** Bounds for parent-declared Run ordering and result handoff. */
const DEPENDENCY_LIMIT = 4;
export const INBOX_LIMIT = 8;
export const INBOX_CHARS = 32768;
/** Owner-wide FIFO limit for recorded send IDs, including refused and undelivered sends. */
export const DELIVERY_LOG_LIMIT = 512;
export const softBudgetMessage =
  "Turn limit reached. Finish with supported results and unfinished work. Do not start new work.";

// TypeScript's `void` permits callbacks that return a value, including async
// functions. A lease verdict must be synchronous and result-free.
function requireLeaseResult(result: unknown, method: "assertHeld" | "close"): void {
  if (result === undefined) return;
  discardNativePromise(result);
  throw new OrchestrationError(
    method === "close" ? "INVALID_LEASE_CLOSE_RESULT" : "INVALID_LEASE_ASSERT_HELD_RESULT",
  );
}

export function closeLease(lease: { close(): void }): void {
  requireLeaseResult(lease.close(), "close");
}

function plainHostReceiver(source: OwnerPortsAndLimits, snapshot: OwnerPortsAndLimits): object {
  const { concurrency_by_provider: _providerLimits, ...receiver } = snapshot;
  // Structural hosts can call their own helpers. Keep these descriptors on
  // the callback receiver only; accessors run only if a callback uses them.
  for (const key of Reflect.ownKeys(source)) {
    if (key === "describeSpec" || Object.hasOwn(snapshot, key)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (descriptor?.enumerable) Object.defineProperty(receiver, key, descriptor);
  }
  return receiver;
}

function withHostReceiver<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
  receiver: object | undefined,
): (...args: Args) => Result {
  // Capture the function, not a later lookup on the host instance.
  return receiver === undefined ? callback : (...args) => Reflect.apply(callback, receiver, args);
}

/** Only a confirmed exit and an actual empty errors array mean successful disposal. */
async function disposalErrors(
  port: AgentSessionPort,
  diagnostic: (error: unknown) => string,
): Promise<string[]> {
  try {
    const { shutdownExited, errors } = await port.dispose();
    const shown: string[] = [];
    const count = Array.isArray(errors) ? errors.length : -1;
    if (Number.isSafeInteger(count) && count >= 0) {
      for (let i = 0; i < Math.min(16, count); i++) shown.push(diagnostic(errors[i]));
      if (count > 16) shown.push(`CLEANUP_ERRORS_OMITTED: ${count - 16}`);
    } else shown.push("invalid_shutdown_errors");
    if (shutdownExited !== true) shown.push("shutdown_not_exited");
    return shown;
  } catch (error) {
    return [diagnostic(error)];
  }
}

/** Owner-local live state, NOT a Pi extension or production service handle.
 * Submission/idempotence are memory-only. SDK journals retain optional history;
 * no manifests, result copies, save retries or reconstruction of live Runs.
 * Execution and cleanup still own the lease until confirmed finished.
 */
export class OwnerController<Extra extends object = object> {
  private readonly readHandle: OwnerReader<Extra>;
  private readonly agents = new Map<string, Agent<Extra>>();
  private readonly runs = new Map<string, LiveRun<Extra>>();
  private readonly requests = new Map<string, string>();
  /** send() identity: a retried call replays its delivery, never re-steers. */
  private readonly deliveries = new Map<
    string,
    { request_digest: string; run_id: string; delivery: SendDisposition }
  >();
  private readonly queue: string[] = [];
  private readonly tasks = new Set<Promise<void>>();
  private readonly observations = new ObservationScheduler();
  /** The sole Owner FIFO. Origin and quota identity derive from original Runs. */
  private readonly updates: PendingUpdate<LiveRun>[] = [];
  private settledSeq = 0;
  private presentationVersion = 0;
  private reportedBlock?: string;
  /** Explicit lifetime adapter binding, never inferred from display equality. */
  #modelPublisher?: ModelPublisher;
  private submitTail: Promise<unknown> = Promise.resolve();
  private active = 0;
  /** Transient occupancy for one non-reentrant pump, never retained authority.
   * Active transitions update it even when execution exits synchronously. */
  private pumping?: Map<string, number>;
  /** Settled child usage the host has not taken yet. See `drainUsage`. */
  private unreported: UsageLedger | undefined;
  private sequence = 0;
  private retainedOutputChars = 0;
  private reservedOutputChars = 0;
  private closing = false;
  private closed = false;
  // Only callers joining before settlement retain the original close error.
  private shutdownOperation: { error?: unknown } | undefined = {};
  private cleanupUncertain = false;
  private cleaning = 0;
  private parentError?: string;
  private internalError?: string;
  private readonly limits;
  private readonly options: Omit<OwnerPortsAndLimits, "concurrency_by_provider">;
  private readonly concurrencyByProvider: ReadonlyMap<string, number>;
  readonly #identity;

  private constructor(
    options: OwnerPortsAndLimits,
    identity: Pick<OwnerLease, "owner_id" | "generation">,
    private readonly projectSpec: (spec: AgentSpec) => RunView<Extra>["spec"],
  ) {
    const { concurrency_by_provider, ...ownerOptions } = options;
    this.#identity = identity;
    this.options = ownerOptions;
    this.concurrencyByProvider = snapshotProviderLimits(concurrency_by_provider);
    this.limits = {
      concurrency: options.concurrency ?? DEFAULT_OWNER_LIMITS.concurrency,
      resident: options.resident_limit ?? DEFAULT_OWNER_LIMITS.resident,
      queue: options.queue_limit ?? DEFAULT_OWNER_LIMITS.queue,
      grace: options.grace_turns ?? DEFAULT_OWNER_LIMITS.grace,
      output: options.output_chars ?? DEFAULT_OWNER_LIMITS.output,
      historyRuns: options.history_run_limit ?? DEFAULT_OWNER_LIMITS.historyRuns,
      historyOutput: options.history_output_chars ?? DEFAULT_OWNER_LIMITS.historyOutput,
      releaseWait: options.release_wait_ms ?? DEFAULT_OWNER_LIMITS.releaseWait,
    };
    if (
      ![
        this.limits.concurrency,
        this.limits.resident,
        this.limits.queue,
        this.limits.output,
        this.limits.historyRuns,
        this.limits.historyOutput,
      ].every(positive) ||
      !Number.isSafeInteger(this.limits.grace) ||
      this.limits.grace < 0 ||
      !Number.isSafeInteger(this.limits.releaseWait) ||
      this.limits.releaseWait < 0 ||
      this.limits.releaseWait > 2147483647 ||
      this.limits.historyOutput < this.limits.output
    )
      throw new OrchestrationError("INVALID_LIMIT");
    this.readHandle = makeReader(this, (read) => this.observations.guardRead(read));
  }

  private instant(mode: "required" | "diagnostic" = "diagnostic"): RunInstant {
    const native = performance.now();
    const clock = this.options.clock;
    if (clock) {
      try {
        const host = this.observations.guardRead(() => clock.mono());
        if (Number.isFinite(host)) return { native, host };
        throw new OrchestrationError("INVALID_CLOCK_SAMPLE");
      } catch (error) {
        // Preserve the existing pre-execution host checks, but timing cannot
        // prevent a stop, change an execution outcome or strand a reservation.
        if (mode === "required") throw error;
      }
    }
    return { native };
  }

  private elapsed(start: RunInstant): number {
    const end = this.instant();
    const delta = start.host !== undefined && end.host !== undefined ? end.host - start.host : NaN;
    return Math.max(0, Number.isFinite(delta) ? delta : end.native - start.native);
  }

  /** Takes ownership of the lease, including cleanup on failed open. */
  static open<Extra extends object>(
    options: OwnerPortsAndLimits & SpecDescription<Extra>,
  ): Promise<OwnerController<Extra>>;
  static open(options: OwnerControllerOptions): Promise<OwnerController>;
  static async open<Extra extends object>(
    options: OwnerPortsAndLimits & Partial<SpecDescription<Extra>>,
  ): Promise<OwnerController> {
    const owner = options.owner;
    try {
      requireLeaseResult(owner.assertHeld(), "assertHeld");
      // Capture metadata once from the checked lease. The lease itself remains
      // the live authority for assertHeld() and close().
      const { owner_id, generation } = owner;
      if (typeof owner_id !== "string" || typeof generation !== "string")
        throw new OrchestrationError("INVALID_OWNER_IDENTITY");
      const identity = Object.freeze({ owner_id, generation });
      const createSession = options.createSession;
      if (typeof createSession !== "function")
        throw new OrchestrationError("INVALID_SESSION_FACTORY");
      const { describeSpec, admission, onContextChange } = options;
      // Prototype-based hosts need the original instance (e.g. for private fields).
      const prototype: unknown = Object.getPrototypeOf(options);
      const instance = prototype === null || prototype === Object.prototype ? undefined : options;
      // Read only declared options, including inherited ones, without reading
      // the lease again or invoking getters for unrelated host state.
      const host: OwnerPortsAndLimits = {
        owner,
        createSession,
        admission:
          typeof admission === "function" ? withHostReceiver(admission, instance) : admission,
        onContextChange,
        concurrency: options.concurrency,
        concurrency_by_provider: options.concurrency_by_provider,
        resident_limit: options.resident_limit,
        queue_limit: options.queue_limit,
        grace_turns: options.grace_turns,
        output_chars: options.output_chars,
        history_run_limit: options.history_run_limit,
        history_output_chars: options.history_output_chars,
        release_wait_ms: options.release_wait_ms,
        clock: options.clock,
      };
      const receiver = instance ?? plainHostReceiver(options, host);
      host.createSession = withHostReceiver(createSession, receiver);
      if (typeof onContextChange === "function")
        host.onContextChange = withHostReceiver(onContextChange, receiver);
      if (describeSpec === undefined) return new OwnerController(host, identity, specView);
      if (typeof describeSpec !== "function") throw new OrchestrationError("INVALID_AGENT_SPEC");
      const describe = withHostReceiver(describeSpec, instance);
      return new OwnerController<Extra>(host, identity, (spec) => hostSpecView(spec, describe));
    } catch (error) {
      try {
        closeLease(owner);
      } catch (cleanup) {
        throw new AggregateError(
          [error, cleanup],
          `Owner open failed: ${errorText(error)}; lease cleanup unconfirmed: ${errorText(cleanup)}`,
          { cause: cleanup },
        );
      }
      throw error;
    }
  }

  /** Opt into the existing name-addressed model protocol, after adapter setup
   * validates its own context and options. Generic core Owners keep optional,
   * arbitrary/repeated display names. Success returns the same frozen publisher
   * for this Owner’s lifetime. Binding never renames or consumes history.
   * @internal Hearth's parent tools only; absent from the published types. */
  bindModelCommunication(): ModelPublisher {
    this.assertEffectAllowed();
    if (this.#modelPublisher) return this.#modelPublisher;
    if (!this.#identity.owner_id.trim() || !this.#identity.generation.trim())
      throw new OrchestrationError("UNSUPPORTED_MODEL_OWNER_IDENTITY");
    if (this.limits.resident > COMMUNICATION_LIMITS.agents)
      throw new OrchestrationError("UNSUPPORTED_MODEL_RESIDENT_LIMIT", {
        resident_limit: this.limits.resident,
        limit: COMMUNICATION_LIMITS.agents,
        resolution:
          "The model tool adapter supports at most 16 resident Agents. Lower the host's resident limit before assembling tools.",
      });
    const names = new Set<string>();
    for (const agent of this.agents.values()) {
      if (!isModelAgentName(agent.name) || names.has(agent.name))
        throw new OrchestrationError("UNSUPPORTED_MODEL_AGENT_IDENTITY", {
          reason: isModelAgentName(agent.name) ? "duplicate_name" : "invalid_name",
          resolution:
            "This Owner's retained Agents cannot be addressed by the model protocol. Keep its generic ID-based inspection/cleanup APIs; use a fresh Owner for model tools. No retained facts were renamed or consumed.",
        });
      names.add(agent.name);
    }
    this.#modelPublisher = Object.freeze({
      publishModelResult: this.#publishModelResult.bind(this),
    });
    return this.#modelPublisher;
  }

  private requireRun(id: string): LiveRun<Extra> {
    const run = this.runs.get(id);
    if (!run)
      throw new OrchestrationError("RUN_NOT_FOUND", {
        run_id: id,
        owner_id: this.#identity.owner_id,
      });
    return run;
  }
  private requireAgent(id: string): Agent<Extra> {
    const agent = this.agents.get(id);
    if (!agent)
      throw new OrchestrationError("AGENT_NOT_FOUND", {
        agent_id: id,
        owner_id: this.#identity.owner_id,
      });
    return agent;
  }
  private current(run: LiveRun): boolean {
    return (
      !this.closed &&
      run.record.generation === this.#identity.generation &&
      this.runs.get(run.record.run_id) === run &&
      this.agents.get(run.record.agent_id)?.current === run.record.run_id
    );
  }
  private changed(kind: ContextChange["kind"], run: LiveRun): string {
    this.presentationVersion++;
    const event_id = randomUUID();
    try {
      const result: unknown = this.options.onContextChange?.({
        event_id,
        kind,
        ...this.#identity,
        agent_id: run.record.agent_id,
        run_id: run.record.run_id,
        session_id: run.session?.session_id,
      });
      if (result !== undefined) {
        // Reject async consumers without leaking their rejected promises. This
        // cannot undo side effects or cancel work they started before returning.
        discardNativePromise(result);
        throw new Error("onContextChange must synchronously return undefined");
      }
    } catch (error) {
      throw new OrchestrationError("CONTEXT_CHANGE_FAILED", { error: this.diagnostic(error) });
    }
    return event_id;
  }
  private wake(): void {
    this.presentationVersion++;
    this.observations.requestDrain();
    // A permanent fault can be observed with no execution about to finish
    // (for example, an external history writer fails). Wake queued Runs too.
    if (this.queue.length && this.ownerFaultCode()) this.pump();
  }
  assertEffectAllowed(): void {
    this.observations.assertEffectAllowed();
  }
  validateObservationEntry<T>(read: () => T): T {
    return this.observations.validateEntry(read);
  }
  private historyField<Host extends object, K extends keyof Host>(host: Host, key: K): Host[K] {
    // A property lookup is not an append. Return a plain envelope so the
    // observation guard never needs to inspect an adapter object's `then`.
    try {
      return this.observations.guardRead(() => {
        const value = host[key];
        if (discardNativePromise(value)) throw new Error("Async history property");
        return { value };
      }).value;
    } catch {
      throw new Error("HISTORY_PROPERTY_UNAVAILABLE");
    }
  }
  private diagnostic(error: unknown): string {
    try {
      const detail = this.observations.guardRead(() => errorText(error));
      return detail.trim() ? detail : "Unprintable failure";
    } catch {
      return "Unprintable failure";
    }
  }
  private historyFailed(run: LiveRun, error: unknown): string {
    this.assertEffectAllowed();
    run.quarantine = "history_error";
    this.presentationVersion++;
    // A child writer is local. Only a failed SHARED parent SDK write blocks the owner.
    let shared = false;
    try {
      shared = this.observations.guardRead(
        () => portErrorCode(error) === "PARENT_HISTORY_UNAVAILABLE",
      );
    } catch {
      // An unclassifiable thrown value is not evidence of a shared append failure.
    }
    if (shared) this.latchParentHistoryFailure(error);
    return (run.record.history_error ??= this.diagnostic(error));
  }
  private noteSessionFailure(run: LiveRun, error: unknown): string | undefined {
    this.assertEffectAllowed();
    let code: string | undefined;
    try {
      code = this.observations.guardRead(() => portErrorCode(error));
    } catch {
      // An unreadable execution failure cannot prove initialization was clean.
      return "CHILD_INITIALIZATION_FAILED";
    }
    if (code === "SESSION_UNAVAILABLE") {
      // A delivery can fail after invalid execution facts were recorded. Do
      // not erase that failure (and accidentally settle the Run as completed).
      run.quarantine ??= "session_unavailable";
      run.sessionInputClosed = true;
      this.presentationVersion++;
      const agent = this.requireAgent(run.record.agent_id);
      try {
        const reason = this.observations.guardRead(() => (error as SessionUnavailableError).reason);
        if (typeof reason === "string") agent.sessionDiagnostic = reason;
      } catch {
        // The diagnostic cannot undo quarantine or change its scope.
      }
    }
    return code;
  }
  private track(promise: Promise<void>): void {
    this.assertEffectAllowed();
    const tracked = promise.catch((error: unknown) => {
      this.cleanupUncertain = true;
      this.internalError = this.diagnostic(error);
      this.wake();
    });
    this.tasks.add(tracked);
    // Classification above owns failures; this observer only forgets settled
    // work, including rejection while notifying a watcher. Do not fork an
    // unobserved rejecting promise with finally().
    void tracked.then(
      () => {
        this.tasks.delete(tracked);
      },
      () => {
        this.tasks.delete(tracked);
      },
    );
  }

  private validate(request: SubmitRequest): ValidatedRequest<Extra> {
    const reuse = "resume" in request;
    const allowed = reuse
      ? ["resume", "prompt", "description", "max_turns", "after"]
      : ["prompt", "description", "max_turns", "name", "spec", "after"];
    for (const key of Object.keys(request)) {
      if (allowed.includes(key)) continue;
      if (
        reuse &&
        (["spec", "name", "role", "context_snapshot"].includes(key) ||
          Object.hasOwn(this.agents.get(request.resume)?.specView ?? {}, key))
      ) {
        throw new OrchestrationError("IMMUTABLE_SPEC", {
          key,
          spec: structuredClone(this.requireAgent(request.resume).specView),
        });
      }
      throw new OrchestrationError("UNSUPPORTED_PARAMETER", { key, allowed });
    }
    for (const [key, value, required, max] of [
      ["prompt", request.prompt, true, 131072],
      ["description", request.description, !reuse, 4096],
      ...(!reuse ? [["name", request.name, false, 256]] : []),
    ] as Array<[string, unknown, boolean, number]>) {
      if (
        (required || value !== undefined) &&
        (typeof value !== "string" || !value.trim() || value.length > max)
      ) {
        throw new OrchestrationError("INVALID_PARAMETERS", { key });
      }
    }
    if (
      request.max_turns !== undefined &&
      (!positive(request.max_turns) || request.max_turns > 10000)
    )
      throw new OrchestrationError("INVALID_PARAMETERS", { key: "max_turns" });
    if (!reuse && (!validSpec(request.spec) || !plainSpecData(request.spec)))
      throw new OrchestrationError("INVALID_AGENT_SPEC");
    const ids = request.after;
    if (ids !== undefined) {
      if (
        !Array.isArray(ids) ||
        !ids.length ||
        ids.length > DEPENDENCY_LIMIT ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => typeof id !== "string" || !id)
      )
        throw new OrchestrationError("INVALID_PARAMETERS", {
          key: "after",
          resolution: `after must contain 1-${DEPENDENCY_LIMIT} unique task dependencies; remove duplicate entries.`,
        });
      for (const id of ids) this.requireRun(id);
    }
    return reuse
      ? request
      : {
          ...request,
          specView: this.validateObservationEntry(() => this.projectSpec(request.spec)),
        };
  }
  /** Settled Runs this one waits for, in declaration order. */
  private dependencies(record: RunRecord): string[] {
    return record.after ?? [];
  }
  private blockedBy(run: LiveRun): string[] {
    return run.record.status === "queued"
      ? this.dependencies(run.record).filter((id) => !terminal(this.requireRun(id).record.status))
      : [];
  }

  /** Safe to hand to an observer instead of passing execution controls. */
  get reader(): OwnerReader<Extra> {
    return this.readHandle;
  }
  get identity() {
    return { ...this.#identity };
  }
  /** Monotonic acceptance fact for tool exposure/replacement confirmation.
   * Run records are never evicted; this is not proof of Owner closure. */
  get hasAcceptedRuns(): boolean {
    return this.runs.size > 0;
  }

  /** Conservative UI invalidation hint only. No clock/lease/admission sampling;
   * never reuse it as command authority or a retained task ordinal cache. */
  get presentationRevision(): number {
    return this.presentationVersion;
  }

  /** A synchronous SDK append to the shared parent threw. The SDK may already
   * have changed memory or disk, so this is a sticky safety latch, not rollback. */
  latchParentHistoryFailure(error: unknown): void {
    this.assertEffectAllowed();
    if (this.parentError !== undefined) return;
    // Fault first: even class checks or formatting can call into a host proxy.
    this.parentError = "PARENT_HISTORY_UNAVAILABLE";
    try {
      const detail = this.observations.guardRead(() =>
        errorText(
          portErrorCode(error) === "PARENT_HISTORY_UNAVAILABLE"
            ? error
            : new ParentHistoryError(error),
        ),
      );
      if (detail.trim()) this.parentError = detail;
    } catch {
      // A broken diagnostic cannot make the shared writer usable again.
    }
    this.wake();
  }

  /** Shared gate for anything that must not begin once any peer has observed
   * owner loss: parent-session writes outside Run history (for example, audit appends)
   * and every asynchronous boundary inside execute(). Sticky by design, so
   * apparent recovery cannot admit later work. Inspection, stop,
   * release, result reads and drain all remain available. */
  assertOwnerAvailable(): void {
    this.assertEffectAllowed();
    const fault = this.ownerFault(true);
    if (fault) throw fault;
    try {
      this.assertLeaseHeld();
    } catch (error) {
      this.internalError ??= this.diagnostic(error);
      this.wake();
      throw error;
    }
  }
  /** The lease is a host port probed between decisions and their commits. It
   * runs read-only: an adapter that reenters an Owner effect is refused there
   * and fails the probe, so no decision is committed on changed state. Inside
   * an existing read-only frame the probe shares that frame. */
  private assertLeaseHeld(): void {
    const { owner } = this.options;
    this.observations.guardRead(() => requireLeaseResult(owner.assertHeld(), "assertHeld"));
  }

  private admissionState(): AdmissionState | undefined {
    // Commands retain fail-closed admission/replay semantics. Catch INSIDE the
    // phase so a swallowed nested effect still fails the outer readonly guard.
    return this.validateObservationEntry(() => {
      try {
        return this.readAdmissionState();
      } catch {
        return undefined;
      }
    });
  }
  /** Observation validation is strict: a broken reader is not an Off choice
   * and cannot authorize a successful update/finished/fault publication. */
  private readAdmissionState(): AdmissionState {
    const reader = this.options.admission;
    if (reader === undefined) return { enabled: true, revision: 0 };
    if (typeof reader !== "function") throw new OrchestrationError("INVALID_ADMISSION_STATE");
    const state: unknown = synchronousObservationPort(reader());
    if (!state || typeof state !== "object" || Array.isArray(state))
      throw new OrchestrationError("INVALID_ADMISSION_STATE");
    const { enabled, revision } = state as { enabled?: unknown; revision?: unknown };
    if (
      typeof enabled !== "boolean" ||
      typeof revision !== "number" ||
      !Number.isSafeInteger(revision) ||
      revision < 0
    )
      throw new OrchestrationError("INVALID_ADMISSION_STATE");
    return { enabled, revision };
  }
  private assertNewWorkAdmission(captured: AdmissionState | undefined): void {
    const current = this.admissionState();
    if (!captured?.enabled || !current?.enabled || current.revision !== captured.revision)
      throw new OrchestrationError("DELEGATION_OFF");
  }
  private assertExternalSteerAdmission(): void {
    if (!this.admissionState()?.enabled) throw new OrchestrationError("DELEGATION_OFF");
  }

  submit(request_id: string, input: SubmitRequest): Promise<RunView<Extra>> {
    return this.submitPrepared(request_id, input, (request) => request);
  }

  /** Trusted synchronous preparation, not another queue or request cache.
   * Identity is the caller's explicit input; defaults must be captured by the
   * host before this call. Accepted replay never prepares again. The command
   * signal interrupts waits and new admission, never an already installed Run. */
  submitPrepared<T extends object>(
    request_id: string,
    input: T,
    prepare: (identity: T) => SubmitRequest,
    options: { settle?: SettleOptions; signal?: AbortSignal } = {},
  ): Promise<RunView<Extra>> {
    this.assertEffectAllowed();
    return this.#enqueueCommand(request_id, input, prepare, options, { kind: "submit" });
  }

  // The answer witness travels separately from the preparer's data. No
  // object returned by a public submitter can claim a pending question.
  #enqueueCommand<T extends object>(
    request_id: string,
    input: T,
    prepare: (identity: T) => SubmitRequest,
    options: { settle?: SettleOptions; signal?: AbortSignal },
    intent: AdmissionIntent,
  ): Promise<RunView<Extra>> {
    if (typeof request_id !== "string" || !request_id || request_id.length > 256)
      return Promise.reject(new OrchestrationError("INVALID_REQUEST_ID"));
    // Keep the original signals and target even if identity/admission readers
    // synchronously change the caller's options. Accepted replays need neither.
    const accepted = this.requests.has(request_id);
    const { signal, settle: target } = accepted ? {} : options;
    const settle = target && { agent_id: target.agent_id, ms: target.ms, signal: target.signal };
    // Capture before awaiting another admission; caller mutation cannot drift it.
    let captured: { request: T; request_digest: string };
    try {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
      const encoded = stable(structuredClone(input));
      // Prepare the SAME normalized value whose identity was hashed, so it
      // cannot distinguish omitted/undefined properties or shared references.
      const request = JSON.parse(encoded) as T;
      captured = {
        request,
        request_digest: sha256(`${intent.kind}\n${encoded}`),
      };
    } catch {
      return Promise.reject(new OrchestrationError("INVALID_SUBMIT"));
    }
    const { request_digest } = captured;
    // An answer's revision was already captured before its eligibility probes.
    const admission =
      intent.kind === "answer" ? intent.admission : accepted ? undefined : this.admissionState();
    // A new request for a busy Agent first waits out its ending task, outside
    // the submit tail so other admissions proceed. Identity replays skip it.
    const gate = this.settleGate(settle, admission, signal);
    const releaseDeadline = performance.now() + this.limits.releaseWait;
    const enqueue = (wait?: LifecycleObservationResult): Promise<RunView<Extra>> => {
      // Captured when admission rejects: a release may finish before the catch below runs.
      let releasing: Agent[] = [];
      const submission = this.submitTail.then(async () => {
        const old = this.requests.get(request_id);
        if (old) {
          if (this.requireRun(old).record.request_digest !== request_digest)
            throw new OrchestrationError("REQUEST_CONFLICT");
          return this.view(old); // Owner-local idempotence precedes busy/capacity/error gates.
        }
        if (wait === "aborted") throw new OrchestrationError("TOOL_INTERRUPTED");
        this.assertNewWorkAdmission(admission);
        this.assertSubmissionActive(signal);
        const prepared = prepare(structuredClone(captured.request));
        if (
          discardNativePromise(prepared) ||
          (prepared &&
            (typeof prepared === "object" || typeof prepared === "function") &&
            "then" in prepared)
        )
          throw new OrchestrationError("ASYNC_PREPARE");
        if (!prepared || typeof prepared !== "object" || Array.isArray(prepared))
          throw new OrchestrationError("INVALID_SUBMIT");
        const request = structuredClone(prepared);
        // A trusted preparer can synchronously reenter the host and change the
        // admission revision. Do not allocate a Run after that transition.
        this.assertNewWorkAdmission(admission);
        try {
          return this.admit(request_id, request_digest, request, admission, signal, intent);
        } catch (error) {
          releasing = this.releasingBlockers(error);
          throw error;
        }
      });
      this.submitTail = submission.catch(() => {});
      // A blocker that an explicit kill/release is already freeing (often from an
      // earlier call in the same parallel tool batch) is waited for, bounded and
      // outside the submit tail, then the whole admission reruns. Any other
      // blocker, uncertain cleanup or the deadline returns the latest rejection.
      return submission.catch(async (error: unknown) => {
        const remaining = releaseDeadline - performance.now();
        if (!releasing.length || remaining <= 0) throw error;
        const outcome = await this.observations.observeLifecycle({
          wait_ms: Math.ceil(remaining),
          signal: signal ?? settle?.signal,
          ready: () => releasing.some((agent) => !this.releasing(agent)),
        });
        // Re-enter the tail even on interruption: another caller may already
        // have installed this identity. Only an unaccepted request is refused.
        return enqueue(outcome);
      });
    };
    return gate ? gate.then(enqueue) : enqueue();
  }
  private assertSubmissionActive(signal: AbortSignal | undefined): void {
    if (signal && this.observations.guardRead(() => signal.aborted))
      throw new OrchestrationError("TOOL_INTERRUPTED");
  }
  /** An explicit kill/release under way that may still free its reservation.
   * Uncertain cleanup keeps it, so it is never waited for. */
  private releasing(agent: Agent): boolean {
    return (
      agent.resident &&
      agent.unavailable !== "cleanup_uncertain" &&
      (!!agent.exiting || agent.unavailable === "explicitly_released")
    );
  }
  /** Agents being released that hold what a rejected admission needed. */
  private releasingBlockers(error: unknown): Agent[] {
    if (!(error instanceof OrchestrationError)) return [];
    if (error.code !== "RESIDENT_LIMIT") return [];
    return [...this.agents.values()].filter((agent) => this.releasing(agent));
  }
  /** Finished resident Agents with no pending question or active/uncertain
   * release, whose slots an explicit release can reclaim. */
  private releasableResidentIds(): string[] {
    return [...this.agents.values()]
      .filter(
        (agent) =>
          agent.resident &&
          !agent.current &&
          !agent.question &&
          !agent.release &&
          !agent.unavailable &&
          !agent.exiting,
      )
      .map((agent) => agent.id);
  }
  private checkResidentCapacity(): void {
    const current = [...this.agents.values()].filter((agent) => agent.resident).length;
    if (current < this.limits.resident) return;
    const releasable_agent_ids = this.releasableResidentIds();
    throw new OrchestrationError("RESIDENT_LIMIT", {
      resident_limit: this.limits.resident,
      ...(releasable_agent_ids.length ? { releasable_agent_ids } : {}),
      resolution:
        "All resident slots are in use. Release an idle Agent you no longer need, or wait for one to finish. A slot is freed only after confirmed release.",
    });
  }

  /** Wait (bounded) for an Agent's ending task to settle before a request
   * that needs the Agent idle. Off fails fast rather than waiting. */
  private settleGate(
    settle: SettleOptions | undefined,
    admission: { enabled: boolean } | undefined,
    commandSignal?: AbortSignal,
  ): Promise<LifecycleObservationResult> | undefined {
    if (!settle) return undefined;
    const agent = this.agents.get(settle.agent_id),
      run = agent?.current ? this.runs.get(agent.current) : undefined;
    if (
      !run ||
      terminal(run.record.status) ||
      !(run.record.execution_exited || run.record.stop_reason)
    )
      return undefined;
    if (!admission?.enabled) return Promise.reject(new OrchestrationError("DELEGATION_OFF"));
    const signal =
      commandSignal && settle.signal && commandSignal !== settle.signal
        ? AbortSignal.any([commandSignal, settle.signal])
        : (commandSignal ?? settle.signal);
    return this.waitForRuns([run.record.run_id], {
      mode: "all",
      timeout_ms: settle.ms ?? 30000,
      signal,
    }).then((result) => (signal?.aborted ? "aborted" : result));
  }

  /** Run every fallible preflight before committing the Agent and its Run. */
  private admit(
    request_id: string,
    request_digest: string,
    request: SubmitRequest,
    admission: AdmissionState | undefined,
    signal: AbortSignal | undefined,
    intent: AdmissionIntent,
  ): RunView<Extra> {
    this.assertEffectAllowed();
    this.assertOwnerAvailable();
    this.assertSubmissionActive(signal); // Preparation may have interrupted the command.
    const original = intent.kind === "answer" ? intent.original : undefined;
    // Recheck before capacity/busy diagnostics: a racing answer lost its
    // exact actionable question, not merely a free slot.
    if (
      intent.kind === "answer" &&
      (!original ||
        !("resume" in request) ||
        !canAnswerQuestion(
          this.requireAgent(request.resume),
          original,
          this.communicationHealthy(),
        ))
    )
      throw staleAnswer(original?.record.agent_id);
    const plan = this.planAdmission(request_id, request_digest, this.validate(request), original);
    const { run, reuse } = plan;
    // Ports/clocks may change external authority while planning; no install yet.
    this.assertOwnerAvailable();
    this.assertNewWorkAdmission(admission);
    this.assertSubmissionActive(signal); // Last host check before the callback-free commit.
    if (!reuse) this.checkResidentCapacity();
    this.installAdmission(plan);
    try {
      this.changed(reuse ? "resume" : "submit", run);
    } catch (error) {
      run.quarantine = "context_change_failed";
      this.removeQueued(run.record.run_id);
      this.track(
        this.finish(run, { kind: "error", error: this.diagnostic(error), output: emptyOutput() }),
      );
    } finally {
      run.announcing = undefined;
    }
    if (this.closing) this.stop(run.record.run_id);
    this.pump();
    this.wake();
    return this.view(run.record.run_id);
  }

  private requirePendingQuestion(agent_id: string, question_id: string): LiveRun {
    const agent = this.requireAgent(agent_id),
      original = agent.question ? this.requireRun(agent.question.run_id) : undefined;
    if (
      !original ||
      actionableQuestionId(agent, original, this.communicationHealthy()) !== question_id
    )
      throw staleAnswer(agent_id);
    return original;
  }

  private checkAdmissionBudget(): void {
    if (
      this.runs.size >= this.limits.historyRuns ||
      this.limits.output >
        this.limits.historyOutput - this.retainedOutputChars - this.reservedOutputChars
    ) {
      throw new OrchestrationError("OWNER_HISTORY_LIMIT", {
        agents: this.agents.size,
        runs: this.runs.size,
        requests: this.requests.size,
        run_limit: this.limits.historyRuns,
        retained_output_chars: this.retainedOutputChars,
        reserved_output_chars: this.reservedOutputChars,
        output_char_limit: this.limits.historyOutput,
        resolution:
          "Retained Runs are never evicted. Close this Owner and confirm closure before opening a new one.",
      });
    }
    if (this.queue.length >= this.limits.queue)
      throw new OrchestrationError("QUEUE_FULL", {
        queued: this.queue.length,
        queue_limit: this.limits.queue,
        resolution: "The queue is full. Wait for room before retrying.",
      });
  }

  private planAdmission(
    request_id: string,
    request_digest: string,
    request: ValidatedRequest<Extra>,
    original: LiveRun | undefined,
  ): AdmissionPlan<Extra> {
    // Final admission also covers direct core callers and requests queued before
    // adapter binding. Accepted-request replay happens before this new-work path.
    if (this.#modelPublisher && !("resume" in request)) {
      if (!isModelAgentName(request.name))
        throw new OrchestrationError("INVALID_MODEL_AGENT_NAME", {
          key: "name",
          resolution:
            "This Owner is bound to model tools. Use a unique lowercase ASCII nickname of 1–24 characters (letters, digits and hyphens, starting with a letter).",
        });
      if ([...this.agents.values()].some((agent) => agent.name === request.name))
        throw new OrchestrationError("AGENT_EXISTS", {
          agent: request.name,
          key: "agent",
          resolution: AGENT_EXISTS_RESOLUTION,
        });
    }
    this.checkAdmissionBudget();
    const reuse = "resume" in request;
    // A generic unbound Owner keeps the caller's display name (including none);
    // only explicitly bound model integrations require name-addressable Agents.
    const agent: Agent<Extra> = reuse
      ? this.requireAgent(request.resume)
      : {
          id: randomUUID(),
          name: request.name ?? "",
          spec: request.spec, // Already detached from the preparer before validation.
          resident: true,
          specView: request.specView,
          inbox: [],
          limits: { max_turns: request.max_turns },
        };
    if (agent.current) throw new OrchestrationError("AGENT_BUSY", { run_id: agent.current });
    // An Agent lives until kill. One whose first task never started has no
    // session yet; its next task creates it.
    if (reuse && (agent.unavailable || agent.release || agent.exiting)) {
      throw new OrchestrationError("AGENT_UNAVAILABLE", {
        agent_id: agent.id,
        reason: unavailableReason(agent) ?? (agent.exiting ? "exiting" : undefined),
      });
    }
    if (!original && agent.question)
      throw new OrchestrationError("PENDING_QUESTION", { run_id: agent.question.run_id });
    // The clock is a host read. It may not bind model tools between the new
    // Agent's name check and its installation.
    const mono = this.instant("required");
    const record: RunRecord = {
      ...this.#identity,
      run_id: randomUUID(),
      agent_id: agent.id,
      request_id,
      request_digest,
      enqueue_sequence: this.sequence + 1,
      name: agent.name,
      spec: agent.spec, // Fixed at creation; only detached projections leave the Owner.
      prompt: request.prompt,
      description: original?.record.description ?? request.description ?? "Follow-up task",
      max_turns: request.max_turns ?? agent.limits.max_turns ?? 256,
      ...(request.after ? { after: [...request.after] } : {}),
      input_entered: false,
      status: "queued",
      phase: "queued",
      execution_exited: false,
      turns: 0,
      limit_reached: false,
      cleanup_errors: [],
      discarded_inputs: [],
    };
    const run: LiveRun<Extra> = {
      record,
      output: emptyOutput(),
      specView: agent.specView,
      submittedMono: mono,
      inputOpen: false,
      active: false,
      outputReserved: true,
      inputs: new Set(),
      inputCount: 0,
      reportCount: 0,
      finished_presented: false,
      hadSession: !!agent.session,
      session: agent.session,
    };
    return { agent, run, reuse };
  }
  /** Callback-free commit: every fallible clone/preflight/clock read is done. */
  private installAdmission({ agent, run }: AdmissionPlan<Extra>): void {
    const record = run.record;
    agent.current = record.run_id;
    run.announcing = true;
    if (agent.question) agent.question.reserved_by = record.run_id;
    this.agents.set(agent.id, agent);
    this.reservedOutputChars += this.limits.output;
    this.runs.set(record.run_id, run);
    this.requests.set(record.request_id, record.run_id);
    this.queue.push(record.run_id);
    this.sequence = record.enqueue_sequence;
  }

  private removeQueued(id: string): void {
    this.assertEffectAllowed();
    const index = this.queue.indexOf(id);
    if (index >= 0) this.queue.splice(index, 1);
  }
  /** A queued Run whose fixed dependency settled without completing can never
   * start, so fail it now: neither its other dependencies nor a free execution
   * slot can change that. Its own settlement pumps again, failing successors. */
  private failDoomed(): void {
    for (const id of [...this.queue]) {
      if (!this.communicationHealthy()) return;
      const run = this.requireRun(id);
      if (
        run.record.status !== "queued" ||
        run.announcing ||
        run.record.stop_reason ||
        !this.queue.includes(id)
      )
        continue;
      const unmet = this.dependencies(run.record)
        .map((dep) => this.requireRun(dep).record)
        .find((dep) => terminal(dep.status) && dep.status !== "completed");
      if (!unmet) continue;
      try {
        this.assertLeaseHeld();
      } catch (error) {
        this.internalError = this.diagnostic(error);
        this.wake();
        return;
      }
      this.removeQueued(id);
      this.failDependency(run, unmet);
    }
  }
  private failDependency(run: LiveRun, dependency: RunRecord): void {
    // Model-visible through the task's error: name the Agent and its status,
    // never a Run ID.
    const status = dependency.status;
    this.failBeforeStart(run, {
      reason: "dependency_not_completed",
      error: `DEPENDENCY_NOT_COMPLETED: ${dependency.name || dependency.spec.role || "Agent"} (${status})`,
    });
  }
  private failBeforeStart(run: LiveRun, failure: NonNullable<LiveRun["prestartFailure"]>): void {
    run.prestartFailure = failure;
    this.track(this.finish(run, { kind: "error", error: failure.error, output: run.output }));
  }
  private concurrencyFor(provider: string): number {
    return this.concurrencyByProvider.get(provider) ?? this.limits.concurrency;
  }
  /** Shared production projection; tests independently fold active Run flags. */
  private providerActivity() {
    const providers = new Map<
      string,
      { provider: string; active: number; queued: number; limit: number }
    >();
    const rowFor = (run: LiveRun) => {
      const provider = run.record.spec.provider;
      let row = providers.get(provider);
      if (!row) {
        row = { provider, active: 0, queued: 0, limit: this.concurrencyFor(provider) };
        providers.set(provider, row);
      }
      return row;
    };
    for (const run of this.runs.values()) if (run.active) rowFor(run).active++;
    // A prestart failure may still be finalizing with status queued after it
    // left the scheduling queue; count membership, not that transient status.
    for (const id of this.queue) rowFor(this.requireRun(id)).queued++;
    return providers;
  }
  /** Per-projection snapshot, only needed when a row could have a queue wait. */
  private projectionActivity(runs: Iterable<LiveRun>): ProviderActivity {
    for (const run of runs)
      if (run.record.status === "queued" && !run.record.execution_exited)
        return this.providerActivity();
    return new Map();
  }
  private queuedFor(
    run: LiveRun,
    healthy: boolean,
    providers: ProviderActivity,
  ): RunView["queued_for"] {
    if (
      !healthy ||
      run.record.status !== "queued" ||
      run.record.stop_reason ||
      run.record.execution_exited
    )
      return undefined;
    const dependencies = this.dependencies(run.record).map((id) => this.requireRun(id).record);
    // A doomed Run needs neither its other dependencies nor a provider slot.
    if (dependencies.some((dep) => terminal(dep.status) && dep.status !== "completed"))
      return undefined;
    if (dependencies.some((dep) => !terminal(dep.status))) return "dependencies";
    const provider = run.record.spec.provider;
    return (providers.get(provider)?.active ?? 0) >= this.concurrencyFor(provider)
      ? "capacity"
      : undefined;
  }
  private pump(): void {
    this.assertEffectAllowed();
    // Shutdown stops queued work. A sticky Owner fault instead settles work
    // that can never start; it does not claim that any live resource was released.
    if (this.pumping || !this.queue.length || this.closing || this.closed) return;
    // Scan retained Runs once, not once per queue slot. Synchronous exits update
    // this transient map and recursive pump calls leave scheduling to this pass.
    const activeByProvider = new Map(
      [...this.providerActivity()].map(([provider, row]) => [provider, row.active]),
    );
    this.pumping = activeByProvider;
    try {
      this.failDoomed();
      while (this.queue.length && !this.closing && !this.closed) {
        const fault = this.ownerFaultCode();
        // Faulted Runs need neither dependency readiness nor a provider slot.
        // Otherwise choose FIFO among ready Runs with room in their provider.
        // A saturated provider must not block another provider's ready work.
        // Skipped Runs keep their queue place and hold no execution slot.
        const index = this.queue.findIndex((id) => {
          const run = this.requireRun(id);
          const provider = run.record.spec.provider;
          return (
            !run.announcing &&
            !run.record.stop_reason &&
            (fault !== undefined ||
              ((activeByProvider.get(provider) ?? 0) < this.concurrencyFor(provider) &&
                !this.blockedBy(run).length))
          );
        });
        if (index < 0) return;
        if (!fault) {
          // A reentrant lease adapter cannot move the queue under this index.
          try {
            this.assertLeaseHeld();
          } catch (error) {
            this.internalError = this.diagnostic(error);
            this.wake();
            continue; // Settle the queue without probing the lost lease again.
          }
        }
        const run = this.requireRun(this.queue.splice(index, 1)[0]!);
        if (run.record.status !== "queued") continue;
        if (fault) {
          this.failBeforeStart(run, { reason: "owner_blocked", error: fault });
          continue;
        }
        // Defensive: failDoomed already removed Runs with an unmet settled dependency.
        const unmet = this.dependencies(run.record)
          .map((id) => this.requireRun(id).record)
          .find((dep) => dep.status !== "completed");
        if (unmet) {
          this.failDependency(run, unmet);
          continue;
        }
        run.active = true;
        this.active++;
        const provider = run.record.spec.provider;
        activeByProvider.set(provider, (activeByProvider.get(provider) ?? 0) + 1);
        run.record.status = "running";
        run.record.phase = "initializing";
        this.presentationVersion++;
        this.track(this.execute(run));
      }
    } finally {
      this.pumping = undefined;
    }
  }
  private output(run: LiveRun, value: Output): boolean {
    this.assertEffectAllowed();
    if (!validOutput(value)) {
      run.quarantine = "invalid_execution_facts";
      run.record.cleanup_errors.push("INVALID_OUTPUT");
      this.presentationVersion++;
      return false;
    }
    const revision = value.revision ?? 0,
      previous = run.output.revision ?? 0;
    if (revision < previous) return false;
    if (
      revision === previous &&
      (value.total_chars < run.output.total_chars || !value.text.startsWith(run.output.text))
    )
      return false;
    const bounded = boundedOutput(value.text, this.limits.output);
    run.output = {
      ...bounded,
      total_chars: value.total_chars,
      truncated: value.truncated || bounded.truncated,
      revision,
    };
    this.presentationVersion++;
    return true;
  }
  private outputDelta(run: LiveRun, value: OutputDelta): void {
    // Effect guard is deliberately before inspecting any adapter-owned fields.
    this.assertEffectAllowed();
    try {
      if (!value || typeof value !== "object") throw new OrchestrationError("INVALID_OUTPUT_DELTA");
      const { type, revision } = value;
      if (
        !Number.isSafeInteger(revision) ||
        revision < 0 ||
        Object.keys(value).some(
          (key) =>
            !["type", "revision", ...(type === "append" ? ["text"] : ["max_chars"])].includes(key),
        )
      )
        throw new OrchestrationError("INVALID_OUTPUT_DELTA");
      if (type === "reset") {
        const cap = value.max_chars === undefined ? this.limits.output : value.max_chars;
        if (revision <= (run.output.revision ?? 0) || !Number.isSafeInteger(cap) || cap < 0)
          throw new OrchestrationError("INVALID_OUTPUT_DELTA");
        run.output = new OutputBuffer(Math.min(this.limits.output, cap), revision);
        this.presentationVersion++;
      } else if (
        type === "append" &&
        run.output instanceof OutputBuffer &&
        run.output.revision === revision &&
        typeof value.text === "string"
      ) {
        run.output.append(value.text);
        if (value.text.length) this.presentationVersion++;
      } else throw new OrchestrationError("INVALID_OUTPUT_DELTA");
    } catch (error) {
      run.quarantine = "invalid_execution_facts";
      run.record.cleanup_errors.push("INVALID_OUTPUT_DELTA");
      this.presentationVersion++;
      throw error;
    }
  }
  private wrapUp(run: LiveRun): void {
    this.assertEffectAllowed();
    if (run.record.limit_reached || run.record.stop_reason || run.record.execution_exited) return;
    run.record.limit_reached = true;
    if (run.sessionInputClosed) return;
    try {
      this.prepareInput(run, softBudgetMessage, "soft_budget");
      this.deliverPreparedInput(run, softBudgetMessage, "soft_budget");
    } catch (error) {
      run.record.cleanup_errors.push(`SOFT_BUDGET_MESSAGE_REJECTED: ${this.diagnostic(error)}`);
    }
  }
  private async execute(run: LiveRun): Promise<void> {
    this.assertEffectAllowed();
    const agent = this.requireAgent(run.record.agent_id);
    try {
      run.executionStartedMono = this.instant("required");
    } catch (error) {
      // No session operation has begun. A clock cannot report session usage,
      // quarantine the Agent, or make cleanup uncertain by throwing a port error.
      let detail = "START_CLOCK_FAILED";
      try {
        detail = this.observations.guardRead(() => errorText(error));
      } catch {
        // Formatting the host's diagnostic is also a read, never an Owner effect.
      }
      return this.finish(run, { kind: "error", error: detail, output: run.output });
    }
    let facts: ExecutionFacts;
    try {
      const existing = agent.session;
      const port =
        existing ??
        (await this.options.createSession({
          agent_id: agent.id,
          name: agent.name,
          spec: structuredClone(agent.spec),
        }));
      // Settled while the factory was pending: never run a settled Run, and a
      // session created for it belongs to no Agent, so dispose it here.
      if (run.record.execution_exited) {
        if (port !== existing) await this.disposeOrphan(run, port);
        return;
      }
      agent.session = run.session = port;
      // Session creation can await arbitrary SDK initialization. Recheck even
      // without a journal, and keep owner loss out of child-history diagnosis.
      this.assertOwnerAvailable();
      if (!run.record.stop_reason) {
        try {
          const history = this.historyField(port, "history");
          run.history = history;
          if (history) {
            const identity = {
              owner_id: run.record.owner_id,
              generation: run.record.generation,
              agent_id: agent.id,
              run_id: run.record.run_id,
            };
            const expected = this.observations.guardRead(() => {
              // Reading the adapter's identity is not a journal write. Even a
              // throwing accessor cannot diagnose damage to the shared parent.
              try {
                const session_id = port.session_id;
                if (typeof session_id === "string") return { ...identity, session_id };
              } catch {
                // An unreadable session cannot bind a history boundary.
              }
              throw new Error("INVALID_HISTORY_SESSION");
            });
            const begin = this.historyField(history, "begin");
            const written = Reflect.apply(begin, history, [identity, historySpec(run.record.spec)]);
            run.record.history_ref = await projectPortResult(written, (start) =>
              this.observations.guardRead(() => projectHistoryBegin(start, expected)),
            );
          }
        } catch (error) {
          // A rejected begin is still an async boundary. Prefer a sticky/shared
          // owner loss over misclassifying this Run as a damaged child writer.
          this.assertOwnerAvailable();
          return this.finish(run, {
            kind: "error",
            error: this.historyFailed(run, error),
            output: run.output,
          });
        }
        // begin() is another async boundary. A peer may have latched owner loss
        // while this writer was awaiting it; no prompt may be admitted after.
        this.assertOwnerAvailable();
      }
      if (run.record.stop_reason) {
        facts = { kind: "aborted", output: emptyOutput() };
      } else {
        this.assertOwnerAvailable();
        if (run.record.execution_exited) return; // Settled during begin(); its cleanup owns the session.
        run.record.phase = "executing";
        run.inputOpen = true;
        this.presentationVersion++;
        const callbacks: RunCallbacks = {
          inputEntered: () => {
            this.assertEffectAllowed();
            if (!this.current(run) || run.record.execution_exited) return;
            run.record.input_entered = true;
            if (agent.inbox.length) {
              run.record.delivered_updates = agent.inbox.length;
              agent.inbox.length = 0;
            }
            this.presentationVersion++;
            if (agent.question?.reserved_by === run.record.run_id) agent.question = undefined;
          },
          output: (value) => {
            this.assertEffectAllowed();
            if (this.current(run) && !run.record.execution_exited) this.output(run, value);
          },
          outputDelta: (value) => {
            this.assertEffectAllowed();
            if (this.current(run) && !run.record.execution_exited) this.outputDelta(run, value);
          },
          runtime: (value) => {
            this.assertEffectAllowed();
            if (!this.current(run) || run.record.execution_exited) return;
            let next: RunTelemetry | undefined;
            try {
              next = normalizeRuntime(structuredClone(value));
            } catch {
              return;
            }
            if (!next) return;
            const previous = run.runtime;
            run.runtime = {
              activity: next.activity,
              context: next.context ?? previous?.context,
              usage: next.usage ? cumulativeUsage(previous?.usage, next.usage) : previous?.usage,
            };
            this.presentationVersion++;
          },
          drain: (waiting_for) => {
            this.assertEffectAllowed();
            if (
              !this.current(run) ||
              run.record.execution_exited ||
              !["deliveries", "sdk_idle"].includes(waiting_for)
            )
              return;
            run.drain = { waiting_for, startedMono: run.drain?.startedMono ?? this.instant() };
            this.presentationVersion++;
          },
          turnStart: () => {
            this.assertEffectAllowed();
            if (!this.current(run) || run.record.execution_exited) return;
            run.record.turns++;
            run.turnStarted = this.instant();
            this.presentationVersion++;
            if (run.record.turns > run.record.max_turns + this.limits.grace) {
              run.record.limit_reached = true;
              this.requestStop(run, "hard_budget");
            } else if (run.record.turns > run.record.max_turns) this.wrapUp(run);
          },
          turnEnd: (continuing) => {
            this.assertEffectAllowed();
            if (!this.current(run)) return;
            // Kept until the next turn starts or execution exits, so the UI reads
            // "time since the last turn began" instead of blinking out between turns.
            if (continuing && run.record.turns >= run.record.max_turns) this.wrapUp(run);
          },
          question: (text) => {
            this.assertCommunicationOpen(run);
            const result = recordFirstQuestion(run, text);
            if (result === "recorded") this.presentationVersion++;
            return result;
          },
          update: (text) => {
            this.assertCommunicationOpen(run);
            enqueueUpdate(this.updates, run, text);
            const number = ++run.reportCount;
            this.wake(); // Observer errors cannot undo an accepted child update.
            return number;
          },
          hostFeedback: (message) => {
            this.assertEffectAllowed();
            const open = this.communicationOpen(run);
            if (enqueueHostFeedback(this.updates, run, message, open)) this.wake();
          },
        };
        // task_prompt carries the parent's instructions, including joined
        // messages. Dependency output is reference material, not an instruction.
        const updates = updatesText(agent.inbox);
        run.promptComposed = true;
        const first = !agent.prompted;
        agent.prompted = true;
        const instructions = [updates, run.record.prompt].filter(Boolean).join("\n\n");
        const task = [
          updates,
          handoffText(
            this.dependencies(run.record).map((id) => this.requireRun(id)),
            16384,
          ),
          run.record.prompt,
        ]
          .filter(Boolean)
          .join("\n\n");
        const prompt =
          first && run.record.spec.context_snapshot
            ? `${run.record.spec.context_snapshot}\n\n${task}`
            : task;
        run.sessionRunAttempted = true;
        facts = await port.run(prompt, callbacks, {
          owner_id: run.record.owner_id,
          generation: run.record.generation,
          agent_id: run.record.agent_id,
          run_id: run.record.run_id,
          task: taskOrdinal(run, [...this.runs.values()]),
          task_prompt: instructions,
        });
      }
    } catch (error) {
      const code = this.noteSessionFailure(run, error);
      let usage: UsageLedger | undefined;
      if (code === "SESSION_UNAVAILABLE") {
        // A quarantined session may still have billed for what it did stream.
        try {
          usage = this.observations.guardRead(() =>
            normalizeLedger((error as SessionUnavailableError).usage),
          );
        } catch {
          // Keep the observed floor without claiming an unreadable final bill is complete.
          if (run.runtime?.usage) usage = { ...run.runtime.usage, partial: [...USAGE_COMPONENTS] };
        }
      }
      // Record the affected writer's uncertainty without poisoning healthy peers.
      try {
        const localError = run.history && this.historyField(run.history, "error");
        if (typeof localError === "string" && localError) this.historyFailed(run, localError);
      } catch (historyError) {
        this.historyFailed(run, historyError);
      }
      const detail = this.diagnostic(error);
      if (code === "CHILD_INITIALIZATION_FAILED") {
        this.cleanupUncertain = true;
        agent.unavailable = run.quarantine = "cleanup_uncertain";
        run.record.cleanup_errors.push(detail);
      }
      facts = { kind: "error", error: detail, output: run.output, usage };
    }
    await this.finish(run, facts);
  }

  /** A session no Agent owns. Unconfirmed shutdown keeps the Owner fail-closed. */
  private async disposeOrphan(run: LiveRun, port: AgentSessionPort): Promise<void> {
    const errors = await disposalErrors(port, (error) => this.diagnostic(error));
    if (!errors.length) return;
    run.record.cleanup_errors.push(...errors);
    this.cleanupUncertain = true;
    this.presentationVersion++;
    this.wake();
  }
  private async finish(run: LiveRun, facts: ExecutionFacts): Promise<void> {
    this.assertEffectAllowed();
    if (!this.current(run) || run.record.execution_exited) return;
    run.inputOpen = false;
    run.record.execution_exited = true;
    run.record.phase = "finalizing";
    run.turnStarted = undefined;
    if (run.active) {
      run.active = false;
      this.active--;
      const provider = run.record.spec.provider;
      if (this.pumping) this.pumping.set(provider, (this.pumping.get(provider) ?? 0) - 1);
    }
    let agent: Agent;
    const stopped = run.record.stop_reason;
    let accrued = false;
    let inputMissing = false;
    try {
      // Seal the private append buffer BEFORE touching possibly hostile final
      // facts. Even the finalization-error/history path must carry plain Output.
      if (run.output instanceof OutputBuffer) run.output = run.output.snapshot();
      if (run.executionStartedMono !== undefined)
        run.record.execution_elapsed_ms = this.elapsed(run.executionStartedMono);
      const normalized = normalizeFacts(facts, run.output);
      facts = normalized.facts;
      if (normalized.invalid) run.quarantine = "invalid_execution_facts";
      // A port may preserve a new SDK stop reason before this controller knows
      // its semantics. Only Pi's explicit normal terminal reasons can support a
      // successful outcome; absence remains compatible with non-SDK ports.
      if (
        facts.kind === "success" &&
        facts.model_stop_reason &&
        !["stop", "toolUse"].includes(facts.model_stop_reason)
      )
        facts = {
          ...facts,
          kind: "error",
          error:
            facts.error ??
            (facts.model_stop_reason === "length"
              ? "MODEL_OUTPUT_LIMIT"
              : `UNEXPECTED_MODEL_STOP_REASON: ${facts.model_stop_reason}`),
        };
      if (!this.output(run, facts.output)) {
        // Different messages may replace each other; a final report may not erase
        // the last observed prefix within the SAME message revision.
        run.output = {
          text: run.output.text,
          total_chars: run.output.total_chars,
          revision: run.output.revision,
          truncated: true,
        };
        run.quarantine = "output_uncertain";
        run.record.cleanup_errors.push("EXECUTION_OUTPUT_REGRESSED");
        if (facts.kind === "success")
          facts = { ...facts, kind: "error", error: "EXECUTION_OUTPUT_REGRESSED" };
      }
      if (run.quarantine === "invalid_execution_facts")
        facts = { ...facts, kind: "error", error: "INVALID_EXECUTION_FACTS" };
      run.record.usage = facts.usage
        ? cumulativeUsage(run.runtime?.usage, facts.usage)
        : run.runtime?.usage;
      run.record.model_stop_reason = facts.model_stop_reason;
      // Settling is the one moment a Run's usage becomes final, so accruing here
      // reports every Run exactly once, including the stopped and failed ones,
      // which cost real money, and the ones whose result the model never fetches.
      // Already split by responding model: the port sees each response, this
      // only rolls settled Runs together. Attributing here would bill a router
      // alias instead of whatever answered behind it.
      const contribution =
        run.record.usage ??
        (run.sessionRunAttempted
          ? { ...emptyLedger(), partial: [...USAGE_COMPONENTS] }
          : undefined);
      this.unreported = mergeLedgers(this.unreported, contribution);
      accrued = true;
      agent = this.requireAgent(run.record.agent_id);
      if (agent.question?.reserved_by === run.record.run_id && !run.record.input_entered)
        agent.question.reserved_by = undefined;
      // Execution has exited: inputEntered can no longer change. Resolve the
      // success witness before any observer sees this outcome during drain.
      inputMissing = facts.kind === "success" && !run.record.input_entered;
      run.record.outcome = {
        status:
          stopped === "stop_requested"
            ? "stopped"
            : stopped === "hard_budget" || facts.kind !== "success" || inputMissing
              ? "failed"
              : run.question
                ? "needs_input"
                : "completed",
        model_stop_reason: facts.model_stop_reason,
        reason:
          stopped === "hard_budget"
            ? "turn_limit"
            : stopped
              ? undefined
              : inputMissing
                ? "input_not_observed"
                : facts.model_stop_reason === "length"
                  ? "output_limit"
                  : run.quarantine === "context_change_failed"
                    ? "context_change_failed"
                    : run.prestartFailure
                      ? run.prestartFailure.reason
                      : facts.kind === "aborted"
                        ? "unexpected_abort"
                        : facts.kind === "error"
                          ? "execution_error"
                          : undefined,
        error: facts.error?.slice(0, 2048),
        question: run.question,
        limit_reached: run.record.limit_reached,
        ...(run.record.stop_source ? { stop_source: run.record.stop_source } : {}),
      };
    } catch (error) {
      // A synchronous finalization fault (internal bug or a hostile getter in
      // the port's facts) must not wedge this Run in "finalizing" with its
      // output reservation held forever. Execution exit is already confirmed,
      // so settle it failed: quarantine the Agent so the tail releases it.
      // Never touch `facts` again: they may be what threw.
      run.quarantine = "finalization_failed";
      const detail = `FINALIZATION_FAILED: ${this.diagnostic(error)}`;
      run.record.cleanup_errors.push(detail);
      if (!accrued) {
        // The final report is unknown: keep the observed floor, marked partial
        // in every component, and still report it once. Unknown usage is never
        // zero-filled, in this Run or in the parent's roll-up.
        run.record.usage = {
          ...structuredClone(run.runtime?.usage ?? emptyLedger()),
          partial: [...USAGE_COMPONENTS],
        };
        try {
          this.unreported = mergeLedgers(this.unreported, run.record.usage);
        } catch {
          this.unreported = {
            ...(this.unreported ?? emptyLedger()),
            partial: [...USAGE_COMPONENTS],
          };
        }
      }
      agent = this.requireAgent(run.record.agent_id);
      run.record.outcome = {
        status: stopped === "stop_requested" ? "stopped" : "failed",
        model_stop_reason: run.record.model_stop_reason,
        reason: "finalization_failed",
        error: detail.slice(0, 2048),
        question: run.question,
        limit_reached: run.record.limit_reached,
        ...(run.record.stop_source ? { stop_source: run.record.stop_source } : {}),
      };
    }
    // Composing a prompt does not confirm its entry; never transfer unacknowledged joins.
    run.record.discarded_inputs.push(...agent.inbox.splice(0));
    // A freed execution slot belongs to healthy peers, even while this Run's
    // input/finalization/isolated session cleanup drains. Its own Agent stays busy.
    this.wake();
    this.pump();
    // No new input can be accepted now. Already accepted async deliveries must
    // settle before SDK queue clearing or reuse. A hung delivery keeps ownership.
    // Each settle-path await is observable (stats().finalizing_waits) so a
    // wedged finalization is diagnosable without weakening its fail-closed hold.
    run.finalizeWait = { wait: "inputs", startedMono: this.instant() };
    this.presentationVersion++;
    try {
      await Promise.all([...run.inputs]);
    } finally {
      run.finalizeWait = undefined;
      this.presentationVersion++;
    }
    // An unstarted Run owns no executor input, even a stopped queued answer
    // on a reused session.
    if (run.session && run.executionStartedMono !== undefined) {
      try {
        // Validate a single snapshot before recording any discarded messages.
        const cleared = run.session.clearInputs();
        const messages = Array.isArray(cleared) ? [...cleared] : undefined;
        if (!messages || messages.some((message) => typeof message !== "string")) {
          discardNativePromise(cleared);
          throw new Error("INVALID_CLEARED_INPUTS");
        }
        run.record.discarded_inputs.push(...messages);
      } catch (error) {
        if (this.noteSessionFailure(run, error) !== "SESSION_UNAVAILABLE")
          run.quarantine = "input_cleanup_uncertain";
        run.record.cleanup_errors.push(this.diagnostic(error));
      }
    }
    if (inputMissing) run.quarantine = "input_not_observed";
    // A task stopped or failed by its dependencies before taking input leaves
    // the Agent in place; only a failed initialization or quarantine ends it.
    if (
      run.quarantine ||
      (!run.hadSession &&
        !run.record.input_entered &&
        !run.record.stop_reason &&
        !run.prestartFailure)
    ) {
      run.cleanup = this.releaseAgent(agent, run.quarantine ?? "initialization_failed", run);
      run.finalizeWait = { wait: "release", startedMono: this.instant() };
      this.presentationVersion++;
      try {
        await run.cleanup;
      } finally {
        run.finalizeWait = undefined;
        this.presentationVersion++;
      } // Known cleanup facts precede optional history metadata.
    }
    const finished: RunRecord = {
      ...run.record,
      status: run.record.outcome.status,
      phase: "settled",
      result: describeResult(run.record.run_id, run.output),
      elapsed_ms: this.elapsed(run.submittedMono),
    };
    const history = run.history;
    if (finished.history_ref && history) {
      try {
        // An earlier loss is sticky even if the lock path later looks healthy.
        if (this.internalError !== undefined)
          throw new OrchestrationError("OWNER_INTERNAL_ERROR", { error: this.internalError });
        try {
          this.assertLeaseHeld();
        } catch (error) {
          // Loss of shared authority blocks the entire owner, not only this
          // child writer. Skip the write, but still settle proven-exited work
          // and its output reservation; never leave it stuck in finalizing.
          this.internalError ??= this.diagnostic(error);
          throw new OrchestrationError("OWNER_INTERNAL_ERROR", { error: this.internalError });
        }
        run.finalizeWait = { wait: "history", startedMono: this.instant() };
        this.presentationVersion++;
        try {
          const start = finished.history_ref;
          const finish = this.historyField(history, "finish");
          const written = Reflect.apply(finish, history, [
            { ...start },
            { ...finished.outcome! },
            {
              text: run.output.text,
              total_chars: run.output.total_chars,
              truncated: run.output.truncated,
              revision: run.output.revision,
            },
            structuredClone(finished.usage),
          ]);
          finished.history_ref = await projectPortResult(written, (end) =>
            this.observations.guardRead(() => projectHistoryFinish(end, start)),
          );
        } finally {
          run.finalizeWait = undefined;
          this.presentationVersion++;
        }
      } catch (error) {
        finished.history_error = this.historyFailed(run, error);
      }
    }
    // Input drain and history no longer need this per-Run reference. The Agent
    // or an in-flight release owns the port, never the retained result record.
    run.history = undefined;
    run.session = undefined;
    if (run.outputReserved) {
      this.reservedOutputChars -= this.limits.output;
      this.retainedOutputChars += run.output.text.length;
      run.outputReserved = false;
    }
    run.record = finished; // Completion is live state, NOT a durability promise.
    if (run.quarantine && !agent.release) {
      run.cleanup = this.releaseAgent(agent, run.quarantine, run);
      this.track(run.cleanup); // Volatile results may be observed while cleanup drains.
    }
    if (
      run.record.status === "needs_input" &&
      agent.session &&
      !agent.unavailable &&
      !agent.exiting
    )
      agent.question = { run_id: run.record.run_id };
    agent.current = undefined;
    if (agent.exiting && !agent.release)
      this.track(this.releaseAgent(agent, "explicitly_released"));
    if (agent.cleanupComplete) agent.resident = false;
    run.settled_seq = ++this.settledSeq;
    this.wake();
    this.pump();
  }
  /** Existing child work keeps communication through Off, but never after its
   * own gate closes. Unlike ordinary telemetry, a rejected call cannot succeed. */
  private communicationOpen(run: LiveRun): boolean {
    return (
      this.current(run) &&
      run.inputOpen &&
      !run.record.execution_exited &&
      !run.record.stop_reason &&
      run.record.status === "running"
    );
  }

  private assertCommunicationOpen(run: LiveRun): void {
    this.assertEffectAllowed();
    if (!this.communicationOpen(run)) throw new OrchestrationError("RUN_INPUT_CLOSED");
  }

  /** Explicit question continuation. Bind eligibility at invocation, never wait
   * for a currently running task to become a future question. Request replay
   * still wins, but a different request must reserve the exact same reference. */
  answer(
    request_id: string,
    agent_id: string,
    question_id: string,
    answer: string,
    options: { prepare?: () => void; signal?: AbortSignal } = {},
  ): Promise<RunView<Extra>> {
    this.assertEffectAllowed();
    return this.answerQuestion(request_id, agent_id, question_id, answer, options);
  }
  private async answerQuestion(
    request_id: string,
    agent_id: string,
    question_id: string,
    answer: string,
    options: { prepare?: () => void; signal?: AbortSignal },
  ): Promise<RunView<Extra>> {
    if (!isQuestionId(question_id)) throw new OrchestrationError("INVALID_QUESTION_ID");
    if (typeof answer !== "string" || !answer.trim() || answer.length > 16384)
      throw new OrchestrationError("INVALID_ANSWER");
    let original: LiveRun | undefined, admission: AdmissionState | undefined;
    let signal: AbortSignal | undefined, prepare: (() => void) | undefined;
    if (!this.requests.has(request_id)) {
      admission = this.admissionState();
      if (!admission?.enabled) throw new OrchestrationError("DELEGATION_OFF");
      this.assertOwnerAvailable(); // New commands must remember observed authority loss.
      original = this.requirePendingQuestion(agent_id, question_id);
      ({ signal, prepare } = this.validateObservationEntry(() => ({
        signal: options.signal,
        prepare: capturePrepare(options),
      })));
    }
    return this.#enqueueCommand(
      request_id,
      { agent_id, question_id, answer },
      () => {
        prepare?.();
        this.assertSubmissionActive(signal);
        this.assertOwnerAvailable(); // A prepare hook can cross a lease boundary.
        return { resume: agent_id, prompt: answer };
      },
      { signal },
      { kind: "answer", original, admission },
    );
  }

  private acceptsInput(run: LiveRun): boolean {
    // A reuse ban alone does not close a running port to steering or wrap-up.
    if (!this.communicationOpen(run) || run.sessionInputClosed) return false;
    try {
      return this.observations.guardRead(() => run.session?.canInput()) === true;
    } catch (error) {
      // Quarantine only after the read guard exits. Execution still owns its
      // slot and session until run() settles and the normal cleanup tail runs.
      if (this.noteSessionFailure(run, error) === "SESSION_UNAVAILABLE") return false;
      throw error;
    }
  }
  /** Only explicit user input passes source; it marks the Run once admitted.
   * Run-targeted steering requires open input and honors the Off gate. */
  steer(
    run_id: string,
    message: string,
    options?: { source: "user" },
  ): { accepted: true; event_id: string } {
    this.assertEffectAllowed();
    const source =
      options === undefined ? undefined : this.validateObservationEntry(() => stopSource(options));
    const run = this.requireRun(run_id);
    const admission = this.admissionState();
    this.prepareInput(run, message, "steer");
    this.assertNewWorkAdmission(admission);
    return this.deliverPreparedInput(run, message, "steer", source);
  }
  /**
   * Sends parent input to the current or latest Run at the time of a fresh call;
   * the target never drifts while the call waits for an ending Run. Input can
   * join a prompt not yet composed or steer an accepting Run. Ended or asking
   * Runs do not take input; only `answer()` creates a question continuation.
   * A disposition describes a local decision, not executor receipt.
   *
   * The Owner retains the last 512 distinct recorded send IDs across all Agents,
   * including `not_delivered` and `updates_pending`. While retained, the same
   * Agent, message and `deferIfUpdates` option replay the disposition and
   * return a current view of the original Run without sending again or refreshing
   * the FIFO position. A change in any of those arguments yields `REQUEST_CONFLICT`.
   * After eviction the ID is fresh: current eligibility applies and the call may
   * steer again, possibly targeting a later Run.
   */
  send(
    request_id: string,
    agent_id: string,
    message: string,
    options?: undefined,
  ): Promise<{ delivery: Delivery; view: RunView<Extra> }>;
  /**
   * Uses the same Owner-wide 512-ID FIFO replay window as the overload without
   * options. An options object widens the return type to include `updates_pending`:
   * `deferIfUpdates: true` can refuse steering if the target Run has queued reports.
   * For a fresh send, `prepare` runs under the submit tail before recording or
   * accepting that send.
   */
  send(
    request_id: string,
    agent_id: string,
    message: string,
    options: SendOptions | undefined,
  ): Promise<{ delivery: SendDisposition; view: RunView<Extra> }>;
  send(
    request_id: string,
    agent_id: string,
    message: string,
    options: SendOptions = {},
  ): Promise<{ delivery: SendDisposition; view: RunView<Extra> }> {
    this.assertEffectAllowed();
    return this.sendMessage(request_id, agent_id, message, options);
  }
  private async sendMessage(
    request_id: string,
    agent_id: string,
    message: string,
    options: SendOptions,
  ): Promise<{ delivery: SendDisposition; view: RunView<Extra> }> {
    if (typeof request_id !== "string" || !request_id || request_id.length > 256)
      throw new OrchestrationError("INVALID_REQUEST_ID");
    if (typeof message !== "string" || !message.trim() || message.length > 16384)
      throw new OrchestrationError("INVALID_MESSAGE");
    const deferIfUpdates = this.validateObservationEntry(() => options.deferIfUpdates === true);
    const request_digest = sha256(stable({ agent_id, message, deferIfUpdates }));
    const replay = () => {
      const old = this.deliveries.get(request_id);
      if (!old) return undefined;
      if (old.request_digest !== request_digest) throw new OrchestrationError("REQUEST_CONFLICT");
      return { delivery: old.delivery, view: this.view(old.run_id) };
    };
    const early = replay();
    if (early) return early;
    // Known dispositions need neither a fresh context check nor a live signal.
    const signal = this.validateObservationEntry(() => options.signal);
    const admission = this.admissionState();
    this.assertNewWorkAdmission(admission);
    const agent = this.requireAgent(agent_id);
    const target = this.addressable(agent);
    if (!target) throw new OrchestrationError("AGENT_UNAVAILABLE", { agent_id });
    const bound = this.requireRun(target);
    const { prepare, settle_ms } = this.validateObservationEntry(() => ({
      prepare: capturePrepare(options),
      settle_ms: options.settle_ms,
    }));
    const wait = await this.settleGate({ agent_id, ms: settle_ms, signal }, admission);
    const submission = this.submitTail.then(() => {
      const again = replay();
      if (again) return again;
      if (wait === "aborted") throw new OrchestrationError("TOOL_INTERRUPTED");
      prepare?.();
      this.assertSubmissionActive(signal);
      this.assertNewWorkAdmission(admission);
      this.assertOwnerAvailable();
      if (!agent.resident || agent.release || agent.unavailable || agent.exiting) {
        throw new OrchestrationError("AGENT_UNAVAILABLE", {
          agent_id,
          reason: unavailableReason(agent) ?? (agent.exiting ? "exiting" : "released"),
        });
      }
      const done = (delivery: SendDisposition, run_id: string) => {
        this.deliveries.set(request_id, { request_digest, run_id, delivery });
        if (this.deliveries.size > DELIVERY_LOG_LIMIT)
          this.deliveries.delete(this.deliveries.keys().next().value!);
        return { delivery, view: this.view(run_id) };
      };
      // Readiness and lease probes can change external routing or abort the call.
      // Neither input nor an update refusal is committed across that boundary.
      const confirmAdmission = () => {
        this.assertNewWorkAdmission(admission);
        this.assertSubmissionActive(signal);
      };
      const record = bound.record;
      if (agent.current === target && !terminal(record.status)) {
        if (bound.quarantine)
          throw new OrchestrationError("AGENT_UNAVAILABLE", { agent_id, reason: "releasing" });
        // A fresh send cannot answer a question, even before the Run settles.
        if (bound.question !== undefined) {
          confirmAdmission();
          return done("not_delivered", target);
        }
        if (!bound.promptComposed && !record.stop_reason && !record.execution_exited) {
          if (
            agent.inbox.length >= INBOX_LIMIT ||
            agent.inbox.reduce((sum, text) => sum + text.length, message.length) > INBOX_CHARS
          ) {
            throw new OrchestrationError("UPDATE_LIMIT", {
              agent_id,
              resolution: "Wait for this task to start, then send one combined message.",
            });
          }
          confirmAdmission();
          agent.inbox.push(message); // This Run has not handed callbacks to its executor yet.
          this.presentationVersion++;
          return done("joined", target);
        }
        if (record.status === "running" && !record.stop_reason && !record.execution_exited) {
          this.prepareInput(bound, message, "send");
          // Capture the local ordering before notifying the host; its reports are later.
          confirmAdmission();
          if (deferIfUpdates && this.updates.some((update) => update.run === bound))
            return done("updates_pending", target);
          this.deliverPreparedInput(
            bound,
            message,
            "steer",
            undefined,
            deferIfUpdates ? bound.reportCount : undefined,
          );
          return done("steered", target);
        }
      }
      confirmAdmission(); // Even a no-delivery disposition would bind the request ID.
      return done("not_delivered", target);
    });
    this.submitTail = submission.catch(() => {});
    return submission;
  }
  /** Publication uses a stable fault code, not a host diagnostic. Closing
   * prevents admission but is not itself a fault to publish. */
  private ownerFaultCode(
    includeClosed = false,
  ):
    | "OWNER_CLOSED"
    | "OWNER_CLEANUP_UNCERTAIN"
    | "OWNER_INTERNAL_ERROR"
    | "OWNER_PARENT_UNAVAILABLE"
    | undefined {
    if (includeClosed && (this.closed || this.closing)) return "OWNER_CLOSED";
    if (this.cleanupUncertain) return "OWNER_CLEANUP_UNCERTAIN";
    if (this.internalError !== undefined) return "OWNER_INTERNAL_ERROR";
    if (this.parentError !== undefined) return "OWNER_PARENT_UNAVAILABLE";
    return undefined;
  }
  private ownerFault(includeClosed: boolean): OrchestrationError | undefined {
    const code = this.ownerFaultCode(includeClosed);
    switch (code) {
      case "OWNER_CLOSED":
        return new OrchestrationError(code, {
          resolution: "The Owner is closing or closed. Confirm closure before opening a new Owner.",
        });
      case "OWNER_CLEANUP_UNCERTAIN":
        return new OrchestrationError(code, {
          resolution: "Cleanup is unconfirmed. Tell the user; there is no retry or force release.",
        });
      case "OWNER_INTERNAL_ERROR":
        return new OrchestrationError(code, {
          error: this.internalError,
          resolution:
            "Agent delegation stopped after an internal fault. Tell the user; do not retry.",
        });
      case "OWNER_PARENT_UNAVAILABLE":
        return new OrchestrationError(code, {
          error: this.parentError,
          resolution: "The session history writer is unavailable. Tell the user; do not retry.",
        });
      default:
        return undefined;
    }
  }
  private trackRunInput(run: LiveRun, promise: Promise<void>): void {
    run.inputs.add(promise);
    const done = () => {
      run.inputs.delete(promise);
    };
    void promise.then(done, done);
  }
  private assertInputOpen(run: LiveRun, kind: "send" | "steer" | "soft_budget"): void {
    const fault = this.ownerFault(false);
    if (fault) throw fault;
    if (this.acceptsInput(run)) return;
    if (kind !== "send") throw new OrchestrationError("RUN_INPUT_CLOSED");
    const { agent_id } = run.record;
    if (run.sessionInputClosed)
      throw new OrchestrationError("AGENT_UNAVAILABLE", { agent_id, reason: "releasing" });
    throw new OrchestrationError("RUN_INPUT_NOT_READY", {
      agent_id,
      resolution: "The task is starting; retry shortly.",
    });
  }
  private prepareInput(
    run: LiveRun,
    message: string,
    kind: "send" | "steer" | "soft_budget",
  ): void {
    this.assertEffectAllowed();
    this.assertInputOpen(run, kind);
    // Resolve unknown/closed input first, preserving terminal-result replies even
    // through cached tools while Off. Only new external input needs admission;
    // internal finish-budget input remains allowed for already accepted work.
    if (kind !== "soft_budget") {
      this.assertExternalSteerAdmission();
      // The trusted admission callback may reenter; retain the original post-
      // callback Owner/input guards before recording or scheduling delivery.
      this.assertInputOpen(run, kind);
    }
    if (typeof message !== "string" || !message.trim() || message.length > 16384)
      throw new OrchestrationError("INVALID_MESSAGE");
    if (kind !== "soft_budget" && run.inputCount >= 64) throw new OrchestrationError("INPUT_LIMIT");
    this.assertOwnerAvailable();
  }
  private deliverPreparedInput(
    run: LiveRun,
    message: string,
    kind: "steer" | "soft_budget",
    source?: StopSource,
    afterReports?: number,
  ): { accepted: true; event_id: string } {
    // The synchronous notification can itself steer. Reserve before calling
    // it so nested input cannot spend the same final slot.
    if (kind === "steer") run.inputCount++;
    let event_id: string;
    try {
      event_id = this.changed(kind, run);
    } catch (error) {
      if (kind === "steer") run.inputCount--;
      throw error;
    }
    if (source === "user") run.record.user_steered = true;
    // Off doesn't retract accepted input. Loss of the Owner lease does: check
    // before handing off and again when a cooperating port actually queues it.
    const valid = () => {
      this.assertEffectAllowed();
      if (!this.acceptsInput(run)) return false;
      try {
        this.assertOwnerAvailable();
        return true;
      } catch {
        return false; // Known refusal, not an uncertain delivery.
      }
    };
    const origin = source === "user" ? "user" : kind === "soft_budget" ? "orchestration" : "parent";
    const delivery = Promise.resolve()
      .then(() => valid() && run.session!.steer(message, valid, origin, afterReports))
      .then((queued) => {
        if (!queued) {
          run.record.discarded_inputs.push(message);
          this.presentationVersion++;
        }
      })
      .catch((error: unknown) => {
        this.noteSessionFailure(run, error);
        run.record.cleanup_errors.push(this.diagnostic(error));
        run.quarantine ??= "input_delivery_uncertain";
        this.presentationVersion++;
      });
    // Delivery failure was classified above; cleanup observes both outcomes.
    this.trackRunInput(run, delivery);
    return { accepted: true, event_id };
  }
  private requestStop(run: LiveRun, reason: StopReason, source?: StopSource): void {
    this.assertEffectAllowed();
    if (run.record.execution_exited || terminal(run.record.status) || run.record.stop_reason)
      return;
    // Freeze reason AND attribution before a consumer can throw/reenter stop().
    run.record.stop_reason = reason;
    if (source !== undefined) run.record.stop_source = source;
    run.inputOpen = false;
    run.stopRequestedMono = this.instant();
    try {
      this.changed(reason === "stop_requested" ? "stop" : reason, run);
    } catch (error) {
      run.quarantine = "context_change_failed";
      run.record.cleanup_errors.push(this.diagnostic(error));
    }
    const queued = run.record.status === "queued";
    run.record.status = "stopping";
    if (queued) {
      this.removeQueued(run.record.run_id);
      this.track(this.finish(run, { kind: "aborted", output: run.output }));
    } else if (run.session) {
      // stop() may hang; only run() completion is execution-exit evidence.
      const stopping = Promise.resolve()
        .then(() => run.session!.stop())
        .catch((error: unknown) => {
          run.quarantine = "stop_uncertain";
          run.record.cleanup_errors.push(this.diagnostic(error));
          this.presentationVersion++;
        });
      // Stop failure was classified above; cleanup is not another stop owner.
      this.trackRunInput(run, stopping);
    }
    this.wake();
  }
  /** Only explicit user Stop passes source; model stop/kill and shutdown
   * omit it. Neither repeated stops nor late inspection can add attribution. */
  stop(run_id: string, options?: { source: "user" }) {
    this.assertEffectAllowed();
    const source =
      options === undefined ? undefined : this.validateObservationEntry(() => stopSource(options));
    const run = this.requireRun(run_id);
    const result: "already_terminal" | "already_exited" | "stop_requested" = terminal(
      run.record.status,
    )
      ? "already_terminal"
      : run.record.execution_exited
        ? "already_exited"
        : "stop_requested";
    const already_stopping = !!run.record.stop_reason;
    if (result === "stop_requested") this.requestStop(run, "stop_requested", source);
    const snapshot = this.view(run_id);
    return {
      result,
      already_stopping,
      execution_exited: snapshot.execution_exited,
      finalization_pending: snapshot.finalization_pending,
      stop_reason: snapshot.stop_reason,
      snapshot,
    };
  }

  private drainView(run: LiveRun): RunView["drain"] {
    return run.record.execution_exited || !run.drain
      ? undefined
      : {
          waiting_for: run.drain.waiting_for,
          elapsed_ms: this.elapsed(run.drain.startedMono),
        };
  }

  view(run_id: string): RunView<Extra> {
    const run = this.requireRun(run_id);
    const leaseHeld = this.observationLeaseHeld();
    const totals: AgentRunTotals = { task: 0, partial: false };
    for (const retained of this.runs.values()) {
      if (retained.record.agent_id === run.record.agent_id) includeRun(totals, retained);
      if (retained === run) break;
    }
    return this.projectRun(run, leaseHeld, totals, this.projectionActivity([run]));
  }
  private projectRun(
    run: LiveRun<Extra>,
    leaseHeld: boolean,
    totals: AgentRunTotals,
    providers: ProviderActivity,
  ): RunView<Extra> {
    const record = run.record,
      run_id = record.run_id,
      agent = this.requireAgent(record.agent_id);
    const queued_for = this.queuedFor(run, this.communicationHealthy() && leaseHeld, providers);
    const unavailable =
      this.ownerFaultCode(true)?.toLowerCase() ??
      (!leaseHeld
        ? "owner_lease_lost"
        : (unavailableReason(agent) ??
          (agent.exiting ? "exiting" : agent.current ? "agent_busy" : undefined)));
    return projectRun(run, {
      drain: this.drainView(run),
      resident: agent.resident,
      unavailable_reason: unavailable,
      owner_error: this.parentError ?? this.internalError,
      owner_blocked: this.ownerFaultCode() !== undefined,
      elapsed_ms: record.elapsed_ms ?? this.elapsed(run.submittedMono),
      turn_elapsed_ms: run.turnStarted === undefined ? undefined : this.elapsed(run.turnStarted),
      execution_elapsed_ms:
        record.execution_elapsed_ms ??
        (run.executionStartedMono === undefined
          ? undefined
          : this.elapsed(run.executionStartedMono)),
      task: totals.task,
      agent_cost:
        totals.cost !== undefined && Number.isFinite(totals.cost)
          ? { amount: totals.cost, partial: totals.partial }
          : undefined,
      has_question: agent.question?.run_id === run_id,
      question_id: actionableQuestionId(agent, run, this.communicationHealthy() && leaseHeld),
      pending_updates: this.updates.filter((update) => update.run === run).length,
      ...(this.blockedBy(run).length ? { blocked_by: this.blockedBy(run) } : {}),
      ...(queued_for ? { queued_for } : {}),
    });
  }
  /** The task an Agent is addressed by: its current task, else the task whose
   * question is still unanswered (an answer that never started reopens it),
   * else its latest task. */
  private addressable(agent: Agent): string | undefined {
    return (
      agent.current ??
      (agent.question && !agent.question.reserved_by ? agent.question.run_id : undefined) ??
      [...this.runs.values()].findLast((run) => run.record.agent_id === agent.id)?.record.run_id
    );
  }
  /** Name lookup for hosts that address Agents by name; not a Run listing. */
  findAgent(name: string): { agent_id: string; run_id: string } | undefined {
    for (const agent of this.agents.values()) {
      if (agent.name !== name) continue;
      const run_id = this.addressable(agent);
      if (run_id) return { agent_id: agent.id, run_id };
    }
    return undefined;
  }
  agentName(agent_id: string): string {
    return this.requireAgent(agent_id).name;
  }
  /** Take a detached ledger of unreported child usage. Report it or return it
   * if handoff fails. For a non-consuming snapshot use stats().unreported_usage. */
  drainUsage(): UsageLedger | undefined {
    this.assertEffectAllowed();
    if (!this.unreported) return undefined;
    const pending = clonePendingUsage(this.unreported);
    this.unreported = undefined;
    this.presentationVersion++;
    return pending;
  }
  /** Puts a drained ledger back, for a caller that could not deliver it. The
   * drain is destructive by design, so the only way a failed handover is not a
   * silent loss is for the caller to hand the money back. */
  returnUsage(ledger: UsageLedger | undefined): void {
    this.assertEffectAllowed();
    if (!ledger) return;
    const returned = this.observations.guardRead(() => clonePendingUsage(ledger));
    this.unreported = mergeLedgers(this.unreported, returned);
    this.presentationVersion++;
  }
  /** One latest Run per Agent in creation order, including released Agents by
   * default. This is a roster, not a list of every retained Run. */
  listAgents(options: { include_released?: boolean } = {}): RunView<Extra>[] {
    const latest = new Map<string, LiveRun<Extra>>(),
      totals = new Map<string, AgentRunTotals>();
    // Runs enter this map in enqueue order and are never evicted. Derive each
    // Agent's latest ordinal and observed usage in the same history pass.
    for (const run of this.runs.values()) {
      const id = run.record.agent_id;
      if (options.include_released === false && !this.requireAgent(id).resident) continue;
      const sum = totals.get(id) ?? { task: 0, partial: false };
      includeRun(sum, run);
      totals.set(id, sum);
      latest.set(id, run);
    }
    if (!latest.size) return [];
    // Occupancy belongs to this projection only, just like lease health and
    // ordinals. Do not rescan retained Runs for each queued row or cache it
    // across independent views/commands.
    const leaseHeld = this.observationLeaseHeld(),
      providers = this.projectionActivity(latest.values());
    return [...latest.values()].map((run) =>
      this.projectRun(run, leaseHeld, totals.get(run.record.agent_id)!, providers),
    );
  }
  stats() {
    const draining: Array<{ run_id: string; agent_id: string } & NonNullable<RunView["drain"]>> =
      [];
    const finalizingWaits: Array<{
      run_id: string;
      agent_id: string;
      wait: "inputs" | "release" | "history";
      elapsed_ms: number;
    }> = [];
    const stopping: Array<{
      run_id: string;
      agent_id: string;
      stop_reason: StopReason;
      elapsed_ms: number | undefined;
    }> = [];
    const settled_reasons: Record<string, number> = {};
    let finalizing = 0;
    // Derive diagnostics together, without maintaining another lifecycle ledger.
    for (const run of this.runs.values()) {
      const record = run.record,
        identity = { run_id: record.run_id, agent_id: record.agent_id };
      const drain = this.drainView(run);
      if (drain) draining.push({ ...identity, ...drain });
      if (run.finalizeWait)
        finalizingWaits.push({
          ...identity,
          wait: run.finalizeWait.wait,
          elapsed_ms: this.elapsed(run.finalizeWait.startedMono),
        });
      if (record.stop_reason && !record.execution_exited)
        stopping.push({
          ...identity,
          stop_reason: record.stop_reason,
          elapsed_ms:
            run.stopRequestedMono === undefined ? undefined : this.elapsed(run.stopRequestedMono),
        });
      if (terminal(record.status)) {
        const key = `${record.status}/${record.outcome?.reason ?? "none"}`;
        settled_reasons[key] = (settled_reasons[key] ?? 0) + 1;
      } else if (record.execution_exited) finalizing++;
    }
    return {
      active: this.active,
      queued: this.queue.length,
      concurrency_scope: "provider" as const,
      providers: [...this.providerActivity().values()],
      ...(draining.length ? { draining } : {}),
      ...(Object.keys(settled_reasons).length ? { settled_reasons } : {}),
      ...(finalizingWaits.length ? { finalizing_waits: finalizingWaits } : {}),
      ...(stopping.length ? { stopping } : {}),
      resident: [...this.agents.values()].filter((a) => a.resident).length,
      agents: this.agents.size,
      runs: this.runs.size,
      requests: this.requests.size,
      /** concurrency is the per-provider default; each provider row reports its
       * effective limit. Resident and queue capacities remain Owner-wide. */
      limits: { ...this.limits },
      retained_output_chars: this.retainedOutputChars,
      reserved_output_chars: this.reservedOutputChars,
      unreported_usage: this.unreported ? structuredClone(this.unreported) : undefined,
      finalizing,
      parent_error: this.parentError,
      internal_error: this.internalError,
      cleanup_uncertain: this.cleanupUncertain,
      cleaning: this.cleaning,
      closed: this.closed,
    };
  }

  /** Read-only: whether an Owner-scope agent_wait still has something for the
   * parent model, with the same admission and health inputs publication uses.
   * Consumes and commits nothing. */
  hasOutstandingCommunication(): boolean {
    return this.observations.guardRead(() =>
      owesObservation({
        agents: [...this.agents.values()],
        runs: [...this.runs.values()],
        pending: this.updates,
        admissionEnabled: this.readAdmissionState().enabled,
        ownerHealthy: this.communicationHealthy() && this.observationLeaseHeld(),
      }),
    );
  }
  /** The exact unanswered question, not necessarily the Agent's latest Run:
   * stopping an answer before input can reopen an earlier Run. Lookup is not
   * a reservation or permission; answer rechecks eligibility at admission. */
  pendingQuestion(
    agent_id: string,
  ): { run_id: string; question_id: string; text: string } | undefined {
    const agent = this.requireAgent(agent_id);
    if (!agent.question) return undefined;
    const run = this.requireRun(agent.question.run_id);
    const token = actionableQuestionId(
      agent,
      run,
      this.communicationHealthy() && this.observationLeaseHeld(),
    );
    return token === undefined || run.question === undefined
      ? undefined
      : { run_id: run.record.run_id, question_id: token, text: run.question };
  }
  /** Current queued messages for this exact Run, in FIFO order. This is a
   * detached snapshot, not a transcript or an acknowledgement. */
  pendingUpdates(run_id: string): Array<{ message: string; source?: "host" }> {
    const run = this.requireRun(run_id);
    return scopedUpdates(this.updates, { kind: "run", run }).map(({ message, source }) =>
      source === undefined ? { message } : { message, source },
    );
  }

  getResult(run_id: string, options: { cursor?: string; limit?: number } = {}): ResultPage<Extra> {
    const run = this.requireRun(run_id),
      limit = options.limit ?? 4096;
    if (!positive(limit) || limit > 16384) throw new OrchestrationError("INVALID_LIMIT");
    let offset = 0;
    if (options.cursor !== undefined) {
      if (typeof options.cursor !== "string" || options.cursor.length > 1024)
        throw invalidResultCursor();
      if (!terminal(run.record.status)) throw new OrchestrationError("RESULT_NOT_FINAL");
      offset = this.resultOffset(run, options.cursor);
    }
    const { text, end } = sliceResultWindow(run.output.text, offset, limit);
    const truncated = end < run.output.text.length || run.output.truncated;
    const final = terminal(run.record.status);
    return {
      snapshot: this.view(run_id),
      text,
      complete: final && !truncated,
      truncated,
      retained_chars: run.output.text.length,
      total_chars: run.output.total_chars,
      result_ref: projectResultRef(run.record.result),
      ...(final && end < run.output.text.length
        ? {
            next_cursor: encodeResultCursor(this.resultIdentity(run), end),
          }
        : {}),
    };
  }

  /** Lifecycle-only state wait: never validates parent SDK context or publishes
   * communication. Actual execution/cleanup promises still prove shutdown. */
  waitForRuns(
    run_ids: readonly string[],
    options: RunWaitOptions,
  ): Promise<LifecycleObservationResult> {
    this.assertEffectAllowed(); // Reentry is a synchronous violation, before argument access.
    return this.observeRuns(run_ids, options);
  }
  private async observeRuns(
    run_ids: readonly string[],
    options: RunWaitOptions,
  ): Promise<LifecycleObservationResult> {
    const { mode } = options;
    if (!run_ids.length || !["any", "all"].includes(mode))
      throw new OrchestrationError("INVALID_WAIT");
    const runs = [...new Set(run_ids)].map((id) => this.requireRun(id));
    return this.observations.observeLifecycle({
      wait_ms: options.timeout_ms,
      signal: options.signal,
      ready: () =>
        mode === "any" ? runs.some(isCommunicationSettled) : runs.every(isCommunicationSettled),
    });
  }

  /** Only the bound publisher can enter this path. Context validation and
   * packing precede the commit; hand successful results to the model unchanged. */
  #publishModelResult(
    input: ModelPublicationRequest,
    options: ModelPublicationOptions,
  ): Promise<CommunicationToolResult> {
    this.assertEffectAllowed();
    const observe = this.validateObservationEntry(() => {
      try {
        const request = capturePublication(input);
        const validate = options.validate.bind(options),
          signal = options.signal;
        synchronousObservationPort(validate());
        const enabled = this.readAdmissionState().enabled;
        const held = this.observationLeaseHeld();
        return () => this.#observeModelResult(request, validate, signal, enabled, held);
      } catch (error) {
        // Return normally through the guard: even a swallowed nested effect must
        // still throw synchronously. Ordinary request errors reject the Promise.
        return async () => {
          throw error;
        };
      }
    });
    return observe();
  }
  async #observeModelResult(
    request: ModelPublicationRequest,
    validate: () => void,
    signal: AbortSignal | undefined,
    enabled: boolean,
    leaseHeld: boolean,
  ): Promise<CommunicationToolResult> {
    let targets: LiveRun[], scope: UpdateScope<LiveRun>;
    let action: CommunicationAction | undefined;
    let cursor: string | undefined;
    const mode = request.kind === "wait" ? (request.mode ?? "all") : "all";
    if (!["all", "any"].includes(mode)) throw new OrchestrationError("INVALID_WAIT");
    if (request.kind === "wait") {
      if (request.agent_ids !== undefined) {
        const agents = [...new Set(request.agent_ids)].map((id) => this.requireAgent(id));
        targets = agents.map((agent) => this.requireRun(this.addressable(agent)!));
        scope = { kind: "agents", agent_ids: agents.map((agent) => agent.id) };
      } else {
        targets = defaultObservationTargets(
          [...this.agents.values()],
          [...this.runs.values()],
          enabled,
          this.communicationHealthy() && leaseHeld,
        );
        scope = { kind: "owner" };
      }
    } else if (request.kind === "read") {
      const agent = this.requireAgent(request.agent_id);
      if (request.task !== undefined && (!positive(request.task) || request.cursor !== undefined))
        throw new OrchestrationError("INVALID_PARAMETERS", {
          key: "task",
          resolution:
            "Use a positive safe task number to start its first page, or a cursor to continue its original task; do not supply both.",
        });
      const run =
        request.cursor !== undefined
          ? this.resultRun(agent.id, request.cursor)
          : request.task === undefined
            ? this.requireRun(this.addressable(agent)!)
            : this.ordinalRun(agent.id, request.task);
      targets = [run];
      scope = { kind: "agents", agent_ids: [agent.id] };
      cursor = request.cursor;
    } else {
      const run = this.requireRun(request.run_id);
      targets = [run];
      scope = { kind: "run", run };
      const task = taskOrdinal(run, [...this.runs.values()]);
      if (request.kind === "unsent") {
        action = {
          type: "agent_send",
          agent: run.record.name,
          task,
          delivery: "refused_unread_updates",
        };
      } else if (request.kind === "action") {
        action =
          request.action.type === "agent_send"
            ? {
                type: "agent_send",
                agent: run.record.name,
                task,
                delivery: modelSendDelivery(request.action.delivery),
              }
            : {
                type: request.action.type,
                agent: run.record.name,
                task,
              };
      }
    }
    const wait_ms =
      request.kind === "read" || request.kind === "unsent"
        ? 0
        : (request.wait_ms ?? (request.kind === "wait" ? MODEL_WAIT_MAX_MS : 0));
    if (!Number.isInteger(wait_ms) || wait_ms < 0 || wait_ms > MODEL_WAIT_MAX_MS)
      throw new OrchestrationError("INVALID_WAIT");
    const limit = request.kind === "read" ? (request.max_chars ?? 16384) : 16384;
    if (!positive(limit) || limit > 16384) throw new OrchestrationError("INVALID_LIMIT");
    const reportedBlockAtStart = this.reportedBlock;
    let snapshot: CommunicationCommitSnapshot<LiveRun>,
      envelope: CommunicationEnvelope,
      plan: CommunicationCommitPlan<LiveRun>;
    return this.observations.observe({
      policy:
        request.kind === "read"
          ? { kind: "snapshot" }
          : request.kind === "unsent" || (request.kind === "action" && wait_ms === 0)
            ? { kind: "not_waited" }
            : { kind: "waiting", wait_ms },
      signal,
      ready: () =>
        communicationReadiness({
          targets,
          agents: [...this.agents.values()],
          mode,
          ownerHealthy: this.communicationHealthy() && leaseHeld,
          currentBlocked: this.ownerFaultCode(),
          reportedBlockAtStart,
          pending: this.updates,
          scope,
        }),
      validate: () => {
        synchronousObservationPort(validate());
        leaseHeld = this.observationLeaseHeld();
        return this.readAdmissionState().enabled;
      },
      snapshot: (reason, enabled) => {
        const all: LiveRun[] = [...this.runs.values()],
          updates = scopedUpdates(this.updates, scope);
        const ordinals = taskOrdinals(all),
          targetIndices = new Map(targets.map((run, index) => [run, index]));
        const finished = finishedCandidates(all);
        const healthy = this.communicationHealthy() && leaseHeld,
          providers = this.projectionActivity(targets);
        const unsent = request.kind === "unsent";
        // A concurrent successful publication may already have returned them.
        const finalReason = unsent && reason === "not_waited" && updates.length ? "update" : reason;
        const needsNext =
          (finalReason === "not_waited" || finalReason === "timeout") &&
          targets.some((run) => {
            if (!isCommunicationSettled(run)) return true;
            const agent = this.agents.get(run.record.agent_id);
            return agent !== undefined && canAnswerQuestion(agent, run, healthy);
          });
        const data: CommunicationSnapshot = {
          reason: finalReason,
          ...(action ? { action } : {}),
          ...(needsNext ? { next: true } : {}),
          ...(!enabled ? { delegation_off: true } : {}),
          tasks: targets.map((run) =>
            this.communicationTask(
              run,
              ordinals.get(run)!,
              healthy,
              providers,
              limit,
              cursor,
              request.kind === "read",
            ),
          ),
          updates: updates.map(({ run, message, source }) => ({
            agent: run.record.name,
            task: ordinals.get(run)!,
            label: taskMetadata(run.record).label,
            message,
            ...(source === undefined ? {} : { source }),
          })),
          finished: finished.map((run) => ({
            row: this.communicationRow(run, ordinals.get(run)!, healthy, providers),
            label: taskMetadata(run.record).label,
            ...(run.record.stop_source ? { stop_source: run.record.stop_source } : {}),
            ...(run.record.user_steered ? { user_steered: true as const } : {}),
            ...(targetIndices.has(run) ? { task_index: targetIndices.get(run)! } : {}),
          })),
          blocked: this.ownerFaultCode(),
        };
        snapshot = { data, targets, updates, finished, reportedBlockAtStart };
        return data;
      },
      publish: (data) => {
        const packed = packCommunication(data);
        envelope = packed.envelope;
        return { result: packed.result, references: packed.references };
      },
      validateCommit: (references) => {
        plan = validateCommunicationCommit({
          runs: [...this.runs.values()],
          pending: this.updates,
          scope,
          snapshot,
          references,
          envelope,
          currentBlocked: this.ownerFaultCode(),
        });
      },
      commit: () => {
        applyCommunicationCommit(this.updates, plan);
        if (plan.update_indices.length || plan.finished.length || plan.blocked !== undefined)
          this.presentationVersion++;
        if (plan.blocked !== undefined) this.reportedBlock = plan.blocked;
      },
    });
  }

  private communicationHealthy(): boolean {
    return this.ownerFaultCode(true) === undefined;
  }
  /** Observation-only lease check: never calls the effecting availability gate
   * or latches an observer failure as an execution/cleanup fault. */
  private observationLeaseHeld(): boolean {
    try {
      this.assertLeaseHeld();
      return true;
    } catch {
      return false;
    }
  }
  private communicationRow(
    run: LiveRun,
    task: number,
    healthy: boolean,
    providers: ProviderActivity,
  ): ThinTaskEntry {
    const agent = this.requireAgent(run.record.agent_id);
    return communicationRow(
      run,
      agent,
      task,
      healthy,
      modelQueueWait(this.queuedFor(run, healthy, providers)),
    );
  }
  private communicationTask(
    run: LiveRun,
    task: number,
    healthy: boolean,
    providers: ProviderActivity,
    limit: number,
    cursor: string | undefined,
    historical: boolean,
  ): TaskSnapshot {
    const agent = this.requireAgent(run.record.agent_id);
    const question_id = actionableQuestionId(agent, run, healthy);
    return communicationTask(run, historical, {
      row: this.communicationRow(run, task, healthy, providers),
      question_id,
      result: this.communicationWindow(run, limit, cursor),
      diagnostics: {
        error: run.record.outcome?.error,
        host_error: this.parentError ?? this.internalError,
        unavailable_reason: !healthy
          ? "delegation_unavailable"
          : unavailableReason(
              agent,
              agent.unavailable ?? (agent.exiting ? "exiting" : run.quarantine),
            ),
      },
    });
  }
  private resultIdentity(run: LiveRun): ResultCursorIdentity {
    const record = run.record;
    return {
      owner: record.owner_id,
      generation: record.generation,
      run: record.run_id,
      version: record.result?.digest ?? sha256(run.output.text),
    };
  }
  /** Read-only ordinal selector: commands never target tasks by ordinal. */
  private ordinalRun(agent_id: string, task: number): LiveRun {
    let ordinal = 0;
    for (const run of this.runs.values())
      if (run.record.agent_id === agent_id && ++ordinal === task) return run;
    throw new OrchestrationError("TASK_NOT_FOUND", {
      agent_id,
      key: "task",
      resolution:
        "Use a task number previously returned for this Agent, or omit task and cursor to read its current, pending-question, or latest task.",
    });
  }
  /** Scan original retained Runs, not a second cursor registry. Scope and
   * ambiguous digest matches fail closed. */
  private resultRun(agent_id: string, cursor: string): LiveRun {
    const { key } = decodeResultCursor(cursor);
    const matches = [...this.runs.values()].filter(
      (run) => isCommunicationSettled(run) && resultCursorKey(this.resultIdentity(run)) === key,
    );
    if (matches.length !== 1 || matches[0]!.record.agent_id !== agent_id)
      throw invalidResultCursor();
    return matches[0]!;
  }
  /** Core and model reads share the same cursor identity and retained-text
   * offset checks, including surrogate boundaries. */
  private resultOffset(run: LiveRun, cursor: string): number {
    if (!isCommunicationSettled(run)) throw invalidResultCursor();
    const { key, offset } = decodeResultCursor(cursor);
    if (
      key !== resultCursorKey(this.resultIdentity(run)) ||
      offset > run.output.text.length ||
      splitsSurrogatePair(run.output.text, offset)
    )
      throw invalidResultCursor();
    return offset;
  }
  private communicationWindow(
    run: LiveRun,
    limit: number,
    cursor: string | undefined,
  ): ResultWindow {
    const stable = isCommunicationSettled(run);
    const offset = cursor === undefined ? 0 : this.resultOffset(run, cursor);
    const bounds = {
      offset,
      retained_chars:
        run.output instanceof OutputBuffer ? run.output.retainedChars : run.output.text.length,
      total_chars: run.output.total_chars,
      ...(stable ? { cursor: this.resultIdentity(run), truncated: run.output.truncated } : {}),
    };
    return { text: sliceResultWindow(run.output.text, offset, limit).text, ...bounds };
  }

  private releaseAgent(agent: Agent, reason: string, run?: LiveRun): Promise<void> {
    this.assertEffectAllowed();
    if (agent.release) return agent.release;
    if (agent.current && !(run?.record.execution_exited && agent.current === run.record.run_id))
      throw new OrchestrationError("AGENT_BUSY");
    agent.unavailable ??= reason; // A partial initialization can already hold this reservation.
    agent.question = undefined;
    const port = agent.session;
    agent.session = undefined;
    // Explicit release / idle shutdown happen after END. Keep their diagnostics
    // on the latest Run's live view without rewriting its task outcome/history.
    const diagnosticRun =
      run ??
      [...this.runs.values()].findLast((candidate) => candidate.record.agent_id === agent.id);
    this.cleaning++;
    this.presentationVersion++;
    const releasing = Promise.resolve().then(async () => {
      const errors = port ? await disposalErrors(port, (error) => this.diagnostic(error)) : [];
      diagnosticRun?.record.cleanup_errors.push(...errors);
      if (!errors.length && (Boolean(port) || agent.unavailable !== "cleanup_uncertain")) {
        agent.cleanupComplete = true;
        if (!agent.current) agent.resident = false;
      } else {
        this.cleanupUncertain = true;
        agent.unavailable = "cleanup_uncertain";
      }
      // Unknown shutdown retains its reservation AND the owner lock, regardless
      // of whether history is available. There is no retry/force-unlock API.
      this.cleaning--;
      this.wake();
      this.pump();
    });
    agent.release = releasing; // Publish before port.dispose() can synchronously reenter.
    return releasing;
  }
  /** Explicit parent-host release. The reply describes the actual reservation,
   * not just completion of a cleanup attempt. Never automatic TTL/LRU eviction. */
  release(agent_id: string) {
    this.assertEffectAllowed();
    return this.releaseIdleAgent(agent_id);
  }
  private async releaseIdleAgent(agent_id: string) {
    const agent = this.requireAgent(agent_id);
    if (agent.current) throw new OrchestrationError("AGENT_BUSY", { run_id: agent.current });
    const task = this.releaseAgent(agent, "explicitly_released");
    this.track(task);
    await task;
    return {
      agent_id,
      released: !agent.resident,
      ...(agent.resident ? { reason: "cleanup_uncertain" } : {}),
    };
  }

  /** Permanent end of an Agent. A busy Agent's task is stopped and the Agent
   * is released once that task settles. One deadline covers stopping and
   * cleanup; past it the reply says exiting while tracked cleanup continues
   * and unconfirmed resources stay reserved. */
  kill(
    agent_id: string,
    settle_ms = 10000,
  ): Promise<{ agent_id: string; state: "released" | "exiting" | "cleanup_uncertain" }> {
    this.assertEffectAllowed();
    return this.killAgent(agent_id, settle_ms);
  }
  private async killAgent(
    agent_id: string,
    settle_ms: number,
  ): Promise<{ agent_id: string; state: "released" | "exiting" | "cleanup_uncertain" }> {
    // Validate before even released/idle branches: an invalid duration must not
    // stop work, close questions, mark exiting, or begin disposal.
    validateLifecycleWait(settle_ms);
    // Real time, like lifecycle waits: an injected run clock never fires deadlines.
    const agent = this.requireAgent(agent_id),
      deadline = performance.now() + settle_ms;
    const state = () => ({
      agent_id,
      state: !agent.resident
        ? ("released" as const)
        : agent.unavailable === "cleanup_uncertain"
          ? ("cleanup_uncertain" as const)
          : ("exiting" as const),
    });
    if (agent.current) {
      const run_id = agent.current;
      agent.exiting = true;
      agent.question = undefined;
      this.stop(run_id);
      await this.waitForRuns([run_id], { mode: "all", timeout_ms: settle_ms });
    } else if (!agent.release) this.track(this.releaseAgent(agent, "explicitly_released"));
    const release = agent.release;
    const remaining = deadline - performance.now();
    if (release && !agent.current && remaining > 0) {
      await this.observations.observeLifecycle({
        wait_ms: Math.ceil(remaining),
        ready: () => !agent.resident || agent.unavailable === "cleanup_uncertain",
      });
    }
    return state();
  }

  shutdown(timeout_ms = 2000) {
    this.assertEffectAllowed();
    return this.shutdownOwner(timeout_ms);
  }
  private async shutdownOwner(timeout_ms: number) {
    validateLifecycleWait(timeout_ms, "INVALID_LIMIT");
    const operation = this.shutdownOperation;
    if (!operation) return this.stats();
    // Shutdown races the actual native timer callback, even at zero. Scheduler
    // wait_ms: 0 is instead an immediate readiness check. Aborting detaches
    // this observer without accumulating handlers on a permanently stuck drain.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), timeout_ms);
    if (!this.closing) {
      // Publish the seal before a synchronous stop can call back into shutdown.
      this.closing = true;
      this.presentationVersion++;
      void this.drainOwner().then(
        () => {
          this.shutdownOperation = undefined;
          this.observations.requestDrain();
        },
        (error: unknown) => {
          // Observe even with no callers left. Never retry a possibly reused lease.
          operation.error = error;
          this.cleanupUncertain = true;
          this.internalError ??= this.diagnostic(error);
          this.shutdownOperation = undefined;
          this.wake();
        },
      );
    }
    try {
      // A caller may be inside stop's synchronous notification. Don't wake
      // other observations mid-transition merely to subscribe this caller.
      await Promise.resolve();
      const reason = await this.observations.observeLifecycle({
        ready: () => !this.shutdownOperation,
        signal: deadline.signal,
      });
      if (reason === "ready" && Object.hasOwn(operation, "error")) throw operation.error;
      return this.stats();
    } finally {
      clearTimeout(timer);
    }
  }
  private async drainOwner(): Promise<void> {
    for (const run of this.runs.values()) this.stop(run.record.run_id);
    await this.submitTail;
    while (this.tasks.size) await Promise.all([...this.tasks]);
    for (const agent of this.agents.values()) {
      if (!agent.resident) continue;
      try {
        await this.releaseAgent(agent, "owner_closed");
      } catch (error) {
        this.cleanupUncertain = true;
        this.internalError = this.diagnostic(error);
        this.wake();
      }
    }
    // A concurrent release can have joined an Agent's disposal while we awaited it.
    while (this.tasks.size) await Promise.all([...this.tasks]);
    if (!this.cleaning && !this.cleanupUncertain && !this.active && !this.stats().finalizing) {
      // Unsaved history doesn't require keeping a fully drained Owner alive.
      closeLease(this.options.owner);
      this.closed = true;
      this.presentationVersion++;
    }
  }
}
