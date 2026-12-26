// Real development SDK with deterministic provider IO; no credentials, network,
// permission-guard acceptance, live model or deployment claims.
import assert from "node:assert/strict";
import test from "node:test";
import { until } from "../../support/controller-fixture.mjs";
import { recordChildUsage } from "../../../dist/packages/hearth/runtime/usage-delivery.js";
import { longRunFixture as fixture, usage, blob } from "../../support/long-run-fixture.mjs";

const latch = () => {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
const allPartial = ["input", "output", "cache_read", "cache_write", "cost"];

test("real SDK: standalone and nested tool bills count once, only during their Run", async (t) => {
  const f = await fixture(t, ({ index }) => (index === 1 ? blob : { text: "ok" }), {
    tools: ["blob", "inner_billed"],
    extensions: [
      (pi) => {
        pi.on("agent_start", () => {
          pi.appendUsage({
            kind: "fixture",
            provider: "other",
            model: "helper",
            usage: { ...usage(3), alehousePartial: ["cache_read"] },
          });
        });
        pi.registerTool({
          name: "inner_billed",
          label: "Inner",
          description: "Nested fixture",
          parameters: { type: "object", properties: {} },
          execute: async () => ({ content: [], usage: usage(5) }),
        });
      },
    ],
    toolExecute: async (_id, _args, _signal, _update, ctx) => {
      await ctx.executeTool("inner_billed", {});
      return { content: [{ type: "text", text: "done" }] };
    },
  });
  const first = await f.end(await f.submit());
  assert.equal(first.status, "completed");
  const bill = f.controller.drainUsage();
  assert.equal(f.session.getSessionStats().cost, 10);
  assert.equal(bill.total.cost, 10);
  assert.equal(bill.total.input, 40);
  assert.deepEqual(first.usage, bill);
  assert.equal(bill.byModel["alehouse-long-run/controlled"].cost, 2);
  assert.equal(bill.byModel["other/helper"].cost, 3);
  assert.equal(bill.byModel["unknown/tools"].cost, 5);
  assert.deepEqual(bill.partial, ["cache_read"]);
  const reused = await f.end(await f.submit({ resume: first.agent_id, prompt: "Next" }));
  assert.equal(reused.usage.total.cost, 4);
  assert.equal(f.controller.drainUsage().total.cost, 4);
  assert.equal(f.session.getSessionStats().cost, 14);
});

for (const continuing of [undefined, "first", "second"]) {
  test(`real SDK: tool batch reminder when ${continuing ?? "neither"} continues`, async (t) => {
    const tools = [
      { type: "text", text: "final" },
      { ...blob.tools[0], id: "first" },
      { ...blob.tools[0], id: "second" },
    ];
    const nested = t.mock.fn(async () => ({ content: [] }));
    const f = await fixture(t, ({ index }) => (index === 1 ? { tools } : { text: "more" }), {
      tools: ["blob", "nested"],
      extensions: [
        (pi) => {
          pi.registerTool({
            name: "nested",
            label: "Nested",
            description: "Does not decide the outer batch's continuation",
            parameters: { type: "object", properties: {} },
            execute: nested,
          });
        },
      ],
      toolExecute: async (id, _args, _signal, _update, ctx) => {
        if (id === "second") await ctx.executeTool("nested", {});
        return { content: [], terminate: id !== continuing };
      },
    });
    // Force a terminating result to arrive before the call that settles the decision.
    if (continuing === "second") f.session.agent.toolExecution = "sequential";
    const boundary = t.mock.method(f.session.extensionRunner, "emitBoundary");
    const run = await f.submit({ ...f.task(), max_turns: 1 });
    const result = await f.end(run);
    assert.equal(nested.mock.callCount(), 1);
    assert.equal(result.status, "completed");
    assert.equal(f.requests.length, continuing ? 2 : 1);
    assert.equal(result.outcome.limit_reached, !!continuing);
    assert.equal(f.controller.getResult(run.run_id).text, continuing ? "more" : "final");
    if (continuing) {
      assert.match(JSON.stringify(f.requests[1].context.messages), /Turn limit reached/);
      assert.ok(
        !boundary.mock.calls.some(({ arguments: [event] }) => event.type === "turn_end"),
        "a mixed batch must not make Pi project the branch just for Hearth",
      );
    }
  });
}

// Each request includes the previous turns. With default steering, the extension's
// message already heads the queue; only "all" can deliver both on the next turn.
for (const [kind, mode, expected] of [
  ["explicit", "all", [[], ["Turn limit reached"]]],
  ["queued", "all", [[], ["Follow up", "Turn limit reached"]]],
  ["queued", "default", [[], ["Follow up"], ["Follow up", "Turn limit reached"]]],
]) {
  test(`real SDK: ${kind} continuation after a terminating tool (${mode} steering)`, async (t) => {
    const f = await fixture(t, ({ index }) => (index === 1 ? blob : { text: `answer ${index}` }), {
      extensions: [
        (pi) => {
          pi.on("turn_end", ({ toolResults }) => {
            if (!toolResults.length) return;
            if (kind === "explicit") return { continue: true };
            pi.sendMessage({ customType: "fixture", content: "Follow up", display: false });
          });
        },
      ],
      toolExecute: async () => ({ content: [], terminate: true }),
    });
    if (mode === "all") f.session.agent.steeringMode = "all";
    else assert.equal(f.session.agent.steeringMode, "one-at-a-time");
    const run = await f.submit({ ...f.task(), max_turns: 1 });
    const result = await f.end(run);
    assert.equal(result.status, "completed");
    assert.equal(result.outcome.limit_reached, true);
    assert.deepEqual(
      f.requests.map(
        ({ context }) =>
          JSON.stringify(context.messages).match(/Follow up|Turn limit reached/g) ?? [],
      ),
      expected,
    );
    assert.equal(f.controller.getResult(run.run_id).text, `answer ${expected.length}`);
  });
}

test("real SDK: a previous tool batch does not extend an exact-budget final turn", async (t) => {
  const f = await fixture(t, ({ index }) => (index === 1 ? blob : { text: "done" }), {
    toolExecute: async () => ({ content: [] }),
  });
  const result = await f.end(await f.submit({ ...f.task(), max_turns: 2 }));
  assert.equal(result.status, "completed");
  assert.equal(result.outcome.limit_reached, false);
  assert.equal(f.requests.length, 2);
});

test("real SDK: extension boundary compactions count once each, only on their own Run", async (t) => {
  const draft = {
    type: "compaction",
    summary: "snapshot",
    firstKeptEntryId: null,
    usage: usage(2),
  };
  let first = true,
    liveCost;
  const f = await fixture(t, () => ({ text: "done" }), {
    extensions: [
      (pi) => {
        pi.on("turn_end", () => (first ? { entries: [draft] } : undefined));
        pi.on("agent_before_settle", () => {
          if (!first) return;
          first = false;
          liveCost = f.controller.view(f.controller.listAgents()[0].run_id).usage?.total.cost;
          return { entries: [draft] };
        });
      },
    ],
  });
  const result = await f.end(await f.submit());
  assert.equal(result.status, "completed");
  assert.equal(f.manager.getEntries().filter((entry) => entry.type === "compaction").length, 2);
  assert(!f.events.some((event) => event.type === "compaction_start"));
  assert.equal(liveCost, 3, "the first summary is visible before settlement");
  assert.equal(result.usage.total.cost, 5);
  assert.equal(result.usage.total.input, 30);
  assert.equal(result.usage.byModel["compaction/unknown"].cost, 4);
  assert.deepEqual(result.usage.partial, []);
  assert.deepEqual(f.controller.drainUsage(), result.usage);

  const next = await f.end(await f.submit({ resume: result.agent_id, prompt: "Next" }));
  assert.equal(next.status, "completed");
  assert.equal(next.usage.total.cost, 1);
});

test("real SDK: a missed boundary charge survives failure without rebilling a paired summary", async (t) => {
  const bill = usage(2);
  const f = await fixture(t, ({ index }) => (index === 1 ? blob : { text: "done" }), {
    extensions: [
      (pi) => {
        pi.on("session_before_compact", ({ preparation: { firstKeptEntryId, tokensBefore } }) => ({
          compaction: { summary: "regular", firstKeptEntryId, tokensBefore, usage: bill },
        }));
        pi.on("agent_before_settle", () => ({
          entries: [{ type: "compaction", summary: "extra", firstKeptEntryId: null, usage: bill }],
        }));
      },
    ],
  });
  const unsubscribe = f.session.subscribe(({ type, entry }) => {
    if (type === "entry_appended" && entry.type === "compaction")
      throw new Error("boundary listener failed");
  });
  const result = await f.end(await f.submit());
  unsubscribe();
  assert.equal(result.status, "failed");
  assert.match(result.outcome.error, /boundary listener failed/);
  assert.equal(result.usage.byModel["compaction/alehouse-long-run/controlled"].cost, 2);
  assert.equal(result.usage.byModel["compaction/unknown"].cost, 2);
  assert.equal(result.usage.total.cost, 6);
  assert.deepEqual(f.controller.drainUsage(), result.usage);
});

test("real SDK: a missed standalone notification is reconciled once, even off the active branch", async (t) => {
  let starts = 0,
    liveCost;
  const f = await fixture(t, () => ({ text: "ok" }), {
    extensions: [
      (pi) => {
        pi.on("agent_start", () => {
          if (++starts !== 1) return;
          const row = { kind: "fixture", provider: "other", model: "helper", usage: usage(3) };
          pi.appendUsage(row);
          liveCost = f.controller.view(f.controller.listAgents()[0].run_id).usage?.total.cost;
          pi.appendUsage(row); // Same usage object, distinct journal entry.
        });
      },
    ],
  });
  const ids = [];
  const unsubscribe = f.session.subscribe(({ type, entry }) => {
    if (type !== "entry_appended" || entry.type !== "usage") return;
    ids.push(entry.id);
    if (ids.length === 2) {
      f.manager.branch(ids[0]);
      throw new Error("listener failed after storage, before Hearth");
    }
  });
  const first = await f.end(await f.submit(f.task("First")));
  unsubscribe();
  assert.equal(first.status, "completed");
  assert.equal(liveCost, 3, "the first notification still updates the live Run");
  assert.equal(ids.length, 2);
  assert.equal(f.manager.getEntry(ids[1]).usage.cost.total, 3);
  assert(!f.manager.getBranch().some((entry) => entry.id === ids[1]));
  assert.equal(first.usage.byModel["other/helper"].cost, 6);
  assert.equal(first.usage.total.cost, 7);
  assert.deepEqual(first.usage.partial, []);
  assert.deepEqual(f.controller.drainUsage(), first.usage);
  assert.equal(f.controller.drainUsage(), undefined);

  const next = await f.end(await f.submit({ resume: first.agent_id, prompt: "Next" }));
  assert.equal(next.status, "completed");
  assert.equal(next.usage.total.cost, 1);
  assert.deepEqual(f.controller.drainUsage(), next.usage);
  assert.equal(f.controller.drainUsage(), undefined);
});

test("real SDK: a listener advancing the leaf then throwing does not rebill a stored row", async (t) => {
  let api;
  const f = await fixture(t, () => ({ text: "ok" }), {
    extensions: [
      (pi) => {
        api = pi;
      },
    ],
  });
  await f.end(await f.submit());
  const unsubscribe = f.session.subscribe((event) => {
    if (event.type !== "entry_appended" || event.entry.type !== "usage") return;
    api.appendEntry("fixture-audit", {});
    throw new Error("after storage");
  });
  const before = f.session.getSessionStats().cost;
  recordChildUsage(api, f.controller, f.manager);
  unsubscribe();
  assert.equal(f.manager.getLeafEntry().type, "custom");
  recordChildUsage(api, f.controller, f.manager);
  assert.equal(f.manager.getEntries().filter((entry) => entry.type === "usage").length, 1);
  assert.equal(f.session.getSessionStats().cost - before, 1);
});

test(
  "real SDK: delayed initialization and a held response have no task deadline or injected warning",
  { timeout: 10000 },
  async (t) => {
    const sessionRelease = latch(),
      responseRelease = latch();
    t.after(() => {
      sessionRelease.resolve();
      responseRelease.resolve();
    });
    const fetch = t.mock.method(globalThis, "fetch", () => {
      assert.fail("untimed SDK fixture attempted network IO");
    });
    let mono = 0,
      initializations = 0;
    const f = await fixture(
      t,
      async (request) => {
        if (!request.summary && request.index === 1) await responseRelease.promise;
        return { text: `SDK_DELAYED_FINAL_${request.index}` };
      },
      {
        window: 128000,
        controllerOptions: {
          concurrency: 1,
          clock: { mono: () => mono },
        },
        beforeCreateSession: async () => {
          initializations++;
          await sessionRelease.promise;
        },
      },
    );
    const text = (message) =>
      typeof message.content === "string"
        ? message.content
        : message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("");
    const request = f.task("SDK_DELAYED_ORIGINAL_TASK");
    const runPort = t.mock.method(f.port, "run", f.port.run.bind(f.port));
    const steer = t.mock.method(f.port, "steer", f.port.steer.bind(f.port));
    const stop = t.mock.method(f.port, "stop", f.port.stop.bind(f.port));
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const run = await f.submit(request);
    await until(() => initializations === 1);
    assert.equal(f.controller.view(run.run_id).phase, "initializing");
    const twoDays = 2 * 24 * 60 * 60 * 1000;
    mono += twoDays;
    t.mock.timers.tick(twoDays);
    assert.equal(f.controller.view(run.run_id).status, "running");
    assert.equal(f.requests.length, 0);
    assert.equal(runPort.mock.callCount(), 0);
    sessionRelease.resolve();
    await until(() => f.requests.length === 1);
    mono += twoDays;
    t.mock.timers.tick(twoDays);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(f.controller.view(run.run_id).status, "running");
    assert.equal(f.controller.view(run.run_id).execution_elapsed_ms, 2 * twoDays);
    assert.equal(steer.mock.callCount(), 0);
    assert.equal(stop.mock.callCount(), 0);
    const firstInput = f.requests[0].context.messages.filter((message) => message.role === "user");
    assert.deepEqual(
      firstInput.map(text),
      [request.prompt],
      "only the original task enters the provider input",
    );
    responseRelease.resolve();
    const result = await f.end(run);
    assert.equal(result.status, "completed");
    assert.equal(result.outcome.limit_reached, false);
    assert.equal(result.resumable, true);
    assert.equal(result.execution_exited, true);
    assert.deepEqual(result.cleanup_errors, []);
    assert.deepEqual(result.discarded_inputs, []);
    assert.equal(f.controller.getResult(run.run_id).text, "SDK_DELAYED_FINAL_1");
    const next = await f.submit({ resume: run.agent_id, prompt: "SDK_REUSED_TASK" });
    const reused = await f.end(next);
    assert.equal(initializations, 1);
    assert.equal(reused.status, "completed");
    assert.equal(runPort.mock.callCount(), 2);
    assert.equal(steer.mock.callCount(), 0);
    assert.equal(stop.mock.callCount(), 0);
    assert.equal(
      text(
        f.requests
          .at(-1)
          .context.messages.filter((message) => message.role === "user")
          .at(-1),
      ),
      "SDK_REUSED_TASK",
    );
    assert.equal(f.session.isIdle, true);
    assert.deepEqual(f.port.clearInputs(), []);
    assert.equal(f.gate.tickets.size, 0);
    assert.equal(f.gate.uncertain, false);
    assert.equal(fetch.mock.callCount(), 0);
  },
);

test(
  "real SDK: a held tool has no task timeout, and explicit stop still waits for its actual exit",
  { timeout: 10000 },
  async (t) => {
    const entered = latch(),
      released = latch();
    t.after(() => released.resolve());
    t.mock.method(globalThis, "fetch", () => {
      assert.fail("held tool fixture attempted network IO");
    });
    const f = await fixture(t, async () => blob, {
      window: 128000,
      toolExecute: async (_id, _params, signal) => {
        entered.resolve(signal);
        await released.promise;
        return { content: [{ type: "text", text: "tool finally returned" }] };
      },
    });
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const run = await f.submit(),
      signal = await entered.promise;
    t.mock.timers.tick(2 * 24 * 60 * 60 * 1000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(signal.aborted, false);
    assert.equal(f.controller.view(run.run_id).status, "running");
    assert.equal(f.controller.view(run.run_id).runtime.activity, "tool");
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.session.getSteeringMessages(), []);
    f.controller.stop(run.run_id);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(signal.aborted, true);
    assert.equal(f.controller.view(run.run_id).status, "stopping");
    assert.equal(f.controller.view(run.run_id).execution_exited, false);
    assert.equal(f.controller.stats().active, 1);
    assert.equal(f.session.isIdle, false);
    released.resolve();
    const result = await f.end(run);
    assert.equal(result.status, "stopped");
    assert.equal(result.stop_reason, "stop_requested");
    assert.equal(result.execution_exited, true);
    assert.equal(f.controller.stats().active, 0);
    assert.equal(f.requests.length, 1, "stop must not issue a follow-up provider request");
    assert.deepEqual(f.session.getSteeringMessages(), []);
  },
);

const callbackFaults = [
  ["inputEntered", "inputEntered", () => true],
  ["turnStart", "turnStart", () => true],
  ["turnEnd", "turnEnd", () => true],
  ["output-start", "outputDelta", (value) => value.type === "reset"],
  ["output-delta", "outputDelta", (value) => value.type === "append" && value.text === "CALLBACK_"],
  ["output-end", "output", (value) => value.text === "CALLBACK_FINAL"],
];
for (const [point, method, matches] of callbackFaults)
  for (const persistent of [false, true]) {
    test(
      `real SDK: ${point} callback failure is contained without success or reuse (persistent=${persistent})`,
      { timeout: 10000 },
      async (t) => {
        t.mock.method(globalThis, "fetch", () => {
          assert.fail("callback fixture attempted network IO");
        });
        const f = await fixture(t, async () => ({ text: "CALLBACK_FINAL", deltas: ["CALLBACK_"] }));
        const original = f.port.run.bind(f.port),
          subscribe = f.session.subscribe.bind(f.session);
        let failures = 0,
          listeners = 0;
        t.mock.method(f.session, "subscribe", (listener) => {
          listeners++;
          const off = subscribe(listener);
          return () => {
            listeners--;
            off();
          };
        });
        t.mock.method(f.port, "run", (prompt, callbacks) => {
          assert.equal(
            typeof callbacks.outputDelta,
            "function",
            "the production Owner supplies the incremental seam",
          );
          return original(prompt, {
            ...callbacks,
            [method](...args) {
              if (matches(...args) && (!failures || persistent)) {
                failures++;
                throw new Error(`CONTROL_CALLBACK_FAILED:${point}`);
              }
              return callbacks[method](...args);
            },
          });
        });
        const run = await f.submit(f.task("Finish once")),
          result = await f.end(run);
        assert(failures > 0, "the actual SDK event must reach the selected callback");
        assert.equal(result.status, "failed");
        if (["output-end", "turnEnd"].includes(point)) {
          assert.equal(
            result.usage.total.cost,
            1,
            "an observed priced response must survive its callback's failure",
          );
        }
        assert.equal(result.resumable, false);
        assert.equal(result.unavailable_reason, "run_callback_failed");
        assert.match(result.outcome.error, /CONTROL_CALLBACK_FAILED/);
        assert.equal(result.execution_exited, true);
        assert.equal(result.finalization_pending, false);
        assert.equal(result.resident, false);
        assert.equal(f.session.isIdle, true);
        assert.equal(listeners, 0);
        assert.equal(
          failures,
          1,
          "after a failed control sink, further callbacks cannot amplify diagnostics",
        );
        await assert.rejects(f.submit({ resume: run.agent_id, prompt: "must not reuse" }), {
          code: "AGENT_UNAVAILABLE",
        });
        assert(f.requests.length <= 1, "a callback fault must not send another provider request");
        assert.equal(f.controller.drainUsage()?.total.cost ?? 0, result.usage?.total.cost ?? 0);
        assert.equal(f.controller.drainUsage(), undefined);
      },
    );
  }

test(
  "real SDK: a consumer that drops the required outputDelta seam fails closed without success or reuse",
  { timeout: 10000 },
  async (t) => {
    const fetch = t.mock.method(globalThis, "fetch", () => {
      assert.fail("callback fixture attempted network IO");
    });
    const f = await fixture(t, async () => ({
      text: "CALLBACK_FINAL",
      deltas: ["CALLBACK_", "FINAL"],
    }));
    const original = f.port.run.bind(f.port),
      observed = [];
    t.mock.method(f.port, "run", (prompt, callbacks) => {
      // outputDelta is a required part of RunCallbacks; dropping it must fail
      // the Run closed instead of succeeding without incremental delivery.
      const { outputDelta, ...withoutDelta } = callbacks;
      assert.equal(typeof outputDelta, "function");
      assert.equal(Object.hasOwn(withoutDelta, "outputDelta"), false);
      return original(prompt, {
        ...withoutDelta,
        output(value) {
          observed.push({ ...value });
          return callbacks.output(value);
        },
      });
    });
    const run = await f.submit(f.task("Finish once")),
      result = await f.end(run);
    assert.deepEqual(observed, [], "there is no per-token snapshot fallback to receive");
    assert.equal(result.status, "failed");
    assert.equal(result.unavailable_reason, "run_callback_failed");
    assert.equal(result.resumable, false);
    assert.equal(result.execution_exited, true);
    assert.equal(result.finalization_pending, false);
    assert.equal(result.resident, false);
    assert.match(result.outcome.error, /outputDelta is not a function/);
    assert.equal(f.session.isIdle, true);
    await assert.rejects(f.submit({ resume: run.agent_id, prompt: "must not reuse" }), {
      code: "AGENT_UNAVAILABLE",
    });
    assert(f.requests.length <= 1, "a missing-seam fault must not send another provider request");
    assert.equal(f.controller.drainUsage()?.total.cost ?? 0, result.usage?.total.cost ?? 0);
    assert.equal(f.controller.drainUsage(), undefined);
    assert.equal(fetch.mock.callCount(), 0);
  },
);

for (const rejects of [false, true])
  test(
    `real SDK: opaque callback failure retains ownership through its tracked abort (rejects=${rejects})`,
    { timeout: 10000 },
    async (t) => {
      const released = latch(),
        abortEntered = latch(),
        aborts = [];
      t.after(() => released.resolve());
      t.mock.method(globalThis, "fetch", () => {
        assert.fail("callback fixture attempted network IO");
      });
      const f = await fixture(t, async () => ({ text: "CALLBACK_FINAL" }));
      const original = f.port.run.bind(f.port),
        abort = f.session.abort.bind(f.session);
      const disposed = t.mock.method(f.session, "dispose", f.session.dispose.bind(f.session));
      t.mock.method(f.session, "abort", async () => {
        aborts.push({ accepting: f.gate.accepting, stopped: f.gate.stopped });
        await abort();
        abortEntered.resolve();
        await released.promise;
        if (rejects) throw new Error("TRACKED_ABORT_REJECTED");
      });
      t.mock.method(f.port, "run", (prompt, callbacks) =>
        original(prompt, {
          ...callbacks,
          turnEnd(...args) {
            callbacks.turnEnd(...args);
            throw Object.create(null);
          },
        }),
      );
      const run = await f.submit(f.task("Finish once"));
      await abortEntered.promise;
      await until(() => f.controller.view(run.run_id).drain?.waiting_for === "deliveries");
      const held = f.controller.view(run.run_id);
      assert.deepEqual(aborts, [{ accepting: false, stopped: true }]);
      assert.equal(f.session.isIdle, true, "SDK idle alone does not finish our tracked abort");
      assert.equal(held.execution_exited, false);
      assert.equal(held.resident, true);
      assert.equal(f.controller.closed, false);
      assert.equal(f.controller.stats().active, 1);
      assert.equal(held.usage.total.cost, 1);
      assert.equal(disposed.mock.callCount(), 0);
      await assert.rejects(f.port.dispose(), /EXECUTION_NOT_EXITED/);
      assert.equal(
        await f.controller.waitForRuns([run.run_id], { mode: "all", timeout_ms: 10 }),
        "timeout",
      );
      released.resolve();
      const result = await f.end(run);
      assert.equal(result.status, "failed");
      assert.equal(result.unavailable_reason, "run_callback_failed");
      assert.equal(result.resumable, false);
      assert.equal(result.execution_exited, true);
      assert.equal(result.drain, undefined);
      assert.equal(result.resident, false);
      assert.match(result.outcome.error, /Unprintable failure/);
      assert.doesNotMatch(result.outcome.error, /SDK_IDLE_NOT_CONFIRMED/);
      assert.equal(result.usage.total.cost, 1);
      assert.equal(
        f.controller.getResult(run.run_id).text,
        "CALLBACK_FINAL",
        "already accepted output survives the fault",
      );
      assert.equal(f.gate.uncertain, rejects);
      assert.equal(disposed.mock.callCount(), 1);
    },
  );

test(
  "real SDK: callback failure stops input before abort while root execution is held",
  { timeout: 10000 },
  async (t) => {
    const entered = latch(),
      released = latch(),
      order = [];
    t.after(() => released.resolve());
    t.mock.method(globalThis, "fetch", () => {
      assert.fail("callback fixture attempted network IO");
    });
    const f = await fixture(t, async () => ({ text: "CALLBACK_FINAL" }), {
      // Extensions precede public listeners for the same event. Hold the next
      // agent_end event, after the public turn_end callback has already failed.
      extensions: [
        (pi) =>
          pi.on("agent_end", async () => {
            order.push("extension");
            entered.resolve();
            await released.promise;
          }),
      ],
    });
    const original = f.port.run.bind(f.port),
      abort = f.session.abort.bind(f.session);
    const disposed = t.mock.method(f.session, "dispose", f.session.dispose.bind(f.session));
    t.mock.method(f.session, "abort", () => {
      order.push({ accepting: f.gate.accepting, stopped: f.gate.stopped });
      return abort();
    });
    t.mock.method(f.port, "run", (prompt, callbacks) =>
      original(prompt, {
        ...callbacks,
        turnEnd() {
          throw new Error("CONTROL_CALLBACK_FAILED:turnEnd");
        },
      }),
    );
    const run = await f.submit(f.task("Finish once"));
    await entered.promise;
    assert.deepEqual(order, [{ accepting: false, stopped: true }, "extension"]);
    assert.equal(f.session.isIdle, false);
    assert.equal(f.controller.view(run.run_id).execution_exited, false);
    assert.equal(f.controller.stats().active, 1);
    assert.equal(disposed.mock.callCount(), 0);
    await assert.rejects(f.port.dispose(), /EXECUTION_NOT_EXITED/);
    assert.equal(
      await f.controller.waitForRuns([run.run_id], { mode: "all", timeout_ms: 10 }),
      "timeout",
    );
    released.resolve();
    const result = await f.end(run);
    assert.equal(result.status, "failed");
    assert.equal(result.unavailable_reason, "run_callback_failed");
    assert.equal(result.resumable, false);
    assert.equal(result.usage.total.cost, 1);
    assert.match(result.outcome.error, /CONTROL_CALLBACK_FAILED:turnEnd/);
    assert.equal(result.execution_exited, true);
    assert.equal(result.resident, false);
    assert.equal(disposed.mock.callCount(), 1);
  },
);

test(
  "real SDK: compaction continues one Run, counts summary once, and resume keeps the Agent",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, async (r) =>
      r.summary ? { text: "SUMMARY_MARKER" } : r.index === 1 ? blob : { text: `FINAL_${r.index}` },
    );
    const first = await f.submit(),
      a = await f.end(first);
    assert.equal(a.status, "completed");
    assert.equal(a.turns, 2);
    assert.equal(f.controller.getResult(first.run_id).text, "FINAL_2");
    assert.equal(a.usage.total.cost, 2.5);
    assert.deepEqual(a.usage.partial, []);
    assert.equal(a.usage.byModel["alehouse-long-run/controlled"].cost, 2);
    assert.equal(a.usage.byModel["compaction/alehouse-long-run/controlled"].cost, 0.5);
    assert.equal(f.requests.filter((r) => r.summary).length, 1);
    assert.match(JSON.stringify(f.requests.at(-1).context), /SUMMARY_MARKER/);
    const second = await f.submit({ resume: first.agent_id, prompt: "Follow up after compaction" });
    const b = await f.end(second);
    assert.equal(b.status, "completed");
    assert.equal(b.agent_id, a.agent_id);
    assert.equal(f.controller.getResult(second.run_id).text, "FINAL_3");
    assert.equal(f.controller.drainUsage().total.cost, a.usage.total.cost + b.usage.total.cost);
    assert.equal(f.controller.drainUsage(), undefined);
  },
);

