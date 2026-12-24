import assert from "node:assert/strict";
import test from "node:test";
import {
  OwnerController,
  softBudgetMessage,
} from "../../../dist/packages/hearth/core/owner-controller.js";
import {
  ParentHistoryError,
  SessionInitializationError,
} from "../../../dist/packages/hearth/core/ports.js";
import { USAGE_COMPONENTS } from "../../../dist/packages/hearth/core/usage-ledger.js";
import { agentRow, taskReply } from "../../../dist/packages/hearth/tools/replies.js";
import {
  FakePort,
  deferred,
  ended,
  errorCode,
  fixture,
  task,
  until,
} from "../../support/controller-fixture.mjs";

// A port is an interface anyone may implement, so every shape here has to land
// somewhere honest: a real figure kept, a bad one treated as unknown rather
// than zero, and a ledger naming no model treated as nothing to attribute.
const shapes = [
  [
    { byModel: { "p/m": { input: 2 } } },
    {
      total: { input: 2, output: 0, cache_read: 0, cache_write: 0, cost: 0 },
      partial: ["output", "cache_read", "cache_write", "cost"],
      byModel: { "p/m": { input: 2, output: 0, cache_read: 0, cache_write: 0, cost: 0 } },
    },
  ],
  [
    {
      byModel: { "p/m": { input: Number.NaN, output: -1, cache_read: 0, cache_write: 0, cost: 0 } },
    },
    {
      total: { input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0 },
      partial: ["input", "output"],
      byModel: { "p/m": { input: 0, output: 0, cache_read: 0, cache_write: 0, cost: 0 } },
    },
  ],
  // A bare Usage from a port written against the old contract names no model.
  [{ input: 2, output: 1, cache_read: 0, cache_write: 0, cost: 1 }, undefined],
  [{ byModel: {} }, undefined],
  [{ byModel: [] }, undefined],
  [{ byModel: { "p/m": null } }, undefined],
  [null, undefined],
];
for (const [usage, expected] of shapes) {
  test(`partial/invalid usage is unknown, not a permanent owner error: ${JSON.stringify(usage)}`, async (t) => {
    const { controller: c, ports } = await fixture(t);
    const a = await c.submit("a", task("a"));
    await until(() => ports[0]?.streaming);
    ports[0].calls[0].done.resolve({
      kind: "success",
      output: { text: "answer", total_chars: 6, truncated: false },
      usage,
    });
    const result = await ended(c, a);
    assert.equal(result.snapshots[0].status, "completed");
    assert.equal(result.snapshots[0].owner_blocked, false);
    assert.equal(Object.hasOwn(result.snapshots[0], "durable"), false);
    // Cost is unknown here for the same reason the counts are: nothing reported it.
    assert.deepEqual(result.snapshots[0].usage, expected);
    const b = await c.submit("b", { resume: a.agent_id, prompt: "b" });
    await until(() => ports[0].calls.length === 2);
    ports[0].finish("b");
    await ended(c, b);
    assert.equal((await c.shutdown()).closed, true);
  });
}

test("throwing final facts kind settles failed, disposes the port and permits Owner closure", async (t) => {
  const {
    controller: c,
    ports,
    owner,
  } = await fixture(t, {
    family: "plain",
    controller: { output_chars: 32 },
  });
  const run = await c.submit("unreadable-kind", task("unreadable final facts"));
  await until(() => ports[0]?.streaming);
  const [port] = ports;
  const text = "observed prefix";
  const output = { text, total_chars: text.length, truncated: false };
  port.callbacks.output(output);
  assert.equal(c.stats().reserved_output_chars, 32);
  let reads = 0;
  port.calls[0].done.resolve({
    get kind() {
      reads++;
      throw new Error("synthetic final kind unreadable");
    },
    output,
  });

  const {
    snapshots: [view],
    results: [result],
  } = await ended(c, run);
  assert.equal(reads, 1, "recovery must not reread the throwing getter");
  assert.equal(view.execution_exited, true);
  assert.equal(view.phase, "settled");
  assert.equal(view.status, "failed");
  assert.equal(view.outcome.reason, "finalization_failed");
  assert.match(view.outcome.error, /synthetic final kind unreadable/);
  assert.equal(view.unavailable_reason, "finalization_failed");
  assert.equal(view.resumable, false);
  assert.equal(view.resident, false);
  assert.equal(port.disposed, 1);
  assert.equal(result.text, output.text);
  const stats = c.stats();
  assert.equal(stats.reserved_output_chars, 0);
  assert.equal(stats.retained_output_chars, output.text.length);
  assert.equal(stats.active, 0);
  assert.equal(stats.finalizing, 0);
  assert.equal(stats.cleanup_uncertain, false);
  owner.assertHeld();
  assert.equal((await c.shutdown()).closed, true);
  assert.throws(() => owner.assertHeld(), /OWNER_LEASE_CLOSED/);
});

