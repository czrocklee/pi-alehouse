import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import test from "node:test";
import { createJiti } from "jiti";

const { createSessionReader } = await createJiti(import.meta.url).import(
  "../../../packages/lantern/session-monitor.ts",
);
const channel = "pi-alehouse:lantern:compaction-progress:v1";
const marker = "pi-alehouse:lantern:compaction-attempt:v1";
const target = { provider: "other", id: "chat", api: "fixture", thinkingLevel: "low" };

function fixture(t) {
  let now = 0,
    idle = false,
    reads = 0;
  t.mock.method(performance, "now", () => now);
  const branch = [{ type: "custom", id: "before" }];
  const host = {
    hasUI: true,
    mode: "tui",
    isIdle: () => idle,
    model: { ...target, provider: "session" },
    thinkingLevel: "high",
    sessionManager: {
      getSessionId: () => "current",
      getLeafId: () => branch.at(-1).id,
      getBranch: () => branch,
      buildSessionProjection: () => ({ entries: [] }),
    },
    getContextUsage: () => ({ tokens: ++reads, contextWindow: 100, percent: reads }),
  };
  const hooks = new Map();
  let receive;
  const off = t.mock.fn();
  const reader = createSessionReader(
    {
      on(name, handler) {
        hooks.set(name, handler);
        return () => hooks.delete(name);
      },
      events: {
        on(name, handler) {
          assert.equal(name, channel);
          receive = handler;
          return off;
        },
      },
    },
    host,
    () => undefined,
  );
  t.after(reader.dispose);
  const controller = new AbortController();
  const signal = controller.signal;
  const common = { sessionId: "current", signal, attemptId: "one" };
  const start = { ...common, kind: "start", target };
  const fallback = { ...common, kind: "fallback" };
  const hook = (branchEntries = branch) =>
    hooks.get("session_before_compact")({ signal, preparation: {}, branchEntries }, host);
  const complete = (fromExtension, details) => {
    const compactionEntry = {
      type: "compaction",
      id: "saved",
      fromHook: fromExtension,
      usage: { output: 12 },
      details,
    };
    branch.push(compactionEntry);
    hooks.get("session_compact")({ fromExtension, compactionEntry }, host);
  };
  const samples = globalThis[Symbol.for("pi-alehouse:lantern:compaction-history:v1")].compaction;
  const initial = samples.length;
  return {
    start,
    fallback,
    hook,
    complete,
    branch,
    receive,
    reader,
    controller,
    off,
    frame: () => reader.frame(host, { context: true }),
    select(model, level) {
      host.model = model;
      host.thinkingLevel = level;
      hooks.get("thinking_level_select")({}, host);
      hooks.get("model_select")({}, host);
    },
    advance: (ms) => {
      now += ms;
    },
    settle: () => {
      idle = true;
      hooks.get("agent_settled")({}, host);
    },
    samples: () => samples.slice(initial),
  };
}

for (const hookFirst of [true, false]) {
  test(`${hookFirst ? "hook" : "announcement"} first: one snapshot across dispatch, takeover and fallback`, (t) => {
    const f = fixture(t);
    if (hookFirst) f.hook();
    f.advance(1000);
    f.receive(f.start);
    f.advance(2000);
    f.receive(f.start);
    f.receive({ ...f.fallback, attemptId: "unrelated" });
    f.receive({ ...f.fallback, signal: new AbortController().signal });
    assert.equal(f.frame().summaryModel, "other/chat");
    assert.equal(f.frame().progress.duration, "2s");
    const next = { ...f.start, attemptId: "two", target: { ...target, id: "brief" } };
    f.receive(next);
    f.advance(1000);
    f.receive(f.fallback);
    f.receive(f.start);
    assert.equal(f.frame().summaryModel, "brief");
    assert.equal(f.frame().progress.duration, "1s");
    const fallback = { ...f.fallback, attemptId: "two" };
    f.receive(fallback);
    f.advance(3000);
    if (!hookFirst) f.hook();
    f.receive(fallback);
    f.receive(next);
    assert.equal(f.frame().summaryModel, undefined);
    assert.equal(f.frame().progress.duration, "3s");
    assert.equal(f.frame().context.tokens, 1);
    f.complete(false);
    assert.deepEqual(f.samples(), [
      {
        modelKey: JSON.stringify(["session", "chat", "fixture", "high"]),
        outputTokens: 12,
        elapsedMs: 3000,
      },
    ]);
    f.receive(f.start);
    assert.equal(f.reader.progress(), undefined);
    assert.equal(getEventListeners(f.start.signal, "abort").length, 0);
  });
}

