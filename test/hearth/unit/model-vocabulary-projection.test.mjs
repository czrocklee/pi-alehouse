import assert from "node:assert/strict";
import test from "node:test";
import { communicationEnvelopeBytes } from "../../../dist/packages/hearth/core/communication-envelope.js";
import { SessionUnavailableError } from "../../../dist/packages/hearth/core/ports.js";
import { errorReply, taskReply } from "../../../dist/packages/hearth/tools/replies.js";
import { fixture, until } from "../../support/controller-fixture.mjs";
import { code, create, send, toolsFor } from "../../support/owner-tools-fixture.mjs";

test("error projection keeps codes, parameters and caller path bytes unchanged", () => {
  // Codes and parameter keys pass through; path text is never rewritten.
  for (const [code, key] of [
    ["INVALID_PARAMETERS", "after.1"],
    ["AGENT_NOT_FOUND", "agent"],
    ["INVALID_CURSOR", "cursor"],
  ]) {
    const path = "src/agent/after.1/cursor/src";
    const diagnostic = "Do not rewrite this path: src/agent.";
    const details = Object.freeze({ key, requested: path, path, resolution: diagnostic });
    const projected = errorReply(Object.freeze({ code, details })).error;
    assert.equal(projected.code, code);
    assert.equal(projected.parameter, key);
    assert.equal(projected.path, path);
    assert.equal(projected.requested, path);
    assert.equal(projected.resolution, diagnostic);
  }
  assert.deepEqual(
    errorReply({ code: "FIXTURE", details: { reason: "diagnostic", resolution: "unchanged" } }),
    { error: { code: "FIXTURE", reason: "diagnostic", resolution: "unchanged" } },
    "nested error.reason is not the observation or task outcome namespace",
  );
});

test("defensive typed answer-error projection preserves the public answer field", () => {
  // Synthetic helper coverage: the raw schema rejects invalid model text first.
  const answer = errorReply({
    code: "INVALID_ANSWER",
    details: { key: "answer", resolution: "Answer this question." },
  }).error;
  assert.equal(answer.parameter, "answer");
  assert.equal(answer.resolution, "Answer this question.");
});

async function runningTools(t) {
  const f = await fixture(t);
  const { call } = toolsFor(f);
  await call("agent_spawn", create({ max_turns: 1 }));
  await until(() => f.ports[0]?.streaming);
  return { call, port: f.ports[0], reader: f.controller.reader, controller: f.controller };
}

async function readListStop(call) {
  const agent = "orca";
  return [
    (await call("agent_read", { agent })).tasks[0],
    (await call("agent_list", {})).agents[0],
    await call("agent_stop", { agent }),
  ];
}

async function quarantine(t, diagnostic) {
  const { call, port } = await runningTools(t);
  assert.equal((await call("agent_list", {})).agents[0].unavailable, undefined);
  t.mock.method(port, "canInput", () => {
    throw new SessionUnavailableError(diagnostic, "disconnected");
  });
  await assert.rejects(call("agent_send", send("orca")), code("AGENT_UNAVAILABLE"));
  return { call, port };
}

for (const [diagnostic, reason] of [
  ["readiness_failed", "readiness_failed"],
  ["owner_custom", "owner_custom"],
  ["agent_busy", "session_unavailable"],
  ["delegation_unavailable", "session_unavailable"],
  ["delegation_unavailable_custom", "delegation_unavailable_custom"],
  ["owner_closed", "session_unavailable"],
  ["owner_cleanup_uncertain", "session_unavailable"],
  ["owner_internal_error", "session_unavailable"],
  ["owner_parent_unavailable", "session_unavailable"],
  ["owner_lease_lost", "session_unavailable"],
])
  test(`read, list and stop report live quarantine with diagnostic ${diagnostic}`, async (t) => {
    const { call } = await quarantine(t, diagnostic);
    const rows = await readListStop(call);
    const peer = await call("agent_spawn", create({ agent: "peer" }), "spawn-peer");
    assert.equal(peer.action.agent, "peer");
    assert.deepEqual(
      rows.map(({ status, unavailable, unavailable_reason }) => [
        status,
        unavailable,
        unavailable_reason,
      ]),
      [
        ["running", true, reason],
        ["running", true, reason],
        ["stopping", true, reason],
      ],
    );
  });

