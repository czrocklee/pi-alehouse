import assert from "node:assert/strict";
import test from "node:test";
import { packIndependentCommunication } from "../../../dist/packages/hearth/core/communication-packer.js";
import { agentRow } from "../../../dist/packages/hearth/tools/replies.js";

// Pure lifecycle/roster projection, no Owner publication or notification ACK.
const byteLimit = 65536;
const bytes = (result) => Buffer.byteLength(JSON.stringify(result), "utf8");
const envelopeBytes = (value) =>
  bytes({ content: [{ type: "text", text: JSON.stringify(value) }] });
function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

test("independent packing preserves complete replies and never mutates captured lifecycle facts", () => {
  for (const captured of [
    { agent: "otter", task: 1, status: "stopping", label: "Stop requested" },
    {
      agents: [{ agent: "otter", task: 1, status: "queued", queued_for: "provider_capacity" }],
      released: ["badger"],
    },
    {
      agent: "otter",
      status: "cleanup_uncertain",
      resolution: "Tell the user, do not retry.",
      response_limit_reached: true,
    },
  ]) {
    const before = structuredClone(captured);
    freeze(captured);
    const result = packIndependentCommunication(captured);
    assert.deepEqual(JSON.parse(result.content[0].text), before);
    assert.equal(result.details, undefined);
    assert(bytes(result) <= byteLimit);
    assert.deepEqual(captured, before);
  }
});

test("router contributions cannot invent omitted roster controls or diagnostics", () => {
  const view = {
    spec: { role: "worker" },
    name: "otter",
    task: 1,
    description: "Review",
    status: "completed",
    phase: "settled",
    execution_exited: true,
    resumable: true,
    owner_blocked: false,
    has_question: false,
  };
  const row = agentRow(
    view,
    () => "otter",
    () => ({
      role: "fake",
      agent: "wrong",
      task: 9,
      status: "stopped",
      label: "fake",
      has_question: true,
      unavailable: true,
      stopped_by: "user",
      user_steered: true,
      outcome_reason: "turn_limit",
      turn_budget_reached: true,
      queued_for: "dependencies",
      waiting_for: "other",
      error: "fake",
      host_error: "fake",
      unavailable_reason: "fake",
      question_id: "fake",
      result: "fake",
      reasoning_difficulty: 3,
    }),
  );
  assert.deepEqual(row, {
    role: "worker",
    agent: "otter",
    task: 1,
    status: "completed",
    label: "Review",
    reasoning_difficulty: 3,
  });
});

test("a pending router projection contributes no fields but keeps the roster row", (t) => {
  const late = Promise.withResolvers();
  const row = t.mock.fn(() => Object.assign(late.promise, { rating: 3 }));
  const view = {
    spec: { role: "worker" },
    name: "otter",
    task: 1,
    description: "Review",
    status: "running",
  };
  assert.deepEqual(agentRow(view, assert.fail, row), {
    role: "worker",
    agent: "otter",
    task: 1,
    label: "Review",
    status: "running",
  });
  assert.equal(row.mock.callCount(), 1);
  late.reject(new Error("late roster projection"));
});

test("required independent replies can use the full byte cap with or without an existing marker", () => {
  for (const marker of [{}, { response_limit_reached: false }, { response_limit_reached: true }]) {
    const expected = { resolution: "", ...(marker.response_limit_reached === true ? marker : {}) };
    expected.resolution = "x".repeat(byteLimit - envelopeBytes(expected));
    const captured = freeze({ ...expected, ...marker });
    const result = packIndependentCommunication(captured);
    assert.equal(bytes(result), byteLimit);
    assert.deepEqual(JSON.parse(result.content[0].text), expected);
    assert.throws(
      () => packIndependentCommunication({ ...captured, resolution: captured.resolution + "x" }),
      { code: "COMMUNICATION_REPLY_TOO_LARGE" },
    );
  }
});