test(
  "real SDK: overflow compact-and-retry stays in one Run and cannot loop forever",
  { timeout: 10000 },
  async (t) => {
    let failures = 0;
    const f = await fixture(
      t,
      async (r) =>
        r.summary
          ? { text: "OVERFLOW_SUMMARY" }
          : r.index === 1
            ? { text: "seed ".repeat(600) }
            : ++failures <= 2
              ? { reason: "error", error: "maximum context length exceeded" }
              : { text: "recovered" },
      { window: 128000 },
    );
    const first = await f.submit(f.task("seed ".repeat(1000)));
    await f.end(first);
    const second = await f.submit({ resume: first.agent_id, prompt: "cause overflow" }),
      result = await f.end(second);
    assert.equal(result.status, "failed");
    assert.equal(result.model_stop_reason, "error");
    assert.equal(result.turns, 2);
    assert.equal(f.requests.filter((r) => r.summary).length, 1);
    assert.equal(result.usage.total.cost, 2.5);
    assert.deepEqual(
      result.usage.partial,
      allPartial,
      "failed ordinary responses cannot certify complete usage",
    );
    assert.equal(
      result.usage.byModel["compaction/alehouse-long-run/controlled"].cost,
      0.5,
      "unpaired recovery-exhausted compaction_end incurred no new summary call",
    );
    const third = await f.submit({ resume: first.agent_id, prompt: "recover now" });
    const recovered = await f.end(third);
    assert.equal(recovered.status, "completed");
    assert.deepEqual(
      recovered.usage.partial,
      [],
      "a separate successful Run starts a fresh ledger",
    );
  },
);

