import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { OrchestrationError, OwnerController } from "../../../dist/packages/hearth/core/index.js";
import { FakePort, until } from "../../support/controller-fixture.mjs";

const task = (prompt, name) => ({
  prompt,
  description: prompt,
  spec: { cwd: "/synthetic-workspace", provider: "fixture" },
  ...(name === undefined ? {} : { name }),
});
const code = (expected, key) => (error) => {
  assert(error instanceof OrchestrationError);
  assert.equal(error.code, expected);
  if (key) assert.equal(error.details.key, key);
  return true;
};
const wait = (owner, ...runs) =>
  owner.waitForRuns(
    runs.map(({ run_id }) => run_id),
    { mode: "all", timeout_ms: 3000 },
  );

// Use real Hearth admission and projection with an in-memory lease/executor.
// No host SDK session, filesystem state, provider or approval integration.
async function openOwner(
  t,
  { configurePort = () => {}, concurrency = 3, clock, admission, onContextChange } = {},
) {
  let held = true;
  const lease = {
    owner_id: randomUUID(),
    generation: randomUUID(),
    assertHeld() {
      assert(held);
    },
    close() {
      assert(held);
      held = false;
    },
  };
  const ports = new Map();
  const owner = await OwnerController.open({
    owner: lease,
    concurrency,
    clock,
    admission,
    onContextChange,
    async createSession(agent) {
      const port = new FakePort();
      configurePort(port, agent, lease);
      ports.set(agent.agent_id, port);
      return port;
    },
  });
  t.after(async () => {
    for (const port of ports.values()) {
      if (port.streaming) port.finish("fixture cleanup", "aborted");
    }
    assert.equal((await owner.shutdown(3000)).closed, true);
    assert.equal(held, false);
  });
  const started = async ({ agent_id, run_id }) => {
    const current = () => ports.get(agent_id);
    await until(() => current()?.streaming && current().calls.at(-1)?.identity.run_id === run_id);
    return current();
  };
  return { owner, lease, started };
}

test("a plain host record snapshots its factory, options and helpers without running getters", async (t) => {
  const port = new FakePort();
  const hostLabel = "fixture-private-host-label";
  let lazyReads = 0;
  const options = {
    owner: { owner_id: "plain", generation: "1", assertHeld() {}, close() {} },
    concurrency: 2,
    hostLabel,
    get label() {
      lazyReads++;
      return this.hostLabel;
    },
    get unrelated() {
      throw new Error("not a Hearth option");
    },
    helper() {
      assert.equal(this.label, hostLabel);
      return port;
    },
    async createSession() {
      assert.equal(this.concurrency, 2);
      return this.helper();
    },
  };
  const owner = await OwnerController.open(options);
  t.after(async () => {
    if (port.streaming) port.finish("fixture cleanup", "aborted");
    assert.equal((await owner.shutdown(3000)).closed, true);
  });
  assert.equal(lazyReads, 0, "open never invokes a host-only accessor");
  options.concurrency = 4;
  options.hostLabel = "replacement label";
  options.helper = () => assert.fail("cannot replace the captured helper");
  options.createSession = () => assert.fail("cannot replace the captured factory");
  const run = await owner.submit("plain", task("plain host"));
  await until(() => port.streaming || owner.reader.view(run.run_id).phase === "settled");
  assert.equal(port.streaming, true, owner.reader.view(run.run_id).outcome?.error);
  port.finish("plain result");
  assert.equal(await wait(owner, run), "ready");
  const view = owner.reader.view(run.run_id);
  assert.equal(view.status, "completed");
  assert(!JSON.stringify(view).includes(hostLabel), "host-only data stays off the read surface");
  assert.equal(owner.reader.getResult(run.run_id).text, "plain result");
  assert.equal(lazyReads, 1, "the callback can deliberately use its host-only accessor");
});

