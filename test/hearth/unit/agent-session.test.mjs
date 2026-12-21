import assert from "node:assert/strict";
import test from "node:test";
import {
  ChildRunGate as RunInputGate,
  PiAgentSessionAdapter as SdkRunPort,
  STOP_ABORT_TIMEOUT_MS,
} from "../../../dist/packages/hearth/runtime/agent-session.js";
import { disposeChildSession } from "../../support/child-disposal.mjs";
import { SessionUnavailableError } from "../../../dist/packages/hearth/core/ports.js";
import { deferred, ended, fixture, task, until } from "../../support/controller-fixture.mjs";
import { observeGateInput } from "../../support/run-lifecycle-support.mjs";

/**
 * The narrowest AgentSession the port needs to complete one Run. `prompt()`
 * replays the assistant messages a provider would have streamed back, which is
 * the only place per-response usage is ever seen.
 */
const stubSession = (messages) => {
  const listeners = new Set();
  const emit = (event) => {
    for (const listener of [...listeners]) listener(event);
  };
  return {
    sessionId: "stub-session",
    sessionManager: { getEntryCount: () => 0, getEntries: () => [] },
    isIdle: true,
    isStreaming: false,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    listenerCount: () => listeners.size,
    clearQueue: () => ({ steering: [], followUp: [] }),
    getSteeringMessages: () => [],
    getFollowUpMessages: () => [],
    waitForIdle: async () => {},
    abort: async () => {},
    prompt: async () => {
      for (const message of messages) {
        emit({ type: "message_start", message: { role: "assistant" } });
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            stopReason: "stop",
            content: [{ type: "text", text: "ok" }],
            ...message,
          },
        });
      }
    },
  };
};
test("the child warming veto is unconditional in every Run state, and touches no settings", () => {
  const gate = new RunInputGate(),
    handlers = new Map(),
    registered = [];
  // Only `on` is provided: a guard that tried to persist a global settings
  // change instead of vetoing per decision would throw here.
  gate.extension({
    on: (name, handler) => {
      registered.push(name);
      handlers.set(name, handler);
    },
  });
  assert.deepEqual(
    registered.filter((name) => name === "cache_warming_decision"),
    ["cache_warming_decision"],
    "exactly one decision handler, registered unconditionally at bind time",
  );
  const decide = handlers.get("cache_warming_decision");
  assert.equal(typeof decide, "function");
  // Set both flags directly to cover all four combinations, including the
  // not-accepting/not-stopped state a resident idle Agent sits in and the
  // accepting/stopped pair that is only transient in a real Run.
  for (const accepting of [false, true])
    for (const stopped of [false, true]) {
      gate.accepting = accepting;
      gate.stopped = stopped;
      for (const action of ["warm", "stop"]) {
        const event = {
          type: "cache_warming_decision",
          action,
          warmCost: 0.01,
          missCost: 1,
          continuationProbability: 1,
        };
        assert.deepEqual(
          decide(event),
          { action: "stop" },
          `accepting=${accepting} stopped=${stopped} action=${action}`,
        );
        assert.equal(event.action, action, "only a child-local result, not shared event mutation");
      }
    }
  assert.equal(gate.tickets.size, 0);
});

test("fixture input observation leaves the actual gate result synchronous and unchanged", () => {
  const gate = new RunInputGate(),
    observations = [];
  let input;
  gate.extension({
    on(name, handler) {
      if (name === "input") input = handler;
    },
  });
  const observe = (text) => observeGateInput(observations, input, { text });
  const ticket = { prefix: "[unit-ticket]\n", valid: () => true, passed: false };
  gate.tickets.add(ticket);
  gate.accepting = true;
  assert.deepEqual(observe("unowned"), { action: "handled" });
  assert.equal(ticket.passed, false);
  assert.deepEqual(observe(ticket.prefix + "owned"), { action: "transform", text: "owned" });
  assert.equal(ticket.passed, true);
  assert.deepEqual(observations, [
    { admitted: false, reason: "input_closed_or_unowned" },
    { admitted: true, reason: "fixture_guard_passed" },
  ]);

  Object.freeze(observations); // A failed trace append must not erase either result.
  assert.deepEqual(observe(ticket.prefix + "next"), { action: "transform", text: "next" });
  gate.stopped = true;
  ticket.passed = false;
  assert.deepEqual(observe(ticket.prefix + "late"), { action: "handled" });
  assert.equal(ticket.passed, false);
});