test(
  "real SDK: successful overflow recovery returns only final output",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(
      t,
      async (r) =>
        r.summary
          ? { text: "RECOVERY_SUMMARY" }
          : r.index === 2
            ? { reason: "error", error: "maximum context length exceeded" }
            : { text: r.index === 1 ? "seed ".repeat(600) : "RECOVERED" },
      { window: 128000 },
    );
    const first = await f.submit(f.task("seed ".repeat(1000)));
    await f.end(first);
    const second = await f.submit({ resume: first.agent_id, prompt: "overflow once" }),
      result = await f.end(second);
    assert.equal(result.status, "completed");
    assert.equal(result.usage.total.cost, 2.5);
    assert.deepEqual(
      result.usage.partial,
      allPartial,
      "successful recovery retains the failed response's uncertainty",
    );
    assert.equal(f.controller.getResult(second.run_id).text, "RECOVERED");
    assert(f.events.some((e) => e.type === "compaction_end" && e.willRetry));
  },
);

test(
  "real SDK: summary retry preserves observed cost but marks hidden attempts incomplete",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(
      t,
      async (r) =>
        r.summary
          ? r.index === 1
            ? { reason: "error", error: "503 service unavailable" }
            : { text: "RETRIED_SUMMARY" }
          : r.index === 1
            ? blob
            : { text: "DONE" },
      { retry: true },
    );
    const run = await f.submit(),
      result = await f.end(run);
    assert.equal(result.status, "completed");
    assert.equal(result.usage.total.cost, 2.5);
    assert.equal(result.usage.byModel["compaction/alehouse-long-run/controlled"].cost, 0.5);
    assert.deepEqual(result.usage.partial, allPartial);
    assert.equal(f.requests.filter((r) => r.summary).length, 2);
    assert(f.events.some((e) => e.type === "summarization_retry_scheduled"));
  },
);

