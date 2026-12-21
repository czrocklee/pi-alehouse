import assert from "node:assert/strict";
import test from "node:test";
import * as local from "../../../dist/packages/hearth/core/ports.js";
import { deferred, fixture, spec, task, tick } from "../../support/controller-fixture.mjs";
import { assertOwnerInvariants } from "../../support/owner-invariants.mjs";

// Exercise both FakePort and the injected errors across ESM module boundaries.
const other = await import("../../../dist/packages/hearth/core/ports.js?other-host");
const { fixture: otherFixture } = await import("../../support/controller-fixture.mjs?other-host");
const outputChars = 64;

// Each lane is ordered, but the lanes share the Owner and its reservations.
// Drain only runnable continuations between steps; promises at the explicit
// gates remain pending. Checking every prefix makes the first failure replayable.
function schedule(seed, check) {
  let state = seed;
  const prefix = [];
  return async (...lanes) => {
    while (lanes.length) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const index = Math.floor((state / 2 ** 32) * lanes.length);
      const step = lanes[index].shift();
      if (!lanes[index].length) lanes.splice(index, 1);
      prefix.push(step.name);
      try {
        await step();
        await tick();
        check();
      } catch (cause) {
        throw new Error(`seed=${seed}, first failing prefix: ${prefix.join(" → ")}`, { cause });
      }
    }
  };
}