test("the child tool_call gate blocks with task-facing end-turn wording", () => {
  const gate = new RunInputGate(),
    handlers = new Map();
  gate.extension({
    on: (name, handler) => {
      handlers.set(name, handler);
    },
  });
  const toolCall = handlers.get("tool_call");
  assert.equal(typeof toolCall, "function");
  for (const [accepting, stopped] of [
    [false, false],
    [true, true],
    [false, true],
  ]) {
    gate.accepting = accepting;
    gate.stopped = stopped;
    assert.deepEqual(toolCall({ toolName: "read" }), {
      block: true,
      reason: "This task is no longer accepting tool calls; end your turn.",
    });
  }
  gate.accepting = true;
  gate.stopped = false;
  assert.equal(toolCall({ toolName: "read" }), undefined);
});

const silentCallbacks = () => ({
  inputEntered() {},
  outputDelta() {},
  output() {},
  turnStart() {},
  turnEnd() {},
  question() {},
  notify() {},
});
const run = async (messages) => {
  const gate = new RunInputGate();
  const port = new SdkRunPort({
    session: stubSession(messages),
    gate,
    readiness: () => {},
  });
  return await port.run("go", silentCallbacks());
};
const priced = (cost) => ({
  input: 100,
  output: 10,
  cacheRead: 0,
  cacheWrite: 0,
  cost: { total: cost },
});

test("tool charges partition their own totals, never the assistant's; keep bill-wide uncertainty", async () => {
  const share = {
    model: "other/nested",
    input: 50,
    output: 10,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 1,
    partial: ["output"],
  };
  const facts = await run([
    { role: "toolResult", usage: { ...priced(3), alehouseModels: [share] } },
    {
      role: "toolResult",
      usage: { ...priced(1), alehouseModels: [{ ...share, cost: 2, model: "over/claim" }] },
    },
    { provider: "p", model: "assistant", usage: priced(1) },
  ]);
  assert.equal(facts.usage.total.cost, 5);
  assert.equal(facts.usage.total.input, 300);
  assert.equal(facts.usage.byModel["other/nested"].cost, 1);
  assert.equal(facts.usage.byModel["unknown/tools"].cost, 3);
  assert.equal(facts.usage.byModel["unknown/tools"].input, 150);
  assert.equal(facts.usage.byModel["over/claim"], undefined);
  assert.deepEqual(facts.usage.partial, ["output"]);
});

for (const [label, started, result] of [
  ["priced", true, { usage: priced(0.5) }],
  ["missing usage", true, { summary: "summary without billing" }],
  ["failed", true, undefined],
  ["unpaired end", false, { usage: priced(0.5) }],
])
  test(`compaction accounting pairs start/end explicitly: ${label}`, async () => {
    const session = stubSession([{ provider: "p", model: "m", usage: priced(2) }]);
    session.model = { provider: "p", id: "m" };
    const subscribe = session.subscribe,
      prompt = session.prompt;
    let emit;
    session.subscribe = (listener) => {
      emit = listener;
      return subscribe(listener);
    };
    session.prompt = async () => {
      await prompt();
      if (started) emit({ type: "compaction_start", reason: "threshold" });
      emit({
        type: "compaction_end",
        reason: "threshold",
        result,
        aborted: false,
        willRetry: false,
      });
    };
    const port = new SdkRunPort({
      session,
      gate: new RunInputGate(),
      readiness() {},
    });
    const facts = await port.run("go", silentCallbacks());
    assert.equal(facts.kind, "success");
    assert.equal(facts.output.text, "ok");
    assert.equal(facts.model_stop_reason, "stop");
    assert.equal(facts.usage.byModel["p/m"].cost, 2);
    if (started) {
      assert.equal(facts.usage.byModel["compaction/p/m"].cost, result?.usage ? 0.5 : 0);
      assert.deepEqual(
        facts.usage.partial,
        result?.usage ? [] : ["input", "output", "cache_read", "cache_write", "cost"],
      );
    } else {
      assert.equal(facts.usage.byModel["compaction/p/m"], undefined);
      assert.deepEqual(
        facts.usage.partial,
        [],
        "an unpaired end must not create unknown usage either",
      );
    }
    assert.equal(facts.usage.total.cost, started && result?.usage ? 2.5 : 2);
    assert.equal(session.listenerCount(), 0);
  });

