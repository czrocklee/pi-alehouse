import assert from "node:assert/strict";
import test from "node:test";
import { packCommunication } from "../../../dist/packages/hearth/core/communication-packer.js";
import {
  DELEGATION_OFF,
  NEXT_WAIT_REMINDER,
} from "../../../dist/packages/hearth/core/communication-envelope.js";
import {
  decodeResultCursor,
  resultCursorKey,
} from "../../../dist/packages/hearth/core/result-cursor.js";

// Pure captured-data packing, not Owner lifecycle, publication commit, SDK
// delivery or production migration evidence. Inputs are frozen independently.
const questionId = (n = 1) => `q_${n.toString(16).padStart(32, "0")}`;
const cursorIdentity = Object.freeze({
  owner: "11111111-1111-4111-8111-111111111111",
  generation: "generation-1",
  run: "22222222-2222-4222-8222-222222222222",
  version: "a".repeat(64),
});
const controls = Object.freeze({
  has_question: true,
  turn_budget_reached: true,
  unavailable: true,
  question_truncated: true,
  result_truncated: true,
});
const row = (agent = "otter", task = 1, status = "running", flags = {}) => ({
  agent,
  task,
  status,
  ...flags,
});
const task = (entry = row(), rest = {}) => ({
  row: entry,
  settled: ["completed", "needs_input", "failed", "stopped"].includes(entry.status),
  ...rest,
});
const update = (message, ordinal = 1, agent = "otter", label = "") => ({
  agent,
  task: ordinal,
  label,
  message,
});
const window = (text, rest = {}) => ({
  text,
  offset: 0,
  retained_chars: text.length,
  total_chars: text.length,
  ...rest,
});
const snapshot = (rest = {}) => ({
  reason: "snapshot",
  tasks: [],
  updates: [],
  finished: [],
  ...rest,
});
const key = (entry) => `${entry.agent}/${entry.task}/${entry.status}`;
const bytes = (value) =>
  new TextEncoder().encode(
    JSON.stringify({ content: [{ type: "text", text: JSON.stringify(value) }] }),
  ).byteLength;
const bodyUnits = (value) =>
  value.tasks.reduce(
    (sum, entry) => sum + (entry.question?.length ?? 0) + (entry.result?.length ?? 0),
    0,
  ) + (value.updates ?? []).reduce((sum, entry) => sum + entry.message.length, 0);
