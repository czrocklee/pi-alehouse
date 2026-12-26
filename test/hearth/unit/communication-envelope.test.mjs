import assert from "node:assert/strict";
import test from "node:test";
import {
  updateAdmissionBudget,
  COMMUNICATION_LIMITS,
  communicationBudget,
  communicationEnvelopeBytes,
  communicationTextUnits,
  retainedEnvelopeFixture,
  DELEGATION_OFF,
  NEXT_WAIT_REMINDER,
} from "../../../dist/packages/hearth/core/communication-envelope.js";

// Independent transcription of the conservative source proof, not a packer or
// production observation. No pending-name duplication is part of this shape.
function expectedRetainedShape(message) {
  return {
    reason: "delegation_unavailable",
    action: {
      type: "agent_answer",
      agent: "a".repeat(24),
      task: Number.MAX_SAFE_INTEGER,
      delivery: "refused_unread_updates",
    },
    tasks: Array.from({ length: 16 }, () => ({
      agent: "a".repeat(24),
      task: Number.MAX_SAFE_INTEGER,
      status: "needs_input",
      // Independent transcription of the fixture's derived LONGEST_OUTCOME_REASON:
      // a longer future vocabulary value must update this shape and the exact
      // byte proofs together, never silently under-reserve the envelope.
      outcome_reason: "dependency_not_completed",
      has_question: true,
      turn_budget_reached: true,
      unavailable: true,
      question_truncated: true,
      result_truncated: true,
    })),
    updates: [
      {
        agent: "a".repeat(24),
        task: Number.MAX_SAFE_INTEGER,
        label: "\u0000".repeat(120),
        message,
        source: "host",
      },
    ],
    next: NEXT_WAIT_REMINDER,
    delegation_off:
      "Delegation is off: do the work yourself, without new Agents, tasks, steering or answers. Accepted work continues.",
    updates_pending: Number.MAX_SAFE_INTEGER,
    also_finished_pending: Number.MAX_SAFE_INTEGER,
    response_limit_reached: true,
  };
}
function actualEnvelope(message = "") {
  const fixture = retainedEnvelopeFixture(message, true);
  // The proof action is deliberately impossible; real send is two units shorter.
  return { ...fixture, action: { ...fixture.action, type: "agent_send" } };
}
function independentBytes(value) {
  return new TextEncoder().encode(
    JSON.stringify({ content: [{ type: "text", text: JSON.stringify(value) }] }),
  ).byteLength;
}

test("model bounds are frozen separately from general-purpose core capacity", () => {
  assert.deepEqual(COMMUNICATION_LIMITS, {
    agents: 16,
    finished: 8,
    text_units: 16384,
    envelope_bytes: 65536,
    agent_name_units: 24,
    label_units: 120,
    child_text_units: 8192,
    agent_updates: 16,
    owner_updates: 64,
    owner_feedback_updates: 16,
    agent_feedback_updates: 1,
    pending_updates: 80,
  });
  assert(Object.isFrozen(COMMUNICATION_LIMITS));
  assert.throws(() => {
    COMMUNICATION_LIMITS.agents = 17;
  }, TypeError);
});

test("retained proof fixes every control key and 16 complete rows without a pending array", () => {
  const value = retainedEnvelopeFixture("");
  assert.deepEqual(value, expectedRetainedShape(""));
  const bytes = communicationEnvelopeBytes(value);
  assert.equal(independentBytes(value), bytes);
  assert(bytes <= 65536 - 8192 * 7, "room for one complete worst-escaped update");
  for (const row of value.tasks) {
    assert.equal(row.agent.length, 24);
    assert.equal(row.task, Number.MAX_SAFE_INTEGER);
    assert.equal(row.status, "needs_input");
    assert.equal(row.outcome_reason, "dependency_not_completed");
    assert.equal(row.queued_for, undefined);
    for (const flag of [
      "has_question",
      "turn_budget_reached",
      "unavailable",
      "question_truncated",
      "result_truncated",
    ])
      assert.equal(row[flag], true);
  }
  assert.equal(value.updates[0].label.length, 120);
  assert.equal(value.updates_pending, Number.MAX_SAFE_INTEGER);
  assert.equal(value.also_finished_pending, Number.MAX_SAFE_INTEGER);
  for (const field of ["pending", "agents_omitted", "pending_omitted"])
    assert(!Object.hasOwn(value, field));
});

