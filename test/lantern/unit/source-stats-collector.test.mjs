// Pure source-stat regressions using the repository's pinned Jiti toolchain.
// No model, network, wall-clock timer, transcript, or session file is involved.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "../../..");
const require = createRequire(join(root, "package.json"));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url);
const { SourceStats } = await jiti.import(join(root, "packages/lantern/source-stats.ts"));
const { SessionStats } = await jiti.import(join(root, "packages/lantern/session-stats.ts"));

function clock(initial = 0) {
  let value = initial;
  return {
    now: () => value,
    set: (next) => {
      value = next;
    },
    advance: (delta) => {
      value += delta;
    },
  };
}

function assistant({
  provider = "p",
  model = "m",
  responseModel,
  output = 0,
  cost = 0,
  stopReason = "stop",
  withUsage = true,
  errorMessage,
} = {}) {
  return {
    role: "assistant",
    provider,
    model,
    ...(responseModel ? { responseModel } : {}),
    ...(errorMessage !== undefined ? { errorMessage } : {}),
    stopReason,
    ...(withUsage ? { usage: { output, cost: { total: cost } } } : {}),
  };
}

const model = (snapshot, name, provider) =>
  snapshot.models.find(
    (row) => row.model === name && (provider === undefined || row.provider === provider),
  );
const tool = (snapshot, name) => snapshot.tools.find((row) => row.tool === name);

function finishRun(sink, message, kind = "success") {
  if (message) sink.messageEnd(message);
  sink.settleActivity();
  sink.endRun(kind);
}

test("parallel source busy durations are additive rather than a main-session union", () => {
  const c = clock();
  const sources = new SourceStats(c.now);
  const a = sources.attach("a");
  const b = sources.attach("b");
  assert(a && b);
  a.beginRun();
  b.beginRun();
  a.startActivity();
  b.startActivity();
  c.set(100);
  finishRun(a);
  finishRun(b);
  assert.deepEqual(sources.snapshot(), {
    connections: 2,
    attached: 2,
    activeRuns: 0,
    busyMs: 200,
    observedActivity: true,
    llmMs: 0,
    toolMs: 0,
    activeRequests: 0,
    activeTools: 0,
    health: "idle",
    partial: false,
    models: [],
    tools: [],
    recentErrors: [],
  });
});

test("a failed timings snapshot does not erase reported active runs", (t) => {
  const sources = new SourceStats();
  const a = sources.attach("a"),
    b = sources.attach("b");
  a.beginRun();
  b.beginRun();
  b.endRun("success");
  t.mock.method(SessionStats.prototype, "snapshot", () => {
    throw new Error("missing timings");
  });
  const snapshot = sources.snapshot();
  assert.equal(snapshot.partial, true);
  assert.equal(snapshot.connections, 2);
  assert.equal(snapshot.attached, 2);
  assert.equal(snapshot.activeRuns, 1);
});

test("failed source snapshots keep settled totals and rows together, even on disconnect", (t) => {
  const c = clock();
  const sources = new SourceStats(c.now);
  const live = sources.attach("live");
  const settled = sources.attach("settled");
  settled.beginRun();
  settled.startActivity();
  settled.requestStart("m", "p");
  c.advance(50);
  settled.messageEnd(assistant());
  settled.toolStart("done", "bash");
  settled.toolEnd("done", false, 12);
  finishRun(settled);
  live.beginRun();
  live.startActivity();
  live.requestStart("pending", "p");
  c.advance(30);

  const snapshot = t.mock.method(SessionStats.prototype, "snapshot");
  const fail = () => {
    throw new Error("missing timings");
  };
  snapshot.mock.mockImplementationOnce(fail, 1); // After the first connection added its live row.
  const fallback = sources.snapshot();
  assert.equal(fallback.partial, true);
  assert.equal(fallback.activeRuns, 1);
  assert.equal(model(fallback, "pending"), undefined);
  assert.equal(model(fallback, "m").llmMs, 50);
  assert.equal(tool(fallback, "bash").totalMs, 12);
  assert.equal(fallback.llmMs, 50);
  assert.equal(fallback.toolMs, 12);

  snapshot.mock.mockImplementationOnce(fail);
  settled.dispose();
  const recovered = sources.snapshot();
  assert.equal(recovered.attached, 1);
  assert.equal(recovered.partial, true);
  assert.equal(model(recovered, "pending").llmMs, 30);
  assert.equal(recovered.llmMs, 80);
  assert.equal(recovered.toolMs, 12);
});

