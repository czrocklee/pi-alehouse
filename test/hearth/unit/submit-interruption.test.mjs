import assert from "node:assert/strict";
import test from "node:test";
import {
  deferred,
  ended,
  errorCode,
  fixture,
  task,
  tick,
  until,
} from "../../support/controller-fixture.mjs";

const interrupted = errorCode("TOOL_INTERRUPTED");
const input = { prompt: "work" };
const prepareTask = ({ prompt }) => task(prompt);
const eventKinds = (events) => events.map(({ kind }) => kind);

function assertNoAcceptance({ controller, events, ports }) {
  assert.equal(controller.hasAcceptedRuns, false);
  assert.equal(controller.stats().runs, 0);
  assert.equal(controller.stats().resident, 0);
  assert.deepEqual(controller.listAgents(), []);
  assert.deepEqual(events, []);
  assert.equal(ports.length, 0);
}

for (const phase of ["before invocation", "in prepare"]) {
  test(`abort ${phase} leaves a prepared submission unaccepted and retryable`, async (t) => {
    const abort = new AbortController();
    const f = await fixture(t);
    const { controller: c, ports } = f;
    let preparations = 0;
    if (phase === "before invocation") abort.abort();
    await assert.rejects(
      c.submitPrepared(
        "retry",
        input,
        (request) => {
          preparations++;
          if (phase === "in prepare") abort.abort();
          return prepareTask(request);
        },
        { signal: abort.signal },
      ),
      interrupted,
    );
    assert.equal(preparations, phase === "before invocation" ? 0 : 1);
    assertNoAcceptance(f);

    const retry = await c.submitPrepared("retry", input, prepareTask);
    await until(() => ports[0]?.streaming);
    assert.equal(ports[0].calls[0].prompt, input.prompt, "the retried task runs once, unchanged");
    assert.equal(c.stats().runs, 1);
    ports[0].finish();
    await ended(c, retry);
  });
}

test("accepted replay and conflict precede abort; abort does not stop the accepted Run", async (t) => {
  const admission = t.mock.fn(() => ({ enabled: true, revision: 0 }));
  const { controller: c, ports, events } = await fixture(t, { controller: { admission } });
  const abort = new AbortController();
  const options = { signal: abort.signal };
  const first = await c.submitPrepared("accepted", input, ({ prompt }) => task(prompt), options);
  await until(() => ports[0]?.streaming);
  abort.abort();

  const reads = admission.mock.callCount();
  const unexpectedPrepare = () => assert.fail("accepted identity must bypass preparation");
  const replay = await c.submitPrepared("accepted", input, unexpectedPrepare, options);
  assert.equal(replay.run_id, first.run_id);
  await assert.rejects(
    c.submitPrepared("accepted", { prompt: "changed" }, unexpectedPrepare, options),
    errorCode("REQUEST_CONFLICT"),
  );
  assert.equal(
    admission.mock.callCount(),
    reads,
    "accepted identity needs no new admission decision",
  );
  assert.equal(ports[0].stopped, 0);
  assert.equal(c.stats().runs, 1);
  assert.deepEqual(eventKinds(events), ["submit"]);
  ports[0].finish();
  await ended(c, first);
});

test("clearing the caller's signal during input capture cannot admit aborted queued work", async (t) => {
  const { controller: c, events } = await fixture(t);
  const abort = new AbortController();
  const options = { signal: abort.signal };
  const first = c.submitPrepared("first", input, ({ prompt }) => {
    abort.abort();
    return task(prompt);
  });
  const pending = c.submitPrepared(
    "pending",
    {
      get prompt() {
        delete options.signal;
        return input.prompt;
      },
    },
    () => assert.fail("aborted queued request must not prepare"),
    options,
  );
  const [accepted] = await Promise.all([first, assert.rejects(pending, interrupted)]);
  assert.deepEqual(eventKinds(events), ["submit"]);
  assert.equal(c.listAgents()[0].run_id, accepted.run_id);
  assert.equal(c.stats().runs, 1);
});