const inputExitCases = [
  {
    name: "missing acknowledgement",
    status: "failed",
    reason: "input_not_observed",
    unavailable: "input_not_observed",
  },
  {
    name: "missing acknowledgement with question and late cleanup error",
    question: "Which branch?",
    clearFails: true,
    status: "failed",
    reason: "input_not_observed",
    unavailable: "input_not_observed",
  },
  { name: "acknowledged success", ack: true, status: "completed" },
  { name: "acknowledged question", ack: true, question: "Which branch?", status: "needs_input" },
  {
    name: "acknowledged success with late cleanup error",
    ack: true,
    clearFails: true,
    status: "completed",
    unavailable: "input_cleanup_uncertain",
  },
  {
    name: "accepted stop without acknowledgement",
    userStop: true,
    status: "stopped",
    unavailable: "input_not_observed",
  },
];

for (const {
  name,
  ack,
  question,
  clearFails,
  userStop,
  status,
  reason,
  unavailable,
} of inputExitCases)
  test(`input witness fixes the outcome before finalization drains: ${name}`, async (t) => {
    const port = new FakePort(),
      runPort = port.run.bind(port),
      steerPort = port.steer.bind(port),
      clearInputs = port.clearInputs.bind(port);
    let acknowledgeInput,
      steering = false,
      clears = 0;
    port.run = (prompt, callbacks, identity) => {
      acknowledgeInput = callbacks.inputEntered;
      return runPort(prompt, { ...callbacks, inputEntered() {} }, identity);
    };
    port.deliveryGate = deferred();
    port.steer = (...args) => {
      steering = true;
      return steerPort(...args);
    };
    port.clearInputs = () => {
      clears++;
      if (clearFails) throw new Error("CONTROLLED_CLEAR_FAILURE");
      return clearInputs();
    };
    const { controller: c, ports } = await fixture(t, {
      family: "plain",
      controller: { createSession: async () => port },
    });
    ports.push(port); // The fixture releases the delivery gate even on assertion failure.
    const run = await c.submit("input-witness", task(name));
    await until(() => port.streaming);
    if (ack) acknowledgeInput();
    if (question) assert.equal(port.callbacks.question(question), "recorded");
    assert.equal(c.steer(run.run_id, "held input").accepted, true);
    await until(() => steering); // An accepted delivery is now blocked inside the port.
    if (userStop) c.stop(run.run_id, { source: "user" });
    port.finish("retained output", "success", undefined, "stop");
    await until(() => c.view(run.run_id).phase === "finalizing");

    const pending = c.view(run.run_id);
    assert.equal(pending.status, userStop ? "stopping" : "running");
    assert.equal(pending.execution_exited, true);
    assert.equal(pending.finalization_pending, true);
    assert.equal(pending.resident, true);
    assert.equal(pending.outcome.status, status);
    assert.equal(pending.outcome.reason, reason);
    assert.equal(pending.outcome.question, question);
    assert.equal(pending.outcome.model_stop_reason, "stop");
    assert.equal(pending.outcome.stop_source, userStop ? "user" : undefined);
    assert.equal(pending.question_id, undefined);
    assert.equal(clears, 0, "input cleanup must not run before accepted delivery drains");
    assert.equal(port.disposed, 0);
    assert.equal(await c.waitForRuns([run.run_id], { mode: "all", timeout_ms: 0 }), "timeout");
    if (!ack) acknowledgeInput(); // A late callback cannot witness an exited Run.
    port.deliveryGate.resolve();

    const {
      snapshots: [settled],
      results: [result],
    } = await ended(c, run);
    assert.equal(settled.phase, "settled");
    assert.equal(settled.status, status);
    assert.deepEqual(settled.outcome, pending.outcome);
    assert.equal(settled.stop_reason, userStop ? "stop_requested" : undefined);
    assert.equal(settled.unavailable_reason, unavailable);
    assert.equal(settled.resumable, !unavailable);
    assert.equal(settled.resident, !unavailable);
    assert.equal(settled.has_question, status === "needs_input");
    assert.deepEqual(settled.discarded_inputs, ["held input"]);
    assert.equal(clears, 1);
    assert.equal(port.disposed, unavailable ? 1 : 0);
    assert.deepEqual(settled.cleanup_errors, clearFails ? ["Error: CONTROLLED_CLEAR_FAILURE"] : []);
    assert.equal(result.text, "retained output");
    if (unavailable) {
      assert.equal(settled.question_id, undefined);
      await assert.rejects(
        c.submit("cannot-resume", { resume: run.agent_id, prompt: "another task" }),
        errorCode("AGENT_UNAVAILABLE"),
      );
      return;
    }
    const next = settled.has_question
      ? await c.answer("answer", run.agent_id, settled.question_id, "main")
      : await c.submit("resume", { resume: run.agent_id, prompt: "another task" });
    await until(() => port.calls.length === 2 && port.streaming);
    acknowledgeInput();
    assert.equal(port.calls[1].identity.run_id, next.run_id, "follow-up uses the same port");
    assert.equal(c.view(run.run_id).question_id, undefined);
    port.finish("follow-up output");
    assert.equal((await ended(c, next)).snapshots[0].status, "completed");
  });

