import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { OwnerController } from "../../../dist/packages/hearth/core/index.js";
import { FakePort, ended, errorCode, task, until } from "../../support/controller-fixture.mjs";

// Test the public commands against an in-memory lease and executor, not Steward.
async function openOwner(t, { assertHeld = () => {}, ...options } = {}) {
  const ports = new Map();
  const owner = await OwnerController.open({
    owner: { owner_id: randomUUID(), generation: randomUUID(), assertHeld, close() {} },
    async createSession({ agent_id }) {
      const port = new FakePort();
      port.autoStop = true;
      ports.set(agent_id, port);
      return port;
    },
    ...options,
  });
  t.after(async () => assert.equal((await owner.shutdown(3000)).closed, true));
  return {
    owner,
    async started({ agent_id, run_id }) {
      const current = () => ports.get(agent_id);
      await until(() => current()?.streaming && current().calls.at(-1)?.identity.run_id === run_id);
      return current();
    },
  };
}

async function reportedPair(t) {
  const { owner, started } = await openOwner(t);
  const publisher = owner.bindModelCommunication();
  const runs = [];
  for (const name of ["alpha", "beta"]) {
    const run = await owner.submit(name, task(name, { name }));
    const port = await started(run);
    port.callbacks.update(`${name} report`);
    port.finish();
    await ended(owner, run);
    runs.push(run);
  }
  const publish = async (scope = {}, options = { validate() {} }) => {
    const result = await publisher.publishModelResult(
      { kind: "wait", wait_ms: 0, ...scope },
      options,
    );
    return JSON.parse(result.content[0].text);
  };
  return { owner, runs, publish };
}

test("invalid JS wait scopes cannot consume reports or finished notices; omitted IDs remain Owner-wide", async (t) => {
  const { owner, runs, publish } = await reportedPair(t);
  const [alpha] = runs;
  for (const [label, agent_ids] of [
    ["explicit null", null],
    ["string", alpha.agent_id],
    ["object with slice", { slice: () => undefined }],
    ["non-string array member", [alpha.agent_id, 42]],
    ["array hole", Array(1)],
  ]) {
    await assert.rejects(publish({ agent_ids }), errorCode("INVALID_WAIT"), label);
  }
  for (const run of runs) {
    assert.deepEqual(owner.reader.pendingUpdates(run.run_id), [{ message: `${run.name} report` }]);
  }
  const result = await publish();
  assert.deepEqual(
    result.updates.map(({ message }) => message),
    ["alpha report", "beta report"],
  );
  assert.deepEqual(
    result.also_finished.map(({ agent, task }) => [agent, task]),
    [
      ["alpha", 1],
      ["beta", 1],
    ],
  );
});

test("wait captures indexed Agent IDs before reading options getters", async (t) => {
  const {
    owner,
    runs: [alpha, beta],
    publish,
  } = await reportedPair(t);
  const agent_ids = [alpha.agent_id];
  agent_ids[Symbol.iterator] = function* () {
    yield beta.agent_id;
  };
  const result = await publish(
    { agent_ids },
    {
      get validate() {
        agent_ids[0] = beta.agent_id;
        return () => {};
      },
      get signal() {
        agent_ids[0] = beta.agent_id;
        return undefined;
      },
    },
  );
  assert.equal(agent_ids[0], beta.agent_id, "the getter changed the caller's array");
  assert.deepEqual(
    result.tasks.map(({ agent }) => agent),
    ["alpha"],
  );
  assert.deepEqual(
    result.updates.map(({ message }) => message),
    ["alpha report"],
  );
  assert.deepEqual(owner.reader.pendingUpdates(beta.run_id), [{ message: "beta report" }]);
});

async function asking(owner, started) {
  const run = await owner.submit("ask", task("Check the result", { name: "asker" }));
  const port = await started(run);
  assert.equal(port.callbacks.question("Which result?"), "recorded");
  port.callbacks.update("Evidence is ready");
  port.finish();
  await ended(owner, run);
  const question = owner.reader.pendingQuestion(run.agent_id);
  assert.equal(question.run_id, run.run_id);
  return { run, port, question };
}

