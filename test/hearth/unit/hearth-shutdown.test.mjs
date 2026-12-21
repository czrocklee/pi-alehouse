import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import { OwnerController, boundedOutput } from "../../../dist/packages/hearth/core/index.js";

// Memory-only host. Stop, execution exit and confirmed disposal are distinct facts.
async function running({ close = () => {}, onContextChange, mono = () => 42 } = {}) {
  const started = Promise.withResolvers();
  const exit = Promise.withResolvers();
  const disposing = Promise.withResolvers();
  const disposed = Promise.withResolvers();
  const calls = [];
  const owner = await OwnerController.open({
    owner: {
      owner_id: "test owner",
      generation: "test generation",
      assertHeld() {},
      close() {
        calls.push("close");
        return close();
      },
    },
    clock: { mono }, // Not the caller's deadline clock.
    onContextChange,
    createSession: async () => ({
      session_id: "test session",
      async run(_prompt, callbacks) {
        callbacks.inputEntered();
        started.resolve();
        await exit.promise;
        calls.push("exit");
        return { kind: "aborted", output: boundedOutput("", 64) };
      },
      canInput: () => false,
      steer: async () => false,
      stop: async () => {
        calls.push("stop");
      },
      clearInputs: () => [],
      dispose() {
        calls.push("dispose");
        disposing.resolve();
        return disposed.promise;
      },
    }),
  });
  const { run_id } = await owner.submit("run", {
    prompt: "wait",
    description: "wait",
    spec: { cwd: "/fixture", provider: "synthetic", role: "test" },
  });
  await started.promise;
  return { owner, run_id, exit, disposing, disposed, calls };
}
const clean = { shutdownExited: true, errors: [] };

test("last waiter times out; execution and disposal then prove a single background close", async () => {
  const h = await running();
  const waiting = h.owner.shutdown(0);
  assert.equal(h.owner.view(h.run_id).stop_reason, "stop_requested");
  assert.throws(() => h.owner.assertOwnerAvailable(), { code: "OWNER_CLOSED" });
  const expired = await waiting;
  assert.equal(expired.closed, false);
  assert.deepEqual(h.calls, ["stop"]);
  h.exit.resolve();
  await h.disposing.promise;
  assert.deepEqual(h.calls, ["stop", "exit", "dispose"]);
  assert.equal(h.owner.stats().closed, false);
  h.disposed.resolve(clean);
  await nextTurn(); // Do not drive the drain by calling shutdown a second time.
  assert.equal(h.owner.stats().closed, true);
  assert.equal(expired.closed, false, "the timeout is not retroactive confirmation");
  assert.equal((await h.owner.shutdown(0)).closed, true);
  assert.deepEqual(h.calls, ["stop", "exit", "dispose", "close"]);
});

test("a reentrant stop waiter and a later waiter each keep their own bound", async () => {
  let reentered;
  const h = await running({
    onContextChange({ kind }) {
      if (kind === "stop") reentered = h.owner.shutdown(0);
    },
  });
  const first = h.owner.shutdown(2000);
  assert(reentered, "stop remains synchronous");
  assert.equal((await reentered).closed, false);
  h.exit.resolve();
  await h.disposing.promise;
  assert.equal((await h.owner.shutdown(0.5)).closed, false);
  const later = h.owner.shutdown(2000);
  h.disposed.resolve(clean);
  assert.equal((await first).closed, true);
  assert.equal((await later).closed, true);
  assert.deepEqual(h.calls, ["stop", "exit", "dispose", "close"]);
});