test("new assistant revision replaces commentary and resets the cap; old revisions are ignored", async (t) => {
  const { controller: c, ports } = await fixture(t, { controller: { output_chars: 8 } });
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.output({
    text: "draft ".repeat(100),
    total_chars: 600,
    truncated: false,
    revision: 1,
  });
  ports[0].callbacks.output({ text: "", total_chars: 0, truncated: false, revision: 2 });
  ports[0].callbacks.output({
    text: "old late draft",
    total_chars: 14,
    truncated: false,
    revision: 1,
  });
  ports[0].calls[0].done.resolve({
    kind: "success",
    output: { text: "FINAL", total_chars: 5, truncated: false, revision: 2 },
  });
  const result = await ended(c, a);
  assert.equal(result.results[0].text, "FINAL");
  assert.equal(result.results[0].complete, true);
  assert.equal(result.results[0].total_chars, 5);
  assert.equal(result.snapshots[0].resumable, true);
});

for (const output of [
  { text: "p", total_chars: 1, truncated: false, revision: 2 },
  { text: "changed", total_chars: 20, truncated: true, revision: 2 },
]) {
  test(`same revision final regression preserves the last prefix: ${output.text}`, async (t) => {
    const { controller: c, ports } = await fixture(t);
    const a = await c.submit("a", task("a"));
    await until(() => ports[0]?.streaming);
    ports[0].callbacks.output({ text: "partial", total_chars: 7, truncated: false, revision: 2 });
    ports[0].calls[0].done.resolve({ kind: "success", output });
    const value = await ended(c, a);
    assert.equal(value.results[0].text, "partial");
    assert.equal(value.results[0].complete, false);
    assert.equal(value.snapshots[0].status, "failed");
    assert(value.snapshots[0].cleanup_errors.includes("EXECUTION_OUTPUT_REGRESSED"));
  });
}

test("initialization cleanup uncertainty survives failure before a port was returned", async (t) => {
  const { controller: c, owner } = await fixture(t, {
    cleanupUncertainExpected: true,
    controller: {
      createSession: async () => {
        throw new SessionInitializationError(
          new Error("bind failed"),
          new Error("CHILD_SHUTDOWN_TIMEOUT"),
        );
      },
    },
  });
  const a = await c.submit("a", task("a"));
  await until(() => c.view(a.run_id).status === "failed");
  assert.equal(c.stats().resident, 1);
  assert.equal(c.stats().cleanup_uncertain, true);
  await assert.rejects(c.submit("b", task("b")), errorCode("OWNER_CLEANUP_UNCERTAIN"));
  assert.equal((await c.shutdown()).closed, false);
  owner.assertHeld();
});

// A separately installed Hearth copy has its own class; only the stable code
// crosses the boundary. A throwing accessor cannot prove an ordinary failure.
for (const [kind, makeFailure] of [
  [
    "another copy's error",
    () => Object.assign(new Error("bind failed"), { code: "CHILD_INITIALIZATION_FAILED" }),
  ],
  [
    "an error with a throwing code accessor",
    () =>
      Object.defineProperty(new Error("bind failed"), "code", {
        get() {
          throw new Error("fixture accessor");
        },
      }),
  ],
])
  test(`initialization cleanup uncertainty is recognised from ${kind}`, async (t) => {
    const { controller: c, owner } = await fixture(t, {
      cleanupUncertainExpected: true,
      controller: {
        createSession: async () => {
          throw makeFailure();
        },
      },
    });
    const a = await c.submit("a", task("a"));
    await until(() => c.view(a.run_id).status === "failed");
    assert.equal(c.stats().cleanup_uncertain, true);
    await assert.rejects(c.submit("b", task("b")), errorCode("OWNER_CLEANUP_UNCERTAIN"));
    assert.equal((await c.shutdown()).closed, false);
    owner.assertHeld();
  });

test("an ordinary initialization failure does not block the Owner", async (t) => {
  const { controller: c } = await fixture(t, {
    controller: {
      createSession: async () => {
        throw Object.assign(new Error("bind failed"), { code: "CHILD_TOOLS_UNAVAILABLE" });
      },
    },
  });
  const a = await c.submit("a", task("a"));
  await until(() => c.view(a.run_id).status === "failed");
  assert.equal(c.stats().cleanup_uncertain, false);
});

test("lifecycle and model wait entry validation rejects invalid targets before registration", async (t) => {
  const { controller: c } = await fixture(t);
  const publisher = c.bindModelCommunication();
  await assert.rejects(c.waitForRuns(["unknown"], { mode: "all" }), errorCode("RUN_NOT_FOUND"));
  await assert.rejects(c.waitForRuns([], { mode: "all" }), errorCode("INVALID_WAIT"));
  await assert.rejects(c.waitForRuns(["unknown"], { mode: "invalid" }), errorCode("INVALID_WAIT"));
  await assert.rejects(
    publisher.publishModelResult({ kind: "wait", agent_ids: ["unknown"] }, { validate() {} }),
    errorCode("AGENT_NOT_FOUND"),
  );
  await assert.rejects(
    publisher.publishModelResult({ kind: "wait", agent_ids: [] }, { validate() {} }),
    errorCode("INVALID_WAIT"),
  );
  assert.equal(c.stats().internal_error, undefined);
});