for (const [factory, closeResult] of [
  [undefined, undefined],
  [false, true],
]) {
  test(`open rejects a ${factory === undefined ? "missing" : "non-callable"} factory and checks lease cleanup`, async () => {
    const steps = [];
    const lease = {
      owner_id: "invalid-factory",
      generation: "1",
      assertHeld() {
        assert.equal(this, lease);
        steps.push("check");
      },
      close() {
        assert.equal(this, lease);
        steps.push("close");
        return closeResult;
      },
    };
    const options = {
      get owner() {
        steps.push("owner");
        return lease;
      },
      get createSession() {
        steps.push("factory");
        return factory;
      },
    };
    await assert.rejects(OwnerController.open(options), (error) => {
      if (closeResult !== undefined) {
        assert(error instanceof AggregateError);
        assert.equal(error.errors.length, 2);
        code("INVALID_SESSION_FACTORY")(error.errors[0]);
        assert.equal(error.cause, error.errors[1]);
        return code("INVALID_LEASE_CLOSE_RESULT")(error.cause);
      }
      return code("INVALID_SESSION_FACTORY")(error);
    });
    assert.deepEqual(steps, ["owner", "check", "factory", "close"]);
  });
}

test("the frozen Hearth reader keeps each Run's update FIFO and distinguishes Runs from the Agent roster", async (t) => {
  const { owner, lease, started } = await openOwner(t);
  const reader = owner.reader;
  assert.notEqual(reader, owner);
  assert.equal(owner.reader, reader);
  assert(Object.isFrozen(reader));
  assert.deepEqual(
    new Set(Reflect.ownKeys(reader)),
    new Set([
      "identity",
      "presentationRevision",
      "view",
      "listAgents",
      "listRuns",
      "stats",
      "getResult",
      "pendingUpdates",
      "pendingQuestion",
    ]),
  );
  for (const key of [
    "submit",
    "submitPrepared",
    "answer",
    "send",
    "steer",
    "stop",
    "kill",
    "release",
    "shutdown",
    "waitForRuns",
    "bindModelCommunication",
    "observe",
    "publishModelResult",
    "drainUsage",
    "returnUsage",
    "owner",
    "runs",
    "agents",
  ]) {
    assert.equal(Reflect.has(reader, key), false, `${key} is not a reader capability`);
  }
  assert.equal(Reflect.set(reader, "submit", owner.submit), false);
  const identity = { owner_id: lease.owner_id, generation: lease.generation };
  assert.deepEqual(reader.identity, identity);
  Reflect.set(reader.identity, "generation", "tampered");
  assert.deepEqual(reader.identity, identity);

  // Detached methods work without a controller (or even a reader) as `this`.
  const { view, listAgents, listRuns, stats, getResult, pendingUpdates } = reader;
  assert.deepEqual(listAgents(), []);
  assert.deepEqual(listRuns(), []);
  const initialRevision = reader.presentationRevision;
  const first = await owner.submit("first", task("first", "same-name"));
  const peer = await owner.submit("peer", task("peer", "same-name"));
  const unnamed = await owner.submit("unnamed", task("unnamed"));
  const [firstPort, peerPort, unnamedPort] = await Promise.all([first, peer, unnamed].map(started));
  assert.equal(first.name, peer.name);
  assert.notEqual(first.agent_id, peer.agent_id);
  const waiting = wait(owner, first);
  firstPort.callbacks.update("first notice");
  peerPort.callbacks.update("peer notice");
  firstPort.callbacks.hostFeedback("Host notice about 'read'.");
  unnamedPort.callbacks.update("unnamed notice");
  firstPort.callbacks.update("last first-run notice");
  firstPort.finish("first result");
  peerPort.finish("peer result");
  unnamedPort.finish("unnamed result");
  assert.equal(await waiting, "ready");
  assert.equal(await wait(owner, first, peer, unnamed), "ready");

  const latest = await owner.submit("latest", { resume: first.agent_id, prompt: "follow-up" });
  assert.equal(await started(latest), firstPort);
  firstPort.callbacks.update("later Run notice");
  firstPort.finish("later result");
  assert.equal(await wait(owner, latest), "ready");
  const revision = reader.presentationRevision;
  assert(revision > initialRevision);
  assert.equal(owner.reader, reader);
  assert.deepEqual(
    new Map(listAgents().map((run) => [run.agent_id, run.run_id])),
    new Map([latest, peer, unnamed].map((run) => [run.agent_id, run.run_id])),
  );
  assert.equal(listAgents().length, 3);
  assert.equal(owner.listAgents().length, 3);
  assert.equal(stats().runs, 4);
  assert.deepEqual(
    listRuns().map(({ run_id, task }) => [run_id, task]),
    [
      [first.run_id, 1],
      [peer.run_id, 1],
      [unnamed.run_id, 1],
      [latest.run_id, 2],
    ],
  );
  assert.equal(view(first.run_id).status, "completed");
  assert.equal(getResult(first.run_id).text, "first result");
  assert.equal(getResult(latest.run_id).text, "later result");

  const updates = pendingUpdates(first.run_id);
  assert.match(updates[1].message, /'read'/);
  const expected = [
    { message: "first notice" },
    { message: updates[1].message, source: "host" },
    { message: "last first-run notice" },
  ];
  assert.deepEqual(updates, expected);
  const ownerUpdates = owner.pendingUpdates(first.run_id);
  assert.deepEqual(ownerUpdates, expected);
  assert.notEqual(updates, ownerUpdates);
  for (const [index, update] of updates.entries()) {
    assert.notEqual(update, ownerUpdates[index]);
    Reflect.set(update, "message", "changed outside the Owner");
    Reflect.set(update, "source", "forged");
  }
  Reflect.set(updates, "length", 0);
  assert.deepEqual(pendingUpdates(first.run_id), expected);
  assert.deepEqual(pendingUpdates(peer.run_id), [{ message: "peer notice" }]);
  assert.deepEqual(pendingUpdates(unnamed.run_id), [{ message: "unnamed notice" }]);
  assert.deepEqual(pendingUpdates(latest.run_id), [{ message: "later Run notice" }]);
  assert.equal(view(first.run_id).pending_updates, 3);
  assert.equal(await wait(owner, first, latest), "ready");
  assert.equal(reader.presentationRevision, revision, "reads do not change presentation");
});

