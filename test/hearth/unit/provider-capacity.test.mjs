import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate as nextTurn } from "node:timers/promises";
import test from "node:test";
import {
  OwnerController,
  SessionInitializationError,
  SessionUnavailableError,
  boundedOutput,
} from "../../../dist/packages/hearth/core/index.js";
import { addToLedger } from "../../../dist/packages/hearth/core/usage-ledger.js";

const fixtureLease = () => ({
  owner_id: randomUUID(),
  generation: randomUUID(),
  closes: 0,
  assertHeld() {
    assert.equal(this.closes, 0);
  },
  close() {
    this.assertHeld();
    this.closes++;
  },
});

// The fake acknowledges input and holds execution until the test confirms exit.
// In particular, a fulfilled stop request does not release the provider slot.
async function openOwner(t, limits) {
  const lease = fixtureLease();
  const ports = new Map();
  const options = {
    owner: lease,
    async createSession({ agent_id }) {
      const exit = Promise.withResolvers();
      const port = {
        session_id: agent_id,
        entered: false,
        stops: 0,
        canInput: () => false,
        steer: async () => false,
        run(_prompt, callbacks) {
          this.entered = true;
          callbacks.inputEntered();
          return exit.promise;
        },
        finish(kind = "success", facts = {}) {
          exit.resolve({ kind, output: boundedOutput("", 64), ...facts });
        },
        async stop() {
          this.stops++;
        },
        clearInputs: () => [],
        dispose: async () => ({ shutdownExited: true, errors: [] }),
      };
      ports.set(agent_id, port);
      return port;
    },
    ...limits,
  };
  const owner = await OwnerController.open(options);
  t.after(async () => {
    const closing = owner.shutdown(1000);
    for (const port of ports.values()) port.finish("aborted");
    assert.equal((await closing).closed, true);
    assert.equal(lease.closes, 1);
  });
  return { owner, lease, options, ports };
}

const submit = (owner, name, provider, after) =>
  owner.submit(name, {
    name,
    prompt: name,
    description: name,
    spec: { cwd: "/synthetic-workspace", provider },
    ...(after ? { after } : {}),
  });

function rows(owner, ...expected) {
  const stats = owner.reader.stats();
  assert.equal(stats.concurrency_scope, "provider");
  assert.deepEqual(
    new Map(
      stats.providers.map(({ provider, active, queued, limit }) => [
        provider,
        [active, queued, limit],
      ]),
    ),
    new Map(expected.map(([provider, ...counts]) => [provider, counts])),
  );
  assert.equal(stats.providers.length, expected.length);
  assert.equal(
    stats.active,
    stats.providers.reduce((sum, row) => sum + row.active, 0),
  );
  assert.equal(
    stats.queued,
    stats.providers.reduce((sum, row) => sum + row.queued, 0),
  );
}

const settled = async (owner, run, status) => {
  assert.equal(await owner.waitForRuns([run.run_id], { mode: "all", timeout_ms: 1000 }), "ready");
  const view = owner.reader.view(run.run_id);
  assert.equal(view.status, status);
  return view;
};

const code = (expected) => ({ code: expected });