test(
  "real SDK: split compaction failure retains ordinary usage and marks the lost successful summary incomplete",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, async (r) =>
      r.summary
        ? r.index === 1
          ? { text: "SUCCESSFUL_HISTORY_SUMMARY" }
          : { reason: "error", error: "fixture permanent summary failure" }
        : r.index === 2
          ? blob
          : { text: "DONE" },
    );
    const seed = await f.submit(f.task("old history ".repeat(500)));
    await f.end(seed);
    const run = await f.submit({ resume: seed.agent_id, prompt: "call blob then finish" }),
      result = await f.end(run);
    assert.equal(f.requests.filter((r) => r.summary).length, 2);
    assert(f.events.some((e) => e.type === "compaction_end" && !e.result && e.errorMessage));
    assert.equal(
      result.usage.total.cost,
      2,
      "SDK does not expose the already-billed first summary after the second fails",
    );
    assert.equal(result.usage.byModel["compaction/alehouse-long-run/controlled"].cost, 0);
    assert.deepEqual(result.usage.partial, allPartial);
  },
);

test(
  "real SDK: a stop during pre-prompt compaction quarantines escaped admission rather than silently reusing it",
  { timeout: 10000 },
  async (t) => {
    const entered = latch(),
      release = latch();
    t.after(() => release.resolve());
    const f = await fixture(t, async (r) => {
      if (r.summary) {
        entered.resolve(r);
        await release.promise;
        return { reason: "aborted", error: "fixture aborted summary" };
      }
      return {
        reason: "aborted",
        text: "seed ".repeat(600),
        usage: { ...usage(1), input: 10000, totalTokens: 10010 },
      };
    });
    const seed = await f.submit(f.task("seed context ".repeat(500)));
    await f.end(seed);
    const run = await f.submit({ resume: seed.agent_id, prompt: "trigger pre-prompt compaction" });
    const request = await entered.promise;
    assert.equal(
      f.session.isStreaming,
      true,
      "Pi counts the run as started during pre-prompt compaction",
    );
    f.controller.stop(run.run_id);
    await new Promise((r) => setImmediate(r));
    assert.equal(request.signal.aborted, true);
    release.resolve();
    const result = await f.end(run);
    assert.equal(result.status, "stopped");
    assert.equal(result.resumable, false);
    assert.deepEqual(result.usage.partial, allPartial);
    assert.equal(
      f.requests.filter((r) => !r.summary).length,
      1,
      "observed schedule has no post-stop provider entry; not an atomic-admission guarantee",
    );
  },
);

