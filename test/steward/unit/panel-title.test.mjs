import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  panelCloseHit,
  panelRule,
  panelTitleRow,
} from "../../../packages/joinery/internal/panel-frame.mjs";
import { panelTitleRows } from "../../../dist/packages/steward/ui/panel-frame.js";

const theme = { fg: (_color, text) => text, bold: (text) => text };
const metrics = {
  clip: (text, columns) => truncateToWidth(text, columns, "…"),
  width: visibleWidth,
};

for (const width of [0, 1, 2, 3, 4, 8, 9, 10, 11, 12, 24, 64])
  for (const title of ["Stats", "用量 · 👩‍💻", "a very long title that must be clipped"])
    test(`shared title frame preserves width and close placement: ${width}/${title}`, () => {
      const row = panelTitleRow(theme, width, title, metrics, true);
      assert.equal(row, panelTitleRows(theme, width, title, true)[0]);
      // Exactly the requested width: narrow edges degrade instead of overflowing.
      assert.equal(visibleWidth(row), width);
      if (width >= 4) assert(row.startsWith("╭─"));
      const close = panelCloseHit(width);
      if (close) {
        assert(row.endsWith(" ✕ ─╮"));
        assert.equal(close.x, width - 4);
        assert.equal(close.width, 1);
      } else assert(!row.includes("✕"));
    });

for (const [themeName, ruleTheme] of [
  ["plain", theme],
  ["ANSI", { fg: (color, text) => `\x1b[${color === "borderMuted" ? 2 : 34}m${text}\x1b[39m` }],
])
  for (const [kind, left, right, color] of [
    ["top", "╭", "╮", "borderAccent"],
    ["bottom", "╰", "╯", "borderAccent"],
    ["divider", "├", "┤", "borderMuted"],
  ])
    for (const width of [-3, 0, 1, 2, 24])
      test(`shared rule preserves width and complete framing: ${themeName}/${kind}/${width}`, () => {
        const row = panelRule(ruleTheme, width, kind);
        const expected = width <= 0 ? "" : width === 1 ? "─" : left + "─".repeat(width - 2) + right;
        assert.equal(visibleWidth(row), Math.max(0, width));
        assert.equal(stripTerminalSequences(row), expected);
        // Styling stays whole, with the kind's original color and no clipped controls.
        assert.equal(row, width <= 0 ? "" : ruleTheme.fg(color, expected));
        assert(!row.includes("✕"));
        if (width >= 2) {
          assert(expected.startsWith(left));
          assert(expected.endsWith(right));
        }
      });

test("close hover emphasizes only the glyph without changing text, width or hit columns", () => {
  const styled = {
    fg: (color, text) =>
      `\x1b[${color === "accent" ? 36 : color === "muted" ? 2 : 34}m${text}\x1b[39m`,
    bold: (text) => `\x1b[1m${text}\x1b[22m`,
  };
  for (const width of [0, 1, 8, 9, 10, 11, 24, 64]) {
    const idle = panelTitleRow(styled, width, "用量 · 👩‍💻", metrics, true);
    const hovered = panelTitleRow(styled, width, "用量 · 👩‍💻", metrics, true, true);
    assert.equal(stripTerminalSequences(hovered), stripTerminalSequences(idle));
    assert.equal(visibleWidth(hovered), width);
    if (panelCloseHit(width)) {
      assert.notEqual(hovered, idle);
      assert(hovered.includes("\x1b[36m\x1b[1m✕\x1b[22m\x1b[39m"));
      assert(idle.includes("\x1b[2m✕\x1b[39m"));
    } else assert.equal(hovered, idle, "no hover for an absent close control");
  }
});