test("tool activity retains context and usage without inspecting edit/write paths", async () => {
  const session = stubSession([{ provider: "p", model: "m", usage: priced(2) }]);
  session.getContextUsage = () => ({ tokens: 50000, contextWindow: 100000 });
  const subscribe = session.subscribe,
    prompt = session.prompt;
  let emit;
  session.subscribe = (listener) => {
    emit = listener;
    return subscribe(listener);
  };
  session.prompt = async () => {
    for (const [toolCallId, toolName] of [
      ["edit-1", "edit"],
      ["write-1", "write"],
    ]) {
      emit({
        type: "tool_execution_start",
        toolCallId,
        toolName,
        get args() {
          throw new Error("tool paths are not telemetry");
        },
      });
    }
    emit({ type: "tool_execution_end", toolCallId: "edit-1", isError: false });
    emit({ type: "tool_execution_end", toolCallId: "write-1", isError: false });
    await prompt();
  };
  const snapshots = [],
    port = new SdkRunPort({
      session,
      gate: new RunInputGate(),
      readiness() {},
    });
  const facts = await port.run("go", {
    ...silentCallbacks(),
    runtime: (snapshot) => snapshots.push(snapshot),
  });
  assert.equal(facts.kind, "success");
  assert.equal(facts.usage.total.cost, 2);
  assert.deepEqual(
    snapshots.slice(1, 5).map((snapshot) => snapshot.activity),
    ["tool", "tool", "tool", "generating"],
  );
  for (const snapshot of snapshots)
    assert.deepEqual(snapshot.context, { tokens: 50000, context_window: 100000 });
  assert.equal(snapshots.at(-1).usage.total.cost, 2);
  assert.equal(session.listenerCount(), 0);
});

test("missing compaction end retains unknown usage and clears retry telemetry before cleanup", async () => {
  let listener,
    unsubscribed = false;
  const session = {
    ...stubSession([]),
    model: { provider: "p", id: "m" },
    subscribe(fn) {
      listener = fn;
      return () => {
        unsubscribed = true;
      };
    },
    async prompt() {
      listener({ type: "compaction_start", reason: "threshold" });
      listener({ type: "summarization_retry_scheduled" });
      throw new Error("synthetic SDK failure without compaction_end");
    },
  };
  const snapshots = [],
    port = new SdkRunPort({
      session,
      gate: new RunInputGate(),
      readiness: () => {},
    });
  await assert.rejects(
    port.run("go", { ...silentCallbacks(), runtime: (snapshot) => snapshots.push(snapshot) }),
    (error) => {
      assert(error instanceof SessionUnavailableError);
      assert(error.usage.partial.includes("cost"));
      return true;
    },
  );
  assert.equal(unsubscribed, true);
  assert.equal(snapshots.at(-1).activity, "generating");
});

test("final SDK stop reasons are classified explicitly and preserved", async () => {
  for (const [stopReason, kind] of [
    ["stop", "success"],
    ["toolUse", "success"],
    ["length", "error"],
    ["pending", "error"],
    ["deferred", "error"],
    ["future_reason", "error"],
  ]) {
    const facts = await run([
      { provider: "p", model: "m", stopReason, content: [{ type: "text", text: "partial" }] },
    ]);
    assert.equal(facts.kind, kind, stopReason);
    assert.equal(facts.model_stop_reason, stopReason, stopReason);
    assert.equal(facts.output.text, "partial", stopReason);
  }
});

test("root prompt exit closes input before waiting for SDK idle", async () => {
  const gate = new RunInputGate(),
    session = stubSession([{ provider: "p", model: "m" }]);
  let drained = false;
  session.waitForIdle = async () => {
    assert.equal(gate.accepting, false);
    drained = true;
  };
  const port = new SdkRunPort({
    session,
    gate,
    readiness() {},
  });
  await port.run("go", silentCallbacks());
  assert(drained);
  assert.equal(session.listenerCount(), 0);
});

test("stop closes input before clearing queues and aborts even if the first clear fails", async () => {
  const gate = new RunInputGate(),
    session = stubSession([]),
    clearQueue = session.clearQueue,
    failure = new Error("stop queue clear failed"),
    calls = [];
  gate.accepting = true;
  const record = (name) => calls.push({ name, accepting: gate.accepting, stopped: gate.stopped });
  session.clearQueue = () => {
    record("clear");
    if (calls.length === 1) throw failure;
    return clearQueue();
  };
  session.abort = async () => {
    record("abort");
  };
  const port = new SdkRunPort({
    session,
    gate,
    readiness() {},
  });
  await assert.rejects(port.stop(), (error) => error === failure);
  assert.deepEqual(
    calls,
    ["clear", "abort", "clear"].map((name) => ({ name, accepting: false, stopped: true })),
  );
});

