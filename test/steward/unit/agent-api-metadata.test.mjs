// Real core/tools/packer/commit with controlled ports, no provider or checkout.
import assert from "node:assert/strict";
import test from "node:test";
import { createStewardOwnerTools, fixtureRoles } from "../../support/owner-tools-fixture.mjs";
import {
  communicationEnvelopeBytes,
  NEXT_WAIT_REMINDER,
} from "../../../dist/packages/hearth/core/communication-envelope.js";
import { SessionInitializationError } from "../../../dist/packages/hearth/core/ports.js";
import { ended, fixture, task, until } from "../../support/controller-fixture.mjs";

const model = { provider: "fixture", id: "controlled" };
function toolsFor(f) {
  const manager = { getSessionId: () => f.owner_id },
    registry = { getAll: () => [model] };
  const ctx = {
    sessionManager: manager,
    modelRegistry: registry,
    cwd: "/tmp",
    thinkingLevel: "off",
  };
  const tools = createStewardOwnerTools({
    controller: f.controller,
    context: ctx,
    roles: fixtureRoles(),
  });
  let id = 0;
  const tool = (name) => tools.find((item) => item.name === name);
  return {
    tool,
    call: async (name, args) =>
      JSON.parse(
        (await tool(name).execute(`lean-${++id}`, args, undefined, undefined, ctx)).content[0].text,
      ),
  };
}
const spawn = (rest = {}) => ({
  agent: "pine",
  role: "worker",
  reasoning_difficulty: 1,
  prompt: "Inspect",
  label: "Inspect first",
  ...rest,
});
const errorCode = (expected) => (error) => JSON.parse(error.message).error.code === expected;
const read = async (publisher, run, rest = {}) =>
  JSON.parse(
    (
      await publisher.publishModelResult(
        { kind: "read", agent_id: run.agent_id, ...rest },
        { validate() {} },
      )
    ).content[0].text,
  );
test("lifecycle retains the original cwd, lean replies and historical task reads", async (t) => {
  const f = await fixture(t),
    { call, tool } = toolsFor(f);
  const first = await call("agent_spawn", spawn());
  assert.deepEqual(first, {
    action: { type: "agent_spawn", agent: "pine", task: 1 },
    reason: "not_waited",
    next: NEXT_WAIT_REMINDER,
    tasks: [{ agent: "pine", task: 1, status: "running", label: "Inspect first" }],
  });
  await until(() => f.ports[0]?.streaming);
  const firstView = f.controller.view(f.controller.findAgent("pine").run_id);
  assert.equal(firstView.spec.cwd, "/tmp");
  f.ports[0].finish("SHORT_A");
  await ended(f.controller, firstView);
  assert.deepEqual(await call("agent_read", { agent: "pine" }), {
    reason: "snapshot",
    tasks: [
      { agent: "pine", task: 1, status: "completed", label: "Inspect first", result: "SHORT_A" },
    ],
  });
  const follow = {
    agent: "pine",
    continues: "UNIQUE_REUSE_REASON",
    prompt: "Follow up",
    label: "Second inspection",
  };
  const { continues: _reason, ...missing } = follow;
  assert.throws(() => tool("agent_run").prepareArguments(missing), errorCode("INVALID_PARAMETERS"));
  await call("agent_run", follow);
  await until(() => f.ports[0].calls.length === 2 && f.ports[0].streaming);
  assert.equal(f.ports.length, 1);
  assert.equal(f.ports[0].calls[1].prompt, "Follow up", "reuse reason stays parent-side");
  const current = f.controller.view(f.controller.findAgent("pine").run_id);
  assert.equal(current.spec.cwd, "/tmp");
  f.ports[0].finish("SHORT_B");
  await ended(f.controller, current);
  assert.equal((await call("agent_read", { agent: "pine" })).tasks[0].result, "SHORT_B");
  const old = await call("agent_read", { agent: "pine", task: 1 });
  assert.equal(old.tasks[0].result, "SHORT_A");
  assert.equal(old.tasks[0].label, "Inspect first");
  assert.deepEqual(await call("agent_kill", { agent: "pine" }), {
    agent: "pine",
    agent_status: "released",
    label: "Second inspection",
  });
  const retained = (await call("agent_read", { agent: "pine", task: 1 })).tasks[0];
  assert.equal(retained.result, "SHORT_A");
  for (const task of [0, -1, 1.5, NaN, Infinity, "1", Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => tool("agent_read").prepareArguments({ agent: "pine", task }),
      errorCode("INVALID_PARAMETERS"),
    );
    await assert.rejects(
      call("agent_read", { agent: "pine", task }),
      errorCode("INVALID_PARAMETERS"),
    );
  }
  assert.throws(
    () => tool("agent_read").prepareArguments({ agent: "pine", task: 1, cursor: "x" }),
    errorCode("INVALID_PARAMETERS"),
  );
  await assert.rejects(
    call("agent_read", { agent: "pine", task: Number.MAX_SAFE_INTEGER }),
    errorCode("TASK_NOT_FOUND"),
  );
});