test("initialization failure is not labelled a stop", async (t) => {
  const { controller: c } = await fixture(t, {
    controller: {
      createSession: async () => {
        throw new Error("synthetic init failure");
      },
    },
  });
  const a = await c.submit("a", task("a"));
  const result = await ended(c, a);
  assert.equal(result.snapshots[0].status, "failed");
  assert.equal(result.snapshots[0].unavailable_reason, "initialization_failed");
});

for (const queuedPeer of [false, true])
  test(`lost owner authority preserves output, blocks queued execution and skips history (queued=${queuedPeer})`, async (t) => {
    let historyWrites = 0;
    const {
      controller: c,
      ports,
      owner,
    } = await fixture(t, {
      controller: { concurrency: 2 },
      history: (point) => {
        if (point === "finish") historyWrites++;
      },
    });
    const first = await c.submit("loses-lock", task("loses-lock"));
    const peer = await c.submit("active-peer", task("active-peer"));
    await until(() => ports.length === 2 && ports.every((port) => port.streaming));
    const queued = queuedPeer ? await c.submit("queued-peer", task("queued-peer")) : undefined;
    const assertActuallyHeld = owner.assertHeld.bind(owner);
    const brokenAuthority = t.mock.method(owner, "assertHeld", () => {
      if (!queuedPeer) throw new ParentHistoryError("OWNER_LEASE_LOST");
      throw new Error("OWNER_LEASE_LOST");
    });
    ports[0].finish("retained answer");
    const settled = (await ended(c, first)).snapshots[0];
    if (queued) {
      const blocked = (await ended(c, queued)).snapshots[0];
      assert.equal(blocked.status, "failed");
      assert.equal(blocked.outcome.reason, "owner_blocked");
      assert.equal(blocked.outcome.error, "OWNER_INTERNAL_ERROR");
      assert.equal(blocked.history_ref, undefined);
    }
    const stats = c.stats();
    assert.equal(settled.execution_exited, true);
    assert.equal(settled.resumable, false);
    assert.equal(settled.owner_blocked, true);
    assert.match(settled.history_error, /OWNER_LEASE_LOST/);
    assert.match(stats.internal_error, /OWNER_LEASE_LOST/);
    assert.equal(stats.parent_error, undefined, "a lease failure is not a failed append");
    assert.equal(
      stats.cleanup_uncertain,
      false,
      "lost authority is not fabricated execution uncertainty",
    );
    assert.equal(stats.active, 1);
    assert.equal(stats.finalizing, 0);
    assert.equal(stats.reserved_output_chars, 1048576, "only the executing peer is reserved");
    assert.equal(stats.retained_output_chars, "retained answer".length);
    assert.equal(c.getResult(first.run_id).text, "retained answer");
    assert.equal(historyWrites, 0);
    assert.equal(ports.length, 2);
    await assert.rejects(c.submit("new-work", task("new-work")), errorCode("OWNER_INTERNAL_ERROR"));
    await assert.rejects(
      c.submit("reuse", { resume: first.agent_id, prompt: "again" }),
      errorCode("OWNER_INTERNAL_ERROR"),
    );
    assert.throws(() => c.steer(peer.run_id, "more work"), errorCode("OWNER_INTERNAL_ERROR"));
    assert.equal((await c.shutdown(1)).closed, false, "live peer still owns its slot and lease");
    assertActuallyHeld();
    assert.equal(c.stats().active, 1);
    brokenAuthority.mock.restore(); // Apparent recovery must not authorize later END writes.
    ports[1].finish("peer stopped", "aborted");
    await until(() => c.view(peer.run_id).phase === "settled");
    assert.equal((await c.shutdown()).closed, true);
    assert.equal(historyWrites, 0);
    assert.equal(c.stats().reserved_output_chars, 0);
    assert.equal(c.stats().retained_output_chars, "retained answerpeer stopped".length);
  });

test("unexpected successful port stop reasons gain diagnostics without replacing existing errors", async (t) => {
  const { controller: c, ports } = await fixture(t);
  for (const [reason, supplied, expected] of [
    ["content_filter", undefined, "UNEXPECTED_MODEL_STOP_REASON: content_filter"],
    ["aborted", undefined, "UNEXPECTED_MODEL_STOP_REASON: aborted"],
    ["error", undefined, "UNEXPECTED_MODEL_STOP_REASON: error"],
    ["length", undefined, "MODEL_OUTPUT_LIMIT"],
    ["future_reason", "provider detail", "provider detail"],
    ["empty_detail", "", ""],
  ]) {
    const run = await c.submit(reason, task(reason));
    await until(() => ports.at(-1)?.streaming);
    ports.at(-1).finish("partial", "success", supplied, reason);
    const view = (await ended(c, run)).snapshots[0];
    assert.equal(view.status, "failed");
    assert.equal(view.model_stop_reason, reason);
    assert.equal(view.outcome.error, expected);
    assert.equal(view.outcome.limit_reached, false);
    assert.equal(view.outcome.reason, reason === "length" ? "output_limit" : "execution_error");
    assert.equal(view.resumable, true);
    assert.equal(c.getResult(run.run_id).text, "partial");
  }
});