for (const synchronous of [false, true])
  test(`Controller quarantines a ${synchronous ? "throwing" : "rejecting"} SDK abort until execution exits`, async (t) => {
    const entered = deferred(),
      finish = deferred();
    t.after(() => finish.resolve());
    const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
    const prompt = session.prompt;
    session.prompt = async () => {
      session.isIdle = false;
      entered.resolve();
      try {
        await finish.promise;
        await prompt();
      } finally {
        session.isIdle = true;
      }
    };
    const failure = new Error("synthetic abort failure");
    session.abort = () => {
      if (synchronous) throw failure;
      return Promise.reject(failure);
    };
    const port = new SdkRunPort({
      session,
      gate: new RunInputGate(),
      readiness() {},
    });
    let disposed = 0;
    port.dispose = async () => {
      assert.equal(session.isIdle, true);
      disposed++;
      return { shutdownExited: true, errors: [] };
    };
    const { controller: c } = await fixture(t, { controller: { createSession: async () => port } });
    const run = await c.submit("abort-failure", task("go"));
    await entered.promise;
    c.stop(run.run_id);
    await until(() =>
      c.view(run.run_id).cleanup_errors.some((error) => error.includes(failure.message)),
    );
    assert.equal(c.view(run.run_id).execution_exited, false);
    assert.equal(c.stats().active, 1);
    assert.equal(c.stats().resident, 1);
    assert.equal(disposed, 0, "a failed stop must not prove exit or release the session");
    finish.resolve();
    await ended(c, run);
    const settled = c.view(run.run_id);
    assert.equal(settled.status, "stopped");
    assert.equal(settled.unavailable_reason, "stop_uncertain");
    assert.equal(settled.resumable, false);
    assert.equal(settled.resident, false);
    assert.equal(disposed, 1);
    assert.equal(c.drainUsage().total.cost, 1);
    await assert.rejects(c.submit("resume", { resume: run.agent_id, prompt: "must not run" }), {
      code: "AGENT_UNAVAILABLE",
    });
  });

/**
 * A Run is many responses, and a provider may price some and not others. The
 * whole Run's cost used to collapse to null the moment one response arrived
 * unpriced, so a real bill reached the footer as $0.
 */
test("a response that arrives unpriced does not erase what the others billed", async () => {
  const facts = await run([
    { provider: "openai-codex", model: "gpt-5.6-sol", usage: priced(1) },
    {
      provider: "openai-codex",
      model: "gpt-5.6-sol",
      usage: { input: 50, output: 5, cacheRead: 0, cacheWrite: 0 },
    },
    { provider: "openai-codex", model: "gpt-5.6-sol", usage: priced(0.25) },
  ]);
  assert.equal(facts.usage.total.cost, 1.25, "every dollar anyone reported is still there");
  assert.equal(facts.usage.total.input, 250, "and so is every token");
  // The gap is remembered rather than papered over: this is a floor, not the bill.
  assert.deepEqual(facts.usage.partial, ["cost"]);
});

/** A router alias is not a model: billing one would make the Cost panel lie. */
test("usage is attributed to the model that answered, not to the alias asked for", async () => {
  const facts = await run([
    { provider: "openai-codex", model: "auto", responseModel: "gpt-5.6-sol", usage: priced(1) },
    {
      provider: "openai-codex",
      model: "auto",
      responseModel: "fixture-strong-model",
      usage: priced(2),
    },
    { provider: "openai-codex", model: "auto", responseModel: "gpt-5.6-sol", usage: priced(0.5) },
  ]);
  assert.deepEqual(Object.keys(facts.usage.byModel), [
    "openai-codex/gpt-5.6-sol",
    "openai-codex/fixture-strong-model",
  ]);
  assert.equal(facts.usage.byModel["openai-codex/gpt-5.6-sol"].cost, 1.5);
  assert.equal(facts.usage.byModel["openai-codex/fixture-strong-model"].cost, 2);
  assert(
    !Object.keys(facts.usage.byModel).some((key) => key.includes("auto")),
    "the alias never becomes a row",
  );
  // The split still adds back up to what the host will be billed.
  const summed = Object.values(facts.usage.byModel).reduce((sum, share) => sum + share.cost, 0);
  assert.equal(summed, facts.usage.total.cost);
});

