import {
  COMMUNICATION_LIMITS,
  communicationBudget,
  communicationEnvelopeBytes,
  communicationTextUnits,
  isModelAgentName as validName,
  DELEGATION_OFF,
  NEXT_WAIT_REMINDER,
  isOutcomeReason,
  isQueueWait,
  type CommunicationAction,
  type CommunicationEnvelope,
  type CommunicationReason,
  type FinishedEntry,
  type TaskEntry,
  type TaskStatus,
  type ThinTaskEntry,
} from "./communication-envelope.ts";
import type {
  CommunicationSnapshot,
  CommunicationToolResult,
  PackedCommunication,
  ResultWindow,
} from "./communication-snapshot.ts";
import type { TaskMetadata } from "./task-metadata.ts";
import { isQuestionId } from "./question-id.ts";
import { encodeResultCursor } from "./result-cursor.ts";
import { boundedOutput } from "./result-text.ts";
import { OrchestrationError } from "./ports.ts";

type MutableRow = { -readonly [K in keyof TaskEntry]: TaskEntry[K] };

const invalid = (message: string): never => {
  throw new OrchestrationError("INVALID_COMMUNICATION_SNAPSHOT", { error: message });
};
const tooLarge = (): never => {
  throw new OrchestrationError("COMMUNICATION_REPLY_TOO_LARGE", {
    error: "Required communication facts exceed the envelope budget",
  });
};
const toolResult = (value: unknown): CommunicationToolResult => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
  details: undefined,
});

/** Independent roster/lifecycle replies have no bodies, cursors or publication
 * references. Keep their existing optional-field priority separate from result
 * packing, but use the same byte cap, whole-field omission and final serializer.
 * This pure projection never mutates the captured object or consumes facts. */
export function packIndependentCommunication(
  captured: Record<string, unknown>,
): CommunicationToolResult {
  const value = structuredClone(captured);
  // Only a literal true carries forward an earlier limit. Measure the complete
  // reply first so a new marker cannot cause the omission it would report.
  if (value.response_limit_reached !== true) delete value.response_limit_reached;
  if (communicationEnvelopeBytes(value) <= COMMUNICATION_LIMITS.envelope_bytes)
    return toolResult(value);
  value.response_limit_reached = true;
  const rows = Array.isArray(value.agents) ? (value.agents as Record<string, unknown>[]) : [value];
  optionalFields: for (const field of [
    "error",
    "host_error",
    "unavailable_reason",
    "label",
  ] as const) {
    for (const row of [...rows].reverse()) {
      if (communicationEnvelopeBytes(value) <= COMMUNICATION_LIMITS.envelope_bytes)
        break optionalFields;
      if (row[field] === undefined) continue;
      delete row[field];
    }
  }
  if (communicationEnvelopeBytes(value) > COMMUNICATION_LIMITS.envelope_bytes)
    throw new OrchestrationError("COMMUNICATION_REPLY_TOO_LARGE", {
      resolution:
        "Read one Agent/task instead of the roster. Required lifecycle facts could not fit; do not repeat a management command blindly.",
    });
  return toolResult(value);
}

const flags = [
  "has_question",
  "turn_budget_reached",
  "unavailable",
  "question_truncated",
  "result_truncated",
] as const;
const diagnostics = ["error", "host_error", "unavailable_reason"] as const;
/** Private captured summary fields -> fixed public output keys. The private
 * core-domain vocabulary (stop_source) is validated as captured and
 * never emitted. */
const summaryFields: readonly {
  readonly captured: "stop_source" | "user_steered" | "label";
  readonly shown: "stopped_by" | "user_steered" | "label";
}[] = [
  { captured: "stop_source", shown: "stopped_by" },
  { captured: "user_steered", shown: "user_steered" },
  { captured: "label", shown: "label" },
];
const statuses: Readonly<Record<TaskStatus, true>> = {
  queued: true,
  running: true,
  stopping: true,
  finishing: true,
  completed: true,
  needs_input: true,
  failed: true,
  stopped: true,
};
const reasons: Readonly<Record<CommunicationReason, true>> = {
  snapshot: true,
  not_waited: true,
  aborted: true,
  delegation_unavailable: true,
  question: true,
  task_issue: true,
  done: true,
  update: true,
  nothing_pending: true,
  timeout: true,
};
const terminalStatus = (status: TaskStatus): boolean =>
  status === "completed" || status === "needs_input" || status === "failed" || status === "stopped";
