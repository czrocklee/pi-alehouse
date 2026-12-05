import assert from "node:assert/strict";
import test from "node:test";
import {
  projectHistoryBegin,
  projectHistoryFinish,
} from "../../../dist/packages/hearth/core/history-ref.js";
import {
  ParentHistoryError,
  SessionUnavailableError,
} from "../../../dist/packages/hearth/core/ports.js";
import {
  FakePort,
  deferred,
  ended,
  errorCode,
  fixture,
  task,
  until,
} from "../../support/controller-fixture.mjs";

test("history refs must name the exact Run, session and phase boundary", () => {
  const identity = {
    owner_id: "owner",
    generation: "generation",
    agent_id: "agent",
    run_id: "run",
    session_id: "opaque session ID",
  };
  const start = { ...identity, start_entry_id: "opaque start ID" };
  const invalid = /INVALID_HISTORY_REF/;
  const rejectedByBoth = (value) => {
    assert.throws(() => projectHistoryBegin(value, identity), invalid);
    assert.throws(() => projectHistoryFinish(value, start), invalid);
  };
  for (const field of Object.keys(identity)) rejectedByBoth({ ...start, [field]: "wrong ID" });
  for (const value of [null, "ref", Object.assign([], start)]) rejectedByBoth(value);
  for (const start_entry_id of [undefined, "", 1]) rejectedByBoth({ ...start, start_entry_id });
  for (const end_entry_id of [null, "", 1]) rejectedByBoth({ ...start, end_entry_id });
  const end = { ...start, end_entry_id: "opaque end ID" };
  assert.throws(() => projectHistoryBegin(end, identity), invalid);
  assert.throws(
    () => projectHistoryFinish({ ...end, start_entry_id: "wrong start" }, start),
    invalid,
  );
  assert.throws(() => projectHistoryFinish(undefined, start), invalid);
  assert.equal(projectHistoryBegin(undefined, identity), undefined);
  assert.deepEqual(projectHistoryBegin(start, identity), start);
  assert.deepEqual(projectHistoryFinish(start, start), start, "END id remains optional");
  assert.deepEqual(projectHistoryFinish(end, start), end);
});

function onceReadRef(fields) {
  const ref = {
    get extra() {
      throw new Error("undeclared fields must not be read");
    },
  };
  for (const field of new Set([...Object.keys(fields), "end_entry_id"])) {
    let read = false;
    Object.defineProperty(ref, field, {
      enumerable: true,
      get() {
        assert.equal(read, false, `read ${field} only once`);
        read = true;
        return fields[field];
      },
    });
  }
  return ref;
}