test("runtime and drain observations neither block a Run nor leak late failures", async () => {
  const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
  const port = new SdkRunPort({ session, gate: new RunInputGate(), readiness() {} });
  const runtime = deferred(),
    drain = deferred();
  const seen = [];
  const facts = await port.run("go", {
    ...silentCallbacks(),
    runtime(snapshot) {
      if (!snapshot.usage) throw new Error("display unavailable");
      seen.push(snapshot.usage.total.cost);
      return runtime.promise;
    },
    drain(waitingFor) {
      seen.push(waitingFor);
      return drain.promise;
    },
  });
  assert.deepEqual(seen, [1, "sdk_idle"]);
  assert.equal(facts.kind, "success");
  assert.equal(facts.usage.total.cost, 1);
  assert.equal(session.listenerCount(), 0);
  assert.deepEqual(port.clearInputs(), []);
  runtime.reject(new Error("late telemetry"));
  drain.reject(new Error("late drain observation"));
});

for (const [hook, reason] of [
  ["readiness", "readiness_failed"],
  ["subscribe", "sdk_subscribe_failed"],
  ["outputDelta", "run_callback_failed"],
  ["unsubscribe", "sdk_unsubscribe_failed"],
]) {
  test(`async ${hook} quarantines the session and leaves no live listener`, async (t) => {
    const late = deferred();
    const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
    const prompt = t.mock.method(session, "prompt");
    const turnStart = t.mock.fn();
    const { subscribe } = session;
    let listener;
    session.subscribe = (callback) => {
      listener = callback;
      if (hook === "subscribe") return late.promise;
      const remove = subscribe(callback);
      return () => {
        remove();
        listener({ type: "turn_start" }); // Already inert during removal.
        if (hook === "unsubscribe") return late.promise;
      };
    };
    const port = new SdkRunPort({
      session,
      gate: new RunInputGate(),
      readiness() {
        if (hook === "readiness") return late.promise;
      },
    });
    const callbacks = { ...silentCallbacks(), turnStart };
    if (hook === "outputDelta") callbacks.outputDelta = () => late.promise;
    const started = hook === "outputDelta" || hook === "unsubscribe";
    await assert.rejects(port.run("go", callbacks), (error) => {
      assert.equal(error.reason, reason);
      if (started) assert.equal(error.usage.total.cost, 1);
      return true;
    });
    late.reject(new Error(`late ${hook}`));
    listener?.({ type: "turn_start" });
    assert.equal(turnStart.mock.callCount(), 0);
    assert.equal(prompt.mock.callCount(), started ? 1 : 0);
    await assert.rejects(port.run("again", silentCallbacks()), { reason });
  });
}

test("reentrant disposal shares the host's pending cleanup and retains its rejection", async () => {
  const cleanup = deferred();
  let nested,
    attempts = 0;
  const port = new SdkRunPort({
    session: stubSession([]),
    gate: new RunInputGate(),
    readiness() {},
    dispose() {
      attempts++;
      nested = port.dispose();
      return cleanup.promise;
    },
  });
  const first = port.dispose();
  await assert.rejects(port.run("go", silentCallbacks()), /SESSION_DISPOSING/);
  const failure = new Error("child cleanup unconfirmed");
  cleanup.reject(failure);
  for (const attempt of [first, nested, port.dispose()])
    await assert.rejects(attempt, (error) => error === failure);
  assert.equal(attempts, 1);
});

test("a throwing SDK subscription quarantines before delivery without wedging teardown", async () => {
  const session = stubSession([]);
  const gate = new RunInputGate();
  const failure = new Error("subscription failed after registration");
  const calls = [];
  const subscribe = session.subscribe;
  let listener, remove, acceptingDuringSubscribe;
  session.subscribe = (onEvent) => {
    calls.push("subscribe");
    acceptingDuringSubscribe = gate.accepting;
    listener = onEvent;
    remove = subscribe(listener);
    throw failure;
  };
  session.prompt = async () => calls.push("prompt");
  session.waitForIdle = async () => calls.push("waitForIdle");
  session.extensionRunner = {
    onError: () => () => {},
    emit: async () => calls.push("shutdown"),
  };
  session.dispose = () => {
    calls.push("dispose");
    remove();
  };
  const port = new SdkRunPort({
    session,
    gate,
    readiness() {},
    dispose: () => disposeChildSession(session, { emit() {} }),
  });
  await assert.rejects(
    port.run("go", { ...silentCallbacks(), turnStart: () => calls.push("turn") }),
    (error) => {
      assert.ok(error instanceof SessionUnavailableError);
      assert.equal(error.reason, "sdk_subscribe_failed");
      assert.equal(error.cause, failure);
      return true;
    },
  );
  assert.equal(acceptingDuringSubscribe, false);
  assert.equal(gate.accepting, false);
  assert.equal(gate.stopped, true);
  assert.equal(port.canInput(), false);
  assert.throws(() => port.clearInputs(), SessionUnavailableError, "not the active guard");
  await assert.rejects(port.run("again", silentCallbacks()), SessionUnavailableError);
  assert.equal(session.listenerCount(), 1, "the adapter did not receive a removal handle");
  listener({ type: "turn_start" });
  assert.deepEqual(calls, ["subscribe"], "no delivery, drain or stale listener callback");

  session.isIdle = false;
  await assert.rejects(port.dispose(), /EXECUTION_NOT_EXITED/);
  assert.deepEqual(calls, ["subscribe"], "no teardown without SDK idle");
  session.isIdle = true;
  assert.deepEqual(await port.dispose(), { shutdownExited: true, errors: [] });
  assert.deepEqual(calls, ["subscribe", "shutdown", "dispose"]);
  assert.equal(session.listenerCount(), 0);
});