test("provider overrides lower and raise the fallback, with FIFO skipping saturated providers", async (t) => {
  const { owner, ports } = await openOwner(t, {
    concurrency: 2,
    concurrency_by_provider: { alpha: 1, beta: 3, unused: 5 },
  });
  const publisher = owner.bindModelCommunication();
  const first = await submit(owner, "alpha-first", "alpha");
  const next = await submit(owner, "alpha-next", "alpha");
  const last = await submit(owner, "alpha-last", "alpha");
  const beta = [];
  for (let index = 1; index <= 4; index++) beta.push(await submit(owner, `beta-${index}`, "beta"));
  const gamma = [];
  for (let index = 1; index <= 3; index++)
    gamma.push(await submit(owner, `gamma-${index}`, "gamma"));
  const blocked = await submit(owner, "beta-dependent", "beta", [first.run_id]);
  await nextTurn();

  rows(owner, ["alpha", 1, 2, 1], ["beta", 3, 2, 3], ["gamma", 2, 1, 2]);
  assert.equal(owner.reader.stats().limits.concurrency, 2);
  assert.equal(Object.hasOwn(owner.reader.stats().limits, "concurrency_by_provider"), false);
  for (const run of [first, ...beta.slice(0, 3), ...gamma.slice(0, 2)])
    assert.equal(ports.get(run.agent_id)?.entered, true, run.name);

  const queued = [next, last, beta[3], gamma[2], blocked];
  const listed = new Map(owner.reader.listAgents().map((run) => [run.run_id, run]));
  for (const run of queued) {
    const reason = run === blocked ? "dependencies" : "capacity";
    assert.equal(ports.has(run.agent_id), false, run.name);
    assert.equal(owner.reader.view(run.run_id).status, "queued", run.name);
    assert.equal(owner.reader.view(run.run_id).queued_for, reason, run.name);
    assert.equal(listed.get(run.run_id).queued_for, reason, run.name);
  }
  const published = await publisher.publishModelResult(
    { kind: "wait", agent_ids: queued.map((run) => run.agent_id), wait_ms: 0 },
    { validate() {} },
  );
  assert.deepEqual(
    new Map(JSON.parse(published.content[0].text).tasks.map((row) => [row.agent, row.queued_for])),
    new Map(
      queued.map((run) => [run.name, run === blocked ? "dependencies" : "provider_capacity"]),
    ),
  );

  const firstPort = ports.get(first.agent_id);
  assert.equal(owner.stop(first.run_id).result, "stop_requested");
  await nextTurn();
  assert.equal(firstPort.stops, 1);
  assert.equal(owner.reader.view(first.run_id).execution_exited, false);
  rows(owner, ["alpha", 1, 2, 1], ["beta", 3, 2, 3], ["gamma", 2, 1, 2]);
  assert.equal(owner.reader.view(next.run_id).queued_for, "capacity");

  ports.get(beta[0].agent_id).finish();
  await nextTurn();
  assert.equal(ports.get(beta[3].agent_id)?.entered, true, "beta skips the saturated alpha head");
  assert.equal(ports.has(next.agent_id), false);
  firstPort.finish("aborted");
  await settled(owner, first, "stopped");
  await nextTurn();
  assert.equal(ports.get(next.agent_id)?.entered, true);
  assert.equal(owner.reader.view(next.run_id).queued_for, undefined);
  assert.equal(ports.has(last.agent_id), false, "alpha still preserves its own FIFO order");
});

test("omitted fallback is four, and provider names are literal own keys", async (t) => {
  const overrides = Object.freeze(
    Object.assign(Object.create(null), {
      ["__proto__"]: 1,
      "Alpha ": 1,
      constructor: Number.MAX_SAFE_INTEGER,
    }),
  );
  const { owner, ports } = await openOwner(t, { concurrency_by_provider: overrides });
  const first = await submit(owner, "proto-first", "__proto__");
  const next = await submit(owner, "proto-next", "__proto__");
  const upper = await submit(owner, "upper", "Alpha ");
  const lower = await submit(owner, "lower", "alpha ");
  const trimmed = await submit(owner, "trimmed", "Alpha");
  const constructor = await submit(owner, "constructor", "constructor");
  const fallback = [];
  for (let index = 1; index <= 5; index++)
    fallback.push(await submit(owner, `default-${index}`, "toString"));
  await nextTurn();
  rows(
    owner,
    ["__proto__", 1, 1, 1],
    ["Alpha ", 1, 0, 1],
    ["alpha ", 1, 0, 4],
    ["Alpha", 1, 0, 4],
    ["constructor", 1, 0, Number.MAX_SAFE_INTEGER],
    ["toString", 4, 1, 4],
  );
  assert.equal(owner.reader.stats().limits.concurrency, 4);
  for (const run of [first, upper, lower, trimmed, constructor, ...fallback.slice(0, 4)])
    assert.equal(ports.get(run.agent_id)?.entered, true, run.name);
  for (const run of [next, fallback[4]])
    assert.equal(owner.reader.view(run.run_id).queued_for, "capacity", run.name);
});

