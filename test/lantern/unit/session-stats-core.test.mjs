// Pure session-stat regressions against the repository's pinned Pi/Jiti toolchain.
// No model, network, wall-clock timer, transcript, or session file is involved.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";

const root = resolve(import.meta.dirname, "../../..");
const require = createRequire(join(root, "package.json"));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, {
  alias: {
    "@earendil-works/pi-coding-agent": join(
      root,
      "node_modules/@earendil-works/pi-coding-agent/dist/index.js",
    ),
  },
});
const { SessionStats, bindStatsEvents } = await jiti.import(
  join(root, "packages/lantern/session-stats.ts"),
);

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

function usage(output, cost = 0) {
  return {
    input: 0,
    output,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: output,
    cost: { input: 0, output: cost, cacheRead: 0, cacheWrite: 0, total: cost },
  };
}

function assistant({
  provider = "provider",
  model = "requested",
  responseModel,
  api = "api",
  thinkingLevel,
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
    api,
    ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    ...(responseModel ? { responseModel } : {}),
    ...(errorMessage !== undefined ? { errorMessage } : {}),
    ...(withUsage ? { usage: usage(output, cost) } : {}),
    stopReason,
    // Content is deliberately ignored by the collector.
    content: [{ type: "text", text: "SECRET_TRANSCRIPT_FIXTURE" }],
  };
}

function started(initial = 0, onSuccessfulRequest) {
  const c = clock(initial);
  const stats = new SessionStats(c.now, onSuccessfulRequest);
  stats.startActivity();
  return { c, stats };
}

const model = (snapshot, name) => snapshot.models.find((row) => row.model === name);
const tool = (snapshot, name) => snapshot.tools.find((row) => row.tool === name);

test("unknown health becomes busy then evidenced idle; busy is a foreground union", () => {
  const c = clock(100);
  const stats = new SessionStats(c.now);
  assert.deepEqual(stats.snapshot(), {
    elapsedMs: 0,
    busyMs: 0,
    idleMs: 0,
    llmMs: 0,
    toolMs: 0,
    approvalMs: 0,
    activeRequests: 0,
    activeTools: 0,
    pendingApprovals: 0,
    health: "unknown",
    observedActivity: false,
    partial: false,
    models: [],
    tools: [],
    recentErrors: [],
  });
  c.set(110);
  stats.startActivity();
  c.set(150);
  stats.startActivity(); // duplicate lifecycle notification does not double-count
  c.set(180);
  stats.settleActivity();
  c.set(200);
  const first = stats.snapshot();
  assert.equal(first.busyMs, 70);
  assert.equal(first.idleMs, 30);
  assert.equal(first.health, "idle");
  assert.equal(first.observedActivity, true);
  assert.equal(first.lastActivityMs, 20);

  c.set(220);
  stats.startActivity();
  c.set(250);
  const live = stats.snapshot();
  assert.equal(live.busyMs, 100);
  assert.equal(live.idleMs, 50);
  assert.equal(live.health, "busy");
});

test("parallel tools are cumulative rather than a wall-time partition", () => {
  const { c, stats } = started();
  c.set(10);
  stats.toolStart("private-tool-id-a", "bash");
  c.set(20);
  stats.toolStart("private-tool-id-b", "read");
  c.set(40);
  stats.toolEnd("private-tool-id-a", false, 30);
  c.set(60);
  stats.toolEnd("private-tool-id-b", true, 40);
  c.set(70);
  stats.settleActivity();
  const snapshot = stats.snapshot();
  assert.equal(snapshot.elapsedMs, 70);
  assert.equal(snapshot.busyMs, 70);
  assert.equal(snapshot.toolMs, 70, "30ms + 40ms is cumulative despite overlap");
  assert.deepEqual(tool(snapshot, "bash"), {
    tool: "bash",
    calls: 1,
    errors: 0,
    timedCalls: 1,
    totalMs: 30,
    maxMs: 30,
    partial: false,
  });
  assert.deepEqual(tool(snapshot, "read"), {
    tool: "read",
    calls: 1,
    errors: 1,
    timedCalls: 1,
    totalMs: 40,
    maxMs: 40,
    partial: false,
  });
  assert.equal(snapshot.health, "idle", "tool failure counts do not poison settled health");
});

test("overlapping tool IDs withhold ambiguous outcomes until drained; sequential reuse still works", () => {
  const { stats } = started();
  stats.toolStart("shared", "read");
  stats.toolStart("shared", "write");
  assert.equal(stats.snapshot().activeTools, 2);
  stats.toolEnd("shared", true, 42);
  stats.toolStart("distinct", "bash");
  const pending = stats.snapshot();
  assert.equal(pending.activeTools, 2);
  assert.equal(pending.longestActiveToolMs, undefined);
  assert.deepEqual(pending.tools, []);
  stats.toolStart("shared", "edit");
  stats.toolEnd("shared", false, 100);
  stats.toolEnd("shared", true, 7);
  stats.toolEnd("distinct", false, 3);
  const drained = stats.snapshot();
  assert.equal(drained.activeTools, 0);
  assert.equal(drained.toolTrackingPartial, true);
  assert.equal(drained.partial, true);
  assert.equal(drained.toolMs, 3);
  assert.deepEqual(
    drained.tools.map(({ tool, calls, errors }) => [tool, calls, errors]),
    [["bash", 1, 0]],
  );
  for (const [name, failed, ms] of [
    ["write", true, 8],
    ["read", false, 13],
  ]) {
    stats.toolStart("shared", name);
    stats.toolEnd("shared", failed, ms);
    const row = tool(stats.snapshot(), name);
    assert.equal(row.calls, 1);
    assert.equal(row.errors, Number(failed));
    assert.equal(row.totalMs, ms);
    assert.equal(row.partial, false);
  }
});

test("collisions at the active-ID cap and lost starts cannot lend an end to another call", () => {
  const { stats } = started();
  for (let i = 0; i < 128; i++) stats.toolStart(`id-${i}`, "read");
  stats.toolStart("id-0", "write");
  stats.toolStart("dropped", "edit");
  stats.toolEnd("id-0", true, 42);
  stats.toolEnd("id-1", false, 3);
  stats.toolStart("dropped", "write");
  stats.toolEnd("dropped", true, 9);
  stats.settleActivity();
  const snap = stats.snapshot();
  assert.equal(snap.activeTools, 0);
  assert.equal(snap.toolTrackingPartial, true);
  assert.deepEqual(
    snap.tools.map(({ tool, calls, errors }) => [tool, calls, errors]),
    [["read", 127, 0]],
  );
  assert.equal(snap.toolMs, 3);
  stats.startActivity();
  stats.toolStart("id-0", "write");
  stats.toolEnd("id-0", false, 11);
  assert.equal(tool(stats.snapshot(), "write").totalMs, 11);
});