test("history arguments and returned refs cannot rewrite live Run state", async (t) => {
  const port = new FakePort();
  port.session_id = "opaque session ID";
  const endGate = deferred();
  let beginValue, beginConfig, endValue;
  port.history = {
    begin(identity, config) {
      beginValue = { ...identity, session_id: port.session_id, start_entry_id: "opaque start ID" };
      beginConfig = { ...config };
      identity.run_id = "wrong Run";
      config.provider = "wrong provider";
      config.cwd = "wrong cwd";
      return onceReadRef(beginValue);
    },
    async finish(ref, outcome, output, usage) {
      endValue = { ...ref, end_entry_id: "opaque end ID" };
      ref.start_entry_id = "wrong start";
      outcome.status = "failed";
      output.text = "wrong output";
      usage.total.input = 999;
      usage.byModel["p/m"].input = 999;
      usage.partial.push("input");
      await endGate.promise;
      return onceReadRef(endValue);
    },
  };
  const { controller: c } = await fixture(t, {
    controller: {
      createSession: async () => port,
    },
    beforeShutdown() {
      endGate.resolve();
      if (port.streaming) port.finish("test cleanup", "aborted");
    },
  });
  const request = task("history isolation");
  request.spec = {
    ...request.spec,
    context_snapshot: "private child input",
    internal_only: "host session configuration",
  };
  const config = structuredClone(request.spec);
  const run = await c.submit("history isolation", request);
  await until(() => port.streaming);
  const record = () => c.runs.get(run.run_id).record;
  const start = { ...beginValue };
  beginValue.start_entry_id = "changed after begin";
  assert.deepEqual(record().history_ref, start);
  // Only the core snapshot (provider, cwd and the admitted role) reaches history.
  assert.deepEqual(beginConfig, {
    provider: config.provider,
    cwd: config.cwd,
    role: config.role,
  });
  assert.deepEqual(record().spec, config);
  port.callbacks.runtime({
    activity: "generating",
    usage: {
      byModel: { "p/m": { input: 5, output: 1, cache_read: 0, cache_write: 0, cost: 0.25 } },
      partial: [],
    },
  });
  const expectedUsage = c.view(run.run_id).usage;
  port.finish("live answer");
  await until(() => endValue);
  assert.deepEqual(record().history_ref, start, "pending finish cannot rewrite START");
  endGate.resolve();
  await ended(c, run);
  endValue.end_entry_id = "changed after finish";
  const view = c.view(run.run_id);
  assert.deepEqual(view.history_ref, { ...start, end_entry_id: "opaque end ID" });
  assert.equal(view.history_error, undefined);
  assert.equal(view.status, "completed");
  assert.equal(view.outcome.status, "completed");
  assert.equal(c.getResult(run.run_id).text, "live answer");
  assert.deepEqual(view.usage, expectedUsage);
  assert.deepEqual(c.drainUsage(), expectedUsage);
});

for (const fault of ["throw", "reenter"]) {
  test(`a session identity read cannot ${fault === "throw" ? "diagnose a failed parent append" : "stop the Run during START"}`, async (t) => {
    const port = new FakePort();
    const { controller: c } = await fixture(t, {
      controller: { createSession: async () => port },
      beforeShutdown() {
        if (port.streaming) port.finish("test cleanup", "aborted");
      },
    });
    const begin = t.mock.fn();
    port.history = { begin, finish: () => assert.fail("no START") };
    Object.defineProperty(port, "session_id", {
      get() {
        if (fault === "throw") throw new ParentHistoryError("not an append failure");
        try {
          c.stop(c.findAgent("fixture").run_id);
        } catch {
          // Swallowing the reentrant refusal still invalidates the probe.
        }
        return "opaque session ID";
      },
    });
    const run = await c.submit("bad session id", task("must not run", { name: "fixture" }));
    const done = (await ended(c, run)).snapshots[0];
    assert.equal(begin.mock.callCount(), 0);
    assert.equal(port.calls.length, 0);
    assert.equal(done.status, "failed");
    assert.equal(done.stop_reason, undefined);
    assert.equal(done.owner_blocked, false);
    assert.match(
      done.history_error,
      fault === "throw" ? /INVALID_HISTORY_SESSION/ : /OBSERVATION_REENTRANCY/,
    );
  });
}

test("an unreadable START ref is local even when its getter throws a parent history error", async (t) => {
  const port = new FakePort();
  let finishes = 0;
  port.history = {
    begin() {
      return {
        get owner_id() {
          throw new ParentHistoryError("not a failed shared write");
        },
      };
    },
    finish() {
      finishes++;
    },
  };
  const { controller: c } = await fixture(t, {
    controller: { createSession: async () => port },
    beforeShutdown() {
      if (port.streaming) port.finish("test cleanup", "aborted");
    },
  });
  const run = await c.submit("invalid start", task("must not run"));
  const done = (await ended(c, run)).snapshots[0];
  assert.equal(port.calls.length, 0);
  assert.equal(finishes, 0);
  assert.equal(done.status, "failed");
  assert.equal(done.history_ref, undefined);
  assert.match(done.history_error, /INVALID_HISTORY_REF/);
  assert.equal(done.resumable, false);
  assert.equal(done.owner_blocked, false);
  assert.equal(c.stats().parent_error, undefined);
});