test("the outstanding-communication check guards its own admission read against reentry", async (t) => {
  let probe;
  const { owner, started } = await openOwner(t, {
    admission() {
      probe?.();
      return { enabled: true, revision: 0 };
    },
  });
  const run = await owner.submit("live", task("still working"));
  const port = await started(run);
  port.callbacks.update("still owed");
  const reentry = errorCode("OBSERVATION_REENTRANCY");
  probe = () => assert.throws(() => owner.stop(run.run_id), reentry);
  assert.throws(() => owner.hasOutstandingCommunication(), reentry);
  probe = undefined;
  assert.equal(owner.hasOutstandingCommunication(), true);
  assert.equal(owner.reader.view(run.run_id).status, "running");
  assert.deepEqual(owner.reader.pendingUpdates(run.run_id), [{ message: "still owed" }]);
  port.finish();
  await ended(owner, run);
});

test("submit and answer commit only under the original admission revision", async (t) => {
  for (const [operation, boundary] of [
    ["submit", "final lease probe"],
    ["answer", "final lease probe"],
    ["answer", "initial eligibility probes"],
  ]) {
    await t.test(`${operation}: ${boundary}`, async (t) => {
      let route = { enabled: true, revision: 0 };
      let onMono, onLease;
      const { owner, started } = await openOwner(t, {
        admission: () => route,
        assertHeld() {
          const change = onLease;
          onLease = undefined;
          change?.();
        },
        clock: {
          mono() {
            const arm = onMono;
            onMono = undefined;
            arm?.();
            return 0;
          },
        },
      });
      const asker = operation === "answer" ? await asking(owner, started) : undefined;
      const invoke = (text) =>
        asker
          ? owner.answer("next", asker.run.agent_id, asker.question.question_id, text)
          : owner.submit("next", task(text));
      const before = owner.reader.stats();
      const initial = boundary === "initial eligibility probes";
      const changeRoute = () => {
        route = { enabled: false, revision: 1 };
        if (initial) route = { enabled: true, revision: 2 };
      };
      if (initial) {
        onLease = changeRoute;
      } else {
        // Planning samples the monotonic clock just before its final lease
        // probe. Arm that probe without counting unrelated eligibility checks.
        onMono = () => {
          onLease = changeRoute;
        };
      }
      const pending = invoke("Original work");
      if (initial) assert.equal(route.revision, 2, "Off/On during synchronous answer eligibility");
      await assert.rejects(pending, errorCode("DELEGATION_OFF"));
      assert.deepEqual(
        route,
        initial ? { enabled: true, revision: 2 } : { enabled: false, revision: 1 },
      );
      assert.deepEqual(
        owner.reader.stats(),
        before,
        "no Run, request ID or output reservation committed",
      );
      if (asker) {
        assert.deepEqual(owner.reader.pendingQuestion(asker.run.agent_id), asker.question);
        assert.deepEqual(owner.reader.pendingUpdates(asker.run.run_id), [
          { message: "Evidence is ready" },
        ]);
        assert.equal(asker.port.calls.length, 1);
      }

      route = { enabled: true, revision: route.revision + 1 };
      const retry = await invoke("New work, same request ID");
      (await started(retry)).finish();
      await ended(owner, retry);
      assert.equal(owner.reader.stats().runs, before.runs + 1);
    });
  }
});