test("source tool totals are execution-only; the oldest running call's age is separate", () => {
  const c = clock();
  const sources = new SourceStats(c.now);
  const a = sources.attach("a");
  const b = sources.attach("b");
  assert(a && b);
  a.beginRun();
  b.beginRun();
  a.startActivity();
  b.startActivity();
  a.toolStart("done", "bash");
  c.set(30);
  a.toolEnd("done", false, 12);
  a.toolStart("awaiting-approval", "bash");
  c.set(40);
  b.toolStart("running", "read");
  c.set(90);
  let snapshot = sources.snapshot();
  assert.equal(
    snapshot.toolMs,
    12,
    "running calls, including one awaiting approval, add no tool time",
  );
  assert.equal(snapshot.activeTools, 2);
  assert.equal(snapshot.longestActiveToolMs, 60, "the oldest call across sources");
  assert.deepEqual(tool(snapshot, "bash"), {
    tool: "bash",
    calls: 1,
    errors: 0,
    timedCalls: 1,
    totalMs: 12,
    maxMs: 12,
    partial: false,
  });
  assert.equal(tool(snapshot, "read"), undefined);
  a.toolEnd("awaiting-approval", true, 0);
  b.toolEnd("running", false, 5);
  finishRun(a);
  finishRun(b);
  snapshot = sources.snapshot();
  assert.equal(snapshot.toolMs, 17);
  assert.equal(snapshot.longestActiveToolMs, undefined);
  assert.deepEqual(tool(snapshot, "bash"), {
    tool: "bash",
    calls: 2,
    errors: 1,
    timedCalls: 2,
    totalMs: 12,
    maxMs: 12,
    partial: false,
  });
});

test("same model merges by provider with sample-weighted TTFT and raw timed TPS", () => {
  const c = clock();
  const sources = new SourceStats(c.now);
  const a = sources.attach("a");
  const b = sources.attach("b");
  assert(a && b);

  a.beginRun();
  a.startActivity();
  a.requestStart("m", "p");
  c.set(20);
  a.delta("text_delta");
  c.set(100);
  finishRun(a, assistant({ output: 10, cost: 1 }));

  b.beginRun();
  b.startActivity();
  b.requestStart("m", "p");
  c.set(400);
  b.delta("thinking_delta");
  c.set(1_000);
  finishRun(b, assistant({ output: 10, cost: 2 }));

  a.beginRun();
  a.startActivity();
  a.requestStart("m", "p");
  c.set(1_040);
  a.delta("toolcall_delta");
  c.set(1_500);
  finishRun(a, assistant({ withUsage: false }));

  b.beginRun();
  b.startActivity();
  b.requestStart("m", "p");
  finishRun(b, assistant({ output: 99, cost: 4 })); // zero duration has no timed rate

  a.beginRun();
  a.startActivity();
  a.requestStart("m", "other-provider");
  c.set(1_600);
  finishRun(a, assistant({ provider: "other-provider", output: 1 }));

  const snapshot = sources.snapshot();
  const row = model(snapshot, "m", "p");
  assert(row);
  assert.equal(row.requests, 4);
  assert.equal(row.outputTokens, 119);
  assert.equal(row.cost, 7);
  assert.equal(row.llmMs, 1_500, "missing usage still contributes LLM duration");
  assert.equal(row.ttftSamples, 3);
  // A has 20 and 40 ms; B has 300 ms. Mean-of-means would be 165 ms.
  assert.equal(row.ttftMs, 120, "TTFT means are weighted by their sample counts");
  assert.equal(row.timedOutputTokens, 20);
  assert.equal(row.timedOutputMs, 1_000);
  assert.equal(row.tpsSamples, 2, "only the two positive durations with output contribute");
  assert.equal(row.tps, 20, "missing and zero-duration reports do not dilute timed TPS");
  assert.equal(row.partial, true);
  assert.equal(model(snapshot, "m", "other-provider").requests, 1);
  assert.equal(snapshot.models.length, 2);
  a.dispose();
  const mixed = sources.snapshot();
  assert.equal(mixed.attached, 1);
  assert.deepEqual(model(mixed, "m", "p"), row, "archiving preserves both TTFT weights and TPS");
});