test("unknown read options and foreign cursors cannot consume communication", async (t) => {
  let enabled = true;
  const f = await fixture(t, { controller: { admission: () => ({ enabled, revision: 0 }) } });
  const publisher = f.controller.bindModelCommunication();
  const run = await f.controller.submit("question", task("Inspect", { name: "pine" }));
  await until(() => f.ports[0]?.streaming);
  const port = f.ports[0];
  port.callbacks.question("\0".repeat(8192));
  for (let n = 0; n < 16; n++) port.callbacks.update("\0".repeat(8192));
  port.finish("done");
  await ended(f.controller, run);
  enabled = false;
  const { call, tool } = toolsFor(f);
  for (const detail of ["full", "summary"]) {
    assert.throws(
      () => tool("agent_read").prepareArguments({ agent: "pine", detail }),
      errorCode("INVALID_PARAMETERS"),
    );
    await assert.rejects(
      call("agent_read", { agent: "pine", detail }),
      errorCode("INVALID_PARAMETERS"),
    );
  }
  await assert.rejects(
    call("agent_read", { agent: "pine", cursor: `m1_${"A".repeat(22)}.${"0".repeat(11)}` }),
    errorCode("INVALID_CURSOR"),
  );
  // A successful read would present the completion even when no update fits.
  assert.equal(f.controller.view(run.run_id).pending_updates, 16);
  assert.equal(f.controller.runs.get(run.run_id).finished_presented, false);
  const normal = await read(publisher, run, { max_chars: 1 });
  assert.equal(f.controller.runs.get(run.run_id).finished_presented, true);
  assert.equal(normal.response_limit_reached, true);
  assert.match(normal.delegation_off, /^Delegation is off: do the work yourself/);
  assert.equal(normal.updates_pending, 16);
  assert(communicationEnvelopeBytes(normal) <= 65536);
  for (const detail of ["full", "summary"])
    assert.deepEqual(await read(publisher, run, { detail, max_chars: 1 }), normal);
  assert.equal(f.controller.stats().internal_error, undefined);
});

test("typed initialization cleanup uncertainty stays strict", async (t) => {
  const failure = Object.freeze(
    new SessionInitializationError(new Error("x".repeat(4000)), new Error("cleanup unconfirmed")),
  );
  const f = await fixture(t, {
    cleanupUncertainExpected: true,
    controller: {
      createSession: async () => {
        throw failure;
      },
    },
  });
  const publisher = f.controller.bindModelCommunication();
  const run = await f.controller.submit("failed", task("Failure", { name: "pine" }));
  await ended(f.controller, run);
  assert.equal(f.controller.stats().cleanup_uncertain, true);
  const row = (await read(publisher, run)).tasks[0];
  assert(row.error.length <= 512);
  await assert.rejects(
    f.controller.submit("blocked", task("Never start", { name: "oak" })),
    (error) => {
      assert.equal(error.code, "OWNER_CLEANUP_UNCERTAIN");
      assert.match(error.details.resolution, /no retry or force release/);
      return true;
    },
  );
  assert.equal((await f.controller.shutdown(10)).closed, false);
});

test("large rosters stay bounded without consuming finished facts", async (t) => {
  const f = await fixture(t, { controller: { concurrency: 16, resident_limit: 16 } }),
    { call } = toolsFor(f);
  // Existing core/history labels retain their 120-unit packing bound; new
  // model-tool labels are capped at 72 units.
  for (let n = 0; n < 16; n++)
    await f.controller.submit(
      `historical-${n}`,
      task("Inspect", { name: `pine${n}`, description: "\0".repeat(120) }),
    );
  await until(() => f.ports.length === 16 && f.ports.every((port) => port.streaming));
  for (const port of f.ports) {
    port.callbacks.runtime({
      activity: "generating",
      context: { tokens: 50000, context_window: 100000 },
    });
    port.finish("", "error", "\0".repeat(2048));
  }
  for (const view of f.controller.listAgents()) await ended(f.controller, view);
  const roster = await call("agent_list", {});
  assert(communicationEnvelopeBytes(roster) <= 65536);
  assert.equal(roster.response_limit_reached, true);
  assert.equal(roster.agents.length, 16);
  for (const row of roster.agents) {
    assert.equal(row.status, "failed");
  }
  for (const view of f.controller.listAgents())
    assert.deepEqual(view.runtime.context, { tokens: 50000, context_window: 100000 });
  const first = await call("agent_wait", {});
  const second = await call("agent_wait", {});
  assert.equal(first.reason, "nothing_pending");
  assert.deepEqual(first.tasks, []);
  assert.equal(first.also_finished_pending, 8);
  assert.equal(second.also_finished_pending, undefined);
  assert.deepEqual(
    [...first.also_finished, ...second.also_finished].map((row) => row.agent).sort(),
    Array.from({ length: 16 }, (_, n) => `pine${n}`).sort(),
  );
  assert.equal((await call("agent_wait", {})).also_finished, undefined);
});

test("closed-owner guidance is on demand and inspection remains available", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f);
  assert.equal((await f.controller.shutdown()).closed, true);
  await assert.rejects(call("agent_spawn", spawn()), (error) => {
    const value = JSON.parse(error.message).error;
    assert.equal(value.code, "OWNER_CLOSED");
    assert.match(value.resolution, /fresh Pi session.*confirmed closure/);
    return true;
  });
  assert.deepEqual(await call("agent_list", {}), { agents: [] });
});