test("Owners snapshot caller limits without mutating them or sharing live capacity", async (t) => {
  const overrides = { alpha: 1 };
  const record = Proxy.revocable(overrides, {
    get() {
      assert.fail("limits are data entries");
    },
  });
  const first = await openOwner(t, { concurrency: 3, concurrency_by_provider: record.proxy });
  record.revoke(); // The host record need not remain readable after open.
  assert.equal(first.options.concurrency, 3);
  assert.equal(first.options.concurrency_by_provider, record.proxy);
  assert.deepEqual(overrides, { alpha: 1 });

  overrides.alpha = 2;
  const second = await openOwner(t, { concurrency: 3, concurrency_by_provider: overrides });
  first.options.concurrency = 7;
  first.options.concurrency_by_provider = { alpha: 7 };
  let lateReads = 0;
  Object.defineProperty(overrides, "alpha", {
    get() {
      lateReads++;
      return 7;
    },
  });
  overrides.beta = 7;

  await submit(first.owner, "first", "alpha");
  const snapshot = first.owner.reader.stats();
  Reflect.set(snapshot.limits, "concurrency", 7);
  Reflect.set(snapshot.providers[0], "limit", 7);
  const firstQueued = await submit(first.owner, "first-queued", "alpha");
  await submit(first.owner, "first-fallback", "beta");
  await submit(second.owner, "second", "alpha");
  await submit(second.owner, "second-peer", "alpha");
  const secondQueued = await submit(second.owner, "second-queued", "alpha");
  rows(first.owner, ["alpha", 1, 1, 1], ["beta", 1, 0, 3]);
  rows(second.owner, ["alpha", 2, 1, 2]);
  assert.equal(first.owner.reader.view(firstQueued.run_id).queued_for, "capacity");
  assert.equal(second.owner.reader.view(secondQueued.run_id).queued_for, "capacity");
  assert.equal(first.owner.reader.stats().limits.concurrency, 3);
  assert.equal(lateReads, 0, "scheduling and reads do not revisit the caller's map");
});

test("resident and queue caps remain Owner-wide despite different provider limits", async (t) => {
  const { owner, ports } = await openOwner(t, {
    concurrency: 2,
    concurrency_by_provider: { alpha: 1, beta: 1, gamma: 3 },
    resident_limit: 5,
    queue_limit: 2,
  });
  await submit(owner, "alpha", "alpha");
  const beta = await submit(owner, "beta", "beta");
  await submit(owner, "alpha-queued", "alpha");
  await submit(owner, "beta-queued", "beta");
  await assert.rejects(submit(owner, "queue-overflow", "gamma"), code("QUEUE_FULL"));
  rows(owner, ["alpha", 1, 1, 1], ["beta", 1, 1, 1]);
  assert.equal(owner.reader.stats().resident, 4);

  await nextTurn();
  ports.get(beta.agent_id).finish();
  await settled(owner, beta, "completed");
  await submit(owner, "gamma", "gamma");
  await assert.rejects(submit(owner, "resident-overflow", "gamma"), code("RESIDENT_LIMIT"));
  assert.equal(owner.reader.stats().resident, 5, "completed-unreleased Agents remain resident");
  assert.equal(owner.reader.stats().runs, 5, "neither rejected request is admitted");
  rows(owner, ["alpha", 1, 1, 1], ["beta", 1, 0, 1], ["gamma", 1, 0, 3]);
});

test("Owner drain stops queued work and keeps occupied provider slots until actual exit", async (t) => {
  const { owner, lease, ports } = await openOwner(t, {
    concurrency: 2,
    concurrency_by_provider: { alpha: 1, beta: 3 },
  });
  const alpha = await submit(owner, "alpha", "alpha");
  const next = await submit(owner, "alpha-queued", "alpha");
  const beta = await submit(owner, "beta", "beta");
  await nextTurn();
  const expired = await owner.shutdown(0);
  assert.equal(expired.closed, false);
  assert.equal(lease.closes, 0);
  await settled(owner, next, "stopped");
  rows(owner, ["alpha", 1, 0, 1], ["beta", 1, 0, 3]);
  assert.equal(ports.get(alpha.agent_id).stops, 1);
  assert.equal(ports.get(beta.agent_id).stops, 1);
  assert.equal(ports.has(next.agent_id), false);

  ports.get(alpha.agent_id).finish("aborted");
  await settled(owner, alpha, "stopped");
  rows(owner, ["beta", 1, 0, 3]);
  assert.equal(lease.closes, 0);
  ports.get(beta.agent_id).finish("aborted");
  assert.equal((await owner.shutdown(1000)).closed, true);
  rows(owner);
  assert.equal(owner.reader.stats().resident, 0);
  assert.equal(lease.closes, 1);
});