test("providerless requests share one model row through completion, interruption and disconnect", () => {
  const sources = new SourceStats(() => 0);
  const sink = sources.attach("worker");
  sink.beginRun();
  sink.startActivity();
  sink.requestStart("m");
  sink.messageEnd({
    role: "assistant",
    stopReason: "toolUse",
    usage: { output: 7, cost: { total: 1 } },
  });
  sink.requestStart("m");
  const live = sources.snapshot();
  assert.equal(live.activeRequests, 1);
  assert.equal(live.models.length, 1);
  const [row] = live.models;
  assert.equal(row.provider, undefined);
  assert.equal(row.model, "m");
  assert.equal(row.requests, 2);
  assert.equal(row.outputTokens, 7);
  assert.equal(row.partial, true);

  finishRun(sink, undefined, "aborted");
  assert.equal(sources.snapshot().activeRequests, 0);
  assert.deepEqual(sources.snapshot().models, live.models);
  sink.dispose();
  assert.deepEqual(sources.snapshot().models, live.models);
});

test("source model rows preserve explicit zero, omit unknowns, and detach snapshots", () => {
  const c = clock();
  const sources = new SourceStats(c.now);
  const sink = sources.attach("source");
  assert(sink);

  sink.beginRun();
  sink.startActivity();
  sink.requestStart("zero", "p");
  sink.delta("text_delta"); // An observed zero TTFT is still a sample.
  c.advance(10);
  finishRun(sink, assistant({ model: "zero", output: 0, cost: 0 }));

  sink.beginRun();
  sink.startActivity();
  sink.requestStart("missing", "p");
  c.advance(10);
  finishRun(sink, assistant({ model: "missing", withUsage: false }));

  const expected = [
    {
      provider: "p",
      model: "zero",
      requests: 1,
      errors: 0,
      outputTokens: 0,
      cost: 0,
      llmMs: 10,
      ttftMs: 0,
      ttftSamples: 1,
      timedOutputTokens: 0,
      timedOutputMs: 10,
      tpsSamples: 1,
      tps: 0,
      partial: false,
    },
    {
      provider: "p",
      model: "missing",
      requests: 1,
      errors: 0,
      llmMs: 10,
      ttftSamples: 0,
      timedOutputTokens: 0,
      timedOutputMs: 0,
      tpsSamples: 0,
      partial: true,
    },
  ];
  const assertRows = () => {
    const { models } = sources.snapshot();
    assert.deepEqual(models, expected);
    assert.deepEqual(models.map(Object.keys), expected.map(Object.keys));
    return models;
  };

  const attached = assertRows();
  attached[0].outputTokens = 999;
  attached.pop();
  assertRows();
  sink.dispose();
  const archived = assertRows();
  archived[0].requests = 999;
  archived.length = 0;
  assertRows();
});

test("multiple reported runs share one connection; duplicate live attach returns the same sink", () => {
  const c = clock();
  const sources = new SourceStats(c.now);
  const resumed = sources.attach("resume");
  assert(resumed);
  assert.equal(sources.attach("resume"), resumed);

  for (let run = 0; run < 2; run++) {
    resumed.beginRun();
    resumed.startActivity();
    resumed.requestStart("m", "p");
    c.advance(10);
    finishRun(resumed, assistant({ output: 1 }));
  }
  assert.equal(sources.snapshot().connections, 1);
  assert.equal(model(sources.snapshot(), "m").requests, 2);
  assert(sources.attach("new-source"));
  assert.equal(sources.snapshot().connections, 2);
});