test("ordinary tool failures remain counters, not a fatal session health state", () => {
  const { c, stats } = started();
  for (const [id, name] of [
    ["grep-exit-1", "bash"],
    ["permission-denied", "read"],
    ["fixed-build", "bash"],
  ]) {
    stats.toolStart(id, name);
    c.advance(10);
    stats.toolEnd(id, true);
    assert.equal(stats.snapshot().health, "busy", `${id} must not turn the footer red`);
  }
  stats.toolStart("build-retry", "bash");
  c.advance(10);
  stats.toolEnd("build-retry", false);
  stats.settleActivity();
  assert.equal(stats.snapshot().health, "idle");
  assert.equal(tool(stats.snapshot(), "bash").errors, 2);
  assert.equal(tool(stats.snapshot(), "read").errors, 1);
});

test("running tools stay out of execution totals; the oldest call's age is separate", () => {
  const { c, stats } = started();
  c.set(5);
  stats.toolStart("done", "bash");
  c.set(8);
  stats.toolEnd("done", false, 2);
  c.set(10);
  stats.toolStart("a", "bash");
  c.set(20);
  stats.toolStart("b", "bash");
  c.set(50);
  const one = stats.snapshot();
  assert.equal(one.activeTools, 2);
  assert.equal(one.longestActiveToolMs, 40, "age since the call began, permission gate included");
  assert.equal(one.toolMs, 2, "a running call, perhaps awaiting approval, adds no tool time");
  assert.deepEqual(tool(one, "bash"), {
    tool: "bash",
    calls: 1,
    errors: 0,
    timedCalls: 1,
    totalMs: 2,
    maxMs: 2,
    partial: false,
  });
  assert.equal(one.partial, true);
  assert.deepEqual(stats.snapshot(), one, "snapshot is an idempotent read at a fixed clock");
  c.set(60);
  stats.toolEnd("a", false, 30);
  stats.toolEnd("b", true, 0);
  const two = stats.snapshot();
  assert.equal(two.toolMs, 32);
  assert.equal(two.longestActiveToolMs, undefined);
  assert.deepEqual(tool(two, "bash"), {
    tool: "bash",
    calls: 3,
    errors: 1,
    timedCalls: 3,
    totalMs: 32,
    maxMs: 30,
    partial: false,
  });
});

test("reported execution time is the only tool time; a missing or invalid one adds none", () => {
  const { c, stats } = started();
  c.set(10);
  stats.toolStart("approved", "bash");
  c.set(40);
  stats.toolEnd("approved", false, 12);
  c.set(50);
  stats.toolStart("denied", "bash");
  c.set(80);
  stats.toolEnd("denied", true, 0);
  c.set(90);
  stats.toolStart("unreported", "read");
  c.set(95);
  stats.toolEnd("unreported", false);
  c.set(100);
  stats.toolStart("invalid", "read");
  c.set(104);
  stats.toolEnd("invalid", false, -1);
  stats.settleActivity();
  const snapshot = stats.snapshot();
  assert.equal(snapshot.toolMs, 12);
  assert.deepEqual(tool(snapshot, "bash"), {
    tool: "bash",
    calls: 2,
    errors: 1,
    timedCalls: 2,
    totalMs: 12,
    maxMs: 12,
    partial: false,
  });
  assert.deepEqual(tool(snapshot, "read"), {
    tool: "read",
    calls: 2,
    errors: 0,
    timedCalls: 0,
    totalMs: 0,
    maxMs: 0,
    partial: true,
  });
  assert.equal(snapshot.partial, true);
});

test("overlapping approvals accrue union time and waiting takes precedence over provider errors", () => {
  const { c, stats } = started();
  c.set(5);
  stats.requestStart("m", "p");
  c.set(8);
  stats.messageEnd(assistant({ provider: "p", model: "m", stopReason: "error" }));
  c.set(10);
  stats.approvalStart("private-approval-a");
  c.set(20);
  stats.approvalStart("private-approval-b");
  c.set(30);
  stats.toolStart("tool", "bash");
  c.set(35);
  stats.toolEnd("tool", true);
  assert.equal(stats.snapshot().health, "waiting");
  c.set(40);
  stats.approvalEnd("private-approval-a");
  assert.equal(stats.snapshot().pendingApprovals, 1);
  c.set(50);
  stats.approvalEnd("private-approval-b");
  const snapshot = stats.snapshot();
  assert.equal(snapshot.approvalMs, 40);
  assert.equal(snapshot.pendingApprovals, 0);
  assert.equal(snapshot.health, "error");
});

test("only a distinct 129th approval loses coverage, without inventing wait time", () => {
  const { c, stats } = started();
  c.set(10);
  for (let i = 0; i < 128; i++) stats.approvalStart(`ask-${i}`);
  stats.approvalStart("ask-0");
  assert.equal(stats.snapshot().partial, false);
  stats.approvalStart("extra");
  c.set(30);
  for (let i = 0; i < 128; i++) stats.approvalEnd(`ask-${i}`);
  c.set(100);
  const snapshot = stats.snapshot();
  assert.equal(snapshot.partial, true);
  assert.equal(snapshot.approvalMs, 20);
  assert.equal(snapshot.pendingApprovals, 0);
  assert.equal(snapshot.health, "busy");
});

test("first effective output ignores starts and empty deltas; first text is separate", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("alias", "router");
  c.set(15);
  stats.delta("text_start", "not-an-effective-kind");
  c.set(20);
  stats.delta("thinking_delta", "");
  c.set(25);
  stats.delta("thinking_delta", "reasoning");
  c.set(30);
  stats.delta("text_delta", "");
  c.set(35);
  stats.delta("text_delta", "answer");
  c.set(60);
  stats.messageEnd(assistant({ provider: "router", model: "alias", output: 6 }));
  const snapshot = stats.snapshot();
  assert.equal(snapshot.lastTtftMs, 15);
  assert.equal(snapshot.lastTextMs, 25);
  assert.equal(model(snapshot, "alias").ttftMs, 15);
  assert.equal(model(snapshot, "alias").ttftSamples, 1);
});

test("tool-call output is effective output while provider message_start is not request start", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("m", "p");
  c.set(14);
  stats.delta("start", "start");
  c.set(17);
  stats.delta("toolcall_start", "{");
  c.set(20);
  stats.delta("toolcall_delta", '{"x":1}');
  c.set(30);
  stats.messageEnd(assistant({ provider: "p", model: "m", output: 1 }));
  const snapshot = stats.snapshot();
  assert.equal(snapshot.lastTtftMs, 10);
  assert.equal(snapshot.lastTextMs, undefined);
});

