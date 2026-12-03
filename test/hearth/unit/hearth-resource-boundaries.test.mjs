import assert from "node:assert/strict";
import test from "node:test";
import {
  OwnerController,
  SessionUnavailableError,
  boundedOutput,
} from "../../../dist/packages/hearth/core/index.js";

// Exercise the preview's root API with memory-only host ports. No SDK, real
// lease, filesystem access, model requests or ambient settings.
const base = { cwd: "/fixture", provider: "synthetic", role: "fixture" };
const task = (extra = {}) => ({
  prompt: "first task",
  description: "first task",
  spec: base,
  ...extra,
});
const success = { kind: "success", output: boundedOutput("done", 64) };
const waitMs = 1000;
const wait = (owner, run, timeout_ms = waitMs) =>
  owner.waitForRuns([run.run_id], { mode: "all", timeout_ms });

function lease(name = "fixture", onCheck = () => {}) {
  return {
    owner_id: `${name} owner`,
    generation: `${name} generation`,
    checks: 0,
    closes: 0,
    assertHeld() {
      assert.equal(this.closes, 0);
      this.checks++;
      onCheck();
    },
    close() {
      this.closes++;
    },
  };
}

function session(overrides = {}) {
  return {
    session_id: "fixture session",
    canInput: () => false,
    async run(_prompt, callbacks) {
      callbacks.inputEntered();
      return success;
    },
    steer: async () => false,
    stop: async () => {},
    clearInputs: () => [],
    dispose: async () => ({ shutdownExited: true, errors: [] }),
    ...overrides,
  };
}

for (const fail of [false, true]) {
  test(`${fail ? "failed" : "successful"} open reads the lease once and closes only the checked lease`, async () => {
    const substitute = lease("substitute");
    let reads = 0;
    const acquired = lease("acquired", () => {
      current = substitute;
    });
    let current = acquired;
    const opening = OwnerController.open({
      get owner() {
        reads++;
        return current;
      },
      createSession: async () => assert.fail("open and idle shutdown need no session"),
      ...(fail ? { concurrency: 0 } : {}),
    });
    if (fail) {
      await assert.rejects(opening, { code: "INVALID_LIMIT" });
      assert.equal(acquired.checks, 1);
    } else {
      const owner = await opening;
      const identity = owner.reader.identity;
      assert.equal(acquired.checks, 1);
      assert.equal(acquired.closes, 0, "successful open must keep its lease held");
      assert.equal((await owner.shutdown(waitMs)).closed, true);
      assert.equal((await owner.shutdown(waitMs)).closed, true);
      assert.deepEqual(identity, { owner_id: acquired.owner_id, generation: acquired.generation });
    }
    assert.equal(acquired.closes, 1);
    assert.equal(substitute.checks, 0);
    assert.equal(substitute.closes, 0);
    assert.equal(reads, 1);
  });
}

test("a failed lease check closes that lease before any session option is read", async () => {
  const failure = new Error("fixture lease unavailable");
  const substitute = lease("substitute");
  const acquired = lease("acquired", () => {
    options.owner = substitute;
    throw failure;
  });
  let sessionReads = 0;
  const options = {
    owner: acquired,
    get createSession() {
      sessionReads++;
      throw new Error("must check the lease before reading the session factory");
    },
  };
  await assert.rejects(OwnerController.open(options), (error) => error === failure);
  assert.equal(acquired.closes, 1);
  assert.equal(substitute.closes, 0);
  assert.equal(sessionReads, 0);
});

test("host option methods receive the option values snapshotted at open", async (t) => {
  const seen = {};
  const options = {
    owner: lease(),
    concurrency: 2,
    output_chars: 64,
    async createSession() {
      seen.session = [this.concurrency, this.output_chars];
      return session();
    },
    onContextChange({ kind }) {
      if (kind === "submit") seen.submit = [this.concurrency, this.output_chars];
    },
  };
  const owner = await OwnerController.open(options);
  t.after(async () => assert.equal((await owner.shutdown(waitMs)).closed, true));
  options.concurrency = 4;
  options.output_chars = 128;

  const run = await owner.submit("snapshot", task());
  assert.equal(await wait(owner, run), "ready");
  assert.equal(owner.reader.view(run.run_id).status, "completed");
  assert.deepEqual(seen, { submit: [2, 64], session: [2, 64] });
});

