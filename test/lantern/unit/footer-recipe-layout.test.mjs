import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { APPROVAL_INDICATOR, HEALTH_INDICATOR } from "../../../src/shared/overlay-protocol.mjs";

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
  assert.match(plain(row), /^~\/外側 \(main\) · 猫 \(lo w\) → 犬 \(med ium\) +構築$/u);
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
  const rhs = "猫 · 独立 · ~/外 · 30/60 ███░░░ 50.0% · YOLO";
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
    span(text, "30/60 ███░░░ 50.0%", { context: true }),
    span(text, "YOLO", { key: APPROVAL_INDICATOR }),
  ]);
});

test("unknown context occupancy is not an empty bar, even during compaction", () => {
  const context = { tokens: null, contextWindow: 200_000, percent: null };
  for (const progress of [undefined, { text: "⣿ 1s", frame: "⣿", duration: "1s" }]) {
    const { row, hits } = paint(["context"], [], { context, progress });
    const label = `?/200k ${progress?.text ?? "?"}`;
    assert.equal(plain(row).trim(), label);
    assert.deepEqual(hits, [{ x: 0, width: visibleWidth(label), context: true }]);
  }
  const zero = paint(["context"], [], { context: { ...context, tokens: 0, percent: 0 } });
  assert.equal(plain(zero.row).trim(), "0/200k ░░░░░░ 0.0%");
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