test("actual response model and provider own usage instead of the requested alias", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("auto", "router");
  c.set(110);
  stats.delta("text_delta", "x");
  c.set(210);
  stats.messageEnd(
    assistant({
      provider: "actual-provider",
      model: "auto",
      responseModel: "actual-model",
      output: 20,
      cost: 0.25,
    }),
  );
  const snapshot = stats.snapshot();
  assert.equal(model(snapshot, "auto"), undefined);
  assert.deepEqual(model(snapshot, "actual-model"), {
    provider: "actual-provider",
    model: "actual-model",
    requests: 1,
    errors: 0,
    outputTokens: 20,
    cost: 0.25,
    llmMs: 200,
    ttftMs: 100,
    ttftSamples: 1,
    timedOutputTokens: 20,
    timedOutputMs: 200,
    tpsSamples: 1,
    tps: 100,
    partial: false,
  });
  assert.equal(snapshot.lastTps, 100);
});

test("missing provider usage remains unknown while explicit zero remains zero", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("missing", "p");
  c.set(20);
  stats.messageEnd(assistant({ provider: "p", model: "missing", withUsage: false }));
  c.set(30);
  stats.requestStart("zero", "p");
  c.set(40);
  stats.messageEnd(assistant({ provider: "p", model: "zero", output: 0, cost: 0 }));
  const snapshot = stats.snapshot();
  const missing = model(snapshot, "missing");
  assert.equal(missing.outputTokens, undefined);
  assert.equal(missing.cost, undefined);
  assert.equal(missing.tps, undefined);
  assert.equal(missing.partial, true);
  const zero = model(snapshot, "zero");
  assert.equal(zero.outputTokens, 0);
  assert.equal(zero.cost, 0);
  assert.equal(zero.tps, 0);
  assert.equal(zero.partial, false);
});

test("TPS is a weighted reported-token rate, never an average of request ratios", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("m", "p");
  c.set(110);
  stats.messageEnd(assistant({ provider: "p", model: "m", output: 10 })); // 100 tok/s
  c.set(200);
  stats.requestStart("m", "p");
  c.set(1_100);
  stats.messageEnd(assistant({ provider: "p", model: "m", output: 10 })); // 11.11 tok/s
  const row = model(stats.snapshot(), "m");
  assert.equal(row.outputTokens, 20);
  assert.equal(row.llmMs, 1_000);
  assert.equal(row.tpsSamples, 2);
  assert.equal(row.tps, 20, "20 tokens / 1.0 corresponding seconds");
  assert(Math.abs(stats.snapshot().lastTps - 10 / 0.9) < 1e-12);
});

test("TTFT means only observed samples, not zero-filled silent responses", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("m", "p");
  c.set(60);
  stats.delta("text_delta", "first");
  c.set(100);
  stats.messageEnd(assistant({ provider: "p", model: "m", output: 1 }));
  c.set(110);
  stats.requestStart("m", "p");
  c.set(200);
  stats.messageEnd(assistant({ provider: "p", model: "m", output: 0 }));
  const row = model(stats.snapshot(), "m");
  assert.equal(row.ttftSamples, 1);
  assert.equal(row.ttftMs, 50);
  assert.equal(stats.snapshot().lastTtftMs, undefined);
});

test("a failed attempt stays counted and partial; a later success clears its red health", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("m", "p");
  c.set(30);
  stats.messageEnd(
    assistant({
      provider: "p",
      model: "m",
      output: 0,
      stopReason: "error",
      errorMessage: '529\n{"type":"overloaded_error"}\x1b[31m',
    }),
  );
  let snapshot = stats.snapshot();
  assert.equal(snapshot.health, "error", "the failure is visible while the SDK backs off");
  assert.equal(stats.lastResponseSucceeded, false);
  assert.deepEqual(
    snapshot.recentErrors,
    [
      {
        ageMs: 0,
        provider: "p",
        model: "m",
        message: '529 {"type":"overloaded_error"}',
        cleared: false,
      },
    ],
    "one line, no control sequences",
  );

  c.set(40);
  stats.requestStart("m", "p");
  c.set(70);
  stats.messageEnd(assistant({ provider: "p", model: "m", output: 3 }));
  assert.equal(stats.health, "busy", "the SDK auto-retry succeeded, so nothing is still failing");
  assert.equal(stats.lastResponseSucceeded, true);
  c.set(80);
  stats.settleActivity();
  snapshot = stats.snapshot();
  assert.equal(snapshot.health, "idle");
  assert.equal(model(snapshot, "m").requests, 2);
  assert.equal(model(snapshot, "m").errors, 1, "the counter keeps the failed attempt");
  assert.equal(model(snapshot, "m").partial, true);
  assert.deepEqual(
    snapshot.recentErrors.map(({ ageMs, cleared }) => [ageMs, cleared]),
    [[50, true]],
    "the history keeps it, cleared",
  );
});

test("a run that ends failed stays red until the next run; aborts and tools neither clear nor latch", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("m", "p");
  c.set(20);
  stats.messageEnd(assistant({ provider: "p", model: "m", stopReason: "error" }));
  stats.toolStart("t", "bash");
  stats.toolEnd("t", false);
  c.set(30);
  stats.requestStart("m", "p");
  c.set(40);
  stats.messageEnd(assistant({ provider: "p", model: "m", stopReason: "aborted" }));
  c.set(50);
  stats.settleActivity();
  let snapshot = stats.snapshot();
  assert.equal(
    snapshot.health,
    "error",
    "neither a successful tool nor an abort is a success after the failure",
  );
  assert.equal(stats.lastResponseSucceeded, false);
  assert.equal(snapshot.recentErrors[0].message, undefined, "no reported text is not invented");

  c.set(60);
  stats.startActivity();
  snapshot = stats.snapshot();
  assert.equal(snapshot.health, "busy", "the next foreground run starts from a clean slate");
  assert.equal(snapshot.recentErrors[0].cleared, true);
});

