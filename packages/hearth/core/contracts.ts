import { isAbsolute } from "node:path";
import { normalizeLedger, type UsageLedger } from "./usage-ledger.ts";
import { validOutput } from "./result-text.ts";

export type RunStatus =
  "queued" | "running" | "stopping" | "completed" | "needs_input" | "failed" | "stopped";
/** Accepted cooperative stop causes. */
export type StopReason = "stop_requested" | "hard_budget";
/** Explicit trusted-host user Stop only; absence makes no claim about origin. */
export type StopSource = "user";
/** Final provider/SDK assistant stop reason. */
export type ModelStopReason =
  "stop" | "length" | "toolUse" | "error" | "aborted" | "pending" | "deferred" | (string & {});
export type Phase = "queued" | "initializing" | "executing" | "finalizing" | "settled";
/** Observation only: neither an exit acknowledgement nor a lifecycle phase. */
export type DrainWait = "deliveries" | "sdk_idle";

/** Facts Hearth uses to schedule and start an Agent. Hosts may supply their own
 * spec fields alongside these; they are not public by default. */
export interface AgentSpec {
  /** Owner-local execution capacity group. */
  provider: string;
  cwd: string;
  /** The admitted role for this Agent; a label, not a permission. */
  role?: string;
  context_snapshot?: string;
}
/** Detached execution facts shared with views and the host's history writer. */
export type AgentSpecSnapshot = Pick<AgentSpec, "provider" | "cwd" | "role">;

/** Shared by Owner validation and parent tool schemas. Text lengths are UTF-16 units. */
export const TASK_LIMITS = Object.freeze({
  prompt: 131_072,
  message: 16_384,
  answer: 16_384,
  resultPage: 16_384,
  dependencies: 4,
  defaultTurns: 256,
  maxTurns: 10_000,
});

export type SubmitRequest =
  | {
      prompt: string;
      description: string;
      name?: string;
      spec: AgentSpec;
      max_turns?: number;
      after?: string[];
    }
  | {
      resume: string;
      prompt: string;
      description?: string;
      max_turns?: number;
      after?: string[];
    };
export interface Output {
  text: string;
  total_chars: number;
  truncated: boolean;
  /** Run-local assistant-message revision. */
  revision?: number;
}
/** Raw assistant text, never a cumulative string. Reset replaces the candidate;
 * append counts observed UTF-16 units even after prefix retention closes. */
export type OutputDelta =
  | { type: "reset"; revision: number; max_chars?: number }
  | { type: "append"; revision: number; text: string };
export type RunActivity = "generating" | "tool" | "compacting" | "retrying";
export interface RunTelemetry {
  activity: RunActivity;
  context?: { tokens: number | null; context_window: number };
  /** Cumulative Run snapshot, not a delta. */
  usage?: UsageLedger;
}
export interface ExecutionFacts {
  kind: "success" | "error" | "aborted";
  output: Output;
  model_stop_reason?: ModelStopReason;
  error?: string;
  usage?: UsageLedger;
}
export interface Outcome {
  status: "completed" | "needs_input" | "failed" | "stopped";
  model_stop_reason?: ModelStopReason;
  /** An owner_blocked prestart failure did not run or confirm resource release. */
  reason?: string;
  /** First accepted stop source, independent of finalization diagnostics. */
  stop_source?: StopSource;
  /** Owner error code for a queued Run that failed with owner_blocked. */
  error?: string;
  question?: string;
  limit_reached: boolean;
}
export interface ResultRef {
  scope: "owner_memory";
  run_id: string;
  digest: string;
  chars: number;
  total_chars: number;
  /** Retention loss or uncertainty for the stable result, not pagination. */
  truncated: boolean;
}
export interface RunIdentity {
  owner_id: string;
  generation: string;
  agent_id: string;
  run_id: string;
}
export interface RunExecutionIdentity extends RunIdentity {
  /** This Run's 1-based admission ordinal within its Agent, including unexecuted tasks. */
  task: number;
  task_prompt: string;
}
export interface HistoryRef extends RunIdentity {
  session_id: string;
  start_entry_id: string;
  end_entry_id?: string;
}
/** Detached admission facts and current status, without the Run's bodies or spec. */
export interface RunSummary extends RunIdentity {
  name: string;
  /** 1-based admission ordinal within this Agent, including unexecuted tasks. */
  task: number;
  description: string;
  enqueue_sequence: number;
  status: RunStatus;
  elapsed_ms: number;
  finalization_pending: boolean;
  /** Observed USD for this Run alone. Absent when unknown. */
  cost?: { amount: number; partial: boolean };
  /** The Run recorded a question, even if since answered or abandoned. */
  question: boolean;
  /** A question on this Run is currently eligible for pendingQuestion(). */
  answerable: boolean;
}
export interface RunView<Extra extends object = object> {
  owner_id: string;
  generation: string;
  agent_id: string;
  run_id: string;
  name: string;
  description: string;
  spec: Extra &
    AgentSpecSnapshot & {
      context_mode: "none" | "text_snapshot";
      context_digest?: string;
      context_bytes?: number;
    };
  status: RunStatus;
  /** Settled confirms a final Run outcome, not Agent release or Owner closure. */
  phase: Phase;
  execution_exited: boolean;
  history_ref?: HistoryRef;
  history_error?: string;
  finalization_pending: boolean;
  resident: boolean;
  resumable: boolean;
  unavailable_reason?: string;
  owner_blocked: boolean;
  owner_error?: string;
  task: number;
  has_question: boolean;
  question_id?: string;
  /** Updates from this Run still queued for the parent, including host feedback. */
  pending_updates: number;
  /** Immutable Owner-local Run admission order; never a model address. */
  enqueue_sequence: number;
  elapsed_ms: number;
  execution_elapsed_ms?: number;
  turn_elapsed_ms?: number;
  /** Live exit-confirmation wait; absent after execution exits. */
  drain?: { waiting_for: DrainWait; elapsed_ms: number };
  turns: number;
  max_turns: number;
  /** The turn budget was reached; the Run may still be wrapping up, not stopped. */
  limit_reached?: true;
  runtime?: RunTelemetry;
  stop_reason?: StopReason;
  stop_source?: StopSource;
  /** An explicit user message was admitted to this Run's input path. Admission
   * only: neither delivery nor the message text is recorded here. */
  user_steered?: true;
  model_stop_reason?: ModelStopReason;
  /** May be present early for diagnostics; rely on it as final only when settled. */
  outcome?: Outcome;
  usage?: UsageLedger;
  /** Observed USD for this Agent through this Run, including live usage. */
  agent_cost?: { amount: number; partial: boolean };
  result_ref?: ResultRef;
  cleanup_errors: string[];
  discarded_inputs: string[];
  /** Runs that must complete before this one starts; their retained
   * results prefix its prompt as reference material. */
  after?: string[];
  /** Queued only: dependencies that have not settled yet. */
  blocked_by?: string[];
  /** Scheduling wait, without exposing routing to the parent model. */
  queued_for?: "dependencies" | "capacity";
  /** Joined parent messages whose composed prompt the executor acknowledged entering. */
  delivered_updates?: number;
}
export interface ResultPage<Extra extends object = object> {
  snapshot: RunView<Extra>;
  /** Lengths use UTF-16 units. The request limit defaults to 4096, max 16384;
   * a page may add one unit to keep a surrogate pair intact. */
  text: string;
  retained_chars: number;
  total_chars: number;
  /** True only at the end of a settled result without retention truncation. */
  complete: boolean;
  /** More retained text follows or retention is incomplete. A live preview
   * may also withhold a trailing high surrogate until the next delta. */
  truncated: boolean;
  /** Only for stable results with more retained text; use this to paginate. */
  next_cursor?: string;
  result_ref?: ResultRef;
}