for (const source of ["run", "clearInputs"]) {
  for (const reason of ["session_lost", "", "cleanup_uncertain"]) {
    test(`an unavailable port from ${source} stays local regardless of reason ${JSON.stringify(reason)}`, async (t) => {
      const held = lease();
      const error = new SessionUnavailableError(reason, "disconnected");
      const run = t.mock.fn(async (_prompt, callbacks) => {
        callbacks.inputEntered();
        if (source === "run") throw error;
        return success;
      });
      const dispose = t.mock.fn(async () => ({ shutdownExited: true, errors: [] }));
      const port = session({
        run,
        dispose,
        clearInputs() {
          if (source === "clearInputs") throw error;
          return [];
        },
      });
      const owner = await OwnerController.open({
        owner: held,
        createSession: async ({ name }) => (name === "peer" ? session() : port),
      });
      const first = await owner.submit("first", task());
      assert.equal(await wait(owner, first), "ready");
      const failed = owner.reader.view(first.run_id);
      assert.equal(failed.status, source === "run" ? "failed" : "completed");
      assert.equal(failed.unavailable_reason, reason || "session_unavailable");
      assert.equal(failed.resumable, false);
      await assert.rejects(owner.submit("retry", { resume: first.agent_id, prompt: "again" }), {
        code: "AGENT_UNAVAILABLE",
      });
      assert.equal(dispose.mock.callCount(), 1);
      assert.equal(run.mock.callCount(), 1);
      const peer = await owner.submit("healthy", task({ name: "peer" }));
      assert.equal(await wait(owner, peer), "ready");
      assert.equal(owner.reader.view(peer.run_id).status, "completed");
      assert.equal((await owner.shutdown(waitMs)).closed, true);
      assert.equal(held.closes, 1);
      assert.equal(dispose.mock.callCount(), 1);
    });
  }
}

for (const enters of [false, true]) {
  test(`joined input ${enters ? "enters after stop" : "never enters"} before execution exits`, async () => {
    const factory = Promise.withResolvers(),
      offered = Promise.withResolvers(),
      stop = Promise.withResolvers();
    const entered = [];
    const owner = await OwnerController.open({
      owner: lease(),
      createSession: () => factory.promise,
    });
    const first = await owner.submit("first", task());
    const messages = ["first joined instruction", "second joined instruction"];
    for (const message of messages)
      assert.equal((await owner.send(message, first.agent_id, message)).delivery, "joined");
    factory.resolve(
      session({
        async run(prompt, callbacks, { task }) {
          if (task === 1) {
            offered.resolve(prompt);
            await stop.promise;
          }
          if (task !== 1 || enters) {
            entered.push(prompt);
            callbacks.inputEntered();
          }
          return task === 1 ? { ...success, kind: "aborted" } : success;
        },
        async stop() {
          stop.resolve();
        },
      }),
    );
    const prompt = await offered.promise;
    assert(
      prompt.includes(messages[0]) && prompt.indexOf(messages[1]) > prompt.indexOf(messages[0]),
    );
    assert.equal(owner.reader.view(first.run_id).delivered_updates, undefined);
    owner.stop(first.run_id);
    assert.equal(await wait(owner, first), "ready");
    const stopped = owner.reader.view(first.run_id);
    assert.equal(stopped.status, "stopped");
    assert.equal(stopped.delivered_updates, enters ? messages.length : undefined);
    assert.deepEqual(stopped.discarded_inputs, enters ? [] : messages);
    const next = await owner.submit("next", { resume: first.agent_id, prompt: "second task" });
    assert.equal(await wait(owner, next), "ready");
    assert.deepEqual(entered, enters ? [prompt, "second task"] : ["second task"]);
    assert.equal(owner.reader.view(next.run_id).delivered_updates, undefined);
    assert.equal((await owner.shutdown(waitMs)).closed, true);
  });
}

const disposals = [
  ["confirmed", () => ({ shutdownExited: true, errors: [] }), []],
  ["not exited", () => ({ shutdownExited: false, errors: [] }), ["shutdown_not_exited"]],
  ["truthy string flag", () => ({ shutdownExited: "false", errors: [] }), ["shutdown_not_exited"]],
  [
    "array-like errors",
    () => ({ shutdownExited: true, errors: { length: 0, slice: () => [] } }),
    ["invalid_shutdown_errors"],
  ],
  [
    "nonempty errors",
    () => ({ shutdownExited: true, errors: ["fixture shutdown error"] }),
    ["fixture shutdown error"],
  ],
  [
    "thrown error",
    () => {
      throw new Error("fixture dispose threw");
    },
    ["Error: fixture dispose threw"],
  ],
];