function deepFreeze(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
function pack(input) {
  const before = structuredClone(input);
  deepFreeze(input);
  const packed = packCommunication(input),
    { envelope, result, references } = packed;
  assert.deepEqual(input, before, "packing may never mutate a captured snapshot");
  assert.equal(envelope.tasks.length, input.tasks.length, "all bound rows remain complete");
  assert.equal(envelope.reason, input.reason);
  assert.deepEqual(result.content, [{ type: "text", text: JSON.stringify(envelope) }]);
  assert.equal(result.details, undefined);
  assert.equal(new TextEncoder().encode(JSON.stringify(result)).byteLength, bytes(envelope));
  assert(bytes(envelope) <= 65536);
  assert(bodyUnits(envelope) <= 16384);
  assert((envelope.also_finished?.length ?? 0) <= 8);
  const wire = JSON.parse(result.content[0].text);
  assert.equal(Object.hasOwn(wire, "next"), input.next === true);
  if (input.next === true) assert.equal(wire.next, NEXT_WAIT_REMINDER);
  assert(!Object.hasOwn(wire, "sent"));
  for (const entry of envelope.tasks) {
    if (entry.result !== undefined) assert(entry.result.length > 0, "no empty result scaffold");
  }
  assert(!Object.hasOwn(references, "updates"), "updates need no separate commit references");
  const shownCount = envelope.updates?.length ?? 0;
  const pending = input.updates.length - shownCount;
  const shown = input.updates.slice(0, shownCount);
  for (const value of [envelope, wire]) {
    assert.equal(Object.hasOwn(value, "updates_pending"), pending > 0);
    assert.equal(value.updates_pending, pending || undefined);
    assert.equal(Object.hasOwn(value, "updates"), shown.length > 0);
    assert.deepEqual(value.updates, shown.length ? shown : undefined, "complete FIFO prefix only");
  }
  assert.equal(new Set(references.finished).size, references.finished.length);
  for (const index of references.finished) {
    assert(Number.isInteger(index) && index >= 0 && index < input.finished.length);
    const candidate = input.finished[index],
      link = candidate.task_index;
    const bound =
      link !== undefined &&
      input.tasks[link].settled &&
      key(envelope.tasks[link]) === key(candidate.row);
    const listed = (envelope.also_finished ?? []).some(
      (entry) => key(entry) === key(candidate.row),
    );
    assert(bound || listed, "a reference needs its exact original row shown");
  }
  assert.equal(
    envelope.also_finished_pending ?? 0,
    input.finished.length - references.finished.length,
  );
  assert.equal(
    Object.hasOwn(envelope, "also_finished_pending"),
    input.finished.length > references.finished.length,
  );
  if (input.reason !== "delegation_unavailable") assert.equal(references.blocked, undefined);
  return packed;
}
function decodeCursor(encoded, identity = cursorIdentity) {
  assert.equal(typeof encoded, "string");
  assert.equal(encoded.length, 37);
  const decoded = decodeResultCursor(encoded);
  assert.equal(decoded.key, resultCursorKey(identity));
  return decoded.offset;
}
function maximalSnapshot(message) {
  const tasks = Array.from({ length: 16 }, (_, index) =>
    task(
      row(
        `a${String(index).padStart(2, "0")}${"x".repeat(21)}`,
        Number.MAX_SAFE_INTEGER,
        "stopping",
        controls,
      ),
      { question_id: questionId(index + 1) },
    ),
  );
  return snapshot({
    reason: "update",
    delegation_off: true,
    tasks,
    action: {
      type: "agent_send",
      agent: tasks[0].row.agent,
      task: Number.MAX_SAFE_INTEGER,
      delivery: "refused_unread_updates",
    },
    updates: [
      {
        ...update(message, Number.MAX_SAFE_INTEGER, tasks[0].row.agent, "\0".repeat(120)),
        source: "host",
      },
      update("\0".repeat(8192), Number.MAX_SAFE_INTEGER, tasks[1].row.agent),
    ],
  });
}
function byteSaturatedSnapshot() {
  const input = maximalSnapshot("\0".repeat(8192));
  input.updates = input.updates.slice(0, 1);
  input.tasks[0].question = "q";
  const seed = pack(input).envelope,
    remaining = 65536 - bytes({ ...seed, response_limit_reached: true });
  assert(remaining > 0 && remaining < 8192);
  const full = structuredClone(input);
  full.tasks[0].question = "q".repeat(1 + remaining);
  const complete = pack(full);
  assert.equal(complete.envelope.tasks[0].question, full.tasks[0].question);
  assert.equal(complete.envelope.response_limit_reached, undefined);
  assert.equal(bytes({ ...complete.envelope, response_limit_reached: true }), 65536);
  return { input: full, complete };
}

test("ordinary snapshot/not_waited/done name their reason and omit zero counts, without losing action acceptance/delivery facts", () => {
  assert.deepEqual(pack(snapshot()).envelope, { reason: "snapshot", tasks: [] });
  for (const reason of ["snapshot", "not_waited", "done"])
    for (const action of [
      { type: "agent_spawn", agent: "otter", task: 1 },
      { type: "agent_run", agent: "otter", task: 1 },
      { type: "agent_answer", agent: "otter", task: 1 },
      ...["added_to_brief", "steered", "input_closed", "refused_unread_updates"].map(
        (delivery) => ({
          type: "agent_send",
          agent: "otter",
          task: 1,
          delivery,
        }),
      ),
    ]) {
      const original = row("otter", 1, "completed");
      const { envelope, references } = pack(
        snapshot({
          reason,
          action,
          tasks: [task(original)],
          finished: [{ row: original, task_index: 0 }],
        }),
      );
      assert.deepEqual(envelope, { reason, action, tasks: [original] });
      assert.deepEqual(references, { finished: [0] });
    }
});

test("unsent reserves a whole worst-byte first update before the bound task's question and result", () => {
  const agent = "a".repeat(24),
    ordinal = Number.MAX_SAFE_INTEGER,
    entry = row(agent, ordinal, "needs_input", { has_question: true }),
    question = "\0".repeat(8192),
    first = {
      ...update("\ud800".repeat(8192), ordinal, agent, "\0".repeat(120)),
      source: "host",
    },
    action = { type: "agent_send", agent, task: ordinal, delivery: "refused_unread_updates" };
  const { envelope, references } = pack(
    snapshot({
      reason: "update",
      action,
      delegation_off: true,
      tasks: [
        task(entry, {
          question,
          question_id: questionId(),
          result: window("unshown", {
            offset: 11,
            retained_chars: 100,
            total_chars: 100,
            cursor: cursorIdentity,
          }),
        }),
      ],
      updates: [first, update("next", ordinal, agent)],
    }),
  );
  const bound = envelope.tasks[0];
  assert.deepEqual(envelope.action, action);
  assert.deepEqual(envelope.updates, [first]);
  assert.equal(envelope.updates_pending, 1);
  assert.deepEqual(references, { finished: [] });
  assert.equal(bound.question_id, questionId());
  assert(bound.question.length > 0 && bound.question.length < question.length);
  assert.equal(bound.question_truncated, true);
  assert.equal(decodeCursor(bound.next_cursor), 11);
  assert.equal(envelope.response_limit_reached, true);
  assert(bytes(envelope) > 65536 - 7, "the retained marker is budgeted at saturation");
});

test("unsent keeps the refusal on a drained not_waited reply or an aborted, nonconsuming reply", () => {
  const entry = row("otter", 1, "completed"),
    action = { type: "agent_send", agent: "otter", task: 1, delivery: "refused_unread_updates" };
  for (const reason of ["not_waited", "aborted"]) {
    const aborted = reason === "aborted";
    const { envelope, references } = pack(
      snapshot({
        reason,
        action,
        tasks: [task(entry)],
        updates: aborted ? [update("still pending")] : [],
        finished: [{ row: entry, task_index: 0 }],
      }),
    );
    assert.deepEqual(envelope, {
      reason,
      action,
      tasks: [entry],
      ...(aborted ? { updates_pending: 1, also_finished_pending: 1 } : {}),
    });
    assert.deepEqual(references, { finished: aborted ? [] : [0] });
  }
});

test("serialized update preserves literal child text and omits zero reminders", () => {
  const message = 'Update from tell_parent: "ready"';
  const entry = update(message);
  const { result, references } = pack(snapshot({ reason: "update", updates: [entry] }));
  assert.deepEqual(JSON.parse(result.content[0].text), {
    reason: "update",
    tasks: [],
    updates: [entry],
  });
  assert.deepEqual(references, { finished: [] });
});

test("positive pending reminders and exceptional events remain visible", () => {
  for (const reason of [
    "aborted",
    "delegation_unavailable",
    "question",
    "task_issue",
    "update",
    "nothing_pending",
    "timeout",
  ]) {
    const input = snapshot({
      reason,
      blocked: "fault-edge",
      updates: [update("event")],
      finished: Array.from({ length: 10 }, (_, index) => ({
        row: row("otter", index + 1, "completed"),
      })),
    });
    const { envelope, references } = pack(input);
    assert.equal(envelope.reason, reason);
    const suppressed = ["aborted", "timeout"].includes(reason);
    assert.equal(envelope.updates_pending, suppressed ? 1 : undefined);
    assert.equal(envelope.also_finished_pending, suppressed ? 10 : 2);
    if (reason === "delegation_unavailable") assert.equal(references.blocked, "fault-edge");
  }
});

for (const message of ["\0".repeat(8192), "\ud800".repeat(8192), "\udfff".repeat(8192)])
  test(`sixteen maximal control rows/tokens preserve a whole worst-byte update (${message.charCodeAt(0)})`, () => {
    const input = maximalSnapshot(message),
      { envelope, references, result } = pack(input);
    assert.equal(envelope.reason, "update");
    assert.deepEqual(envelope.action, input.action);
    assert.equal(envelope.delegation_off, DELEGATION_OFF);
    for (const [index, entry] of envelope.tasks.entries()) {
      for (const [field, value] of Object.entries(input.tasks[index].row))
        assert.equal(entry[field], value);
      assert.equal(entry.question_id, input.tasks[index].question_id);
    }
    assert.equal(envelope.updates.length, 1);
    assert.equal(envelope.updates[0].message, message);
    assert.equal(envelope.updates[0].label, "\0".repeat(120));
    assert.equal(envelope.updates_pending, 1);
    assert.deepEqual(references.finished, []);
    assert.equal(bodyUnits(envelope), 8192);
    assert.equal(JSON.parse(result.content[0].text).updates[0].message, message);
  });

for (const field of ["error", "host_error", "unavailable_reason"])
  for (const length of [512, 513, 2048])
    test(`${field} ${length}-unit diagnostic has a fixed, nonpageable 512-unit projection`, () => {
      const text = `${field}:`.padEnd(length, "x"),
        input = snapshot({
          tasks: [task(row("otter", 1, "failed"), { diagnostics: { [field]: text } })],
        });
      const first = pack(input),
        entry = first.envelope.tasks[0];
      assert.equal(entry[field], text.slice(0, 512));
      assert.equal(first.envelope.response_limit_reached, undefined);
      for (const key of ["next_cursor", "result_truncated", "lost_chars"])
        assert.equal(entry[key], undefined);
      assert.deepEqual(pack(input), first, "a repeated read cannot recover the diagnostic tail");
    });

test("diagnostic truncation preserves pairs; only actual byte pressure sets response_limit_reached", () => {
  const { envelope } = pack(
    snapshot({
      tasks: [task(row("otter", 1, "failed"), { diagnostics: { error: "x".repeat(511) + "🚀" } })],
    }),
  );
  assert.equal(envelope.tasks[0].error, "x".repeat(511));
  assert.equal(envelope.response_limit_reached, undefined);
  const { input, complete } = byteSaturatedSnapshot(),
    pressured = structuredClone(input);
  pressured.tasks[1].diagnostics = { host_error: "bounded", unavailable_reason: "bounded" };
  const packed = pack(pressured);
  assert.deepEqual(packed.envelope.tasks, complete.envelope.tasks);
  assert.equal(packed.envelope.response_limit_reached, true);
  assert.equal(bytes(packed.envelope), 65536);
  for (const field of ["error", "host_error"]) {
    const partial = maximalSnapshot("\0".repeat(8192));
    partial.updates = partial.updates.slice(0, 1);
    partial.tasks[0].diagnostics = { [field]: "\0".repeat(2048) };
    const entry = pack(partial).envelope.tasks[0];
    assert(entry[field].length > 0 && entry[field].length < 512);
  }
});

test("ready wait reasons reserve a whole FIFO head even when question text must yield", () => {
  const input = snapshot({
    delegation_off: true,
    tasks: [
      task(row("otter", 2, "needs_input", { has_question: true }), {
        question_id: questionId(),
        question: "\0".repeat(8192),
      }),
    ],
    updates: [update("\ud800".repeat(8192))],
  });
  for (const reason of ["question", "done", "task_issue", "delegation_unavailable", "update"]) {
    const { envelope } = pack({ ...input, reason, blocked: "fault-edge" }),
      entry = envelope.tasks[0];
    assert.deepEqual(envelope.updates, input.updates);
    assert(entry.question.length > 0 && entry.question.length < 8192);
    assert.equal(entry.question, input.tasks[0].question.slice(0, entry.question.length));
    assert.equal(entry.question_truncated, true);
    assert.equal(entry.has_question, true);
    assert.equal(entry.question_id, questionId());
  }
});

test("full ASCII question plus update uses 16384 body units and leaves a displaced result addressable", () => {
  const input = snapshot({
    reason: "question",
    tasks: [
      task(row("otter", 1, "needs_input", { has_question: true }), {
        question_id: questionId(),
        question: "q".repeat(8192),
        result: window("unshown", {
          offset: 11,
          retained_chars: 100,
          total_chars: 125,
          cursor: cursorIdentity,
        }),
      }),
    ],
    updates: [update("a".repeat(8192), 1, "otter", "\0".repeat(120))],
  });
  const { envelope } = pack(input),
    entry = envelope.tasks[0];
  assert.equal(entry.question, input.tasks[0].question);
  assert.deepEqual(envelope.updates, input.updates);
  assert.equal(bodyUnits(envelope), 16384);
  assert.equal(entry.result, undefined);
  assert.equal(decodeCursor(entry.next_cursor), 11);
  assert.equal(entry.lost_chars, 25);
});

test("FIFO packing stops at an unfit head rather than skipping to a smaller tail", () => {
  const input = snapshot({
    reason: "update",
    tasks: [
      task(row("otter", 1, "needs_input", { has_question: true }), {
        question_id: questionId(),
        question: "\0".repeat(4096),
      }),
    ],
    updates: [update("first"), update("\0".repeat(8192), 2), update("small-tail", 3)],
  });
  const { envelope } = pack(input);
  assert.equal(envelope.tasks[0].question, input.tasks[0].question);
  assert.deepEqual(envelope.updates, [input.updates[0]]);
  assert.equal(envelope.updates_pending, 2);
  const illegalSkip = {
    ...envelope,
    updates: [...envelope.updates, input.updates[2]],
    updates_pending: 1,
  };
  assert(bytes(illegalSkip) < 65536 && bodyUnits(illegalSkip) < 16384);
});

test("all question identities and controls remain when multiple worst-byte questions are shortened", () => {
  const input = snapshot({
    reason: "question",
    tasks: Array.from({ length: 3 }, (_, index) =>
      task(row(`worker-${index}`, 1, "needs_input", { has_question: true }), {
        question_id: questionId(index + 1),
        question: "\0".repeat(8192),
      }),
    ),
  });
  const { envelope } = pack(input);
  assert.equal(envelope.tasks[0].question, input.tasks[0].question);
  for (const [index, entry] of envelope.tasks.entries()) {
    assert.equal(entry.question_id, input.tasks[index].question_id);
    assert.equal(entry.has_question, true);
    assert.equal(entry.question, input.tasks[index].question.slice(0, entry.question.length));
    if (entry.question.length < 8192) assert.equal(entry.question_truncated, true);
  }
  assert(envelope.tasks.some((entry) => entry.question_truncated));
});

test("abort/timeout preserve action/control facts but no update/finished bodies or consumption references", () => {
  for (const reason of ["aborted", "timeout"]) {
    const original = row("otter", 3, "completed", { turn_budget_reached: true }),
      action = { type: "agent_answer", agent: "otter", task: 3 };
    const { envelope, references } = pack(
      snapshot({
        reason,
        action,
        ...(reason === "timeout" ? { next: true } : {}),
        delegation_off: true,
        blocked: "edge",
        tasks: [task(original)],
        updates: [update("retained", 2)],
        finished: [{ row: { ...original }, task_index: 0 }, { row: row("otter", 1, "failed") }],
      }),
    );
    assert.deepEqual(envelope.action, action);
    assert.deepEqual(envelope.tasks, [original]);
    assert(!Object.hasOwn(envelope, "updates"));
    assert.equal(envelope.also_finished, undefined);
    assert.equal(envelope.updates_pending, 1);
    assert.equal(envelope.also_finished_pending, 2);
    assert.deepEqual(references, { finished: [] });
  }
});

test("bound terminal rows link original indices; other same-Agent tasks get separate oldest-first rows", () => {
  const otter = row("otter", 3, "completed"),
    orca = row("orca", 2, "needs_input", { has_question: true });
  const old = row("otter", 1, "completed"),
    middle = row("otter", 2, "failed");
  const { envelope, references } = pack(
    snapshot({
      reason: "done",
      tasks: [task(otter), task(orca)],
      finished: [
        { row: old },
        { row: { ...orca }, task_index: 1 },
        { row: { ...otter }, task_index: 0 },
        { row: middle },
      ],
    }),
  );
  assert.deepEqual(envelope.tasks, [otter, orca]);
  assert.deepEqual(envelope.also_finished, [old, middle]);
  assert.deepEqual(references.finished, [0, 1, 2, 3]);
  assert.equal(envelope.also_finished_pending, undefined);
  const unlinked = pack(snapshot({ tasks: [task(otter)], finished: [{ row: { ...otter } }] }));
  assert.deepEqual(
    unlinked.envelope.also_finished,
    [otter],
    "display equality cannot invent an original-Run link",
  );
});

test("a current row or older task's update never consumes an unshown finished original", () => {
  const current = row("otter", 3, "running"),
    old = row("otter", 1, "completed");
  const { envelope, references } = pack(
    snapshot({
      reason: "update",
      tasks: [
        task(current),
        task(row("orca", 1, "needs_input", { has_question: true }), {
          question_id: questionId(),
          question: "\0".repeat(8192),
        }),
      ],
      updates: [update("\0".repeat(8192), 1)],
      finished: [{ row: old }],
    }),
  );
  assert.deepEqual(envelope.tasks[0], current);
  assert.equal(envelope.updates[0].task, 1);
  assert.equal(envelope.also_finished, undefined);
  assert.deepEqual(references.finished, []);
  assert.equal(envelope.also_finished_pending, 1);
});

test("eight-row finished prefix is independent of bound presentation, including label omission", () => {
  const bound = row("otter", 99, "completed"),
    input = snapshot({
      reason: "done",
      tasks: [task(bound)],
      finished: [
        { row: { ...bound }, task_index: 0 },
        ...Array.from({ length: 11 }, (_, index) => ({
          row: row("otter", index + 1, "completed"),
        })),
      ],
    });
  const { envelope, references } = pack(input);
  assert.deepEqual(
    envelope.also_finished,
    input.finished.slice(1, 9).map((entry) => entry.row),
  );
  assert.deepEqual(
    references.finished,
    Array.from({ length: 9 }, (_, index) => index),
  );
  assert.equal(envelope.also_finished_pending, 3);
  const reminder = pack(
    snapshot({
      reason: "nothing_pending",
      finished: [
        {
          row: row("otter", 1, "stopped"),
          label: "finished task",
          stop_source: "user",
        },
      ],
    }),
  );
  assert.equal(reminder.envelope.reason, "nothing_pending");
  assert.deepEqual(reminder.envelope.tasks, []);
  assert.equal(reminder.envelope.also_finished[0].label, "finished task");
  assert.equal(reminder.envelope.also_finished[0].stopped_by, "user");
  assert.equal(Object.hasOwn(reminder.envelope.also_finished[0], "stop_source"), false);
  assert.deepEqual(reminder.references.finished, [0]);
  assert.equal(reminder.envelope.also_finished_pending, undefined);
  const { input: full } = byteSaturatedSnapshot(),
    pressured = structuredClone(full);
  pressured.tasks[0].question = pressured.tasks[0].question.slice(0, -220);
  pressured.finished = [
    { row: row("orca", 1, "completed"), label: "\0".repeat(120) },
    { row: row("dolphin", 1, "completed"), label: "\ud800".repeat(120) },
  ];
  const omitted = pack(pressured);
  assert.deepEqual(
    omitted.envelope.also_finished,
    pressured.finished.map((candidate) => candidate.row),
  );
  assert.deepEqual(omitted.references.finished, [0, 1]);
  assert.equal(omitted.envelope.response_limit_reached, true);
});

test("stable result cursor advances to the actual shown endpoint and EOF removes only the locator", () => {
  const input = snapshot({
    tasks: [
      task(row("otter", 1, "completed"), {
        result: window("abcd🚀ef", {
          offset: 7,
          retained_chars: 30,
          total_chars: 42,
          cursor: cursorIdentity,
        }),
      }),
    ],
  });
  const entry = pack(input).envelope.tasks[0];
  assert.equal(entry.result, "abcd🚀ef");
  assert.equal(decodeCursor(entry.next_cursor), 15);
  assert.equal(entry.lost_chars, 12);
  assert.equal(entry.result_truncated, undefined);
  const eof = pack(
    snapshot({
      tasks: [
        task(row("otter", 1, "completed"), {
          result: window("last", {
            offset: 6,
            retained_chars: 10,
            total_chars: 15,
            cursor: cursorIdentity,
          }),
        }),
      ],
    }),
  ).envelope.tasks[0];
  assert.equal(eof.result, "last");
  assert.equal(eof.next_cursor, undefined);
  assert.equal(eof.lost_chars, 5);
});

test("uncertain retention survives packing even when no result text fits", () => {
  const input = maximalSnapshot("\0".repeat(8192));
  input.updates.length = 1;
  for (const entry of input.tasks) {
    entry.settled = true;
    entry.row.status = "stopped";
    entry.row.outcome_reason = "dependency_not_completed";
    delete entry.row.result_truncated;
    entry.question = "q".repeat(8192);
    entry.result = window("p".repeat(1024), { cursor: cursorIdentity, truncated: true });
  }
  const packed = pack(input).envelope;
  assert.equal(packed.response_limit_reached, true);
  assert.equal(packed.updates[0].message, input.updates[0].message);
  assert(
    packed.tasks.some((row) => row.result === undefined),
    "at least one whole page was displaced",
  );
  for (const row of packed.tasks) {
    assert.equal(row.result_uncertain, true);
    assert.equal(row.result_truncated, undefined);
    assert.equal(row.lost_chars, undefined);
    assert.equal(decodeCursor(row.next_cursor), row.result?.length ?? 0);
  }
});

test("bound results use row order and a later result pages from the actual shown endpoint", () => {
  const first = "Short scout finding.",
    text = "ordinary result ".repeat(1400),
    identity = { ...cursorIdentity, run: "ordinary-run" };
  const { envelope, result } = pack(
    snapshot({
      tasks: [
        task(row("pine", 1, "completed"), { result: window(first, { cursor: cursorIdentity }) }),
        task(row("otter", 1, "completed"), { result: window(text, { cursor: identity }) }),
      ],
    }),
  );
  const [scout, worker] = envelope.tasks;
  assert.equal(scout.result, first);
  assert.equal(scout.next_cursor, undefined);
  assert.doesNotMatch(result.content[0].text, /ordinary-run/);
  const endpoint = 16384 - first.length;
  assert.equal(worker.result, text.slice(0, endpoint));
  assert.equal(decodeCursor(worker.next_cursor, identity), endpoint);
  assert.equal(worker.result_truncated, undefined);
  assert.equal(worker.lost_chars, undefined);
  assert.equal(envelope.response_limit_reached, true);
  const next = pack(
    snapshot({
      tasks: [
        task(row("otter", 1, "completed"), {
          result: window(text.slice(endpoint), {
            offset: endpoint,
            retained_chars: text.length,
            total_chars: text.length,
            cursor: identity,
          }),
        }),
      ],
    }),
  ).envelope;
  assert.equal(next.tasks[0].result, text.slice(endpoint));
  assert.equal(next.tasks[0].next_cursor, undefined);
  assert.equal(next.response_limit_reached, undefined);
});

test("a body-limited wait skips shorter serialization trials when its largest safe prefix fits", (t) => {
  const first = "a".repeat(10000);
  const prefix = "b".repeat(16384 - first.length - 1);
  const input = snapshot({
    reason: "done",
    tasks: [
      task(row("pine", 1, "completed"), {
        result: window(first, { cursor: cursorIdentity }),
      }),
      task(row("otter", 1, "completed"), {
        result: window(`${prefix}🚀tail`, { cursor: { ...cursorIdentity, run: "otter" } }),
      }),
    ],
  });
  const stringify = t.mock.method(JSON, "stringify");
  const { envelope } = packCommunication(input);
  stringify.mock.restore();
  assert.equal(envelope.tasks[1].result, prefix);
  const lengths = new Set();
  for (const call of stringify.mock.calls) {
    const shown = call.arguments[0]?.tasks?.[1]?.result;
    if (shown !== undefined) lengths.add(shown.length);
  }
  assert.deepEqual([...lengths], [prefix.length]);
});

test("byte pressure shortens the safe prefix before a pair at the remaining body limit", () => {
  const message = "\0".repeat(8192);
  const prefix = "r".repeat(16384 - message.length - 1);
  const { envelope } = pack(
    snapshot({
      reason: "update",
      updates: [update(message)],
      tasks: [
        task(row("otter", 1, "completed"), {
          result: window(`${prefix}🚀tail`, { cursor: cursorIdentity }),
        }),
      ],
    }),
  );
  const [entry] = envelope.tasks;
  assert.equal(envelope.updates[0].message, message);
  assert(entry.result.length < prefix.length);
  assert.equal(entry.result, prefix.slice(0, entry.result.length));
  assert.equal(bytes(envelope), 65536, "one more ASCII character would exceed the byte limit");
  assert.equal(decodeCursor(entry.next_cursor), entry.result.length);
  assert.equal(entry.result_truncated, undefined);
});

test("empty result windows omit result scaffolding but retain controls and real unshown-text cursors", () => {
  for (const status of ["running", "completed", "failed", "stopped", "needs_input"]) {
    const settled = status !== "running",
      input = snapshot({
        tasks: [
          task(row("otter", 1, status), {
            result: window("", settled ? { cursor: cursorIdentity } : {}),
          }),
        ],
      });
    const entry = pack(input).envelope.tasks[0];
    for (const field of ["result", "result_truncated", "next_cursor"])
      assert(!Object.hasOwn(entry, field));
  }
  const unshown = pack(
    snapshot({
      tasks: [
        task(row("otter", 1, "completed"), {
          result: window("", {
            offset: 3,
            retained_chars: 10,
            total_chars: 10,
            cursor: cursorIdentity,
          }),
        }),
      ],
    }),
  ).envelope.tasks[0];
  assert.equal(unshown.result, undefined);
  assert.equal(decodeCursor(unshown.next_cursor), 3);
  const partial = pack(
    snapshot({
      tasks: [
        task(row("otter", 1, "failed", { result_truncated: true }), {
          result: window("", { total_chars: 15, cursor: cursorIdentity }),
          diagnostics: { error: "failed after partial output" },
        }),
      ],
    }),
  ).envelope.tasks[0];
  assert.equal(partial.result, undefined);
  assert.equal(partial.result_truncated, true);
  assert.equal(partial.lost_chars, 15);
  assert.equal(partial.error, "failed after partial output");
});

test("body-limited stable page backs off a pair boundary; live preview uses truncation instead of a cursor", () => {
  const text = "r".repeat(8190) + "🚀tail",
    offset = 23;
  const input = snapshot({
    reason: "question",
    tasks: [
      task(row("otter", 1, "needs_input", { has_question: true }), {
        question_id: questionId(),
        question: "q".repeat(8192),
        result: window(text, {
          offset,
          retained_chars: offset + text.length + 100,
          total_chars: offset + text.length + 133,
          cursor: cursorIdentity,
        }),
      }),
    ],
    updates: [update("a")],
  });
  const entry = pack(input).envelope.tasks[0];
  assert.equal(entry.result, "r".repeat(8190));
  assert(entry.result.isWellFormed());
  assert.equal(decodeCursor(entry.next_cursor), offset + entry.result.length);
  assert.equal(entry.lost_chars, 33);
  assert.equal(entry.result_truncated, undefined);
  const live = snapshot({
    tasks: [
      task(row(), {
        question: "q".repeat(8192),
        result: window("l".repeat(10000), { retained_chars: 20000, total_chars: 30000 }),
      }),
    ],
    updates: [update("a")],
  });
  const preview = pack(live).envelope.tasks[0];
  assert.equal(preview.result, "l".repeat(8191));
  assert.equal(preview.result_truncated, true);
  assert.equal(preview.next_cursor, undefined);
  assert.equal(preview.lost_chars, 10000);
});

for (const message of ["\0".repeat(8192), "\ud800".repeat(8192), "\udfff".repeat(8192)])
  test(`worst-byte update cannot displace sixteen original stable-result locators (${message.charCodeAt(0)})`, () => {
    const tasks = Array.from({ length: 16 }, (_, index) =>
      task(
        row(
          `a${String(index).padStart(2, "0")}${"x".repeat(21)}`,
          Number.MAX_SAFE_INTEGER,
          "needs_input",
          controls,
        ),
        {
          question_id: questionId(index + 1),
          question: "Q".repeat(8192),
          result: window("retained", {
            offset: Number.MAX_SAFE_INTEGER - 1000,
            retained_chars: Number.MAX_SAFE_INTEGER,
            total_chars: Number.MAX_SAFE_INTEGER,
            cursor: { ...cursorIdentity, run: `old-run-${index}` },
          }),
        },
      ),
    );
    const { envelope } = pack(
      snapshot({
        reason: "update",
        tasks,
        delegation_off: true,
        updates: [update(message, Number.MAX_SAFE_INTEGER, "a".repeat(24), "\0".repeat(120))],
      }),
    );
    assert.equal(envelope.updates[0].message, message);
    for (const [index, entry] of envelope.tasks.entries())
      assert.equal(
        decodeCursor(entry.next_cursor, tasks[index].result.cursor),
        tasks[index].result.offset + (entry.result?.length ?? 0),
      );
  });

for (const [name, glyph, byteLimited] of [
  ["ASCII", "a", false],
  ["CJK", "字", false],
  ["NUL", "\0", true],
  ["backslash", "\\", true],
])
  test(`long ${name} result obeys both budgets with an exact real next_cursor`, () => {
    const text = glyph.repeat(20000),
      input = snapshot({
        tasks: [
          task(row("otter", 1, "completed"), {
            result: window(text, { cursor: cursorIdentity }),
          }),
        ],
      });
    const { envelope } = pack(input),
      entry = envelope.tasks[0];
    assert.equal(entry.result, text.slice(0, entry.result.length));
    assert.equal(entry.result_truncated, undefined);
    assert.equal(entry.lost_chars, undefined);
    assert.equal(decodeCursor(entry.next_cursor), entry.result.length);
    assert.equal(envelope.response_limit_reached, true);
    if (byteLimited) {
      assert(entry.result.length < 16384);
      assert(bytes(envelope) > 65536 - 7);
    } else assert.equal(entry.result.length, 16384);
  });

test("fault references are emitted only with the actual exceptional delegation_unavailable reason", () => {
  const fault = pack(snapshot({ reason: "delegation_unavailable", blocked: "fault-edge" }));
  assert.equal(fault.references.blocked, "fault-edge");
  assert.equal(pack(snapshot({ blocked: "fault-edge" })).references.blocked, undefined);
});

test("malformed controls, action facts, window identities and update provenance reject without publication", () => {
  const invalid = [
    snapshot({ tasks: Array.from({ length: 17 }, (_, index) => task(row(`a${index}`))) }),
    ...["a".repeat(25), "Not-An-Agent", "otter\n"].map((agent) =>
      snapshot({ tasks: [task(row(agent))] }),
    ),
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1].map((ordinal) =>
      snapshot({ tasks: [task(row("otter", ordinal))] }),
    ),
    snapshot({ tasks: [task(row("otter", 1, "settled"))] }),
    snapshot({ tasks: [task(row("otter", 1, "running", { unavailable: false }))] }),
    snapshot({ tasks: [task(row("otter", 1, "running", { error: "not thin" }))] }),
    snapshot({ tasks: [task(row(), { question_id: "q_bad" })] }),
    ...["answered", "joined", "not_delivered"].map((delivery) =>
      snapshot({ action: { type: "agent_send", agent: "otter", task: 1, delivery } }),
    ),
    ...[false, null, 0, "true"].map((next) => snapshot({ next })),
    snapshot({ delegation_off: false }),
    snapshot({ reason: "update" }),
    snapshot({ reason: "notice", updates: [update("otherwise valid pending entry")] }),
    {
      reason: "update",
      tasks: [],
      notices: [update("otherwise valid pending entry")],
      finished: [],
    },
    snapshot({ reason: "delegation_unavailable" }),
    snapshot({
      tasks: [task(row("otter", 1, "completed"), { result: window("stable without identity") })],
    }),
    snapshot({ tasks: [task(row(), { result: window("live", { cursor: cursorIdentity }) })] }),
    snapshot({ tasks: [task(row("otter", 1, "completed"), { settled: false })] }),
    ...[{ offset: -1 }, { retained_chars: 2 }, { retained_chars: 4, total_chars: 3 }].map((rest) =>
      snapshot({
        tasks: [
          task(row("otter", 1, "completed"), {
            result: window("abc", { cursor: cursorIdentity, ...rest }),
          }),
        ],
      }),
    ),
    snapshot({ updates: [update("x".repeat(8193))] }),
    ...["child", "system", false, null, 1].map((source) =>
      snapshot({ updates: [{ ...update("kept"), source }] }),
    ),
    snapshot({ updates: [{ ...update("kept"), kind: "unknown_kind" }] }),
    snapshot({
      tasks: [task(row())],
      finished: [{ row: row("otter", 1, "completed"), task_index: 0 }],
    }),
    snapshot({
      tasks: [task(row("otter", 2, "completed"))],
      finished: [{ row: row("otter", 1, "completed"), task_index: 0 }],
    }),
  ];
  for (const input of invalid) {
    const before = structuredClone(input);
    deepFreeze(input);
    let published;
    assert.throws(
      () => {
        published = packCommunication(input);
      },
      { code: "INVALID_COMMUNICATION_SNAPSHOT" },
    );
    assert.equal(published, undefined);
    assert.deepEqual(input, before);
  }
});

