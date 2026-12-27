import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { APPROVAL_INDICATOR, HEALTH_INDICATOR } from "../../../src/shared/overlay-protocol.mjs";
import { resolveUsageThresholds } from "../../../src/settings/ui.ts";
import { cacheShares } from "../../support/cost-bill.mjs";

const { paintFooter } = await createJiti(import.meta.url).import(
  "../../../packages/lantern/footer-layout.ts",
);
const style = (text) => `\x1b[36m${text}\x1b[0m`;
const input = {
  width: 160,
  theme: { fg: (_tone, text) => style(text) },
  cwd: "/家/外",
  home: "/家",
  model: { id: "猫" },
  totals: { input: 12, output: 7, cacheRead: 0, cacheWrite: 0, cost: 2 },
  context: { tokens: 30, contextWindow: 60, percent: 50 },
  statuses: new Map([
    ["crew", `workers: ${style("設計")}`],
    [APPROVAL_INDICATOR, `approval: ${style("YOLO")}`],
    ["cost", style("独立")], // A foreign status key, not the Cost action.
    [HEALTH_INDICATOR, style("●")],
    ["job", style("構築")],
  ]),
};
const paint = (left, right, override) => paintFooter({ ...input, ...override }, { left, right });

function span(row, label, fields) {
  const offset = row.indexOf(label);
  assert.notEqual(offset, -1, label);
  return { x: visibleWidth(row.slice(0, offset)), width: visibleWidth(label), ...fields };
}

test("plain footer metadata drops controls before styling and keeps published status styling", () => {
  const { row } = paint(["location", "model"], ["status:job"], {
    cwd: "/家/外\u0000側",
    branch: "main\u202e",
    model: { id: "猫\u007f", reasoning: true },
    thinkingLevel: "lo\nw",
    route: { id: "犬\u0007", thinkingLevel: "med\u0085ium" },
  });
  assert.match(plain(row), /^~\/外側 \(main\) · 猫\/lo w → 犬\/med ium +構築$/u);
  assert(row.includes(style("構築")));
  for (const control of "\u0000\u0007\u007f\u0085\u202e") assert(!row.includes(control));
});

test("wildcard consumes only remaining ordinary statuses across both sides; hits follow the fitted row", () => {
  const { row, hits } = paint(
    ["otherStatuses", "cost", "health"],
    ["model", "status:cost", "location", "context", "approval"],
  );
  const text = plain(row);
  const lhs = "workers: 設計 · 構築 · ↑12 (0.0%) ↓7 $2.000 · ●";
  const rhs = "猫 · 独立 · ~/外 · 30/60 ███░░░ 50% · YOLO";
  assert.equal(text, lhs + " ".repeat(input.width - visibleWidth(lhs + rhs)) + rhs);
  assert.ok(
    row.includes(`workers: ${style("設計")}`),
    "an unnamed status keeps its publisher's label and styling",
  );
  assert.ok(row.includes(style("YOLO")), "explicit approval keeps the warning styling");
  assert.deepEqual(hits, [
    span(text, "workers: 設計", { key: "crew" }),
    span(text, "構築", { key: "job" }),
    span(text, "↑12 (0.0%)", { key: undefined }),
    span(text, "↓7", { key: undefined }),
    span(text, "$2.000", { key: undefined }),
    span(text, "●", { key: HEALTH_INDICATOR }),
    span(text, "独立", { key: "cost" }),
    span(text, "30/60 ███░░░ 50%", { context: true }),
    span(text, "YOLO", { key: APPROVAL_INDICATOR }),
  ]);
});

test("the cache hit tint uses the raw percentage and never rounds across bands", () => {
  const tones = { error: 31, warning: 33, success: 32 };
  const theme = { fg: (tone, text) => `\x1b[${tones[tone] ?? 37}m${text}\x1b[0m` };
  for (const [read, label, color] of cacheShares) {
    const totals = { ...input.totals, input: 10_000 - read, cacheRead: read };
    const { row, hits } = paint(["cost"], [], { totals, theme });
    const text = plain(row);
    assert.ok(row.includes(theme.fg(color, `(${label})`)), row);
    assert.deepEqual(hits[0], span(text, `↑10k (${label})`, { key: undefined }));
    const compact = paint(["cost"], [], { totals, width: visibleWidth(text.trim()) - 1 });
    assert.equal(plain(compact.row).trim(), "↑10k ↓7 $2.000");
    assert.deepEqual(compact.hits[0], { x: 0, width: 4, key: undefined });
  }
});

function usageSettings(ui) {
  const { thresholds, warnings } = resolveUsageThresholds({ user: { ui } });
  assert.deepEqual(warnings, []);
  return thresholds;
}