for (const stopBy of ["stop", "shutdown"]) {
  test(`${stopBy} still stops and drains when the diagnostic clock fails`, async (t) => {
    let unavailable = false;
    const h = await running({
      mono() {
        if (unavailable) throw new Error("fixture diagnostic clock unavailable");
        return 1e12; // A different origin from performance.now().
      },
    });
    t.after(() => {
      h.exit.resolve();
      h.disposed.resolve(clean);
    });
    const reader = h.owner.reader;
    unavailable = true;
    const first = stopBy === "stop" ? h.owner.stop(h.run_id, { source: "user" }) : undefined;
    if (first) {
      assert.equal(first.already_stopping, false);
      assert.equal(first.snapshot.status, "stopping");
    }
    const expired = await h.owner.shutdown(0);
    assert.equal(expired.closed, false);
    assert.equal(expired.active, 1);
    assert.deepEqual(h.calls, ["stop"]);
    const repeat = h.owner.stop(h.run_id, { source: "user" });
    assert.equal(repeat.already_stopping, true);
    const source = stopBy === "stop" ? "user" : undefined;
    assert.equal(repeat.snapshot.stop_source, source);
    assert.equal(reader.view(h.run_id).execution_exited, false);

    // The stop mark was taken while the clock threw. A recovered clock cannot
    // be subtracted from that native mark; the whole interval uses one origin.
    unavailable = false;
    const [stopping] = reader.stats().stopping;
    assert.ok(stopping.elapsed_ms > 0 && stopping.elapsed_ms < 1e9);
    unavailable = true;
    assert.ok(reader.stats().reserved_output_chars > 0);
    assert.equal(await h.owner.waitForRuns([h.run_id], { mode: "all", timeout_ms: 0 }), "timeout");

    const closing = h.owner.shutdown(1000);
    h.exit.resolve();
    assert.equal(await h.owner.waitForRuns([h.run_id], { mode: "all", timeout_ms: 1000 }), "ready");
    await nextTurn();
    const settled = reader.view(h.run_id);
    assert.equal(settled.status, "stopped");
    assert.equal(settled.execution_exited, true);
    assert.equal(settled.outcome.stop_source, source);
    assert.ok(settled.execution_elapsed_ms > 0 && settled.execution_elapsed_ms < 1e9);
    assert.deepEqual(settled.cleanup_errors, []);
    assert.equal(reader.stats().reserved_output_chars, 0);
    assert.equal(reader.stats().active, 0);
    assert.equal(reader.stats().closed, false, "pending disposal still owns the lease");
    assert.deepEqual(h.calls, ["stop", "exit", "dispose"]);

    h.disposed.resolve(clean);
    const report = await closing;
    assert.equal(report.closed, true);
    assert.equal(report.cleanup_uncertain, false);
    assert.equal(reader.stats().closed, true);
    assert.deepEqual(h.calls, ["stop", "exit", "dispose", "close"]);
  });
}

for (const waiting of [false, true]) {
  test(`lease rejects after timeout, with ${waiting ? "two" : "no"} callers still waiting`, async () => {
    const h = await running({ close: () => Promise.reject(new Error("async lease fixture")) });
    assert.equal((await h.owner.shutdown(0)).closed, false);
    h.exit.resolve();
    await h.disposing.promise;
    const checked = waiting
      ? [1, 2].map(() =>
          assert.rejects(h.owner.shutdown(2000), {
            code: "INVALID_LEASE_CLOSE_RESULT",
          }),
        )
      : [];
    h.disposed.resolve(clean);
    await Promise.all(checked);
    await nextTurn(); // node:test fails an unobserved rejection, even without active waiters.
    const state = h.owner.stats();
    assert.equal(state.closed, false);
    assert.equal(state.cleanup_uncertain, true);
    assert.match(state.internal_error, /INVALID_LEASE_CLOSE_RESULT/);
    assert.deepEqual(await h.owner.shutdown(0), state);
    assert.deepEqual(h.calls, ["stop", "exit", "dispose", "close"]);
  });
}

test("only callers waiting on the failed close receive the original thrown value", async () => {
  const failure = new Error("test lease close failed");
  const h = await running({
    close() {
      throw failure;
    },
  });
  const pending = Promise.allSettled([h.owner.shutdown(1000), h.owner.shutdown(1000)]);
  h.exit.resolve();
  await h.disposing.promise;
  h.disposed.resolve(clean);
  for (const result of await pending) {
    assert.equal(result.status, "rejected");
    assert.equal(result.reason, failure);
  }
  assert.equal((await h.owner.shutdown(0)).cleanup_uncertain, true);
  assert.deepEqual(h.calls, ["stop", "exit", "dispose", "close"]);
});

test("a blank lease failure cannot reenter the Owner or leave an empty shutdown diagnostic", async () => {
  let refusal;
  const failure = {
    toString() {
      try {
        h.owner.latchParentHistoryFailure("not a history fault");
      } catch (error) {
        refusal = error.code;
      }
      return "";
    },
  };
  const h = await running({
    close() {
      throw failure;
    },
  });
  const closing = assert.rejects(h.owner.shutdown(), (error) => error === failure);
  h.exit.resolve();
  h.disposed.resolve(clean);
  await closing;
  assert.equal(refusal, "OBSERVATION_REENTRANCY");
  assert.equal(h.owner.stats().parent_error, undefined);
  assert.equal(h.owner.view(h.run_id).owner_error, "Unprintable failure");
  assert.equal(h.owner.stats().cleanup_uncertain, true);
});

test("late uncertain disposal never releases the lease or retries disposal", async () => {
  const h = await running();
  assert.equal((await h.owner.shutdown(0)).closed, false);
  h.exit.resolve();
  await h.disposing.promise;
  h.disposed.resolve({ shutdownExited: false, errors: [] });
  await nextTurn();
  const state = h.owner.stats();
  assert.equal(state.closed, false);
  assert.equal(state.cleanup_uncertain, true);
  assert.equal(state.resident, 1);
  assert.deepEqual(await h.owner.shutdown(0), state);
  assert.deepEqual(h.calls, ["stop", "exit", "dispose"]);
});