for (const [label, report, diagnostics] of disposals) {
  const confirmed = diagnostics.length === 0;
  test(`resident disposal: ${label}`, async (t) => {
    const held = lease();
    const dispose = t.mock.fn(async () => report());
    const owner = await OwnerController.open({
      owner: held,
      createSession: async () => session({ dispose }),
    });
    const run = await owner.submit("resident", task());
    assert.equal(await wait(owner, run), "ready");
    const released = await owner.release(run.agent_id);
    assert.deepEqual(released, {
      agent_id: run.agent_id,
      released: confirmed,
      ...(confirmed ? {} : { reason: "cleanup_uncertain" }),
    });
    assert.deepEqual(await owner.release(run.agent_id), released);
    assert.equal(owner.reader.stats().resident, confirmed ? 0 : 1);
    assert.equal(owner.reader.stats().cleanup_uncertain, !confirmed);
    const settled = owner.reader.view(run.run_id);
    assert.equal(settled.status, "completed", "cleanup must not rewrite the execution outcome");
    assert.equal(owner.reader.getResult(run.run_id).text, "done");
    assert.deepEqual(settled.cleanup_errors, diagnostics);
    if (!confirmed) {
      await assert.rejects(owner.submit("new-work", task()), { code: "OWNER_CLEANUP_UNCERTAIN" });
      held.assertHeld();
    }
    assert.equal((await owner.shutdown(waitMs)).closed, confirmed);
    assert.equal(dispose.mock.callCount(), 1, "uncertain disposal must not be retried");
    assert.equal(held.closes, confirmed ? 1 : 0);
  });

  test(`orphan disposal: ${label}`, async (t) => {
    const held = lease();
    const factoryStarted = Promise.withResolvers();
    const factoryResult = Promise.withResolvers();
    const dispose = t.mock.fn(async () => report());
    const execute = t.mock.fn(async () => success);
    const port = session({ run: execute, dispose });
    const owner = await OwnerController.open({
      owner: held,
      createSession() {
        factoryStarted.resolve();
        return factoryResult.promise;
      },
    });
    t.after(async () => {
      factoryResult.resolve(port);
      await owner.shutdown(waitMs);
    });
    const run = await owner.submit("orphan", task());
    await factoryStarted.promise;
    assert.equal(owner.reader.view(run.run_id).phase, "initializing");
    // A public stop waits for the factory. Force settlement to exercise
    // the defensive cleanup of a late session that no Agent owns.
    await owner.finish(owner.runs.get(run.run_id), {
      kind: "error",
      error: "fixture forced pre-start failure",
      output: boundedOutput("", 64),
    });
    assert.equal(await wait(owner, run), "ready");
    const before = owner.reader.view(run.run_id).cleanup_errors;
    assert.equal((await owner.shutdown(0)).closed, false, "factory still owns work");
    held.assertHeld();
    factoryResult.resolve(port);
    const closed = await owner.shutdown(waitMs);
    assert.equal(closed.closed, confirmed);
    assert.equal(closed.cleanup_uncertain, !confirmed);
    assert.deepEqual(owner.reader.view(run.run_id).cleanup_errors, [...before, ...diagnostics]);
    assert.equal(execute.mock.callCount(), 0, "a settled Run cannot use the late session");
    assert.equal(dispose.mock.callCount(), 1);
    assert.equal(held.closes, confirmed ? 1 : 0);
  });
}

test("Run settlement never reads the wall clock; elapsed time is monotonic and waits use real timers", async (t) => {
  const held = lease();
  const started = Promise.withResolvers();
  const exit = Promise.withResolvers();
  let mono = 500,
    wallReads = 0;
  const owner = await OwnerController.open({
    owner: held,
    clock: {
      get wall() {
        wallReads++;
        throw new Error("wall clock is not an Owner clock input");
      },
      mono: () => mono,
    },
    async createSession() {
      return session({
        async run(_prompt, callbacks) {
          callbacks.inputEntered();
          started.resolve();
          await exit.promise;
          return success;
        },
      });
    },
  });
  t.after(async () => {
    exit.resolve();
    assert.equal((await owner.shutdown(waitMs)).closed, true);
  });
  const run = await owner.submit("clock", task());
  await started.promise;
  assert.equal(await wait(owner, run, 10), "timeout", "frozen mono cannot stall a real wait");
  assert.equal(owner.reader.stats().active, 1);
  assert.equal(owner.reader.view(run.run_id).execution_elapsed_ms, 0);
  mono += 250;
  exit.resolve();
  assert.equal(await wait(owner, run), "ready");
  const settled = owner.reader.view(run.run_id);
  assert.equal(settled.status, "completed");
  assert.equal(settled.phase, "settled");
  assert.equal(settled.execution_exited, true);
  assert.equal(settled.elapsed_ms, 250);
  assert.equal(settled.execution_elapsed_ms, 250);
  assert.equal(owner.reader.stats().active, 0);
  assert.equal(owner.reader.stats().reserved_output_chars, 0);
  assert.equal((await owner.shutdown(waitMs)).closed, true);
  assert.equal(held.closes, 1);
  assert.equal(wallReads, 0);
});