const safeCount = (value: number): boolean => Number.isSafeInteger(value) && value >= 0;
const nonblank = (value: string): boolean => typeof value === "string" && value.trim().length > 0;

/** Reject extra required-layer keys rather than accidentally copying arbitrary
 * strings into the fixed shape whose byte bound was proved. queued_for, when
 * present, is part of that shape: queued status only, and only its two values. */
function copyRow(row: ThinTaskEntry): MutableRow {
  if (
    !row ||
    typeof row !== "object" ||
    !validName(row.agent) ||
    !safeCount(row.task) ||
    row.task === 0 ||
    !Object.hasOwn(statuses, row.status)
  )
    invalid("Invalid thin task identity or status");
  const allowed: readonly string[] = [
    "agent",
    "task",
    "status",
    "queued_for",
    "outcome_reason",
    ...flags,
  ];
  if (Object.keys(row).some((key) => !allowed.includes(key))) invalid("Unexpected thin task field");
  const result: MutableRow = { agent: row.agent, task: row.task, status: row.status };
  // Mandatory thin control, not optional metadata: a present wait reason is
  // reserved before any body or diagnostic can yield. Provider ids and counts
  // are not keys.
  if (row.queued_for !== undefined) {
    if (row.status !== "queued" || !isQueueWait(row.queued_for))
      invalid("Invalid queued wait reason");
    result.queued_for = row.queued_for;
  }
  // A terminal outcome reason is equally mandatory thin control: reserved
  // with the row, never yielded for budget, and only for true terminal shapes.
  // A raw unprojected reason string is not a valid value here.
  if (row.outcome_reason !== undefined) {
    if (
      row.queued_for !== undefined ||
      !terminalStatus(row.status) ||
      !isOutcomeReason(row.outcome_reason)
    )
      invalid("Invalid terminal outcome reason");
    result.outcome_reason = row.outcome_reason;
  }
  for (const key of flags) {
    if (row[key] !== undefined && row[key] !== true) invalid(`Invalid ${key} control flag`);
    if (row[key] === true) result[key] = true;
  }
  return result;
}

function copyAction(action: CommunicationAction | undefined): CommunicationAction | undefined {
  if (action === undefined) return undefined;
  if (
    !action ||
    typeof action !== "object" ||
    !validName(action.agent) ||
    !safeCount(action.task) ||
    action.task === 0
  )
    invalid("Invalid action identity");
  const allowed =
    action.type === "agent_send"
      ? ["type", "agent", "task", "delivery"]
      : ["type", "agent", "task"];
  if (Object.keys(action).some((key) => !allowed.includes(key))) invalid("Unexpected action field");
  switch (action.type) {
    case "agent_spawn":
    case "agent_run":
    case "agent_answer":
      return { type: action.type, agent: action.agent, task: action.task };
    case "agent_send":
      if (
        !["added_to_brief", "steered", "input_closed", "refused_unread_updates"].includes(
          action.delivery,
        )
      )
        invalid("Invalid send delivery fact");
      return {
        type: action.type,
        agent: action.agent,
        task: action.task,
        delivery: action.delivery,
      };
    default:
      return invalid("Invalid action type");
  }
}

function validateWindow(window: ResultWindow): void {
  if (
    !window ||
    typeof window !== "object" ||
    typeof window.text !== "string" ||
    !safeCount(window.offset) ||
    !safeCount(window.retained_chars) ||
    !safeCount(window.total_chars) ||
    (window.truncated !== undefined &&
      (typeof window.truncated !== "boolean" || window.cursor === undefined)) ||
    window.total_chars < window.retained_chars ||
    window.offset > window.retained_chars ||
    window.text.length > window.retained_chars - window.offset
  )
    invalid("Invalid result window bounds");
  if (
    window.cursor !== undefined &&
    (!window.cursor ||
      typeof window.cursor !== "object" ||
      !nonblank(window.cursor.owner) ||
      !nonblank(window.cursor.generation) ||
      !nonblank(window.cursor.run) ||
      !nonblank(window.cursor.version))
  )
    invalid("Invalid stable result cursor identity");
}