/**
 * The drain in `finally` can fail. If it takes the rest of the block with it,
 * the port never unsubscribes and never stops calling itself active, so every
 * later run(), clearInputs() and dispose() throws and the Agent is dead.
 */
test("a port whose drain fails still lets go of the session it was running", async () => {
  const gate = new RunInputGate();
  const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
  session.waitForIdle = async () => {
    throw new Error("drain failed");
  };
  const port = new SdkRunPort({ session, gate, readiness: () => {} });
  await assert.rejects(port.run("go", silentCallbacks()), (error) => {
    assert.ok(error instanceof SessionUnavailableError);
    assert.match(error.message, /drain failed/);
    assert.equal(error.usage.total.cost, 1);
    assert.equal(error.usage.byModel["p/m"].cost, 1);
    return true;
  });
  assert.equal(session.listenerCount(), 0);
  assert.equal(gate.accepting, false);
  assert.equal(port.canInput(), false);
  // Active was released, but an uncertain drain must never permit reuse.
  assert.throws(() => port.clearInputs(), SessionUnavailableError);
  await assert.rejects(port.run("again", silentCallbacks()), SessionUnavailableError);
  // dispose() reaches the child teardown instead of refusing at its own guard;
  // the stub has no teardown, which is a different failure from a wedged port.
  const disposed = await port.dispose().then(
    () => undefined,
    (error) => String(error),
  );
  assert.ok(!disposed?.includes("EXECUTION_NOT_EXITED"), disposed);
});

for (const failure of ["first clear", "second clear", "unsubscribe"]) {
  test(`a failure in ${failure} preserves observed usage and quarantines the port`, async () => {
    const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
    const broken = () => {
      throw new Error(failure);
    };
    if (failure.endsWith("clear")) {
      let calls = 0;
      session.clearQueue = () => {
        // The first clear is the pre-run clearInputs, before there is usage.
        if (++calls === (failure === "first clear" ? 2 : 3)) broken();
        return { steering: [], followUp: [] };
      };
    } else {
      const subscribe = session.subscribe;
      session.subscribe = (listener) => {
        const off = subscribe(listener);
        return () => {
          off();
          broken();
        };
      };
    }
    const port = new SdkRunPort({
      session,
      gate: new RunInputGate(),
      readiness() {},
    });
    await assert.rejects(port.run("go", silentCallbacks()), (error) => {
      assert.ok(error instanceof SessionUnavailableError);
      assert.equal(error.usage.total.cost, 1);
      assert.match(error.message, new RegExp(failure));
      return true;
    });
    assert.equal(session.listenerCount(), 0);
    assert.throws(() => port.clearInputs(), SessionUnavailableError, "not the active guard");
  });
}

test("a rejected prompt still carries usage when its drain succeeds", async () => {
  const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
  const prompt = session.prompt;
  session.prompt = async () => {
    await prompt();
    throw new Error("prompt failed");
  };
  const port = new SdkRunPort({
    session,
    gate: new RunInputGate(),
    readiness() {},
  });
  await assert.rejects(port.run("go", silentCallbacks()), (error) => {
    assert.ok(error instanceof SessionUnavailableError);
    assert.equal(error.reason, "sdk_error");
    assert.equal(error.usage.total.cost, 1);
    return true;
  });
  assert.equal(session.listenerCount(), 0);
});