test("reconnecting a source key starts a new connection, not a new globally unique source", () => {
  const sources = new SourceStats(() => 0);
  const first = sources.attach("source");
  first.beginRun();
  first.startActivity();
  first.requestStart("m", "p");
  first.messageEnd(assistant({ output: 3, cost: 1 }));
  first.dispose(); // No endRun: only this observation stream is known to have closed.

  const second = sources.attach("source");
  assert.notEqual(second, first);
  assert.equal(sources.attach("source"), second);
  second.beginRun();
  second.startActivity();
  second.requestStart("m", "p");
  second.messageEnd(assistant({ output: 2, cost: 0, stopReason: "error" }));
  const current = sources.snapshot();
  assert.equal(current.connections, 2);
  assert.equal(current.attached, 1);
  assert.equal(current.activeRuns, 1);
  assert.equal(current.health, "error");
  assert.equal(current.partial, true);
  assert.equal(model(current, "m").outputTokens, 5);
  assert.equal(current.recentErrors[0].cleared, false);

  first.endRun("success");
  first.beginRun();
  first.messageEnd(assistant({ output: 100 }));
  first.dispose();
  assert.deepEqual(sources.snapshot(), current);
  second.endRun("success");
  assert.equal(sources.snapshot().activeRuns, 0);
  assert.equal(sources.snapshot().attached, 1);
  second.dispose();
  assert.equal(sources.snapshot().attached, 0);
});

test("disconnect archives exactly once and stale sink calls cannot resurrect or rebill", () => {
  const c = clock();
  let changes = 0;
  const sources = new SourceStats(c.now, () => {
    changes++;
  });
  const sink = sources.attach("source");
  assert(sink);
  sink.beginRun();
  sink.startActivity();
  sink.requestStart("m", "p");
  c.set(100);
  sink.messageEnd(assistant({ output: 5, cost: 1 }));
  sink.toolStart("id", "bash");
  c.set(130);
  sink.toolEnd("id", false);
  // A duplicate final message/tool result cannot bill model usage again.
  sink.messageEnd(assistant({ output: 500, cost: 500 }));
  sink.settleActivity();
  sink.endRun("success");

  sink.dispose();
  const archived = sources.snapshot();
  assert.equal(archived.attached, 0);
  assert.equal(model(archived, "m").outputTokens, 5);
  assert.equal(model(archived, "m").cost, 1);
  assert.equal(tool(archived, "bash").calls, 1);
  assert.deepEqual(sources.snapshot(), archived);

  sink.dispose();
  sink.beginRun();
  sink.startActivity();
  sink.requestStart("late", "p");
  c.set(1_000);
  sink.messageEnd(assistant({ model: "late", output: 99 }));
  sink.toolStart("late", "late-tool");
  sink.toolEnd("late", true);
  sink.endRun("error");
  assert.deepEqual(sources.snapshot(), archived);
  assert(changes > 0);
});

test("running and latest attached failure drive health, then beginRun and disconnection recover", () => {
  const c = clock();
  const sources = new SourceStats(c.now);
  assert.equal(sources.snapshot().health, "unknown");
  const sink = sources.attach("source");
  assert(sink);
  assert.equal(sources.snapshot().health, "idle");
  sink.beginRun();
  assert.equal(sources.snapshot().health, "busy");
  sink.startActivity();
  sink.requestStart("m", "p");
  c.set(10);
  sink.messageEnd(assistant({ stopReason: "error" }));
  assert.equal(sources.snapshot().health, "error");
  sink.endRun("error");
  assert.equal(sources.snapshot().health, "error");

  sink.beginRun();
  assert.equal(sources.snapshot().health, "busy", "a resumed run clears latest-failure health");
  sink.startActivity();
  c.set(20);
  finishRun(sink);
  assert.equal(sources.snapshot().health, "idle");

  sink.beginRun();
  sink.startActivity();
  sink.requestStart("unfinished", "p");
  c.set(30);
  sink.endRun("aborted");
  const aborted = sources.snapshot();
  assert.equal(aborted.activeRuns, 0);
  assert.equal(aborted.activeRequests, 0);
  assert.equal(model(aborted, "unfinished").outputTokens, undefined);
  assert.equal(aborted.partial, true);
  sink.dispose();
  assert.equal(
    sources.snapshot().health,
    "idle",
    "disconnected errors are counters, not sticky health",
  );
});

