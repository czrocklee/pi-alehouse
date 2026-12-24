// The Cost panel against docs/panel-style.md: it only shows figures, so its
// frame is quiet and it names no keys.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { assertPanelRules, edgeLabel } from "../../support/panel-rules.mjs";
import { costBill } from "../../support/cost-bill.mjs";

const root = resolve(import.meta.dirname, "../../..");
const piExecutable = join(root, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
const require = createRequire(realpathSync(piExecutable));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, {
  alias: { "@earendil-works/pi-tui": require.resolve("@earendil-works/pi-tui") },
});
const { costSummary, costTable, costWidth, createCostFramePainter } = await jiti.import(
  join(root, "packages/lantern/cost-view.ts"),
);
const { applyPanelAppearance, panelAppearance } = await jiti.import(
  join(root, "packages/joinery/controls.ts"),
);

const used = new Set();
const theme = {
  fg: (color, text) => (used.add(color), text),
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
};
const usage = (key, overrides = {}) => ({
  key,
  input: 41_000,
  output: 9200,
  cacheRead: 101_000,
  cacheWrite: 0,
  cost: 2.104,
  ...overrides,
});
const bill = costBill([
  usage("anthropic/opus"),
  usage("openai/gpt-mini", {
    input: 1_000,
    cacheRead: 1_000,
    cacheWrite: 2_000,
    output: 1_960,
    cost: 0.0004,
  }),
  usage("google/界é-very-long-model-name-2026", { cost: 0 }),
]);
const paint = (table, width) => {
  used.clear();
  return createCostFramePainter().paint(table, theme, width);
};

for (const borderLabels of [true, false])
  test(`Cost keeps the shared frame and stays quiet (border labels=${borderLabels})`, (t) => {
    const previous = panelAppearance();
    applyPanelAppearance({ borderLabels });
    t.after(() => applyPanelAppearance(previous));
    for (const [name, table] of [
      ["models", costTable(bill, 10)],
      ["cut", costTable(bill, 1)],
      ["single", costTable(costBill(bill.rows.slice(0, 1)), 10)],
      ["empty", costTable(costBill([]), 10)],
    ])
      for (const width of new Set([costWidth(table), 100, 60, 40, 30])) {
        const lines = paint(table, width);
        const where = `${name} at ${width}`;
        assertPanelRules(lines, { width, borderLabels, focused: false, where });
        assert.match(edgeLabel(lines, "top", borderLabels), /^─? +Cost .*✕/u, where);
        assert(!used.has("borderAccent"), `no focused edge, ${where}`);
        assert(!used.has("accent"), `no focused title, ${where}`);
      }
  });

test("the text report keeps the cache reads behind the share", () => {
  const charges = costBill([
    usage("a/opus"),
    usage("b/part", { promptPartial: true, cacheReadPartial: true }),
    usage("c/none", { cacheRead: 0 }),
    usage("d/missing-input", { promptPartial: true }),
  ]);
  assert.equal(
    costSummary(charges),
    [
      "Cost",
      "a/opus: ↑142k (71%) ↓9.2k $2.104 · cache read 101k",
      "b/part: ↑142k+? ↓9.2k $2.104 · cache read 101k+?",
      "c/none: ↑41k (0%) ↓9.2k $2.104",
      "d/missing-input: ↑142k+? ↓9.2k $2.104 · cache read 101k",
      "Total: ↑467k+? ↓37k $8.416 · cache read 303k+?",
    ].join("\n"),
  );
});

test("Cost paints the price it measured once, then reads it again on the next paint", () => {
  const row = usage("a/model");
  const table = costTable(costBill([row]), 1);
  const painter = createCostFramePainter();
  let reads = 0;
  Object.defineProperty(row, "cost", { get: () => ++reads });
  for (const price of ["$1.000", "$2.000"]) {
    const lines = painter.paint(table, theme, 72);
    assert.ok(lines.join("\n").includes(price));
  }
  assert.equal(reads, 2);
});

test("Cost shows every column at the width it asks for", () => {
  for (const [name, table] of [
    ["short names", costTable(costBill([usage("a/o3"), usage("b/gpt")]), 10)],
    ["one short name", costTable(costBill([usage("a/o3")]), 10)],
    ["namesakes", costTable(costBill([usage("a/opus"), usage("b/opus")]), 10)],
    ["long names", costTable(bill, 10)],
  ]) {
    const width = costWidth(table);
    const lines = paint(table, width).map((line) => stripTerminalSequences(line));
    assert.match(lines.join("\n"), /│ Model +↑ +Cache +↓ +Cost │/u, name);
    assert.doesNotMatch(lines.join("\n"), /…/u, name);
  }
});

