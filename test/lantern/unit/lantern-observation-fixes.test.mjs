import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { createJiti } from "jiti";
import { STATS_SOURCE_ATTACH } from "../../../src/shared/stats-protocol.mjs";
import { readUsageAttribution } from "../../../src/shared/usage-attribution.mjs";
import { cacheHitRate } from "../../../src/shared/usage-figures.mjs";
import { costBill } from "../../support/cost-bill.mjs";
import { standaloneStatsHost } from "../../support/stats-view.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { SourceStatsObserver } = await jiti.import(
  "../../../packages/steward/runtime/source-stats.ts",
);
const { SourceStats } = await jiti.import("../../../packages/lantern/source-stats.ts");
const { SessionStats } = await jiti.import("../../../packages/lantern/session-stats.ts");
const { StatsView, statsSummary } = await jiti.import("../../../packages/lantern/stats-view.ts");
const { statsRows } = await jiti.import("../../../packages/lantern/stats-rows.ts");
const { paintFooter } = await jiti.import("../../../packages/lantern/footer-layout.ts");
const { sessionSource, usageReader } = await jiti.import(
  "../../../packages/lantern/session-usage.ts",
);
const { costTable, createCostFramePainter, costSummary, formatUsageCost } = await jiti.import(
  "../../../packages/lantern/cost-view.ts",
);
const fg = (_color, text) => text;
const theme = { fg, bg: fg, bold: String };

test("Recent errors reserves main for the foreground session, even after cleaning source IDs", () => {
  const main = new SessionStats(() => 0);
  const sources = new SourceStats(() => 0);
  for (const observer of [main, sources.attach("main"), sources.attach("\x1b[31mmain\n")]) {
    if (observer !== main) observer.beginRun();
    observer.startActivity();
    observer.messageEnd({ role: "assistant", stopReason: "error", errorMessage: "request failed" });
  }
  const data = { ...main.snapshot(), sources: sources.snapshot() };
  for (const lines of [statsSummary(data), statsRows({ theme }, data, 0, 96)]) {
    const errors = lines.filter((line) => line.includes("request failed"));
    assert.equal(errors.length, 3);
    assert.equal(errors.filter((line) => /^ +! main +now/u.test(line)).length, 1);
    assert.equal(new Set(errors).size, 3);
    assert.ok(!errors.join("").includes("\x1b"));
  }
});