// Double-JSON bytes each UTF-16 unit of the update costs.
for (const [name, message, unitBytes] of [
  ["NUL", "\u0000".repeat(8192), 7],
  ["lone high surrogate", "\ud800".repeat(8192), 7],
  ["lone low surrogate", "\udfff".repeat(8192), 7],
  ["quote", '"'.repeat(8192), 4],
  ["backslash", "\\".repeat(8192), 4],
  ["ASCII", "a".repeat(8192), 1],
  ["CJK", "字".repeat(8192), 3],
  ["surrogate pairs", "😀".repeat(4096), 2],
])
  test(`maximal retained controls deliver one complete 8192-unit ${name} update`, () => {
    const value = retainedEnvelopeFixture(message);
    assert.equal(message.length, 8192);
    assert.deepEqual(value, expectedRetainedShape(message));
    const bytes = communicationEnvelopeBytes(value);
    assert.equal(independentBytes(value), bytes);
    assert.equal(bytes - communicationEnvelopeBytes(retainedEnvelopeFixture("")), 8192 * unitBytes);
    assert(bytes <= 65536);
    const parsed = JSON.parse(
      JSON.parse(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(value) }] }))
        .content[0].text,
    );
    assert.equal(
      parsed.updates[0].message,
      message,
      "no replacement, truncation, or omitted update",
    );
    assert.equal(parsed.tasks.length, 16);
    assert(!Object.hasOwn(parsed, "pending"));
    assert.deepEqual(updateAdmissionBudget(message), {
      text_units: 8192,
      envelope_bytes: bytes + 2096,
      fits: true,
    });
  });

test("all 16 question IDs fit alongside worst-case controls and the whole update", () => {
  const value = retainedEnvelopeFixture("\u0000".repeat(8192), true);
  for (const row of value.tasks) assert.equal(row.question_id, "q_" + "f".repeat(32));
  assert.equal(independentBytes(value), communicationEnvelopeBytes(value));
  assert(communicationEnvelopeBytes(value) <= 65536);
  assert.equal(communicationTextUnits(value), 8192, "labels and question IDs are not body text");
});

for (const message of ["\0".repeat(8192), "\ud800".repeat(8192), "\udfff".repeat(8192)])
  test(`the retained proof with fixed-width cursors and empty questions fits the envelope (${message.charCodeAt(0)})`, () => {
    const value = retainedEnvelopeFixture(message, true, true);
    for (const row of value.tasks) {
      assert.match(row.next_cursor, /^r1_[A-Za-z0-9_-]{22}\.2gosa7pa2gv$/);
      assert.equal(row.next_cursor.length, 37);
      assert.equal(row.question, "");
    }
    assert.equal(value.updates[0].source, "host");
    const bytes = communicationEnvelopeBytes(value);
    assert.equal(independentBytes(value), bytes);
    assert(bytes <= 65536);
    const uncertain = structuredClone(value);
    for (const row of uncertain.tasks) {
      delete row.result_truncated;
      row.result_uncertain = true;
    }
    assert(
      independentBytes(uncertain) <= independentBytes(value),
      "settled warning fits the reserved live flag",
    );
    const untagged = structuredClone(value);
    delete untagged.updates[0].source;
    assert.equal(
      bytes - independentBytes(untagged),
      20,
      "the source tag costs exactly 20 double-JSON bytes",
    );
    const withoutReason = structuredClone(value);
    for (const row of withoutReason.tasks) delete row.outcome_reason;
    assert.equal(independentBytes(value) - independentBytes(withoutReason), 16 * 48);
    for (const row of value.tasks)
      assert(
        !Object.hasOwn(row, "queued_for"),
        "a terminal cause never coexists with a queue-wait reason",
      );
    assert.deepEqual(updateAdmissionBudget(message), {
      text_units: 8192,
      envelope_bytes: bytes,
      fits: true,
    });
    assert.equal(communicationTextUnits(value), 8192);
    const withOldDuplication = {
      ...value,
      pending: Array.from({ length: 16 }, () => "a".repeat(24)),
    };
    assert.equal(
      independentBytes(withOldDuplication) - independentBytes(value),
      478,
      "source calculation removes exactly the redundant array cost",
    );
  });

test("admission measures a complete retained envelope, not message-only JSON", () => {
  const message = "\u0000".repeat(8192),
    admitted = updateAdmissionBudget(message);
  assert.equal(
    admitted.envelope_bytes,
    communicationEnvelopeBytes(retainedEnvelopeFixture(message, true, true)),
  );
  assert(admitted.envelope_bytes > communicationEnvelopeBytes({ message }));
  assert.deepEqual(updateAdmissionBudget("x"), {
    text_units: 1,
    envelope_bytes: communicationEnvelopeBytes(retainedEnvelopeFixture("x", true, true)),
    fits: true,
  });
  assert.equal(updateAdmissionBudget("").fits, false);
  assert.equal(updateAdmissionBudget("a".repeat(8193)).fits, false);
  assert.equal(updateAdmissionBudget("\u0000".repeat(16384)).fits, false);
});

test("UTF-16 body accounting includes only questions, results, and update messages", () => {
  const value = {
    delegation_off: DELEGATION_OFF,
    updates_pending: 2,
    action: { type: "agent_run", agent: "otter", task: 2 },
    reason: "snapshot",
    tasks: [
      {
        agent: "otter",
        task: 2,
        status: "running",
        question_id: "q_" + "f".repeat(32),
        question: "😀",
        result: "甲😀乙",
        next_cursor: "opaque cursor",
        lost_chars: 99,
        error: "diagnostic",
        host_error: "host diagnostic",
        unavailable_reason: "not reusable",
        label: "\0".repeat(120),
      },
    ],
    updates: [{ agent: "otter", task: 1, label: "\u0000".repeat(120), message: "ab" }],
    also_finished: [{ agent: "otter", task: 1, status: "completed" }],
    also_finished_pending: 99,
    next: NEXT_WAIT_REMINDER,
  };
  assert.equal(communicationTextUnits(value), 8);
  assert.deepEqual(communicationBudget(value), {
    text_units: 8,
    envelope_bytes: independentBytes(value),
    fits: true,
  });
});

