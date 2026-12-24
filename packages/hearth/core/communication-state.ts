import {
  COMMUNICATION_LIMITS,
  updateAdmissionBudget,
  modelOutcomeReason,
  type CommunicationEnvelope,
  type ThinTaskEntry,
} from "./communication-envelope.ts";
import type { CommunicationReferences, CommunicationSnapshot } from "./communication-snapshot.ts";
import { terminal, type Phase, type RunStatus } from "./contracts.ts";
import { taskMetadata, type TaskMetadata } from "./task-metadata.ts";
import type { CoreObservationReason } from "./observation-scheduler.ts";
import { OrchestrationError } from "./ports.ts";
import { questionId, type QuestionId } from "./question-id.ts";

/** Structural views of ORIGINAL Owner objects, not another set of records.
 * The production controller satisfies these interfaces directly. These
 * helpers create only transient selections/snapshots; the Owner owns storage.
 * Callers supply authoritative current-Owner/generation objects, not model
 * input. Effecting callers must pass the scheduler gate before mutations;
 * child acceptance additionally checks current Run, input gate, stop and exit. */
export interface CommunicationRun {
  readonly record: {
    readonly owner_id: string;
    readonly generation: string;
    readonly run_id: string;
    readonly agent_id: string;
    readonly enqueue_sequence: number;
    readonly name: string;
    readonly description: string;
    readonly status: RunStatus;
    readonly phase: Phase;
    readonly execution_exited: boolean;
    readonly outcome?: { readonly limit_reached: boolean; readonly reason?: string };
  };
  question?: string;
  readonly quarantine?: string;
  finished_presented: boolean;
  settled_seq?: number;
}
export interface CommunicationAgent {
  readonly id: string;
  readonly current?: string;
  readonly resident: boolean;
  readonly unavailable?: string;
  readonly exiting?: true;
  readonly question?: { readonly run_id: string; readonly reserved_by?: string };
}
export interface PendingUpdate<Run extends CommunicationRun = CommunicationRun> {
  readonly run: Run;
  readonly message: string;
  /** Trusted host feedback uses its own cap and never spends child update slots. */
  readonly source?: "host";
}
/** Update origin is not the completion target. Agent scope deliberately crosses
 * Runs; Owner scope deliberately includes killed/historical Agent messages. */
export type UpdateScope<Run extends CommunicationRun = CommunicationRun> =
  | { readonly kind: "owner" }
  | { readonly kind: "agents"; readonly agent_ids: readonly string[] }
  | { readonly kind: "run"; readonly run: Run };

export function scopedUpdates<Run extends CommunicationRun>(
  pending: readonly PendingUpdate<Run>[],
  scope: UpdateScope<Run>,
): PendingUpdate<Run>[] {
  return pending.filter(
    (update) =>
      scope.kind === "owner" ||
      (scope.kind === "run"
        ? update.run === scope.run
        : scope.agent_ids.includes(update.run.record.agent_id)),
  );
}
/** Shared original-record/RunView predicate. Owner installs terminal status and
 * settled phase together, but structural callers can supply partial views.
 * A retained Outcome, or absence of finalization_pending alone, is not proof. */
export function isSettledRecord(record: {
  readonly phase?: Phase;
  readonly status?: RunStatus;
  readonly execution_exited?: boolean;
  readonly finalization_pending?: boolean;
}): boolean {
  return (
    record.phase === "settled" &&
    record.execution_exited === true &&
    (record.finalization_pending === undefined || record.finalization_pending === false) &&
    record.status !== undefined &&
    terminal(record.status)
  );
}
export const isCommunicationSettled = (run: CommunicationRun): boolean =>
  isSettledRecord(run.record);

/** Health is a pure core fact and EXCLUDES delegation admission. Off may hide
 * answer but must not erase a pending question's identity in explicit reads. */
