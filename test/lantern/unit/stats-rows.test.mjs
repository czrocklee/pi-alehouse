import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { statsRows } = await jiti.import("../../../packages/lantern/stats-rows.ts");

const theme = {
  fg: (color, text) => `<${color}>${text}</${color}>`,
  bold: (text) => `<b>${text}</b>`,
};

test("Tools projects styled lower bounds and a mean over timed calls only", () => {
  const tool = Object.freeze({
    tool: "read",
    calls: 2,
    timedCalls: 1,
    errors: 1,
    totalMs: 7,
    maxMs: 7,
    partial: true,
  });
  const snapshot = Object.freeze({ tools: Object.freeze([tool]) });
  const rows = statsRows({ theme }, snapshot, 2, 100);
  assert.deepEqual(rows, [
    "<muted>Tool   </muted><muted>  Calls  Err  Σ time  Avg   Max</muted>",
    "<accent><b>Main</b></accent>",
    "  <text>read</text><warning>*</warning>  <text>    2</text>  <error>  1</error>" +
      "  <text>  ≥7ms</text>  <text>7ms</text>  <text>≥7ms</text>",
    "",
    "<dim>Σ adds parallel calls and can exceed wall time. Avg uses timed calls only.</dim>",
    "<dim>Tool time: — not reported · ≥ measured lower bound.</dim>",
    "<dim>— not reported · 0 observed zero · * partial</dim>",
  ]);
});

test("measuring Tools neither paints notes nor consults other tabs or the live session", (t) => {
  const live = { ...theme, fg: t.mock.fn(theme.fg) };
  const palette = {
    theme: { ...theme, fg: () => assert.fail("styled with the stale theme") },
    snapshot: () => assert.fail("the view owns live reads"),
  };
  const snapshot = {
    get tools() {
      palette.theme = live; // The grid uses the theme available after reading the rows.
      return [];
    },
    get models() {
      throw new Error("Models was not requested");
    },
    get recentErrors() {
      throw new Error("Overview was not requested");
    },
  };
  const figures = statsRows(palette, snapshot, 2, 100, "figures");
  assert.equal(figures.at(-1), "  <dim>No observed tool calls yet.</dim>");
  const painted = figures.join("\n");
  for (const { result } of live.fg.mock.calls)
    assert.ok(painted.includes(result), `styled a discarded note: ${result}`);
  assert.deepEqual(statsRows(palette, undefined, 2, 100, "figures"), [
    "<error>Statistics are unavailable.</error>",
  ]);
});