// Observe the promise while the host gate is still closed, without waiting out
// the release/settle deadline if a cancellation listener is missing.
const outcome = (promise) =>
  promise.then(
    () => "accepted",
    (error) => error.code,
  );
const byNextTurn = (promise) => Promise.race([promise, tick().then(() => "pending")]);

test("release wait uses the invocation signal, not a replacement in the caller's options", async (t) => {
  const hold = deferred();
  const {
    controller: c,
    ports,
    events,
  } = await fixture(t, {
    controller: { resident_limit: 1 },
    beforeShutdown: () => hold.resolve(),
  });
  const first = await c.submit("first", task("first"));
  await until(() => ports[0]?.streaming);
  ports[0].finish();
  await ended(c, first);
  ports[0].dispose = async () => {
    await hold.promise;
    return { shutdownExited: true, errors: [] };
  };
  const releasing = c.release(first.agent_id);

  const abort = new AbortController();
  const options = { signal: abort.signal };
  let preparations = 0;
  const pending = outcome(
    c.submitPrepared(
      "after-release",
      input,
      ({ prompt }) => {
        preparations++;
        return task(prompt);
      },
      options,
    ),
  );
  options.signal = new AbortController().signal;
  assert.equal(await byNextTurn(pending), "pending");
  assert.equal(preparations, 1);
  abort.abort();
  assert.equal(await byNextTurn(pending), "TOOL_INTERRUPTED");
  assert.equal(c.stats().runs, 1);
  assert.equal(ports.length, 1);
  assert.deepEqual(eventKinds(events), ["submit"]);
  hold.resolve();
  assert.equal((await releasing).released, true);
  assert.equal(preparations, 1);
});

test("either signal interrupts the settle wait, but only the top-level signal gates admission", async (t) => {
  const hold = deferred();
  const {
    controller: c,
    ports,
    events,
  } = await fixture(t, {
    history: async (phase) => {
      if (phase === "finish") await hold.promise;
    },
    beforeShutdown: () => hold.resolve(),
  });
  const first = await c.submit("first", task("first"));
  await until(() => ports[0]?.streaming);
  ports[0].finish();
  await until(() => c.view(first.run_id).execution_exited);

  const request = { resume: first.agent_id, prompt: "next" };
  for (const scope of ["submit", "settle"]) {
    const submit = new AbortController();
    const settle = new AbortController();
    const pending = outcome(
      c.submitPrepared(
        "follow-up",
        request,
        () => assert.fail("interrupted follow-up must not prepare"),
        { signal: submit.signal, settle: { agent_id: first.agent_id, signal: settle.signal } },
      ),
    );
    assert.equal(await byNextTurn(pending), "pending");
    (scope === "submit" ? submit : settle).abort();
    assert.equal(await byNextTurn(pending), "TOOL_INTERRUPTED", scope);
  }

  // Register first so this continuation runs after both waits wake, but before
  // submitPrepared can continue past its settle gate.
  const settle = new AbortController();
  const abortOnWake = c
    .waitForRuns([first.run_id], { mode: "all", timeout_ms: 3000 })
    .then((reason) => {
      assert.equal(reason, "ready");
      settle.abort();
    });
  const crossing = assert.rejects(
    c.submitPrepared("follow-up", request, () => assert.fail("settle crossing must not prepare"), {
      signal: new AbortController().signal,
      settle: { agent_id: first.agent_id, signal: settle.signal },
    }),
    interrupted,
  );
  hold.resolve();
  await Promise.all([abortOnWake, crossing]);
  await ended(c, first);
  assert.equal(c.stats().runs, 1);
  assert.equal(ports[0].calls.length, 1);
  assert.deepEqual(eventKinds(events), ["submit"]);

  const retry = await c.submitPrepared("follow-up", request, (identity) => identity, {
    settle: { agent_id: first.agent_id, signal: AbortSignal.abort() },
  });
  await until(() => ports[0].calls.length === 2);
  ports[0].finish();
  await ended(c, retry);
});