export function canAnswerQuestion(
  agent: CommunicationAgent,
  run: CommunicationRun,
  ownerHealthy: boolean,
): boolean {
  return (
    ownerHealthy &&
    agent.id === run.record.agent_id &&
    agent.resident &&
    agent.unavailable === undefined &&
    !agent.exiting &&
    agent.current === undefined &&
    agent.question?.run_id === run.record.run_id &&
    agent.question.reserved_by === undefined &&
    isCommunicationSettled(run) &&
    run.record.status === "needs_input" &&
    run.question !== undefined &&
    run.quarantine === undefined
  );
}
export function actionableQuestionId(
  agent: CommunicationAgent,
  run: CommunicationRun,
  ownerHealthy: boolean,
): QuestionId | undefined {
  return canAnswerQuestion(agent, run, ownerHealthy)
    ? questionId(run.record.owner_id, run.record.generation, run.record.run_id)
    : undefined;
}

/** Never compare question bodies on replay; even a later identical body must
 * still pass validation. Run/generation/input gate checks precede this helper. */
export function recordFirstQuestion(
  run: CommunicationRun,
  text: unknown,
): "recorded" | "already_recorded" {
  if (
    typeof text !== "string" ||
    text.length > COMMUNICATION_LIMITS.child_text_units ||
    !/\S/.test(text)
  ) {
    throw new OrchestrationError("INVALID_QUESTION", {
      limit: COMMUNICATION_LIMITS.child_text_units,
    });
  }
  if (run.question !== undefined) return "already_recorded";
  run.question = text;
  return "recorded";
}

function validUpdateText(
  message: unknown,
  invalidCode: "INVALID_UPDATE" | "INVALID_HOST_FEEDBACK",
): string {
  if (typeof message !== "string" || !/\S/.test(message)) throw new OrchestrationError(invalidCode);
  if (message.length > COMMUNICATION_LIMITS.child_text_units) {
    throw new OrchestrationError("UPDATE_TOO_LARGE", {
      limit: COMMUNICATION_LIMITS.child_text_units,
    });
  }
  return message;
}

function admitUpdate<Run extends CommunicationRun>(
  pending: PendingUpdate<Run>[],
  entry: PendingUpdate<Run>,
): PendingUpdate<Run> {
  if (!updateAdmissionBudget(entry.message).fits) {
    throw new OrchestrationError("UPDATE_TOO_LARGE", {
      limit: COMMUNICATION_LIMITS.envelope_bytes,
    });
  }
  const update = Object.freeze(entry);
  pending.push(update);
  return update;
}

/** Quotas cover every Run of this Agent but never the other source's allowance. */
function updateCounts(
  pending: readonly PendingUpdate[],
  run: CommunicationRun,
  source: PendingUpdate["source"],
) {
  let owner = 0,
    agent = 0;
  for (const update of pending) {
    if (update.source !== source) continue;
    owner++;
    if (update.run.record.agent_id === run.record.agent_id) agent++;
  }
  return { owner, agent };
}

/** SDK-free recovery guidance; hosts may add instructions for their own tools. */
export const UPDATE_QUEUE_FULL_RESOLUTION =
  "Do not retry in a loop; keep the information in your final result and continue work you can do.";
/** The sole FIFO is supplied by the Owner. No child call-ID cache, counter,
 * queue eviction, wake, or execution stop lives in this admission primitive. */
export function enqueueUpdate<Run extends CommunicationRun>(
  pending: PendingUpdate<Run>[],
  run: Run,
  message: unknown,
): PendingUpdate<Run> {
  const text = validUpdateText(message, "INVALID_UPDATE");
  const { owner, agent } = updateCounts(pending, run, undefined);
  if (owner >= COMMUNICATION_LIMITS.owner_updates) {
    throw new OrchestrationError("UPDATE_QUEUE_FULL", {
      scope: "owner",
      limit: COMMUNICATION_LIMITS.owner_updates,
      resolution: UPDATE_QUEUE_FULL_RESOLUTION,
    });
  }
  if (agent >= COMMUNICATION_LIMITS.agent_updates) {
    throw new OrchestrationError("UPDATE_QUEUE_FULL", {
      scope: "agent",
      limit: COMMUNICATION_LIMITS.agent_updates,
      resolution: UPDATE_QUEUE_FULL_RESOLUTION,
    });
  }
  return admitUpdate(pending, { run, message: text });
}

