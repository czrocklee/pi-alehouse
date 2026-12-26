import type { StopSource } from "./contracts.ts";
import type { QuestionId } from "./question-id.ts";
import { encodeResultCursor } from "./result-cursor.ts";
import type { TaskMetadata } from "./task-metadata.ts";

/** Model binding limits Agent names and resident count. The Owner enforces
 * question and update bounds even without a bound model publisher. */
export const COMMUNICATION_LIMITS = Object.freeze({
  agents: 16,
  finished: 8,
  text_units: 16384,
  envelope_bytes: 65536,
  agent_name_units: 24, // Existing [a-z][a-z0-9-]* name alphabet needs no escaping.
  label_units: 120,
  child_text_units: 8192,
  agent_updates: 16, // Across all of an Agent's Runs in the same Owner FIFO.
  owner_updates: 64, // Child-origin allowance only.
  owner_feedback_updates: 16,
  agent_feedback_updates: 1,
  pending_updates: 80, // One physical FIFO: 64 child + 16 Owner feedback entries.
});

export const MODEL_AGENT_NAME_PATTERN = "^[a-z][a-z0-9-]{0,23}$";
const modelAgentName = new RegExp(MODEL_AGENT_NAME_PATTERN);
/** Shared model projection/admission rule, not the generic core name contract. */
export const isModelAgentName = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= COMMUNICATION_LIMITS.agent_name_units &&
  modelAgentName.exec(value)?.[0] === value;
/** A taken name is often the caller's own repeated spawn: check before spawning
 * the same work twice. Otherwise it still wants a NEW Agent; never redirect it to reuse. */
export const AGENT_EXISTS_RESOLUTION =
  "This name is taken; check agent_list, it may be your own earlier spawn of this task. Names are never reused, even after agent_kill: for a new Agent, choose another name.";

export type TaskStatus =
  | "queued"
  | "running"
  | "stopping"
  | "finishing"
  | "completed"
  | "needs_input"
  | "failed"
  | "stopped";
/** Why a queued task has not started. Not a provider id, model, or queue depth. */
export type QueueWait = "dependencies" | "provider_capacity";
/** Host RunView.queued_for value to the model's self-describing one. */
export const modelQueueWait = (value: unknown): QueueWait | undefined =>
  value === "dependencies" ? value : value === "capacity" ? "provider_capacity" : undefined;
export const isQueueWait = (value: unknown): value is QueueWait =>
  value === "dependencies" || value === "provider_capacity";
/** The reply explains the gate itself; fixed text, so its bytes are bounded. */
export const DELEGATION_OFF =
  "Delegation is off: do the work yourself, without new Agents, tasks, steering or answers. Accepted work continues.";
/** Fixed reminder for non-waiting or timed-out observations with unfinished work
 * or an answerable question; appended to the tool reply so the prompt prefix stays cached. */
export const NEXT_WAIT_REMINDER =
  "Agents never notify you: call agent_wait to collect results and questions before you reply.";
/** Maximum model-facing wait (4 minutes, inside Anthropic's 5-minute prompt cache TTL). */
export const MODEL_WAIT_MAX_MS = 240_000;
export const isModelWait = (ms: number): boolean =>
  Number.isInteger(ms) && ms >= 0 && ms <= MODEL_WAIT_MAX_MS;
/** Single runtime source of the known projected model-facing outcome-reason
 * vocabulary. The projected type, the admission predicate and the conservative
 * fixture's longest value all derive from this one tuple, so a new projected
 * reason can never silently invalidate the proved byte bound. Core's internal
 * `owner_blocked` maps explicitly to `delegation_unavailable` in
 * `modelOutcomeReason`; other unknown nonempty strings map to `other`. */
const PROJECTED_OUTCOME_REASONS = [
  "turn_limit",
  "output_limit",
  "context_change_failed",
  "delegation_unavailable",
  "dependency_not_completed",
  "unexpected_abort",
  "execution_error",
  "finalization_failed",
  "input_not_observed",
] as const;
export type OutcomeReason = (typeof PROJECTED_OUTCOME_REASONS)[number] | "other";
const MODEL_OUTCOME_REASONS: ReadonlySet<string> = new Set<string>([
  ...PROJECTED_OUTCOME_REASONS,
  "other",
]);
/** Bounded admission predicate for the projected vocabulary, including the
 * `other` bucket; other raw reason strings are not members. */
