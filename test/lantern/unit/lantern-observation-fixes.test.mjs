import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { STATS_SOURCE_ATTACH } from "../../../src/shared/stats-protocol.mjs";
import { readUsageAttribution } from "../../../src/shared/usage-attribution.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { SourceStatsObserver } = await jiti.import(
  "../../../packages/steward/runtime/source-stats.ts",
);
const { SourceStats } = await jiti.import("../../../packages/lantern/source-stats.ts");
const { SessionStats } = await jiti.import("../../../packages/lantern/session-stats.ts");
const { StatsView, statsSummary } = await jiti.import("../../../packages/lantern/stats-view.ts");
const { paintFooter } = await jiti.import("../../../packages/lantern/footer-layout.ts");
const { sessionSource, usageReader, sumUsage, cacheHitRate } = await jiti.import(
  "../../../packages/lantern/session-usage.ts",
);
const { costTable, createCostFramePainter, costSummary, formatUsageCost } = await jiti.import(
  "../../../packages/lantern/cost-view.ts",
);
const fg = (_color, text) => text;
const theme = { fg, bg: fg, bold: String };

function sourceFixture() {
  let now = 0;
  const clock = () => now;
  const sources = new SourceStats(clock);
  const handlers = new Map();
  const producer = new SourceStatsObserver(
    {
      emit(name, request) {
        assert.equal(name, STATS_SOURCE_ATTACH);
        assert.equal(request.sessionId, "parent");
        request.sink = sources.attach(request.sourceId);
      },
    },
    "parent",
    "worker",
    ["read"],
  );
  producer.extension({ on: (name, handler) => handlers.set(name, handler) });
  const emit = (at, name, event = {}) => {
    now = at;
    handlers.get(name)(event, { model: { id: "test-model", provider: "fixture" } });
  };
  return {
    producer,
    sources,
    emit,
    advance: (at) => (now = at),
    dashboard() {
      const main = new SessionStats(clock).snapshot();
      const attached = sources.snapshot();
      return { ...main, sources: attached, partial: attached.partial };
    },
  };
}

function busyRow(lines) {
  const line = lines.find((line) => /\bBusy\s+0ms/u.test(line));
  assert.ok(line, lines.join("\n"));
  return line;
}

test("source Run outcomes cannot substitute for SDK activity settlement", () => {
  const f = sourceFixture();
  const { producer, sources, emit, advance } = f;
  producer.beginRun();
  producer.endRun("success"); // A Run without activity does not open a span.
  assert.equal(sources.snapshot().busyPartial, undefined);

  producer.beginRun();
  emit(0, "agent_start");
  emit(100, "agent_settled");
  advance(500);
  producer.endRun("success");
  assert.equal(sources.snapshot().busyMs, 100);
  assert.equal(sources.snapshot().partial, false);
  assert.match(busyRow(statsSummary(f.dashboard())), /\s100ms$/u);

  producer.beginRun();
  emit(500, "agent_start");
  emit(500, "turn_start");
  emit(550, "message_end", {
    message: { role: "assistant", stopReason: "toolUse", usage: { output: 5, cost: { total: 0 } } },
  });
  emit(555, "tool_execution_start", { toolCallId: "read-1", toolName: "read" });
  emit(600, "tool_execution_end", { toolCallId: "read-1", isError: false, durationMs: 40 });
  advance(900);
  producer.endRun("success");
  const result = sources.snapshot();
  assert.equal(result.busyMs, 200, "the sum stops at the last observed activity, not Run end");
  assert.equal(result.busyPartial, true);
  assert.equal(result.partial, true);
  assert.equal(result.health, "idle");
  assert.equal(result.activeRuns, 0);
  assert.equal(result.llmMs, 50);
  assert.equal(result.models[0].outputTokens, 5);
  assert.equal(result.toolMs, 40);
  emit(950, "agent_settled"); // The retired Run cannot be updated by a late settlement.
  assert.deepEqual(sources.snapshot(), result);
  producer.dispose();
  assert.equal(sources.snapshot().busyMs, 200);
  assert.equal(sources.snapshot().busyPartial, true, "disconnection retains the qualifier");

  const summary = statsSummary(f.dashboard());
  assert.match(busyRow(summary), /≥200ms$/u);
  assert.match(summary.join("\n"), /Source busy time is incomplete/u);
  const view = new StatsView({
    tui: { terminal: { rows: 60, columns: 120 }, requestRender() {} },
    theme,
    snapshot: f.dashboard,
    close() {},
  });
  try {
    const frame = view.render(120);
    assert.match(busyRow(frame), /≥200ms/u);
    assert.match(frame.join("\n"), /Source busy time is incomplete/u);
  } finally {
    view.dispose();
  }
});