test("tool errors do not poison attached health or request token-by-token paints", () => {
  const c = clock();
  let changes = 0;
  const sources = new SourceStats(c.now, () => {
    changes++;
  });
  const sink = sources.attach("source");
  sink.beginRun();
  sink.startActivity();
  sink.requestStart("m", "p");
  const before = changes;
  for (let i = 0; i < 2000; i++) {
    c.advance(1);
    sink.delta("text_delta");
  }
  sink.messageEnd(assistant({ output: 20 }));
  for (const id of ["grep-exit-1", "permission-denied", "failed-build"]) {
    sink.toolStart(id, "bash");
    c.advance(10);
    sink.toolEnd(id, true);
    assert.equal(sources.snapshot().health, "busy", `${id} is not a failed Run`);
  }
  assert.equal(changes, before, "neither streaming nor tool failures request a health repaint");
  finishRun(sink);
  assert.equal(
    sources.snapshot().health,
    "idle",
    "an idle successful Run cannot hold the footer red",
  );
  assert.equal(sources.snapshot().tools[0].errors, 3);
  assert.equal(changes, before + 1);
  c.advance(1000);
  assert.equal(sources.snapshot().health, "idle");
  sink.dispose();
  assert.equal(sources.snapshot().tools[0].errors, 3, "disconnection preserves tool errors");
});

test("source errors use only the current request to fill missing response identity", () => {
  const sources = new SourceStats(() => 0);
  const sink = sources.attach("worker");
  sink.beginRun();
  sink.startActivity();
  const failure = { role: "assistant", stopReason: "error", errorMessage: "Request failed" };
  sink.requestStart("fast", "partner");
  sink.messageEnd(failure);
  sink.requestStart("alias", "other");
  sink.messageEnd({ ...failure, responseModel: "actual" });
  sink.messageEnd(failure);

  assert.deepEqual(
    sources.snapshot().recentErrors.map(({ provider, model }) => [provider, model]),
    [
      [undefined, undefined],
      ["other", "actual"],
      ["partner", "fast"],
    ],
  );
});

test("source failures name the source; a retry, a successful Run or clearing settled failures clears them", () => {
  const c = clock();
  const sources = new SourceStats(c.now);
  const a = sources.attach("a7");
  const b = sources.attach("b2");
  a.beginRun();
  a.startActivity();
  a.requestStart("m", "p");
  c.set(10);
  a.messageEnd(
    assistant({ stopReason: "error", responseModel: "actual", errorMessage: "429 rate\nlimited" }),
  );
  let snapshot = sources.snapshot();
  assert.equal(snapshot.health, "error");
  assert.deepEqual(snapshot.recentErrors, [
    {
      ageMs: 0,
      sourceId: "a7",
      provider: "p",
      model: "actual",
      message: "429 rate limited",
      cleared: false,
    },
  ]);
  a.requestStart("m", "p");
  c.set(20);
  a.messageEnd(assistant());
  assert.equal(sources.snapshot().health, "busy", "the source retry recovered");
  a.settleActivity();
  a.endRun("success");

  // A Run can fail with no provider error, and its source may never be resumed.
  b.beginRun();
  c.set(30);
  b.endRun("error");
  snapshot = sources.snapshot();
  assert.equal(snapshot.health, "error");
  assert.deepEqual(
    snapshot.recentErrors.map(({ sourceId, message, cleared }) => [sourceId, message, cleared]),
    [
      ["b2", "Run failed without a provider error", false],
      ["a7", "429 rate limited", true],
    ],
  );

  a.beginRun();
  a.startActivity();
  a.requestStart("m", "p");
  c.set(40);
  a.messageEnd(assistant({ stopReason: "error" }));
  sources.clearSettledFailures();
  snapshot = sources.snapshot();
  assert.equal(snapshot.health, "error", "a running source's failure is not eligible for clearing");
  assert.equal(
    snapshot.recentErrors.find(({ sourceId }) => sourceId === "b2").cleared,
    true,
    "the idle source that was never resumed no longer holds the indicator red",
  );
  a.settleActivity();
  a.endRun("error");
  assert.equal(
    sources.snapshot().recentErrors.filter(({ sourceId, cleared }) => sourceId === "a7" && !cleared)
      .length,
    1,
    "a failed response and its failed Run are one failure",
  );
  a.dispose();
  snapshot = sources.snapshot();
  assert.equal(snapshot.health, "idle");
  assert(
    snapshot.recentErrors.every(({ cleared }) => cleared),
    "disconnected failures remain as cleared history",
  );
});

