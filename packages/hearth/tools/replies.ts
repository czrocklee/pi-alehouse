import { terminal, type RunView } from "../core/contracts.ts";
import type { TaskEntry } from "../core/communication-envelope.ts";
import {
  COMMUNICATION_LIMITS,
  isSettledRecord,
  modelOutcomeReason,
  modelQueueWait,
  modelUnavailableReason,
  taskMetadata,
  type QueueWait,
} from "../core/model-tools.ts";

// Model-facing projections. The model addresses Agents by name and calls each
// assignment a task; Run and Agent IDs, routing and diagnostics stay host-only.

export interface AgentToolSpec {
  role: string;
}

/** A model-facing scalar from a router contribution, never an object or long text. */
const routeScalar = (value: unknown): string | number | boolean | undefined =>
  typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))
    ? value
    : typeof value === "string" && value.length <= 128
      ? value
      : undefined;

/** Router-owned agent_list fields. Hearth's own row keys always win. */
export type RouteRow = (
  spec: Readonly<Record<string, unknown>>,
) => Readonly<Record<string, unknown>>;

const utf16Prefix = (text: string, limit: number): string => {
  let end = Math.min(text.length, Math.max(0, limit));
  if (end > 0 && /[\uD800-\uDBFF]/.test(text[end - 1]!) && /[\uDC00-\uDFFF]/.test(text[end] ?? ""))
    end--;
  return text.slice(0, end);
};
/** Agent name of a Run; blocked_by and error details carry Run IDs. */
type NameOf = (run_id: string) => string;

const statusOf = (view: RunView) => (view.finalization_pending ? "finishing" : view.status);
/** Host RunView.queued_for in the model's wording. Only a queued projection may
 * carry it, and only the two enum values: a provider id or count is never copied. */
const queueWait = (view: RunView): QueueWait | undefined => {
  if (statusOf(view) !== "queued") return undefined;
  return modelQueueWait(view.queued_for);
};

/** Independent stop/roster projection. Communication observations serialize
 * in core before presentation commit. */
export function taskReply(view: RunView, nameOf: NameOf) {
  const unavailable =
    view.owner_blocked ||
    (terminal(view.status) && !view.resumable) ||
    !!(view.unavailable_reason && view.unavailable_reason !== "agent_busy");
  const unavailable_reason = modelUnavailableReason(view.unavailable_reason);
  const queued_for = queueWait(view);
  const outcome_reason = isSettledRecord(view)
    ? modelOutcomeReason(view.outcome?.reason)
    : undefined;
  return {
    agent: view.name,
    task: view.task,
    status: statusOf(view),
    ...taskMetadata(view),
    ...(queued_for === undefined ? {} : { queued_for }),
    ...(view.has_question ? { has_question: true } : {}),
    ...(outcome_reason === undefined ? {} : { outcome_reason }),
    ...(view.stop_source === "user" || view.outcome?.stop_source === "user"
      ? { stopped_by: "user" as const }
      : {}),
    ...(view.user_steered ? { user_steered: true as const } : {}),
    // Qualifies `status`: a turn-capped task still settles as "completed".
    ...(view.outcome?.limit_reached ? { turn_budget_reached: true } : {}),
    ...(view.outcome?.error ? { error: utf16Prefix(view.outcome.error, 512) } : {}),
    ...(view.owner_error ? { host_error: utf16Prefix(view.owner_error, 512) } : {}),
    // Dependency names stay; queued_for is only the reason, not a replacement.
    ...(view.blocked_by?.length ? { waiting_for: view.blocked_by.map(nameOf) } : {}),
    ...(unavailable ? { unavailable: true } : {}),
    ...(unavailable && unavailable_reason
      ? { unavailable_reason: utf16Prefix(unavailable_reason, 512) }
      : {}),
  };
}

/** Absence is also authoritative. Reserve optional fields even when this task
 * doesn't have them, and require new task fields to be accounted for here. */
const rosterFields = {
  role: true,
  agent: true,
  task: true,
  label: true,
  status: true,
  queued_for: true,
  waiting_for: true,
  has_question: true,
  outcome_reason: true,
  stopped_by: true,
  user_steered: true,
  turn_budget_reached: true,
  error: true,
  host_error: true,
  unavailable: true,
  unavailable_reason: true,
  question: true,
  question_id: true,
  question_truncated: true,
  result: true,
  result_truncated: true,
  result_uncertain: true,
  next_cursor: true,
  lost_chars: true,
} satisfies Record<"role" | keyof ReturnType<typeof taskReply> | keyof TaskEntry, true>;

