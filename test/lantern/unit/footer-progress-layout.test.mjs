import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { APPROVAL_INDICATOR, HEALTH_INDICATOR } from "../../../src/shared/overlay-protocol.mjs";
import { TEST_FOOTER } from "../../support/footer-recipe.mjs";

const jiti = createJiti(import.meta.url);
const { CompactionHistory, CompactionProgress } = await jiti.import(
  "../../../packages/lantern/compaction-progress.ts",
);
const { paintFooter } = await jiti.import("../../../packages/lantern/footer-layout.ts");

test("an active estimate falls back to a clickable frame and clock when the percent is too wide", () => {
  const modelKey = "synthetic/model";
  const history = new CompactionHistory();
  history.recordCompaction(modelKey, 115, 1_000);
  let now = 0;
  const observer = new CompactionProgress(() => now, history);
  observer.start({ modelKey, previousOutputTokens: 50 }); // A 500 ms estimate.
  now = 5_001;
  const progress = observer.snapshot();
  assert.equal(progress.text, "⠛ ≈1000% 5s");

  const width = 4 + visibleWidth(" ↑2.1k (95.2%) ↓80 $0.000 · manual · ●");
  const { row, hits } = paintFooter(
    {
      width,
      theme: { fg: (_tone, text) => `\x1b[36m${text}\x1b[0m` },
      totals: { input: 100, output: 80, cacheRead: 2000, cacheWrite: 0, cost: 0 },
      context: { tokens: 357421, contextWindow: 500000, percent: 71.4842 },
      cwd: "/synthetic/project",
      home: undefined,
      branch: undefined,
      model: { id: "model" },
      thinkingLevel: undefined,
      route: undefined,
      statuses: [
        [APPROVAL_INDICATOR, "approval: manual"],
        [HEALTH_INDICATOR, "●"],
      ],
      progress,
    },
    TEST_FOOTER,
  );
  assert.equal(visibleWidth(row), width);
  assert.match(stripVTControlCharacters(row), /^⠛ 5s ↑/);
  // The exact painted span is clickable; the adjoining gutter (x=4) is
  // excluded and the next glyph starts the distinct usage hit (x=5).
  assert.deepEqual(
    hits.filter((hit) => hit.context),
    [{ x: 0, width: 4, context: true }],
  );
  assert.equal(hits[1]?.x, 5);
});

const active = {
  theme: { fg: (_, text) => text },
  context: { tokens: 100, contextWindow: 200, percent: 50 },
  cwd: "/" + "project".repeat(8),
  statuses: [["build", "OK"]],
  progress: { frame: "⢀", duration: "1s", text: "⢀ 1s", barText: "  ||   1s" },
};

test("the fold replaces occupancy, downshifts at one cell short and keeps its clock on resize", () => {
  let now = 0;
  const history = new CompactionHistory();
  history.recordCompaction("brief", 115, 1_000);
  const observer = new CompactionProgress(() => now, history);
  const context = { tokens: 96_000, contextWindow: 128_000, percent: 75 };
  const recipe = { left: ["context"], right: ["status:build"] };
  const paint = (width) =>
    paintFooter(
      { ...active, context, width, progress: observer.snapshot(), summaryModel: "brief" },
      recipe,
    );
  const wide = "96k/128k >====< ≈12% 0s";
  const exact = visibleWidth(`${wide} OK`);
  const width = exact + visibleWidth(" → brief");
  const idle = paint(width);
  assert.match(idle.row, /^96k\/128k █████░ 75% +OK$/u);
  observer.start({ modelKey: "brief", previousOutputTokens: 500 });
  now = 625;
  assert.equal(paint(exact).row, `${wide} OK`);
  assert.equal(paint(exact - 1).row, "96k/128k ⣀ ≈12% 0s     OK");
  const first = paint(width);
  assert.equal(first.row, `${wide} → brief OK`);
  assert.deepEqual(first.hits, [
    { x: 0, width: width - 3, context: true },
    { x: width - 2, width: 2, key: "build" },
  ]);
  now = 1_000;
  assert.equal(paint(exact - 1).row, "96k/128k ⢀ ≈20% 1s     OK");
  const later = paint(width);
  assert.equal(later.row, "96k/128k   ||   ≈20% 1s → brief OK");
  assert.deepEqual(later.hits, first.hits, "fold padding cannot move either click target");
  observer.finish(false);
  assert.deepEqual(paint(width), idle);
});

test("a summary label never crowds either side and belongs to the context hit", () => {
  for (const recipe of [
    { left: ["location"], right: ["context"] },
    { left: ["context"], right: ["location"] },
  ]) {
    const paint = (width, summaryModel) => paintFooter({ ...active, width, summaryModel }, recipe);
    for (const width of [1, 10, 70, 80]) assert.deepEqual(paint(width, "summary"), paint(width));
    const { row, hits } = paint(100, "summary");
    assert.equal(visibleWidth(row), 100);
    assert.ok(row.includes(active.cwd));
    const [{ x, width, context }] = hits;
    assert.ok(context);
    assert.equal(row.slice(x, x + width), "100/200   ||   1s → summary");
  }
});

test("summary labels are plain, independent cells and leave the next status clickable", () => {
  const recipe = { left: ["context", "status:build"], right: [] };
  const paint = (summaryModel, width = 100) =>
    paintFooter({ ...active, width, summaryModel }, recipe);
  const idle = { ...active, width: 100, progress: undefined };
  assert.deepEqual(
    paintFooter({ ...idle, summaryModel: "summary" }, recipe),
    paintFooter(idle, recipe),
  );
  for (const unsafe of ["\u0301model", "🏻model", "model\u0600", "\x1b[32m\u202e"]) {
    assert.deepEqual(paint(unsafe), paint());
  }
  const { row, hits } = paint("\x1b[32mＡＩ\x1b[0m\n\u202emodel");
  assert.ok(row.includes("100/200   ||   1s → ＡＩ model · OK"), row);
  const end = visibleWidth(row.split(" · OK")[0]);
  assert.equal(hits[0].width, end);
  assert.equal(hits[1].x, end + 3);
  assert.equal(hits[1].key, "build");
  assert.equal(visibleWidth(row), 100);

  const long = "summary".repeat(10);
  const base = visibleWidth(paint().row.trimEnd()) + " → ".length;
  assert.deepEqual(paint(long, base + 11), paint(undefined, base + 11));
  for (const room of [12, 50]) {
    const { row } = paint(long, base + room);
    assert.equal(visibleWidth(row), base + room);
    const label = stripVTControlCharacters(row).split(" → ")[1].split(" · OK")[0];
    assert.equal(label, long.slice(0, Math.min(room, 36) - 1) + "…");
  }
});