export const isOutcomeReason = (value: unknown): value is OutcomeReason =>
  typeof value === "string" && MODEL_OUTCOME_REASONS.has(value);
/** Shared projection/admission rule for terminal outcome reasons, reused by
 * parent list/stop projections. Core's internal `owner_blocked` projects to
 * `delegation_unavailable`, any other nonempty reason projects to `other`, and
 * absent/empty/non-string values project to no fact. */
export const modelOutcomeReason = (value: unknown): OutcomeReason | undefined =>
  typeof value !== "string" || !value
    ? undefined
    : value === "owner_blocked"
      ? "delegation_unavailable"
      : isOutcomeReason(value)
        ? value
        : "other";
/** Core Owner-level unavailability reasons that project to `delegation_unavailable`
 * on model-facing task rows (`agent_list` / `agent_stop`), matching `agent_wait`
 * and `agent_read`. */
const OWNER_UNAVAILABLE_REASONS: ReadonlySet<string> = new Set([
  "owner_closed",
  "owner_cleanup_uncertain",
  "owner_internal_error",
  "owner_parent_unavailable",
  "owner_lease_lost",
]);
export const modelUnavailableReason = (value: unknown): string | undefined =>
  typeof value !== "string" || !value
    ? undefined
    : OWNER_UNAVAILABLE_REASONS.has(value)
      ? "delegation_unavailable"
      : value;
/** Longest current vocabulary value, derived so a longer future reason grows
 * the conservative proof and fails its exact byte assertions instead of
 * silently under-reserving the envelope. */
const LONGEST_OUTCOME_REASON = PROJECTED_OUTCOME_REASONS.reduce((longest, reason) =>
  reason.length > longest.length ? reason : longest,
);
export type CommunicationReason =
  | "snapshot"
  | "not_waited"
  | "aborted"
  | "delegation_unavailable"
  | "question"
  | "task_issue"
  | "done"
  | "update"
  | "nothing_pending"
  | "timeout";

/** Aborts and timeouts may show task state but consume no communication. */
export const presentsCommunication = (reason: CommunicationReason): boolean =>
  reason !== "aborted" && reason !== "timeout";

/** Required retained facts. No diagnostics or arbitrary strings may be added here.
 * agent matches ^[a-z][a-z0-9-]{0,23}$; task is a positive safe integer. */
export interface ThinTaskEntry {
  readonly agent: string;
  readonly task: number;
  readonly status: TaskStatus;
  /** Queued rows only. Mandatory when set: packing must not yield it. */
  readonly queued_for?: QueueWait;
  /** True settled terminal rows only; never with queued_for or a nonterminal
   * status. Required when the authoritative settled Run carries a nonempty
   * outcome reason; packing reserves it and can never yield it. */
  readonly outcome_reason?: OutcomeReason;
  readonly has_question?: true;
  readonly turn_budget_reached?: true;
  readonly unavailable?: true;
  readonly question_truncated?: true;
  /** The shown result is incomplete and has no cursor: a live preview. A final
   * result with more to read carries next_cursor instead. */
  readonly result_truncated?: true;
}

/** Optional text/metadata can yield to the retained control layer when packing. */
export interface TaskEntry extends ThinTaskEntry, Partial<TaskMetadata> {
  /** Explicit user Stop provenance in its fixed public wording; the private
   * capture and core domain keep stop_source. Optional metadata may
   * yield at saturation. */
  readonly stopped_by?: StopSource;
  /** The user messaged this task directly, so its result may deliberately differ
   * from the brief. Admission only; optional metadata may yield at saturation. */
  readonly user_steered?: true;
  readonly question_id?: QuestionId;
  readonly question?: string;
  readonly result?: string;
  /** The settled result may be incomplete despite matching retained and total counts. */
  readonly result_uncertain?: true;
  readonly next_cursor?: string;
  readonly lost_chars?: number; // Text never retained, not text displaced by packing.
  readonly error?: string;
  readonly host_error?: string;
  readonly unavailable_reason?: string;
}

