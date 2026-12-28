import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { panelChrome } from "../../../dist/packages/joinery/controls.js";
import { renderAgentsPanelFrame } from "../../../dist/packages/steward/ui/agents-panel-layout.js";
import {
  panelAppearance,
  panelChromeCloseHit,
  applyPanelAppearance,
} from "../../../packages/joinery/internal/panel-chrome.mjs";
import {
  frameGlyphs,
  panelRule,
  panelSide,
} from "../../../packages/joinery/internal/panel-frame.mjs";

const { labelRows, titleRows } = panelChrome;
const theme = { fg: (_color, text) => text, bold: (text) => text };
const ordinary = { top: false, bottom: false, left: false, right: false };
const edges = { ...ordinary, top: true, bottom: true, right: true };
const closable = { closable: true, edges };
const label = "─│╭╮╰╯─";
const styledLabel = `\x1b[4m${label}\x1b[24m`;

function usePlacement(t, onBorder) {
  const previous = panelAppearance().borderLabels;
  t.after(() => applyPanelAppearance({ borderLabels: previous }));
  applyPanelAppearance({ borderLabels: onBorder });
}

test("glyph selection joins every corner to its two independently emphasized edges", () => {
  const keys = ["tl", "tr", "bl", "br", "top", "bottom", "left", "right", "ml", "mr"];
  const all = { top: true, bottom: true, left: true, right: true };
  for (const [mask, expected] of [
    [undefined, "╭╮╰╯──││├┤"],
    [ordinary, "╭╮╰╯──││├┤"],
    [{ ...ordinary, top: true }, "╒╕╰╯═─││├┤"],
    [{ ...ordinary, bottom: true }, "╭╮╘╛─═││├┤"],
    [{ ...ordinary, left: true }, "╓╮╙╯──║│╟┤"],
    [{ ...ordinary, right: true }, "╭╖╰╜──│║├╢"],
    [all, "╔╗╚╝══║║╟╢"],
  ]) {
    assert.deepEqual(
      frameGlyphs(mask),
      Object.fromEntries(keys.map((key, i) => [key, expected[i]])),
    );
  }
});

test("rules use themed one-cell glyphs and divider horizontals stay thin", () => {
  const styled = { fg: (role, text) => Array.from(text, (glyph) => `${role}:${glyph}`).join("") };
  const accent = (text) => styled.fg("borderAccent", text);
  const muted = (text) => styled.fg("borderMuted", text);
  assert.equal(panelRule(styled, 5, "top", edges), accent("╒═") + muted("═") + accent("═╗"));
  assert.equal(panelRule(styled, 1, "top", edges), muted("═"));
  assert.equal(panelRule(styled, 0, "top", edges), "");
  assert.equal(panelRule(styled, 5, "divider", edges), muted("├───╢"));
  assert.equal(panelRule(styled, 1, "divider", edges), muted("─"));
  assert.equal(panelSide(styled, edges), muted("│"));
  assert.equal(panelSide(styled, edges, "right"), muted("║"));
  assert.equal(panelChrome.rule(theme, 5, "bottom", { edges }), "╘═══╝");
});

test("border chrome emphasizes only its own edges, fills and flush pads", (t) => {
  usePlacement(t, true);
  const flush = { start: true, end: true };
  const footer = `╘══${styledLabel}══════╝`;
  assert.deepEqual(labelRows(theme, 17, styledLabel, "bottom", { flush, edges }), [footer]);
  assert.equal(
    labelRows(theme, 18, styledLabel, "top", { ...closable, flush })[0],
    `╒══${styledLabel} ══ ✕ ═╗`,
  );
  assert.equal(labelRows(theme, 5, styledLabel, "bottom", { flush, edges })[0], "╘═══╝");
  assert.deepEqual(titleRows(theme, 18, label, closable), [`╒═ ${label} ══ ✕ ═╗`]);
  assert.deepEqual(titleRows(theme, 2, label, closable), ["╒╗"]);
  const [, row] = renderAgentsPanelFrame(theme, {
    width: 12,
    title: "",
    body: [styledLabel],
    footer: { text: "" },
    hovered: false,
    insetFooter: false,
    edges,
  });
  assert.equal(row, `│ ${styledLabel}  ║`);
});

test("inset chrome keeps arbitrary box drawing in labels and uses separate side glyphs", (t) => {
  usePlacement(t, false);
  assert.deepEqual(labelRows(theme, 17, styledLabel, "bottom", { edges }), [
    `├${"─".repeat(15)}╢`,
    `│ ${styledLabel}       ║`,
    `╘${"═".repeat(15)}╝`,
  ]);
  assert.deepEqual(titleRows(theme, 18, label, closable), [
    `╒${"═".repeat(16)}╗`,
    `│ ${label}     ✕  ║`,
    `├${"─".repeat(16)}╢`,
  ]);
  assert.deepEqual(titleRows(theme, 2, label, closable), ["╒╗", "│║", "├╢"]);
});

for (const onBorder of [true, false])
  test(`emphasis preserves widths and close hit geometry (${onBorder ? "border" : "inset"})`, (t) => {
    usePlacement(t, onBorder);
    for (let width = 0; width <= 24; width++) {
      const options = { ...closable, closeHovered: true };
      const titles = titleRows(theme, width, label, options);
      const inlays = labelRows(theme, width, styledLabel, "top", options);
      const hit = panelChromeCloseHit(width);
      for (const rows of [titles, inlays]) {
        assert.equal(rows.length, onBorder ? 1 : 3);
        assert.ok(rows.every((row) => visibleWidth(row) === width));
        const row = stripTerminalSequences(rows[onBorder ? 0 : 1]);
        if (width >= 9) {
          assert.deepEqual(hit, { x: width - 4, y: onBorder ? 0 : 1, width: 1 });
          assert.equal(row.indexOf("✕"), hit.x);
        } else {
          assert.equal(hit, undefined);
          assert.ok(!row.includes("✕"));
        }
      }
    }
  });
