import assert from "node:assert/strict";
import test from "node:test";
import { OwnerController } from "../../../dist/packages/hearth/core/index.js";
import {
  FakePort,
  ended,
  errorCode,
  fixture,
  task,
  tick,
  until,
} from "../../support/controller-fixture.mjs";

// Real Owner, lease and scheduler with synthetic session ports.
async function asking(f, options = {}) {
  const run = await f.controller.submit("worker-question", task("Investigate", options));
  await until(() => f.ports[0]?.streaming);
  const port = f.ports[0];
  port.callbacks.question("Which evidence should I use?");
  port.finish("waiting for parent");
  await ended(f.controller, run);
  const token = f.controller.view(run.run_id).question_id;
  assert.match(token, /^q_[0-9a-f]{32}$/);
  return { run, port, token };
}

const settleTicks = async () => {
  for (let i = 0; i < 20; i++) await tick();
};

test("an answer interrupted in its prepare hook is not admitted and keeps the question", async (t) => {
  const abort = new AbortController();
  const f = await fixture(t);
  const c = f.controller,
    { run, port, token } = await asking(f);
  const agent = c.agents.get(run.agent_id);
  const snapshot = () => ({
    queue: [...c.queue],
    requests: structuredClone([...c.requests]),
    records: [...c.runs.values()].map((value) => structuredClone(value.record)),
    question: structuredClone(agent.question),
    current: agent.current,
    output: [c.retainedOutputChars, c.reservedOutputChars],
    events: [...f.events],
    calls: port.calls.length,
  });
  const before = snapshot();
  let prepared = 0;
  await assert.rejects(
    c.answer("answer", run.agent_id, token, "Use version 2.", {
      signal: abort.signal,
      prepare() {
        prepared++;
        abort.abort();
      },
    }),
    errorCode("TOOL_INTERRUPTED"),
  );
  assert.equal(prepared, 1, "the answer reached its prepare hook");
  assert.deepEqual(snapshot(), before);
  assert.equal(c.view(run.run_id).question_id, token);

  const answer = await c.answer("answer", run.agent_id, token, "Use version 2.");
  assert.equal(answer.enqueue_sequence, run.enqueue_sequence + 1);
  await until(() => port.calls.length === 2);
  port.finish("done");
  await ended(c, answer);
});

for (const fault of [false, true])
  test(`no Run starts inside its own ${fault ? "failing " : ""}submit notice when a consumer reenters and pumps`, async (t) => {
    let armed = false,
      c,
      held,
      startedInNotice;
    const f = await fixture(t, {
      controller: {
        concurrency: 2,
        onContextChange(event) {
          f.events.push(event);
          if (!armed || event.kind !== "submit") return;
          armed = false;
          c.stop(held.run_id); // Settles synchronously and pumps with a free slot.
          startedInNotice = c.runs.get(event.run_id).record.status !== "queued";
          if (fault) throw new Error("synthetic notice failure");
        },
      },
    });
    c = f.controller;
    const first = await c.submit("first", task("occupies one slot", { name: "oak" }));
    await until(() => f.ports[0]?.streaming);
    held = await c.submit(
      "held",
      task("blocked by its dependency", { name: "held", after: [first.run_id] }),
    );
    armed = true;
    const subject = await c.submit("subject", task("must wait for its notice", { name: "elm" }));
    assert.equal(startedInNotice, false);
    if (fault) {
      await ended(c, subject);
      await settleTicks();
      assert.equal(c.view(subject.run_id).outcome.reason, "context_change_failed");
      assert.equal(f.ports.length, 1, "a failed notice must not start a session factory");
      assert(
        !f.ports.some((port) => port.calls.some((call) => call.identity.run_id === subject.run_id)),
      );
    } else {
      await until(() => f.ports[1]?.streaming);
      assert.equal(f.ports[1].calls[0].identity.run_id, subject.run_id);
      f.ports[1].finish("ok");
      await ended(c, subject);
    }
    f.ports[0].finish("done");
    await ended(c, first);
  });

const ownerIdentity = ({ owner_id, generation }) => ({ owner_id, generation });