export type SendDelivery = "added_to_brief" | "steered" | "input_closed" | "refused_unread_updates";

export type CommunicationAction =
  | {
      readonly type: "agent_spawn" | "agent_run" | "agent_answer";
      readonly agent: string;
      readonly task: number;
    }
  | {
      readonly type: "agent_send";
      readonly agent: string;
      readonly task: number;
      readonly delivery: SendDelivery;
    };

/** A nonblocking report for the parent. Completion reminders and blocking
 * questions keep their own task identity and publication rules. */
export interface UpdateEntry {
  readonly agent: string;
  readonly task: number;
  readonly label: string; // At most 120 UTF-16 units, outside the text budget.
  readonly message: string; // Nonblank, 1..8192 UTF-16 units including whitespace, shown whole.
  /** Absent on child-authored text, even if it imitates host feedback. */
  readonly source?: "host";
}
export interface FinishedEntry extends ThinTaskEntry {
  /** Optional independently of the thin row and its presentation commit. */
  readonly label?: string;
  /** May yield independently of the finished row and its presentation commit.
   * Fixed public wording; the private capture keeps stop_source. */
  readonly stopped_by?: StopSource;
  readonly user_steered?: true;
}

/** Projection only; these arrays must never become another persistent registry.
 * Counts are safe integers, emitted only when positive. Arrays are bounded by COMMUNICATION_LIMITS. */
export interface RetainedEnvelope {
  readonly action?: CommunicationAction;
  readonly reason: CommunicationReason;
  readonly next?: typeof NEXT_WAIT_REMINDER;
  readonly delegation_off?: typeof DELEGATION_OFF;
  readonly tasks: readonly ThinTaskEntry[];
  readonly updates?: readonly UpdateEntry[];
  readonly updates_pending?: number;
  readonly also_finished_pending?: number;
  readonly response_limit_reached?: true;
}

export interface CommunicationEnvelope extends RetainedEnvelope {
  readonly tasks: readonly TaskEntry[];
  readonly also_finished?: readonly FinishedEntry[];
}

/** Exact UTF-8 size of {content:[{type:"text",text:JSON.stringify(value)}]}.
 * Both JSON layers count; usage and any later SDK metadata do not. Serialization
 * failures propagate, so a caller must check before any publication commit. */
export function communicationEnvelopeBytes(value: unknown): number {
  const text = JSON.stringify(value);
  if (text === undefined)
    throw new TypeError("Communication envelope must have a JSON representation");
  return Buffer.byteLength(JSON.stringify({ content: [{ type: "text", text }] }), "utf8");
}

/** Only question, result and update.message spend the body budget. */
export function communicationTextUnits(value: CommunicationEnvelope): number {
  return (
    value.tasks.reduce(
      (sum, row) => sum + (row.question?.length ?? 0) + (row.result?.length ?? 0),
      0,
    ) + (value.updates ?? []).reduce((sum, update) => sum + update.message.length, 0)
  );
}

export interface CommunicationBudget {
  readonly text_units: number;
  readonly envelope_bytes: number;
  readonly fits: boolean;
}

/** Budget/array-cap check, not a schema validator or packer. Callers provide
 * ordinary typed projection data with bounded names, labels, tokens and scalars.
 * In particular, it never silently truncates rows, fields, or update bodies. */
export function communicationBudget(value: CommunicationEnvelope): CommunicationBudget {
  const text_units = communicationTextUnits(value);
  const envelope_bytes = communicationEnvelopeBytes(value);
  return {
    text_units,
    envelope_bytes,
    fits:
      text_units <= COMMUNICATION_LIMITS.text_units &&
      envelope_bytes <= COMMUNICATION_LIMITS.envelope_bytes &&
      value.tasks.length <= COMMUNICATION_LIMITS.agents &&
      (value.also_finished?.length ?? 0) <= COMMUNICATION_LIMITS.finished &&
      (value.updates?.length ?? 0) <= COMMUNICATION_LIMITS.pending_updates,
  };
}

/** Intentionally impossible action combines the longest verb with delivery.
 * This conservative fixture is NOT a valid action for actual tool replies.
 * Optional question IDs provide a separate, stronger metadata bound. */