/** Current identity and capability; history/usage stay in the UI. */
export function agentRow(view: RunView<AgentToolSpec>, nameOf: NameOf, routeRow?: RouteRow) {
  const role = view.spec.role;
  const task = taskReply(view, nameOf);
  const route: Record<string, string | number | boolean> = {};
  if (routeRow) {
    try {
      const contributed = routeRow(view.spec as unknown as Readonly<Record<string, unknown>>);
      for (const key of Object.keys(contributed ?? {})) {
        if (Object.hasOwn(rosterFields, key)) continue;
        const scalar = routeScalar(contributed[key]);
        if (scalar !== undefined) route[key] = scalar;
      }
    } catch {
      // A router projection failure hides its fields, not the roster row.
      return { role, ...task };
    }
  }
  return { role, ...route, ...task };
}

const ALLOWED_SHOWN = 32;
/** A silently cut list reads as the whole set of legal choices. */
const allowedFields = (raw: unknown) => {
  if (!Array.isArray(raw)) return {};
  const all = raw.filter((value): value is string => typeof value === "string");
  if (!all.length) return {};
  const allowed = all.slice(0, ALLOWED_SHOWN).map((value) => utf16Prefix(value, 128));
  return {
    allowed,
    ...(all.length > allowed.length ? { allowed_omitted: all.length - allowed.length } : {}),
  };
};
// Hearth describes the lifecycle facts; the adapter names the Pi tools the
// model can use to recover. Leave unrelated diagnostics unchanged.
function modelResolution(code: string, details: Record<string, unknown>): string | undefined {
  if (code === "DELEGATION_OFF")
    return "Delegation is off: do this yourself, without Agents. Already accepted tasks are unaffected.";
  if (typeof details.resolution !== "string") return undefined;
  switch (code) {
    case "RESIDENT_LIMIT":
      return "All Agent slots are in use, including queued tasks. Kill a finished Agent you no longer need (agent_kill, including earlier in the same batch); if no Agent is releasable, agent_wait for one to finish (or resolve another Agent's pending question) and kill it, then retry this agent_spawn. Do not switch new work to agent_run. Stopping Agents keep their slot until release completes.";
    case "OWNER_HISTORY_LIMIT":
      return "This session's retained task history is full and never evicted. Tell the user to close this delegation Owner and start a fresh Pi session; do not submit more tasks.";
    case "OWNER_CLOSED":
      return "This delegation Owner is closing or closed. Tell the user; start a fresh Pi session only after confirmed closure.";
    case "QUEUE_FULL":
      return "Too many tasks are already waiting. Use agent_wait on running tasks and retry once one settles.";
  }
  return details.resolution;
}
/** Error details carry internal IDs; the model sees Agent names. */
export interface ErrorNames {
  agent(agent_id: string): string | undefined;
  run(run_id: string): string | undefined;
}
export function errorReply(
  error: { code?: string; details?: Record<string, unknown> },
  names?: ErrorNames,
  /** Router-contributed agent_spawn fields whose scalar details may be shown. */
  routeFields: readonly string[] = [],
) {
  const d = error.details ?? {};
  const safe = (lookup: () => string | undefined) => {
    try {
      return lookup();
    } catch {
      return undefined;
    }
  };
  const agent =
    typeof d.agent === "string"
      ? d.agent
      : typeof d.agent_id === "string"
        ? safe(() => names?.agent(d.agent_id as string))
        : typeof d.run_id === "string"
          ? safe(() => names?.run(d.run_id as string))
          : undefined;
  const releasable =
    Array.isArray(d.releasable_agent_ids) && names
      ? d.releasable_agent_ids
          .map((id) => (typeof id === "string" ? safe(() => names.agent(id)) : undefined))
          .filter((value): value is string => typeof value === "string" && value.length > 0)
          .slice(0, COMMUNICATION_LIMITS.agents)
          .map((value) => utf16Prefix(value, 64))
      : [];
  const parameter =
    typeof d.key === "string" ? d.key : typeof d.parameter === "string" ? d.parameter : undefined;
  const code = error.code ?? "TOOL_ERROR";
  const resolution = modelResolution(code, d);
  const route: Record<string, string | number | boolean> = {};
  for (const field of routeFields) {
    const scalar = routeScalar(d[field]);
    if (scalar !== undefined) route[field] = scalar;
  }
  const path = typeof d.path === "string" ? d.path : undefined;
  return {
    error: {
      code,
      ...(agent ? { agent: utf16Prefix(agent, 64) } : {}),
      ...(parameter === undefined ? {} : { parameter }),
      ...(path === undefined ? {} : { path: utf16Prefix(path, 512) }),
      ...(typeof d.reason === "string" ? { reason: utf16Prefix(d.reason, 512) } : {}),
      ...(typeof d.error === "string" ? { message: utf16Prefix(d.error, 512) } : {}),
      ...(resolution === undefined ? {} : { resolution: utf16Prefix(resolution, 512) }),
      ...(typeof d.requested === "string" ? { requested: utf16Prefix(d.requested, 128) } : {}),
      ...route,
      ...allowedFields(d.allowed),
      ...(releasable.length ? { releasable } : {}),
      ...(typeof d.parent_thinking === "string"
        ? { parent_thinking: utf16Prefix(d.parent_thinking, 32) }
        : {}),
    },
  };
}