for (const reenter of [true, false]) {
  test(`a start clock ${reenter ? "effect attempt" : "throw"} fails only the admitted Run`, async (t) => {
    let firstRunId;
    let refusal;
    let armed = false;
    const { owner, ports } = await openOwner(t, {
      concurrency_by_provider: { alpha: 1 },
      onContextChange({ kind, run_id }) {
        // Arm after admission's clock read and before the pump starts the Run.
        if (kind === "submit" && firstRunId === undefined) {
          firstRunId = run_id;
          armed = true;
        }
      },
      clock: {
        mono() {
          if (armed) {
            armed = false;
            if (!reenter) throw new Error("fixture start clock threw");
            // Even a swallowed synchronous refusal invalidates the host read.
            try {
              owner.stop(firstRunId);
            } catch (error) {
              refusal = error.code;
            }
          }
          return 0;
        },
      },
    });
    const run = await submit(owner, "start-failure", "alpha");
    assert.equal(run.run_id, firstRunId);
    if (reenter) assert.equal(refusal, "OBSERVATION_REENTRANCY");
    const failed = await settled(owner, run, "failed");
    assert.equal(failed.execution_exited, true);
    assert.equal(failed.outcome.reason, "execution_error");
    assert.match(
      failed.outcome.error,
      reenter ? /OBSERVATION_REENTRANCY/ : /fixture start clock threw/,
    );
    assert.equal(ports.size, 0, "the failed Run never invokes the session factory");
    rows(owner);

    const peer = await submit(owner, "start-peer", "alpha");
    await nextTurn();
    assert.equal(ports.get(peer.agent_id)?.entered, true);
    rows(owner, ["alpha", 1, 0, 1]);
    ports.get(peer.agent_id).finish();
    await settled(owner, peer, "completed");
  });
}

for (const [kind, makeFailure] of [
  [
    "SessionInitializationError",
    () => new SessionInitializationError("fixture clock startup", "fixture uncertain cleanup"),
  ],
  [
    "SessionUnavailableError with usage",
    () => {
      const error = new SessionUnavailableError("fixture clock unavailable", new Error("offline"));
      error.usage = addToLedger(
        undefined,
        { input: 4, output: 2, cache_read: 0, cache_write: 0, cost: 0.5 },
        "alpha/fixture",
      );
      return error;
    },
  ],
  [
    "revoked proxy",
    () => {
      const { proxy, revoke } = Proxy.revocable(new Error("fixture clock unavailable"), {});
      revoke();
      return proxy;
    },
  ],
]) {
  test(`start clock throwing ${kind} is not a session failure`, async (t) => {
    const failure = makeFailure();
    const createSession = t.mock.fn(async () => {
      throw new Error("the session factory must not run");
    });
    let clockThrows = 0,
      armed = false;
    const { owner, lease } = await openOwner(t, {
      createSession,
      concurrency_by_provider: { alpha: 1 },
      onContextChange({ kind }) {
        if (kind === "submit") armed = true; // Admission has already read the clock.
      },
      clock: {
        mono() {
          if (!armed) return 0;
          armed = false;
          clockThrows++;
          throw failure;
        },
      },
    });
    const run = await submit(owner, "start-failure", "alpha");
    const failed = await settled(owner, run, "failed");
    assert.equal(clockThrows, 1);
    assert.equal(createSession.mock.callCount(), 0);
    assert.equal(failed.phase, "settled");
    assert.equal(failed.execution_exited, true);
    assert.equal(failed.outcome.reason, "execution_error");
    assert.deepEqual(failed.cleanup_errors, []);
    assert.equal(failed.owner_blocked, false);
    assert.equal(failed.usage, undefined);
    assert.equal(failed.agent_cost, undefined);
    rows(owner);

    const state = owner.reader.stats();
    assert.equal(state.internal_error, undefined);
    assert.equal(state.cleanup_uncertain, false);
    assert.equal(state.finalizing, 0);
    assert.equal(state.resident, 0);
    assert.equal(state.reserved_output_chars, 0);
    assert.equal(state.retained_output_chars, 0);
    assert.equal(state.unreported_usage, undefined);
    assert.equal(owner.drainUsage(), undefined);
    assert.deepEqual(state.settled_reasons, { "failed/execution_error": 1 });
    assert.equal(owner.stop(run.run_id).result, "already_terminal");
    assert.equal(lease.closes, 0, "settling a Run is not closing its Owner");
    const closed = await owner.shutdown(1000);
    assert.equal(closed.closed, true);
    assert.equal(closed.cleanup_uncertain, false);
    assert.deepEqual(closed.settled_reasons, state.settled_reasons);
    assert.equal(closed.unreported_usage, undefined);
    assert.equal(lease.closes, 1);
  });
}