test("Recent errors distinguishes sources at the fitted width and keeps repeated labels", () => {
  const ids = ["worker-prod-1", "worker-prod-2", "worker-prod-1", "1·worker-prod-1"];
  const data = {
    ...new SessionStats(() => 0).snapshot(),
    sources: {
      ...new SourceStats(() => 0).snapshot(),
      recentErrors: ids.map((sourceId, ageMs) => ({ sourceId, ageMs, message: "failed" })),
    },
  };
  const labels = (lines) =>
    lines
      .map(stripVTControlCharacters)
      .filter((line) => line.includes("failed"))
      .map((line) => line.trim().split(/\s+/u)[1]);
  assert.deepEqual(labels(statsSummary(data)), ids);
  assert.deepEqual(labels(statsRows({ theme }, data, 0, 96)), ids);
  const narrow = labels(statsRows({ theme }, data, 0, 24));
  assert.equal(narrow.length, ids.length);
  assert.equal(narrow[0], narrow[2]);
  assert.match(narrow[3], /^1·worker/u);
  assert.equal(new Set(narrow).size, 3, narrow.join(", "));
});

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
    ...standaloneStatsHost({ terminal: { rows: 60, columns: 120 }, requestRender() {} }),
    theme,
    snapshot: f.dashboard,
    close() {},
  });
  try {
    const frame = view.render(120);
    assert.match(busyRow(frame), /≥200ms/u);
    view.handleInput("n");
    assert.match(view.render(120).join("\n"), /Source busy time is incomplete/u);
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
    const expected = observed ? "0ms" : "?";
    const view = new StatsView({
      ...standaloneStatsHost({ terminal: { rows: 60, columns: 120 }, requestRender() {} }),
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
  assert.match(busyRow(statsSummary(f.dashboard())), /\s\?$/u);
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
    const totals = () => read(sessionSource({ sessionManager: manager })).total;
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

test("Cost only indexes journal IDs when it can use them for the next read", () => {
  let fullRead = false;
  let indexedFirst = false;
  let leaf = "a";
  const charge = {
    type: "usage",
    provider: "fixture",
    model: "model",
    usage: usageFor(1, { total: 1 }),
  };
  const first = {
    ...charge,
    parentId: null,
    get id() {
      indexedFirst = true;
      return "a";
    },
  };
  const entries = [first];
  const manager = {
    getSessionId: () => "session",
    getLeafId: () => leaf,
    getEntries: () => {
      fullRead = true;
      return entries.slice();
    },
    getEntry: (id) => entries.findLast((entry) => entry.id === id),
  };
  const read = usageReader();
  function check(total, mode) {
    fullRead = false;
    indexedFirst = false;
    const usage = read(sessionSource({ sessionManager: manager }));
    assert.deepEqual(usage.total, usageFor(total, total));
    assert.equal(fullRead, mode !== "suffix");
    assert.equal(indexedFirst, mode === "reindex");
  }
  check(1, "scan");
  manager.getEntryCount = () => entries.length;
  check(1, "reindex");
  entries.push({ ...charge, id: "b", parentId: "a" });
  leaf = "b";
  check(2, "suffix");

  delete manager.getEntryCount;
  entries.push({ ...charge, id: "c", parentId: "a" });
  check(3, "scan");
  manager.getEntryCount = () => entries.length;
  check(3, "reindex");
  entries.push({ ...charge, id: "d", parentId: "c" });
  leaf = "d";
  check(4, "suffix");
});

test("fullscreen Cost qualifies duplicate displayed model names, keeping distinct costs", () => {
  const rows = [
    { key: "openai/same", ...usageFor(12, 0.75) },
    { key: "openai-codex/same", ...usageFor(5, 0.25) },
    { key: "openai/unique", ...usageFor(2, 0.125) },
  ];
  const bill = costBill(rows);
  const table = costTable(bill, rows.length);
  assert.deepEqual(
    table.body.map(({ key }) => key),
    ["openai/same", "openai-codex/same", "unique", "Total"],
  );
  for (const width of [35, 120]) {
    const frame = createCostFramePainter().paint(table, theme, width).join("\n");
    assert.match(frame, /openai\/same[^\n]*\$0\.750/u);
    assert.match(frame, /openai-codex\/same[^\n]*\$0\.250/u);
    assert.doesNotMatch(frame, /openai\/unique/u);
  }
  assert.match(costSummary(bill), /^openai\/unique:/mu);
  const clipped = costTable(bill, 1);
  assert.equal(clipped.hidden, 2);
  assert.deepEqual(
    clipped.body.map(({ key }) => key),
    ["openai/same", "Total"],
  );
  assert.equal(clipped.qualifiedWidth, "openai/same".length);
  const tools = costTable(
    costBill([
      { key: "unknown/tools", ...usageFor(1, 0.2) },
      { key: "tools", ...usageFor(1, 0.1) },
    ]),
    1,
  );
  assert.equal(tools.body[0].key, "unknown/tools");
});

const longNames = ["alpha", "beta"].map((suffix) => "x".repeat(160) + suffix);

for (const field of ["model", "provider"]) {
  test(`Stats keeps distinct long ${field} identities while live, settled and archived`, () => {
    const main = new SessionStats(() => 0);
    const sources = new SourceStats(() => 0);
    const a = sources.attach("a");
    const b = sources.attach("b");
    for (const observer of [main, a, b]) {
      if (observer !== main) observer.beginRun();
      observer.startActivity();
    }
    const request = (observer, i) => {
      const identity = { provider: "p", model: "m", [field]: longNames[i] };
      observer.requestStart(identity.model, identity.provider);
      return () =>
        observer.messageEnd({
          role: "assistant",
          stopReason: "stop",
          usage: usageFor(1, { total: i + 1 }),
          content: "private",
          ...identity,
        });
    };
    request(main, 0)();
    request(a, 0)();
    for (const [observer, group] of [
      [main, main],
      [b, sources],
    ]) {
      const finish = request(observer, 1);
      assert.equal(group.snapshot().models.length, 2);
      finish();
    }
    request(main, 0)();
    request(b, 0)();
    const check = (snapshot) => {
      assert.deepEqual(
        snapshot.models.map(({ requests, cost }) => [requests, cost]),
        [
          [2, 2],
          [1, 2],
        ],
      );
      assert.ok(snapshot.models.every((row) => row[field].length <= 160));
      assert.doesNotMatch(JSON.stringify(snapshot.models), /private|alpha|beta/u);
    };
    check(main.snapshot());
    check(sources.snapshot());
    b.dispose();
    a.dispose();
    check(sources.snapshot());
    const names = statsRows({ theme }, main.snapshot(), 1, 90)
      .slice(2)
      .map((line) => stripVTControlCharacters(line).trim().split(/  +/u)[0]);
    assert.equal(names.length, 2);
    assert.notEqual(names[0], names[1]);
  });
}

test("oversized identities share only the partial overflow row, not a named slot", () => {
  const stats = new SessionStats(() => 0);
  stats.startActivity();
  const names = ["x".repeat(1025), ...Array.from({ length: 31 }, (_, i) => `m${i}`), "extra"];
  for (const name of names) {
    stats.requestStart(name, "p");
    stats.messageEnd({ role: "assistant", stopReason: "stop", usage: usageFor(1, { total: 1 }) });
    stats.toolStart("id", name);
    stats.toolEnd("id", false, 1);
  }
  const { models, tools, partial } = stats.snapshot();
  assert.equal(partial, true);
  for (const [rows, field, counter] of [
    [models, "model", "requests"],
    [tools, "tool", "calls"],
  ]) {
    assert.equal(rows.length, 32);
    const other = rows.find((row) => row[field] === "(other)");
    assert.equal(other?.partial, true);
    assert.equal(other[counter], 2);
    assert.equal(rows.find((row) => row[field] === "m30")?.[counter], 1);
  }
});

test("a live source request only marks its shared settled row partial until settlement", () => {
  const sources = new SourceStats(() => 0);
  const a = sources.attach("a");
  const b = sources.attach("b");
  const answer = { role: "assistant", stopReason: "stop", usage: usageFor(1, { total: 1 }) };
  for (const sink of [a, b]) {
    sink.beginRun();
    sink.startActivity();
    sink.requestStart(longNames[0], "p");
  }
  a.messageEnd(answer);
  const live = sources.snapshot();
  assert.equal(live.models.length, 1);
  assert.equal(live.models[0].requests, 2);
  assert.equal(live.models[0].cost, 1);
  assert.equal(live.models[0].partial, true);
  b.messageEnd(answer);
  const settled = sources.snapshot();
  assert.equal(settled.partial, false);
  assert.equal(settled.models[0].partial, false);
  assert.equal(settled.models[0].requests, 2);
  assert.equal(settled.models[0].cost, 2);
  assert.equal(live.models[0].cost, 1);
});

test("disconnect does not reassign settled source models or tools to the overflow row", () => {
  const sources = new SourceStats(() => 0);
  const b = sources.attach("b");
  const a = sources.attach("a");
  for (const [sink, count] of [
    [b, 31],
    [a, 1],
  ]) {
    sink.beginRun();
    sink.startActivity();
    for (let i = 0; i < count; i++) {
      const name = `${count}-${i}`;
      sink.requestStart(name);
      sink.messageEnd({
        role: "assistant",
        stopReason: "stop",
        usage: usageFor(1, { total: count }),
      });
      sink.toolStart(name, name);
      sink.toolEnd(name, false, count);
    }
    sink.settleActivity();
    sink.endRun("success");
  }
  const { models, tools } = sources.snapshot();
  assert.equal(models.at(-1).model, "(other)");
  assert.equal(tools.at(-1).tool, "(other)");
  a.dispose();
  assert.deepEqual(sources.snapshot().models, models);
  assert.deepEqual(sources.snapshot().tools, tools);
});

test("Cost distinguishes same-prefix names in the fitted panel and regular summary", () => {
  for (const prefix of ["x".repeat(45), "x".repeat(160)]) {
    const bill = costBill(
      ["a", "b"].map((end) => ({ key: `p/${prefix}${end}`, ...usageFor(1, 1) })),
    );
    const summary = summaryCosts(bill);
    assert.notEqual(summary[0][0], summary[1][0]);
    for (const width of [32, 96]) {
      const rows = createCostFramePainter()
        .paint(costTable(bill, 2), theme, width)
        .map(stripVTControlCharacters)
        .filter((line) => line.includes("$1.000"));
      assert.equal(rows.length, 2);
      assert.notEqual(rows[0], rows[1]);
    }
  }
});

function toolBill(usage) {
  const entry = { id: "tool", type: "message", message: { role: "toolResult", usage } };
  return usageReader()({ manager: { getEntries: () => [entry] } });
}

const model = (name, input, cost) => ({ model: `fixture/${name}`, ...usageFor(input, cost) });

function summaryCosts(bill) {
  return costSummary(bill)
    .split("\n")
    .slice(1)
    .map((line) => {
      const [label, figures] = line.split(": ");
      return [label, figures.split(" ").find((part) => part.includes("$"))];
    });
}

test("a lone model called tools is not displayed as the tool remainder", () => {
  const bill = costBill([{ key: "p/tools", ...usageFor(1, 0.75) }]);
  assert.equal(costTable(bill, 1).body[0].key, "p/tools");
});

test("Cost separates named legacy shares from tool remainders and main summaries", () => {
  const tools = {
    role: "toolResult",
    usage: {
      ...usageFor(10, { total: 1 }),
      alehouseModels: [
        { model: "tools", ...usageFor(7, 0.75) },
        { model: "main · compact/summaries", ...usageFor(1, 0.125) },
      ],
    },
  };
  const entries = [
    { type: "message", message: tools },
    { type: "branch_summary", usage: usageFor(3, { total: 0.5 }) },
  ];
  const bill = usageReader()({ manager: { getEntries: () => entries } });
  assert.deepEqual(bill.total, usageFor(13, 1.5));
  const rows = costTable(bill, 4).body;
  assert.deepEqual(
    rows.map(({ kind, usage }) => [kind, usage.input, usage.cost]),
    [
      ["model", 7, 0.75],
      ["bucket", 3, 0.5],
      ["bucket", 2, 0.125],
      ["model", 1, 0.125],
      ["total", 13, 1.5],
    ],
  );
  assert.equal(new Set(rows.map(({ key }) => key)).size, 5);
  assert.equal(new Set(summaryCosts(bill).map(([name]) => name)).size, 5);
});

test("a physical compaction provider does not turn main or cache usage into a child summary", () => {
  const model = { provider: "compaction", model: "p/m" };
  const entries = [
    { type: "message", message: { role: "assistant", ...model, usage: usageFor(4, { total: 1 }) } },
    { type: "usage", kind: "cache_warm", ...model, usage: usageFor(1, { total: 0.25 }) },
    { type: "usage", kind: "subagent", ...model, usage: usageFor(2, { total: 0.5 }) },
  ];
  const bill = usageReader()({ manager: { getEntries: () => entries } });
  assert.deepEqual(summaryCosts(bill), [
    ["compaction/p/m", "$1.250"],
    ["Agent compact · p/m", "$0.500"],
    ["Total", "$1.750"],
  ]);
  assert.deepEqual(
    costTable(bill, 2).body.map(({ key }) => key),
    ["p/m", "Agent compact · m", "Total"],
  );
});

test("historical child compact shares and subagent entries keep the same journal attribution", () => {
  const legacy = {
    ...usageFor(2, { total: 0.25 }),
    alehouseModels: [{ model: "compaction/p/m", ...usageFor(2, 0.25) }],
  };
  const entries = [
    { type: "message", message: { role: "toolResult", usage: legacy } },
    {
      type: "usage",
      kind: "subagent",
      provider: "compaction",
      model: "p/m",
      usage: usageFor(2, { total: 0.5 }),
    },
  ];
  const bill = usageReader()({ manager: { getEntries: () => entries } });
  assert.deepEqual(summaryCosts(bill), [["Agent compact · p/m", "$0.750"]]);
});

test("Cost distinguishes a legacy model named Total from the total even with other rows hidden", () => {
  for (const [key, label] of [
    ["Total", "Model · Total"],
    ["  Total\n", "Model · Total"],
    ["fixture/Total", "fixture/Total"],
  ]) {
    const bill = toolBill({
      ...usageFor(10, { total: 1 }),
      alehouseModels: [{ model: key, ...usageFor(7, 0.75) }],
    });
    assert.deepEqual(
      costTable(bill, 1).body.map((row) => [row.key, row.usage.cost]),
      [
        [label, 0.75],
        ["Total", 1],
      ],
    );
    assert.deepEqual(summaryCosts(bill), [
      [label, "$0.750"],
      ["tools", "$0.250"],
      ["Total", "$1.000"],
    ]);
    assert.equal(bill.rows[0].key, key);
  }
  const single = toolBill({
    ...usageFor(7, { total: 0.75 }),
    alehouseModels: [{ model: "Total", ...usageFor(7, 0.75) }],
  });
  assert.equal(costTable(single, 1).body[0].key, "Total");
  assert.deepEqual(summaryCosts(single), [["Total", "$0.750"]]);
});

test("a Total alias does not take another model's name, including a hidden one", () => {
  const names = ["Total", "  Total\n", "Model · Total", "Model 2 · Total"];
  const bill = toolBill({
    ...usageFor(10, { total: 10 }),
    alehouseModels: names.map((model, i) => ({ model, ...usageFor(4 - i, 4 - i) })),
  });
  const expected = [
    ["Model 3 · Total", "$4.000"],
    ["Model 4 · Total", "$3.000"],
    ["Model · Total", "$2.000"],
    ["Model 2 · Total", "$1.000"],
  ];
  for (const limit of [1, names.length])
    assert.deepEqual(
      costTable(bill, limit).body.map(({ key }) => key),
      [...expected.slice(0, limit).map(([label]) => label), "Total"],
    );
  assert.deepEqual(summaryCosts(bill), [...expected, ["Total", "$10.000"]]);
  assert.deepEqual(
    bill.rows.map(({ key }) => key),
    names,
  );
});

test("an empty tool bill stays hidden unless it reports missing usage", () => {
  const usage = usageFor(0, { total: 0 });
  assert.deepEqual(toolBill(usage), { rows: [], total: usageFor(0, 0) });
  const total = { ...usageFor(0, 0), costPartial: true };
  assert.deepEqual(toolBill({ ...usage, alehousePartial: ["cost"] }), {
    rows: [{ key: "tools", ...total }],
    total,
  });
});

test("a lone model stands in for the total when a rounding remainder is too small for a tools row", () => {
  const bill = toolBill({
    ...usageFor(1, { total: 1.005 }),
    alehouseModels: [{ ...model("only", 1, 1.0049999999999997), partial: ["cost"] }],
  });
  assert.equal(bill.rows.length, 1);
  assert.equal(formatUsageCost(bill.total), "≥$1.005");
  assert.equal(formatUsageCost(costTable(bill, 1).body[0].usage), "≥$1.005");
  assert.equal(costSummary(bill), "Usage · estimated cost\nfixture/only: ↑1 (0.0%) ↓0 ≥$1.005");
});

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
    const bill = read(flag);
    const { rows, total: totals } = bill;
    assert.equal(cacheHitRate(rows[0]), null);
    assert.equal(cacheHitRate(rows[1]), 0);
    assert.equal(cacheHitRate(totals), null);
    assert.match(costSummary(bill), /child: ↑100\+\? ↓10 \$0\.250/mu);
    const panel = createCostFramePainter().paint(costTable(bill, 1), theme, 90).join("\n");
    assert.ok(panel.replace(/\s+/gu, " ").includes("Total 110+? ? 10 $0.350"));
    const { row } = paintFooter(
      { width: 90, theme, totals, statuses: [] },
      { left: ["cost"], right: [] },
    );
    assert.equal(row.trim(), "↑110+? ↓10 $0.350");
  }
  const outputOnly = read("output");
  assert.equal(cacheHitRate(outputOnly.rows[0]), 100);
  assert.match(costSummary(outputOnly), /child: ↑100 \(100\.0%\) ↓10\+\? /u);
  assert.equal(cacheHitRate(read("cost").rows[0]), 100);
});

