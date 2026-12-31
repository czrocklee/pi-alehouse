// The Cost panel against docs/development/panel-style.md: it only shows figures, so its
// frame is quiet and it names no keys.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { stripTerminalSequences, styleText, visibleWidth } from "@earendil-works/pi-tui";
import { resolveUsageThresholds } from "../../../src/settings/ui.ts";
import { assertPanelRules, edgeLabel } from "../../support/panel-rules.mjs";
import { costBill } from "../../support/cost-bill.mjs";
import { assertAnsiStyle, styledText } from "../../support/panel-style.mjs";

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

const inks = { accent: 36, dim: 37, muted: 35, border: 94, borderMuted: 90, borderAccent: 34 };
const theme = {
  style: (text, { fg }) => theme.fg(fg, text),
  fg: (color, text) => (inks[color] ? `\x1b[${inks[color]}m${text}\x1b[39m` : text),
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
  usage("openai/gpt mini", {
    input: 1_000,
    cacheRead: 1_000,
    cacheWrite: 2_000,
    output: 1_960,
    cost: 0.0004,
  }),
  usage("google/界é-very-long-model-name-2026", { cost: 0 }),
]);
const paint = (table, width) => createCostFramePainter().paint(table, theme, width);
const costCells = (line) => line.slice(1, -1).trim().split(/ {2,}/u);
const accentText = (line) =>
  styledText(line)
    .filter(([, style]) => style.includes(inks.accent))
    .map(([glyph]) => glyph)
    .join("")
    .trim();

for (const borderLabels of [true, false])
  test(`Cost keeps the shared frame and stays quiet (border labels=${borderLabels})`, (t) => {
    const previous = panelAppearance();
    applyPanelAppearance({ borderLabels });
    t.after(() => applyPanelAppearance(previous));
    for (const [name, table, modelCount] of [
      ["models", costTable(bill, 10), 3],
      ["cut", costTable(bill, 1), 1],
      ["single", costTable(costBill(bill.rows.slice(0, 1)), 10), 1],
      ["empty", costTable(costBill([]), 10), 0],
    ])
      for (const width of new Set([costWidth(table), 100, 60, 40, 30])) {
        const lines = paint(table, width);
        const where = `${name} at ${width}`;
        assertPanelRules(lines, { width, borderLabels, focused: false, where });
        assert.match(
          edgeLabel(lines, "top", borderLabels),
          /^─? +Usage · estimated cost .*✕/u,
          where,
        );
        const title = lines[borderLabels ? 0 : 1];
        assertAnsiStyle(title, "Usage", [1, inks.accent]);
        assertAnsiStyle(title, " · estimated cost", [inks.dim]);
        assertAnsiStyle(lines[0], "╭─", [inks.border]);
        for (const [glyph, style] of styledText(lines[0]).slice(2, -2))
          if (glyph === "─") assert.deepEqual(style, [inks.borderMuted], where);
        assertAnsiStyle(lines[0], "─╮", [inks.border]);
        assertAnsiStyle(lines.at(-1), "╰─", [inks.border]);
        assertAnsiStyle(lines.at(-1), "─╯", [inks.border]);
        const cells = lines.flatMap(styledText);
        assert.ok(!cells.some(([, style]) => style.includes(inks.borderAccent)), where);
        const firstModel = borderLabels ? 2 : 4;
        const labels = lines
          .slice(firstModel, firstModel + modelCount)
          .map((line) => costCells(stripTerminalSequences(line))[0]);
        assert.deepEqual(lines.map(accentText).filter(Boolean), ["Usage", ...labels], where);
      }
  });

test("Cost accents model labels but keeps usage buckets and the total neutral", () => {
  const rows = [
    usage("openai/gpt-mini"),
    usage("compaction/local/opus"),
    usage("compaction/unknown"),
    usage("compaction/unknown", { kind: "model" }),
    usage("tools"),
    usage("main · compact/summaries"),
  ];
  const table = costTable(costBill(rows), rows.length);
  const lines = paint(table, costWidth(table));
  for (const [label, style] of [
    ["gpt-mini", [inks.accent]],
    ["Agent compact · opus", [inks.accent]],
    ["Agent compact · unknown", [inks.muted]],
    ["unknown", [inks.accent]],
    ["tools", [inks.muted]],
    ["main · compact/summaries", [inks.muted]],
    ["Total", [1]],
  ]) {
    const row = lines.find((line) => stripTerminalSequences(line).startsWith(`│ ${label} `));
    assertAnsiStyle(row, label, style);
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
      "Usage · estimated cost",
      "a/opus: ↑142k (71.1%) ↓9.2k $2.104 · cache read 101k",
      "b/part: ↑142k+? ↓9.2k $2.104 · cache read 101k+?",
      "c/none: ↑41k (0.0%) ↓9.2k $2.104",
      "d/missing-input: ↑142k+? ↓9.2k $2.104 · cache read 101k",
      "Total: ↑467k+? ↓37k $8.416 · cache read 303k+?",
    ].join("\n"),
  );
});

