import assert from "node:assert/strict";
import test from "node:test";
import { SourceStats } from "../../../packages/lantern/source-stats.ts";
import { STATS_SOURCE_ATTACH } from "../../../src/shared/stats-protocol.mjs";
import { SourceStatsObserver } from "../../../dist/packages/steward/runtime/source-stats.js";

function recordingSink() {
  const calls = [];
  const sink = {
    beginRun() {
      calls.push(["beginRun"]);
    },
    startActivity() {
      calls.push(["startActivity"]);
    },
    settleActivity() {
      calls.push(["settleActivity"]);
    },
    requestStart(model, provider) {
      calls.push(["requestStart", model, provider]);
    },
    delta(kind) {
      calls.push(["delta", kind]);
    },
    messageEnd(message) {
      calls.push(["messageEnd", message]);
    },
    toolStart(id, name) {
      calls.push(["toolStart", id, name]);
    },
    toolEnd(id, isError, durationMs) {
      calls.push(["toolEnd", id, isError, durationMs]);
    },
    endRun(kind) {
      calls.push(["endRun", kind]);
    },
    dispose() {
      calls.push(["dispose"]);
    },
  };
  return { sink, calls };
}

function boundObserver(bus, parentId = "observing-session", sourceId = "agent-source") {
  const observer = new SourceStatsObserver(bus, parentId, sourceId, ["bash"]);
  const handlers = new Map();
  observer.extension({
    on(name, handler) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
  });
  const emit = (name, event = {}, ctx = {}) => handlers.get(name)?.(event, ctx);
  return { observer, handlers, emit };
}

test("source observer lazily attaches and forwards literal metadata only", () => {
  const { sink, calls } = recordingSink();
  const attachments = [];
  const subscriptions = [];
  const { observer, handlers, emit } = boundObserver({
    emit(name, payload) {
      attachments.push([name, payload]);
      payload.sink = sink;
    },
    on(name) {
      subscriptions.push(name);
    },
  });

  assert.equal(attachments.length, 0, "the extension factory does not attach");
  assert.equal(handlers.has("before_provider_request"), false, "cache warming is never observed");
  assert.equal(
    handlers.has("pi-alehouse:shared:approval-ui:v1"),
    false,
    "parent permission observation is not duplicated",
  );
  observer.beginRun();
  assert.deepEqual(attachments, [
    [STATS_SOURCE_ATTACH, { sessionId: "observing-session", sourceId: "agent-source", sink }],
  ]);

  emit("agent_start");
  emit("turn_start", {}, { model: { id: "requested", provider: "provider" } });
  // These stream frames can carry content, but neither a hidden block nor an
  // empty effective delta becomes a telemetry event.
  emit("message_update", {
    assistantMessageEvent: { type: "thinking_start", partial: { content: "hidden thought" } },
  });
  emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "" } });
  emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "" } });
  emit("message_update", { assistantMessageEvent: { type: "toolcall_delta", delta: "" } });
  emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "answer text" } });
  emit("message_update", {
    assistantMessageEvent: { type: "thinking_delta", delta: "private reasoning" },
  });
  emit("message_update", {
    assistantMessageEvent: { type: "toolcall_delta", delta: '{"secret":true}' },
  });
  const reads = [];
  const assistant = {
    role: "assistant",
    provider: "provider",
    model: "requested",
    responseModel: "actual",
    stopReason: "stop",
    usage: { input: 99, output: 7, cost: { input: 1, total: 0.25 } },
    errorMessage: "secret error",
    headers: { authorization: "secret" },
  };
  Object.defineProperty(assistant, "content", {
    get() {
      reads.push("content");
      return "private answer";
    },
  });
  emit("message_end", { message: assistant }, { model: { id: "requested", provider: "provider" } });
  emit("message_end", { message: { role: "toolResult", content: "not an assistant" } });
  const toolStart = { toolCallId: "call-1", toolName: "bash" };
  Object.defineProperty(toolStart, "args", {
    get() {
      reads.push("args");
      return { command: "private command" };
    },
  });
  emit("tool_execution_start", toolStart);
  const toolEnd = { toolCallId: "call-1", isError: true, durationMs: 42 };
  Object.defineProperty(toolEnd, "result", {
    get() {
      reads.push("result");
      return "private output";
    },
  });
  emit("tool_execution_end", toolEnd);
  // Pi reports no duration for a call it never ran, such as a denied one.
  emit("tool_execution_start", { toolCallId: "call-2", toolName: "bash" });
  emit("tool_execution_end", { toolCallId: "call-2", isError: true });
  emit("agent_settled");
  observer.endRun("success");

  assert.deepEqual(reads, [], "metadata collection does not read message or tool bodies");
  assert.deepEqual(subscriptions, [], "the observer never subscribes on the parent bus");
  assert.deepEqual(calls, [
    ["beginRun"],
    ["startActivity"],
    ["requestStart", "requested", "provider"],
    ["delta", "text_delta"],
    ["delta", "thinking_delta"],
    ["delta", "toolcall_delta"],
    [
      "messageEnd",
      {
        role: "assistant",
        provider: "provider",
        model: "requested",
        stopReason: "stop",
        usage: { output: 7, cost: { total: 0.25 } },
      },
    ],
    ["toolStart", "call:1", "bash"],
    ["toolEnd", "call:1", true, 42],
    ["toolStart", "call:2", "bash"],
    ["toolEnd", "call:2", true, undefined],
    ["settleActivity"],
    ["endRun", "success"],
  ]);
});