test("a stop during initialization cannot release a hung slot or owner", async (t) => {
  const initialization = deferred(),
    entered = deferred(),
    port = new FakePort();
  t.after(() => initialization.resolve());
  const f = await fixture(t, {
    controller: {
      createSession: async () => {
        entered.resolve();
        await initialization.promise;
        return port;
      },
    },
  });
  const run = await f.controller.submit("stop-init", task("stop-init"));
  await entered.promise;
  f.controller.stop(run.run_id);
  assert.deepEqual(
    f.events.map((event) => event.kind),
    ["submit", "stop"],
  );
  assert.equal(f.controller.view(run.run_id).status, "stopping");
  assert.equal(f.controller.stats().active, 1);
  assert.equal((await f.controller.shutdown(1)).closed, false);
  f.owner.assertHeld();
  initialization.resolve();
  const done = (await ended(f.controller, run)).snapshots[0];
  assert.equal(done.status, "stopped");
  assert.equal(done.outcome.reason, undefined);
  assert.equal(port.calls.length, 0);
  assert.equal(f.controller.stats().active, 0);
});

test("queued time remains observation only and shutdown timeout cannot imply execution exit", async (t) => {
  const { controller: c, ports, owner } = await fixture(t);
  const blocker = await c.submit("blocker", task("blocker"));
  await until(() => ports[0]?.streaming);
  const queued = await c.submit("queued", task("queued"));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(c.view(queued.run_id).status, "queued");
  assert.equal(c.view(queued.run_id).execution_elapsed_ms, undefined);
  ports[0].finish("free slot");
  await ended(c, blocker);
  await until(() => ports[1]?.streaming);
  assert.equal(c.view(queued.run_id).status, "running");
  assert.equal(ports[1].stopped, 0);
  assert.equal((await c.shutdown(1)).closed, false);
  owner.assertHeld();
  assert.equal(c.view(queued.run_id).status, "stopping");
  assert.equal(c.stats().active, 1);
  ports[1].finish("late partial", "aborted");
  const done = (await ended(c, queued)).snapshots[0];
  assert.equal(done.status, "stopped");
  assert.equal(done.outcome.reason, undefined);
  assert(done.execution_elapsed_ms >= 0);
});

test("natural completion and reuse retain elapsed observations without deadline metadata", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const first = await c.submit("first", task("first"));
  await until(() => ports[0]?.streaming);
  ports[0].finish("first");
  await ended(c, first);
  const resumed = await c.submit("next", { resume: first.agent_id, prompt: "next" });
  await until(() => ports[0].calls.length === 2);
  assert.equal(c.view(resumed.run_id).status, "running");
  assert.equal(ports[0].stopped, 0);
  ports[0].finish("second");
  await ended(c, resumed);
});

test("runtime snapshots are validated, projected live, and billed once at finish", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const run = await c.submit("runtime", task("runtime", { name: "runtime" }));
  await until(() => ports[0]?.streaming);
  const waiting = publisher.publishModelResult(
    { kind: "wait", agent_ids: [run.agent_id], mode: "all", wait_ms: 20 },
    { validate() {} },
  );
  ports[0].callbacks.runtime({ activity: "unknown", context: { tokens: -1, context_window: 0 } });
  assert.equal(c.view(run.run_id).runtime, undefined);
  const usage = {
    byModel: { "p/m": { input: 2, output: 1, cache_read: 0, cache_write: 0, cost: 0.25 } },
    partial: ["cost"],
  };
  ports[0].callbacks.runtime({
    activity: "generating",
    context: { tokens: null, context_window: 128000 },
    usage,
  });
  usage.byModel["p/m"].cost = 7;
  const live = c.view(run.run_id),
    projected = agentRow(live, () => "");
  assert.equal(live.usage.total.cost, 0.25);
  assert.equal("runtime" in taskReply(live, () => ""), false);
  assert.equal(
    Object.hasOwn(projected, "context_tokens"),
    false,
    "context occupancy stays host-side",
  );
  assert(live.usage.partial.includes("cost"), "partial usage is not recorded as complete");
  assert.equal("cost_partial" in projected, false, "usage stays host-side, out of the roster");
  ports[0].callbacks.runtime({
    activity: "generating",
    context: { tokens: 42, context_window: 128000 },
    usage: live.usage,
  });
  assert.equal(c.view(run.run_id).runtime.context.tokens, 42, "known context remains a core fact");
  assert.equal(
    Object.hasOwn(
      agentRow(c.view(run.run_id), () => ""),
      "context_tokens",
    ),
    false,
    "even known context occupancy is absent from model rows",
  );
  // A structurally valid cumulative regression cannot erase already observed usage.
  ports[0].callbacks.runtime({
    activity: "tool",
    usage: {
      byModel: { "p/m": { input: 1, output: 0, cache_read: 0, cache_write: 0, cost: 0 } },
      partial: ["cost"],
    },
  });
  assert.equal(c.view(run.run_id).usage.total.cost, 0.25);
  assert.equal(
    JSON.parse((await waiting).content[0].text).reason,
    "timeout",
    "runtime telemetry does not wake model waits",
  );
  ports[0].calls[0].done.resolve({
    kind: "success",
    output: { text: "done", total_chars: 4, truncated: false },
  });
  await ended(c, run);
  ports[0].callbacks.runtime({
    activity: "retrying",
    usage: {
      byModel: { "p/m": { input: 99, output: 99, cache_read: 0, cache_write: 0, cost: 99 } },
    },
  });
  assert.equal(
    c.view(run.run_id).runtime.activity,
    "tool",
    "late callbacks cannot mutate a settled Run",
  );
  const stats = c.stats();
  assert.equal(stats.unreported_usage.total.cost, 0.25);
  stats.unreported_usage.byModel["p/m"].cost = 99;
  assert.equal(
    c.stats().unreported_usage.total.cost,
    0.25,
    "stats returns a clone, not the live ledger",
  );
  assert.equal(c.drainUsage().total.cost, 0.25);
  assert.equal(c.drainUsage(), undefined);
});