function validateMetadata(metadata: Partial<TaskMetadata>): void {
  if (
    metadata.label !== undefined &&
    (typeof metadata.label !== "string" || metadata.label.length > COMMUNICATION_LIMITS.label_units)
  )
    invalid("Invalid bounded task label");
}

function replaceRow(
  envelope: CommunicationEnvelope,
  index: number,
  row: TaskEntry,
): CommunicationEnvelope {
  return {
    ...envelope,
    tasks: envelope.tasks.map((current, at) => (at === index ? row : current)),
  };
}

/** Counts are reminders, not zero-valued scaffolding. Shape every trial before
 * measuring/serializing so optional omission cannot follow publication commit. */
function withCount(
  envelope: CommunicationEnvelope,
  field: "updates_pending" | "also_finished_pending",
  count: number,
): CommunicationEnvelope {
  const result: { -readonly [K in keyof CommunicationEnvelope]: CommunicationEnvelope[K] } = {
    ...envelope,
  };
  if (count > 0) result[field] = count;
  else delete result[field];
  return result;
}

/** Try the longest body-budget prefix first. Only byte pressure needs a search,
 * and completing a page can remove a cursor or flag, breaking size monotonicity. */
function fitPrefix(
  text: string,
  maximum: number,
  minimum: number,
  build: (shown: string) => CommunicationEnvelope,
): { envelope: CommunicationEnvelope; shown: string } | undefined {
  if (maximum < Math.min(minimum, text.length)) return undefined;
  const longest = text.length <= maximum ? text : boundedOutput(text, maximum).text;
  const trial = build(longest);
  if (communicationBudget(trial).fits) return { envelope: trial, shown: longest };
  let low = minimum,
    high = longest.length - 1;
  let best: { envelope: CommunicationEnvelope; shown: string } | undefined;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const shown = boundedOutput(text, middle).text;
    const candidate = build(shown);
    if (communicationBudget(candidate).fits) {
      best = { envelope: candidate, shown };
      low = middle + 1;
    } else high = middle - 1;
  }
  return best;
}

function cursorAt(window: ResultWindow, offset: number): string | undefined {
  if (!window.cursor || offset >= window.retained_chars) return undefined;
  return encodeResultCursor(window.cursor, offset);
}

/** Pure bounded projection from an ordinary immutable-by-contract snapshot.
 * No ports, callbacks from the caller, live Run references, queues, or commits.
 * Every trial reserves response_limit_reached and all potential thin flags so
 * later omissions cannot push previously accepted mandatory facts over budget.
 * A queued wait reason is copied with that thin row, never as optional metadata. */