test("Cost colors each cache share and the weighted total, not the price or the missing share", () => {
  const rows = [
    usage("a/one", { input: 5, cacheRead: 95 }),
    usage("a/two", { input: 20, cacheRead: 80 }),
    usage("a/three", { input: 0, cacheRead: 0 }),
  ];
  const thresholds = {
    cacheHitRate: {
      warningBelow: 91,
      criticalBelow: 85,
      colors: { normal: "accent", warning: "success", critical: "muted" },
    },
  };
  const table = costTable(costBill(rows), 3, thresholds);
  const calls = [];
  const palette = { ...theme, fg: (tone, text) => (calls.push([tone, text.trim()]), text) };
  const width = costWidth(table);
  const lines = createCostFramePainter().paint(table, palette, width);
  assert(lines.every((line) => visibleWidth(line) === width));
  assert.deepEqual(
    calls.filter(([, cell]) => cell.endsWith("%") || cell === "?"),
    [
      ["accent", "95.0%"],
      ["muted", "80.0%"],
      ["dim", "?"],
      ["success", "87.5%"],
    ],
  );
  assert.deepEqual(
    calls.filter(([, cell]) => cell.startsWith("$")).map(([tone]) => tone),
    ["text", "text", "text", "text"],
  );
});

test("repainting the same bill follows the live Pi role but preserves the Base16 index", () => {
  const ui = { cacheHitRate: { colors: { normal: "accent", warning: "orange" } } };
  const { thresholds } = resolveUsageThresholds({ user: { ui } });
  const rows = [
    usage("a/one", { input: 3, cacheRead: 97 }),
    usage("a/two", { input: 8, cacheRead: 92 }),
  ];
  const table = costTable(costBill(rows), 2, thresholds);
  const painter = createCostFramePainter();
  let accent = 4;
  const live = {
    ...theme,
    fg: (role, text) => (role === "accent" ? `\x1b[38;5;${accent}m${text}\x1b[39m` : text),
    style: (text, options) => styleText(text, options, "truecolor"),
  };
  for (accent of [4, 5, 4]) {
    const frame = painter.paint(table, live, 60).join("\n");
    assert.ok(frame.includes(`\x1b[38;5;${accent}m  97.0%\x1b[39m`), frame);
    assert.ok(frame.includes("\x1b[38;5;16m  92.0%\x1b[39m"), frame);
  }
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

test("Cost distinguishes its column labels even when dim and text look alike", () => {
  const table = costTable(bill, 10);
  const palette = { ...theme, fg: (_role, text) => text };
  const lines = createCostFramePainter().paint(table, palette, costWidth(table));
  const row = (text) => lines.find((line) => stripTerminalSequences(line).includes(text));
  const heading = row("CHR");
  const labels = stripTerminalSequences(heading).match(/Model.*Cost/u)[0];
  assertAnsiStyle(heading, labels, [1]);
  assert.ok(!styledText(row("opus")).some(([, style]) => style.includes(1)));
  assertAnsiStyle(row("Total"), "Total", [1]);
});

test("clipping Model keeps the Cost heading dim and bold", () => {
  const table = costTable(costBill([usage("a/model", { cost: 1 })]), 1);
  for (const width of [13, 14, 15, 16]) {
    const lines = paint(table, width);
    const header = lines.find((line) => /….*Cost/u.test(stripTerminalSequences(line)));
    assert.ok(header, `expected a clipped Model and whole Cost at ${width}`);
    const labels = stripTerminalSequences(header).slice(2, -2);
    assertAnsiStyle(header, labels, [1, inks.dim]);
  }
});

test("Cost shows every column at the width it asks for", () => {
  for (const [name, table] of [
    ["short names", costTable(costBill([usage("a/o3"), usage("b/gpt")]), 10)],
    ["one short name", costTable(costBill([usage("a/o3")]), 10)],
    ["namesakes", costTable(costBill([usage("a/opus"), usage("b/opus")]), 10)],
    ["long names", costTable(bill, 10)],
  ]) {
    const width = costWidth(table);
    const lines = paint(table, width);
    const header = lines.find((line) => stripTerminalSequences(line).includes("CHR"));
    assert.ok(header, name);
    assert.match(stripTerminalSequences(header), /│ Model +↑ +CHR +↓ +Cost │/u, name);
    for (const label of ["Model", "↑", "CHR", "↓", "Cost"])
      assertAnsiStyle(header, label, [1, inks.dim]);
    assert.doesNotMatch(stripTerminalSequences(lines.join("\n")), /…/u, name);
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
        .map(costCells);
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
      CHR: ["71.1%", "25.0%", "71.1%", "70.5%"],
      "↓": ["9.2k", "2.0k", "9.2k", "20k"],
      Cost: ["$2.104", "<$0.001", "$0.000", "$2.104"],
    };
    const figureCells = (line) => costCells(line).slice(1);
    for (let width = 5; width <= 60; width++) {
      const lines = paint(table, width).map((line) => stripTerminalSequences(line));
      const [heading, ...body] = lines
        .slice(borderLabels ? 1 : 3)
        .filter((line) => /^│/u.test(line));
      for (const line of [heading, ...body]) assert(line.endsWith("│"), `${width}: ${line}`);
      assert.equal(body.length, bill.rows.length + 1);
      const columns = figureCells(heading);
      assert.equal(columns.includes("Cost"), width >= 14, `${width}: ${heading}`);
      for (const [index, line] of body.entries())
        assert.deepEqual(
          figureCells(line),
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
  assert.match(heading, /^│ Model +↑ +CHR +↓ +Cost │$/u);
  for (const line of body) {
    assert.match(line, /^│ \S.* +[\d.]+k +\d+\.\d% +[\d.]+k +[<≥]?\$\d+\.\d{3} │$/u);
    assert.equal(right(line, "%"), right(heading, "R "), "CHR");
  }
  assert.match(lines.at(-3), /^├─+┤$/u, "one divider, right above the total");
  assert.equal(lines.filter((line) => line.startsWith("├")).length, 1);
  assert.match(lines.at(-2), /^│ Total +/u);
  assert(lines.some((line) => line.includes("<$0.001")));
});