test("queued wait is mandatory whole control metadata, never provider telemetry or an optional diagnostic", () => {
  for (const wait of ["dependencies", "provider_capacity"]) {
    const packed = pack(
      snapshot({
        tasks: [task(row("otter", 1, "queued", { queued_for: wait }))],
        updates: [update("kept")],
      }),
    );
    assert.equal(packed.envelope.tasks[0].queued_for, wait);
    assert.deepEqual(packed.envelope.updates, [update("kept")]);
  }
  for (const status of [
    "running",
    "stopping",
    "finishing",
    "completed",
    "needs_input",
    "failed",
    "stopped",
  ])
    assert.throws(
      () =>
        packCommunication(
          snapshot({ tasks: [task(row("otter", 1, status, { queued_for: "dependencies" }))] }),
        ),
      { code: "INVALID_COMMUNICATION_SNAPSHOT" },
    );
  for (const wait of [
    "provider",
    "capacity",
    "openai/gpt-4",
    "concurrency",
    "4",
    4,
    "",
    "Dependencies",
    null,
    false,
    ["dependencies"],
  ])
    assert.throws(
      () =>
        packCommunication(
          snapshot({ tasks: [task(row("otter", 1, "queued", { queued_for: wait }))] }),
        ),
      { code: "INVALID_COMMUNICATION_SNAPSHOT" },
    );
  const tasks = Array.from({ length: 16 }, (_, index) =>
    task(row(`worker-${index}`, 1, "queued", { ...controls, queued_for: "provider_capacity" }), {
      question_id: questionId(index + 1),
      question: "Q".repeat(8192),
      diagnostics: { error: "\0".repeat(512) },
    }),
  );
  const { envelope } = pack(
    snapshot({ reason: "update", tasks, updates: [update("\0".repeat(8192))] }),
  );
  assert(
    envelope.tasks.every(
      (entry) => entry.queued_for === "provider_capacity" && entry.status === "queued",
    ),
  );
  assert.equal(envelope.response_limit_reached, true);
});