test("the bound publisher consumes updates only after validation; reader calls do not", async (t) => {
  const { owner, started } = await openOwner(t);
  const reader = owner.reader;
  const publisher = owner.bindModelCommunication();
  const run = await owner.submit("publish", task("publish", "reporter"));
  const port = await started(run);
  port.callbacks.update("publish me once");
  port.finish("finished result");
  assert.equal(await wait(owner, run), "ready");
  assert.equal(reader.listRuns()[0].status, "completed");
  assert.equal(reader.getResult(run.run_id).text, "finished result");
  assert.deepEqual(reader.pendingUpdates(run.run_id), [{ message: "publish me once" }]);

  const request = { kind: "wait", wait_ms: 0 };
  await assert.rejects(
    publisher.publishModelResult(request, {
      validate() {
        throw new Error("synthetic validator refused");
      },
    }),
    /synthetic validator refused/,
  );
  assert.deepEqual(owner.pendingUpdates(run.run_id), [{ message: "publish me once" }]);
  const result = await publisher.publishModelResult(request, { validate() {} });
  const published = JSON.parse(result.content[0].text);
  assert.deepEqual(
    published.updates.map(({ message }) => message),
    ["publish me once"],
  );
  assert.deepEqual(
    published.also_finished.map(({ agent, task }) => [agent, task]),
    [["reporter", 1]],
  );
  assert.deepEqual(reader.pendingUpdates(run.run_id), []);
  assert.equal(reader.view(run.run_id).pending_updates, 0);
  assert.equal(reader.getResult(run.run_id).text, "finished result");
  const again = await publisher.publishModelResult(request, { validate() {} });
  assert.equal(JSON.parse(again.content[0].text).updates, undefined);
});