/** Same FIFO/scopes/publication as child updates, with independently bounded
 * optional capacity. Feedback past its quota or on a Run whose input gate is
 * closed (`open` false) is dropped: it never throws, evicts or retries, and
 * never spends a child's allowance. Invalid text still throws. */
export function enqueueHostFeedback<Run extends CommunicationRun>(
  pending: PendingUpdate<Run>[],
  run: Run,
  message: unknown,
  open: boolean,
): PendingUpdate<Run> | undefined {
  const text = validUpdateText(message, "INVALID_HOST_FEEDBACK");
  if (!open) return undefined;
  const { owner, agent } = updateCounts(pending, run, "host");
  if (
    owner >= COMMUNICATION_LIMITS.owner_feedback_updates ||
    agent >= COMMUNICATION_LIMITS.agent_feedback_updates
  )
    return undefined;
  return admitUpdate(pending, { run, message: text, source: "host" });
}

/** Derived 1-based rank across ALL retained Runs for this Agent. Label and
 * current task never replace the original assignment's identity. */
export function taskOrdinal(run: CommunicationRun, runs: Iterable<CommunicationRun>): number {
  let found = false,
    ordinal = 1;
  for (const candidate of runs) {
    if (candidate === run) found = true;
    else if (
      candidate.record.agent_id === run.record.agent_id &&
      candidate.record.enqueue_sequence < run.record.enqueue_sequence
    )
      ordinal++;
  }
  if (!found) throw new OrchestrationError("INVALID_COMMUNICATION_RUN");
  return ordinal;
}
/** One ephemeral index per projection/validation. Keys are original objects,
 * never names/IDs supplied by a snapshot. Accept unordered structural inputs;
 * Owner storage is already enqueue-ordered and takes the linear fast path. */
export function taskOrdinals<Run extends CommunicationRun>(
  runs: readonly Run[],
): ReadonlyMap<Run, number> {
  const ordered = runs.every(
    (run, index) =>
      index === 0 || runs[index - 1]!.record.enqueue_sequence <= run.record.enqueue_sequence,
  )
    ? runs
    : [...runs].sort((a, b) => a.record.enqueue_sequence - b.record.enqueue_sequence);
  const counts = new Map<string, { count: number; sequence: number; ordinal: number }>(),
    ordinals = new Map<Run, number>();
  for (const run of ordered) {
    const { agent_id, enqueue_sequence } = run.record,
      previous = counts.get(agent_id);
    const ordinal =
      previous?.sequence === enqueue_sequence ? previous.ordinal : (previous?.count ?? 0) + 1;
    counts.set(agent_id, {
      count: (previous?.count ?? 0) + 1,
      sequence: enqueue_sequence,
      ordinal,
    });
    ordinals.set(run, ordinal);
  }
  return ordinals;
}
export function finishedCandidates<Run extends CommunicationRun>(runs: readonly Run[]): Run[] {
  const candidates = runs.filter((run) => isCommunicationSettled(run) && !run.finished_presented);
  if (candidates.some((run) => !Number.isSafeInteger(run.settled_seq) || run.settled_seq! <= 0)) {
    throw new OrchestrationError("INVALID_SETTLEMENT_SEQUENCE");
  }
  return candidates.sort((a, b) => a.settled_seq! - b.settled_seq!);
}

/** Bind once. Each Agent contributes at most one Run. A current continuation
 * suppresses an old question even after its reservation has been released. */
export function defaultObservationTargets<Run extends CommunicationRun>(
  agents: readonly CommunicationAgent[],
  runs: readonly Run[],
  admissionEnabled: boolean,
  ownerHealthy: boolean,
): Run[] {
  const byId = new Map(runs.map((run) => [run.record.run_id, run]));
  const targets: Run[] = [];
  for (const agent of agents) {
    if (agent.current !== undefined) {
      const current = byId.get(agent.current);
      if (!current || current.record.agent_id !== agent.id)
        throw new OrchestrationError("INVALID_COMMUNICATION_RUN");
      if (!terminal(current.record.status)) targets.push(current);
      continue;
    }
    const question = agent.question && byId.get(agent.question.run_id);
    if (admissionEnabled && question && canAnswerQuestion(agent, question, ownerHealthy))
      targets.push(question);
  }
  return targets;
}