test("a source Run failing before SDK activity leaves Busy unknown, including after disconnect", () => {
  for (const observed of [false, true]) {
    const f = sourceFixture();
    const { producer, emit } = f;
    producer.beginRun();
    if (observed) {
      emit(0, "agent_start");
      emit(0, "agent_settled");
    }
    producer.endRun("error");
    const expected = observed ? "0ms" : "—";
    const view = new StatsView({
      tui: { terminal: { rows: 60, columns: 120 }, requestRender() {} },
      theme,
      snapshot: f.dashboard,
      close() {},
    });
    try {
      for (const attached of [1, 0]) {
        assert.equal(f.sources.snapshot().attached, attached);
        assert.equal(f.sources.snapshot().recentErrors.length, 1);
        for (const lines of [statsSummary(f.dashboard()), view.render(120)])
          assert.equal(/\bBusy\s+0ms\s+(\S+)/u.exec(busyRow(lines))?.[1], expected);
        producer.dispose();
      }
    } finally {
      view.dispose();
    }
  }
});

test("an incomplete source interval with no measured time leaves Busy unknown", () => {
  const f = sourceFixture();
  const { producer, emit, advance } = f;
  producer.beginRun();
  emit(0, "agent_start");
  emit(0, "agent_settled");
  producer.endRun("success");
  assert.match(busyRow(statsSummary(f.dashboard())), /\s0ms$/u);
  producer.beginRun();
  emit(500, "agent_start");
  advance(900);
  producer.dispose();
  assert.equal(f.sources.snapshot().busyMs, 0);
  assert.match(busyRow(statsSummary(f.dashboard())), /\s—$/u);
});

const usageFor = (input, cost) => ({ input, cost, output: 0, cacheRead: 0, cacheWrite: 0 });

for (const hasCount of [true, false])
  test(`Cost includes an unobserved branch after returning to the same leaf (count=${hasCount})`, () => {
    const entry = (id, parentId, input, cost) => ({
      type: "usage",
      id,
      parentId,
      provider: "fixture",
      model: id,
      usage: usageFor(input, { total: cost }),
    });
    const entries = [entry("a", null, 1, 1)];
    let leaf = "a";
    let fullReads = 0;
    const manager = {
      getSessionId: () => "fixture",
      getLeafId: () => leaf,
      ...(hasCount ? { getEntryCount: () => entries.length } : {}),
      getEntry: (id) => entries.find((candidate) => candidate.id === id),
      getEntries: () => {
        fullReads++;
        return entries.slice();
      },
    };
    const read = usageReader();
    const totals = () => sumUsage(read(sessionSource({ sessionManager: manager })));
    assert.deepEqual(totals(), usageFor(1, 1));

    entries.push(entry("b", "a", 2, 2));
    // A is active again before the reader ever sees B. A leaf alone cannot
    // prove that no new usage was recorded elsewhere in the journal.
    assert.deepEqual(totals(), usageFor(3, 3));
    assert.equal(fullReads, 2);

    leaf = "b";
    assert.deepEqual(totals(), usageFor(3, 3));
    assert.equal(fullReads, hasCount ? 2 : 3, "tree navigation does not change the bill");
  });

test("fullscreen Cost qualifies duplicate displayed model names, keeping distinct costs", () => {
  const rows = [
    { key: "openai/same", ...usageFor(12, 0.75) },
    { key: "openai-codex/same", ...usageFor(5, 0.25) },
    { key: "openai/unique", ...usageFor(2, 0.125) },
  ];
  const table = costTable(rows, rows.length);
  assert.deepEqual(
    table.body.map(({ key }) => key),
    ["openai/same", "openai-codex/same", "unique", "total"],
  );
  for (const width of [35, 120]) {
    const frame = createCostFramePainter().paint(table, theme, width).join("\n");
    assert.match(frame, /openai\/same[^\n]*0\.750/u);
    assert.match(frame, /openai-codex\/same[^\n]*0\.250/u);
    assert.doesNotMatch(frame, /openai\/unique/u);
  }
  assert.match(costSummary(rows), /^openai\/unique:/mu);
  const clipped = costTable(rows, 1);
  assert.equal(clipped.hidden, 2);
  assert.deepEqual(
    clipped.body.map(({ key }) => key),
    ["openai/same", "total"],
  );
  assert.equal(clipped.qualifiedWidth, "openai/same".length);
  const tools = costTable(
    [
      { key: "unknown/tools", ...usageFor(1, 0.2) },
      { key: "tools", ...usageFor(1, 0.1) },
    ],
    1,
  );
  assert.equal(tools.body[0].key, "unknown/tools");
});

function accountedToolRows(usage) {
  const entry = { id: "tool", type: "message", message: { role: "toolResult", usage } };
  return usageReader()({ manager: { getEntries: () => [entry] } });
}

const model = (name, input, cost) => ({ model: `fixture/${name}`, ...usageFor(input, cost) });