test("a pending publisher revalidates the original method with its live options receiver", async (t) => {
  const { owner, started } = await openOwner(t);
  const publisher = owner.bindModelCommunication();
  const run = await owner.submit("validator", task("validator", "reporter"));
  const port = await started(run);
  const request = { kind: "wait", agent_ids: [run.agent_id], wait_ms: 3000 };
  const stale = new Error("original validation became stale");
  let originalChecks = 0,
    replacementChecks = 0;
  const options = {
    live: true,
    validate() {
      assert.equal(this, options);
      originalChecks++;
      if (!this.live) throw stale;
    },
  };
  const pending = publisher.publishModelResult(request, options);
  assert.equal(originalChecks, 1, "validated at entry, then waited");
  const rejected = assert.rejects(pending, (error) => {
    code("OBSERVATION_FAILED")(error);
    assert.equal(error.details.cause, stale);
    return true;
  });

  options.live = false;
  options.validate = function () {
    assert.equal(this, options);
    replacementChecks++;
  };
  const read = { kind: "read", agent_id: run.agent_id };
  const later = await publisher.publishModelResult(read, options);
  assert.equal(JSON.parse(later.content[0].text).reason, "snapshot");
  assert.equal(replacementChecks, 2, "only the later publication binds the replacement");

  port.callbacks.update("still pending after stale validation");
  await rejected;
  assert.equal(originalChecks, 2);
  assert.equal(replacementChecks, 2);
  assert.deepEqual(owner.reader.pendingUpdates(run.run_id), [
    { message: "still pending after stale validation" },
  ]);
  const fresh = await publisher.publishModelResult(read, options);
  assert.equal(
    JSON.parse(fresh.content[0].text).updates[0].message,
    "still pending after stale validation",
  );
  assert.deepEqual(owner.reader.pendingUpdates(run.run_id), []);
});

test("reusing a pending wait's request as a read cannot change its scope or expose an in-flight question", async (t) => {
  const { owner, started } = await openOwner(t);
  const publisher = owner.bindModelCommunication();
  const run = await owner.submit("original", task("original", "reporter"));
  const other = await owner.submit("other", task("other", "peer"));
  const port = await started(run);
  await started(other);
  const request = { kind: "wait", agent_ids: [run.agent_id], wait_ms: 3000 };
  const options = { validate() {} };
  const pending = publisher.publishModelResult(request, options);

  request.agent_ids[0] = other.agent_id;
  delete request.agent_ids;
  delete request.wait_ms;
  Object.assign(request, { kind: "read", agent_id: other.agent_id });
  const later = JSON.parse((await publisher.publishModelResult(request, options)).content[0].text);
  assert.equal(later.reason, "snapshot");
  assert.deepEqual(
    later.tasks.map(({ agent }) => agent),
    ["peer"],
  );

  assert.equal(port.callbacks.question("Which option?"), "recorded");
  port.callbacks.update("wake original wait");
  const original = JSON.parse((await pending).content[0].text);
  assert.equal(original.reason, "update");
  assert.deepEqual(
    original.tasks.map(({ agent }) => agent),
    ["reporter"],
  );
  assert.equal(original.tasks[0].status, "running");
  assert.equal(original.tasks[0].question, undefined);
  assert.equal(original.tasks[0].question_id, undefined);
  assert.equal(original.updates[0].message, "wake original wait");
  assert.deepEqual(owner.reader.pendingUpdates(run.run_id), []);

  port.finish();
  assert.equal(await wait(owner, run), "ready");
  const settled = await publisher.publishModelResult(
    { kind: "wait", agent_ids: [run.agent_id], wait_ms: 0 },
    options,
  );
  const question = JSON.parse(settled.content[0].text);
  assert.equal(question.reason, "question");
  assert.equal(question.tasks[0].question, "Which option?");
  assert.match(question.tasks[0].question_id, /^q_[0-9a-f]{32}$/u);
});

test("reader rejects swallowed synchronous effects from an option getter or host clock", async (t) => {
  let onClock;
  const { owner, started } = await openOwner(t, {
    clock: {
      mono() {
        onClock?.();
        return performance.now();
      },
    },
  });
  const reader = owner.reader;
  const run = await owner.submit("guard", task("guarded read"));
  const port = await started(run);
  const { run_id } = run;
  const reentrancy = code("OBSERVATION_REENTRANCY");
  let nestedRefusals = 0;
  const attempt = (effect) => {
    try {
      effect();
    } catch (error) {
      reentrancy(error);
      nestedRefusals++;
    }
  };
  const revision = reader.presentationRevision;
  assert.throws(
    () =>
      reader.getResult(run_id, {
        get limit() {
          attempt(() => owner.stop(run_id));
          return 64;
        },
      }),
    reentrancy,
  );
  onClock = () => {
    onClock = undefined; // One-shot even if a broken gate permits reentry.
    attempt(() => port.callbacks.update("not admitted through a clock"));
  };
  try {
    assert.throws(() => reader.view(run_id), reentrancy);
  } finally {
    onClock = undefined;
  }
  assert.equal(nestedRefusals, 2);
  assert.equal(reader.view(run_id).status, "running");
  assert.deepEqual(reader.pendingUpdates(run_id), []);
  assert.equal(reader.presentationRevision, revision);
});