for (const parentFailure of [false, true]) {
  test(`END ${parentFailure ? "parent write failure blocks the Owner" : "ref mismatch stays local"} and preserves START/result`, async (t) => {
    const { controller: c, ports } = await fixture(t, { history: () => {} });
    const a = await c.submit("a", task("a"));
    await until(() => ports[0]?.streaming);
    const start = c.view(a.run_id).history_ref;
    ports[0].history.finish = (ref) => {
      ref.start_entry_id = "wrong start";
      if (parentFailure) throw new ParentHistoryError("shared END write failed");
      return ref;
    };
    ports[0].finish("live answer");
    const done = (await ended(c, a)).snapshots[0];
    assert.equal(done.status, "completed");
    assert.equal(c.getResult(a.run_id).text, "live answer");
    assert.deepEqual(done.history_ref, start);
    assert.match(
      done.history_error,
      parentFailure ? /shared END write failed/ : /INVALID_HISTORY_REF/,
    );
    assert.equal(done.resumable, false);
    assert.equal(done.owner_blocked, parentFailure);
    if (parentFailure) {
      await assert.rejects(c.submit("peer", task("peer")), errorCode("OWNER_PARENT_UNAVAILABLE"));
    } else {
      const peer = await c.submit("peer", task("peer"));
      await until(() => ports[1]?.streaming);
      ports[1].finish("healthy");
      assert.equal((await ended(c, peer)).snapshots[0].status, "completed");
    }
  });
}

test("submission is memory-only; stopped queued work never needs a journal/session", async (t) => {
  const gate = deferred(),
    entered = deferred();
  const writes = [];
  const {
    controller: c,
    ports,
    owner,
  } = await fixture(t, {
    history: async (point) => {
      writes.push(point);
      if (point === "begin") {
        entered.resolve();
        await gate.promise;
      }
    },
  });
  const a = await c.submit("a", task("a"));
  await entered.promise;
  assert.equal(a.history_ref, undefined);
  assert.equal(ports[0].calls.length, 0);
  const b = await c.submit("b", task("b"));
  c.stop(b.run_id);
  await ended(c, b);
  assert.equal(c.view(b.run_id).history_ref, undefined);
  assert.deepEqual(writes, ["begin"]);
  assert.equal((await c.shutdown(5)).closed, false);
  assert.equal(owner.held, true, "an unconfirmed shutdown keeps the lease");
  gate.resolve();
  await ended(c, a);
  assert.equal(ports[0].calls.length, 0);
  assert.equal((await c.shutdown()).closed, true);
});

test("Run keeps its port through input drain and END, then leaves session ownership with the Agent", async (t) => {
  const delivery = deferred(),
    history = deferred();
  let finishes = 0;
  const {
    controller: c,
    ports,
    owner,
  } = await fixture(t, {
    history: async (point) => {
      if (point === "finish") {
        finishes++;
        await history.promise;
      }
    },
  });
  try {
    const run = await c.submit("owned", task("owned"));
    await until(() => ports[0]?.streaming);
    const port = ports[0];
    port.deliveryGate = delivery;
    c.steer(run.run_id, "pending delivery");
    port.finish("kept result");
    await until(() => c.view(run.run_id).phase === "finalizing");
    assert.equal(finishes, 0);
    assert.equal(c.runs.get(run.run_id).session, port);
    assert.equal((await c.shutdown(5)).closed, false);
    owner.assertHeld();
    assert.equal(c.runs.get(run.run_id).session, port);
    delivery.resolve();
    await until(() => finishes === 1);
    assert.equal(c.runs.get(run.run_id).session, port);
    assert.equal(c.agents.get(run.agent_id).session, port);
    history.resolve();
    await ended(c, run);
    assert.equal(c.runs.get(run.run_id).session, undefined);
    assert.equal(c.getResult(run.run_id).text, "kept result");
    assert.equal((await c.shutdown()).closed, true);
    assert.equal(port.disposed, 1);
    assert.equal(c.agents.get(run.agent_id).session, undefined);
  } finally {
    delivery.resolve();
    history.resolve();
  }
});