function childTools() {
  const sources = new SourceStats(() => 0);
  const { observer, emit } = boundObserver({
    emit(_name, payload) {
      payload.sink = sources.attach(payload.sourceId);
    },
  });
  const toolCallId = "fixture-private-provider-id";
  const start = (toolName) => emit("tool_execution_start", { toolCallId, toolName });
  const end = (isError, durationMs) =>
    emit("tool_execution_end", { toolCallId, isError, durationMs });
  observer.beginRun();
  return { sources, observer, emit, toolCallId, start, end };
}

test("Lantern omits overlapping child calls and measures sequential reuse after the group drains", () => {
  const { sources, observer, emit, start, end } = childTools();
  emit("agent_start");
  start("bash");
  start("read");
  start("bash");
  end(true, 42);
  end(false, 100);
  const pending = sources.snapshot();
  start("read");
  end(true, 7);
  end(false, 8);
  const drained = sources.snapshot();
  start("bash");
  end(true, 13);
  start("bash");
  end(false, 21);
  emit("agent_settled");
  observer.endRun("success");
  observer.dispose();

  const archived = sources.snapshot();
  assert.deepEqual(archived.tools, [
    { tool: "bash", calls: 2, errors: 1, timedCalls: 2, totalMs: 34, maxMs: 21, partial: false },
  ]);
  assert.equal(archived.toolMs, 34);
  assert.equal(archived.toolTrackingPartial, true);
  assert.equal(archived.partial, true);
  assert.equal(pending.activeTools, 1);
  assert.equal(pending.longestActiveToolMs, undefined);
  assert.equal(drained.activeTools, 0);
  assert.deepEqual(drained.tools, []);
  assert.equal(drained.toolTrackingPartial, true);
});

test("an early child tool start cannot lend its outcome to the first call in an activity", () => {
  const { sources, emit, start, end } = childTools();
  start("read");
  emit("agent_start");
  start("bash");
  end(true, 42);
  end(false, 100);
  const drained = sources.snapshot();
  assert.deepEqual(drained.tools, []);
  assert.equal(drained.activeTools, 0);
  assert.equal(drained.toolTrackingPartial, true);
  start("bash");
  emit("agent_start"); // Repeated activity notifications do not start a new interval.
  end(false, 5);
  assert.deepEqual(sources.snapshot().tools, [
    { tool: "bash", calls: 1, errors: 0, timedCalls: 1, totalMs: 5, maxMs: 5, partial: false },
  ]);
});