test("formatting a failed start clock cannot stop the Run", async (t) => {
  let current, armed, refusal;
  const { owner, ports } = await openOwner(t, {
    onContextChange({ kind, run_id }) {
      if (kind === "submit") {
        current = run_id;
        armed = true;
      }
    },
    clock: {
      mono() {
        if (!armed) return 0;
        armed = false;
        throw {
          toString() {
            try {
              owner.stop(current);
            } catch (error) {
              refusal = error.code;
            }
            return "untrusted clock diagnostic";
          },
        };
      },
    },
  });
  const run = await submit(owner, "start-failure", "alpha");
  const failed = await settled(owner, run, "failed");
  assert.equal(refusal, "OBSERVATION_REENTRANCY");
  assert.equal(failed.outcome.error, "START_CLOCK_FAILED");
  assert.equal(failed.stop_reason, undefined);
  assert.equal(ports.size, 0);
});

test("an exit-duration clock throw preserves results and usage and frees the provider slot", async (t) => {
  let armed = false;
  const { owner, ports } = await openOwner(t, {
    concurrency_by_provider: { alpha: 1 },
    clock: {
      mono() {
        if (armed) {
          armed = false;
          throw new Error("fixture exit clock threw");
        }
        return 0;
      },
    },
  });
  const run = await submit(owner, "exit-failure", "alpha");
  const peer = await submit(owner, "exit-peer", "alpha");
  await nextTurn();
  const port = ports.get(run.agent_id);
  assert.equal(port?.entered, true);
  assert.equal(owner.reader.view(peer.run_id).queued_for, "capacity");
  rows(owner, ["alpha", 1, 1, 1]);

  const output = boundedOutput("exit confirmed with a result", 64);
  const usage = addToLedger(
    undefined,
    { input: 2, output: 3, cache_read: 0, cache_write: 0, cost: 0.25 },
    "alpha/fixture",
  );
  // The executor's exit resolution makes the duration read the next clock call.
  armed = true;
  port.finish("success", { output, usage });
  const completed = await settled(owner, run, "completed");
  assert.equal(armed, false, "the clock threw during exit");
  assert.equal(completed.execution_exited, true);
  assert.equal(completed.outcome.reason, undefined);
  assert.deepEqual(completed.cleanup_errors, []);
  assert.equal(owner.reader.getResult(run.run_id).text, output.text);
  assert.deepEqual(completed.usage, usage);
  assert.deepEqual(owner.drainUsage(), usage);
  assert.equal(owner.reader.stats().cleanup_uncertain, false);
  await nextTurn();
  assert.equal(ports.get(peer.agent_id)?.entered, true);
  rows(owner, ["alpha", 1, 0, 1]);
  ports.get(peer.agent_id).finish();
  await settled(owner, peer, "completed");
});

test("malformed or unreadable overrides reject without evaluating accessors and close the lease", async () => {
  let getterCalls = 0;
  const unreadable = new Proxy(
    { alpha: 1 },
    {
      getOwnPropertyDescriptor() {
        throw new Error("host record is unreadable");
      },
    },
  );
  const accessor = (enumerable) =>
    Object.defineProperty({ beta: 3 }, "alpha", {
      enumerable,
      get() {
        getterCalls++;
        return 1;
      },
    });
  const invalid = [
    ["null", null],
    ["string", "alpha"],
    ["array", [1]],
    ["Map", new Map([["alpha", 1]])],
    ["custom prototype", Object.assign(Object.create({ inherited: 3 }), { alpha: 1 })],
    ["unreadable table", unreadable],
    ["empty provider", { "": 1 }],
    ["symbol provider", { [Symbol("alpha")]: 1 }],
    ["accessor", accessor(true)],
    ["hidden accessor", accessor(false)],
    ...[0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, "1", undefined].map((value) => [
      `invalid value ${String(value)} (${typeof value})`,
      { alpha: value },
    ]),
  ];
  for (const [label, concurrency_by_provider] of invalid) {
    const owner = fixtureLease();
    await assert.rejects(
      OwnerController.open({
        owner,
        concurrency_by_provider,
        async createSession() {
          assert.fail("invalid options must not start a session");
        },
      }),
      code("INVALID_LIMIT"),
      label,
    );
    assert.equal(owner.closes, 1, label);
  }
  assert.equal(getterCalls, 0);
});