test("both metrics have independent colors for every band, but not for unknown readings", () => {
  const thresholds = usageSettings({
    cacheHitRate: {
      warningBelow: 57,
      criticalBelow: 50,
      colors: { normal: "accent", warning: "muted", critical: "warning" },
    },
    contextUsage: {
      warningAt: 50,
      criticalAt: 60,
      colors: { normal: "muted", warning: "accent", critical: "text" },
    },
  });
  for (const [percent, contextTone, cacheRead, cacheTone] of [
    [49.9, "muted", 57, "accent"],
    [50, "accent", 50, "muted"],
    [60, "text", 49, "warning"],
    [null, "dim", null, undefined],
  ]) {
    const calls = [];
    const theme = { fg: (tone, text) => (calls.push([tone, text]), style(text)) };
    const context = {
      tokens: percent === null ? null : percent * 10,
      contextWindow: 1000,
      percent,
    };
    const totals = {
      ...input.totals,
      input: 100 - (cacheRead ?? 0),
      cacheRead: cacheRead ?? 0,
      promptPartial: cacheRead === null,
    };
    const { row } = paint(["context", "cost"], [], { context, totals, theme, thresholds });
    assert.equal(calls.find(([, text]) => text.includes("/1.0k"))[0], contextTone);
    assert.equal(calls.find(([, text]) => text.startsWith("("))?.[0], cacheTone);
    if (percent === 49.9) assert.match(plain(row), /49% · ↑100 \(57\.0%\)/);
    if (cacheRead === null) assert.doesNotMatch(plain(row), /%/);
  }
});

test("a Pi sample exactly on a custom boundary stays in the same band in Context and the footer", async () => {
  const { contextUsage } = await createJiti(import.meta.url).import(
    "../../../packages/lantern/context-rows.ts",
  );
  const thresholds = usageSettings({
    contextUsage: { warningAt: 57, colors: { normal: "accent" } },
  });
  const tint = (color, text) => `<${color}>${text}</${color}>`;
  for (const [tokens, share, color] of [
    [5699, "56%", "accent"],
    [5700, "57%", "warning"],
  ]) {
    const context = { tokens, contextWindow: 10000, percent: (tokens / 10000) * 100 };
    const { row } = paint(["context"], [], { context, thresholds, theme: { fg: tint } });
    assert.ok(row.includes(tint(color, `5.7k/10k ███░░░ ${share}`)), row);
    assert.equal(
      contextUsage({ usage: context }, tint, thresholds),
      `5.7k/10k ${tint(color, share)}`,
    );
  }
});

test("large context counts do not round up into an alert even when Pi reports the limit", () => {
  const fg = (tone, text) => `<${tone}>${text}</${tone}>`;
  for (const [tokens, contextWindow, expected] of [
    [1_400_000_000_000_002, 2_000_000_000_000_003, "69%</success>"],
    [1_800_000_000_000_008, 2_000_000_000_000_009, "89%</warning>"],
    [1_800_000_000_000_009, 2_000_000_000_000_010, "90%</error>"],
  ]) {
    const context = { tokens, contextWindow, percent: (tokens / contextWindow) * 100 };
    const { row } = paint(["context"], [], { context, theme: { fg } });
    assert.ok(row.trim().endsWith(expected), row);
  }
});

test("limits at the ends of the scale do not round partial occupancy to zero or full", () => {
  const thresholds = usageSettings({ contextUsage: { warningAt: 1, criticalAt: 100 } });
  for (const [tokens, label] of [
    [9, "<1%"],
    [999, ">99%"],
  ]) {
    const context = { tokens, contextWindow: 1000, percent: tokens / 10 };
    assert(
      plain(paint(["context"], [], { context, thresholds }).row)
        .trim()
        .endsWith(label),
    );
  }
});

test("compaction keeps the occupancy tint separate from the progress estimate", () => {
  const thresholds = usageSettings({ contextUsage: { warningAt: 65, colors: { normal: "text" } } });
  const progress = {
    barText: ">====< ≈99% 5s",
    text: "⠛ ≈99% 5s",
    frame: "⠛",
    duration: "5s",
    percent: 99,
  };
  const fg = (tone, text) => `<${tone}>${text}</${tone}>`;
  for (const [tokens, tone] of [
    [30, "text"],
    [65, "warning"],
    [90, "error"],
  ]) {
    const context = { tokens, contextWindow: 100, percent: tokens };
    const { row } = paint(["context"], [], { thresholds, context, progress, theme: { fg } });
    assert.equal(row.trim(), `${fg(tone, `${tokens}/100`)} ${fg("accent", progress.barText)}`);
  }
});