test("send cannot acquire fresh admission through a prepare getter", async (t) => {
  for (const enabled of [false, true]) {
    await t.test(enabled ? "an enabled revision changes" : "Off at invocation", async (t) => {
      let route = { enabled: true, revision: 0 };
      const { owner, started } = await openOwner(t, { admission: () => route });
      const run = await owner.submit("start", task("Execute the fixture"));
      const port = await started(run);
      const steer = t.mock.method(port, "steer");
      route = { enabled, revision: 1 };
      await assert.rejects(
        owner.send("next", run.agent_id, "Refused input", {
          get prepare() {
            route = { enabled: true, revision: 2 };
            return () => {};
          },
        }),
        errorCode("DELEGATION_OFF"),
      );
      if (enabled) assert.equal(route.revision, 2, "the getter changed the enabled revision");
      assert.equal(steer.mock.callCount(), 0);

      route = { enabled: true, revision: 3 };
      const retry = await owner.send("next", run.agent_id, "New input, same request ID");
      assert.equal(retry.delivery, "steered");
      await until(() => port.inputs.length > 0);
      assert.deepEqual(port.inputs, ["New input, same request ID"]);
    });
  }
});

test("queued send and answer bind prepare identity but let replay and conflict win", async (t) => {
  for (const operation of ["send", "answer"]) {
    await t.test(operation, async (t) => {
      const { owner, started } = await openOwner(t);
      const asker = operation === "answer" ? await asking(owner, started) : undefined;
      const run = asker?.run ?? (await owner.submit("start", task("Execute the fixture")));
      const port = asker?.port ?? (await started(run));
      const steer = t.mock.method(port, "steer");
      const message = "Use this result";
      const invoke = (options, text = message) =>
        asker
          ? owner.answer("next", run.agent_id, asker.question.question_id, text, options)
          : owner.send("next", run.agent_id, text, options);
      const stale = new Error("the original live context became stale");
      let checks = 0;
      const options = {
        live: true,
        prepare() {
          assert.equal(this, options);
          checks++;
          if (!this.live) throw stale;
        },
      };
      const original = options.prepare;
      original.call = () => assert.fail("invoke the captured function, not its call property");
      const pending = invoke(options);
      assert.equal(checks, 0, "capture alone must not execute preparation");
      options.live = false;
      options.prepare = () => assert.fail("the replacement must not run for the queued command");
      await assert.rejects(pending, (error) => error === stale);
      assert.equal(checks, 1);
      assert.deepEqual(port.inputs, []);
      if (asker) assert.deepEqual(owner.reader.pendingQuestion(run.agent_id), asker.question);

      const getterError = new Error("prepare getter failed");
      let reads = 0;
      const throwing = {
        get prepare() {
          reads++;
          throw getterError;
        },
      };
      await assert.rejects(invoke(throwing, "Unaccepted input"), (error) => error === getterError);
      assert.equal(steer.mock.callCount(), 0);
      if (asker) assert.deepEqual(owner.reader.pendingQuestion(run.agent_id), asker.question);

      options.live = true;
      options.prepare = original;
      // The preceding getter failure did not bind the ID: now submit different
      // input with it, and race both matching and mismatched retries in the same turn.
      const [accepted, matching] = await Promise.all([
        invoke(options),
        invoke(throwing),
        assert.rejects(invoke(throwing, "Conflicting input"), errorCode("REQUEST_CONFLICT")),
      ]);
      const readsAfterRace = reads;
      const replay = await invoke(throwing);
      await assert.rejects(invoke(throwing, "Conflicting input"), errorCode("REQUEST_CONFLICT"));
      assert.equal(reads, readsAfterRace, "known replays and conflicts don't read prepare");
      assert.equal(checks, 2);
      if (asker) {
        assert.equal(matching.run_id, accepted.run_id);
        assert.equal(replay.run_id, accepted.run_id);
        (await started(accepted)).finish();
        await ended(owner, accepted);
        assert.equal(owner.reader.stats().runs, 2);
        assert.equal(port.calls.length, 2);
      } else {
        assert.equal(accepted.delivery, "steered");
        for (const retry of [matching, replay]) {
          assert.equal(retry.delivery, "steered");
          assert.equal(retry.view.run_id, run.run_id);
        }
        await until(() => port.inputs.length > 0);
        assert.deepEqual(port.inputs, [message]);
        assert.equal(steer.mock.callCount(), 1);
      }
    });
  }
});