const allOutcomeReasons = [
  "turn_limit",
  "output_limit",
  "context_change_failed",
  "dependency_not_completed",
  "unexpected_abort",
  "execution_error",
  "finalization_failed",
  "input_not_observed",
  "delegation_unavailable",
  "other",
];

test("terminal outcome reasons are reserved thin controls on task and finished rows", () => {
  for (const status of ["completed", "needs_input", "failed", "stopped"])
    for (const reason of allOutcomeReasons) {
      const entry = row("otter", 1, status, { outcome_reason: reason });
      const packed = pack(snapshot({ tasks: [task(entry)] }));
      assert.equal(packed.envelope.tasks[0].outcome_reason, reason);
      const listed = pack(snapshot({ finished: [{ row: entry }] }));
      assert.equal(listed.envelope.also_finished[0].outcome_reason, reason);
    }
  // Mixed states keep each row's own controls without cross-state bleed.
  const queued = row("heron", 1, "queued", { queued_for: "dependencies" }),
    running = row("otter", 2, "running"),
    failed = row("seal", 3, "failed", { outcome_reason: "dependency_not_completed" }),
    done = row("orca", 4, "completed");
  const { envelope } = pack(
    snapshot({ tasks: [task(queued), task(running), task(failed), task(done)] }),
  );
  assert.deepEqual(envelope.tasks, [queued, running, failed, done]);
});