/** Read-only: whether an Owner-scope agent_wait would still have something to
 * present -- work that has not settled, a finished notice not yet presented,
 * any pending update (Owner scope includes killed Agents) or a question
 * agent_answer could accept. Built from the same predicates agent_wait uses so
 * the two cannot disagree; it consumes and commits nothing. */
export function owesObservation<Run extends CommunicationRun>(options: {
  readonly agents: readonly CommunicationAgent[];
  readonly runs: readonly Run[];
  readonly pending: readonly PendingUpdate<Run>[];
  readonly admissionEnabled: boolean;
  readonly ownerHealthy: boolean;
}): boolean {
  return (
    options.runs.some((run) => !isCommunicationSettled(run)) ||
    finishedCandidates(options.runs).length > 0 ||
    options.pending.length > 0 ||
    defaultObservationTargets(
      options.agents,
      options.runs,
      options.admissionEnabled,
      options.ownerHealthy,
    ).length > 0
  );
}

/** Pure core prefilter. Abort/deadline and snapshot policy belong to the shared
 * scheduler; registration captures reportedBlockAtStart, never consumes it. */
export function communicationReadiness<Run extends CommunicationRun>(options: {
  readonly targets: readonly Run[];
  readonly agents: readonly CommunicationAgent[];
  readonly mode: "all" | "any";
  readonly ownerHealthy: boolean;
  readonly currentBlocked?: string;
  readonly reportedBlockAtStart?: string;
  readonly pending: readonly PendingUpdate<Run>[];
  readonly scope: UpdateScope<Run>;
}): CoreObservationReason | undefined {
  if (
    options.currentBlocked !== undefined &&
    options.currentBlocked !== options.reportedBlockAtStart
  )
    return "delegation_unavailable";
  const agents = new Map(options.agents.map((agent) => [agent.id, agent]));
  if (
    options.targets.some((run) => {
      const agent = agents.get(run.record.agent_id);
      return agent !== undefined && canAnswerQuestion(agent, run, options.ownerHealthy);
    })
  )
    return "question";
  const settled = options.targets.filter(isCommunicationSettled);
  if (
    settled.some(
      (run) =>
        run.record.status === "failed" ||
        run.record.status === "stopped" ||
        run.record.outcome?.limit_reached,
    )
  ) {
    return "task_issue";
  }
  if (
    options.targets.length &&
    (options.mode === "any" ? settled.length > 0 : settled.length === options.targets.length)
  )
    return "done";
  if (scopedUpdates(options.pending, options.scope).length) return "update";
  return options.targets.length ? undefined : "nothing_pending";
}

/** Private snapshot provenance retained by the Owner. The publisher receives
 * ONLY data, never these original mutable Run references. Arrays align by index. */
export interface CommunicationCommitSnapshot<Run extends CommunicationRun> {
  readonly data: CommunicationSnapshot;
  /** Original bound Runs aligned with data.tasks, private to the Owner. */
  readonly targets: readonly Run[];
  readonly updates: readonly PendingUpdate<Run>[];
  readonly finished: readonly Run[];
  readonly reportedBlockAtStart?: string;
}
/** Ephemeral validated plan, used synchronously and immediately, never queued. */
export interface CommunicationCommitPlan<Run extends CommunicationRun> {
  readonly update_indices: readonly number[];
  readonly finished: readonly Run[];
  readonly blocked?: string;
}
function invalidCommit(): never {
  throw new OrchestrationError("INVALID_COMMUNICATION_COMMIT");
}
const sameRow = (a: ThinTaskEntry, b: ThinTaskEntry): boolean =>
  a.agent === b.agent &&
  a.task === b.task &&
  a.status === b.status &&
  a.queued_for === b.queued_for &&
  a.outcome_reason === b.outcome_reason;