for (const [kind, toolCallId] of [
  ["missing", undefined],
  ["empty", ""],
  ["oversized", "x".repeat(1025)],
]) {
  test(`${kind} child call ID marks tracking partial without a tool row`, () => {
    const { sources, emit } = childTools();
    emit("agent_start");
    emit("tool_execution_start", { toolCallId, toolName: "bash" });
    emit("tool_execution_end", { toolCallId, isError: true, durationMs: 20 });
    emit("agent_settled");
    const snapshot = sources.snapshot();
    assert.deepEqual(snapshot.tools, []);
    assert.equal(snapshot.toolTrackingPartial, true);
    assert.equal(snapshot.partial, true);
  });
}

test("an unreadable child tool name cannot hide an overlapping start", () => {
  const { sources, emit, start, end, toolCallId } = childTools();
  emit("agent_start");
  start("bash");
  emit("tool_execution_start", {
    toolCallId,
    get toolName() {
      throw new Error("missing label");
    },
  });
  end(true, 42);
  end(false, 100);
  emit("agent_settled");
  const snapshot = sources.snapshot();
  assert.deepEqual(snapshot.tools, []);
  assert.equal(snapshot.toolTrackingPartial, true);
});

test("an unreadable optional duration leaves a child tool untimed, not running", () => {
  const { sources, emit, start, toolCallId } = childTools();
  emit("agent_start");
  start("bash");
  emit("tool_execution_end", {
    toolCallId,
    isError: true,
    get durationMs() {
      throw new Error("missing sample");
    },
  });
  const snapshot = sources.snapshot();
  assert.equal(snapshot.activeTools, 0);
  assert.deepEqual(snapshot.tools, [
    { tool: "bash", calls: 1, errors: 1, timedCalls: 0, totalMs: 0, maxMs: 0, partial: true },
  ]);
});

test("child tool metrics send only admitted names and local call group tokens", () => {
  const { sink, calls } = recordingSink();
  const { observer, emit } = boundObserver({ emit: (_name, payload) => (payload.sink = sink) });
  const toolCallId = "fixture-private-provider-field";
  const start = (toolName) => emit("tool_execution_start", { toolCallId, toolName });
  const end = () => emit("tool_execution_end", { toolCallId, isError: true, durationMs: 0 });
  observer.beginRun();
  emit("agent_start");
  start("unadmitted-tool");
  end();
  start("bash");
  start("bash");
  emit("tool_execution_end", { toolCallId, isError: "invalid" });
  end();
  end();
  start("bash");
  emit("agent_settled");
  end();
  observer.endRun("success");
  assert.deepEqual(calls, [
    ["beginRun"],
    ["startActivity"],
    ["toolStart", "call:1", "(unknown)"],
    ["toolEnd", "call:1", true, 0],
    ["toolStart", "call:2", "bash"],
    ["toolStart", "call:2", "bash"],
    ["toolEnd", "call:2", true, 0],
    ["toolEnd", "call:2", true, 0],
    ["toolStart", "call:3", "bash"],
    ["settleActivity"],
    ["endRun", "success"],
  ]);
});

test("busy source call correlation stays bounded until the activity settles", () => {
  const { sink, calls } = recordingSink();
  const { observer, emit } = boundObserver({ emit: (_name, payload) => (payload.sink = sink) });
  const start = (id) => emit("tool_execution_start", { toolCallId: id, toolName: "bash" });
  const end = (id) => emit("tool_execution_end", { toolCallId: id, isError: false, durationMs: 1 });
  observer.beginRun();
  emit("agent_start");
  for (let i = 0; i <= 128; i++) start(`upstream-${i}`);
  end("upstream-0");
  start("upstream-128"); // The earlier untracked call could still be active.
  end("upstream-128");
  end("upstream-0");
  emit("agent_settled");
  emit("agent_start");
  start("upstream-128");
  end("upstream-128");
  observer.dispose();
  assert.deepEqual(
    calls.filter(([kind]) => kind === "toolEnd"),
    [
      ["toolEnd", "call:1", false, 1],
      ["toolEnd", "call:1", false, 1],
    ],
  );
  assert(!JSON.stringify(calls).includes("upstream-"));
});