test("outcome_reason cannot yield at byte saturation and never displaces an accepted update", () => {
  const tasks = Array.from({ length: 16 }, (_, index) =>
    task(
      row(
        `a${String(index).padStart(2, "0")}${"x".repeat(21)}`,
        Number.MAX_SAFE_INTEGER,
        "failed",
        {
          ...controls,
          outcome_reason: "dependency_not_completed",
        },
      ),
      {
        question_id: questionId(index + 1),
        question: "Q".repeat(8192),
        diagnostics: { error: "\0".repeat(513) },
      },
    ),
  );
  const { envelope } = pack(
    snapshot({
      reason: "update",
      delegation_off: true,
      tasks,
      updates: [
        update("\0".repeat(8192), Number.MAX_SAFE_INTEGER, "a".repeat(24), "\0".repeat(120)),
      ],
    }),
  );
  assert.equal(envelope.updates[0].message.length, 8192);
  assert(
    envelope.tasks.every(
      (entry) => entry.outcome_reason === "dependency_not_completed" && entry.status === "failed",
    ),
  );
  assert(envelope.tasks.every((entry) => entry.question_id !== undefined));
  assert(
    envelope.tasks.some((entry) => entry.question.length < 8192),
    "question bodies yield while every outcome reason is retained",
  );
  assert.equal(envelope.response_limit_reached, true);
  assert(bytes(envelope) <= 65536);
});