test("prompt and drain failures retain both causes and the billed responses", async () => {
  const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
  const prompt = session.prompt,
    original = new Error("prompt failed"),
    drain = new Error("drain failed");
  session.prompt = async () => {
    await prompt();
    throw original;
  };
  session.waitForIdle = async () => {
    throw drain;
  };
  const port = new SdkRunPort({
    session,
    gate: new RunInputGate(),
    readiness() {},
  });
  await assert.rejects(port.run("go", silentCallbacks()), (error) => {
    assert.ok(error instanceof SessionUnavailableError);
    assert.equal(error.reason, "sdk_error", "keep the original quarantine reason");
    assert.match(error.message, /prompt failed.*drain failed/);
    assert.ok(error.cause instanceof AggregateError);
    assert.equal(error.cause.errors[0].cause, original);
    assert.equal(error.cause.errors[1], drain);
    assert.equal(error.usage.total.cost, 1);
    return true;
  });
});

for (const method of ["getEntryCount", "getEntries"]) {
  test(`a failed ${method} preserves observed charges as a floor and still unsubscribes`, async () => {
    const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
    session.sessionManager.getEntries = () => [
      { type: "usage", id: "old", provider: "p", model: "m", usage: priced(5) },
    ];
    session.sessionManager[method] = () => {
      throw new Error("journal unavailable");
    };
    const port = new SdkRunPort({ session, gate: new RunInputGate(), readiness() {} });
    const facts = await port.run("go", silentCallbacks());
    assert.equal(facts.kind, "success");
    assert.equal(facts.usage.total.cost, 1);
    assert.deepEqual(facts.usage.partial, ["input", "output", "cache_read", "cache_write", "cost"]);
    assert.equal(session.listenerCount(), 0);
  });
}

test("the Controller accounts a drain failure exactly once and releases the unavailable agent", async (t) => {
  const session = stubSession([{ provider: "p", model: "m", usage: priced(1) }]);
  session.waitForIdle = async () => {
    session.sessionManager.getEntries = () => [
      { type: "usage", id: "late", provider: "p", model: "helper", usage: priced(2) },
    ];
    throw new Error("drain failed");
  };
  const port = new SdkRunPort({
    session,
    gate: new RunInputGate(),
    readiness() {},
  });
  // Only teardown is stubbed: execution, error handling, accounting and release
  // use the real adapter and Controller together.
  let disposed = 0;
  port.dispose = async () => {
    disposed++;
    return { shutdownExited: true, errors: [] };
  };
  const { controller } = await fixture(t, { controller: { createSession: async () => port } });
  const run = await controller.submit("drain-accounting", task("go"));
  await ended(controller, run);
  const view = controller.view(run.run_id);
  assert.equal(view.status, "failed");
  assert.equal(view.resumable, false);
  assert.equal(view.resident, false);
  // clearInputs reasserts the port's unavailable reason before Controller
  // releases the Agent.
  assert.equal(view.unavailable_reason, "sdk_drain_failed");
  assert.match(view.outcome.error, /sdk_drain_failed.*drain failed/);
  assert.equal(view.usage.byModel["p/helper"].cost, 2);
  assert.equal(view.usage.total.cost, 3);
  assert.deepEqual(controller.drainUsage(), view.usage);
  assert.equal(controller.drainUsage(), undefined);
  assert.equal(disposed, 1);
});

test("a Run whose responses carried no usage at all reports a floor of nothing", async () => {
  const facts = await run([{ provider: "openai-codex", model: "gpt-5.6-sol" }]);
  assert.equal(facts.usage.total.cost, 0);
  assert.deepEqual(facts.usage.partial, ["input", "output", "cache_read", "cache_write", "cost"]);
  // A Run with no assistant response at all owes nothing and says so.
  assert.equal((await run([])).usage, undefined);
});

// Quarantine and stop-bound coverage that used to live only on the SDK lane.
test("a throwing control callback quarantines the port before tracked abort and suppresses later callbacks", async () => {
  const gate = new RunInputGate(),
    aborts = [];
  let emit;
  const session = stubSession([]);
  const subscribe = session.subscribe;
  session.subscribe = (listener) => {
    emit = listener;
    return subscribe(listener);
  };
  session.abort = async () => {
    aborts.push({ accepting: gate.accepting, stopped: gate.stopped });
  };
  session.prompt = async () => {
    emit({ type: "turn_start" });
    emit({ type: "turn_start" }); // Suppressed: one failure latches for the whole Run.
    emit({ type: "turn_end", message: { role: "assistant", stopReason: "stop" } });
  };
  let turns = 0;
  const callbacks = {
    ...silentCallbacks(),
    turnStart() {
      turns++;
      throw new Error("boom");
    },
  };
  const port = new SdkRunPort({
    session,
    gate,
    readiness: () => {},
  });
  await assert.rejects(port.run("go", callbacks), (error) => {
    assert(error instanceof SessionUnavailableError);
    assert.match(error.message, /run_callback_failed/);
    return true;
  });
  assert.equal(turns, 1, "the second control callback never reached the throwing consumer");
  assert.deepEqual(aborts, [{ accepting: false, stopped: true }]);
  // Quarantine is sticky: the port refuses reuse and cannot accept input.
  assert.equal(port.canInput(), false);
  await assert.rejects(
    port.run("again", silentCallbacks()),
    (error) => error instanceof SessionUnavailableError,
  );
});