test("a run succeeds only by ending on an answer, not on an earlier successful toolUse", () => {
  const ended = (steps) => {
    const { c, stats } = started();
    c.set(10);
    stats.requestStart("m", "p");
    c.set(20);
    stats.messageEnd(assistant({ provider: "p", model: "m", stopReason: "toolUse" }));
    steps(stats, c);
    c.set(90);
    stats.settleActivity();
    return stats;
  };
  const answered = ended((stats, c) => {
    c.set(30);
    stats.toolStart("t", "agent_wait");
    stats.toolEnd("t", false);
    c.set(40);
    stats.requestStart("m", "p");
    c.set(50);
    stats.messageEnd(assistant({ provider: "p", model: "m" }));
  });
  assert.equal(answered.lastRunSucceeded, true);
  for (const [why, steps] of [
    [
      "aborted while a tool ran",
      (stats, c) => {
        c.set(30);
        stats.toolStart("t", "agent_wait");
      },
    ],
    [
      "aborted between turns: the SDK reports it outside any request",
      (stats, c) => {
        c.set(30);
        stats.toolStart("t", "agent_wait");
        stats.toolEnd("t", true);
        stats.messageEnd(assistant({ provider: "p", model: "m", stopReason: "aborted" }));
      },
    ],
    [
      "aborted in the next request",
      (stats, c) => {
        c.set(30);
        stats.toolStart("t", "agent_wait");
        stats.toolEnd("t", true);
        c.set(40);
        stats.requestStart("m", "p");
        c.set(50);
        stats.messageEnd(assistant({ provider: "p", model: "m", stopReason: "aborted" }));
      },
    ],
    [
      "ended without another turn",
      (stats, c) => {
        c.set(30);
        stats.toolStart("t", "agent_wait");
        stats.toolEnd("t", false);
      },
    ],
    [
      "the next request never ended",
      (stats, c) => {
        c.set(40);
        stats.requestStart("m", "p");
      },
    ],
  ]) {
    assert.equal(ended(steps).lastRunSucceeded, false, why);
  }
  assert.equal(
    ended((stats, c) => {
      c.set(30);
      stats.toolStart("t", "agent_wait");
    }).lastResponseSucceeded,
    true,
    "the latest response did succeed, which is why it is no evidence for the run",
  );
  const { stats } = started();
  assert.equal(stats.lastRunSucceeded, false, "a run that has not settled has not succeeded");
});

test("a run that throws between turns is red and listed; an abort there only ends the run", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("m", "p");
  c.set(20);
  stats.messageEnd(assistant({ provider: "p", model: "m", stopReason: "toolUse", output: 1 }));
  c.set(30);
  stats.messageEnd(
    assistant({
      provider: "p",
      model: "m",
      stopReason: "error",
      errorMessage: "compaction failed:\n\x1b[31mcontext too large\x1b[0m",
    }),
  );
  assert.equal(stats.health, "error");
  c.set(40);
  stats.settleActivity();
  let snapshot = stats.snapshot();
  assert.equal(snapshot.health, "error", "it stays red after the run settles");
  assert.equal(stats.lastRunSucceeded, false);
  assert.deepEqual(snapshot.recentErrors, [
    {
      ageMs: 10,
      provider: "p",
      model: "m",
      message: "compaction failed: context too large",
      cleared: false,
    },
  ]);
  assert.equal(model(snapshot, "m").requests, 1, "no request was made, so no model counters");
  assert.equal(model(snapshot, "m").errors, 0);

  c.set(50);
  stats.startActivity();
  c.set(60);
  stats.messageEnd(
    assistant({ provider: "p", model: "m", stopReason: "aborted", errorMessage: "aborted" }),
  );
  c.set(70);
  stats.settleActivity();
  snapshot = stats.snapshot();
  assert.equal(snapshot.health, "idle", "an abort is no failure");
  assert.equal(snapshot.recentErrors.length, 1);
  assert.equal(snapshot.recentErrors[0].cleared, true);

  const idle = new SessionStats(clock(0).now);
  idle.messageEnd(assistant({ stopReason: "error" }));
  assert.equal(idle.health, "unknown", "outside a run nothing is observed");
});

test("recent errors are bounded, newest first, with long provider text cut to one bounded line", () => {
  const { c, stats } = started();
  for (let index = 0; index < 8; index++) {
    c.set(index * 10);
    stats.requestStart(`m${index}`, "p");
    stats.messageEnd(
      assistant({
        provider: "p",
        model: `m${index}`,
        stopReason: "error",
        errorMessage: "x".repeat(1000),
      }),
    );
  }
  const { recentErrors } = stats.snapshot();
  assert.deepEqual(
    recentErrors.map(({ model }) => model),
    ["m7", "m6", "m5", "m4", "m3"],
  );
  assert.equal(Array.from(recentErrors[0].message).length, 240);
  assert(recentErrors[0].message.endsWith("…"));
});

test("aborted and superseded requests are retained as incomplete observations", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("first", "p");
  c.set(20);
  stats.requestStart("second", "p"); // no request id: close the observed first attempt conservatively
  c.set(30);
  stats.messageEnd(assistant({ provider: "p", model: "second", output: 0, stopReason: "aborted" }));
  const snapshot = stats.snapshot();
  assert.equal(model(snapshot, "first").requests, 1);
  assert.equal(model(snapshot, "first").partial, true);
  assert.equal(model(snapshot, "second").partial, true);
  assert.equal(snapshot.partial, true);
});

test("unsettled work is live and settlement closes it conservatively", () => {
  const { c, stats } = started();
  c.set(10);
  stats.requestStart("m", "p");
  c.set(20);
  stats.toolStart("id", "bash");
  c.set(30);
  stats.approvalStart("approval");
  c.set(50);
  let snapshot = stats.snapshot();
  assert.equal(snapshot.activeRequests, 1);
  assert.equal(snapshot.activeTools, 1);
  assert.equal(snapshot.pendingApprovals, 1);
  assert.equal(snapshot.llmMs, 40);
  assert.equal(snapshot.toolMs, 0);
  assert.equal(snapshot.longestActiveToolMs, 30);
  assert.equal(snapshot.approvalMs, 20);
  assert.equal(snapshot.partial, true);

  stats.settleActivity();
  snapshot = stats.snapshot();
  assert.equal(snapshot.activeRequests, 0);
  assert.equal(snapshot.activeTools, 0);
  assert.equal(snapshot.pendingApprovals, 1, "agent settlement does not settle a parent UI prompt");
  assert.equal(snapshot.health, "waiting");
  assert.equal(model(snapshot, "m").partial, true);
  assert.deepEqual(
    tool(snapshot, "bash"),
    {
      tool: "bash",
      calls: 1,
      errors: 0,
      timedCalls: 0,
      totalMs: 0,
      maxMs: 0,
      partial: true,
    },
    "a call cut short has no known execution time",
  );
  assert.equal(snapshot.longestActiveToolMs, undefined);
  c.set(60);
  stats.approvalEnd("approval");
  assert.equal(stats.snapshot().approvalMs, 30);
});

