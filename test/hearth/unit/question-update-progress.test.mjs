import assert from "node:assert/strict";
import test from "node:test";
import { fixture, until } from "../../support/controller-fixture.mjs";
import { create, settle, toolsFor, viewOf } from "../../support/owner-tools-fixture.mjs";

test("wait drains whole FIFO heads; read recovers the full question while a head is pending", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f),
    agent = "orca",
    question = "\0".repeat(8192),
    messages = ["\ud800".repeat(8192), "\udfff".repeat(8192)];
  await call("agent_spawn", create({ agent }));
  await until(() => f.ports[0]?.streaming);
  const port = f.ports[0];
  for (const message of messages) port.callbacks.update(message);
  port.callbacks.question(question);
  port.finish("Waiting for an answer");
  await settle(f, agent);
  const token = viewOf(f, agent).question_id;
  assert.match(token, /^q_[0-9a-f]{32}$/);

  for (const [index, message] of messages.entries()) {
    const read = await call("agent_read", { agent, task: 1 });
    assert.equal(read.reason, "snapshot");
    assert.equal(read.tasks[0].question_id, token);
    assert.equal(read.tasks[0].question, question);
    assert.equal(read.tasks[0].question_truncated, undefined);
    assert.equal(read.updates, undefined);
    assert.equal(read.updates_pending, messages.length - index);

    // The wait selects question, not update; the token need not be answered to drain.
    const reply = await call("agent_wait", { timeout_sec: 0 });
    assert.equal(reply.reason, "question");
    assert.equal(reply.updates?.length, 1);
    assert(reply.updates[0].message === message, "expected the exact FIFO head");
    assert.equal(reply.updates_pending, index === 0 ? 1 : undefined);
    assert.equal(viewOf(f, agent).pending_updates, 1 - index);
    const [row] = reply.tasks;
    assert.equal(row.status, "needs_input");
    assert.equal(row.question_id, token);
    assert.equal(row.question_truncated, true);
    assert(row.question.length < question.length);
    assert.equal(row.question, question.slice(0, row.question.length));
    assert.equal(reply.response_limit_reached, true);
  }
});