for (const key of ["owner_id", "generation"])
  test(`changing lease ${key} does not change Run identity or lose execution exit`, async (t) => {
    const identity = { owner_id: "opening-owner", generation: "opening-generation" };
    const live = { ...identity },
      reads = [],
      ports = [],
      events = [],
      history = [];
    let held = true,
      probes = 0,
      closes = 0,
      leaseReads = 0;
    const lease = {
      get owner_id() {
        assert.equal(this, lease);
        assert(probes > 0, "identity is read from the checked lease");
        reads.push("owner_id");
        return live.owner_id;
      },
      get generation() {
        assert.equal(this, lease);
        reads.push("generation");
        return live.generation;
      },
      assertHeld() {
        assert.equal(this, lease);
        assert(held);
        probes++;
      },
      close() {
        assert.equal(this, lease);
        assert(held);
        held = false;
        closes++;
      },
    };
    const controller = await OwnerController.open({
      get owner() {
        assert.equal(++leaseReads, 1, "never select a replacement lease");
        return lease;
      },
      concurrency: 1,
      onContextChange(event) {
        assert.equal(this.owner, lease, "the host callback retains its port receiver");
        events.push(event);
      },
      async createSession() {
        assert.equal(this.owner, lease);
        const port = new FakePort();
        ports.push(port);
        port.history = {
          async begin(run) {
            history.push(run);
            return { ...run, session_id: port.session_id, start_entry_id: "start" };
          },
          async finish(ref) {
            history.push(ref);
            return { ...ref, end_entry_id: "end" };
          },
        };
        return port;
      },
    });
    t.after(async () => {
      for (const port of ports) if (port.streaming) port.finish("fixture drained", "aborted");
      assert.equal((await controller.shutdown()).closed, true);
      assert.equal(closes, 1);
    });
    assert.deepEqual(reads, ["owner_id", "generation"]);
    const reader = controller.reader;
    const first = await controller.submit("first", task("Run before lease metadata changes"));
    await until(() => ports[0]?.streaming);
    live[key] = "drifted";
    controller.identity[key] = "mutated projection";
    reader.identity[key] = "mutated reader projection";
    assert.deepEqual(controller.identity, identity);
    assert.deepEqual(reader.identity, identity);
    assert.throws(() => reader.view("unknown-run"), {
      code: "RUN_NOT_FOUND",
      details: { run_id: "unknown-run", owner_id: identity.owner_id },
    });
    await assert.rejects(controller.release("unknown-agent"), {
      code: "AGENT_NOT_FOUND",
      details: { agent_id: "unknown-agent", owner_id: identity.owner_id },
    });
    controller.steer(first.run_id, "Keep going");
    await until(() => ports[0].inputs.length === 1);
    const second = await controller.submit("second", task("Run after lease metadata changes"));
    assert.equal(second.status, "queued");
    ports[0].finish("first result");
    await ended(controller, first);
    await until(() => ports[1]?.streaming);
    ports[1].finish("second result");
    await ended(controller, second);
    assert.equal(reader.stats().active, 0);
    assert.equal(reader.stats().finalizing, 0);
    assert.equal(reader.stats().reserved_output_chars, 0);
    assert.deepEqual(
      events.map((event) => event.kind),
      ["submit", "steer", "submit"],
    );
    assert.equal(history.length, 4, "both Runs wrote begin and end boundaries");
    for (const fact of [...events, ...history, ...ports.map((port) => port.calls[0].identity)])
      assert.deepEqual(ownerIdentity(fact), identity);
    for (const [run, result] of [
      [first, "first result"],
      [second, "second result"],
    ]) {
      assert.deepEqual(ownerIdentity(run), identity);
      const settled = reader.view(run.run_id);
      assert.deepEqual(ownerIdentity(settled), identity);
      assert.equal(settled.status, "completed");
      assert.equal(settled.execution_exited, true);
      assert.equal(settled.history_ref.end_entry_id, "end");
      assert.equal(reader.getResult(run.run_id).text, result);
    }
    assert.deepEqual(reads, ["owner_id", "generation"], "no post-open lease identity reads");
  });

for (const [kind, cleanupFails] of [
  ["throwing", false],
  ["throwing", true],
  ["malformed", false],
])
  test(`${kind} open identity rolls back the checked lease (cleanup fails: ${cleanupFails})`, async () => {
    const steps = [],
      identityError = new Error("fixture unreadable generation"),
      closeError = new Error("fixture could not close checked lease");
    const lease = {
      owner_id: "rollback-owner",
      get generation() {
        assert.equal(this, lease);
        steps.push("identity");
        if (kind === "throwing") throw identityError;
        return { mutable: true };
      },
      assertHeld() {
        assert.equal(this, lease);
        steps.push("check");
      },
      close() {
        assert.equal(this, lease);
        steps.push("close");
        if (cleanupFails) throw closeError;
      },
    };
    await assert.rejects(
      OwnerController.open({ owner: lease, createSession: () => assert.fail("no session") }),
      (error) => {
        if (cleanupFails) {
          assert(error instanceof AggregateError);
          assert.deepEqual(error.errors, [identityError, closeError]);
          assert.equal(error.cause, closeError);
        } else if (kind === "throwing") assert.equal(error, identityError);
        else assert.equal(error.code, "INVALID_OWNER_IDENTITY");
        return true;
      },
    );
    assert.deepEqual(steps, ["check", "identity", "close"]);
  });