test("synchronous journal refs are data, not thenables, and methods keep their receiver", async (t) => {
  const port = new FakePort();
  const asRef = (ref) =>
    Object.defineProperty(ref, "then", {
      get() {
        throw new ParentHistoryError("not an append failure");
      },
    });
  const history = {
    begin(identity) {
      assert.equal(this, history);
      return asRef({ ...identity, session_id: port.session_id, start_entry_id: "start" });
    },
    finish(start) {
      assert.equal(this, history);
      return asRef({ ...start, end_entry_id: "end" });
    },
  };
  Object.defineProperty(history.finish, "bind", { value: null });
  port.history = history;
  const { controller: c } = await fixture(t, {
    controller: { createSession: async () => port },
    beforeShutdown() {
      if (port.streaming) port.finish("test cleanup", "aborted");
    },
  });
  const run = await c.submit("sync refs", task("sync refs"));
  await until(() => port.streaming);
  port.finish("executed");
  const done = (await ended(c, run)).snapshots[0];
  assert.equal(done.history_ref.end_entry_id, "end");
  assert.equal(done.owner_blocked, false);
  assert.equal(done.history_error, undefined);
  assert.equal((await c.shutdown()).closed, true);
});

test("END uses the START writer even when the session no longer exposes it", async (t) => {
  const { controller: c, ports } = await fixture(t, { history: () => {} });
  const run = await c.submit("one writer", task("one writer"));
  await until(() => ports[0]?.streaming);
  Object.defineProperty(ports[0], "history", {
    get() {
      throw new ParentHistoryError("late lookup, not an append");
    },
  });
  ports[0].finish("already executed");
  const {
    snapshots: [done],
    results: [result],
  } = await ended(c, run);
  assert.equal(done.phase, "settled");
  assert.equal(done.outcome.status, "completed");
  assert.equal(result.text, "already executed");
  assert.equal(done.history_ref.end_entry_id, "bbbbbbbb");
  assert.equal(done.history_error, undefined);
  assert.equal(c.stats().reserved_output_chars, 0);
  assert.equal((await c.shutdown()).closed, true);
  assert.equal(ports[0].disposed, 1);
});

for (const field of ["begin", "finish", "error"]) {
  test(`unreadable history.${field} stays local and cannot wedge settlement`, async (t) => {
    const port = new FakePort();
    port.history = {
      begin: (identity) => ({ ...identity, session_id: port.session_id, start_entry_id: "start" }),
      finish: (ref) => ({ ...ref, end_entry_id: "end" }),
    };
    Object.defineProperty(port.history, field, {
      get() {
        throw new ParentHistoryError("getter, not a shared append");
      },
    });
    const { controller: c } = await fixture(t, {
      controller: { createSession: async () => port },
      beforeShutdown() {
        if (port.streaming) port.finish("test cleanup", "aborted");
      },
    });
    const run = await c.submit("unreadable", task("unreadable"));
    if (field !== "begin") {
      await until(() => port.streaming);
      if (field === "error") port.calls[0].done.reject(new Error("executor failed"));
      else port.finish("confirmed");
    }
    const done = (await ended(c, run)).snapshots[0];
    assert.equal(port.calls.length, field === "begin" ? 0 : 1);
    assert.equal(done.status, field === "finish" ? "completed" : "failed");
    if (field === "error") assert.match(done.outcome.error, /executor failed/);
    assert.match(done.history_error, /HISTORY_PROPERTY_UNAVAILABLE/);
    assert.equal(done.owner_blocked, false);
    assert.equal(c.stats().reserved_output_chars, 0);
    assert.equal((await c.shutdown()).closed, true);
    assert.equal(port.disposed, 1);
  });
}