for (const [diagnostic, reserved] of [
  ["delegation_unavailable_custom", "delegation_unavailable"],
  ["agent_busy_worker_cooling", "agent_busy"],
])
  test(`agent_read cannot shorten a local diagnostic into ${reserved}`, async (t) => {
    const { call, port } = await quarantine(t, diagnostic);
    const prefix = "\0".repeat(9000);
    const text = prefix + "x".repeat(3000);
    port.callbacks.output({ text, total_chars: text.length, truncated: false });
    const read = (max_chars) => call("agent_read", { agent: "orca", max_chars });

    const seed = await read(prefix.length);
    assert.equal(seed.tasks[0].unavailable_reason, diagnostic);
    assert.equal(seed.response_limit_reached, undefined);

    // Each extra x costs one byte. Size the complete reply and the misleading
    // prefix with its limit flag independently, regardless of packing strategy.
    const charsAtLimit = (reply) => prefix.length + (65536 - communicationEnvelopeBytes(reply));
    const exact = charsAtLimit(seed);
    const alias = charsAtLimit({
      ...seed,
      tasks: [{ ...seed.tasks[0], unavailable_reason: reserved }],
      response_limit_reached: true,
    });
    for (const count of [exact, exact + 1, alias]) {
      const reply = await read(count);
      const [row] = reply.tasks;
      assert(communicationEnvelopeBytes(reply) <= 65536);
      assert.equal(reply.reason, "snapshot");
      assert.equal(row.result, text.slice(0, count));
      assert.equal(row.result_truncated, true);
      assert.equal(row.unavailable, true);
      if (row.unavailable_reason === undefined) {
        assert.equal(reply.response_limit_reached, true);
      } else {
        assert(count <= exact);
        assert.equal(row.unavailable_reason, diagnostic);
        assert.equal(reply.response_limit_reached, undefined);
      }
    }
  });

test("read, list and stop retain a genuine Owner fault", async (t) => {
  const { call, controller } = await runningTools(t);
  controller.latchParentHistoryFailure(new Error("shared writer failed"));
  assert.equal(controller.reader.listAgents()[0].unavailable_reason, "owner_parent_unavailable");
  for (const row of await readListStop(call))
    assert.equal(row.unavailable_reason, "delegation_unavailable");
});

test("read, list and stop report a live soft budget only once the last turn must continue", async (t) => {
  const { call, port } = await runningTools(t);
  assert.equal((await call("agent_list", {})).agents[0].turn_budget_reached, undefined);
  port.callbacks.turnEnd(true);
  const rows = await readListStop(call);
  assert.deepEqual(
    rows.map(({ status, turn_budget_reached }) => [status, turn_budget_reached]),
    [
      ["running", true],
      ["running", true],
      ["stopping", true],
    ],
  );
});

test("the live budget flag invalidates a RunView even when the wrap-up reminder is refused", async (t) => {
  const { reader, port } = await runningTools(t);
  t.mock.method(port, "canInput", () => false);
  const before = reader.listAgents()[0];
  const revision = reader.presentationRevision;
  port.callbacks.turnEnd(true);
  const current = reader.listAgents()[0];
  assert.equal(Object.hasOwn(before, "limit_reached"), false);
  assert.equal(current.limit_reached, true);
  assert.equal(current.status, "running");
  assert(reader.presentationRevision > revision);
});

test("independent task replies share terminal causes and project user provenance without rewriting it", () => {
  const view = {
    name: "pine",
    task: 1,
    description: "Review local source",
    status: "failed",
    phase: "settled",
    execution_exited: true,
    resumable: true,
    stop_source: "user",
    outcome: { status: "failed", reason: "output_limit", limit_reached: false },
  };
  const row = taskReply(view, () => "pine");
  assert.equal(row.outcome_reason, "output_limit");
  assert.equal(row.stopped_by, "user");
  assert.equal(Object.hasOwn(row, "reason"), false);
  assert.equal(Object.hasOwn(row, "stop_source"), false);
  assert.equal(view.stop_source, "user");
  assert.equal(view.outcome.reason, "output_limit");
  const finishing = taskReply(
    { ...view, status: "running", phase: "finalizing", finalization_pending: true },
    () => "pine",
  );
  assert.equal(finishing.status, "finishing");
  assert.equal(finishing.outcome_reason, undefined);
  const unknown = taskReply(
    { ...view, outcome: { ...view.outcome, reason: "future-cause" } },
    () => "pine",
  );
  assert.equal(unknown.outcome_reason, "other");
});
