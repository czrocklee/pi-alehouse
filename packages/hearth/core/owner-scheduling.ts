import { terminal, type AgentSpec, type RunView } from "./contracts.ts";

interface ScheduledRun {
  readonly record: Readonly<
    Pick<RunView, "name" | "status" | "phase" | "execution_exited" | "stop_reason">
  > & {
    readonly spec: Readonly<Pick<AgentSpec, "provider" | "role">>;
    readonly after?: readonly string[];
  };
  readonly announcing?: true;
}

/** Stop changes status, not phase. The slot stays occupied until execution exits. */
export function occupiesSlot({ record }: ScheduledRun): boolean {
  return record.phase === "initializing" || record.phase === "executing";
}

type Lookup = (id: string) => ScheduledRun;
type ProviderLimit = (provider: string) => number;
export type ProviderActivity = ReadonlyMap<
  string,
  { readonly active: number; readonly limit: number }
>;

/** One ephemeral occupancy projection. A prestart failure may be finalizing
 * with status queued after leaving the queue, so count actual membership. */
export function providerActivity(
  runs: Iterable<ScheduledRun>,
  queue: readonly string[],
  lookup: Lookup,
  limitFor: ProviderLimit,
) {
  const providers = new Map<
    string,
    { provider: string; active: number; queued: number; limit: number }
  >();
  const rowFor = (run: ScheduledRun) => {
    const provider = run.record.spec.provider;
    let row = providers.get(provider);
    if (!row) {
      row = { provider, active: 0, queued: 0, limit: limitFor(provider) };
      providers.set(provider, row);
    }
    return row;
  };
  for (const run of runs) if (occupiesSlot(run)) rowFor(run).active++;
  for (const id of queue) rowFor(lookup(id)).queued++;
  return providers;
}

/** A single failed dependency rules out execution, even with others pending.
 * Keep pending IDs in declaration order for inspection regardless of health. */
export function dependencies(run: ScheduledRun, lookup: Lookup) {
  const pending: string[] = [];
  let failed: ScheduledRun["record"] | undefined;
  for (const id of run.record.after ?? []) {
    const record = lookup(id).record;
    if (!terminal(record.status)) pending.push(id);
    else if (record.status !== "completed") failed ??= record;
  }
  return { pending, failed };
}

/** The task error names the Agent and its status, never a Run ID. */
export function dependencyFailure({ status, name, spec }: ScheduledRun["record"]) {
  return {
    reason: "dependency_not_completed" as const,
    error: `DEPENDENCY_NOT_COMPLETED: ${name || spec.role || "Agent"} (${status})`,
  };
}

export function queueWait(
  run: ScheduledRun,
  healthy: boolean,
  providers: ProviderActivity,
  lookup: Lookup,
) {
  const { status, stop_reason, execution_exited, spec } = run.record;
  const wait: Pick<RunView, "queued_for" | "blocked_by"> = {};
  if (status !== "queued") return wait;
  const { pending, failed } = dependencies(run, lookup);
  if (pending.length) wait.blocked_by = pending;
  if (!healthy || stop_reason || execution_exited || failed) return wait;
  if (pending.length) wait.queued_for = "dependencies";
  else {
    const row = providers.get(spec.provider);
    if (row && row.active >= row.limit) wait.queued_for = "capacity";
  }
  return wait;
}

/** FIFO dequeue candidate, not permission to start. The Owner removes doomed
 * Runs before scanning and rechecks every dependency after dequeue. A sticky
 * fault bypasses both waits for settlement, never announcement or a stop. */
export function nextQueuedIndex(
  queue: readonly string[],
  lookup: Lookup,
  providers: ProviderActivity,
  faulted: boolean,
): number {
  return queue.findIndex((id) => {
    const run = lookup(id);
    if (run.announcing || run.record.stop_reason) return false;
    if (faulted) return true;
    // The pump snapshots every active and queued provider before it starts.
    const { active, limit } = providers.get(run.record.spec.provider)!;
    if (active >= limit) return false;
    return run.record.after?.every((dep) => terminal(lookup(dep).record.status)) ?? true;
  });
}