test("a synchronous throw from the tracked abort marks uncertainty after a control callback failure", async () => {
  const gate = new RunInputGate();
  let emit;
  const session = stubSession([]);
  const subscribe = session.subscribe;
  session.subscribe = (listener) => {
    emit = listener;
    return subscribe(listener);
  };
  session.abort = () => {
    throw new Error("abort exploded");
  };
  session.prompt = async () => {
    emit({ type: "turn_start" });
  };
  const callbacks = {
    ...silentCallbacks(),
    turnStart() {
      throw new Error("boom");
    },
  };
  const port = new SdkRunPort({
    session,
    gate,
    readiness: () => {},
  });
  await assert.rejects(port.run("go", callbacks), (error) => {
    assert(error instanceof SessionUnavailableError);
    assert.equal(error.reason, "run_callback_failed");
    return true;
  });
  assert.equal(
    gate.uncertain,
    true,
    "a synchronous abort throw is still marked uncertain, not swallowed",
  );
});

test("stop() bounds the SDK abort and reports a timeout as a failure, not as a hang", async () => {
  assert.equal(STOP_ABORT_TIMEOUT_MS, 30_000, "the stop bound is a documented contract, pin it");
  const session = stubSession([]);
  session.abort = () => new Promise(() => {}); // A wedged SDK abort that never settles.
  const port = new SdkRunPort({
    session,
    gate: new RunInputGate(),
    readiness: () => {},
    stopTimeoutMs: 25,
  });
  await assert.rejects(port.stop(), /SDK_ABORT_TIMEOUT/);
  const rejected = stubSession([]);
  rejected.abort = () => Promise.reject(new Error("abort rejected")); // The timer must not leak on rejection either.
  const rejecting = new SdkRunPort({
    session: rejected,
    gate: new RunInputGate(),
    readiness: () => {},
    stopTimeoutMs: 60_000,
  });
  await assert.rejects(rejecting.stop(), /abort rejected/);
});

test("a throwing isStreaming getter quarantines the port instead of escaping into the core", async () => {
  const session = stubSession([]);
  const held = Promise.withResolvers();
  session.prompt = () => held.promise; // Keep the Run active while the probe runs.
  const port = new SdkRunPort({
    session,
    gate: new RunInputGate(),
    readiness: () => {},
  });
  const running = port.run("go", silentCallbacks());
  assert.equal(port.canInput(), false, "the stub is not streaming, so no input is accepted");
  Object.defineProperty(session, "isStreaming", {
    get() {
      throw new Error("no stream state");
    },
  });
  assert.equal(port.canInput(), false, "a throwing getter fails the probe, never the caller");
  held.resolve();
  await assert.rejects(running, (error) => {
    assert(error instanceof SessionUnavailableError);
    assert.match(error.message, /can_input_failed/);
    return true;
  });
});

test("a throwing session.model getter cannot lose compaction accounting", async () => {
  const session = stubSession([{ provider: "p", model: "m", usage: priced(2) }]);
  const subscribe = session.subscribe,
    originalPrompt = session.prompt;
  let emit;
  session.subscribe = (listener) => {
    emit = listener;
    return subscribe(listener);
  };
  session.prompt = async () => {
    await originalPrompt(); // Emit the assistant response the Run classifies on.
    emit({ type: "compaction_start", reason: "threshold" });
    emit({
      type: "compaction_end",
      reason: "threshold",
      aborted: false,
      willRetry: false,
      result: { usage: priced(0.5) },
    });
  };
  Object.defineProperty(session, "model", {
    get() {
      throw new Error("no model");
    },
  });
  const port = new SdkRunPort({
    session,
    gate: new RunInputGate(),
    readiness: () => {},
  });
  const facts = await port.run("go", silentCallbacks());
  assert.equal(facts.kind, "success", "a diagnostics getter cannot fail the Run");
  assert.equal(
    facts.usage.byModel["compaction/unknown"].cost,
    0.5,
    "usage lands in the explicit unknown bucket",
  );
  assert.equal(facts.usage.byModel["p/m"].cost, 2);
});