test("only answer can continue a question; replay is command-scoped", async (t) => {
  const { owner, started } = await openOwner(t);
  const reader = owner.reader;
  const original = await owner.submit("question", task("ask a question", "asker"));
  const port = await started(original);
  assert.equal(port.callbacks.question("Which option?"), "recorded");
  port.finish("");
  assert.equal(await wait(owner, original), "ready");
  const { agent_id, run_id } = original;
  const question_id = reader.view(run_id).question_id;
  assert.match(question_id, /^q_[0-9a-f]{32}$/u);
  const answer = "Choose the first option";
  const resume = { resume: agent_id, prompt: answer };
  const forged = { ...resume, answer_to_run_id: run_id };
  await assert.rejects(owner.submit("implicit", resume), code("PENDING_QUESTION"));
  await assert.rejects(
    owner.submit("injected-submit", forged),
    code("UNSUPPORTED_PARAMETER", "answer_to_run_id"),
  );
  await assert.rejects(
    owner.submitPrepared("injected-prepared", { prompt: answer }, () => forged),
    code("UNSUPPORTED_PARAMETER", "answer_to_run_id"),
  );
  const wrong = question_id.slice(0, -1) + (question_id.endsWith("0") ? "1" : "0");
  await assert.rejects(owner.answer("wrong-token", agent_id, wrong, answer), code("STALE_ANSWER"));
  assert.equal(reader.stats().runs, 1);
  assert.equal(reader.view(run_id).question_id, question_id);

  // The trusted preparer's JSON identity may be arbitrary, even an exact copy
  // of answer's input. It must not confer replay authority for another command.
  const fabricatedIdentity = { agent_id, question_id, answer };
  const unrelated = await owner.submitPrepared("prepared-first", fabricatedIdentity, () =>
    task("unrelated accepted submit"),
  );
  (await started(unrelated)).finish("unrelated result");
  assert.equal(await wait(owner, unrelated), "ready");
  await assert.rejects(
    owner.answer("prepared-first", agent_id, question_id, answer),
    code("REQUEST_CONFLICT"),
  );
  assert.equal(reader.view(run_id).question_id, question_id);

  const [first, competitor, duplicate] = await Promise.allSettled([
    owner.answer("answer", agent_id, question_id, answer),
    owner.answer("competing-answer", agent_id, question_id, "Choose the second option"),
    owner.answer("answer", agent_id, question_id, answer),
  ]);
  assert.equal(first.status, "fulfilled");
  assert.equal(competitor.status, "rejected");
  code("STALE_ANSWER")(competitor.reason);
  assert.equal(duplicate.status, "fulfilled");
  const continuation = first.value;
  assert.equal(duplicate.value.run_id, continuation.run_id);
  assert.equal(continuation.agent_id, agent_id);
  assert.notEqual(continuation.run_id, run_id);
  assert.equal(reader.stats().runs, 3);

  await assert.rejects(owner.submit("answer", resume), code("REQUEST_CONFLICT"));
  await assert.rejects(
    owner.submitPrepared("answer", fabricatedIdentity, () => assert.fail("must not prepare")),
    code("REQUEST_CONFLICT"),
  );
  assert.equal(await started(continuation), port);
  assert(port.calls.at(-1).prompt.includes(answer));
  port.finish("");
  assert.equal(await wait(owner, continuation), "ready");
  assert.equal(reader.view(run_id).question_id, undefined);
  assert.equal(
    (await owner.answer("answer", agent_id, question_id, answer)).run_id,
    continuation.run_id,
  );
  await assert.rejects(owner.answer("stale", agent_id, question_id, answer), code("STALE_ANSWER"));
  assert.equal(reader.stats().runs, 3);
});

