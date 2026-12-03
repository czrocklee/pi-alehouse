import assert from "node:assert/strict";
import test from "node:test";
import { OwnerController } from "../../../dist/packages/hearth/core/owner-controller.js";
import { ended, task, tick } from "../../support/controller-fixture.mjs";

for (const kind of ["rejected Promise", "custom thenable"]) {
  test(`Owner lease probes and release reject a ${kind} without adopting it`, async () => {
    let thenCalls = 0;
    const invalid = () =>
      kind === "rejected Promise"
        ? Promise.reject(new Error("ASYNC_LEASE_FIXTURE"))
        : { then: () => thenCalls++ };
    const open = (lease) =>
      OwnerController.open({
        owner: { owner_id: "aaaaaaaa", generation: "bbbbbbbb", ...lease },
        createSession: () => assert.fail("invalid authority must not create a child"),
      });

    let rollbackCalls = 0;
    await assert.rejects(
      open({
        assertHeld: invalid,
        close() {
          rollbackCalls++;
          return invalid();
        },
      }),
      (error) => {
        assert(error instanceof AggregateError);
        assert.equal(error.errors[0]?.code, "INVALID_LEASE_ASSERT_HELD_RESULT");
        assert.equal(error.cause?.code, "INVALID_LEASE_CLOSE_RESULT");
        return true;
      },
    );
    assert.equal(rollbackCalls, 1);

    let miswired = false,
      successfulCloses = 0;
    const admission = await open({
      assertHeld: () => (miswired ? invalid() : undefined),
      close() {
        successfulCloses++;
      },
    });
    miswired = true;
    await assert.rejects(admission.submit("blocked", task("No lease proof")), {
      code: "INVALID_LEASE_ASSERT_HELD_RESULT",
    });
    assert.equal(admission.stats().runs, 0);
    miswired = false;
    await assert.rejects(admission.submit("still-blocked", task("Sticky lease fault")), {
      code: "OWNER_INTERNAL_ERROR",
    });
    const closed = await Promise.all([admission.shutdown(), admission.shutdown()]);
    assert(
      closed.every((report) => report.closed),
      "ordinary void close still works",
    );
    assert.equal(successfulCloses, 1, "overlapping shutdowns close a confirmed lease only once");

    let closeCalls = 0;
    const closure = await open({
      assertHeld() {},
      close: () => (++closeCalls === 1 ? invalid() : undefined),
    });
    await assert.rejects(closure.shutdown(), { code: "INVALID_LEASE_CLOSE_RESULT" });
    const report = await closure.shutdown();
    assert.equal(report.closed, false);
    assert.equal(report.cleanup_uncertain, true);
    assert.match(report.internal_error, /INVALID_LEASE_CLOSE_RESULT/);
    assert.equal(closeCalls, 1, "later shutdown cannot retry its way into confirmed closure");
    await tick(); // node:test also fails an unsunk rejection on this turn.
    assert.equal(thenCalls, 0);
  });
}

test("async context-change results are discarded without starting the accepted Runs", async () => {
  let thenCalls = 0,
    sessionStarts = 0,
    usePromise = false;
  const controller = await OwnerController.open({
    owner: { owner_id: "aaaaaaaa", generation: "bbbbbbbb", assertHeld() {}, close() {} },
    createSession() {
      sessionStarts++;
      throw new Error("unexpected child session");
    },
    onContextChange: () =>
      usePromise ? Promise.reject(new Error("ASYNC_CONTEXT_FIXTURE")) : { then: () => thenCalls++ },
  });
  for (const kind of ["thenable", "promise"]) {
    usePromise = kind === "promise";
    const run = await controller.submit(kind, task(`Refused context notification: ${kind}`));
    await ended(controller, run);
    const settled = controller.view(run.run_id);
    assert.equal(settled.status, "failed");
    assert.equal(settled.outcome.reason, "context_change_failed");
  }
  assert.equal((await controller.shutdown()).closed, true);
  await tick();
  assert.equal(sessionStarts, 0);
  assert.equal(thenCalls, 0);
});
