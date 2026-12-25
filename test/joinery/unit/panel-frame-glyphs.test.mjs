import test from "node:test";
import assert from "node:assert/strict";
import {
  PANEL_FRAME,
  panelRule,
  panelSide,
} from "../../../packages/joinery/internal/panel-frame.mjs";

test("panel frame preserves its glyphs and theme roles", () => {
  const theme = { fg: (role, text) => `${role}:${text}` };
  assert.equal(panelRule(theme, 5, "top"), "borderAccent:╭─borderMuted:─borderAccent:─╮");
  assert.equal(panelRule(theme, 2, "bottom"), "borderAccent:╰╯");
  assert.equal(panelRule(theme, 4, "divider"), "borderMuted:├──┤");
  assert.equal(panelRule(theme, 0, "top"), "");
  assert.equal(panelRule(theme, 1, "top"), "borderMuted:─");
  assert.equal(panelRule(theme, 1, "divider"), "borderMuted:─");
  assert.equal(panelSide(theme), `borderMuted:${PANEL_FRAME.v}`);
});