test("monotonic clamping survives backwards, non-finite, and throwing clock samples", () => {
  let value = 100;
  const stats = new SessionStats(() => {
    if (value === "throw") throw new Error("clock fixture");
    return value;
  });
  stats.startActivity();
  value = 150;
  assert.equal(stats.snapshot().busyMs, 50);
  value = 120;
  assert.equal(stats.snapshot().busyMs, 50);
  value = Number.POSITIVE_INFINITY;
  assert.equal(stats.snapshot().busyMs, 50);
  value = "throw";
  assert.equal(stats.snapshot().busyMs, 50);
  value = 250;
  stats.settleActivity();
  assert.equal(stats.snapshot().busyMs, 150);
});

test("successful throughput keeps exact requested identity, not the panel response alias", () => {
  const samples = [];
  const { c, stats } = started(0, (sample) => samples.push(sample));
  const requested = `requested-${"x".repeat(200)}`;
  for (const stopReason of ["stop", "length", "toolUse"]) {
    c.advance(10);
    stats.requestStart(requested, "provider", { api: "api", thinkingLevel: "high" });
    c.advance(100);
    const response = assistant({
      model: requested,
      responseModel: "response-alias",
      thinkingLevel: "high",
      output: 20,
      stopReason,
    });
    stats.messageEnd(response);
    stats.messageEnd(response);
  }
  assert.deepEqual(
    samples,
    Array(3).fill({
      provider: "provider",
      model: requested,
      api: "api",
      thinkingLevel: "high",
      outputTokens: 20,
      elapsedMs: 100,
    }),
  );
  const snapshot = stats.snapshot();
  assert.equal(model(snapshot, "response-alias").requests, 3);
  assert.equal(model(snapshot, "response-alias").tps, 200);
  assert(!JSON.stringify(samples).includes("SECRET_TRANSCRIPT_FIXTURE"));

  c.advance(10);
  stats.requestStart(requested, "provider", { api: "api" });
  c.advance(100);
  stats.messageEnd(assistant({ model: requested, output: 2 }));
  assert.equal(samples[3].thinkingLevel, undefined);
  assert.equal(samples[3].model, requested);
});

test("success metadata must bind requested provider, model, API and thinking exactly", () => {
  for (const [name, requested, response] of [
    ["provider", {}, { provider: "other" }],
    ["model", {}, { model: "other", responseModel: "requested" }],
    ["API", {}, { api: "other-api" }],
    ["missing API", {}, { api: undefined }],
    ["thinking", {}, { thinkingLevel: "low" }],
    ["missing thinking", {}, { thinkingLevel: undefined }],
    ["unrequested thinking", { thinkingLevel: undefined }, { thinkingLevel: "high" }],
    ["virtual selection", { api: "pi-virtual" }, { api: "pi-virtual" }],
    ["missing requested API", { api: undefined }, {}],
    ["invalid requested thinking", { thinkingLevel: 2 }, {}],
  ]) {
    const samples = [];
    const { c, stats } = started(0, (sample) => samples.push(sample));
    stats.requestStart("requested", "provider", {
      api: "api",
      thinkingLevel: "high",
      ...requested,
    });
    c.advance(100);
    stats.messageEnd({ ...assistant({ output: 10, thinkingLevel: "high" }), ...response });
    assert.deepEqual(samples, [], name);
    assert.equal(stats.snapshot().models[0].requests, 1, `${name}: panel still counts`);
  }
});

test("reuse requires successful positive reported output, but does not require cost", () => {
  const poison = () => {
    throw new Error("malformed usage");
  };
  for (const [name, response] of [
    ["failed", assistant({ stopReason: "error", output: 5 })],
    ["aborted", assistant({ stopReason: "aborted", output: 5 })],
    ["pending", assistant({ stopReason: "pending", output: 5 })],
    ["unknown stop", assistant({ stopReason: "unknown", output: 5 })],
    ["missing stop", { ...assistant({ output: 5 }), stopReason: undefined }],
    ["missing usage", assistant({ withUsage: false })],
    ["missing output", { ...assistant(), usage: { cost: { total: 0 } } }],
    ...[0, -1, NaN, Infinity, "5", null].map((output) => [
      `invalid/zero output ${output}`,
      assistant({ output }),
    ]),
    [
      "malformed",
      {
        ...assistant({ output: 5 }),
        get usage() {
          return poison();
        },
      },
    ],
  ]) {
    const samples = [];
    const { c, stats } = started(0, (sample) => samples.push(sample));
    stats.requestStart("requested", "provider", { api: "api" });
    c.advance(100);
    assert.doesNotThrow(() => stats.messageEnd(response), name);
    assert.deepEqual(samples, [], name);
    assert.equal(stats.snapshot().models[0].requests, 1, `${name}: panel still counts`);
  }
  const samples = [];
  const { c, stats } = started(0, (sample) => samples.push(sample));
  stats.requestStart("requested", "provider", { api: "api" });
  c.advance(100);
  stats.messageEnd({ ...assistant({ output: 5 }), usage: { output: 5 } });
  assert.equal(samples.length, 1, "missing cost is not missing throughput");
  assert.equal(samples[0].outputTokens, 5);
  assert.equal(stats.snapshot().models[0].partial, true, "panel cost semantics stay unchanged");
});

test("unfinished, superseded, malformed and zero-duration requests never publish reuse", () => {
  const samples = [];
  const { c, stats } = started(0, (sample) => samples.push(sample));
  stats.requestStart("requested", "provider", { api: "api" });
  c.advance(10);
  stats.snapshot();
  assert.deepEqual(samples, [], "a live snapshot never publishes");
  stats.requestStart("requested", "provider", { api: "api" });
  c.advance(10);
  stats.settleActivity();
  stats.messageEnd(assistant({ output: 5 }));
  assert.deepEqual(samples, [], "settlement and supersession are forced partial");
  stats.startActivity();
  stats.requestStart("requested", "provider", { api: "api" });
  stats.messageEnd(assistant({ output: 5 }));
  assert.deepEqual(samples, [], "zero request duration");
  stats.requestStart("requested", "provider", { api: "api" });
  stats.messageEnd({
    get role() {
      throw new Error("bad role");
    },
  });
  c.advance(10);
  stats.messageEnd(assistant({ output: 5 }));
  assert.deepEqual(samples, [], "a malformed message cannot later become a reliable sample");
  assert.equal(stats.snapshot().models[0].requests, 4);
});