test(
  "real SDK: stopping held compaction waits for actual exit, never replays or leaks queued steering",
  { timeout: 10000 },
  async (t) => {
    const entered = latch(),
      release = latch();
    t.after(() => release.resolve());
    const f = await fixture(t, async (r) => {
      if (r.summary) {
        entered.resolve(r);
        await release.promise;
        return { reason: "aborted", error: "fixture aborted summary" };
      }
      return r.index === 1 ? blob : { text: "FRESH" };
    });
    const run = await f.submit();
    const request = await entered.promise;
    assert.equal(f.controller.view(run.run_id).runtime?.activity, "compacting");
    f.controller.steer(run.run_id, "UNDELIVERED_OLD_STEER");
    await until(() =>
      f.session.getSteeringMessages().some((text) => text.includes("UNDELIVERED_OLD_STEER")),
    );
    f.controller.stop(run.run_id);
    await new Promise((r) => setImmediate(r));
    assert.equal(request.signal.aborted, true);
    const pending = f.controller.view(run.run_id);
    assert.equal(pending.execution_exited, false);
    assert.equal(pending.resident, true);
    assert.equal(f.controller.stats().active, 1);
    release.resolve();
    const result = await f.end(run);
    assert.equal(result.status, "stopped");
    assert.equal(f.requests.filter((r) => !r.summary).length, 1);
    assert.deepEqual(result.usage.partial, allPartial);
    assert.deepEqual(result.discarded_inputs, ["UNDELIVERED_OLD_STEER"]);
    assert.deepEqual(f.session.getSteeringMessages(), []);
    // Already-consumed steering is legitimate history; this marker was never consumed.
    const next = await f.submit({ resume: run.agent_id, prompt: "fresh task" });
    assert.equal((await f.end(next)).status, "completed");
    const context = JSON.stringify(f.requests.at(-1).context);
    assert.match(context, /fresh task/);
    assert.doesNotMatch(context, /UNDELIVERED_OLD_STEER/);
  },
);