test("selection changes requalify the label without retargeting an extension sample", (t) => {
  const f = fixture(t);
  f.hook();
  f.receive(f.start);
  assert.equal(f.frame().summaryModel, "other/chat");
  f.advance(1000);
  f.select(target, "low");
  assert.equal(f.frame().summaryModel, undefined);
  f.select({ ...target, id: "next" }, "medium");
  assert.equal(f.frame().summaryModel, "chat");
  assert.equal(f.frame().context.tokens, 1);
  f.advance(1000);
  f.complete(true, { [marker]: "one" });
  assert.deepEqual(f.samples(), [
    {
      modelKey: JSON.stringify(["other", "chat", "fixture", "low"]),
      outputTokens: 12,
      elapsedMs: 2000,
    },
  ]);
});

for (const changed of [true, false]) {
  test(`an earlier hook appends a ${changed ? "model selection" : "note"} before announcing`, (t) => {
    const f = fixture(t);
    f.branch.push({ type: "model_change", id: "initial", provider: "session", modelId: "chat" });
    const prepared = f.branch.slice();
    if (changed) {
      f.select(target, "low");
      f.branch.push({ type: "model_change", id: "switch", provider: "other", modelId: "chat" });
    } else f.branch.push({ type: "custom", id: "note" });
    f.receive(f.start);
    f.receive(f.fallback);
    f.hook(prepared);
    f.advance(1000);
    assert.equal(f.frame().progress.duration, "1s");
    f.complete(false);
    assert.equal(f.samples().length, changed ? 0 : 1);
  });
}

test("invalid and foreign announcements cannot start a clock or invoke payload getters", (t) => {
  const f = fixture(t);
  const read = t.mock.fn(() => target);
  for (const raw of [
    null,
    f.fallback,
    { ...f.start, sessionId: "previous" },
    { ...f.start, kind: "complete" },
    { ...f.start, signal: AbortSignal.abort() },
    { ...f.start, signal: {} },
    { ...f.start, attemptId: "" },
    { ...f.start, target: { ...target, api: undefined } },
    { ...f.start, target: { ...target, id: "a".repeat(1025) } },
    Object.defineProperty({ ...f.start }, "target", { get: read }),
    new Proxy(f.start, { get: read }),
  ]) {
    f.receive(raw);
    assert.equal(f.reader.progress(), undefined);
  }
  assert.equal(read.mock.callCount(), 0);
  f.receive(f.start);
  assert.equal(f.frame().summaryModel, "other/chat");
  f.controller.abort();
  f.hook();
  assert.equal(f.reader.progress(), undefined);
  assert.equal(f.frame().summaryModel, undefined);
});

test("idle recovery and disposal retire pending observations and leave the shared history alone", (t) => {
  const f = fixture(t);
  f.receive(f.start);
  f.hook();
  f.advance(2000);
  f.settle();
  f.complete(true, { [marker]: "one" });
  assert.deepEqual(f.samples(), []);
  assert.equal(f.reader.progress(), undefined);
  assert.equal(getEventListeners(f.start.signal, "abort").length, 0);
  f.reader.dispose();
  f.reader.dispose();
  assert.equal(f.off.mock.callCount(), 1);
  f.receive({ ...f.start, signal: new AbortController().signal });
  assert.equal(f.reader.progress(), undefined);
});

for (const scenario of [
  "missing marker",
  "different branch",
  "two checkpoints",
  "virtual",
  "wrong signal",
]) {
  test(`no extension timing sample: ${scenario}`, (t) => {
    const f = fixture(t);
    f.hook();
    const sameModel = { ...target, provider: "session" };
    f.receive({
      ...f.start,
      target: scenario === "virtual" ? { ...sameModel, api: "pi-virtual" } : sameModel,
      signal: scenario === "wrong signal" ? new AbortController().signal : f.start.signal,
    });
    f.advance(1000);
    assert.equal(f.frame().summaryModel, undefined);
    assert.equal(f.frame().progress.duration, "1s");
    if (scenario === "different branch") f.branch.shift();
    if (scenario === "two checkpoints") f.branch.push({ type: "compaction", id: "intervening" });
    f.complete(true, scenario === "missing marker" ? {} : { [marker]: "one" });
    assert.deepEqual(f.samples(), []);
    assert.equal(f.reader.progress(), undefined);
  });
}