for (const status of ["queued", "running", "stopping", "finishing"])
  for (const reason of allOutcomeReasons)
    test(`nonterminal ${status} row cannot carry an outcome reason (${reason})`, () => {
      assert.throws(
        () =>
          packCommunication(
            snapshot({ tasks: [task(row("otter", 1, status, { outcome_reason: reason }))] }),
          ),
        { code: "INVALID_COMMUNICATION_SNAPSHOT" },
      );
    });

for (const value of [
  "owner_blocked",
  "deadline",
  "length",
  "EXECUTION_ERROR",
  "turn_limit ",
  " other",
  "other\u0000",
  42,
  null,
  true,
  {},
  [],
])
  test(`raw or malformed outcome reason rejects before publication (${JSON.stringify(value)})`, () => {
    for (const malformed of [
      snapshot({ tasks: [task(row("otter", 1, "failed", { outcome_reason: value }))] }),
      snapshot({ finished: [{ row: row("otter", 1, "failed", { outcome_reason: value }) }] }),
    ])
      assert.throws(() => packCommunication(malformed), {
        code: "INVALID_COMMUNICATION_SNAPSHOT",
      });
  });

test("a queued wait reason and a terminal outcome cause never coexist on one row", () => {
  for (const reason of allOutcomeReasons)
    assert.throws(
      () =>
        packCommunication(
          snapshot({
            tasks: [
              task(
                row("otter", 1, "failed", { queued_for: "dependencies", outcome_reason: reason }),
              ),
            ],
          }),
        ),
      { code: "INVALID_COMMUNICATION_SNAPSHOT" },
    );
});