test("child SDK writer failure isolates that Agent, not healthy peers", async (t) => {
  const { controller: c, ports } = await fixture(t, { history: () => {} });
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  const b = await c.submit("b", task("b"));
  ports[0].history.error = "SDK callback failure";
  ports[0].history.finish = () => {
    throw new Error("SDK callback failure");
  };
  ports[0].calls[0].done.reject(
    new SessionUnavailableError("sdk_error", new Error("SDK callback failure")),
  );
  await until(() => ports[1]?.streaming);
  await ended(c, a);
  assert.equal(c.view(a.run_id).owner_blocked, false);
  assert.equal(c.view(a.run_id).resumable, false);
  await assert.rejects(
    c.submit("reuse", { resume: a.agent_id, prompt: "reuse" }),
    errorCode("AGENT_UNAVAILABLE"),
  );
  ports[1].finish("healthy result");
  assert.equal((await ended(c, b)).results[0].text, "healthy result");
});

for (const kind of ["success", "invalid"])
  test(`pending child END after ${kind} does not stall peers, but its Agent stays busy`, async (t) => {
    const hold = deferred(),
      entered = deferred();
    let first = true;
    const { controller: c, ports } = await fixture(t, {
      history: async (point) => {
        if (point === "finish" && first) {
          first = false;
          entered.resolve();
          await hold.promise;
          throw new Error("END append failure");
        }
      },
    });
    const a = await c.submit("a", task("a"));
    await until(() => ports[0]?.streaming);
    ports[0].finish("live answer", kind);
    await entered.promise;
    await assert.rejects(
      c.submit("reuse", { resume: a.agent_id, prompt: "reuse" }),
      errorCode("AGENT_BUSY"),
    );
    const b = await c.submit("b", task("b"));
    await until(() => ports[1]?.streaming);
    assert.equal(c.view(a.run_id).phase, "finalizing");
    assert.equal(c.stats().active, 1);
    assert.equal(c.runs.get(a.run_id).session, ports[0]);
    hold.resolve();
    await ended(c, a);
    assert.equal(c.runs.get(a.run_id).session, undefined);
    assert.equal(c.view(a.run_id).status, kind === "success" ? "completed" : "failed");
    assert.equal(c.getResult(a.run_id).text, "live answer");
    assert.equal(c.view(a.run_id).resumable, false);
    assert.equal(c.view(b.run_id).status, "running");
    ports[1].finish("peer result");
    await ended(c, b);
  });

for (const parentFailure of [false, true]) {
  test(`synchronous reused START failure is ${parentFailure ? "owner-blocking for parent damage" : "local for child damage"}`, async (t) => {
    const { controller: c, ports } = await fixture(t, { history: () => {} });
    const warm = await c.submit("warm", task("warm", { name: "warm" }));
    await until(() => ports[0]?.streaming);
    ports[0].finish("warm");
    await ended(c, warm);
    await c.submit("blocker", task("blocker", { name: "blocker" }));
    await until(() => ports[1]?.streaming);
    const damaged = await c.submit("reuse", { resume: warm.agent_id, prompt: "reuse" });
    const queued = await c.submit("queued", task("queued", { name: "queued" }));
    ports[0].history.begin = () => {
      throw parentFailure
        ? new ParentHistoryError("shared SDK write failed")
        : new Error("child SDK write failed");
    };
    ports[1].finish("unblock");
    await until(() => c.view(damaged.run_id).phase === "settled");
    assert.equal(ports[0].calls.length, 1);
    assert.equal(c.view(damaged.run_id).resumable, false);
    if (parentFailure) {
      const blocked = (await ended(c, queued)).snapshots[0];
      assert.equal(blocked.status, "failed");
      assert.equal(blocked.outcome.reason, "owner_blocked");
      assert.equal(blocked.outcome.error, "OWNER_PARENT_UNAVAILABLE");
      assert.equal(blocked.history_ref, undefined);
      assert.equal(ports.length, 2);
      const publisher = c.bindModelCommunication();
      const observed = await publisher.publishModelResult(
        { kind: "wait", agent_ids: [queued.agent_id], mode: "all" },
        { validate() {} },
      );
      assert.equal(JSON.parse(observed.content[0].text).reason, "delegation_unavailable");
      await assert.rejects(
        c.submit("new", task("new", { name: "new" })),
        errorCode("OWNER_PARENT_UNAVAILABLE"),
      );
    } else {
      await until(() => ports[2]?.streaming);
      ports[2].finish("healthy");
      await ended(c, queued);
      assert.equal(c.stats().parent_error, undefined);
    }
    assert.equal((await c.shutdown()).closed, true);
  });
}