test("bad clocks at start, mid-request or completion suppress only reuse, not panel clamping", () => {
  for (const stage of ["start", "middle", "end"]) {
    for (const bad of [150, -1, NaN, Infinity, "throw"]) {
      let value = 100;
      const samples = [];
      let reads = 0;
      const stats = new SessionStats(
        () => {
          reads++;
          if (value === "throw") throw new Error("clock fixture");
          return value;
        },
        (sample) => samples.push(sample),
      );
      stats.startActivity();
      value = 200;
      stats.snapshot();
      value = stage === "start" ? bad : 250;
      stats.requestStart("requested", "provider", { api: "api" });
      if (stage === "middle") {
        value = bad;
        stats.snapshot();
      }
      value = stage === "end" ? bad : 600;
      assert.doesNotThrow(() => stats.messageEnd(assistant({ output: 5 })));
      assert.deepEqual(samples, [], `${stage}: ${bad}`);
      const calls = reads;
      value = 700;
      stats.requestStart("requested", "provider", { api: "api" });
      value = 800;
      stats.messageEnd(assistant({ output: 5 }));
      assert.equal(reads, calls + 2, "reuse adds no clock samples");
      assert.equal(samples.length, 1, "a later request with a sound clock can train");
      assert.equal(samples[0].elapsedMs, 100);
      assert(stats.snapshot().llmMs >= 100, "existing panel totals remain nonnegative");
    }
  }
});

test("throwing success callback runs after panel update and leaves counters/health unchanged", () => {
  const c = clock();
  const baseline = new SessionStats(c.now);
  const callbackSnapshots = [];
  const callbackHealth = [];
  const observed = new SessionStats(c.now, () => {
    callbackSnapshots.push(observed.snapshot());
    callbackHealth.push(observed.health);
    throw new Error("observer fixture");
  });
  for (const stats of [baseline, observed]) stats.startActivity();
  for (const stopReason of ["error", "aborted", "toolUse", "length", "stop"]) {
    c.advance(10);
    for (const stats of [baseline, observed])
      stats.requestStart("requested", "provider", { api: "api" });
    c.advance(100);
    for (const stats of [baseline, observed]) {
      assert.doesNotThrow(() => stats.messageEnd(assistant({ output: 5, stopReason })));
    }
    assert.deepEqual(observed.snapshot(), baseline.snapshot());
    if (["toolUse", "length", "stop"].includes(stopReason)) {
      assert.deepEqual(
        callbackSnapshots.at(-1),
        baseline.snapshot(),
        "panel updated before callback",
      );
    }
  }
  assert.equal(callbackSnapshots.length, 3);
  assert.deepEqual(callbackHealth, ["busy", "busy", "busy"], "success cleared error health");
  for (const stats of [baseline, observed]) stats.settleActivity();
  assert.deepEqual(observed.snapshot(), baseline.snapshot());
  const row = observed.snapshot().models[0];
  assert.equal(row.requests, 5);
  assert.equal(row.errors, 1);
  assert.equal(row.outputTokens, 25, "failed/aborted output remains in panel totals");
  assert.equal(row.timedOutputTokens, 25);
  assert.equal(row.tpsSamples, 5, "failed and aborted responses can report timed output");
  assert.equal(row.tps, 50);
  assert.equal(row.partial, true);
});

test("an optional observer adds no clock reads", () => {
  for (const observer of [undefined, () => {}]) {
    let reads = 0;
    const stats = new SessionStats(() => reads++ * 100, observer);
    stats.startActivity();
    stats.requestStart("requested", "provider");
    stats.messageEnd(assistant({ output: 5 }));
    assert.equal(reads, 4, "no extra timing calls with or without a reuse observer");
    assert.equal(stats.snapshot().models[0].outputTokens, 5);
  }
});

test("model and tool aggregation are bounded with explicit overflow buckets", () => {
  const { c, stats } = started();
  for (let index = 0; index < 80; index++) {
    c.advance(1);
    stats.requestStart(`model-${index}`, `provider-${index}`);
    c.advance(1);
    stats.messageEnd(
      assistant({
        provider: `provider-${index}`,
        model: `model-${index}`,
        output: index,
      }),
    );
    c.advance(1);
    stats.toolStart(`id-${index}`, `tool-${index}`);
    c.advance(1);
    stats.toolEnd(`id-${index}`, false);
  }
  const snapshot = stats.snapshot();
  assert.equal(snapshot.models.length, 32);
  assert.equal(snapshot.tools.length, 32);
  const other = model(snapshot, "(other)");
  assert.equal(other.tpsSamples, other.requests, "overflow retains every timed request");
  assert(tool(snapshot, "(other)"));
  assert.equal(
    snapshot.models.reduce((sum, row) => sum + row.requests, 0),
    80,
  );
  assert.equal(
    snapshot.tools.reduce((sum, row) => sum + row.calls, 0),
    80,
  );
  assert.equal(snapshot.partial, true);
});

const approvalChannel = "pi-alehouse:shared:approval-ui:v1";
const statsSession = "stats-session";

function eventFixture() {
  const handlers = new Map();
  const listeners = new Map();
  let offCalls = 0;
  const pi = {
    on(name, handler) {
      const bucket = handlers.get(name) ?? new Set();
      bucket.add(handler);
      handlers.set(name, bucket);
      return () => {
        if (bucket.delete(handler)) offCalls++;
      };
    },
    events: {
      on(name, handler) {
        const bucket = listeners.get(name) ?? new Set();
        bucket.add(handler);
        listeners.set(name, bucket);
        return () => {
          if (bucket.delete(handler)) offCalls++;
        };
      },
    },
  };
  return {
    pi,
    handlers,
    listeners,
    options: { sessionId: () => statsSession },
    approval(phase, requestId, extra) {
      this.bus(approvalChannel, { sessionId: statsSession, requestId, phase, ...extra });
    },
    offCalls: () => offCalls,
    emit(name, event = {}, ctx = {}) {
      for (const handler of handlers.get(name) ?? []) handler(event, ctx);
    },
    bus(name, value) {
      for (const handler of listeners.get(name) ?? []) handler(value);
    },
  };
}

