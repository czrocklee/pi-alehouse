import test from "node:test";
import assert from "node:assert/strict";
import {
  PANEL_FRAME,
  panelRule,
  panelSide,
} from "../../../packages/joinery/internal/panel-frame.mjs";

test("panel frame preserves its glyphs and theme roles", () => {
  const theme = { fg: (role, text) => Array.from(text, (glyph) => `${role}:${glyph}`).join("") };
  const accent = (text) => theme.fg("borderAccent", text);
  const muted = (text) => theme.fg("borderMuted", text);
  assert.equal(panelRule(theme, 5, "top"), accent("╭─") + muted("─") + accent("─╮"));
  assert.equal(panelRule(theme, 2, "bottom"), accent("╰╯"));
  assert.equal(panelRule(theme, 4, "divider"), muted("├──┤"));
  assert.equal(panelRule(theme, 0, "top"), "");
  assert.equal(panelRule(theme, 1, "top"), muted("─"));
  assert.equal(panelRule(theme, 1, "divider"), muted("─"));
  assert.equal(panelSide(theme), muted(PANEL_FRAME.v));
});