test("text budget is inclusive and independent of the UTF-8 envelope budget", () => {
  const value = {
    reason: "snapshot",
    tasks: [
      {
        agent: "otter",
        task: 1,
        status: "completed",
        question: "q".repeat(8192),
        result: "r".repeat(8192),
      },
    ],
  };
  assert.equal(communicationTextUnits(value), 16384);
  assert(communicationBudget(value).fits);
  value.tasks[0].result += "x";
  assert.equal(communicationBudget(value).text_units, 16385);
  assert(communicationBudget(value).envelope_bytes < 65536);
  assert.equal(communicationBudget(value).fits, false);
});

test("a complete worst-case question plus update cannot both be promised in every envelope", () => {
  const value = actualEnvelope("\u0000".repeat(8192));
  value.tasks[0].question = "\ud800".repeat(8192);
  const before = structuredClone(value),
    budget = communicationBudget(value);
  assert.equal(budget.text_units, 16384);
  assert(budget.envelope_bytes > 65536);
  assert.equal(budget.fits, false);
  assert.deepEqual(value, before, "measurement is not a compacting or consuming packer");
});

test("fat diagnostics spend bytes but not body units and must yield to retained controls", () => {
  const value = actualEnvelope("\u0000".repeat(8192));
  value.tasks[0].error = "\u0000".repeat(512);
  value.tasks[1].host_error = "\udfff".repeat(512);
  const before = structuredClone(value);
  assert.equal(communicationTextUnits(value), 8192);
  assert.equal(communicationBudget(value).fits, false);
  assert.deepEqual(value, before);
  delete value.tasks[0].error;
  delete value.tasks[1].host_error;
  assert(communicationBudget(value).fits);
});

test("envelope byte ceiling is inclusive and measures both JSON layers", () => {
  const value = {
      reason: "snapshot",
      tasks: [{ agent: "otter", task: 1, status: "running", error: "" }],
    },
    overhead = independentBytes(value);
  value.tasks[0].error = "x".repeat(65536 - overhead);
  assert.equal(communicationEnvelopeBytes(value), 65536);
  assert(communicationBudget(value).fits);
  value.tasks[0].error += "x";
  assert.equal(communicationEnvelopeBytes(value), 65537);
  assert.equal(communicationBudget(value).fits, false);
  const escaped = { message: '\u0000\ud800\udfff"\\' };
  assert.equal(communicationEnvelopeBytes(escaped), independentBytes(escaped));
  assert(communicationEnvelopeBytes(escaped) > Buffer.byteLength(JSON.stringify(escaped), "utf8"));
});

for (const [field, limit] of [
  ["tasks", 16],
  ["also_finished", 8],
  ["updates", 80],
])
  test(`${field} cap rejects overflow without silently trimming rows`, () => {
    const value = { reason: "snapshot", tasks: [] },
      item =
        field === "updates"
          ? { agent: "otter", task: 1, label: "", message: "x" }
          : { agent: "otter", task: 1, status: "completed" };
    value[field] = Array.from({ length: limit }, () => structuredClone(item));
    assert(communicationBudget(value).fits);
    value[field].push(structuredClone(item));
    const before = structuredClone(value);
    assert.equal(communicationBudget(value).fits, false);
    assert.deepEqual(value, before);
  });

test("dual JSON serialization errors propagate instead of reporting a misleading size", () => {
  const cyclic = {};
  cyclic.self = cyclic;
  for (const invalid of [undefined, () => {}, Symbol("not JSON"), 1n, cyclic])
    assert.throws(() => communicationEnvelopeBytes(invalid), TypeError);
  assert.equal(communicationEnvelopeBytes(null), independentBytes(null));
});

test("proof/admission helpers allocate fresh data and never cache presentation state", () => {
  const first = retainedEnvelopeFixture("first", true),
    second = retainedEnvelopeFixture("second", true);
  assert.notEqual(first, second);
  assert.notEqual(first.tasks, second.tasks);
  assert.notEqual(first.tasks[0], second.tasks[0]);
  assert.notEqual(first.updates[0], second.updates[0]);
  first.tasks.pop();
  first.updates[0].message = "mutated";
  assert.deepEqual(retainedEnvelopeFixture(""), expectedRetainedShape(""));
  assert.equal(second.tasks.length, 16);
  assert.equal(second.updates[0].message, "second");
  const budget = updateAdmissionBudget("next");
  const repeated = updateAdmissionBudget("next");
  assert.notEqual(repeated, budget);
  assert.deepEqual(repeated, budget);
});