test("binding supplies request metadata and retired/missing collectors cannot publish", () => {
  const samples = [];
  const { c, stats } = started(0, (sample) => samples.push(sample));
  const f = eventFixture();
  let current = stats;
  const dispose = bindStatsEvents(
    f.pi,
    () => current,
    () => {},
    f.options,
  );
  const ctx = {
    model: { id: "requested", provider: "provider", api: "api" },
    thinkingLevel: "high",
  };
  f.emit("turn_start", {}, ctx);
  ctx.model.id = "changed-after-start";
  ctx.model.api = "changed-after-start";
  ctx.thinkingLevel = "low";
  c.advance(100);
  const message = assistant({ output: 10, thinkingLevel: "high" });
  f.emit("message_end", { message });
  assert.deepEqual(samples, [
    {
      provider: "provider",
      model: "requested",
      api: "api",
      thinkingLevel: "high",
      outputTokens: 10,
      elapsedMs: 100,
    },
  ]);
  current = undefined;
  f.emit("turn_start", {}, ctx);
  f.emit("message_end", { message });
  assert.equal(samples.length, 1);
  current = stats;
  const staleTurn = [...f.handlers.get("turn_start")][0];
  const staleEnd = [...f.handlers.get("message_end")][0];
  f.emit(
    "turn_start",
    {},
    { model: { id: "requested", provider: "provider", api: "api" }, thinkingLevel: "high" },
  );
  dispose();
  c.advance(100);
  staleEnd({ message });
  staleTurn({}, ctx);
  assert.equal(samples.length, 1, "even retained callback references stay inert after teardown");
});

test("event binding uses foreground turns and ignores uncorrelated provider/cache events", () => {
  const c = clock();
  const stats = new SessionStats(c.now);
  const f = eventFixture();
  let changes = 0;
  const dispose = bindStatsEvents(
    f.pi,
    () => stats,
    () => {
      changes++;
    },
    f.options,
  );
  const ctx = { model: { id: "main", provider: "p" } };

  f.emit("before_provider_request", { payload: { secret: "CACHE_WARM_SECRET" } }, ctx);
  f.emit("after_provider_response", { status: 200, headers: { secret: "NOT_COMPLETION" } }, ctx);
  assert.equal(stats.snapshot().activeRequests, 0, "idle cache warming is outside the window");

  f.emit("agent_start");
  c.set(10);
  f.emit("turn_start", { turnIndex: 0, timestamp: Date.now() }, ctx);
  c.set(15);
  f.emit("before_provider_request", { payload: { secret: "CONCURRENT_WARM_SECRET" } }, ctx);
  c.set(20);
  f.emit("after_provider_response", { status: 200, headers: {} }, ctx);
  assert.equal(
    stats.snapshot().activeRequests,
    1,
    "provider/cache hooks neither supersede nor end the turn",
  );
  assert.equal(stats.snapshot().llmMs, 10, "duration starts at the SDK turn, including preflight");
  c.set(30);
  f.emit("message_end", { message: assistant({ provider: "p", model: "main", output: 2 }) });
  f.emit("agent_end");
  c.set(40);
  assert.equal(stats.snapshot().health, "busy", "agent_end is not the settlement boundary");
  f.emit("agent_settled");
  assert.equal(stats.snapshot().health, "idle");
  assert.equal(changes, 2, "only the busy/idle transitions request immediate redraws");
  dispose();
});

test("streaming observes every delta but notifies only on cheap health transitions", () => {
  const c = clock(),
    stats = new SessionStats(c.now),
    f = eventFixture();
  let changes = 0,
    snapshots = 0;
  const snapshot = stats.snapshot.bind(stats);
  stats.snapshot = () => {
    snapshots++;
    return snapshot();
  };
  bindStatsEvents(
    f.pi,
    () => stats,
    () => {
      changes++;
    },
    f.options,
  );
  f.emit("agent_start");
  f.emit("turn_start", {}, { model: { id: "m", provider: "p" } });
  for (let index = 0; index < 2000; index++) {
    c.advance(1);
    for (const type of ["text_delta", "thinking_delta", "toolcall_delta"]) {
      f.emit("message_update", { assistantMessageEvent: { type, delta: "observed" } });
    }
  }
  assert.equal(changes, 1, "only unknown → busy should request a health repaint");
  assert.equal(snapshots, 0, "notification gating never constructs a model/tool snapshot");
  f.approval("open", "one");
  assert.equal(changes, 2);
  f.approval("open", "two");
  assert.equal(changes, 2);
  f.approval("close", "one");
  assert.equal(changes, 2);
  f.approval("close", "two");
  assert.equal(changes, 3);
  f.emit("message_end", {
    message: assistant({ model: "m", provider: "p", output: 20, stopReason: "error" }),
  });
  assert.equal(changes, 4, "provider failure repaints immediately");
  f.emit("agent_settled");
  assert.equal(changes, 4, "error remains visible after settlement");
  f.emit("agent_start");
  assert.equal(changes, 5);
  f.emit("agent_settled");
  assert.equal(changes, 6);
  assert.equal(snapshots, 0);
  const observed = snapshot();
  assert.equal(observed.lastTtftMs, 1);
  assert.equal(observed.llmMs, 2000);
  assert.equal(
    observed.models[0].outputTokens,
    20,
    "suppressing redraws does not suppress observations",
  );
});

test("binding forwards only non-empty effective deltas and aggregates actual model identity", () => {
  const c = clock();
  const stats = new SessionStats(c.now);
  const f = eventFixture();
  bindStatsEvents(
    f.pi,
    () => stats,
    () => {},
    f.options,
  );
  f.emit("agent_start");
  c.set(5);
  f.emit(
    "turn_start",
    { turnIndex: 0, timestamp: 0 },
    { model: { id: "auto", provider: "router" } },
  );
  c.set(10);
  f.emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "" } });
  c.set(15);
  f.emit("message_update", { assistantMessageEvent: { type: "thinking_delta", delta: "ok" } });
  c.set(25);
  f.emit("message_end", {
    message: assistant({
      provider: "served",
      model: "auto",
      responseModel: "real",
      output: 4,
    }),
  });
  const snapshot = stats.snapshot();
  assert.equal(snapshot.lastTtftMs, 10);
  assert.equal(model(snapshot, "real").provider, "served");
});

test("binding measures idle/overlapping permission asks without exposing IDs or event data", () => {
  const c = clock();
  const stats = new SessionStats(c.now);
  const f = eventFixture();
  bindStatsEvents(
    f.pi,
    () => stats,
    () => {},
    f.options,
  );
  c.set(5);
  f.approval("open", "SECRET_APPROVAL_A", { prompt: "SECRET_PROMPT" });
  assert.equal(
    stats.snapshot().health,
    "waiting",
    "parent UI waits are observed before agent_start",
  );
  f.emit("agent_start");
  c.set(10);
  f.approval("open", "SECRET_APPROVAL_B", { toolArgs: "SECRET_ARGS" });
  c.set(15);
  f.emit("tool_execution_start", {
    toolCallId: "SECRET_TOOL_ID",
    toolName: "bash",
    args: { command: "SECRET_COMMAND" },
  });
  c.set(20);
  f.approval("close", "SECRET_APPROVAL_A");
  c.set(25);
  f.emit("tool_execution_end", {
    toolCallId: "SECRET_TOOL_ID",
    toolName: "bash",
    result: "SECRET_RESULT",
    isError: false,
  });
  c.set(30);
  f.approval("close", "SECRET_APPROVAL_B");
  const serialized = JSON.stringify(stats.snapshot());
  for (const secret of [
    "SECRET_APPROVAL",
    "SECRET_PROMPT",
    "SECRET_ARGS",
    "SECRET_TOOL_ID",
    "SECRET_COMMAND",
    "SECRET_RESULT",
  ]) {
    assert(!serialized.includes(secret), `snapshot retained ${secret}`);
  }
  assert.equal(stats.snapshot().approvalMs, 25);
});

