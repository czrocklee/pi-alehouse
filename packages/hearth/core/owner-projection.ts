import { modelOutcomeReason, type ThinTaskEntry } from "./communication-envelope.ts";
import type { TaskSnapshot } from "./communication-snapshot.ts";
import { isSettledRecord, type CommunicationAgent } from "./communication-state.ts";
import { terminal, type ResultRef, type RunView } from "./contracts.ts";
import { taskMetadata } from "./task-metadata.ts";
import { reported } from "./usage-ledger.ts";

/** Read-only structural inputs, not another Run store. The Owner resolves
 * originals, health, queue occupancy, lease and clocks before calling these
 * projections. No ports, lifecycle transitions or retained caches live here. */
type TaskState = Pick<RunView, "status" | "phase" | "execution_exited" | "outcome">;
type TaskRecord = TaskState &
  Pick<RunView, "run_id" | "name" | "description" | "stop_source" | "user_steered">;
interface TaskSource {
  readonly record: TaskRecord & { readonly limit_reached: boolean };
  readonly question?: string;
  readonly quarantine?: string;
}
interface ViewSource<Extra extends object = object> {
  readonly record: Pick<
    RunView,
    | keyof TaskRecord
    | "owner_id"
    | "generation"
    | "agent_id"
    | "history_ref"
    | "history_error"
    | "turns"
    | "max_turns"
    | "enqueue_sequence"
    | "stop_reason"
    | "model_stop_reason"
    | "usage"
    | "cleanup_errors"
    | "discarded_inputs"
    | "after"
    | "delivered_updates"
  > & { readonly result?: RunView["result_ref"] };
  readonly specView: RunView<Extra>["spec"];
  readonly runtime?: RunView["runtime"];
}
const usageOf = (run: ViewSource) => run.record.usage ?? run.runtime?.usage;
const finalizationPending = (record: TaskState) =>
  record.execution_exited && !terminal(record.status);

/** A Run may already carry an Outcome during finalization. Neither model
 * projection may show its reason before settlement. */
export function taskOutcomeReason(record: TaskState & { readonly finalization_pending?: boolean }) {
  return isSettledRecord(record) ? modelOutcomeReason(record.outcome?.reason) : undefined;
}

/** One ephemeral, enqueue-ordered fold per Agent. A live cumulative snapshot
 * and its settled replacement represent the same Run, not two charges. */
export interface AgentRunTotals {
  task: number;
  cost?: number;
  partial: boolean;
}
export function includeRun(
  totals: AgentRunTotals,
  run: ViewSource & { readonly sessionRunAttempted?: true },
): void {
  totals.task++;
  const usage = usageOf(run);
  const cost = reported(usage, "cost");
  if (cost !== undefined) totals.cost = (totals.cost ?? 0) + cost;
  // Queueing and initialization alone don't incur Run usage. Once the session
  // has been invoked, silence isn't evidence of zero, even without inputEntered.
  totals.partial ||= usage?.partial.includes("cost") ?? !!run.sessionRunAttempted;
}

export function projectResultRef(result: Readonly<ResultRef> | undefined): ResultRef | undefined {
  if (result === undefined) return undefined;
  return {
    scope: result.scope,
    run_id: result.run_id,
    digest: result.digest,
    chars: result.chars,
    total_chars: result.total_chars,
    truncated: result.truncated,
  };
}

/** Only already-derived view facts, never a generic Owner/private-state context. */
type RunProjectionFacts = Pick<
  RunView,
  | "drain"
  | "resident"
  | "unavailable_reason"
  | "owner_error"
  | "owner_blocked"
  | "elapsed_ms"
  | "turn_elapsed_ms"
  | "execution_elapsed_ms"
  | "task"
  | "agent_cost"
  | "has_question"
  | "question_id"
  | "pending_updates"
  | "blocked_by"
  | "queued_for"
>;
export function projectRun<Extra extends object>(
  run: ViewSource<Extra>,
  facts: RunProjectionFacts,
): RunView<Extra> {
  const record = run.record;
  return structuredClone({
    owner_id: record.owner_id,
    generation: record.generation,
    run_id: record.run_id,
    agent_id: record.agent_id,
    name: record.name,
    description: record.description,
    spec: run.specView,
    status: record.status,
    phase: record.phase,
    execution_exited: record.execution_exited,
    history_ref: record.history_ref,
    history_error: record.history_error,
    drain: facts.drain,
    finalization_pending: finalizationPending(record),
    resident: facts.resident,
    resumable: !facts.unavailable_reason,
    unavailable_reason: facts.unavailable_reason,
    owner_error: facts.owner_error,
    owner_blocked: facts.owner_blocked,
    enqueue_sequence: record.enqueue_sequence,
    elapsed_ms: facts.elapsed_ms,
    turn_elapsed_ms: facts.turn_elapsed_ms,
    turns: record.turns,
    max_turns: record.max_turns,
    execution_elapsed_ms: facts.execution_elapsed_ms,
    runtime: run.runtime,
    stop_reason: record.stop_reason,
    model_stop_reason: record.model_stop_reason,
    outcome: record.outcome,
    ...(record.stop_source ? { stop_source: record.stop_source } : {}),
    ...(record.user_steered ? { user_steered: true as const } : {}),
    usage: usageOf(run),
    ...(facts.agent_cost ? { agent_cost: facts.agent_cost } : {}),
    result_ref: projectResultRef(record.result),
    cleanup_errors: record.cleanup_errors,
    discarded_inputs: record.discarded_inputs,
    task: facts.task,
    has_question: facts.has_question,
    question_id: facts.question_id,
    pending_updates: facts.pending_updates,
    ...(record.after ? { after: record.after } : {}),
    ...(facts.blocked_by?.length ? { blocked_by: facts.blocked_by } : {}),
    ...(facts.queued_for ? { queued_for: facts.queued_for } : {}),
    ...(record.delivered_updates ? { delivered_updates: record.delivered_updates } : {}),
  });
}

export function communicationRow(
  run: TaskSource,
  agent: CommunicationAgent,
  task: number,
  healthy: boolean,
  queued_for: ThinTaskEntry["queued_for"],
): ThinTaskEntry {
  const record = run.record;
  const unavailable =
    !healthy || !agent.resident || !!agent.unavailable || !!agent.exiting || !!run.quarantine;
  const outcome_reason = taskOutcomeReason(record);
  return {
    agent: record.name,
    task,
    ...(queued_for ? { queued_for } : {}),
    status: finalizationPending(record) ? "finishing" : record.status,
    ...(outcome_reason ? { outcome_reason } : {}),
    ...(agent.question?.run_id === record.run_id ? { has_question: true } : {}),
    ...(record.limit_reached ? { turn_budget_reached: true } : {}),
    ...(unavailable ? { unavailable: true } : {}),
  };
}

type TaskProjectionFacts = Pick<TaskSnapshot, "row" | "question_id" | "result" | "diagnostics">;
export function communicationTask(
  run: TaskSource,
  historical: boolean,
  facts: TaskProjectionFacts,
): TaskSnapshot {
  const settled = isSettledRecord(run.record);
  return {
    row: facts.row,
    settled,
    ...taskMetadata(run.record),
    ...(facts.question_id ? { question_id: facts.question_id } : {}),
    ...(run.question !== undefined && (historical || settled) ? { question: run.question } : {}),
    result: facts.result,
    ...(run.record.stop_source ? { stop_source: run.record.stop_source } : {}),
    ...(run.record.user_steered ? { user_steered: true as const } : {}),
    diagnostics: facts.diagnostics,
  };
}