test("a rejected Run is deliberate failure evidence without invented model work", () => {
  const sources = new SourceStats(() => 0);
  const sink = sources.attach("rejected-at-port-admission");
  sink.beginRun();
  sink.endRun("error");
  const failed = sources.snapshot();
  assert.equal(failed.health, "error");
  assert.equal(failed.busyMs, 0);
  assert.equal(failed.llmMs, 0);
  assert.equal(failed.models.length, 0);
  assert.equal(failed.tools.length, 0);
  assert.equal(failed.partial, true);
  sink.beginRun();
  assert.equal(sources.snapshot().health, "busy");
  sink.endRun("success");
  assert.equal(sources.snapshot().health, "idle");
});

test("store disposal freezes totals and makes every attached sink inert", () => {
  const c = clock();
  const sources = new SourceStats(c.now);
  const sink = sources.attach("source");
  assert(sink);
  sink.beginRun();
  sink.startActivity();
  sink.requestStart("m", "p");
  c.set(25);
  sink.messageEnd(assistant({ output: 2 }));
  sources.dispose();
  const frozen = sources.snapshot();
  assert.equal(frozen.attached, 0);
  assert.equal(frozen.activeRuns, 0);
  assert.equal(frozen.partial, true, "disposing a running source is conservative");
  assert.equal(model(frozen, "m").outputTokens, 2);
  sink.messageEnd(assistant({ output: 200 }));
  sink.endRun("success");
  sink.dispose();
  assert.equal(sources.attach("after-disposal"), undefined);
  sources.dispose();
  assert.deepEqual(sources.snapshot(), frozen);
});

test("refused connections do not inflate counts and archived aggregates remain bounded", () => {
  const capped = new SourceStats(() => 0);
  const sinks = [];
  for (let index = 0; index < 32; index++) sinks.push(capped.attach(`attached-${index}`));
  assert(sinks.every(Boolean));
  assert.equal(capped.attach("overflow-attached"), undefined);
  assert.equal(capped.attach("overflow-attached"), undefined);
  assert.equal(capped.snapshot().connections, 32);
  assert.equal(capped.snapshot().attached, 32);
  assert.equal(capped.snapshot().partial, true);
  assert.equal(capped.attach(""), undefined);
  assert.equal(capped.snapshot().connections, 32, "invalid keys are not connections");
  for (const sink of sinks) sink.dispose();
  const retry = capped.attach("overflow-attached");
  assert(retry);
  assert.equal(capped.snapshot().connections, 33, "only the successful retry counts");
  retry.dispose();

  const c = clock();
  const sources = new SourceStats(c.now);
  for (let index = 0; index < 200; index++) {
    const sink = sources.attach(`source-${index}`);
    assert(sink);
    sink.beginRun();
    sink.startActivity();
    sink.requestStart(`model-${index}`, `provider-${index}`);
    c.advance(1);
    sink.messageEnd(
      assistant({
        provider: `provider-${index}`,
        model: `model-${index}`,
        output: 1,
        cost: 1,
      }),
    );
    sink.toolStart(`id-${index}`, `tool-${index}`);
    c.advance(1);
    sink.toolEnd(`id-${index}`, false);
    finishRun(sink);
    sink.dispose();
  }
  const snapshot = sources.snapshot();
  assert.equal(snapshot.connections, 200);
  assert.equal(snapshot.attached, 0);
  assert.equal(snapshot.models.length, 32);
  assert.equal(snapshot.tools.length, 32);
  assert(model(snapshot, "(other)"));
  assert(tool(snapshot, "(other)"));
  assert.equal(
    snapshot.models.reduce((sum, row) => sum + row.requests, 0),
    200,
  );
  assert.equal(
    snapshot.tools.reduce((sum, row) => sum + row.calls, 0),
    200,
  );
  assert.equal(
    snapshot.models.reduce((sum, row) => sum + (row.outputTokens ?? 0), 0),
    200,
  );
  assert.equal(
    snapshot.models.reduce((sum, row) => sum + (row.cost ?? 0), 0),
    200,
  );
  assert.equal(snapshot.partial, true);
});