test("a provider failure reaches Stats without reading or forwarding its raw diagnostic", () => {
  const sources = new SourceStats(() => 0);
  const forwarded = [];
  const { observer, emit } = boundObserver({
    emit(_name, payload) {
      const sink = sources.attach(payload.sourceId);
      payload.sink = {
        ...sink,
        messageEnd(message) {
          forwarded.push(message);
          sink.messageEnd(message);
        },
      };
    },
  });
  let reads = 0;
  const marker = "fixture-private-diagnostic";
  const message = { role: "assistant", stopReason: "error" };
  for (const field of ["errorMessage", "responseModel", "model", "provider"]) {
    Object.defineProperty(message, field, {
      get() {
        reads++;
        return marker;
      },
    });
  }
  const ctx = { model: { provider: "p", id: "m" } };
  observer.beginRun();
  emit("message_end", { message }, ctx);
  assert.equal(sources.health, "error");
  assert.deepEqual(forwarded[0], {
    role: "assistant",
    provider: "p",
    model: "m",
    stopReason: "error",
    errorMessage: "Provider request failed",
  });
  message.stopReason = marker;
  emit("message_end", { message });
  assert.deepEqual(forwarded[1], { role: "assistant" });
  assert(!JSON.stringify(sources.snapshot()).includes(marker));
  observer.endRun("error");
  observer.dispose();
  assert.equal(reads, 0);
  const archived = sources.snapshot();
  assert(!JSON.stringify(archived).includes(marker));
  const { recentErrors, attached } = archived;
  assert.equal(attached, 0);
  assert.deepEqual(
    recentErrors.map(({ message, cleared }) => [message, cleared]),
    [["Provider request failed", true]],
  );
});

test("retiring a child during synchronous Stats attachment closes the returned sink", () => {
  const { sink, calls } = recordingSink();
  const { observer } = boundObserver({
    emit(_name, payload) {
      payload.sink = sink;
      observer.dispose();
    },
  });
  observer.beginRun();
  observer.endRun("aborted");
  observer.dispose();
  assert.deepEqual(calls, [["dispose"]]);
});

test("a source observer is a no-op when the parent has no Stats listener", () => {
  const emitted = [];
  const { observer, emit } = boundObserver({
    emit(name, payload) {
      emitted.push([name, payload]);
    },
    on() {},
  });
  assert.doesNotThrow(() => {
    observer.beginRun();
    emit("agent_start");
    emit("turn_start", {}, { model: { id: "model", provider: "provider" } });
    emit("message_update", {
      assistantMessageEvent: { type: "text_delta", delta: "not retained" },
    });
    emit("message_end", { message: { role: "assistant", content: "not retained" } });
    emit("tool_execution_start", { toolCallId: "id", toolName: "read", args: { path: "/secret" } });
    emit("tool_execution_end", { toolCallId: "id", isError: false, result: "secret" });
    observer.endRun("error");
    observer.dispose();
  });
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0][0], STATS_SOURCE_ATTACH);
  assert.deepEqual(emitted[0][1], { sessionId: "observing-session", sourceId: "agent-source" });
});

test("async finalization and resume reuse one attachment", async () => {
  const { sink, calls } = recordingSink();
  let attaches = 0;
  const { observer } = boundObserver({
    emit(name, payload) {
      assert.equal(name, STATS_SOURCE_ATTACH);
      attaches++;
      payload.sink = sink;
    },
    on() {},
  });
  const run = async (kind) => {
    observer.beginRun();
    await Promise.resolve();
    observer.endRun(kind);
  };
  await run("success");
  await run("aborted");
  assert.equal(attaches, 1);
  assert.deepEqual(calls, [
    ["beginRun"],
    ["endRun", "success"],
    ["beginRun"],
    ["endRun", "aborted"],
  ]);
});

