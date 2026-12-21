import assert from "node:assert/strict";
import test from "node:test";
import {
  ParentHistoryError,
  SessionUnavailableError,
} from "../../../dist/packages/hearth/core/ports.js";
import { softBudgetMessage } from "../../../dist/packages/hearth/core/owner-controller.js";
import {
  addToLedger,
  emptyLedger,
  USAGE_COMPONENTS,
} from "../../../dist/packages/hearth/core/usage-ledger.js";
import { ended, fixture, task, tick, until } from "../../support/controller-fixture.mjs";

// A separate ESM instance, as when the host and the Owner resolve different installs.
const other = await import("../../../dist/packages/hearth/core/ports.js?second-copy");

async function running(t, options) {
  const { controller: c, ports, events } = await fixture(t);
  const run = await c.submit("first", task("first", options));
  await until(() => ports[0]?.streaming);
  return { c, run, port: ports[0], events };
}

for (const [method, ErrorType] of [
  ["send", SessionUnavailableError],
  ["steer", other.SessionUnavailableError],
]) {
  test(`${method}: unavailable input quarantines only this session and waits for actual exit`, async (t) => {
    const { c, run, port, events } = await running(t);
    const fault = new ErrorType("readiness_failed", "offline");
    const probe = t.mock.method(port, "canInput", () => {
      throw fault;
    });
    if (method === "send")
      await assert.rejects(c.send("send", run.agent_id, "no"), { code: "AGENT_UNAVAILABLE" });
    else assert.throws(() => c.steer(run.run_id, "no"), { code: "RUN_INPUT_CLOSED" });
    probe.mock.restore();
    assert.throws(() => c.steer(run.run_id, "still no"), { code: "RUN_INPUT_CLOSED" });
    assert.deepEqual(
      events.map(({ kind }) => kind),
      ["submit"],
    );
    assert.equal(c.stats().active, 1);
    assert.equal(port.disposed, 0);
    port.finish();
    const [done] = (await ended(c, run)).snapshots;
    assert.equal(done.status, "completed");
    assert.equal(done.unavailable_reason, "readiness_failed");
    assert.equal(done.resumable, false);
    assert.equal(done.owner_blocked, false);
    assert.equal(port.disposed, 1);
    await assert.rejects(c.submit("resume", { resume: run.agent_id, prompt: "again" }), {
      code: "AGENT_UNAVAILABLE",
    });
  });
}

for (const reason of ["input_delivery_uncertain", "invalid_execution_facts"]) {
  test(`${reason} retires the Agent without suppressing steering or soft-budget input`, async (t) => {
    const { c, run, port } = await running(t, { max_turns: 1 });
    if (reason === "input_delivery_uncertain") {
      t.mock.method(
        port,
        "steer",
        async () => {
          throw new Error("handoff failed");
        },
        { times: 1 },
      );
      c.steer(run.run_id, "uncertain");
      await until(() => c.view(run.run_id).cleanup_errors.length > 0);
    } else port.callbacks.output({ text: 42 });
    await assert.rejects(c.send("send", run.agent_id, "no"), { code: "AGENT_UNAVAILABLE" });
    c.steer(run.run_id, "still open", { source: "user" });
    port.callbacks.turnEnd(true);
    port.callbacks.turnEnd(true);
    await until(() => port.inputs.length === 2);
    assert.deepEqual(port.inputs, ["still open", softBudgetMessage]);
    assert.deepEqual(port.origins, ["user", "orchestration"]);
    port.finish();
    const [done] = (await ended(c, run)).snapshots;
    assert.equal(done.unavailable_reason, reason);
    assert.equal(done.resumable, false);
    assert.deepEqual(done.cleanup_errors, [
      reason === "input_delivery_uncertain" ? "Error: handoff failed" : "INVALID_OUTPUT",
    ]);
  });
}

for (const order of ["before", "after"]) {
  test(`session loss ${order} invalid output closes input and preserves the failure`, async (t) => {
    const { c, run, port } = await running(t, { max_turns: 1 });
    const fault = new other.SessionUnavailableError("offline", "lost during delivery");
    const delivery = t.mock.method(port, "steer", async () => {
      throw fault;
    });
    c.steer(run.run_id, "already admitted");
    if (order === "after") port.callbacks.output({ text: 42 });
    await until(() => c.view(run.run_id).cleanup_errors.includes(String(fault)));
    if (order === "before") port.callbacks.output({ text: 42 });
    port.callbacks.turnEnd(true);
    assert.throws(() => c.steer(run.run_id, "too late"), { code: "RUN_INPUT_CLOSED" });
    port.finish();
    const [done] = (await ended(c, run)).snapshots;
    assert.equal(delivery.mock.callCount(), 1);
    assert.equal(done.resumable, false);
    assert.equal(done.status, "failed");
    const errors = [String(fault), "INVALID_OUTPUT"];
    assert.deepEqual(done.cleanup_errors, order === "before" ? errors : errors.reverse());
  });
}

test("a deferred input probe cannot reenter stop through its quarantine diagnostic", async (t) => {
  const { c, run, port } = await running(t);
  let refusal;
  const fault = new other.SessionUnavailableError("offline", "disconnected");
  Object.defineProperty(fault, "reason", {
    get() {
      try {
        c.stop(run.run_id);
      } catch (error) {
        refusal = error.code;
      }
      return "untrusted";
    },
  });
  c.steer(run.run_id, "admitted");
  // Admission is synchronous; the handoff probes readiness again.
  const probe = t.mock.method(port, "canInput", () => {
    throw fault;
  });
  await until(() => probe.mock.callCount() === 1);
  port.finish();
  const [done] = (await ended(c, run)).snapshots;
  assert.equal(refusal, "OBSERVATION_REENTRANCY");
  assert.equal(done.status, "completed");
  assert.equal(done.unavailable_reason, "session_unavailable");
  assert.equal(done.owner_blocked, false);
  assert.equal(port.disposed, 1);
});