test("reusing an Agent preserves fixed config without cloning the full config per Run", async (t) => {
  const config = {
    ...base,
    context_snapshot: "fixture context",
    fixture_config: { marker: "fixture host-only config" },
  };
  const initial = structuredClone(config);
  const prompts = [],
    starts = [];
  let descriptorResult;
  const describeSpec = t.mock.fn((copy) => {
    assert.deepEqual(copy, initial);
    copy.fixture_config.marker = "descriptor mutation";
    descriptorResult = { label: { text: "fixture display" } };
    return descriptorResult;
  });
  const createSession = t.mock.fn(async ({ spec: copy }) => {
    assert.deepEqual(copy, initial);
    copy.fixture_config.marker = "factory mutation";
    copy.context_snapshot = "factory mutation";
    copy.provider = "factory mutation";
    return session({
      history: {
        begin(identity, snapshot) {
          starts.push({ ...identity });
          assert.deepEqual(snapshot, base);
          snapshot.provider = "history mutation";
          return {
            ...identity,
            session_id: "fixture session",
            start_entry_id: `start ${starts.length}`,
          };
        },
        finish: (ref) => ref,
      },
      async run(prompt, callbacks) {
        prompts.push(prompt);
        callbacks.inputEntered();
        return success;
      },
    });
  });
  const owner = await OwnerController.open({ owner: lease(), createSession, describeSpec });
  t.after(async () => assert.equal((await owner.shutdown(waitMs)).closed, true));
  // Observe full-config clone calls by the fixture's own field, not by reading
  // retained records or measuring GC/heap size. Initial detached copies must
  // still happen; these clones must not recur just because an Agent gets a Run.
  const clone = structuredClone;
  let configClones = 0;
  t.mock.method(globalThis, "structuredClone", (value, ...args) => {
    if (value?.fixture_config?.marker === initial.fixture_config.marker) configClones++;
    return clone(value, ...args);
  });
  const firstPending = owner.submit("create", task({ spec: config }));
  config.fixture_config.marker = "caller mutation";
  const first = await firstPending;
  assert.equal(await wait(owner, first), "ready");
  assert.equal(owner.reader.view(first.run_id).status, "completed");
  assert(configClones > 0, "the clone probe sees initial config copies");
  const initialCopies = configClones;
  const expected = clone(first.spec);
  assert.equal(expected.provider, base.provider);
  assert.equal(expected.label.text, "fixture display");
  assert.equal(expected.context_mode, "text_snapshot");
  assert.equal(Object.hasOwn(expected, "fixture_config"), false);
  assert.equal(Object.hasOwn(expected, "context_snapshot"), false);
  descriptorResult.label.text = "mutated descriptor result";
  first.spec.label.text = "mutated public view";
  const runs = [first];
  for (const prompt of ["second task", "third task"]) {
    const run = await owner.submit(prompt, { resume: first.agent_id, prompt });
    assert.equal(run.agent_id, first.agent_id);
    assert.equal(await wait(owner, run), "ready");
    runs.push(run);
  }
  assert.equal(configClones, initialCopies, "resuming must not clone the full creation config");
  assert.equal(describeSpec.mock.callCount(), 1);
  assert.equal(createSession.mock.callCount(), 1);
  assert.deepEqual(prompts, ["fixture context\n\nfirst task", "second task", "third task"]);
  assert.deepEqual(
    starts.map(({ run_id }) => run_id),
    runs.map(({ run_id }) => run_id),
  );
  assert.equal((await owner.release(first.agent_id)).released, true);
  assert.equal(owner.reader.stats().resident, 0);
  for (const run of runs) {
    const retained = owner.reader.view(run.run_id);
    assert.equal(retained.status, "completed");
    assert.deepEqual(retained.spec, expected);
    assert.equal(owner.reader.getResult(run.run_id).text, "done");
  }
});
