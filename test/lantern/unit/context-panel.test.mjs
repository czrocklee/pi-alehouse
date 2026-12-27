// Context as a whole panel, at every width it opens in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";
import { applyPanelAppearance } from "../../../packages/joinery/controls.ts";
import { assertHintsAct, assertPanelRules } from "../../support/panel-rules.mjs";
import { assertAnsiStyle } from "../../support/panel-style.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { ContextView } = await jiti.import("../../../packages/lantern/context-view.ts");

const style = (code, off) => (text) => `\x1b[${code}m${text}\x1b[${off}m`;
const colors = { accent: 36, muted: 90, dim: 37, warning: 33, error: 31 };
const theme = {
  fg: (color, text) => style(colors[color] ?? 39, 39)(text),
  bold: style(1, 22),
  underline: style(4, 24),
};
const ids = ["system", "summary", "messages", "tools", "other"];
const labels = ["System", "Summary", "Messages", "Tools", "Other"];

function contextData({ allocation = "proportional", attribution = "complete", rows = 20 } = {}) {
  const known = allocation === "proportional";
  return {
    usage: {
      tokens: allocation === "raw" ? null : 80_000,
      contextWindow: 200_000,
      percent: allocation === "raw" ? null : 40,
    },
    rawTokens: 90_000,
    categories: ids.map((id, index) => ({
      id,
      label: labels[index],
      rawTokens: 18_000,
      tokens: known ? 16_000 : null,
      count: 1,
    })),
    items: Array.from({ length: rows }, (_, index) => ({
      id: `row-${index}`,
      category: ids[index % 4],
      label: `source ${index}`,
      kind: "tool-result",
      rawTokens: 1_000 * (rows - index),
      rawState: "estimate",
      tokens: known ? 900 * (rows - index) : null,
      count: 1,
      detail: Array.from({ length: 12 }, (_, line) => `detail ${line}`),
    })),
    allocation,
    attribution,
    replay: "selected",
    note: `Estimates only. ${"A caveat about them. ".repeat(20)}`,
  };
}

function mount(t, { data = contextData(), rows = 30, focused = true } = {}) {
  let closes = 0;
  const view = new ContextView({
    theme,
    snapshot: () => data,
    availableRows: () => rows,
    requestRender: () => {},
    close: () => closes++,
    isFocused: () => focused,
  });
  t.after(() => view.dispose());
  return { view, closes: () => closes };
}

test("Context keeps its name accented in both frames and compact summaries", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (const focused of [true, false])
      for (const rows of [30, 3, 1]) {
        const { view } = mount(t, { rows, focused });
        const lines = view.render(96);
        const title = lines.find((line) => line.includes("Context"));
        assertAnsiStyle(title, "Context", [1, colors.accent]);
        if (rows === 30) assertAnsiStyle(title, "All", focused ? [1, 4, colors.accent] : [1, 4]);
      }
  }
});

const pages = {
  list: [],
  category: ["\t"],
  detail: ["\r"],
  notes: ["n"],
};

test("every key Context shows can be clicked, on every page and at any size", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  const seen = new Set();
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (const [page, keys] of Object.entries(pages))
      for (const width of [12, 20, 28, 50, 96])
        for (const rows of [5, 12, 30]) {
          const start = () => {
            const { view, closes } = mount(t, { rows });
            const paint = () => view.render(width);
            for (const key of keys) {
              paint();
              view.handleInput(key);
            }
            return {
              paint,
              key: (data) => view.handleInput(data),
              click: (x, y) => {
                const at = { x, y, width, height: rows, button: "left", clickCount: 1 };
                for (const type of ["press", "release", "click"]) view.handleMouse({ ...at, type });
              },
              outcome: closes,
            };
          };
          const where = `${page} ${width}x${rows} ${borderLabels}`;
          for (const name of assertHintsAct(start, { borderLabels, where })) seen.add(name);
        }
  }
  for (const name of ["Enter", "Tab", "n", "Esc"]) assert(seen.has(name), `${name} was painted`);
});

for (const borderLabels of [true, false])
  test(`Context follows the panel rules from 28 columns up (${borderLabels ? "Inlaid" : "Inset"})`, (t) => {
    applyPanelAppearance({ borderLabels });
    t.after(() => applyPanelAppearance({ borderLabels: true }));
    const chrome = borderLabels ? 2 : 6;
    for (const allocation of ["proportional", "unattributed", "raw"])
      for (const attribution of ["complete", "partial"])
        for (const focused of [true, false])
          for (const height of [chrome + 4, 30])
            for (const [page, keys] of Object.entries(pages)) {
              const data = contextData({ allocation, attribution });
              const { view } = mount(t, { data, rows: height, focused });
              view.render(96);
              for (const key of keys) {
                view.handleInput(key);
                view.render(96);
              }
              for (let width = 28; width <= 96; width++)
                assertPanelRules(view.render(width), {
                  width,
                  borderLabels,
                  focused,
                  where: `${page}, ${allocation}, ${attribution}, ${width}×${height}`,
                });
            }
  });
