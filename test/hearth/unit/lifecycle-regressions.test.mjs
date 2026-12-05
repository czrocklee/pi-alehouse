import assert from "node:assert/strict";
import test from "node:test";
import {
  deferred,
  ended,
  errorCode,
  fixture,
  task,
  until,
} from "../../support/controller-fixture.mjs";

test("history failure preserves live outcome; late cleanup uncertainty still retains resident and owner", async (t) => {
  const {
    controller: c,
    ports,
    owner,
  } = await fixture(t, {
    cleanupUncertainExpected: true,
    history: (point) => {
      if (point === "finish") throw new Error("synthetic journal failure");
    },
  });
  const publisher = c.bindModelCommunication();
  const a = await c.submit("a", task("a", { name: "alpha" }));
  await until(() => ports[0]?.streaming);
  const b = await c.submit("b", task("b", { name: "beta" })),
    queued = await c.submit("queued", task("queued", { name: "queued" }));
  const cleanup = deferred(),
    cleanupEntered = deferred();
  ports[0].dispose = async () => {
    ports[0].disposed++;
    cleanupEntered.resolve();
    await cleanup.promise;
    return { shutdownExited: false, errors: ["late cleanup failure"] };
  };
  ports[0].finish("preserve output");
  await ended(c, a);
  await cleanupEntered.promise;
  assert.equal(c.view(a.run_id).status, "completed");
  assert.equal(c.getResult(a.run_id).text, "preserve output");
  assert.match(c.view(a.run_id).history_error, /journal failure/);
  assert.equal(c.recoverStorage, undefined);
  await until(() => ports[1]?.streaming);
  assert.equal(c.stats().cleaning, 1);
  assert.equal(c.view(b.run_id).execution_exited, false);
  cleanup.resolve();
  await until(() => c.stats().cleanup_uncertain);
  assert.equal(c.view(a.run_id).owner_blocked, true);
  assert(c.view(a.run_id).cleanup_errors.includes("late cleanup failure"));
  assert.equal(c.stats().resident, 3);
  const blocked = (await ended(c, queued)).snapshots[0];
  assert.equal(blocked.status, "failed");
  assert.equal(blocked.outcome.reason, "owner_blocked");
  assert.equal(blocked.outcome.error, "OWNER_CLEANUP_UNCERTAIN");
  assert.equal(blocked.history_ref, undefined);
  assert.equal(ports.length, 2, "never-started work must not open a session");
  const observed = await publisher.publishModelResult(
    { kind: "wait", agent_ids: [queued.agent_id], mode: "all" },
    { validate() {} },
  );
  assert.equal(JSON.parse(observed.content[0].text).reason, "delegation_unavailable");
  await assert.rejects(
    c.submit("new", task("new", { name: "new" })),
    errorCode("OWNER_CLEANUP_UNCERTAIN"),
  );
  await c.release(a.agent_id);
  assert.equal(ports[0].disposed, 1);
  assert.equal(c.stats().resident, 3);
  ports[1].finish("peer drains after uncertainty");
  assert.equal((await ended(c, b)).snapshots[0].status, "completed");
  assert.equal(c.stop(queued.run_id).result, "already_terminal");
  assert.equal(c.view(queued.run_id).outcome.error, "OWNER_CLEANUP_UNCERTAIN");
  assert.equal((await c.shutdown(30)).closed, false);
  assert.equal(owner.held, true, "an unconfirmed shutdown keeps the lease");
});

test("shutdown tracks history finalization and cannot close its lock during IO", async (t) => {
  const gate = deferred(),
    entered = deferred();
  const {
    controller: c,
    ports,
    owner,
  } = await fixture(t, {
    history: async (point) => {
      if (point === "finish") {
        entered.resolve();
        await gate.promise;
      }
    },
  });
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  ports[0].finish("answer");
  await entered.promise;
  assert.equal((await c.shutdown(5)).closed, false);
  assert.equal(owner.held, true, "an unconfirmed shutdown keeps the lease");
  gate.resolve();
  await ended(c, a);
  assert.equal((await c.shutdown()).closed, true);
});