test("unknown context occupancy is not an empty bar, even during compaction", () => {
  const context = { tokens: null, contextWindow: 200_000, percent: null };
  for (const progress of [
    undefined,
    { barText: "  ||   1s", text: "⢀ 1s", frame: "⢀", duration: "1s" },
  ]) {
    const { row, hits } = paint(["context"], [], { context, progress });
    const label = `?/200k ${progress?.barText ?? "?"}`;
    assert.equal(plain(row).trim(), label);
    assert.deepEqual(hits, [{ x: 0, width: visibleWidth(label), context: true }]);
  }
  const zero = paint(["context"], [], { context: { ...context, tokens: 0, percent: 0 } });
  assert.equal(plain(zero.row).trim(), "0/200k ░░░░░░ 0%");
});

test("named status before wildcard, optional absences and no implicit status tray", () => {
  const { row, hits } = paint(
    ["status:job", "context", "status:missing"],
    ["cost", "otherStatuses"],
    { totals: undefined, context: undefined },
  );
  assert.match(plain(row), /^構築 +workers: 設計 · approval: YOLO · 独立 · ●$/);
  assert.deepEqual(
    hits.map((hit) => hit.key),
    ["job", "crew", APPROVAL_INDICATOR, "cost", HEALTH_INDICATOR],
  );
  assert.deepEqual(paint(["health"], ["status:missing"], { width: 1 }), {
    row: style("●"),
    hits: [{ x: 0, width: 1, key: HEALTH_INDICATOR }],
  });
  assert.deepEqual(paint([], ["status:job"], { width: 4 }), {
    row: style("構築"),
    hits: [{ x: 0, width: 4, key: "job" }],
  });
});

test("right and last painted items take precedence; two-cell statuses and gutters have exact boundaries", () => {
  const recipeLeft = ["approval", "context"];
  const recipeRight = ["health", "status:job"];
  for (const width of [4, 5, 6, 7]) {
    const { row, hits } = paint(recipeLeft, recipeRight, { width });
    assert.equal(plain(row), " ".repeat(width - 4) + "構築");
    assert.deepEqual(hits, [{ x: width - 4, width: 4, key: "job" }]);
  }
  // Unlike an absent right-hand status, a present but unfittable run still
  // reserves the one-cell gutter; it cannot acquire a hidden hit.
  assert.deepEqual(paint(["health"], ["status:job"], { width: 1 }), { row: " ", hits: [] });
  const { row, hits } = paint(recipeLeft, recipeRight, { width: 8 });
  assert.equal(plain(row), "● · 構築");
  assert.deepEqual(hits, [
    { x: 0, width: 1, key: HEALTH_INDICATOR },
    { x: 4, width: 4, key: "job" },
  ]);
  const reversed = paint([], ["status:job", "health"], { width: 4 });
  assert.equal(plain(reversed.row), "   ●");
  assert.deepEqual(reversed.hits, [{ x: 3, width: 1, key: HEALTH_INDICATOR }]);
});

test("a one-cell health fallback keeps the fitting suffix and its hit targets", () => {
  const statuses = new Map([
    ["job", style("OK")],
    [APPROVAL_INDICATOR, `approval: ${style("YOLO")}`],
    [HEALTH_INDICATOR, style("● long diagnostic")],
  ]);
  const right = ["status:job", "approval", "health"];
  const wide = paint([], right, { width: 13, statuses });
  assert.equal(plain(wide.row), "OK · YOLO · ●");
  assert.deepEqual(wide.hits, [
    { x: 0, width: 2, key: "job" },
    { x: 5, width: 4, key: APPROVAL_INDICATOR },
    { x: 12, width: 1, key: HEALTH_INDICATOR },
  ]);
  const narrow = paint([], right, { width: 8, statuses });
  assert.equal(plain(narrow.row), "YOLO · ●");
  assert.deepEqual(narrow.hits, [
    { x: 0, width: 4, key: APPROVAL_INDICATOR },
    { x: 7, width: 1, key: HEALTH_INDICATOR },
  ]);

  const noApproval = paint([], ["status:job", "health"], { width: 8, statuses });
  assert.equal(plain(noApproval.row), "  OK · ●");
  assert.deepEqual(noApproval.hits, [
    { x: 2, width: 2, key: "job" },
    { x: 7, width: 1, key: HEALTH_INDICATOR },
  ]);
});

test("an orphan emoji modifier in right-hand chrome cannot borrow gutter cells and displace the next hit", () => {
  const { row, hits } = paint([], ["model", "status:job"], {
    width: 16,
    model: { id: "🏿hi" },
    statuses: new Map([["job", style("構築")]]),
  });
  assert.equal(plain(row), " ".repeat(12) + "構築");
  assert.deepEqual(hits, [{ x: 12, width: 4, key: "job" }]);
});

test("a subagents status is an ordinary status, placed by name or with the others", () => {
  const statuses = new Map([["subagents", "2 running agents"]]);
  for (const side of [["otherStatuses"], ["status:subagents"]])
    assert.match(plain(paint(side, [], { statuses }).row), /2 running agents/);
});