const measuredUsage = () => {
  const share = { input: 2, output: 1, cache_read: 0, cache_write: 0, cost: 0.25 };
  return { total: { ...share }, byModel: { "p/m": share }, partial: ["cost"] };
};
function changeUsage(usage) {
  usage.total.cost = 9;
  usage.byModel["p/m"].cost = 9;
  usage.partial.push("output");
}

test("mutating drained usage cannot change the retained Run's usage", async (t) => {
  const { controller: c, ports } = await fixture(t, { family: "plain" });
  const run = await c.submit("priced", task("priced"));
  await until(() => ports[0]?.streaming);
  ports[0].calls[0].done.resolve({
    kind: "success",
    output: { text: "done", total_chars: 4, truncated: false },
    usage: measuredUsage(),
  });
  await ended(c, run);

  const drained = c.drainUsage();
  assert.deepEqual(drained, measuredUsage());
  changeUsage(drained);
  assert.deepEqual(c.reader.view(run.run_id).usage, measuredUsage());
  assert.equal(c.reader.stats().unreported_usage, undefined);
  assert.equal(c.drainUsage(), undefined);
});

test("returned usage and observer snapshots cannot mutate the pending ledger", async (t) => {
  const { controller: c } = await fixture(t, { family: "plain" });
  const returned = measuredUsage();
  c.returnUsage(returned);
  const observed = c.reader.stats().unreported_usage;
  assert.deepEqual(observed, measuredUsage());

  changeUsage(returned);
  assert.deepEqual(observed, measuredUsage());
  assert.deepEqual(c.reader.stats().unreported_usage, measuredUsage());
  changeUsage(observed);
  assert.deepEqual(c.drainUsage(), measuredUsage());
  assert.equal(c.drainUsage(), undefined);
});

test("mixed cumulative regressions preserve every model floor and partial through settlement", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("mixed-runtime", task("mixed-runtime"));
  await until(() => ports[0]?.streaming);
  const share = (cost) => ({ input: 2, output: 1, cache_read: 0, cache_write: 0, cost });
  ports[0].callbacks.runtime({
    activity: "generating",
    usage: { byModel: { "p/m": share(0.25) }, partial: ["cost"] },
  });
  ports[0].callbacks.runtime({
    activity: "tool",
    usage: { byModel: { "p/m": share(0.2), "q/m": share(0.5) }, partial: [] },
  });
  assert.equal(c.view(run.run_id).usage.total.cost, 0.75);
  ports[0].calls[0].done.resolve({
    kind: "success",
    output: { text: "done", total_chars: 4, truncated: false },
    usage: { byModel: { "p/m": share(0.1), "r/m": share(0.3) }, partial: [] },
  });
  await ended(c, run);
  assert.equal(c.view(run.run_id).usage.total.cost, 1.05);
  assert.deepEqual(c.view(run.run_id).usage.partial, ["cost"]);
  assert.deepEqual(c.view(run.run_id).agent_cost, { amount: 1.05, partial: true });
  assert.equal(c.drainUsage().total.cost, 1.05);
  assert.equal(c.drainUsage(), undefined);
});

const observeCost = (port, cost) =>
  port.callbacks.runtime({ activity: "generating", usage: { byModel: { "p/m": { cost } } } });