test("stable Owner identity does not replace live lease checks or confirm an uncertain close", async () => {
  const identity = { owner_id: "stable-owner", generation: "stable-generation" };
  const lost = new Error("fixture lost lease"),
    closeError = new Error("fixture lease close unconfirmed");
  let closes = 0,
    ends = 0;
  const lease = {
    ...identity,
    assertHeld() {},
    close() {
      assert.fail("close must look up the live lease method");
    },
  };
  const port = new FakePort();
  port.history = {
    async begin(run) {
      return { ...run, session_id: port.session_id, start_entry_id: "start" };
    },
    async finish() {
      ends++;
    },
  };
  const controller = await OwnerController.open({ owner: lease, createSession: async () => port });
  const run = await controller.submit("running", task("Run with a held lease"));
  await until(() => port.streaming);
  lease.assertHeld = function () {
    assert.equal(this, lease);
    throw lost;
  };
  assert.deepEqual(controller.reader.identity, identity);
  assert.throws(
    () => controller.steer(run.run_id, "Do not send"),
    (error) => error === lost,
  );
  await assert.rejects(
    controller.submit("new", task("Do not admit")),
    errorCode("OWNER_INTERNAL_ERROR"),
  );
  assert.equal(controller.stats().runs, 1);
  assert.deepEqual(port.inputs, []);
  port.finish("existing output");
  await ended(controller, run);
  assert.equal(controller.stats().active, 0);
  assert.equal(controller.view(run.run_id).execution_exited, true);
  assert.match(controller.view(run.run_id).history_error, /fixture lost lease/);
  assert.equal(controller.getResult(run.run_id).text, "existing output");
  assert.equal(ends, 0, "lost authority cannot append Run end");
  lease.close = function () {
    assert.equal(this, lease);
    closes++;
    throw closeError;
  };
  await assert.rejects(controller.shutdown(), (error) => error === closeError);
  const report = await controller.shutdown();
  assert.equal(report.closed, false);
  assert.equal(report.cleanup_uncertain, true);
  assert.equal(closes, 1, "uncertain release is never tried again");
});

test("answer lease probes never let a reentrant adapter release the worker or commit a stale plan", async (t) => {
  for (let target = 1; ; target++) {
    let ran = false;
    await t.test(`reentry at probe ${target}`, async (t) => {
      const f = await fixture(t),
        c = f.controller,
        { run, port, token } = await asking(f, { name: "cedar" });
      const assertHeld = f.owner.assertHeld.bind(f.owner);
      let probes = 0,
        refusal;
      f.owner.assertHeld = () => {
        if (++probes === target) {
          ran = true;
          try {
            c.release(run.agent_id);
          } catch (error) {
            refusal = error.code;
          }
        }
        return assertHeld();
      };
      let outcome;
      try {
        outcome = await c.answer("answer", run.agent_id, token, "Use version 2.").then(
          (view) => ({ view }),
          (error) => ({ error }),
        );
        if (outcome.view)
          await until(() => port.streaming || c.view(outcome.view.run_id).phase === "settled");
      } finally {
        f.owner.assertHeld = assertHeld;
      }
      if (!ran) {
        assert(outcome.view, "with no reentry the answer is admitted");
        assert.equal(port.calls[1]?.identity.run_id, outcome.view.run_id);
        port.finish("done");
        assert.equal((await ended(c, outcome.view)).snapshots[0].status, "completed");
        return;
      }
      assert.equal(refusal, "OBSERVATION_REENTRANCY");
      const worker = c.agents.get(run.agent_id);
      assert.equal(worker.unavailable, undefined, "the worker was not released or quarantined");
      assert.equal(worker.resident, true);
      assert.equal(port.disposed, 0);
      assert.equal(f.ports.length, 1, "an answer never creates a separate Agent session");
      if (outcome.error) {
        assert.equal(outcome.error.code, "OBSERVATION_REENTRANCY");
        assert.notEqual(c.stats().internal_error, undefined);
        assert.equal(c.stats().runs, 1);
        assert.equal(c.requests.has("answer"), false);
        assert.equal(worker.current, undefined);
        assert.equal(worker.question?.run_id, run.run_id, "the question was not reserved");
        assert.equal(port.calls.length, 1);
      } else {
        assert.equal(c.stats().runs, 2);
        assert.equal(outcome.view.agent_id, run.agent_id);
        if (port.streaming) {
          assert.equal(port.calls[1].identity.run_id, outcome.view.run_id);
          port.finish("done");
          assert.equal((await ended(c, outcome.view)).snapshots[0].status, "completed");
        } else {
          const blocked = (await ended(c, outcome.view)).snapshots[0];
          assert.equal(blocked.status, "failed");
          if (blocked.execution_elapsed_ms === undefined) {
            assert.equal(blocked.outcome.reason, "owner_blocked");
            assert.equal(blocked.outcome.error, "OWNER_INTERNAL_ERROR");
          } else {
            // A later lease probe can fail during initialization, before port.run.
            assert.equal(blocked.outcome.reason, "execution_error");
            assert.match(blocked.outcome.error, /OBSERVATION_REENTRANCY/);
          }
          assert.notEqual(c.stats().internal_error, undefined);
          assert.equal(port.calls.length, 1);
        }
      }
    });
    if (!ran) break;
    assert(target < 50, "probe inventory is bounded");
  }
});