export interface RetainedEnvelopeBound extends Omit<RetainedEnvelope, "action" | "tasks"> {
  readonly action: {
    readonly type: "agent_answer";
    readonly agent: string;
    readonly task: number;
    readonly delivery: "refused_unread_updates";
  };
  readonly tasks: readonly (ThinTaskEntry & {
    readonly outcome_reason: OutcomeReason;
    readonly question_id?: QuestionId;
    readonly question?: string;
    readonly next_cursor?: string;
  })[];
}

/** Fresh pure proof data, with one complete update and every bounded control
 * at its maximum, including the fixed feedback source tag even for a worst-escaped
 * child-sized body. Five flags coexist conservatively with the longest outcome
 * reason (derived from the single vocabulary tuple) on the longest terminal
 * status; that pairing is a byte ceiling, not a
 * legal packed row. result_truncated also bounds the shorter, mutually exclusive
 * result_uncertain flag on a settled page. This terminal outcome shape is the ceiling for the
 * nonterminal scheduling shape: a maximal row's outcome_reason (48 double-JSON
 * bytes) exceeds its queued_for (37), and every nonterminal status is shorter
 * than needs_input, so queued_for never coexists here with a terminal cause. No stored Owner/Run state.
 * The bound excludes any redundant pending-name array. Every reply
 * carries a reason; this fixture reserves the longest one (`delegation_unavailable`). Including
 * all question IDs/cursors/empty question fields, fixed `next` and `delegation_off`
 * notices, and an 8192-NUL update, it stays within envelope_bytes.
 * The proof depends on these exact keys and bounds, not arbitrary JSON data. */
export function retainedEnvelopeFixture(
  message: string,
  withQuestionIds = false,
  withResultCursors = false,
): RetainedEnvelopeBound {
  const name = "a".repeat(COMMUNICATION_LIMITS.agent_name_units);
  const max = Number.MAX_SAFE_INTEGER;
  return {
    reason: "delegation_unavailable",
    action: { type: "agent_answer", agent: name, task: max, delivery: "refused_unread_updates" },
    tasks: Array.from({ length: COMMUNICATION_LIMITS.agents }, () => ({
      agent: name,
      task: max,
      status: "needs_input",
      outcome_reason: LONGEST_OUTCOME_REASON,
      has_question: true,
      turn_budget_reached: true,
      unavailable: true,
      question_truncated: true,
      result_truncated: true,
      ...(withQuestionIds ? { question_id: `q_${"f".repeat(32)}` } : {}),
      ...(withResultCursors
        ? {
            next_cursor: encodeResultCursor(
              { owner: "owner", generation: "generation", run: "run", version: "version" },
              max,
            ),
            ...(withQuestionIds ? { question: "" } : {}),
          }
        : {}),
    })),
    updates: [
      {
        agent: name,
        task: max,
        label: "\u0000".repeat(COMMUNICATION_LIMITS.label_units),
        message,
        source: "host",
      },
    ],
    next: NEXT_WAIT_REMINDER,
    delegation_off: DELEGATION_OFF,
    updates_pending: max,
    also_finished_pending: max,
    response_limit_reached: true,
  };
}

/** Enqueue size admission uses the entire worst-case retained shape, including
 * question IDs, empty question fields and fixed-width result cursors, not
 * message-only JSON. Whole omitted results remain addressable. Callers still validate nonblank
 * text, source Run/generation/gate, and Owner-first/Agent-second FIFO quotas.
 * A false size admission can be mapped to UPDATE_TOO_LARGE without enqueuing.
 * This helper does not allocate a queue, cache counts, or claim delivery. */
export function updateAdmissionBudget(message: string): CommunicationBudget {
  const text_units = message.length;
  const envelope_bytes = communicationEnvelopeBytes(retainedEnvelopeFixture(message, true, true));
  return {
    text_units,
    envelope_bytes,
    fits:
      text_units >= 1 &&
      text_units <= COMMUNICATION_LIMITS.child_text_units &&
      text_units <= COMMUNICATION_LIMITS.text_units &&
      envelope_bytes <= COMMUNICATION_LIMITS.envelope_bytes,
  };
}