test("Agent usage includes each Run once through the selected task, independent of other Agents and drains", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const first = await c.submit("first", task("first", { name: "birch" }));
  await until(() => ports[0]?.streaming);
  assert.equal(c.view(first.run_id).agent_cost, undefined);
  observeCost(ports[0], 0.75);
  ports[0].finish();
  await ended(c, first);
  assert.equal(c.drainUsage().total.cost, 0.75);

  const other = await c.submit("other", task("other", { name: "willow" }));
  await until(() => ports[1]?.streaming);
  observeCost(ports[1], 8);
  const stopped = await c.submit("stop", { resume: first.agent_id, prompt: "still queued" });
  assert.equal(stopped.status, "queued");
  c.stop(stopped.run_id);
  await ended(c, stopped);
  assert.deepEqual(c.view(stopped.run_id).agent_cost, { amount: 0.75, partial: false });
  assert.equal(c.drainUsage(), undefined, "a stopped queued Run owes no usage or metadata");
  const next = await c.submit("next", { resume: first.agent_id, prompt: "another task" });
  assert.equal(next.status, "queued");
  assert.deepEqual(next.agent_cost, { amount: 0.75, partial: false });
  ports[1].finish();
  await ended(c, other);
  await until(() => ports[0].streaming);
  assert.deepEqual(c.view(next.run_id).agent_cost, { amount: 0.75, partial: true });
  observeCost(ports[0], 0.25);
  observeCost(ports[0], 0.5); // cumulative snapshot replaces 0.25
  const check = () => {
    const [birch, willow] = c.listAgents();
    assert.equal(birch.usage.total.cost, 0.5);
    assert.deepEqual(birch.agent_cost, { amount: 1.25, partial: false });
    assert.deepEqual(c.view(next.run_id).agent_cost, birch.agent_cost);
    assert.deepEqual(c.view(first.run_id).agent_cost, { amount: 0.75, partial: false });
    assert.deepEqual(willow.agent_cost, { amount: 8, partial: false });
    const modelRow = agentRow(birch, () => "");
    assert.equal(Object.hasOwn(modelRow, "agent_cost"), false);
  };
  check();
  ports[0].finish();
  await ended(c, next);
  assert.equal(c.drainUsage().total.cost, 8.5);
  check();
  await c.release(first.agent_id);
  assert.deepEqual(c.listAgents({ include_released: true })[0].agent_cost, {
    amount: 1.25,
    partial: false,
  });
  assert.deepEqual(
    c.listAgents({ include_released: false }).map((v) => v.agent_id),
    [other.agent_id],
  );
});

test("a stop during initialization before session.run does not taint later Agent totals", async (t) => {
  const pause = deferred();
  let pauseBegin = false;
  const { controller: c, ports } = await fixture(t, {
    history: (point) => (point === "begin" && pauseBegin ? pause.promise : undefined),
    beforeShutdown: () => pause.resolve(),
  });
  const first = await c.submit("priced", task("priced"));
  await until(() => ports[0]?.streaming);
  observeCost(ports[0], 0.75);
  ports[0].finish();
  await ended(c, first);

  pauseBegin = true;
  const pending = await c.submit("pause", {
    resume: first.agent_id,
    prompt: "stop during begin",
  });
  const prior = { amount: 0.75, partial: false };
  const priorUsage = c.reader.stats().unreported_usage;
  assert.equal(c.view(pending.run_id).phase, "initializing");
  assert.deepEqual(c.listAgents()[0].agent_cost, prior);
  c.stop(pending.run_id);
  pause.resolve();
  await ended(c, pending);
  assert.equal(c.view(pending.run_id).status, "stopped");
  assert.deepEqual(c.view(pending.run_id).agent_cost, prior);
  assert.deepEqual(c.drainUsage(), priorUsage, "stopping before session.run adds no gap");
  assert.equal(ports[0].calls.length, 1);

  const next = await c.submit("follow-up", { resume: first.agent_id, prompt: "priced again" });
  await until(() => ports[0].streaming);
  observeCost(ports[0], 0.5);
  assert.deepEqual(c.listAgents()[0].agent_cost, { amount: 1.25, partial: false });
  ports[0].finish();
  await ended(c, next);
});

test("unrepresentable Agent total is unknown without hiding a finite Run cost", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const first = await c.submit("first", task("first"));
  await until(() => ports[0]?.streaming);
  observeCost(ports[0], Number.MAX_VALUE);
  ports[0].finish();
  await ended(c, first);
  c.drainUsage();
  const next = await c.submit("next", { resume: first.agent_id, prompt: "another task" });
  await until(() => ports[0].streaming);
  observeCost(ports[0], Number.MAX_VALUE);
  assert.deepEqual(c.view(first.run_id).agent_cost, { amount: Number.MAX_VALUE, partial: false });
  assert.equal(c.view(next.run_id).usage.total.cost, Number.MAX_VALUE);
  assert.equal(c.listAgents()[0].agent_cost, undefined);
});

test("unpriced past Runs leave a floor on later measured usage, including in the Owner drain", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const first = await c.submit("unknown", task("unknown"));
  await until(() => ports[0]?.streaming);
  ports[0].finish();
  await ended(c, first);
  const next = await c.submit("free", { resume: first.agent_id, prompt: "free" });
  await until(() => ports[0].streaming);
  const measured = { input: 3, output: 1, cache_read: 0, cache_write: 0, cost: 0 };
  ports[0].callbacks.runtime({ activity: "generating", usage: { byModel: { "p/m": measured } } });
  assert.deepEqual(c.view(next.run_id).agent_cost, { amount: 0, partial: true });
  assert.equal(c.view(first.run_id).agent_cost, undefined);
  assert.equal(c.reader.view(first.run_id).usage, undefined, "no synthetic per-Run ledger");
  ports[0].finish();
  await ended(c, next);
  assert.deepEqual(c.drainUsage(), {
    total: measured,
    byModel: { "p/m": measured },
    partial: [...USAGE_COMPONENTS],
  });
  assert.equal(c.drainUsage(), undefined);
});

