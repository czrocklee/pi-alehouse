import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { PANEL_FRAME, panelCloseHit } from "../../../packages/joinery/internal/panel-frame.mjs";
import { panelInlayWidth } from "../../../packages/joinery/internal/panel-chrome.mjs";
import { panelChrome } from "../../../dist/packages/joinery/controls.js";
import { renderAgentsPanelFrame } from "../../../dist/packages/steward/ui/agents-panel-layout.js";

const { labelRows, titleRows } = panelChrome;
const closable = { closable: true };

const record = () => {
  const colors = new Map();
  const theme = {
    fg: (color, text) => {
      colors.set(color, (colors.get(color) ?? "") + text);
      return text;
    },
    bold: (text) => text,
  };
  return { colors, theme };
};

test("panel chrome has rounded accent corners with muted spans and sides", () => {
  const { colors, theme } = record();
  const top = titleRows(theme, 24, "Worker routing")[0];
  assert.match(top, new RegExp(`^${PANEL_FRAME.tl}${PANEL_FRAME.h}`));
  assert.match(top, new RegExp(`${PANEL_FRAME.tr}$`));
  assert.ok(top.includes(" Worker routing "));
  assert.equal(colors.get("borderAccent"), "╭──╮");
  assert.equal(colors.get("borderMuted"), "─".repeat(4));
  assert.equal(colors.get("accent").trim(), "Worker routing");
  assert.equal(visibleWidth(top), 24);

  colors.clear();
  const [, row] = renderAgentsPanelFrame(theme, {
    width: 12,
    title: "",
    body: ["hello"],
    footer: { text: "" },
    hovered: false,
    insetFooter: false,
  });
  assert.equal(row[0], PANEL_FRAME.v);
  assert.equal(row.at(-1), PANEL_FRAME.v);
  assert.ok(colors.get("borderMuted").includes(PANEL_FRAME.v));
  assert.equal(visibleWidth(row), 12);

  colors.clear();
  const divider = panelChrome.rule(theme, 24, "divider");
  assert.match(divider, new RegExp(`^${PANEL_FRAME.ml}${PANEL_FRAME.h}+${PANEL_FRAME.mr}$`));
  assert.equal(colors.get("borderMuted"), divider);

  colors.clear();
  const bottom = panelChrome.rule(theme, 24, "bottom");
  assert.match(bottom, new RegExp(`^${PANEL_FRAME.bl}${PANEL_FRAME.h}+${PANEL_FRAME.br}$`));
  assert.equal(colors.get("borderAccent"), "╰──╯");
  assert.equal(colors.get("borderMuted"), "─".repeat(20));
  assert.equal(panelChrome.side(theme), PANEL_FRAME.v);
});

test("an inlaid edge keeps the same outer colors and never leaves the box open", () => {
  const { colors, theme } = record();
  for (const width of [20, 40, 80]) {
    colors.clear();
    const top = labelRows(theme, width, "reviewer  ⠋ running", "top")[0];
    const bottom = labelRows(theme, width, "1/1 agents", "bottom")[0];
    assert.equal(visibleWidth(top), width);
    assert.equal(visibleWidth(bottom), width);
    assert.match(top, new RegExp(`^${PANEL_FRAME.tl}${PANEL_FRAME.h} `));
    assert.match(bottom, new RegExp(`^${PANEL_FRAME.bl}${PANEL_FRAME.h} `));
    assert.doesNotMatch(top, / {3}/);
    assert.doesNotMatch(bottom, / {3}/);
    assert.equal(colors.get("borderAccent"), "╭──╮╰──╯");
    const spans = top.slice(2, -2) + bottom.slice(2, -2);
    assert.equal(colors.get("borderMuted"), spans.replaceAll(/[^─]/gu, ""));
    assert.equal(colors.size, 2);
  }
});

test("inlays and titles are cut with a one-cell ellipsis", () => {
  const { theme } = record();
  const line = labelRows(theme, 20, "long-label-".repeat(10), "top")[0];
  assert.ok(line.includes("…"), line);
  assert.ok(!line.includes("..."), line);
  assert.equal(visibleWidth(line), 20);
  assert.ok(titleRows(theme, 20, "long-label-".repeat(10))[0].includes("…"));
});

test("a filled closable inlay keeps exactly one space before ✕ without shifting its hit area", () => {
  const { theme } = record();
  const styled = { ...theme, fg: (_color, text) => `\u001b[36m${text}\u001b[39m` };
  for (const th of [theme, styled])
    for (const width of [9, 14, 24, 40, 80]) {
      const room = panelInlayWidth(width, "top", true);
      for (const caption of [
        PANEL_FRAME.h.repeat(room),
        "x".repeat(Math.max(0, room - 1)),
        "x".repeat(room + 10),
        "标题".repeat(40),
        "",
      ]) {
        const top = labelRows(th, width, caption, "top", closable)[0];
        const plain = stripTerminalSequences(top);
        assert.equal(visibleWidth(top), width, plain);
        assert.match(plain, / ✕ ─╮$/);
        assert.doesNotMatch(plain, / {2}✕/, plain);
        const closeColumn = visibleWidth(plain.slice(0, plain.indexOf(PANEL_FRAME.close)));
        assert.equal(closeColumn, width - 4, plain);
        assert.deepEqual(panelCloseHit(width), { x: closeColumn, width: 1 });
      }
    }
});

test("a closable edge ends in ` ✕ ─╮` exactly where the shared hit test looks", () => {
  const { theme } = record();
  for (const width of [9, 24, 80]) {
    const title = titleRows(theme, width, "Worker routing", closable)[0];
    const inlay = labelRows(theme, width, "reviewer", "top", closable)[0];
    for (const top of [title, inlay]) {
      assert.equal(visibleWidth(top), width, top);
      assert.ok(top.endsWith(` ${PANEL_FRAME.close} ${PANEL_FRAME.h}${PANEL_FRAME.tr}`), top);
      const x = visibleWidth(top.slice(0, top.indexOf(PANEL_FRAME.close)));
      assert.deepEqual(panelCloseHit(width), { x, width: 1 });
    }
    assert.equal(visibleWidth(labelRows(theme, width, "x".repeat(200), "top", closable)[0]), width);
  }
  // Too narrow to carry the control: plain corner, and no invisible hit area.
  assert.equal(panelCloseHit(8), undefined);
  for (const top of [
    titleRows(theme, 8, "Worker routing", closable)[0],
    labelRows(theme, 8, "reviewer", "top", closable)[0],
  ]) {
    assert.equal(visibleWidth(top), 8, top);
    assert.ok(top.endsWith(PANEL_FRAME.tr) && !top.includes(PANEL_FRAME.close), top);
  }
  // Bottom edges never carry it, and opting out keeps the old edge.
  assert.ok(!labelRows(theme, 40, "footer", "bottom", closable)[0].includes(PANEL_FRAME.close));
  assert.ok(!titleRows(theme, 40, "Worker routing")[0].includes(PANEL_FRAME.close));
  assert.equal(panelInlayWidth(40, "top", true), 32);
  assert.equal(panelInlayWidth(40, "top"), 34);
});