test("stopping an answer before input reopens only the original Run's question", async (t) => {
  let mode = { enabled: true, revision: 1 };
  const { owner, started, lease } = await openOwner(t, { concurrency: 1, admission: () => mode });
  const reader = owner.reader;
  assert.throws(() => reader.pendingQuestion("absent-agent"), code("AGENT_NOT_FOUND"));
  const original = await owner.submit("ask", task("ask"));
  const port = await started(original);
  port.callbacks.question("Try again?");
  const [asking] = reader.listRuns();
  assert.equal(asking.question, true);
  assert.equal(asking.answerable, false, "recorded but not settled");
  port.finish();
  assert.equal(await wait(owner, original), "ready");
  const { run_id, agent_id } = original;
  const [asked] = reader.listRuns();
  assert.equal(asked.answerable, true);
  assert.equal(asked.question, true);
  assert(!Object.hasOwn(asked, "question_id"));
  const token = reader.view(run_id).question_id;
  assert.match(token, /^q_[0-9a-f]{32}$/u);

  const blocker = await owner.submit("blocker", task("occupy provider slot"));
  const blockerPort = await started(blocker);
  const stopped = await owner.answer("stopped", agent_id, token, "yes");
  assert.equal(reader.view(stopped.run_id).status, "queued");
  assert.equal(reader.view(run_id).has_question, true, "the question is still pending");
  assert.equal(reader.listRuns()[0].answerable, false, "an answer reserved the question");
  assert.equal(reader.pendingQuestion(agent_id), undefined, "reserved by an accepted answer");
  assert.equal(reader.view(run_id).question_id, undefined);
  owner.stop(stopped.run_id);
  assert.equal(await wait(owner, stopped), "ready");
  assert.equal(port.calls.length, 1, "the continuation never entered the session");
  assert.equal(reader.view(stopped.run_id).status, "stopped");
  assert.equal(reader.view(stopped.run_id).question_id, undefined);
  assert.equal(reader.view(run_id).question_id, token);
  assert.equal(reader.listRuns()[0].answerable, true, "the original question reopened");
  assert.equal(reader.listAgents().find((run) => run.agent_id === agent_id).run_id, stopped.run_id);
  assert.equal((await owner.answer("stopped", agent_id, token, "yes")).run_id, stopped.run_id);
  assert.equal(
    reader.view(run_id).question_id,
    token,
    "replay does not reserve the reopened question",
  );

  // A newly attached reader needs only the Agent ID, not the original Run ID
  // or nickname; the roster still names the stopped continuation above.
  const reopened = reader.pendingQuestion(agent_id);
  assert.deepEqual(reopened, { run_id, question_id: token, text: "Try again?" });
  reopened.text = "changed copy";
  mode = { enabled: false, revision: 2 };
  assert.equal(
    reader.pendingQuestion(agent_id).text,
    "Try again?",
    "Off doesn't hide the question",
  );
  await assert.rejects(owner.answer("off", agent_id, token, "no"), code("DELEGATION_OFF"));
  const held = lease.assertHeld;
  try {
    lease.assertHeld = () => {
      throw new Error("fixture lease unavailable");
    };
    assert.equal(
      reader.pendingQuestion(agent_id),
      undefined,
      "no actionable token without a held lease",
    );
    assert.equal(reader.listRuns()[0].answerable, false);
    assert.equal(reader.stats().internal_error, undefined, "inspection did not latch lease loss");
  } finally {
    lease.assertHeld = held;
  }
  mode = { enabled: true, revision: 3 };
  blockerPort.finish();
  const retry = await owner.answer("retry", agent_id, reopened.question_id, "yes");
  assert.equal(await started(retry), port);
  port.finish();
  assert.equal(await wait(owner, retry), "ready");
  assert.deepEqual(
    reader
      .listRuns()
      .map(({ run_id, task, question, answerable }) => [run_id, task, question, answerable]),
    [
      [run_id, 1, true, false],
      [blocker.run_id, 1, false, false],
      [stopped.run_id, 2, false, false],
      [retry.run_id, 3, false, false],
    ],
  );
  assert.equal(reader.pendingQuestion(agent_id), undefined);
  assert.equal(reader.view(run_id).question_id, undefined);
});