test("history capacity must fit one output reservation at construction", async () => {
  let closed = false,
    creates = 0;
  const owner = {
    owner_id: "owner",
    generation: "generation",
    assertHeld() {
      assert.equal(closed, false);
    },
    close() {
      closed = true;
    },
  };
  await assert.rejects(
    OwnerController.open({
      owner,
      output_chars: 16,
      history_output_chars: 8,
      createSession: async () => {
        creates++;
        return new FakePort();
      },
    }),
    errorCode("INVALID_LIMIT"),
  );
  assert.equal(closed, true, "failed open returns its owner lease");
  assert.equal(creates, 0);
});

test("history capacity equal to one output reservation admits the first Run", async (t) => {
  const { controller: c, ports } = await fixture(t, {
    controller: { output_chars: 16, history_output_chars: 16 },
  });
  const run = await c.submit("fits", task("fits"));
  await until(() => ports[0]?.streaming);
  assert.equal(c.stats().reserved_output_chars, 16);
  await assert.rejects(c.submit("full", task("full")), errorCode("OWNER_HISTORY_LIMIT"));
  ports[0].finish("answer");
  await ended(c, run);
  assert.equal(c.stats().reserved_output_chars, 0);
  assert.equal(c.stats().retained_output_chars, 6);
});

test("owner history bounds reserve concurrent output and never evict old Runs or request identities", async (t) => {
  const { controller: c, ports } = await fixture(t, {
    controller: {
      output_chars: 4,
      history_output_chars: 8,
      history_run_limit: 3,
      concurrency: 1,
      resident_limit: 3,
      queue_limit: 4,
    },
  });
  const first = await c.submit("history-first", task("history-first"));
  await until(() => ports[0]?.streaming);
  const second = await c.submit("history-second", task("history-second"));
  assert.deepEqual(
    { reserved: c.stats().reserved_output_chars, retained: c.stats().retained_output_chars },
    { reserved: 8, retained: 0 },
  );
  await assert.rejects(c.submit("history-full", task("history-full")), (error) => {
    assert.equal(error.code, "OWNER_HISTORY_LIMIT");
    assert.equal(error.details.output_char_limit, 8);
    assert.match(error.details.resolution, /confirm closure before opening a new one/i);
    return true;
  });
  assert.equal(
    (await c.submit("history-first", task("history-first"))).run_id,
    first.run_id,
    "replay precedes the limit gate",
  );
  ports[0].finish("a");
  await ended(c, first);
  await until(() => ports[1]?.streaming);
  await assert.rejects(
    c.submit("resume-too-large", { resume: first.agent_id, prompt: "resume" }),
    errorCode("OWNER_HISTORY_LIMIT"),
  );
  ports[1].finish("b");
  await ended(c, second);
  const resumed = await c.submit("history-resume", { resume: first.agent_id, prompt: "resume" });
  assert.deepEqual(
    {
      agents: c.stats().agents,
      runs: c.stats().runs,
      requests: c.stats().requests,
      reserved: c.stats().reserved_output_chars,
      retained: c.stats().retained_output_chars,
    },
    { agents: 2, runs: 3, requests: 3, reserved: 4, retained: 2 },
  );
  assert.equal(
    (await c.submit("history-resume", { resume: first.agent_id, prompt: "resume" })).run_id,
    resumed.run_id,
  );
  await assert.rejects(c.submit("run-limit", task("run-limit")), errorCode("OWNER_HISTORY_LIMIT"));
  assert.equal(c.getResult(first.run_id).text, "a");
  await until(() => ports[0].calls.length === 2);
  c.stop(resumed.run_id);
  ports[0].finish("c", "aborted");
  await ended(c, resumed);
  await c.release(second.agent_id);
  await c.release(first.agent_id);
  assert.equal((await c.shutdown()).closed, true);
});

test("exact budget completion is unflagged; a continuing turn gets one wrap-up message", async (t) => {
  const { controller: c, ports } = await fixture(t, { controller: { grace_turns: 2 } });
  const a = await c.submit("a", task("a", { max_turns: 1 }));
  await until(() => ports[0]?.streaming);
  ports[0].finish("exact");
  assert.equal((await ended(c, a)).snapshots[0].outcome.limit_reached, false);
  const b = await c.submit("b", { resume: a.agent_id, prompt: "b", max_turns: 1 });
  await until(() => ports[0].calls.length === 2);
  ports[0].callbacks.turnEnd(true);
  ports[0].callbacks.turnEnd(true);
  await until(() => ports[0].inputs.includes(softBudgetMessage));
  assert.equal(ports[0].inputs.filter((s) => s === softBudgetMessage).length, 1);
  ports[0].finish("wrapped up");
  const result = await ended(c, b);
  assert.equal(result.snapshots[0].status, "completed");
  assert.equal(result.snapshots[0].outcome.limit_reached, true);
});