test(
  "real SDK: transient request retries, not the task, and bills each attempt",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(
      t,
      async (r) =>
        r.index === 1 ? { reason: "error", error: "503 service unavailable" } : { text: "RETRIED" },
      { retry: true },
    );
    const run = await f.submit(f.task("UNIQUE_TASK_PROMPT")),
      result = await f.end(run);
    assert.equal(result.status, "completed");
    assert.equal(result.turns, 2);
    assert.equal(result.usage.total.cost, 2);
    assert.deepEqual(
      result.usage.partial,
      allPartial,
      "ordinary retry also preserves incomplete failed-response observation",
    );
    assert.equal(
      result.usage.byModel["compaction/alehouse-long-run/controlled"],
      undefined,
      "no summary attempt was billed",
    );
    assert.equal(f.requests.length, 2);
    assert.equal(
      f.requests[1].context.messages.filter(
        (m) => m.role === "user" && JSON.stringify(m).includes("UNIQUE_TASK_PROMPT"),
      ).length,
      1,
    );
  },
);

test(
  "real SDK: retry consumes turn budget and hard stop keeps its reason",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(
      t,
      async () => ({ reason: "error", error: "503 service unavailable" }),
      { retry: true, controllerOptions: { grace_turns: 0 } },
    );
    const run = await f.submit({ ...f.task(), max_turns: 1 }),
      result = await f.end(run);
    assert.equal(result.status, "failed");
    assert.equal(result.outcome.reason, "turn_limit");
    assert.equal(result.turns, 2);
    assert.equal(result.outcome.limit_reached, true);
    assert.equal(
      f.requests.length,
      1,
      "hard stop prevents the retry provider call on this schedule",
    );
  },
);