test("host-only telemetry is never projected, even if supplied by a stale structural snapshot", () => {
  const plain = snapshot({
    tasks: [
      task(row("otter", 1, "failed"), {
        result: window("result", { cursor: cursorIdentity }),
        diagnostics: { error: "failure" },
      }),
    ],
  });
  const expected = pack(plain),
    extra = structuredClone(plain);
  Object.assign(extra.tasks[0], {
    host_tokens: 391000,
    host_flag: true,
    host_hint: "host-only hint",
  });
  assert.deepEqual(
    pack(extra),
    expected,
    "hidden telemetry spends no bytes and cannot cause packing loss",
  );
  for (const field of ["host_tokens", "host_flag", "host_hint"]) {
    assert.throws(
      () =>
        packCommunication(
          snapshot({ tasks: [task(row("otter", 1, "failed", { [field]: true }))] }),
        ),
      { code: "INVALID_COMMUNICATION_SNAPSHOT" },
    );
    assert.throws(
      () =>
        packCommunication(
          snapshot({ finished: [{ row: row("otter", 1, "failed", { [field]: true }) }] }),
        ),
      { code: "INVALID_COMMUNICATION_SNAPSHOT" },
    );
  }
});

test("labels precede results without losing controls", () => {
  const label = "\0".repeat(120);
  const input = snapshot({
    tasks: [
      task(row("otter", 1, "completed"), {
        label,
        result: window("r".repeat(20000), { cursor: cursorIdentity }),
      }),
      task(row("orca", 1, "completed"), { label: "second label" }),
    ],
  });
  const { envelope } = pack(input);
  assert.equal(envelope.tasks[0].label, label);
  assert.equal(envelope.tasks[1].label, "second label");
  assert.equal(envelope.tasks[0].result.length, 16384);
  assert.equal(envelope.response_limit_reached, true);
});