test("Cost follows provider collisions through model paths, even below the fold", () => {
  const models = [
    "proxy/router/openai/gpt",
    "router/openai/gpt",
    "openai/gpt",
    "azure/gpt",
    "other/family/unique",
    "family/unique",
  ].map((key, index) => usage(key, { cost: 6 - index }));
  const expected = [
    ["proxy/router/openai/gpt", "$6.000"],
    ["router/openai/gpt", "$5.000"],
    ["openai/gpt", "$4.000"],
    ["azure/gpt", "$3.000"],
    ["family/unique", "$2.000"],
    ["unique", "$1.000"],
  ];
  for (const limit of [1, models.length]) {
    const table = costTable(costBill(models), limit);
    for (const width of [37, costWidth(table)]) {
      const cells = paint(table, width)
        .map((line) => stripTerminalSequences(line))
        .filter((line) => line.startsWith("│") && line.includes("$"))
        .map((line) => line.slice(1, -1).trim().split(/ +/u));
      assert.deepEqual(
        cells.map((row) => [row[0], row.at(-1)]),
        [...expected.slice(0, limit), ["Total", "$21.000"]],
      );
    }
  }
});

test("Cost shows a figure whole or not at all, inside its frame, at any width", (t) => {
  const previous = panelAppearance();
  t.after(() => applyPanelAppearance(previous));
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    const table = costTable(bill, 10);
    // The total uses 203k cache reads out of 288k prompt tokens, not the mean of the shares.
    const figures = {
      "↑": ["142k", "4.0k", "142k", "288k"],
      Cache: ["71%", "25%", "71%", "70%"],
      "↓": ["9.2k", "2.0k", "9.2k", "20k"],
      Cost: ["$2.104", "<$0.001", "$0.000", "$2.104"],
    };
    const cells = (line) => line.slice(1, -1).trim().split(/ +/u).slice(1);
    for (let width = 5; width <= 60; width++) {
      const lines = paint(table, width).map((line) => stripTerminalSequences(line));
      const [heading, ...body] = lines
        .slice(borderLabels ? 1 : 3)
        .filter((line) => /^│/u.test(line));
      for (const line of [heading, ...body]) assert(line.endsWith("│"), `${width}: ${line}`);
      assert.equal(body.length, bill.rows.length + 1);
      const columns = cells(heading);
      assert.equal(columns.includes("Cost"), width >= 14, `${width}: ${heading}`);
      for (const [index, line] of body.entries())
        assert.deepEqual(
          cells(line),
          columns.map((name) => figures[name][index]),
          `${width}: ${line}`,
        );
    }
  }
});

test("Cost counts hidden rows whole or not at all, and an empty table keeps its frame", (t) => {
  const previous = panelAppearance();
  t.after(() => applyPanelAppearance(previous));
  const many = costBill(Array.from({ length: 124 }, (_, index) => usage(`a/model-${index}`)));
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    const seen = new Set();
    for (let width = 5; width <= 40; width++)
      for (const table of [costTable(many, 1), costTable(costBill([]), 10)]) {
        const lines = paint(table, width).map((line) => stripTerminalSequences(line));
        for (const line of lines) assert.equal(visibleWidth(line), width, `${width}: ${line}`);
        for (const line of lines.slice(0, -1).filter((line) => line.startsWith("│")))
          assert(line.endsWith("│"), `${width}: ${line}`);
        const count = lines.find((line) => line.includes("+"));
        if (count) seen.add(count.slice(1, -1).trim());
      }
    assert.deepEqual([...seen], ["+123", "+123 more"]);
  }
});

test("Cost lines its figures up under their headings and keeps the total last", (t) => {
  const previous = panelAppearance();
  applyPanelAppearance({ borderLabels: true });
  t.after(() => applyPanelAppearance(previous));
  const table = costTable(bill, 10);
  const lines = paint(table, 72).map((line) => stripTerminalSequences(line));
  // Counted from the right edge, which a wide character in a name cannot move.
  const right = (line, last) => line.length - line.lastIndexOf(last);
  const [, heading, ...body] = lines.slice(0, -1).filter((line) => !line.startsWith("├"));
  assert.match(heading, /^│ Model +↑ +Cache +↓ +Cost │$/u);
  for (const line of body) {
    assert.match(line, /^│ \S.* +[\d.]+k +\d+% +[\d.]+k +[<≥]?\$\d+\.\d{3} │$/u);
    assert.equal(right(line, "%"), right(heading, "e "), "Cache");
  }
  assert.match(lines.at(-3), /^├─+┤$/u, "one divider, right above the total");
  assert.equal(lines.filter((line) => line.startsWith("├")).length, 1);
  assert.match(lines.at(-2), /^│ Total +/u);
  assert(lines.some((line) => line.includes("<$0.001")));
});