for (const [name, output] of [
  ["empty count", { text: "", total_chars: 0, truncated: false }],
  ["same count with empty body", { text: "", total_chars: 15, truncated: true }],
  [
    "increasing count with different body",
    { text: "replacement text", total_chars: 30, truncated: true },
  ],
]) {
  test(`terminal aborted facts (${name}) cannot erase observed partial output`, async (t) => {
    const { controller: c, ports } = await fixture(t);
    const a = await c.submit("a", task("a"));
    await until(() => ports[0]?.streaming);
    ports[0].callbacks.output({ text: "visible partial", total_chars: 15, truncated: false });
    c.stop(a.run_id);
    ports[0].calls[0].done.resolve({ kind: "aborted", output });
    const result = await ended(c, a);
    assert.equal(result.snapshots[0].status, "stopped");
    assert.equal(result.results[0].text, "visible partial");
    assert.equal(result.results[0].complete, false);
    assert.equal(result.results[0].truncated, true);
    assert(result.snapshots[0].cleanup_errors.includes("EXECUTION_OUTPUT_REGRESSED"));
    assert.equal(result.snapshots[0].resumable, false);
  });
}

test("monotonic timing freezes old Runs; stale callbacks cannot change reuse, snapshots omit inherited body", async (t) => {
  let mono = 0;
  const { controller: c, ports } = await fixture(t, {
    controller: { clock: { mono: () => mono } },
  });
  const input = task("a");
  input.spec = { ...input.spec, context_snapshot: "PRIVATE_SYNTHETIC_SNAPSHOT" };
  const a = await c.submit("a", input);
  await until(() => ports[0]?.streaming);
  const oldCallbacks = ports[0].callbacks;
  mono = 42;
  assert.equal(c.view(a.run_id).elapsed_ms, 42);
  assert.equal(c.view(a.run_id).turn_elapsed_ms, 42);
  oldCallbacks.output({ text: "token", total_chars: 5, truncated: false });
  mono = 50;
  assert.equal(c.view(a.run_id).turn_elapsed_ms, 50);
  ports[0].finish("token final");
  await ended(c, a);
  const finished = c.view(a.run_id);
  assert.equal(finished.elapsed_ms, 50);
  assert.equal(finished.spec.context_mode, "text_snapshot");
  mono = 80;
  const b = await c.submit("b", { resume: a.agent_id, prompt: "b" });
  await until(() => ports[0].calls.length === 2);
  oldCallbacks.turnStart();
  oldCallbacks.output({ text: "STALE", total_chars: 5, truncated: false });
  assert.throws(() => oldCallbacks.question("STALE?"), errorCode("RUN_INPUT_CLOSED"));
  assert.throws(() => oldCallbacks.update("STALE!"), errorCode("RUN_INPUT_CLOSED"));
  assert.equal(c.view(b.run_id).turns, 1);
  assert.equal(c.getResult(b.run_id).text, "");
  mono = 90;
  assert.equal(c.view(b.run_id).turn_elapsed_ms, 10);
  assert.equal(c.view(a.run_id).elapsed_ms, 50);
  ports[0].finish("b");
  await ended(c, b);
  assert.equal(c.view(b.run_id).status, "completed");
  assert.equal(ports[0].calls[1].prompt, "b"); // Snapshot is not prepended on reuse.
});

test("the turn clock measures time since the last turn began, not only an open turn", async (t) => {
  let mono = 0;
  const { controller: c, ports } = await fixture(t, {
    controller: { clock: { mono: () => mono } },
  });
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  mono = 10;
  assert.equal(c.view(a.run_id).turn_elapsed_ms, 10);
  // Between turns the clock keeps running, so a stalled Run still reads its age.
  ports[0].callbacks.turnEnd(true);
  mono = 25;
  assert.equal(c.view(a.run_id).turn_elapsed_ms, 25);
  ports[0].callbacks.turnStart();
  mono = 30;
  assert.equal(c.view(a.run_id).turn_elapsed_ms, 5);
  assert.equal(c.view(a.run_id).turns, 2);
  ports[0].finish("done");
  await ended(c, a);
  assert.equal(c.view(a.run_id).turn_elapsed_ms, undefined);
});

test("invalid non-JSON submissions reject structurally without reserving work", async (t) => {
  const { controller: c, ports } = await fixture(t);
  for (const input of [null, [], { prompt: () => {} }])
    await assert.rejects(c.submit("invalid", input), errorCode("INVALID_SUBMIT"));
  assert.equal(ports.length, 0);
  assert.equal(c.stats().resident, 0);
});