export const normalizeRuntime = (value: unknown): RunTelemetry | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Partial<RunTelemetry>;
  if (!raw.activity || !["generating", "tool", "compacting", "retrying"].includes(raw.activity))
    return undefined;
  let context: RunTelemetry["context"];
  if (raw.context !== undefined) {
    if (
      !raw.context ||
      typeof raw.context !== "object" ||
      Array.isArray(raw.context) ||
      !(
        raw.context.tokens === null ||
        (Number.isSafeInteger(raw.context.tokens) && raw.context.tokens >= 0)
      ) ||
      !Number.isSafeInteger(raw.context.context_window) ||
      raw.context.context_window <= 0
    )
      return undefined;
    context = { tokens: raw.context.tokens, context_window: raw.context.context_window };
  }
  const usage = raw.usage === undefined ? undefined : normalizeLedger(raw.usage);
  if (raw.usage !== undefined && !usage) return undefined;
  return { activity: raw.activity, ...(context ? { context } : {}), ...(usage ? { usage } : {}) };
};

/** Only these final model messages can support success. A terminating tool
 * batch can end execution without another assistant response. */
export function modelStopError(reason: ModelStopReason, supplied?: string): string | undefined {
  if (reason === "stop" || reason === "toolUse") return undefined;
  if (supplied !== undefined) return supplied;
  return reason === "length" ? "MODEL_OUTPUT_LIMIT" : `UNEXPECTED_MODEL_STOP_REASON: ${reason}`;
}

export const normalizeFacts = (
  value: unknown,
  fallback: Output,
): { facts: ExecutionFacts; invalid: boolean } => {
  const f = value as ExecutionFacts | undefined;
  if (
    !f ||
    !["success", "error", "aborted"].includes(f.kind) ||
    !validOutput(f.output) ||
    (f.error !== undefined && typeof f.error !== "string") ||
    (f.model_stop_reason !== undefined &&
      (typeof f.model_stop_reason !== "string" ||
        !f.model_stop_reason ||
        f.model_stop_reason.length > 128))
  ) {
    return {
      invalid: true,
      facts: { kind: "error", output: fallback, error: "INVALID_EXECUTION_FACTS" },
    };
  }
  const facts = {
    kind: f.kind,
    output: f.output,
    model_stop_reason: f.model_stop_reason,
    error: f.error?.slice(0, 2048),
    usage: normalizeLedger(f.usage),
  };
  // Non-SDK ports can omit a reason, but a supplied one must agree with success.
  if (facts.kind === "success" && facts.model_stop_reason) {
    const error = modelStopError(facts.model_stop_reason, facts.error);
    if (error !== undefined) {
      facts.kind = "error";
      facts.error = error;
    }
  }
  return { invalid: false, facts };
};
export const terminal = (status: RunStatus): boolean =>
  !["queued", "running", "stopping"].includes(status);
export const validSpec = (value: unknown): value is AgentSpec => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const s = value as AgentSpec;
  return (
    typeof s.provider === "string" &&
    !!s.provider &&
    typeof s.cwd === "string" &&
    isAbsolute(s.cwd) &&
    (s.role === undefined || (typeof s.role === "string" && !!s.role)) &&
    (s.context_snapshot === undefined ||
      (typeof s.context_snapshot === "string" && Buffer.byteLength(s.context_snapshot) <= 65536))
  );
};