test("telemetry failures and hostile getters cannot affect child events", () => {
  const attempts = [];
  const throwingSink = Object.fromEntries(
    Object.keys(recordingSink().sink).map((name) => [
      name,
      () => {
        attempts.push(name);
        throw new Error(name);
      },
    ]),
  );
  const { observer, emit } = boundObserver({
    emit(_name, payload) {
      payload.sink = throwingSink;
    },
    on() {},
  });
  assert.doesNotThrow(() => {
    observer.beginRun();
    emit("agent_start");
    emit("turn_start", {}, { model: { id: "fixture" } });
    emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "hello" } });
    emit("message_end", { message: { role: "assistant", stopReason: "stop" } });
    emit("tool_execution_start", { toolCallId: "id", toolName: "bash" });
    emit("tool_execution_end", { toolCallId: "id", isError: false });
    emit(
      "turn_start",
      {},
      {
        get model() {
          throw new Error("hostile model");
        },
      },
    );
    emit("message_update", {
      get assistantMessageEvent() {
        throw new Error("hostile update");
      },
    });
    emit("message_end", {
      get message() {
        throw new Error("hostile message");
      },
    });
    emit("tool_execution_start", {
      get toolCallId() {
        throw new Error("hostile id");
      },
    });
    emit("tool_execution_end", {
      get toolCallId() {
        throw new Error("hostile id");
      },
    });
    emit("agent_settled");
    observer.endRun("error");
    observer.dispose();
  });
  assert.deepEqual(attempts, [
    "beginRun",
    "startActivity",
    "requestStart",
    "delta",
    "messageEnd",
    "toolStart",
    "toolEnd",
    "settleActivity",
    "endRun",
    "dispose",
  ]);

  const failedBus = boundObserver({
    emit() {
      throw new Error("missing parent Stats");
    },
    on() {},
  }).observer;
  assert.doesNotThrow(() => {
    failedBus.beginRun();
    failedBus.endRun("error");
    failedBus.dispose();
  });
});

test("a Stats sink's late failures do not escape child events or teardown", async (t) => {
  const late = Promise.withResolvers();
  const observe = t.mock.fn(async () => late.promise);
  const { observer, emit } = boundObserver({
    emit(_name, attachment) {
      attachment.sink = {
        beginRun: observe,
        requestStart: observe,
        endRun: observe,
        dispose: observe,
      };
    },
  });
  observer.beginRun();
  emit("turn_start", {}, { model: { id: "fixture" } });
  observer.endRun("success");
  observer.dispose();
  observer.dispose();
  assert.equal(observe.mock.callCount(), 4);
  late.reject(new Error("Stats retired"));
  await new Promise((resolve) => setImmediate(resolve));
});

test("session shutdown and late callbacks retire the observer exactly once", () => {
  const { sink, calls } = recordingSink();
  const { observer, emit } = boundObserver({
    emit(_name, payload) {
      payload.sink = sink;
    },
    on() {},
  });
  observer.beginRun();
  emit("session_shutdown");
  assert.deepEqual(
    calls,
    [["beginRun"], ["dispose"]],
    "shutdown itself must retire the sink before any explicit dispose",
  );
  emit("session_shutdown");
  assert.deepEqual(calls, [["beginRun"], ["dispose"]], "repeated shutdown is already inert");
  const reads = [];
  const late = new Proxy(
    {},
    {
      get(_target, key) {
        reads.push(key);
        throw new Error("late callback read");
      },
    },
  );
  emit("agent_start");
  emit("agent_settled");
  emit("turn_start", {}, late);
  emit("message_update", late);
  emit("message_end", late);
  emit("tool_execution_start", late);
  emit("tool_execution_end", late);
  observer.beginRun();
  observer.endRun("success");
  assert.deepEqual(reads, [], "shutdown alone makes late events inert");
  assert.deepEqual(calls, [["beginRun"], ["dispose"]]);
  observer.dispose();
  observer.dispose();
  assert.deepEqual(
    calls,
    [["beginRun"], ["dispose"]],
    "explicit dispose after shutdown is only an idempotence check",
  );
});