test("binding takes Pi's execution time, so a gated wait is approval time, not tool time", () => {
  const c = clock(),
    stats = new SessionStats(c.now),
    f = eventFixture();
  bindStatsEvents(
    f.pi,
    () => stats,
    () => {},
    f.options,
  );
  f.emit("agent_start");
  c.set(10);
  f.emit("tool_execution_start", { toolCallId: "approved", toolName: "bash" });
  c.set(15);
  f.approval("open", "ask");
  c.set(40);
  assert.equal(stats.snapshot().toolMs, 0, "awaiting approval is not tool time");
  assert.equal(stats.snapshot().longestActiveToolMs, 30);
  c.set(45);
  f.approval("close", "ask");
  c.set(52);
  f.emit("tool_execution_end", {
    toolCallId: "approved",
    toolName: "bash",
    isError: false,
    durationMs: 7,
  });
  // Pi reports no duration for a call it never executed.
  c.set(60);
  f.emit("tool_execution_start", { toolCallId: "denied", toolName: "bash" });
  c.set(90);
  f.emit("tool_execution_end", { toolCallId: "denied", toolName: "bash", isError: true });
  const snapshot = stats.snapshot();
  assert.equal(snapshot.approvalMs, 30);
  assert.equal(snapshot.toolMs, 7);
  assert.deepEqual(tool(snapshot, "bash"), {
    tool: "bash",
    calls: 2,
    errors: 1,
    timedCalls: 1,
    totalMs: 7,
    maxMs: 7,
    partial: true,
  });
});

test("approval UI settlement needs the original ID and serving session", () => {
  const c = clock(),
    stats = new SessionStats(c.now),
    f = eventFixture();
  let changes = 0;
  const dispose = bindStatsEvents(
    f.pi,
    () => stats,
    () => {
      changes++;
    },
    f.options,
  );
  f.emit("agent_start");
  f.approval("open", "foreign", { sessionId: "worker-session" });
  f.bus("permissions:ui_prompt", {
    sessionId: statsSession,
    requestId: "other-channel",
    phase: "open",
  });
  f.emit("ui_prompt_start", { kind: "confirm" });
  f.emit("ui_prompt_end", { kind: "confirm" });
  assert.equal(stats.health, "busy", "neither foreign nor ordinary SDK dialogs count");
  c.set(5);
  f.approval("open", "local");
  c.set(10);
  const forwardedId = " worker "; // Correlate the original ID, not a normalized spelling.
  f.approval("open", forwardedId);
  f.emit("agent_settled");
  c.set(15);
  f.approval("close", "local", { sessionId: "other-session" });
  f.approval("close", "different-error-id");
  f.bus("permissions:decision", { requestId: "local" });
  assert.equal(stats.snapshot().pendingApprovals, 2);
  f.approval("close", "local");
  f.approval("close", "local");
  f.approval("close", "worker");
  assert.equal(stats.snapshot().pendingApprovals, 1);
  assert.equal(stats.health, "waiting");
  c.set(30);
  f.approval("close", forwardedId);
  assert.equal(stats.health, "idle");
  assert.equal(
    stats.snapshot().approvalMs,
    25,
    "overlapping waits end at actual UI settlement, not parent idle",
  );
  const notified = changes;
  c.set(50);
  f.approval("close", forwardedId);
  assert.equal(changes, notified);
  assert.equal(stats.snapshot().approvalMs, 25);
  const [stale] = f.listeners.get(approvalChannel);
  dispose();
  stale({ sessionId: statsSession, requestId: "after-disposal", phase: "open" });
  assert.equal(stats.snapshot().pendingApprovals, 0, "retired callbacks cannot observe prompts");
});

test("event observers and redraws are fail-open; unsubscribe is idempotent", () => {
  const f = eventFixture();
  let statsCalls = 0;
  const dispose = bindStatsEvents(
    f.pi,
    () => ({
      startActivity() {
        statsCalls++;
        throw new Error("telemetry failure");
      },
    }),
    () => {
      throw new Error("render failure");
    },
    f.options,
  );
  assert.doesNotThrow(() => f.emit("agent_start"));
  assert.equal(statsCalls, 1);

  const expectedSubscriptions = 8;
  assert.deepEqual([...f.listeners.keys()], [approvalChannel]);
  assert.equal(
    [...f.handlers.values()].reduce((sum, set) => sum + set.size, 0) +
      [...f.listeners.values()].reduce((sum, set) => sum + set.size, 0),
    expectedSubscriptions,
  );
  assert.doesNotThrow(dispose);
  assert.doesNotThrow(dispose);
  assert.equal(f.offCalls(), expectedSubscriptions);
  assert([...f.handlers.values(), ...f.listeners.values()].every((set) => set.size === 0));
  f.emit("agent_start");
  assert.equal(statsCalls, 1, "disposed observers stay detached");
});

test("malformed bus and message objects cannot escape observers", (t) => {
  const c = clock();
  const stats = new SessionStats(c.now);
  const f = eventFixture();
  bindStatsEvents(
    f.pi,
    () => stats,
    () => {},
    f.options,
  );
  f.emit("agent_start");
  c.set(1);
  f.emit("turn_start", { turnIndex: 0, timestamp: 0 }, { model: { id: "m", provider: "p" } });
  const readId = t.mock.fn(() => {
    throw new Error("poison bus");
  });
  const poison = Object.defineProperty({ sessionId: statsSession, phase: "open" }, "requestId", {
    get: readId,
  });
  assert.doesNotThrow(() => f.bus(approvalChannel, poison));
  assert.equal(readId.mock.callCount(), 0);
  f.approval("not a phase", "invalid");
  assert.equal(stats.snapshot().pendingApprovals, 0);
  const badMessage = {};
  Object.defineProperty(badMessage, "role", {
    get() {
      throw new Error("poison message");
    },
  });
  assert.doesNotThrow(() => f.emit("message_end", { message: badMessage }));
  assert.equal(stats.snapshot().activeRequests, 1);
});