test("external parent audit failure blocks sessions returning from initialization and queued execution", async (t) => {
  const initialized = deferred(),
    release = deferred(),
    warmPort = new FakePort(),
    port = new FakePort();
  let creates = 0;
  const { controller: c } = await fixture(t, {
    controller: {
      concurrency: 1,
      createSession: async () => {
        if (creates++ === 0) return warmPort;
        initialized.resolve();
        await release.promise;
        return port;
      },
    },
  });
  const publisher = c.bindModelCommunication();
  const warm = await c.submit("warm-before-audit-fault", task("warm", { name: "warm" }));
  await until(() => warmPort.streaming);
  warmPort.finish("inspectable");
  await ended(c, warm);
  const awaiting = await c.submit(
    "awaiting-audit-fault",
    task("must not run", { name: "awaiting" }),
  );
  const queued = await c.submit("queued-audit-fault", task("must not start", { name: "queued" }));
  await initialized.promise;
  const waiting = ended(c, queued);
  c.latchParentHistoryFailure(new Error("PRESET_AUDIT_APPEND_AMBIGUOUS"));
  release.resolve();
  const blocked = (await waiting).snapshots[0];
  assert.equal(blocked.status, "failed");
  assert.equal(blocked.outcome.reason, "owner_blocked");
  assert.equal(blocked.outcome.error, "OWNER_PARENT_UNAVAILABLE");
  assert.equal(blocked.history_ref, undefined);
  assert.equal(creates, 2);
  await until(() => c.view(awaiting.run_id).phase === "settled");
  const failed = c.view(awaiting.run_id);
  assert.equal(port.calls.length, 0, "a session returning after the latch cannot enter port.run");
  assert.equal(failed.owner_blocked, true);
  assert.match(failed.owner_error, /PRESET_AUDIT_APPEND_AMBIGUOUS/);
  await assert.rejects(
    c.submit("apparent-recovery", task("still blocked", { name: "apparent-recovery" })),
    errorCode("OWNER_PARENT_UNAVAILABLE"),
  );
  const observed = await publisher.publishModelResult(
    { kind: "wait", agent_ids: [queued.agent_id], mode: "all" },
    { validate() {} },
  );
  assert.equal(JSON.parse(observed.content[0].text).reason, "delegation_unavailable");
  assert.equal(c.getResult(warm.run_id).text, "inspectable", "result inspection remains available");
  assert.equal(
    (await c.release(warm.agent_id)).released,
    true,
    "idle Agent release remains available",
  );
  assert.doesNotThrow(() => c.drainUsage(), "accounting drain remains available");
  assert.equal((await c.shutdown()).closed, true, "clean shutdown remains available");
});

test("shared parent failure blocks new work without suppressing a running peer's child END", async (t) => {
  let starts = 0;
  const ends = [];
  const { controller: c, ports } = await fixture(t, {
    controller: { concurrency: 2 },
    history: (point, record, output) => {
      if (point === "begin" && ++starts === 3) throw new ParentHistoryError("shared parent failed");
      if (point === "finish") ends.push({ record, output });
    },
  });
  await c.submit("a", task("a"));
  const b = await c.submit("b", task("b"));
  await until(() => ports[0]?.streaming && ports[1]?.streaming);
  const damaged = await c.submit("damaged", task("damaged")),
    queued = await c.submit("queued", task("queued"));
  ports[0].finish("a");
  await until(() => c.view(damaged.run_id).phase === "settled");
  const blocked = (await ended(c, queued)).snapshots[0];
  assert.equal(blocked.status, "failed");
  assert.equal(blocked.outcome.reason, "owner_blocked");
  assert.equal(blocked.outcome.error, "OWNER_PARENT_UNAVAILABLE");
  assert.equal(blocked.history_ref, undefined);
  assert.equal(c.view(b.run_id).status, "running");
  ports[1].finish("healthy peer");
  await until(() => c.view(b.run_id).phase === "settled");
  const peer = c.view(b.run_id);
  assert.equal(peer.status, "completed");
  assert.equal(c.getResult(b.run_id).text, "healthy peer");
  assert.equal(peer.outcome.status, "completed");
  assert.equal(peer.history_error, undefined);
  assert(
    ends.some(({ output }) => output.text === "healthy peer"),
    "running peer must retain its child END audit",
  );
  assert.equal(starts, 3, "no extra START for the blocked work");
  await assert.rejects(c.submit("new", task("new")), errorCode("OWNER_PARENT_UNAVAILABLE"));
  assert.equal((await c.shutdown()).closed, true);
});