async function exercise(t, seed, host, createFixture) {
  const delivery = deferred();
  const history = deferred();
  const disposal = deferred();
  const {
    controller: c,
    owner,
    ports,
  } = await createFixture(t, {
    family: "plain",
    controller: { concurrency: 1, resident_limit: 3, queue_limit: 1, output_chars: outputChars },
    history(point, _record, result) {
      if (point === "finish" && result.text === "journal") return history.promise;
    },
    beforeShutdown() {
      delivery.resolve();
      history.resolve();
      disposal.resolve({ shutdownExited: true, errors: [] });
    },
  });
  const { reader } = c;
  const publisher = c.bindModelCommunication();
  const submit = (name, prompt = name) => c.submit(name, task(prompt, { name }));
  const portFor = (run) => ports.find((port) => port.calls[0]?.identity.agent_id === run.agent_id);

  function assertWaiting(run, reason) {
    assert.deepEqual(
      reader.stats().finalizing_waits?.map(({ run_id, wait }) => [run_id, wait]),
      [[run.run_id, reason]],
    );
  }

  // Expectations come from commands and gate releases, not controller state or notices.
  const expected = new Map();
  const residents = new Set();
  const updates = [];
  const finished = [];

  function expect(run, state) {
    if (!expected.has(run)) {
      residents.add(run.agent_id);
      const prior = [...expected.keys()].filter((row) => row.agent_id === run.agent_id);
      assert.equal(run.task, prior.length + 1);
      assert.equal(run.enqueue_sequence, expected.size + 1);
    }
    expected.set(run, state);
    if (["completed", "needs_input", "failed", "stopped"].includes(state))
      finished.push({ agent: run.name, task: run.task, status: state });
    return run;
  }

  function report(run, port) {
    const message = `${run.name} report`;
    assert.equal(port.callbacks.update(message), 1);
    updates.push({ agent: run.name, task: run.task, message });
  }

  const steps = schedule(seed, () => {
    assertOwnerInvariants(c, "transition");
    const revision = reader.presentationRevision;
    const stats = reader.stats();
    const states = [...expected.values()];
    const count = (status) => states.filter((state) => state === status).length;
    assert.equal(stats.runs, expected.size);
    assert.equal(stats.active, count("running") + count("stopping"));
    assert.equal(stats.queued, count("queued"));
    assert.equal(stats.finalizing, count("finalizing"));
    assert.equal(stats.reserved_output_chars, outputChars * (expected.size - finished.length));
    assert.equal(stats.resident, residents.size);
    assert.equal(stats.cleanup_uncertain, false);
    assert.equal(stats.internal_error, undefined);
    assert.equal(owner.held, !stats.closed);
    assert.deepEqual(
      new Set(reader.listAgents({ include_released: false }).map((row) => row.agent_id)),
      residents,
    );
    for (const [run, state] of expected) {
      const view = reader.getResult(run.run_id).snapshot;
      assert.equal(view.phase === "finalizing" ? view.phase : view.status, state, run.name);
      assert.equal(view.resident, residents.has(run.agent_id));
      assert.deepEqual(
        reader.pendingUpdates(run.run_id),
        updates
          .filter(({ agent, task }) => agent === run.name && task === run.task)
          .map(({ message }) => ({ message })),
      );
    }
    assert.equal(reader.presentationRevision, revision, "inspection must not commit anything");
  });

  let ask, peer;
  await steps([
    async function start() {
      ask = expect(await submit("ask"), "running");
    },
    async function parallelProvider() {
      peer = expect(
        await c.submit(
          "peer",
          task("peer", { name: "peer", spec: { ...spec, provider: "other" } }),
        ),
        "running",
      );
    },
  ]);

  const askPort = portFor(ask);
  const peerPort = portFor(peer);
  let blocker, answer, retry, reuse;
  let original, question, releasing;
  const reply = (id) => c.answer(id, ask.agent_id, question.question_id, "first");

  await steps(
    [
      function askParent() {
        original = askPort.callbacks;
        report(ask, askPort);
        assert.equal(original.question("Which one?"), "recorded");
      },
      async function queuePeer() {
        blocker = expect(await submit("blocker", "busy"), "queued");
        await assert.rejects(submit("full"), { code: "QUEUE_FULL" });
      },
      async function joinBrief() {
        assert.equal((await c.send("join", blocker.agent_id, "early")).delivery, "joined");
      },
      function finishQuestion() {
        askPort.finish("asking");
        expect(ask, "needs_input");
        expect(blocker, "running");
      },
      function inspectWithoutLease() {
        assert.equal(reader.view(blocker.run_id).delivered_updates, 1);
        question = reader.pendingQuestion(ask.agent_id);
        assert.equal(question.text, "Which one?");
        const restore = owner.lose();
        try {
          assert.equal(reader.pendingQuestion(ask.agent_id), undefined);
          assert.equal(reader.view(ask.run_id).resumable, false);
        } finally {
          restore();
        }
        assert.deepEqual(reader.pendingQuestion(ask.agent_id), question);
      },
      async function competingAnswers() {
        const [winner] = await Promise.all([
          reply("winner"),
          assert.rejects(reply("late"), { code: "STALE_ANSWER" }),
        ]);
        answer = expect(winner, "queued");
        assert.equal(reader.pendingQuestion(ask.agent_id), undefined);
      },
      function stopBeforeEntry() {
        c.stop(answer.run_id);
        expect(answer, "stopped");
      },
      async function retryAnswer() {
        assert.equal((await reply("winner")).run_id, answer.run_id);
        assert.deepEqual(reader.pendingQuestion(ask.agent_id), question);
        retry = expect(await reply("retry"), "queued");
      },
      function freeSlot() {
        portFor(blocker).finish("free");
        expect(blocker, "completed");
        expect(retry, "running");
      },
      function staleCallbacks() {
        assert.deepEqual(
          askPort.calls.map(({ identity }) => identity.task),
          [1, 3],
        );
        assert.equal(reader.view(ask.run_id).has_question, false, "entry consumed the token");
        const revision = reader.presentationRevision;
        original.turnStart();
        original.inputEntered();
        assert.throws(() => original.update("late"), { code: "RUN_INPUT_CLOSED" });
        assert.equal(c.stop(ask.run_id).result, "already_terminal");
        assert.equal(reader.presentationRevision, revision);
        assert.equal(askPort.stopped, 0);
        askPort.finish("answered");
        expect(retry, "completed");
      },
      async function reuseAgent() {
        reuse = expect(
          await c.submit("again", { resume: ask.agent_id, prompt: "again" }),
          "running",
        );
      },
      function finishReuse() {
        assert.equal(askPort.calls.at(-1).identity.run_id, reuse.run_id);
        askPort.finish("done");
        expect(reuse, "completed");
      },
      function release() {
        t.mock.method(askPort, "dispose", () => disposal.promise);
        releasing = c.release(ask.agent_id);
      },
      async function confirmRelease() {
        assert.equal(reader.stats().cleaning, 1);
        const refuse = () => c.submit("refused", { resume: ask.agent_id, prompt: "again" });
        await assert.rejects(refuse(), { code: "AGENT_UNAVAILABLE" });
        disposal.resolve({ shutdownExited: true, errors: [] });
        assert.equal((await releasing).released, true);
        residents.delete(ask.agent_id);
        await assert.rejects(refuse(), { code: "AGENT_UNAVAILABLE" });
        assert.equal(askPort.dispose.mock.callCount(), 1);
      },
    ],
    [
      async function send() {
        peerPort.deliveryGate = delivery;
        assert.equal((await c.send("steer", peer.agent_id, "later")).delivery, "steered");
      },
      function update() {
        report(peer, peerPort);
      },
      function stop() {
        c.stop(peer.run_id);
        assert.equal(c.stop(peer.run_id).already_stopping, true);
        expect(peer, "stopping");
      },
      function exit() {
        assert.equal(peerPort.stopped, 1);
        peerPort.finish("partial", "aborted");
        expect(peer, "finalizing");
      },
      async function holdReservation() {
        await assert.rejects(c.release(peer.agent_id), { code: "AGENT_BUSY" });
        assert.equal(peerPort.disposed, 0);
        assertWaiting(peer, "inputs");
      },
      function failDelivery() {
        delivery.reject(new host.SessionUnavailableError("offline", "late refusal"));
        expect(peer, "stopped");
        residents.delete(peer.agent_id);
      },
      function quarantined() {
        assert.equal(reader.view(peer.run_id).unavailable_reason, "offline");
        assert.equal(peerPort.disposed, 1);
      },
    ],
  );

  const publish = async () => {
    const result = await publisher.publishModelResult(
      { kind: "wait", wait_ms: 0 },
      { validate() {} },
    );
    return JSON.parse(result.content[0].text);
  };
  let writer, active, queued;
  await steps([
    async function refuseQuarantined() {
      // A full queue would mask the reuse verdict during the interleaving.
      await assert.rejects(c.submit("retry-peer", { resume: peer.agent_id, prompt: "no" }), {
        code: "AGENT_UNAVAILABLE",
      });
    },
    async function startJournal() {
      writer = expect(
        await c.submit("write", { resume: blocker.agent_id, prompt: "write" }),
        "running",
      );
    },
    function pendingWrite() {
      portFor(blocker).finish("journal");
      expect(writer, "finalizing");
    },
    async function startDuringWrite() {
      assertWaiting(writer, "history");
      active = expect(await submit("live"), "running");
    },
    async function queueDuringWrite() {
      queued = expect(await submit("wait"), "queued");
    },
    function sharedFailure() {
      history.reject(new host.ParentHistoryError("shared write failed"));
      expect(writer, "completed");
      expect(queued, "failed");
      residents.delete(writer.agent_id);
    },
    async function refuseNewWork() {
      assert.equal(reader.getResult(writer.run_id).text, "journal");
      assert.equal(reader.view(queued.run_id).outcome.reason, "owner_blocked");
      assert.equal(ports.length, 4, "no executor for blocked work");
      const blocked = { code: "OWNER_PARENT_UNAVAILABLE" };
      await assert.rejects(submit("new"), blocked);
      await assert.rejects(c.send("new", active.agent_id, "new"), blocked);
    },
    async function publishOnce() {
      const result = await publish();
      assert.equal(result.reason, "delegation_unavailable");
      assert.deepEqual(
        result.updates.map(({ agent, task, message }) => ({ agent, task, message })),
        updates,
      );
      assert.deepEqual(
        result.also_finished.map(({ agent, task, status }) => ({ agent, task, status })),
        finished,
      );
      updates.length = 0;
      const again = await publish();
      assert.equal(again.updates, undefined);
      assert.equal(again.also_finished, undefined);
    },
    async function seal() {
      assert.equal((await c.shutdown(0)).closed, false);
      expect(active, "stopping");
    },
    async function drain() {
      portFor(active).finish("last", "aborted");
      expect(active, "stopped");
      assert.equal((await c.shutdown()).closed, true);
      residents.clear();
    },
  ]);
}

for (const [label, host, createFixture] of [
  ["local", local, fixture],
  ["separate", other, otherFixture],
])
  for (const seed of [0x5eed, 0xc0ffee, 0xdeadbeef])
    test(`Owner transitions (${label} ports, seed=${seed})`, (t) =>
      exercise(t, seed, host, createFixture));