test("an exact-fit roster keeps every field; overflow omits fields with the marker budgeted", () => {
  const captured = {
    agents: Array.from({ length: 16 }, (_, i) => ({
      agent: `otter${i}`,
      task: 1,
      status: "failed",
      outcome_reason: "execution_error",
      role: "worker",
      reasoning_difficulty: 3,
      label: "\0".repeat(79),
      error: i === 15 ? "x" : "\0".repeat(512),
    })),
  };
  // A NUL takes seven bytes across both JSON layers; pad the label to an exact fit.
  const padding = byteLimit - envelopeBytes(captured);
  captured.agents[0].label += "\0".repeat(Math.floor(padding / 7)) + "x".repeat(padding % 7);
  assert.equal(envelopeBytes(captured), byteLimit);
  const complete = packIndependentCommunication(freeze(captured));
  assert.equal(bytes(complete), byteLimit);
  assert.deepEqual(JSON.parse(complete.content[0].text), captured);

  const overflow = structuredClone(captured);
  overflow.agents[0].label += "x";
  assert.equal(envelopeBytes(overflow), byteLimit + 1);
  for (const input of [overflow, { ...captured, response_limit_reached: true }]) {
    const expected = structuredClone({ ...input, response_limit_reached: true });
    delete expected.agents[15].error;
    // Dropping only the small last error would fit without the marker, but not with it.
    assert(envelopeBytes({ agents: expected.agents }) <= byteLimit);
    assert(envelopeBytes(expected) > byteLimit);
    delete expected.agents[14].error;
    const result = packIndependentCommunication(freeze(input));
    assert(bytes(result) <= byteLimit);
    assert.deepEqual(JSON.parse(result.content[0].text), expected);
  }
});

test("independent roster uses deterministic whole-field omission without dropping queued controls", () => {
  const captured = {
    agents: Array.from({ length: 16 }, (_, i) => ({
      agent: `otter${i}`,
      task: 1,
      status: "queued",
      queued_for: i % 2 ? "provider_capacity" : "dependencies",
      error: "\0".repeat(20000),
      label: "fixture",
    })),
    released: ["badger"],
  };
  const before = structuredClone(captured);
  freeze(captured);
  const result = packIndependentCommunication(captured),
    reply = JSON.parse(result.content[0].text);
  assert(bytes(result) <= byteLimit);
  assert.equal(reply.response_limit_reached, true);
  assert.equal(reply.agents.length, 16);
  assert.deepEqual(reply.released, ["badger"]);
  for (const [index, row] of reply.agents.entries()) {
    for (const field of ["agent", "task", "status", "queued_for"])
      assert.equal(row[field], before.agents[index][field]);
    for (const field of ["error", "label"])
      if (Object.hasOwn(row, field))
        assert.deepEqual(
          row[field],
          before.agents[index][field],
          "metadata is whole or omitted, never clipped",
        );
  }
  assert.deepEqual(captured, before);
});

test("independent omission preserves field priority and removes later rows first", () => {
  const captured = {
    agents: [0, 1].map((i) => ({
      agent: `otter${i}`,
      task: 1,
      status: "completed",
      error: `diagnostic-${i}:` + "x".repeat(40000),
      label: `task ${i}`,
    })),
  };
  const reply = JSON.parse(packIndependentCommunication(captured).content[0].text);
  assert.deepEqual(reply.agents[0].error, captured.agents[0].error);
  assert.equal(reply.agents[1].error, undefined);
  for (const [i, row] of reply.agents.entries()) {
    assert.equal(row.label, captured.agents[i].label);
  }
  assert.equal(reply.response_limit_reached, true);
});

test("required independent lifecycle facts cannot be silently removed to fit", () => {
  const captured = freeze({
    agent: "otter",
    status: "cleanup_uncertain",
    required_control: "\0".repeat(16384),
  });
  const before = structuredClone(captured);
  assert.throws(() => packIndependentCommunication(captured), {
    code: "COMMUNICATION_REPLY_TOO_LARGE",
  });
  assert.deepEqual(captured, before);
});