for (const withHistory of [false, true]) {
  test(`owner loss after async initialization blocks execution ${withHistory ? "with" : "without"} history`, async (t) => {
    const initialized = deferred(),
      release = deferred(),
      port = new FakePort();
    let begins = 0;
    if (withHistory)
      port.history = {
        begin() {
          begins++;
          assert.fail("history must not begin after owner loss");
        },
        finish() {
          assert.fail("history must not finish without a reference");
        },
      };
    const { controller: c, owner } = await fixture(t, {
      controller: {
        createSession: async () => {
          initialized.resolve();
          await release.promise;
          return port;
        },
      },
    });
    const run = await c.submit(`init-${withHistory}`, task("initializing"));
    await initialized.promise;
    const broken = t.mock.method(owner, "assertHeld", () => {
      throw new Error("LOCK_LOST_AFTER_INIT");
    });
    release.resolve();
    const done = (await ended(c, run)).snapshots[0];
    assert.equal(port.calls.length, 0);
    assert.equal(begins, 0);
    assert.equal(done.owner_blocked, true);
    assert.match(done.owner_error, /LOCK_LOST_AFTER_INIT/);
    assert.equal(done.history_error, undefined);
    assert.equal(c.stats().internal_error.includes("LOCK_LOST_AFTER_INIT"), true);
    broken.mock.restore();
    await assert.rejects(
      c.submit(`sticky-${withHistory}`, task("new work")),
      errorCode("OWNER_INTERNAL_ERROR"),
    );
  });
}

test("external parent audit failure while child history begin awaits blocks port.run", async (t) => {
  const beginGate = deferred(),
    beginEntered = deferred(),
    port = new FakePort();
  let finishes = 0;
  port.history = {
    async begin(run) {
      beginEntered.resolve();
      await beginGate.promise;
      return { ...run, session_id: port.session_id, start_entry_id: "aaaaaaaa" };
    },
    async finish(ref) {
      finishes++;
      return { ...ref, end_entry_id: "bbbbbbbb" };
    },
  };
  const { controller: c } = await fixture(t, { controller: { createSession: async () => port } });
  const run = await c.submit("parent-fault-during-begin", task("must not run"));
  await beginEntered.promise;
  c.latchParentHistoryFailure(new Error("PRESET_AUDIT_FAILED_DURING_BEGIN"));
  beginGate.resolve();
  await until(() => c.view(run.run_id).phase === "settled");
  const done = c.view(run.run_id);
  assert.equal(port.calls.length, 0);
  assert.equal(finishes, 1, "child START still receives its failed pre-run END");
  assert.equal(done.history_error, undefined);
  assert.equal(done.owner_blocked, true);
  assert.match(done.owner_error, /PRESET_AUDIT_FAILED_DURING_BEGIN/);
  await assert.rejects(
    c.submit("after-parent-begin-fault", task("still blocked")),
    errorCode("OWNER_PARENT_UNAVAILABLE"),
  );
});