test("whole summary fields and a user stop detach from input and yield independently at byte saturation", () => {
  const metadata = { label: "\ud800".repeat(120), stop_source: "user" };
  const input = snapshot({ tasks: [task(row(), metadata)] }),
    packed = pack(input);
  // The private capture key stays stop_source; the public row shows
  // the fixed stopped_by wording and no second output alias.
  assert.deepEqual(packed.envelope.tasks[0].label, metadata.label);
  assert.equal(packed.envelope.tasks[0].stopped_by, "user");
  assert.equal(Object.hasOwn(packed.envelope.tasks[0], "stop_source"), false);
  assert.equal(bodyUnits(packed.envelope), 0);
  assert.equal(packed.envelope.response_limit_reached, undefined);
  const { input: full, complete } = byteSaturatedSnapshot(),
    saturated = structuredClone(full);
  for (const entry of saturated.tasks) Object.assign(entry, metadata);
  const omitted = pack(saturated);
  assert.deepEqual(omitted.envelope.tasks, complete.envelope.tasks);
  assert.deepEqual(omitted.references, complete.references);
  assert.equal(omitted.envelope.response_limit_reached, true);
  assert.equal(bytes(omitted.envelope), 65536);
});

for (const metadata of [
  { label: "x".repeat(121) },
  { label: null },
  { label: 42 },
  { stop_source: "model" },
])
  test(`malformed optional summary rejects before publication (${JSON.stringify(metadata)})`, () => {
    assert.throws(() => packCommunication(snapshot({ tasks: [task(row(), metadata)] })), {
      code: "INVALID_COMMUNICATION_SNAPSHOT",
    });
  });

test("all eighty mixed-source updates fit in FIFO order; overflow fails without an alias or eviction", () => {
  const updates = Array.from({ length: 80 }, (_, index) => ({
    ...update(`message-${index}`, index + 1),
    ...(index < 16 ? { source: "host" } : {}),
  }));
  const packed = pack(snapshot({ reason: "update", updates }));
  assert.deepEqual(packed.envelope.updates, updates);
  assert(!Object.hasOwn(packed.envelope, "updates_pending"));
  assert.throws(
    () => packCommunication(snapshot({ updates: [...updates, update("eighty-first")] })),
    { code: "INVALID_COMMUNICATION_SNAPSHOT" },
  );
});

test("packing is deterministic and independent across invocations with no output-array mutation of input", () => {
  const input = snapshot({
    reason: "update",
    tasks: [task(row())],
    updates: [update("repeatable")],
    finished: [{ row: row("otter", 1, "completed") }],
  });
  const first = pack(input),
    second = pack(input);
  assert.deepEqual(first, second);
  assert.notEqual(first.result, second.result);
  assert.notEqual(first.envelope.tasks, second.envelope.tasks);
  assert.notEqual(first.envelope.updates, second.envelope.updates);
  assert(Object.isFrozen(input));
  assert(Object.isFrozen(input.updates[0]));
});