test("a legacy row warning applies to every share and the tools remainder, including zero observations", () => {
  const bill = toolBill({
    ...usageFor(3, { total: 1 }),
    alehouseModels: [{ ...model("zero", 0, 0), partial: ["cache_read"] }, model("paid", 2, 0.5)],
  });
  assert.equal(bill.rows.length, 3);
  for (const row of bill.rows) {
    assert.equal(cacheHitRate(row), null);
    assert.match(costSummary({ rows: [row], total: row }), /: ↑(?:\d\+)?\? ↓/u);
  }
  assert.match(costSummary(bill), /zero: ↑\? ↓0 /u);
  const { rows: missing } = toolBill({ ...usageFor(2, { total: 0 }), cacheWrite: undefined });
  assert.equal(cacheHitRate(missing[0]), null);
});

test("a fully split floating-point cost has no phantom tools row, but a real tiny remainder survives", () => {
  const total = 0.1 + 0.2;
  const rows = (cost) =>
    toolBill({
      ...usageFor(0, { total: cost }),
      alehouseModels: [model("a", 0, 0.1), model("b", 0, 0.2)],
    }).rows;
  assert.deepEqual(
    rows(total).map(({ key }) => key),
    ["fixture/b", "fixture/a"],
  );
  assert.equal(costBill(rows(total)).total.cost, total);
  assert.ok(rows(total + 1e-10).some((row) => row.key === "tools" && row.cost > 0));
});