test("partial prompt components keep cache hits unknown across model, total and footer", () => {
  const entry = (model, usage) => ({ type: "usage", provider: "fixture", model, usage });
  const read = (flag) => {
    const entries = [
      entry("child", {
        ...usageFor(0, { total: 0.25 }),
        cacheRead: 100,
        output: 10,
        alehousePartial: [flag],
      }),
      entry("other", usageFor(10, { total: 0.1 })),
    ];
    return usageReader()({ manager: { getEntries: () => entries } });
  };
  for (const flag of ["input", "cache_read", "cache_write"]) {
    const rows = read(flag);
    const totals = sumUsage(rows);
    assert.equal(cacheHitRate(rows[0]), null);
    assert.equal(cacheHitRate(rows[1]), 0);
    assert.equal(cacheHitRate(totals), null);
    const cache = flag === "cache_read" ? "100+?" : "100";
    assert.ok(
      costSummary(rows).includes(
        `child: prompt 100+? · output 10 · cache read ${cache} · cache hit ? · $0.250`,
      ),
    );
    const panel = createCostFramePainter().paint(costTable(rows, 1), theme, 90).join("\n");
    assert.ok(panel.replace(/\s+/gu, " ").includes(`total 110+? ${cache} ? 10 0.350`));
    const { row } = paintFooter(
      { width: 90, theme, totals, statuses: [] },
      { left: ["cost"], right: [] },
    );
    assert.equal(row.trim(), "↑110+? (?) ↓10 $0.350");
  }
  const outputOnly = read("output");
  assert.equal(cacheHitRate(outputOnly[0]), 100);
  assert.match(costSummary(outputOnly), /output 10\+\? · cache read 100 · cache hit 100\.0%/u);
  assert.equal(cacheHitRate(read("cost")[0]), 100);
});

test("a legacy row warning applies to every share and the tools remainder, including zero observations", () => {
  const rows = accountedToolRows({
    ...usageFor(3, { total: 1 }),
    alehouseModels: [{ ...model("zero", 0, 0), partial: ["cache_read"] }, model("paid", 2, 0.5)],
  });
  assert.equal(rows.length, 3);
  for (const row of rows) {
    assert.equal(cacheHitRate(row), null);
    assert.match(costSummary([row]), /cache read \? · cache hit \?/u);
  }
  assert.match(costSummary(rows), /zero: prompt \? · output 0/u);
  const missing = accountedToolRows({ ...usageFor(2, { total: 0 }), cacheWrite: undefined });
  assert.equal(cacheHitRate(missing[0]), null);
});

test("a fully split floating-point cost has no phantom tools row, but a real tiny remainder survives", () => {
  const total = 0.1 + 0.2;
  const rows = (cost) =>
    accountedToolRows({
      ...usageFor(0, { total: cost }),
      alehouseModels: [model("a", 0, 0.1), model("b", 0, 0.2)],
    });
  assert.deepEqual(
    rows(total).map(({ key }) => key),
    ["fixture/b", "fixture/a"],
  );
  assert.equal(sumUsage(rows(total)).cost, total);
  assert.ok(rows(total + 1e-10).some((row) => row.key === "tools" && row.cost > 0));
});

test("accepted rounding excess stays within Pi's flat tool-result usage", () => {
  const rawCost = 0.0004999998;
  const claims = [model("first", 1, 0.0003), model("second", 1 + 5e-10, 0.0002000001)];
  const usage = { ...usageFor(2, { total: rawCost }), alehouseModels: claims };
  const original = structuredClone(usage);
  assert.deepEqual(
    readUsageAttribution(usage),
    claims,
    "rounding tolerance still accepts the split",
  );
  const rows = accountedToolRows(usage);
  assert.equal(rows.length, 2);
  assert.equal(rows.find(({ key }) => key === "fixture/first").cost, claims[0].cost);
  const total = sumUsage(rows);
  assert.equal(total.input, 2);
  assert.equal(total.cost, rawCost);
  assert.equal(formatUsageCost(total), "<$0.001");
  assert.match(costSummary(rows), /^Total \(all rows\): .*<\$0\.001$/mu);
  assert.deepEqual(usage, original, "projection does not change the journal entry or its claims");
});

test("valid shares keep unattributed usage and real overclaims are still rejected", () => {
  const flat = usageFor(2, { total: 0.75 });
  assert.deepEqual(accountedToolRows({ ...flat, alehouseModels: [model("known", 1, 0.5)] }), [
    { key: "fixture/known", ...usageFor(1, 0.5) },
    { key: "tools", ...usageFor(1, 0.25) },
  ]);
  assert.deepEqual(accountedToolRows({ ...flat, alehouseModels: [model("invalid", 1, 1)] }), [
    { key: "tools", ...usageFor(2, 0.75) },
  ]);
  const rounded = accountedToolRows({
    ...usageFor(0, { total: 0.3 }),
    alehouseModels: [model("one", 0, 0.1), model("two", 0, 0.2)],
  });
  assert.deepEqual(
    rounded.map(({ key }) => key),
    ["fixture/two", "fixture/one"],
  );
  assert.equal(sumUsage(rounded).cost, 0.3);
});