test("sticky parent faults settle capacity and dependency waits without taking executor input", async (t) => {
  const created = t.mock.fn();
  const { owner, started } = await openOwner(t, {
    concurrency: 1,
    configurePort: created,
    onContextChange({ kind }) {
      if (kind === "stop") owner.latchParentHistoryFailure(new Error("shared write failed"));
    },
  });
  const reader = owner.reader;
  const original = await owner.submit("ask", task("ask"));
  const idle = await started(original);
  idle.callbacks.question("Which option?");
  idle.finish();
  assert.equal(await wait(owner, original), "ready");
  const prompt = reader.pendingQuestion(original.agent_id);
  const clearInputs = t.mock.method(idle, "clearInputs");
  const begin = t.mock.fn();
  const finish = t.mock.fn();
  idle.history = { begin, finish };

  const blocker = await owner.submit("blocker", task("occupy provider slot"));
  const busy = await started(blocker);
  const answer = () => owner.answer("answer", original.agent_id, prompt.question_id, "yes");
  const continuation = await answer();
  const dependency = await owner.submit("dependency", {
    ...task("wait for blocker"),
    spec: { cwd: "/synthetic-workspace", provider: "other" },
    after: [blocker.run_id],
  });
  const toStop = await owner.submit("stopped", task("stop me"));
  assert.equal(continuation.queued_for, "capacity");
  assert.deepEqual(dependency.blocked_by, [blocker.run_id]);
  assert.equal(reader.pendingQuestion(original.agent_id), undefined, "answer holds the token");

  const targets = [blocker.run_id, continuation.run_id, dependency.run_id];
  const any = owner.waitForRuns(targets, { mode: "any", timeout_ms: 3000 });
  const all = owner.waitForRuns(targets, { mode: "all", timeout_ms: 3000 });
  owner.stop(toStop.run_id, { source: "user" }); // Latches the fault after accepting stop.
  assert.equal(await any, "ready");
  assert.equal(await wait(owner, continuation, dependency, toStop), "ready");
  for (const run of [continuation, dependency]) {
    const blocked = reader.view(run.run_id);
    assert.equal(blocked.status, "failed");
    assert.equal(blocked.phase, "settled");
    assert.equal(blocked.outcome.reason, "owner_blocked");
    assert.equal(blocked.outcome.error, "OWNER_PARENT_UNAVAILABLE");
    assert.equal(blocked.history_ref, undefined);
  }
  const stopped = reader.view(toStop.run_id);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop_reason, "stop_requested");
  assert.equal(stopped.stop_source, "user");
  assert.equal(reader.view(original.run_id).has_question, true, "answer never consumed it");
  assert.equal(reader.pendingQuestion(original.agent_id), undefined, "Owner fault hides tokens");
  assert.equal(created.mock.callCount(), 2);
  assert.equal(idle.calls.length, 1);
  assert.equal(clearInputs.mock.callCount(), 0);
  assert.equal(idle.disposed, 0);
  assert.equal(begin.mock.callCount(), 0);
  assert.equal(finish.mock.callCount(), 0);
  const replay = await answer();
  assert.equal(replay.run_id, continuation.run_id);
  assert.deepEqual(replay.outcome, reader.view(continuation.run_id).outcome);
  assert.equal(reader.stats().runs, 5);

  assert.equal(await Promise.race([all, Promise.resolve("pending")]), "pending");
  assert.equal(reader.view(blocker.run_id).status, "running");
  busy.finish("already-started work completes");
  assert.equal(await all, "ready");
  assert.equal(reader.view(blocker.run_id).status, "completed");
});

test("a sticky fault raised during submit leaves the Run queued until the announcement returns", async (t) => {
  let announced;
  const created = t.mock.fn();
  const { owner } = await openOwner(t, {
    configurePort: created,
    onContextChange(event) {
      owner.latchParentHistoryFailure(new Error("shared announcement write failed"));
      announced = owner.reader.view(event.run_id);
    },
  });
  const run = await owner.submit("request", task("never start"));
  assert.equal(announced.run_id, run.run_id);
  assert.equal(announced.phase, "queued");
  assert.equal(await wait(owner, run), "ready");
  const settled = owner.reader.view(run.run_id);
  assert.equal(settled.status, "failed");
  assert.equal(settled.outcome.reason, "owner_blocked");
  assert.equal(settled.outcome.error, "OWNER_PARENT_UNAVAILABLE");
  assert.equal(created.mock.callCount(), 0);
});

