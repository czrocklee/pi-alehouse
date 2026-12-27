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
  const history = Symbol.for("pi-alehouse:lantern:compaction-history:v1");
  delete globalThis[history];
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
      getEntryCount: () => branch.length,
      getEntry(id) {
        const i = branch.findIndex((entry) => entry.id === id);
        if (i >= 0) return { parentId: branch[i - 1]?.id ?? null, ...branch[i] };
      },
      getBranch: () => branch,
      buildSessionProjection: () => ({ entries: [] }),
    },
    getContextUsage: () => ({ tokens: ++reads, contextWindow: 100, percent: reads }),
  };
  const hooks = new Map();
  let receive;
  const off = t.mock.fn();
  const pi = {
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
  };
  const open = (reason) => {
    const reader = createSessionReader(pi, host, () => undefined, reason);
    t.after(reader.dispose);
    return reader;
  };
  const reader = open();
  const controller = new AbortController();
  const signal = controller.signal;
  const common = { sessionId: "current", signal, attemptId: "one" };
  const start = { ...common, kind: "start", target };
  const fallback = { ...common, kind: "fallback" };
  const hook = (branchEntries = branch, hookSignal = signal) =>
    hooks.get("session_before_compact")(
      { signal: hookSignal, preparation: {}, branchEntries },
      host,
    );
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
  return {
    host,
    open,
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
    fail(reason = "manual") {
      hooks.get("session_compact_failed")({ reason, aborted: true }, host);
    },
    switchAndReturnWhileIdle(beforeTree) {
      idle = true;
      const change = { type: "model_change", id: "switch", provider: "other", modelId: "chat" };
      branch.push(change);
      host.model = target;
      hooks.get("model_select")({}, host);
      beforeTree?.();
      hooks.get("session_before_tree")({ preparation: { oldLeafId: change.id } }, host);
      // Returning to the bookmark keeps the selection in the journal, off the active branch.
      branch.pop();
      const depth = branch.length;
      host.sessionManager.getEntryCount = () => branch.length + 1;
      host.sessionManager.getEntries = () => branch.toSpliced(depth, 0, change);
      hooks.get("session_tree")({}, host);
      idle = false;
    },
    settle: () => {
      idle = true;
      hooks.get("agent_settled")({}, host);
    },
    samples: () => globalThis[history].compaction.slice(),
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

test("frozen Context paints use neither live session reads nor normalized footer usage", (t) => {
  const f = fixture(t);
  const usage = { tokens: null, contextWindow: 100, percent: 15 };
  f.host.getContextUsage = () => usage;
  f.hook();
  usage.percent = 90;
  const noReads = new Proxy(f.host, {
    get(_host, key) {
      assert.fail(`unexpected Context-only read: ${String(key)}`);
    },
  });
  assert.equal(f.reader.frame(noReads, { context: true }).context.percent, 15);
  assert.equal(f.reader.contextSnapshot(noReads).usage.percent, null);
  f.controller.abort();
  assert.equal(f.frame().context.percent, 90);
});

test("selection changes requalify the label without retargeting an extension sample", (t) => {
  const f = fixture(t);
  f.hook();
  f.receive(f.start);
  assert.equal(f.frame().summaryModel, "other/chat");
  f.advance(1000);
  f.select(target, "low");
  assert.equal(f.frame().summaryModel, undefined);
  f.branch.push({ type: "thinking_level_change", id: "level", thinkingLevel: "medium" });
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

for (const sameBranch of [true, false]) {
  test(`a pre-dispatch note ${sameBranch ? "keeps" : "loses"} the prepared ancestor`, (t) => {
    const f = fixture(t);
    const prepared = f.branch.slice();
    if (!sameBranch) f.branch.pop();
    f.branch.push({ type: "custom", id: "note" });
    f.hook(prepared);
    f.advance(1000);
    f.complete(false);
    assert.equal(f.samples().length, sameBranch ? 1 : 0);
  });
}

for (const confirmed of [false, true]) {
  test(`a displaced announcement ${confirmed ? "does" : "does not"} reach its own hook`, (t) => {
    const f = fixture(t);
    f.receive(f.start);
    f.hook(f.branch, new AbortController().signal);
    if (confirmed) f.hook();
    f.advance(1000);
    f.complete(false);
    assert.equal(f.samples().length, confirmed ? 0 : 1);
  });
}

test("idle can clear a clock but cannot pair its pending hook with a terminal event", (t) => {
  const f = fixture(t);
  f.hook();
  assert.ok(f.reader.progress());
  f.settle();
  assert.equal(f.reader.progress(), undefined);
  f.hook(f.branch, new AbortController().signal);
  f.advance(1000);
  f.complete(false);
  assert.deepEqual(f.samples(), []);
});

for (const settled of [true, false]) {
  test(`an aborted hook ${settled ? "with" : "without"} its terminal event before the next hook`, (t) => {
    const f = fixture(t);
    f.hook();
    f.controller.abort();
    assert.equal(f.reader.progress(), undefined);
    if (settled) f.fail();
    f.hook(f.branch, new AbortController().signal);
    f.advance(1000);
    f.complete(false);
    assert.equal(f.samples().length, settled ? 1 : 0);
  });
}

test("a saved result cannot train an aborted clock even if a listener stops propagation", (t) => {
  const f = fixture(t);
  f.controller.signal.addEventListener("abort", (event) => event.stopImmediatePropagation());
  f.hook();
  f.advance(1000);
  f.controller.abort();
  f.complete(false);
  assert.deepEqual(f.samples(), []);
  assert.equal(f.reader.progress(), undefined);
});

for (const reason of ["threshold", "manual"]) {
  test(`native timing at a bookmark created after a ${reason} failure`, (t) => {
    const f = fixture(t);
    f.hook();
    f.controller.abort();
    f.fail(reason);
    f.branch.push({ type: "custom", id: "bookmark" });
    f.switchAndReturnWhileIdle();
    f.hook(f.branch, new AbortController().signal);
    f.advance(1000);
    f.complete(false);
    assert.equal(f.samples().length, reason === "manual" ? 0 : 1);
  });
}

for (const pending of [true, false]) {
  test(`idle navigation during a failed ${pending ? "hook" : "announcement"} cannot hide a model switch`, (t) => {
    const f = fixture(t);
    const prepared = f.branch.slice();
    if (pending) {
      f.hook();
      f.controller.abort();
    } else f.receive(f.start);
    const journal = t.mock.fn(() => f.branch.slice());
    delete f.host.sessionManager.getEntryCount;
    f.host.sessionManager.getEntries = journal;
    // Pi can report idle to an earlier failure handler while another request awaits dispatch.
    f.switchAndReturnWhileIdle();
    assert.equal(journal.mock.callCount(), 0);
    f.fail();
    f.hook(prepared, new AbortController().signal);
    f.advance(1000);
    f.complete(false);
    assert.deepEqual(f.samples(), []);
  });
}

test("a delayed hook at an older bookmark reached during compaction yields no timing sample", (t) => {
  const f = fixture(t);
  const original = f.host.model;
  f.switchAndReturnWhileIdle(f.hook);
  const prepared = f.branch.slice();
  f.fail("threshold");
  f.settle();
  f.branch.push({ type: "model_change", id: "back", provider: "session", modelId: "chat" });
  f.select(original, "high");
  f.hook(prepared, new AbortController().signal);
  f.advance(1000);
  f.complete(false);
  assert.deepEqual(f.samples(), []);
});

test("missing observation leaf cannot validate a native model", (t) => {
  const f = fixture(t);
  const manager = f.host.sessionManager;
  manager.getLeafId = () => null;
  const read = t.mock.method(manager, "getBranch");
  f.hook();
  assert.equal(read.mock.callCount(), 0);
  f.advance(1000);
  f.complete(false);
  assert.deepEqual(f.samples(), []);
});

test("overlapping hooks still allow an explicitly matched extension sample", (t) => {
  const f = fixture(t);
  f.hook();
  const signal = new AbortController().signal;
  f.hook(f.branch, signal);
  f.receive({ ...f.start, signal });
  f.advance(2000);
  f.complete(true, { [marker]: "one" });
  assert.deepEqual(f.samples(), [
    {
      modelKey: JSON.stringify(["other", "chat", "fixture", "low"]),
      outputTokens: 12,
      elapsedMs: 2000,
    },
  ]);
});

for (const fork of [true, false]) {
  test(`an unfinished hook at teardown ${fork ? "does not follow a fork" : "survives reader replacement"}`, (t) => {
    const f = fixture(t);
    f.hook();
    f.reader.dispose();
    assert.equal(getEventListeners(f.controller.signal, "abort").length, 0);
    if (fork) f.host.sessionManager.getSessionId = () => "fork";
    f.open(fork ? "fork" : "reload");
    f.hook(f.branch, new AbortController().signal);
    f.advance(1000);
    f.complete(false);
    assert.equal(f.samples().length, fork ? 1 : 0);
  });
}

for (const available of [true, false]) {
  test(`without getEntryCount, the journal is ${available ? "read only at boundaries" : "required for timing"}`, (t) => {
    const f = fixture(t);
    const manager = f.host.sessionManager;
    delete manager.getEntryCount;
    manager.getEntries = t.mock.fn(() => {
      if (!available) throw new Error("journal unavailable");
      return f.branch.slice();
    });
    f.hook();
    const reads = manager.getEntries.mock.callCount();
    assert.equal(reads, 1);
    f.advance(1000);
    assert.equal(f.frame().progress.duration, "1s");
    assert.equal(manager.getEntries.mock.callCount(), reads);
    f.complete(false);
    assert.equal(f.reader.progress(), undefined);
    assert.equal(f.samples().length, available ? 1 : 0);
  });
}

test("a linear save checks the checkpoint path without copying older history", (t) => {
  const f = fixture(t);
  f.branch.unshift({ type: "custom", id: "older" });
  f.hook();
  f.advance(1000);
  const manager = f.host.sessionManager;
  const branch = t.mock.method(manager, "getBranch");
  const entry = t.mock.method(manager, "getEntry");
  manager.getEntries = t.mock.fn(() => f.branch);
  f.complete(false);
  assert.equal(f.samples().length, 1);
  assert.equal(branch.mock.callCount(), 0);
  assert.equal(manager.getEntries.mock.callCount(), 0);
  assert.ok(entry.mock.calls.every(({ arguments: [id] }) => id !== "older"));
});

for (const parentId of ["missing", "loop"]) {
  test(`a ${parentId} parent cannot confirm a checkpoint`, (t) => {
    const f = fixture(t);
    f.hook();
    f.advance(1000);
    f.branch.push({ type: "custom", id: "loop", parentId });
    f.complete(false);
    assert.deepEqual(f.samples(), []);
    assert.equal(f.reader.progress(), undefined);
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