test("accepted rounding excess stays within Pi's flat tool-result usage", () => {
  const rawCost = 0.0004999998;
  const claims = [model("first", 1, 0.0003), model("second", 1 + 5e-10, 0.0002000001)];
  const usage = { ...usageFor(2, { total: rawCost }), alehouseModels: claims };
  const original = structuredClone(usage);
  assert.deepEqual(
    readUsageAttribution(usage).shares,
    claims,
    "rounding tolerance still accepts the split",
  );
  const bill = toolBill(usage);
  const { rows } = bill;
  assert.equal(rows.length, 2);
  assert.equal(rows.find(({ key }) => key === "fixture/first").cost, claims[0].cost);
  const { total } = costBill(rows);
  assert.equal(total.input, 2);
  assert.equal(total.cost, rawCost);
  assert.deepEqual(total, bill.total);
  assert.equal(formatUsageCost(total), "<$0.001");
  assert.match(costSummary(bill), /^Total: .*<\$0\.001$/mu);
  assert.deepEqual(usage, original, "projection does not change the journal entry or its claims");
});

test("valid shares keep unattributed usage and real overclaims are still rejected", () => {
  const flat = usageFor(2, { total: 0.75 });
  assert.deepEqual(toolBill({ ...flat, alehouseModels: [model("known", 1, 0.5)] }).rows, [
    { key: "fixture/known", ...usageFor(1, 0.5) },
    { key: "tools", ...usageFor(1, 0.25) },
  ]);
  assert.deepEqual(toolBill({ ...flat, alehouseModels: [model("invalid", 1, 1)] }).rows, [
    { key: "tools", ...usageFor(2, 0.75) },
  ]);
  const { rows: rounded } = toolBill({
    ...usageFor(0, { total: 0.3 }),
    alehouseModels: [model("one", 0, 0.1), model("two", 0, 0.2)],
  });
  assert.deepEqual(
    rounded.map(({ key }) => key),
    ["fixture/two", "fixture/one"],
  );
  assert.equal(costBill(rounded).total.cost, 0.3);
});