test("owner loss while history begin awaits is latched before run and remains sticky for peers", async (t) => {
  const beginGate = deferred(),
    beginEntered = deferred(),
    peerGate = deferred();
  const ports = [new FakePort(), new FakePort()];
  let creates = 0;
  ports[0].history = {
    async begin(run) {
      beginEntered.resolve();
      await beginGate.promise;
      return { ...run, session_id: ports[0].session_id, start_entry_id: "aaaaaaaa" };
    },
    async finish() {
      assert.fail("END must be skipped after owner loss");
    },
  };
  const { controller: c, owner } = await fixture(t, {
    controller: {
      concurrency: 2,
      createSession: async () => {
        const index = creates++;
        if (index === 1) await peerGate.promise;
        return ports[index];
      },
    },
  });
  const damaged = await c.submit("begin-loss", task("begin loss"));
  const peer = await c.submit("peer-init", task("peer init"));
  await beginEntered.promise;
  const broken = t.mock.method(owner, "assertHeld", () => {
    throw new Error("LOCK_LOST_DURING_BEGIN");
  });
  beginGate.resolve();
  await until(() => !!c.stats().internal_error);
  broken.mock.restore();
  peerGate.resolve();
  const [damagedDone, peerDone] = await Promise.all([ended(c, damaged), ended(c, peer)]);
  assert.equal(ports[0].calls.length, 0);
  assert.equal(
    ports[1].calls.length,
    0,
    "a peer returning from initialization cannot pass a sticky owner failure",
  );
  assert.equal(damagedDone.snapshots[0].owner_blocked, true);
  assert.equal(peerDone.snapshots[0].owner_blocked, true);
  assert.match(c.stats().internal_error, /LOCK_LOST_DURING_BEGIN/);
  await assert.rejects(
    c.submit("after-begin-loss", task("new work")),
    errorCode("OWNER_INTERNAL_ERROR"),
  );
});

test("owner loss wins over a concurrently rejected child history begin", async (t) => {
  const gate = deferred(),
    entered = deferred(),
    port = new FakePort();
  port.history = {
    async begin() {
      entered.resolve();
      await gate.promise;
      throw new Error("CHILD_BEGIN_FAILURE");
    },
    async finish() {
      assert.fail("failed START has no END");
    },
  };
  const { controller: c, owner } = await fixture(t, {
    controller: { createSession: async () => port },
  });
  const run = await c.submit("rejected-begin-owner-loss", task("begin"));
  await entered.promise;
  const broken = t.mock.method(owner, "assertHeld", () => {
    throw new Error("LOCK_LOST_WITH_BEGIN_REJECTION");
  });
  gate.resolve();
  const done = (await ended(c, run)).snapshots[0];
  assert.equal(port.calls.length, 0);
  assert.equal(done.history_error, undefined);
  assert.match(done.owner_error, /LOCK_LOST_WITH_BEGIN_REJECTION/);
  assert.doesNotMatch(done.owner_error, /CHILD_BEGIN_FAILURE/);
  broken.mock.restore();
});

for (const where of ["begin", "finish"]) {
  test(`local journal ${where} failure has no retry or owner-wide poison`, async (t) => {
    const writes = [];
    let injected = false;
    const { controller: c, ports } = await fixture(t, {
      history: (point) => {
        writes.push(point);
        if (point === where && !injected) {
          injected = true;
          throw new Error("synthetic history unavailable");
        }
      },
    });
    const a = await c.submit("a", task("a"));
    if (where === "finish") {
      await until(() => ports[0]?.streaming);
      ports[0].finish("live answer");
    }
    await until(() => c.view(a.run_id).phase === "settled");
    const view = c.view(a.run_id);
    assert.match(view.history_error, /history unavailable/);
    assert.equal(view.owner_blocked, false);
    assert.equal(view.status, where === "begin" ? "failed" : "completed");
    if (where === "finish") assert.equal(c.getResult(a.run_id).text, "live answer");
    else assert.equal(ports[0].calls.length, 0);
    assert.equal((await c.submit("a", task("a"))).run_id, a.run_id);
    assert.equal(writes.filter((point) => point === where).length, 1);
    const b = await c.submit("new", task("new"));
    await until(() => ports[1]?.streaming);
    ports[1].finish("peer");
    await ended(c, b);
    assert.equal((await c.shutdown()).closed, true);
    assert.equal(ports[0].disposed, 1);
  });
}