/** Compare a projection with a KNOWN original, never discover identity from it.
 * The bounded outcome reason is recomputed from the authoritative original Run:
 * a settled Run's nonempty reason is REQUIRED on its terminal row, and no other
 * row (finishing, queued, or a reasonless original) may claim one. */
const matchesRun = <Run extends CommunicationRun>(
  run: Run,
  row: ThinTaskEntry,
  ordinals: ReadonlyMap<Run, number>,
): boolean => {
  const record = run.record;
  const status = record.execution_exited && !terminal(record.status) ? "finishing" : record.status;
  const outcome_reason = isSettledRecord(record)
    ? modelOutcomeReason(record.outcome?.reason)
    : undefined;
  return (
    record.name === row.agent &&
    ordinals.get(run) === row.task &&
    status === row.status &&
    outcome_reason === row.outcome_reason
  );
};

/** Missing optional projections stay compatible with structural fixtures. Any
 * supplied fact must match the original, not merely a forged snapshot/body pair. */
function validateMetadataProvenance(
  run: CommunicationRun,
  captured: Partial<TaskMetadata>,
  shown?: Partial<TaskMetadata>,
): void {
  const original = taskMetadata(run.record);
  if (captured.label !== undefined && captured.label !== original.label) invalidCommit();
  if (
    shown?.label !== undefined &&
    (captured.label === undefined || shown.label !== original.label)
  )
    invalidCommit();
}

/** All checks precede ALL mutation. This is pure, SDK-free reference checking,
 * not an effecting port or a retry loop. The final body was already serialized.
 * reportedBlock itself is deliberately NOT checked: pre-edge A/B both qualify. */