test(
  "real SDK: unrecovered length remains readable and resumable with auto compaction enabled",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(t, async (r) =>
      r.index === 1
        ? {
            reason: "length",
            text: "PARTIAL",
            usage: { ...usage(1), output: 1024, totalTokens: 1034 },
          }
        : { text: "FINISHED" },
    );
    const run = await f.submit(),
      result = await f.end(run);
    assert.equal(result.status, "failed");
    assert.equal(result.outcome.reason, "output_limit");
    assert.equal(result.model_stop_reason, "length");
    assert.equal(result.resumable, true);
    assert.equal(f.controller.getResult(run.run_id).text, "PARTIAL");
    const next = await f.submit({ resume: run.agent_id, prompt: "continue" });
    assert.equal((await f.end(next)).status, "completed");
  },
);

test(
  "real SDK: a stop during retry backoff does not replay the task; next Run is healthy",
  { timeout: 10000 },
  async (t) => {
    const f = await fixture(
      t,
      async (r) => ({
        reason: r.index === 1 ? "error" : "stop",
        error: r.index === 1 ? "503 service unavailable" : undefined,
        text: "NEXT",
      }),
      { retry: true },
    );
    let stopped = false;
    f.session.subscribe((event) => {
      if (event.type === "auto_retry_start") {
        stopped = true;
        f.controller.stop(f.controller.listAgents()[0].run_id);
      }
    });
    const run = await f.submit(),
      result = await f.end(run);
    assert(stopped);
    assert.equal(result.status, "stopped");
    assert.equal(f.requests.length, 1);
    const next = await f.submit({ resume: run.agent_id, prompt: "next task" });
    assert.equal((await f.end(next)).status, "completed");
  },
);