const charge = () =>
  addToLedger(undefined, { input: 3, output: 1, cache_read: 0, cache_write: 0, cost: 0.25 }, "p/m");

for (const [kind, clearInputs] of [
  [
    "Promise",
    async () => {
      await tick();
      throw new Error("late input cleanup failure");
    },
  ],
  ["string", () => "bad"],
  ["non-text entry", () => ["valid", () => {}]],
]) {
  test(`clearInputs returning a ${kind} quarantines the Agent without corrupting inspection`, async (t) => {
    const { c, run, port } = await running(t);
    port.clearInputs = clearInputs;
    port.finish("retained");
    const [done] = (await ended(c, run)).snapshots;
    assert.equal(done.status, "completed");
    assert.equal(c.reader.getResult(run.run_id).text, "retained");
    assert.deepEqual(done.discarded_inputs, []);
    assert.equal(done.unavailable_reason, "input_cleanup_uncertain");
    assert.match(done.cleanup_errors[0], /INVALID_CLEARED_INPUTS/);
    assert.equal(port.disposed, 1);
    assert.equal(done.owner_blocked, false, "confirmed disposal keeps healthy peers usable");
    await assert.rejects(c.submit("reuse", { resume: run.agent_id, prompt: "again" }), {
      code: "AGENT_UNAVAILABLE",
    });
  });
}

for (const source of ["run", "clearInputs"]) {
  test(`another Hearth copy's ${source} failure retires the Agent without losing Run usage`, async (t) => {
    const { c, run, port } = await running(t);
    const fault = new other.SessionUnavailableError("offline", "disconnected");
    assert(!(fault instanceof SessionUnavailableError));
    const usage = charge();
    if (source === "run") {
      fault.usage = usage;
      port.calls[0].done.reject(fault);
    } else {
      port.callbacks.runtime({ activity: "generating", usage });
      port.clearInputs = () => {
        throw fault;
      };
      port.finish();
    }
    const [done] = (await ended(c, run)).snapshots;
    assert.equal(done.status, source === "run" ? "failed" : "completed");
    assert.equal(done.unavailable_reason, "offline");
    assert.equal(done.owner_blocked, false);
    assert.equal(port.disposed, 1);
    assert.deepEqual(done.usage, usage);
    assert.deepEqual(c.drainUsage(), usage);
    assert.equal(c.drainUsage(), undefined);
    await assert.rejects(c.submit("resume", { resume: run.agent_id, prompt: "again" }), {
      code: "AGENT_UNAVAILABLE",
    });
  });
}

test("unreadable failure usage keeps the observed floor partial and cannot strand finalization", async (t) => {
  const { c, run, port } = await running(t);
  port.callbacks.runtime({ activity: "generating", usage: charge() });
  const fault = new other.SessionUnavailableError("offline", "disconnected");
  Object.defineProperty(fault, "usage", {
    get() {
      throw new Error("unreadable bill");
    },
  });
  port.calls[0].done.reject(fault);
  const [done] = (await ended(c, run)).snapshots;
  assert.equal(done.status, "failed");
  assert.equal(done.unavailable_reason, "offline");
  assert.deepEqual(c.drainUsage(), { ...charge(), partial: [...USAGE_COMPONENTS] });
  assert.equal(c.stats().reserved_output_chars, 0);
});

for (const source of ["settled", "unavailable"]) {
  test(`a rowless ${source} marker preserves the observed amount and partial components`, async (t) => {
    const { c, run, port } = await running(t);
    port.callbacks.runtime({ activity: "generating", usage: charge() });
    const usage = { ...emptyLedger(), partial: ["cost", "input", "bad", "input"] };
    if (source === "unavailable") {
      const fault = new other.SessionUnavailableError("offline", "disconnected");
      fault.usage = usage;
      port.calls[0].done.reject(fault);
    } else {
      port.calls[0].done.resolve({
        kind: "success",
        output: { text: "", total_chars: 0, truncated: false },
        usage,
      });
    }
    const [done] = (await ended(c, run)).snapshots;
    assert.equal(done.status, source === "settled" ? "completed" : "failed");
    const expected = { ...charge(), partial: ["input", "cost"] };
    assert.deepEqual(done.usage, expected);
    assert.deepEqual(c.drainUsage(), expected);
    assert.equal(c.drainUsage(), undefined);
  });
}

for (const boundary of ["begin", "finish"]) {
  test(`another Hearth copy's parent history ${boundary} failure blocks new work`, async (t) => {
    const fault = new other.ParentHistoryError("shared write failed");
    assert(!(fault instanceof ParentHistoryError));
    const { controller: c, ports } = await fixture(t, {
      history(point) {
        if (point === boundary) throw fault;
      },
    });
    const run = await c.submit("first", task("first"));
    if (boundary === "finish") {
      await until(() => ports[0]?.streaming);
      ports[0].finish();
    }
    const [done] = (await ended(c, run)).snapshots;
    assert.equal(done.status, boundary === "begin" ? "failed" : "completed");
    assert.equal(done.owner_blocked, true);
    assert.match(done.owner_error, /shared write failed/);
    await assert.rejects(c.submit("peer", task("peer")), { code: "OWNER_PARENT_UNAVAILABLE" });
    assert.equal(ports.length, 1);
    assert.equal((await c.shutdown()).closed, true);
  });
}