export function validateCommunicationCommit<Run extends CommunicationRun>(options: {
  /** Authoritative original Owner Runs, independently of snapshot projections. */
  readonly runs: readonly Run[];
  readonly pending: readonly PendingUpdate<Run>[];
  readonly scope: UpdateScope<Run>;
  readonly snapshot: CommunicationCommitSnapshot<Run>;
  readonly references: CommunicationReferences;
  readonly envelope: CommunicationEnvelope;
  readonly currentBlocked?: string;
}): CommunicationCommitPlan<Run> {
  const { pending, snapshot, references, envelope } = options;
  // Recompute from authoritative retained originals, independently of capture.
  const ordinals = taskOrdinals(options.runs);
  const data = snapshot.data;
  if (
    data.reason !== envelope.reason ||
    data.updates.length !== snapshot.updates.length ||
    data.finished.length !== snapshot.finished.length ||
    snapshot.targets.length !== data.tasks.length ||
    envelope.tasks.length !== snapshot.targets.length
  )
    invalidCommit();
  const shownUpdates = envelope.updates ?? [];
  const suppressed = data.reason === "aborted" || data.reason === "timeout";
  if (suppressed) {
    if (
      shownUpdates.length ||
      references.finished.length ||
      references.blocked !== undefined ||
      envelope.also_finished?.length
    )
      invalidCommit();
    return { update_indices: [], finished: [] };
  }
  const scoped = scopedUpdates(pending, options.scope);
  if (
    (data.reason === "update" && shownUpdates.length === 0) ||
    (envelope.updates_pending ?? 0) !== scoped.length - shownUpdates.length
  )
    invalidCommit();
  const update_indices: number[] = [];
  const seenUpdates = new Set<PendingUpdate<Run>>();
  // Every shown position identifies the corresponding scoped FIFO entry, but
  // removal still requires its original event and position in the Owner FIFO.
  for (let index = 0; index < shownUpdates.length; index++) {
    const update = snapshot.updates[index],
      projected = data.updates[index],
      shown = shownUpdates[index];
    if (
      !update ||
      seenUpdates.has(update) ||
      !projected ||
      !shown ||
      scoped[index] !== update ||
      update.message !== projected.message ||
      !ordinals.has(update.run) ||
      update.run.record.name !== projected.agent ||
      ordinals.get(update.run) !== projected.task ||
      taskMetadata(update.run.record).label !== projected.label ||
      update.source !== projected.source ||
      projected.source !== shown.source ||
      projected.message !== shown.message ||
      projected.label !== shown.label ||
      projected.agent !== shown.agent ||
      projected.task !== shown.task
    )
      invalidCommit();
    seenUpdates.add(update);
    update_indices.push(pending.indexOf(update));
  }
  const boundIndices = new Map<Run, number>();
  for (const [index, run] of snapshot.targets.entries()) {
    const task = data.tasks[index]!,
      shown = envelope.tasks[index]!;
    if (
      !task ||
      !shown ||
      boundIndices.has(run) ||
      !ordinals.has(run) ||
      task.settled !== isCommunicationSettled(run) ||
      !matchesRun(run, task.row, ordinals) ||
      !sameRow(task.row, shown)
    )
      invalidCommit();
    validateMetadataProvenance(run, task, shown);
    boundIndices.set(run, index);
  }
  const seen = new Set<number>();
  for (const reference of references.finished) {
    if (
      !Number.isSafeInteger(reference) ||
      reference < 0 ||
      reference >= snapshot.finished.length ||
      seen.has(reference)
    )
      invalidCommit();
    seen.add(reference);
  }
  const finished: Run[] = [],
    rows = envelope.also_finished ?? [];
  if (rows.length > COMMUNICATION_LIMITS.finished) invalidCommit();
  const seenRuns = new Set<Run>();
  let nextRow = 0;
  for (const [index, candidate] of data.finished.entries()) {
    const run = snapshot.finished[index]!;
    if (
      !candidate ||
      !run ||
      seenRuns.has(run) ||
      !ordinals.has(run) ||
      !isCommunicationSettled(run) ||
      run.finished_presented ||
      !matchesRun(run, candidate.row, ordinals)
    )
      invalidCommit();
    validateMetadataProvenance(run, { label: candidate.label });
    seenRuns.add(run);
    // The explicit link must identify THIS original Run, not another Agent
    // whose display name, per-Agent ordinal and status happen to be equal.
    const targetIndex = boundIndices.get(run);
    if (candidate.task_index !== targetIndex) invalidCommit();
    // Convenience rows are the ordered prefix after excluding bound originals.
    // Position establishes provenance; field equality only checks that known
    // original's projection. One row can never stand in for two original Runs.
    const listed = targetIndex === undefined && nextRow < rows.length;
    const presented = targetIndex !== undefined || listed;
    if (seen.has(index) !== presented) invalidCommit();
    if (!presented) continue;
    if (listed) {
      const shown = rows[nextRow++]!;
      if (!sameRow(shown, candidate.row)) invalidCommit();
      validateMetadataProvenance(run, { label: candidate.label }, { label: shown.label });
    }
    finished.push(run);
  }
  if (nextRow !== rows.length) invalidCommit();
  if ((envelope.also_finished_pending ?? 0) !== snapshot.finished.length - finished.length)
    invalidCommit();
  if (data.reason === "delegation_unavailable") {
    if (
      data.blocked === undefined ||
      data.blocked === snapshot.reportedBlockAtStart ||
      references.blocked !== data.blocked ||
      options.currentBlocked !== data.blocked
    )
      invalidCommit();
  } else if (references.blocked !== undefined) invalidCommit();
  return {
    update_indices: update_indices.sort((a, b) => b - a),
    finished,
    ...(references.blocked === undefined ? {} : { blocked: references.blocked }),
  };
}

/** Caller has just validated, with no await/callback between these steps. Do
 * not export this helper as a model entry or pass it as a plugin callback.
 * Owner fault marker assignment belongs in the same straight-line commit. */
export function applyCommunicationCommit<Run extends CommunicationRun>(
  pending: PendingUpdate<Run>[],
  plan: CommunicationCommitPlan<Run>,
): void {
  for (const index of plan.update_indices) pending.splice(index, 1);
  for (const run of plan.finished) run.finished_presented = true;
}
