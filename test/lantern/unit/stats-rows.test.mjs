import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters } from "node:util";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { statsNotes, statsRows } = await jiti.import("../../../packages/lantern/stats-rows.ts");
const { SessionStats } = await jiti.import("../../../packages/lantern/session-stats.ts");

const theme = {
  fg: (color, text) => `<${color}>${text}</${color}>`,
  bold: (text) => `<b>${text}</b>`,
};

test("starting another request marks the model and its samples without moving or dropping columns", () => {
  let now = 0;
  const stats = new SessionStats(() => now);
  stats.startActivity();
  const finish = () => {
    now += 100;
    stats.delta("text_delta", "x");
    // A rate just below 10 rounds to five cells, leaving no room under tok/s for ≈.
    now += 9904;
    stats.messageEnd({
      role: "assistant",
      stopReason: "toolUse",
      usage: { output: 100, cost: { total: 0.012 } },
    });
    return stats.snapshot();
  };
  stats.requestStart("demo-model", "p");
  const before = finish();
  stats.requestStart("demo-model", "p");
  const live = stats.snapshot();
  const after = finish();
  const palette = { theme: { fg: (_, text) => text, bold: (text) => text } };
  const rows = (data, width) => statsRows(palette, data, 1, width);
  assert.match(rows(before, 100)[2], /p\/demo-model +1 +0 +10s +100ms +10\.00 +100 +\$0\.012$/u);
  assert.match(rows(live, 100)[2], /p\/demo-model ! +2 +0 +10s +≈100ms +≈10\.00 +100 +\$0\.012$/u);
  assert.match(rows(after, 100)[2], /p\/demo-model +2 +0 +20s +100ms +10\.00 +200 +\$0\.024$/u);
  for (let width = 16; width <= 100; width++) {
    const [header] = rows(before, width);
    assert.equal(rows(live, width)[0], header, `request started at width ${width}`);
    assert.equal(rows(after, width)[0], header, `request finished at width ${width}`);
  }
});

const plain = { theme: { fg: (_, text) => text, bold: String } };

test("Tools distinguishes names clipped to make room for missing durations", () => {
  const stats = new SessionStats(() => 0);
  stats.startActivity();
  for (const name of ["long_tool_idAlpha", "long_tool_idBeta"]) {
    stats.toolStart(name, name);
    stats.toolEnd(name, false);
  }
  const snapshot = stats.snapshot();
  for (const width of [24, 25]) {
    const rows = statsRows(plain, snapshot, 2, width).slice(2).map(stripVTControlCharacters);
    assert.equal(rows.length, 2);
    for (const row of rows) assert.match(row, / ! +\?$/u);
    assert.notEqual(rows[0], rows[1], `inside width ${width}`);
  }
});

test("Recent errors reserves the clipped foreground label even for a literal lookalike", () => {
  const snapshot = new SessionStats(() => 0).snapshot();
  const error = { message: "failed", ageMs: 0 };
  const data = {
    ...snapshot,
    recentErrors: [error],
    sources: { ...snapshot, recentErrors: [{ ...error, sourceId: "ma…" }] },
  };
  for (const [width, foreground] of [
    [16, "ma…"],
    [17, "main"],
  ]) {
    const rows = statsRows(plain, data, 0, width).slice(-2).map(stripVTControlCharacters);
    assert.equal(rows[0].trim(), `! ${foreground}  failed`);
    assert.match(rows[1], /^ +! .+ +failed$/u);
    assert.notEqual(rows[0], rows[1]);
  }
});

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
    "<muted><b>Tool      Calls  Err  Σ time   Avg   Max</b></muted>",
    "<b>Main</b>",
    "  <text>read</text><warning> !</warning>  <text>    2</text>  <error>  1</error>" +
      "  <text>  ≥7ms</text>  <text>≈7ms</text>  <text>≥7ms</text>",
  ]);
  const notes = statsNotes({ theme }, snapshot, 2, 200);
  assert.equal(notes[0], "<b>Notes</b>");
  assert.ok(notes.includes("Some tool calls were not timed; ≥ is a lower bound."));
  assert.match(notes.join(" "), /≈ means only some calls were timed/u);
});

test("painting Tools consults neither its notes nor other tabs nor the live session", (t) => {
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
  const figures = statsRows(palette, snapshot, 2, 100);
  assert.equal(figures.at(-1), "  <muted>No observed tool calls yet.</muted>");
  const painted = figures.join("\n");
  for (const { result } of live.fg.mock.calls)
    assert.ok(painted.includes(result), `styled a discarded text: ${result}`);
  assert.deepEqual(statsRows(palette, undefined, 2, 100), [
    "<error>Statistics are unavailable.</error>",
  ]);
});
