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
  assert.equal(progress.text, "⣿ ≈1000% 5s");

  // The 37-column usage/status group and its gutter leave four cells for Context.
  const width = 42;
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
  assert.match(stripVTControlCharacters(row), /^⣿ 5s ↑/);
  // The exact painted span is clickable; the adjoining gutter (x=4) is
  // excluded and the next glyph starts the distinct usage hit (x=5).
  assert.deepEqual(
    hits.filter((hit) => hit.context),
    [{ x: 0, width: 4, context: true }],
  );
  assert.equal(hits[1]?.x, 5);
});
