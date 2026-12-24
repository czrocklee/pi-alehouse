import type {
  AgentSpecSnapshot,
  DrainWait,
  ExecutionFacts,
  HistoryRef,
  Outcome,
  Output,
  OutputDelta,
  RunExecutionIdentity,
  RunIdentity,
  RunTelemetry,
} from "./contracts.ts";
import type { UsageLedger } from "./usage-ledger.ts";

/** Journal callbacks receive detached data arguments; mutating them does not
 * update the Owner's Run, spec or usage. Returned refs are validated and
 * copied, not retained by reference. Malformed refs are local history failures. */
export interface HistoryPort {
  /** Local session history uncertainty. It does not by itself stop other Agents. */
  readonly error?: string;
  /** Hearth supplies declared spec without raw context_snapshot or host extras.
   * Return undefined when history is unavailable by design (e.g. no persistence).
   * Otherwise return the supplied Run identity and bound session ID, with a
   * nonempty opaque start entry ID and no end entry ID. */
  begin(
    run: RunIdentity,
    spec: AgentSpecSnapshot,
  ): HistoryRef | undefined | Promise<HistoryRef | undefined>;
  /** Return the same identity, session and start entry ID, with an optional
   * nonempty opaque end entry ID. Append uncertainty fails. */
  finish(
    ref: HistoryRef,
    outcome: Outcome,
    output: Output,
    usage?: UsageLedger,
  ): HistoryRef | Promise<HistoryRef>;
}
export interface RunCallbacks {
  /** Acknowledge this Run's actual input entry, not a call to run(), a turn,
   * or output. Report real entry even if stop races it; do not acknowledge
   * input skipped by a stop. Entry consumes a reserved answer token.
   * Success without entry quarantines the Agent and fails the Run unless an
   * accepted stop already determines its outcome. */
  inputEntered(): void;
  output(output: Output): void;
  /** Required incremental execution seam. The Owner computes totals and caps;
   * final output still validates the observed prefix in the same revision.
   * A consumer that cannot receive deltas fails closed at the first reset. */
  outputDelta(delta: OutputDelta): void;
  runtime?(snapshot: RunTelemetry): void;
  /** Diagnostic observation only. Does not settle, stop or release execution. */
  drain?(waiting_for: DrainWait): void;
  turnStart(): void;
  turnEnd(continuing?: boolean): void;
  question(text: string): "recorded" | "already_recorded";
  /** Returns this child report's 1-based number on the current Run. */
  update(text: string): number;
  /** Host only. Blank or oversized text throws even after input closes.
   * Valid feedback is silently dropped when input is closed or quota is full;
   * a normal return does not confirm enqueueing. */
  hostFeedback?(message: string): void;
}
/** Where a steered message came from, as observed by the execution port. */
export type InputOrigin = "parent" | "user" | "orchestration";

export interface AgentSessionPort {
  readonly session_id: string;
  readonly history?: HistoryPort;
  canInput(): boolean;
  /** Fulfillment AND rejection acknowledge execution exit. Keep this promise
   * pending until work owned by this Run can no longer execute. If a stop or
   * idle wait times out, report drain if useful, but do not settle on timeout
   * alone. Hearth may start another Run in this execution slot on settlement. */
  run(
    prompt: string,
    callbacks: RunCallbacks,
    identity: RunExecutionIdentity,
  ): Promise<ExecutionFacts>;
  /** Recheck valid() at the point of delivery, after any asynchronous wait.
   * Return false for a known refusal; acceptance by the Owner is not delivery. */
  steer(
    message: string,
    valid: () => boolean,
    origin?: InputOrigin,
    /** For a guarded parent instruction: child reports already accepted on this Run. */
    afterReports?: number,
  ): Promise<boolean>;
  /** Request a cooperative stop; its return is not evidence of execution exit. */
  stop(): Promise<void>;
  clearInputs(): string[];
  /** Release the Agent's session. Only shutdownExited: true with no errors
   * confirms cleanup; a timeout or malformed report is not confirmation. */
  dispose(): Promise<{ shutdownExited: boolean; errors: string[] }>;
}
/** One lease acquisition, never rebound in place. Hearth captures the identity
 * at open; the lease still supplies live ownership. No durable acceptance or
 * restart replay. */
export interface OwnerLease {
  readonly owner_id: string;
  readonly generation: string;
  /** Check live ownership of this acquisition. Throw if it cannot be confirmed;
   * otherwise return undefined synchronously. */
  assertHeld(): void;
  /** Release only this acquisition, never a replacement lease. Return undefined
   * synchronously on confirmed release; throw if release is uncertain. */
  close(): void;
}

export class OrchestrationError extends Error {
  constructor(
    readonly code: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(code);
    this.name = "OrchestrationError";
  }
}
/** Bounded host diagnostics. Neither a throwing accessor nor a proxy may
 * replace the classification of an execution, history or cleanup failure. */
export function errorText(error: unknown): string {
  try {
    if (error instanceof OrchestrationError) {
      const detail = error.details.error;
      if (typeof detail === "string") return `${error.code}: ${detail}`.slice(0, 2048);
    }
    return String(error).slice(0, 2048);
  } catch {
    return "Unprintable failure";
  }
}
/** Shared parent history write failure from HistoryPort.begin or finish.
 * Blocks new work Owner-wide; does not preclude confirmed shutdown. Ordinary
 * local history errors do not have this scope. */
export class ParentHistoryError extends Error {
  readonly code = "PARENT_HISTORY_UNAVAILABLE";
  constructor(cause: unknown) {
    super(`PARENT_HISTORY_UNAVAILABLE: ${errorText(cause)}`, { cause });
  }
}
/** Session initialization failed and cleanup of the partial session is
 * unconfirmed. Blocks new work and keeps uncertain resources reserved. */
export class SessionInitializationError extends AggregateError {
  readonly code = "CHILD_INITIALIZATION_FAILED";
  constructor(original: unknown, cleanup: unknown) {
    super(
      [original, cleanup],
      `CHILD_INITIALIZATION_FAILED: ${errorText(original)}; ${errorText(cleanup)}`,
      { cause: original },
    );
  }
}
/** True for a SessionInitializationError from any copy of Hearth. A host may
 * resolve a different install of this package, so identity is the stable code,
 * not the class. A false positive only keeps resources reserved. */
export function isSessionInitializationError(error: unknown): boolean {
  try {
    return portErrorCode(error) === "CHILD_INITIALIZATION_FAILED";
  } catch {
    // A throwing accessor cannot prove an ordinary failure either.
    return true;
  }
}
/** This Agent's session is unsafe to reuse, not an ordinary Run failure or
 * by itself a shared Owner fault. */
export class SessionUnavailableError extends Error {
  readonly code = "SESSION_UNAVAILABLE";
  usage?: UsageLedger;
  constructor(
    readonly reason: string,
    cause: unknown,
  ) {
    super(`SESSION_UNAVAILABLE (${reason}): ${errorText(cause)}`, { cause });
  }
}

/** Keep local class identity and recognize the same port signals from other
 * installs. Owner callers guard this read, including prototype and code traps. */
export function portErrorCode(error: unknown): string | undefined {
  if (error instanceof SessionInitializationError) return "CHILD_INITIALIZATION_FAILED";
  if (error instanceof SessionUnavailableError) return "SESSION_UNAVAILABLE";
  if (error instanceof ParentHistoryError) return "PARENT_HISTORY_UNAVAILABLE";
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}
