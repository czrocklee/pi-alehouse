import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  communicationEnvelopeBytes,
  retainedEnvelopeFixture,
} from "../../../dist/packages/hearth/core/communication-envelope.js";
import { packCommunication } from "../../../dist/packages/hearth/core/communication-packer.js";
import { agentRow, taskReply } from "../../../dist/packages/hearth/tools/replies.js";
import {
  deferred,
  ended,
  errorCode,
  fixture,
  task,
  tick,
  until,
} from "../../support/controller-fixture.mjs";

// Controlled Owner/SessionPort only: no provider IO,
// notification delivery, human acknowledgement or atomic stop guarantee.
const user = Object.freeze({ source: "user" });
const body = (result) => JSON.parse(result.content[0].text);
const read = async (publisher, run) =>
  body(
    await publisher.publishModelResult({ kind: "read", agent_id: run.agent_id }, { validate() {} }),
  );
function attributed(view) {
  assert.equal(view.stop_source, "user");
  if (view.outcome) assert.equal(view.outcome.stop_source, "user");
}
function unattributed(view) {
  assert.equal(Object.hasOwn(view, "stop_source"), false);
  if (view.outcome) assert.equal(Object.hasOwn(view.outcome, "stop_source"), false);
}

test("queued user Stop creates no session and exposes optional provenance in wait/read", async (t) => {
  const { controller: c, ports, events } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const active = await c.submit("active", task("active", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  const queued = await c.submit("queued", task("queued", { name: "orca" }));
  const result = c.stop(queued.run_id, user);
  assert.equal(result.result, "stop_requested");
  assert.equal(result.already_stopping, false);
  assert.equal(result.execution_exited, true);
  attributed(result.snapshot);
  await ended(c, queued);
  const view = c.view(queued.run_id);
  assert.equal(view.status, "stopped");
  assert.equal(view.stop_reason, "stop_requested");
  assert.equal(view.outcome.reason, undefined);
  attributed(view);
  assert.equal(view.history_ref, undefined);
  assert.equal(ports.length, 1);
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["submit", "submit", "stop"],
  );
  const waited = body(
    await publisher.publishModelResult(
      { kind: "wait", agent_ids: [queued.agent_id], wait_ms: 0 },
      { validate() {} },
    ),
  );
  assert.equal(waited.reason, "task_issue");
  assert.equal(waited.tasks[0].status, "stopped");
  assert.equal(waited.tasks[0].stopped_by, "user");
  assert.equal(c.runs.get(queued.run_id).finished_presented, true);
  assert.equal((await read(publisher, queued)).tasks[0].stopped_by, "user");
  unattributed(c.view(active.run_id));
});

test("running user Stop retains the live execution slot and first provenance across repeats", async (t) => {
  const { controller: c, ports, events } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const run = await c.submit("running", task("running", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  const queued = await c.submit("queued", task("queued", { name: "orca" }));
  const first = c.stop(run.run_id, user);
  assert.equal(first.result, "stop_requested");
  assert.equal(first.already_stopping, false);
  assert.equal(first.execution_exited, false);
  assert.equal(first.snapshot.status, "stopping");
  attributed(first.snapshot);
  for (const options of [undefined, user, user]) {
    const repeat = c.stop(run.run_id, options);
    assert.equal(repeat.already_stopping, true);
    attributed(repeat.snapshot);
  }
  await tick();
  assert.equal(ports[0].stopped, 1);
  assert.equal(c.stats().active, 1);
  assert.equal(c.view(queued.run_id).status, "queued");
  assert.equal(ports.length, 1);
  const projected = await read(publisher, run);
  assert.equal(projected.tasks[0].status, "stopping");
  assert.equal(projected.tasks[0].stopped_by, "user");
  ports[0].finish("partial", "aborted");
  await ended(c, run);
  assert.equal(c.view(run.run_id).status, "stopped");
  attributed(c.view(run.run_id));
  assert.equal(events.filter(({ kind }) => kind === "stop").length, 1);
  await until(() => ports[1]?.streaming);
  ports[1].finish("peer");
  await ended(c, queued);
});

for (const firstSource of [undefined, user])
  test(`context-change reentry cannot rewrite ${firstSource ? "user" : "model"} first-writer provenance`, async (t) => {
    let c,
      reentered = 0;
    const f = await fixture(t, {
      controller: {
        onContextChange(event) {
          if (event.kind !== "stop") return;
          reentered++;
          const view = c.view(event.run_id);
          assert.equal(view.stop_reason, "stop_requested");
          assert.equal(view.stop_source, firstSource?.source, "latched before the callback");
          const nested = c.stop(event.run_id, firstSource ? undefined : user);
          assert.equal(nested.already_stopping, true);
          assert.equal(nested.snapshot.stop_source, firstSource?.source);
        },
      },
    });
    c = f.controller;
    const run = await c.submit("reentry", task("reentry", { name: "otter" }));
    await until(() => f.ports[0]?.streaming);
    c.stop(run.run_id, firstSource);
    c.stop(run.run_id, user);
    f.ports[0].finish("partial", "aborted");
    await ended(c, run);
    assert.equal(reentered, 1);
    assert.equal(c.view(run.run_id).status, "stopped");
    assert.deepEqual(
      c.view(run.run_id).cleanup_errors,
      [],
      "callback assertions must not be swallowed as context-change faults",
    );
    if (firstSource) attributed(c.view(run.run_id));
    else unattributed(c.view(run.run_id));
  });

test("an earlier turn-limit stop wins over user Stop without attribution", async (t) => {
  const reason = "hard_budget";
  const { controller: c, ports } = await fixture(t, { controller: { grace_turns: 0 } });
  const run = await c.submit(reason, task(reason, { name: "otter", max_turns: 1 }));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.turnStart();
  await until(() => c.view(run.run_id).stop_reason === reason);
  const result = c.stop(run.run_id, user);
  assert.equal(result.already_stopping, true);
  assert.equal(result.stop_reason, reason);
  unattributed(result.snapshot);
  ports[0].finish("partial", "aborted");
  await ended(c, run);
  assert.equal(c.view(run.run_id).status, "failed");
  unattributed(c.view(run.run_id));
  assert.equal(c.view(run.run_id).outcome.reason, "turn_limit");
});

test("user Stop before a later turn-limit callback keeps stop_requested and its attribution", async (t) => {
  const { controller: c, ports } = await fixture(t, { controller: { grace_turns: 0 } });
  const run = await c.submit("user-first", task("user-first", { name: "otter", max_turns: 1 }));
  await until(() => ports[0]?.streaming);
  c.stop(run.run_id, user);
  ports[0].callbacks.turnStart();
  ports[0].finish("partial", "aborted");
  await ended(c, run);
  assert.equal(c.view(run.run_id).stop_reason, "stop_requested");
  attributed(c.view(run.run_id));
});

for (const status of ["completed", "needs_input", "failed", "stopped"])
  test(`terminal ${status} cannot acquire user provenance`, async (t) => {
    const { controller: c, ports, events } = await fixture(t);
    const run = await c.submit(status, task(status, { name: "otter" }));
    await until(() => ports[0]?.streaming);
    if (status === "needs_input") ports[0].callbacks.question("Which path?");
    if (status === "stopped") c.stop(run.run_id);
    ports[0].finish(
      "final",
      status === "failed" ? "error" : status === "stopped" ? "aborted" : "success",
    );
    await ended(c, run);
    const before = c.view(run.run_id),
      eventCount = events.length;
    assert.equal(before.status, status);
    const result = c.stop(run.run_id, user);
    assert.equal(result.result, "already_terminal");
    unattributed(result.snapshot);
    assert.deepEqual(result.snapshot.outcome, before.outcome);
    assert.equal(events.length, eventCount);
  });

test("execution exit before END completion cannot acquire late user provenance", async (t) => {
  const hold = deferred(),
    entered = deferred();
  const { controller: c, ports } = await fixture(t, {
    beforeShutdown: () => hold.resolve(),
    history: async (point) => {
      if (point === "finish") {
        entered.resolve();
        await hold.promise;
      }
    },
  });
  const run = await c.submit("exited", task("exited", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  ports[0].finish("already done");
  await entered.promise;
  const result = c.stop(run.run_id, user);
  assert.equal(result.result, "already_exited");
  assert.equal(result.finalization_pending, true);
  unattributed(result.snapshot);
  hold.resolve();
  await ended(c, run);
  assert.equal(c.view(run.run_id).status, "completed");
  unattributed(c.view(run.run_id));
});

test("finalization failure preserves user attribution alongside the existing failure reason", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("poison", task("poison", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  c.stop(run.run_id, user);
  ports[0].calls[0].done.resolve({
    kind: "success",
    get output() {
      throw new Error("fixture unreadable output");
    },
  });
  await ended(c, run);
  const view = c.view(run.run_id);
  assert.equal(view.status, "stopped");
  assert.equal(view.outcome.reason, "finalization_failed");
  attributed(view);
  assert.equal(view.stop_reason, "stop_requested");
  assert.equal(c.stats().reserved_output_chars, 0);
});

test("context callback and END failure do not erase accepted user provenance", async (t) => {
  let recorded,
    writes = 0;
  const { controller: c, ports } = await fixture(t, {
    controller: {
      onContextChange(event) {
        if (event.kind === "stop") throw new Error("fixture context change failed");
      },
    },
    history(point, outcome) {
      if (point === "finish") {
        writes++;
        recorded = structuredClone(outcome);
        throw new Error("fixture END failed");
      }
    },
  });
  const run = await c.submit("failed-callback", task("failed-callback", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  c.stop(run.run_id, user);
  ports[0].finish("partial", "aborted");
  await ended(c, run);
  const view = c.view(run.run_id);
  attributed(view);
  assert.equal(view.status, "stopped");
  assert.equal(recorded.stop_source, "user");
  assert.match(view.history_error, /fixture END failed/);
  assert.equal(writes, 1);
  assert(view.cleanup_errors.some((entry) => /fixture context change failed/.test(entry)));
});

test("invalid host-origin options fail without a stop, getter invocation, callbacks or queued work", async (t) => {
  const { controller: c, ports, events } = await fixture(t);
  const run = await c.submit("invalid-options", task("invalid-options", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  let getters = 0;
  const invalid = [
    null,
    false,
    "user",
    [],
    {},
    { source: "model" },
    { source: undefined },
    { source: "user", extra: true },
    { source: "user", [Symbol("extra")]: true },
    Object.create({ source: "user" }),
    {
      get source() {
        getters++;
        return "user";
      },
    },
  ];
  const before = structuredClone(c.runs.get(run.run_id).record),
    eventCount = events.length;
  for (const options of invalid)
    assert.throws(() => c.stop(run.run_id, options), errorCode("INVALID_STOP_OPTIONS"));
  await tick();
  assert.deepEqual(c.runs.get(run.run_id).record, before);
  assert.equal(events.length, eventCount);
  assert.equal(ports[0].stopped, 0);
  assert.equal(getters, 0);
  assert.equal(c.stats().active, 1);
  assert.throws(() => c.stop(randomUUID(), user), errorCode("RUN_NOT_FOUND"));
  unattributed(c.view(run.run_id));
});

test("option reflection cannot hide reentrant effects even when its proxy swallows the guard error", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("proxy-options", task("proxy-options", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  let trapped = 0;
  const options = new Proxy(user, {
    ownKeys(target) {
      trapped++;
      try {
        c.stop(run.run_id);
      } catch (error) {
        assert.equal(error.code, "OBSERVATION_REENTRANCY");
      }
      return Reflect.ownKeys(target);
    },
  });
  assert.throws(() => c.stop(run.run_id, options), errorCode("OBSERVATION_REENTRANCY"));
  await tick();
  assert.equal(trapped, 1);
  assert.equal(ports[0].stopped, 0);
  assert.equal(c.view(run.run_id).status, "running");
  unattributed(c.view(run.run_id));
});

test("Off still accepts explicit user Stop, while default shutdown stays unattributed", async (t) => {
  let enabled = true;
  const { controller: c, ports } = await fixture(t, {
    controller: { admission: () => ({ enabled, revision: enabled ? 1 : 2 }) },
  });
  const publisher = c.bindModelCommunication();
  const run = await c.submit("off", task("off", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  const queued = await c.submit("shutdown", task("shutdown", { name: "orca" }));
  enabled = false;
  c.stop(run.run_id, user);
  const projected = await read(publisher, run);
  assert.match(projected.delegation_off, /^Delegation is off: do the work yourself/);
  assert.equal(projected.tasks[0].stopped_by, "user");
  ports[0].finish("partial", "aborted");
  assert.equal((await c.shutdown(3000)).closed, true);
  attributed(c.view(run.run_id));
  unattributed(c.view(queued.run_id));
  assert.equal(c.view(queued.run_id).stop_reason, "stop_requested");
});

test("list/stop projection and an original finished reminder retain user origin after Agent reuse", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const original = await c.submit("original", task("original", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  c.stop(original.run_id, user);
  assert.equal(taskReply(c.view(original.run_id), () => "otter").stopped_by, "user");
  ports[0].finish("partial", "aborted");
  await ended(c, original);
  const roster = c.listAgents()[0];
  assert.equal(agentRow(roster, () => "otter").stopped_by, "user");
  const next = await c.submit("next", { resume: original.agent_id, prompt: "next" });
  await until(() => ports[0].calls.length === 2);
  const projected = await read(publisher, next);
  assert.equal(projected.tasks[0].task, 2);
  assert.equal(projected.tasks[0].stopped_by, undefined);
  assert.equal(projected.also_finished[0].task, 1);
  assert.equal(projected.also_finished[0].stopped_by, "user");
  assert.equal(c.runs.get(original.run_id).finished_presented, true);
  ports[0].finish("next result");
  await ended(c, next);
  unattributed(c.view(next.run_id));
  assert.equal(taskReply(c.view(next.run_id), () => "otter").stopped_by, undefined);
});

const snapshot = (rest = {}) => ({
  reason: "snapshot",
  tasks: [],
  updates: [],
  finished: [],
  ...rest,
});
const row = (agent = "otter", status = "stopped") => ({ agent, task: 1, status });
const stableWindow = {
  text: "",
  offset: Number.MAX_SAFE_INTEGER - 1000,
  retained_chars: Number.MAX_SAFE_INTEGER,
  total_chars: Number.MAX_SAFE_INTEGER,
  cursor: { owner: "owner", generation: "generation", run: "run", version: "version" },
};
function saturated() {
  const controls = {
    has_question: true,
    turn_budget_reached: true,
    unavailable: true,
    question_truncated: true,
    result_truncated: true,
  };
  const tasks = Array.from({ length: 16 }, (_, index) => ({
    row: {
      ...row(
        `a${String(index).padStart(2, "0")}${"x".repeat(21)}`,
        index === 15 ? "running" : "stopped",
      ),
      task: Number.MAX_SAFE_INTEGER,
      ...controls,
    },
    settled: index !== 15,
    question_id: `q_${index.toString(16).padStart(32, "0")}`,
    ...(index === 15
      ? {}
      : { result: { ...stableWindow, cursor: { ...stableWindow.cursor, run: `run-${index}` } } }),
  }));
  tasks[0].question = "q";
  const input = snapshot({
    reason: "update",
    tasks,
    delegation_off: true,
    action: {
      type: "agent_send",
      agent: tasks[0].row.agent,
      task: Number.MAX_SAFE_INTEGER,
      delivery: "refused_unread_updates",
    },
    updates: [
      {
        agent: tasks[0].row.agent,
        task: Number.MAX_SAFE_INTEGER,
        label: "\0".repeat(120),
        message: "\0".repeat(8192),
        source: "host",
      },
    ],
    finished: [{ row: { ...tasks[0].row }, task_index: 0 }],
  });
  const seed = packCommunication(input),
    remaining =
      65536 - communicationEnvelopeBytes({ ...seed.envelope, response_limit_reached: true });
  assert(remaining > 0 && remaining < 8192);
  tasks[0].question += "q".repeat(remaining);
  const packed = packCommunication(input);
  assert.equal(packed.envelope.tasks[0].question, tasks[0].question);
  assert.equal(packed.envelope.response_limit_reached, undefined);
  assert.equal(
    communicationEnvelopeBytes({ ...packed.envelope, response_limit_reached: true }),
    65536,
  );
  return { input, packed };
}

test("provenance is optional bounded task/finished metadata, never a new thin control", () => {
  const input = snapshot({
    tasks: [{ row: row(), settled: true, stop_source: "user" }],
    finished: [
      { row: row(), task_index: 0, stop_source: "user" },
      { row: row("orca"), stop_source: "user" },
    ],
  });
  const packed = packCommunication(input);
  // The raw capture keeps stop_source; the public rows carry only the
  // fixed stopped_by wording.
  assert.equal(packed.envelope.tasks[0].stopped_by, "user");
  assert.equal(Object.hasOwn(packed.envelope.tasks[0], "stop_source"), false);
  assert.equal(packed.envelope.also_finished[0].stopped_by, "user");
  assert.equal(Object.hasOwn(packed.envelope.also_finished[0], "stop_source"), false);
  assert.deepEqual(packed.references.finished, [0, 1]);
  const retained = retainedEnvelopeFixture("\0".repeat(8192), true, true);
  assert(
    !JSON.stringify(retained).includes("stopped_by"),
    "the retained shape reserves task controls, outcome reasons and cursors, not user provenance",
  );
  assert(communicationEnvelopeBytes(retained) <= 65536);
  const absent = snapshot({ tasks: [{ row: row(), settled: true }] });
  const explicitUndefined = structuredClone(absent);
  explicitUndefined.tasks[0].stop_source = undefined;
  assert.equal(
    packCommunication(explicitUndefined).result.content[0].text,
    packCommunication(absent).result.content[0].text,
    "absent provenance preserves serialized bytes",
  );
  for (const value of [null, false, true, 42, {}, [], "", "model", "user "]) {
    for (const malformed of [
      snapshot({ tasks: [{ row: row(), settled: true, stop_source: value }] }),
      snapshot({ finished: [{ row: row(), stop_source: value }] }),
    ]) {
      assert.throws(
        () => packCommunication(malformed),
        errorCode("INVALID_COMMUNICATION_SNAPSHOT"),
      );
    }
  }
  assert.throws(
    () =>
      packCommunication(
        snapshot({ tasks: [{ row: { ...row(), stop_source: "user" }, settled: true }] }),
      ),
    errorCode("INVALID_COMMUNICATION_SNAPSHOT"),
  );
});

test("user provenance is attempted before result bodies and spends no text units", () => {
  const text = "x".repeat(20000),
    first = row("otter", "completed"),
    second = row("orca");
  const input = snapshot({
    tasks: [
      {
        row: first,
        settled: true,
        result: {
          ...stableWindow,
          text,
          offset: 0,
          retained_chars: text.length,
          total_chars: text.length,
        },
      },
      { row: second, settled: true, stop_source: "user" },
    ],
    finished: [{ row: second, task_index: 1, stop_source: "user" }],
  });
  const packed = packCommunication(input);
  assert.equal(packed.envelope.tasks[0].result.length, 16384);
  assert.equal(packed.envelope.tasks[0].next_cursor.length, 37);
  assert.equal(packed.envelope.tasks[1].stopped_by, "user");
  assert.equal(packed.envelope.response_limit_reached, true);
  assert.deepEqual(packed.references.finished, [0]);
});

test("task provenance yields whole at exact byte saturation without changing controls, cursors or commit references", () => {
  const { input, packed: baseline } = saturated();
  for (const entry of input.tasks) entry.stop_source = "user";
  input.finished[0].stop_source = "user";
  const packed = packCommunication(input);
  assert.equal(packed.envelope.response_limit_reached, true);
  assert.equal(communicationEnvelopeBytes(packed.envelope), 65536);
  assert.deepEqual(packed.envelope.tasks, baseline.envelope.tasks);
  assert.deepEqual(packed.envelope.updates, input.updates);
  assert.equal(Object.hasOwn(packed.envelope, "pending"), false);
  assert.equal(Object.hasOwn(baseline.envelope, "pending"), false);
  assert.deepEqual(packed.references, baseline.references);
  assert.deepEqual(packed.references, { finished: [0] });
  for (const entry of input.tasks) delete entry.stop_source;
  input.tasks[0].stop_source = "user";
  const withSource = {
    ...baseline.envelope,
    response_limit_reached: true,
    tasks: baseline.envelope.tasks.map((entry, index) =>
      index === 0 ? { ...entry, stopped_by: "user" } : entry,
    ),
  };
  const cost = communicationEnvelopeBytes(withSource) - 65536;
  input.tasks[0].question = input.tasks[0].question.slice(0, -cost);
  assert.equal(
    packCommunication(input).envelope.tasks[0].stopped_by,
    "user",
    "whole field fits at the byte boundary",
  );
  input.tasks[0].question += "q";
  assert.equal(
    packCommunication(input).envelope.tasks[0].stopped_by,
    undefined,
    "one byte less room omits the whole field",
  );
});

test("a finished row still presents its original Run when only its provenance cannot fit", () => {
  const { input, packed: baseline } = saturated(),
    extra = row("orca");
  const withThin = { ...baseline.envelope, response_limit_reached: true, also_finished: [extra] };
  const cost = communicationEnvelopeBytes(withThin) - 65536;
  assert(cost > 0);
  input.tasks[0].question = input.tasks[0].question.slice(0, -cost);
  input.finished.push({ row: extra, stop_source: "user" });
  const packed = packCommunication(input);
  assert.deepEqual(packed.envelope.also_finished, [extra]);
  assert.equal(packed.envelope.response_limit_reached, true);
  assert.equal(communicationEnvelopeBytes(packed.envelope), 65536);
  assert.deepEqual(packed.envelope.updates, input.updates);
  assert.deepEqual(packed.references, { finished: [0, 1] });
  assert.equal(
    Object.hasOwn(packed.envelope, "also_finished_pending"),
    false,
    "metadata omission is not a persistent retry/ACK obligation",
  );
});