export function packCommunication(snapshot: CommunicationSnapshot): PackedCommunication {
  if (
    !snapshot ||
    typeof snapshot !== "object" ||
    !Object.hasOwn(reasons, snapshot.reason) ||
    !Array.isArray(snapshot.tasks) ||
    snapshot.tasks.length > COMMUNICATION_LIMITS.agents ||
    !Array.isArray(snapshot.updates) ||
    snapshot.updates.length > COMMUNICATION_LIMITS.pending_updates ||
    !Array.isArray(snapshot.finished)
  )
    invalid("Invalid communication snapshot shape or model capacity");
  if (snapshot.delegation_off !== undefined && snapshot.delegation_off !== true)
    invalid("Invalid delegation_off flag");
  if (snapshot.next !== undefined && snapshot.next !== true) invalid("Invalid next reminder flag");
  if (snapshot.reason === "update" && snapshot.updates.length === 0)
    invalid("Update reason requires a complete pending update");
  if (
    snapshot.reason === "delegation_unavailable" &&
    (snapshot.blocked === undefined || !nonblank(snapshot.blocked))
  )
    invalid("Delegation-unavailable publication requires its fault reference");

  const action = copyAction(snapshot.action);
  const taskKeys = new Set<string>();
  const tasks = snapshot.tasks.map((task) => {
    if (!task || typeof task !== "object" || typeof task.settled !== "boolean")
      invalid("Invalid task snapshot");
    const row = copyRow(task.row);
    const key = `${row.agent}:${row.task}`;
    if (taskKeys.has(key)) invalid("Duplicate bound task");
    taskKeys.add(key);
    if (task.settled !== terminalStatus(row.status))
      invalid("Task settlement must match its control status");
    validateMetadata(task);
    if (task.question_id !== undefined) {
      if (!isQuestionId(task.question_id)) invalid("Invalid bounded question identity");
      row.question_id = task.question_id;
    }
    if (task.question !== undefined) {
      if (!nonblank(task.question) || task.question.length > COMMUNICATION_LIMITS.child_text_units)
        invalid("Invalid question text bounds");
      row.question = "";
      row.question_truncated = true;
    }
    if (task.result !== undefined) {
      validateWindow(task.result);
      if ((task.result.cursor !== undefined) !== task.settled)
        invalid("Stable results require cursor identity; live previews cannot carry it");
      // Whole omitted terminal pages must remain addressable after Agent reuse.
      // Fixed-width cursors reserve every eventual offset before ANY body text.
      const cursor = cursorAt(task.result, task.result.offset);
      if (cursor !== undefined) row.next_cursor = cursor;
      // Reserved before any body text; build() clears it for a whole preview.
      if (!task.result.cursor) row.result_truncated = true;
      else if (task.result.truncated && task.result.retained_chars === task.result.total_chars) {
        // The shorter settled warning occupies the preview flag's reserved bytes.
        if (row.result_truncated) invalid("A settled retention warning is not a live preview");
        row.result_uncertain = true;
      }
    }
    if (task.diagnostics !== undefined) {
      if (
        !task.diagnostics ||
        typeof task.diagnostics !== "object" ||
        Object.keys(task.diagnostics).some(
          (key) => !(diagnostics as readonly string[]).includes(key),
        )
      )
        invalid("Invalid diagnostics shape");
      for (const key of diagnostics)
        if (task.diagnostics[key] !== undefined && typeof task.diagnostics[key] !== "string")
          invalid("Invalid diagnostic text");
    }
    if (task.stop_source !== undefined && task.stop_source !== "user")
      invalid("Invalid stop_source metadata");
    if (task.user_steered !== undefined && task.user_steered !== true)
      invalid("Invalid user_steered metadata");
    return row;
  });
  const updates = snapshot.updates.map((update) => {
    if (
      !update ||
      typeof update !== "object" ||
      !validName(update.agent) ||
      !safeCount(update.task) ||
      update.task === 0 ||
      typeof update.label !== "string" ||
      update.label.length > COMMUNICATION_LIMITS.label_units ||
      !nonblank(update.message) ||
      update.message.length > COMMUNICATION_LIMITS.child_text_units ||
      (update.source !== undefined && update.source !== "host") ||
      Object.keys(update).some(
        (key) => !["agent", "task", "label", "message", "source"].includes(key),
      )
    )
      invalid("Invalid complete update bounds");
    return {
      agent: update.agent,
      task: update.task,
      label: update.label,
      message: update.message,
      ...(update.source === undefined ? {} : { source: update.source }),
    };
  });
  const suppressPresentation = snapshot.reason === "aborted" || snapshot.reason === "timeout";
  const finishedKeys = new Set<string>();
  const presented = new Set<number>();
  const finished = snapshot.finished.map((candidate, index) => {
    if (!candidate || typeof candidate !== "object") invalid("Invalid finished candidate");
    const row = copyRow(candidate.row);
    if (!terminalStatus(row.status)) invalid("Finished candidate requires a terminal status");
    if (candidate.stop_source !== undefined && candidate.stop_source !== "user")
      invalid("Invalid finished stop_source metadata");
    if (candidate.user_steered !== undefined && candidate.user_steered !== true)
      invalid("Invalid finished user_steered metadata");
    validateMetadata({ label: candidate.label });
    const key = `${row.agent}:${row.task}`;
    if (finishedKeys.has(key)) invalid("Duplicate finished candidate");
    finishedKeys.add(key);
    // Only the Owner's explicit original-Run link can identify a bound row.
    // Equal display names/task ordinals/statuses do not establish identity;
    // an unlinked candidate needs its own finished row before it is presented.
    const taskIndex = candidate.task_index;
    if (taskIndex !== undefined) {
      if (!safeCount(taskIndex)) invalid("Invalid finished task index");
      const task = snapshot.tasks[taskIndex];
      if (
        !task ||
        !task.settled ||
        task.row.agent !== row.agent ||
        task.row.task !== row.task ||
        task.row.status !== row.status
      )
        invalid("Finished task index does not identify the exact bound settled task");
      if (!suppressPresentation) presented.add(index);
    }
    return row;
  });

  let envelope: CommunicationEnvelope = {
    reason: snapshot.reason,
    ...(action ? { action } : {}),
    ...(snapshot.next ? { next: NEXT_WAIT_REMINDER } : {}),
    ...(snapshot.delegation_off ? { delegation_off: DELEGATION_OFF } : {}),
    tasks,
    ...(updates.length ? { updates_pending: updates.length } : {}),
    ...(finished.length > presented.size
      ? { also_finished_pending: finished.length - presented.size }
      : {}),
    response_limit_reached: true,
  };
  let limited = false;
  // Waits must advance the scoped FIFO even when a repeating question wins
  // readiness. Snapshots and non-waiting actions keep question text first so a
  // named read can recover it.
  if (
    !suppressPresentation &&
    snapshot.reason !== "snapshot" &&
    snapshot.reason !== "not_waited" &&
    updates.length > 0
  ) {
    envelope = withCount(
      { ...envelope, updates: [updates[0]!] },
      "updates_pending",
      updates.length - 1,
    );
  }
  if (!communicationBudget(envelope).fits) tooLarge();

  // Tokens and empty question fields were reserved in the control layer. All
  // question text is allocated before non-required updates or any result pages.
  for (let index = 0; index < snapshot.tasks.length; index++) {
    const task = snapshot.tasks[index]!;
    if (task.question === undefined) continue;
    const base = envelope.tasks[index]!;
    const fitted = fitPrefix(
      task.question,
      COMMUNICATION_LIMITS.text_units - communicationTextUnits(envelope),
      0,
      (shown) => {
        const row: MutableRow = { ...base, question: shown };
        if (shown.length === task.question!.length && !task.row.question_truncated)
          delete row.question_truncated;
        else row.question_truncated = true;
        return replaceRow(envelope, index, row);
      },
    );
    if (!fitted) return tooLarge(); // Even the empty field/flag was already reserved.
    envelope = fitted.envelope;
    if (fitted.shown.length < task.question.length) limited = true;
  }

  if (!suppressPresentation) {
    for (let index = envelope.updates?.length ?? 0; index < updates.length; index++) {
      const candidate = withCount(
        { ...envelope, updates: updates.slice(0, index + 1) },
        "updates_pending",
        updates.length - index - 1,
      );
      if (!communicationBudget(candidate).fits) {
        limited = true;
        break;
      }
      envelope = candidate;
    }
  }

  // Bounded labels and Stop attribution retain their priority.
  for (const field of summaryFields) {
    for (let index = 0; index < snapshot.tasks.length; index++) {
      const value = snapshot.tasks[index]![field.captured];
      if (value === undefined) continue;
      const candidate = replaceRow(envelope, index, {
        ...envelope.tasks[index]!,
        [field.shown]: value,
      });
      if (communicationBudget(candidate).fits) envelope = candidate;
      else limited = true;
    }
  }

  // A stable cursor describes the actual shown endpoint, not the captured
  // window's endpoint. Even wholly omitted terminal pages retain the reserved
  // original-Run cursor at the unchanged offset; no cursorless recovery guess.
  for (let index = 0; index < snapshot.tasks.length; index++) {
    const task = snapshot.tasks[index]!;
    const window = task.result;
    if (!window) continue;
    const base = envelope.tasks[index]!;
    const build = (shown: string): CommunicationEnvelope => {
      const row: MutableRow = { ...base };
      if (shown.length > 0) row.result = shown;
      else delete row.result;
      // A final page with more to read says so through next_cursor alone.
      if (
        task.row.result_truncated ||
        (!window.cursor && window.offset + shown.length < window.retained_chars)
      )
        row.result_truncated = true;
      else delete row.result_truncated;
      const cursor = cursorAt(window, window.offset + shown.length);
      if (cursor !== undefined) row.next_cursor = cursor;
      else delete row.next_cursor;
      const lost = window.total_chars - window.retained_chars;
      if (lost > 0) row.lost_chars = lost;
      return replaceRow(envelope, index, row);
    };
    const firstUnits = /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(window.text) ? 2 : 1;
    const fitted = fitPrefix(
      window.text,
      COMMUNICATION_LIMITS.text_units - communicationTextUnits(envelope),
      firstUnits,
      build,
    );
    if (fitted) {
      envelope = fitted.envelope;
      if (fitted.shown.length < window.text.length) limited = true;
    } else {
      const omitted = build("");
      if (communicationBudget(omitted).fits) envelope = omitted;
      limited = true;
    }
  }

  for (let index = 0; index < snapshot.tasks.length; index++) {
    const task = snapshot.tasks[index]!;
    for (const key of diagnostics) {
      const text = task.diagnostics?.[key];
      if (text === undefined) continue;
      // Diagnostics have a fixed, non-pageable 512-unit projection. Repeating
      // a read returns the same prefix, not the tail; that cap alone is not
      // envelope pressure or a promise of cursorless recovery. Only failure to
      // fit this bounded projection sets the response-limit flag.
      const bounded = boundedOutput(text, 512).text;
      const base = envelope.tasks[index]!;
      const fitted = fitPrefix(bounded, bounded.length, 1, (shown) =>
        replaceRow(envelope, index, { ...base, [key]: shown }),
      );
      if (fitted) envelope = fitted.envelope;
      if (!fitted || fitted.shown.length < bounded.length) limited = true;
    }
  }

  if (!suppressPresentation) {
    const listed: FinishedEntry[] = [];
    for (let index = 0; index < finished.length; index++) {
      if (presented.has(index)) continue;
      if (listed.length === COMMUNICATION_LIMITS.finished) {
        limited = true;
        break;
      }
      const candidate = withCount(
        { ...envelope, also_finished: [...listed, finished[index]!] },
        "also_finished_pending",
        finished.length - presented.size - 1,
      );
      if (!communicationBudget(candidate).fits) {
        limited = true;
        break;
      }
      // Attribute only after the thin row fits. If metadata cannot fit, still
      // present/commit that original Run; no second reminder/ACK is invented.
      let row: FinishedEntry = finished[index]!;
      envelope = candidate;
      for (const field of summaryFields) {
        const value = snapshot.finished[index]![field.captured];
        if (value === undefined) continue;
        const attributed = { ...row, [field.shown]: value };
        const withMetadata = { ...envelope, also_finished: [...listed, attributed] };
        if (communicationBudget(withMetadata).fits) {
          envelope = withMetadata;
          row = attributed;
        } else limited = true;
      }
      listed.push(row);
      presented.add(index);
    }
  }

  if (!limited) {
    const { response_limit_reached: _reserved, ...complete } = envelope;
    envelope = complete;
  }
  if (!communicationBudget(envelope).fits) tooLarge();
  return {
    envelope,
    result: toolResult(envelope),
    references: {
      finished: [...presented].sort((left, right) => left - right),
      ...(snapshot.reason === "delegation_unavailable" && snapshot.blocked !== undefined
        ? { blocked: snapshot.blocked }
        : {}),
    },
  };
}