test("stopping a queued answer during a shared parent fault leaves the idle session untouched", async (t) => {
  const { owner, lease, started } = await openOwner(t, {
    concurrency: 1,
    onContextChange({ kind }) {
      if (kind === "stop") owner.latchParentHistoryFailure(new Error("stop audit failed"));
    },
  });
  const { reader } = owner;
  const question = await owner.submit("question", task("ask the parent"));
  const idle = await started(question);
  idle.callbacks.question("Which option?");
  idle.finish();
  assert.equal(await wait(owner, question), "ready");
  const { question_id } = reader.pendingQuestion(question.agent_id);
  const clearInputs = t.mock.method(idle, "clearInputs", () => {
    throw new Error("idle session must not have its inputs cleared");
  });

  const blocker = await owner.submit("blocker", task("occupy provider slot"));
  const busy = await started(blocker);
  const answer = await owner.answer("answer", question.agent_id, question_id, "first option");
  assert.equal(answer.phase, "queued");
  assert.equal(reader.pendingQuestion(question.agent_id), undefined, "answer holds the token");
  owner.stop(answer.run_id, { source: "user" });
  assert.equal(await wait(owner, answer), "ready");
  const stopped = reader.view(answer.run_id);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.stop_reason, "stop_requested");
  assert.equal(stopped.stop_source, "user");
  assert.equal(stopped.owner_blocked, true);
  assert.equal(stopped.resident, true);
  assert.equal(stopped.history_ref, undefined);
  assert.equal(clearInputs.mock.callCount(), 0);
  assert.equal(idle.calls.length, 1);
  assert.equal(idle.disposed, 0);

  const original = reader.view(question.run_id);
  assert.equal(original.status, "needs_input");
  assert.equal(original.outcome.question, "Which option?");
  assert.equal(original.has_question, true, "the answer did not consume the question");
  assert.equal(original.question_id, undefined);
  assert.equal(
    reader.pendingQuestion(question.agent_id),
    undefined,
    "fault makes it nonactionable",
  );
  await assert.rejects(
    owner.answer("retry", question.agent_id, question_id, "first option"),
    code("OWNER_PARENT_UNAVAILABLE"),
  );
  busy.finish();
  assert.equal(await wait(owner, blocker), "ready");
  assert.equal(reader.stats().closed, false);
  assert.equal(idle.disposed, 0);
  lease.assertHeld();
  assert.equal((await owner.shutdown()).closed, true);
  assert.equal(idle.disposed, 1, "explicit shutdown owns disposal");
});

for (const reenter of [false, true])
  test(`external sticky parent fault survives an unformattable cause (reenter=${reenter})`, async (t) => {
    const { owner, started } = await openOwner(t, { concurrency: 1 });
    const { reader } = owner;
    const blocker = await owner.submit("blocker", task("occupy provider slot"));
    const busy = await started(blocker);
    const queued = await owner.submit("queued", task("must not start"));
    const waiting = wait(owner, queued);
    let attempt;
    const cause = reenter
      ? {
          toString() {
            attempt = {};
            attempt.parentError = reader.stats().parent_error;
            try {
              owner.assertOwnerAvailable();
            } catch (error) {
              attempt.code = error.code;
            }
            throw new Error("formatting failed");
          },
        }
      : Object.create(null);

    assert.doesNotThrow(() => owner.latchParentHistoryFailure(cause));
    // Skipping arbitrary formatting is safe, too. If invoked, it must not see
    // a healthy Owner or pass the gate used by new writes and admissions.
    if (attempt) {
      assert.notEqual(attempt.parentError, undefined);
      assert(["OWNER_PARENT_UNAVAILABLE", "OBSERVATION_REENTRANCY"].includes(attempt.code));
    }
    assert.equal(await waiting, "ready");
    const blocked = reader.view(queued.run_id);
    assert.equal(blocked.status, "failed");
    assert.equal(blocked.outcome.reason, "owner_blocked");
    assert.equal(blocked.outcome.error, "OWNER_PARENT_UNAVAILABLE");
    assert.equal(reader.view(blocker.run_id).status, "running");
    busy.finish();
    assert.equal(await wait(owner, blocker), "ready");
    await assert.rejects(
      owner.submit("new", task("still blocked")),
      code("OWNER_PARENT_UNAVAILABLE"),
    );
  });
