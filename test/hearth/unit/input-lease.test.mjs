import assert from "node:assert/strict";
import test from "node:test";
import {
  deferred,
  errorCode,
  fixture,
  task,
  tick,
  until,
} from "../../support/controller-fixture.mjs";

const fromUser = { source: "user" };
const lostLease = { message: "OWNER_LEASE_LOST" };

async function started(t) {
  const { controller: c, owner, ports, events } = await fixture(t);
  const run = await c.submit("start", task("start"));
  await until(() => ports[0]?.streaming);
  const [port] = ports;
  return { c, owner, run, port, events, steer: t.mock.method(port, "steer") };
}

function controlLease(t, owner) {
  // Change only the probe result; the fixture still holds its real lock.
  const lease = { lost: false };
  const assertHeld = owner.assertHeld.bind(owner);
  t.mock.method(owner, "assertHeld", () => {
    if (lease.lost) throw new Error(lostLease.message);
    assertHeld();
  });
  return lease;
}

for (const method of ["steer", "send"])
  test(`new ${method} is refused while the lease is lost; inspection and cleanup remain available`, async (t) => {
    const { c, owner, run, port, events, steer } = await started(t);
    const lease = controlLease(t, owner);
    const refuse = (error) =>
      method === "steer"
        ? assert.throws(() => c.steer(run.run_id, "refused", fromUser), error)
        : assert.rejects(c.send("refused", run.agent_id, "refused"), error);

    lease.lost = true;
    assert.equal(c.view(run.run_id).unavailable_reason, "owner_lease_lost");
    assert.equal(c.stats().internal_error, undefined, "a passive view must not latch loss");
    await refuse(lostLease);
    assert.match(c.stats().internal_error, /OWNER_LEASE_LOST/);
    lease.lost = false;
    assert.doesNotThrow(() => owner.assertHeld());
    await refuse(errorCode("OWNER_INTERNAL_ERROR"));
    assert.equal(Object.hasOwn(c.view(run.run_id), "user_steered"), false);
    assert.deepEqual(c.view(run.run_id).discarded_inputs, []);
    assert.deepEqual(
      events.map(({ kind }) => kind),
      ["submit"],
    );
    assert.equal(steer.mock.callCount(), 0);

    lease.lost = true;
    port.autoStop = true;
    assert.equal(c.stop(run.run_id).result, "stop_requested");
    await until(() => c.view(run.run_id).phase === "settled");
    assert.equal(port.stopped, 1);
    assert.equal((await c.release(run.agent_id)).released, true);
    assert.equal(port.disposed, 1);
    assert.equal(c.stats().cleanup_uncertain, false);
  });

test("lease loss after direct steer admission but before handoff never invokes the port", async (t) => {
  const { c, owner, run, port, steer } = await started(t);
  const lease = controlLease(t, owner);
  assert.equal(c.steer(run.run_id, "lost before handoff", fromUser).accepted, true);
  lease.lost = true; // Synchronous admission returned; the delivery microtask has not run.
  await tick();

  assert.equal(steer.mock.callCount(), 0);
  assert.deepEqual(port.inputs, []);
  const view = c.view(run.run_id);
  assert.equal(view.user_steered, true, "the marker is admission, not delivery");
  assert.deepEqual(view.discarded_inputs, ["lost before handoff"]);
  assert.deepEqual(view.cleanup_errors, []);
  assert.match(c.stats().internal_error, /OWNER_LEASE_LOST/);
});

test("a port's deferred validity check refuses lease loss; an accepted send retry never steers again", async (t) => {
  const { c, owner, run, port, events, steer } = await started(t);
  const lease = controlLease(t, owner);
  const parentGate = deferred();
  port.deliveryGate = parentGate;
  const send = (options) => c.send("held-send", run.agent_id, "held parent input", options);
  assert.equal((await send()).delivery, "steered");
  await until(() => steer.mock.callCount() === 1);

  try {
    port.deliveryGate = deferred();
    assert.equal(c.steer(run.run_id, "held user input", fromUser).accepted, true);
    await until(() => steer.mock.callCount() === 2);
    assert.deepEqual(port.inputs, [], "both port calls are waiting before valid()");
    lease.lost = true;
  } finally {
    parentGate.resolve();
  }
  await tick();
  assert.deepEqual(port.inputs, []);
  assert.deepEqual(c.view(run.run_id).discarded_inputs, ["held parent input"]);
  assert.match(c.stats().internal_error, /OWNER_LEASE_LOST/);

  lease.lost = false;
  assert.doesNotThrow(() => owner.assertHeld());
  port.deliveryGate.resolve(); // The second call reaches valid() after apparent recovery.
  await tick();
  const view = c.view(run.run_id);
  assert.deepEqual(view.discarded_inputs, ["held parent input", "held user input"]);
  assert.deepEqual(view.cleanup_errors, []);
  assert.deepEqual(port.inputs, []);

  const replay = await send({ prepare: () => assert.fail("accepted replay must not prepare") });
  assert.equal(replay.delivery, "steered");
  assert.equal(replay.view.run_id, run.run_id);
  await tick();
  assert.equal(steer.mock.callCount(), 2);
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["submit", "steer", "steer"],
  );
});

test("a port cannot stop the Run from its input readiness check", async (t) => {
  const { c, run, port, events, steer } = await started(t);
  const check = t.mock.method(port, "canInput", () => {
    assert.throws(() => c.stop(run.run_id), errorCode("OBSERVATION_REENTRANCY"));
    return true;
  });
  assert.throws(
    () => c.steer(run.run_id, "not accepted", fromUser),
    errorCode("OBSERVATION_REENTRANCY"),
  );
  check.mock.restore();
  assert.equal(c.view(run.run_id).status, "running");
  assert.equal(c.view(run.run_id).user_steered, undefined);
  assert.equal(c.stats().internal_error, undefined, "the adapter probe was not a lease fault");
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["submit"],
  );
  assert.equal(steer.mock.callCount(), 0);
});

test("a caught bad-id reentrant steer still poisons the read-only lease probe", async (t) => {
  const { c, owner, run, events, steer } = await started(t);
  const assertHeld = owner.assertHeld.bind(owner);
  let nestedCode;
  const probe = t.mock.method(owner, "assertHeld", () => {
    try {
      c.steer("no-such-run", "nested steer");
    } catch (error) {
      nestedCode = error.code;
    }
    assertHeld();
  });
  assert.throws(
    () => c.steer(run.run_id, "outer steer", fromUser),
    errorCode("OBSERVATION_REENTRANCY"),
  );
  probe.mock.restore();
  await tick();
  assert.equal(nestedCode, "OBSERVATION_REENTRANCY", "the guard precedes run-id lookup");
  assert.match(c.stats().internal_error, /OBSERVATION_REENTRANCY/);
  assert.equal(Object.hasOwn(c.view(run.run_id), "user_steered"), false);
  assert.deepEqual(
    events.map(({ kind }) => kind),
    ["submit"],
  );
  assert.equal(steer.mock.callCount(), 0);
});
