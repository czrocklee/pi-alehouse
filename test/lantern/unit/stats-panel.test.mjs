// The Stats panel against docs/panel-style.md: edges, tabs, notes and marks.
import assert from "node:assert/strict";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import {
  assertHintsAct,
  assertPanelRules,
  edgeLabel,
  selectedTab,
} from "../../support/panel-rules.mjs";
import { standaloneStatsHost } from "../../support/stats-view.mjs";
import { assertAnsiStyle } from "../../support/panel-style.mjs";

const root = resolve(import.meta.dirname, "../../..");
const piExecutable = join(root, "node_modules/@earendil-works/pi-coding-agent/dist/cli.js");
const require = createRequire(realpathSync(piExecutable));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, {
  alias: { "@earendil-works/pi-tui": require.resolve("@earendil-works/pi-tui") },
});
const { StatsView } = await jiti.import(join(root, "packages/lantern/stats-view.ts"));
const { applyPanelAppearance } = await jiti.import(join(root, "packages/joinery/controls.ts"));

const inks = {
  border: 94,
  borderAccent: 34,
  borderMuted: 90,
  warning: 33,
  accent: 36,
  dim: 37,
  muted: 90,
};
const theme = {
  style(text, { fg }) {
    return this.fg(fg, text);
  },
  fg(color, text) {
    return inks[color] ? `\x1b[${inks[color]}m${text}\x1b[39m` : text;
  },
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
  underline: (text) => `\x1b[4m${text}\x1b[24m`,
};
const model = (name, overrides = {}) => ({
  model: name,
  requests: 12,
  errors: 0,
  outputTokens: 12000,
  cost: 0.412,
  llmMs: 120000,
  ttftMs: 800,
  ttftSamples: 2,
  tps: 10,
  partial: false,
  ...overrides,
});
const tool = (name, overrides = {}) => ({
  tool: name,
  calls: 24,
  errors: 0,
  totalMs: 8000,
  maxMs: 500,
  ...overrides,
});
const snapshot = (overrides = {}) => ({
  elapsedMs: 10_925_000,
  busyMs: 3_600_000,
  idleMs: 120000,
  llmMs: 300000,
  toolMs: 180000,
  approvalMs: 2000,
  activeRequests: 1,
  activeTools: 2,
  longestActiveToolMs: 9000,
  pendingApprovals: 0,
  health: "busy",
  observedActivity: true,
  partial: false,
  lastActivityMs: 4000,
  lastTtftMs: 250,
  lastTextMs: 1200,
  lastTps: 12.5,
  models: [model("anthropic/opus"), model("openai/gpt-mini", { errors: 2 })],
  tools: ["read", "bash", "edit", "grep"].map((name) => tool(name)),
  recentErrors: [],
  ...overrides,
});
const sources = {
  connections: 3,
  attached: 2,
  activeRuns: 1,
  busyMs: 60000,
  observedActivity: true,
  llmMs: 50000,
  toolMs: 9000,
  activeRequests: 1,
  activeTools: 0,
  health: "busy",
  partial: false,
  models: [model("anthropic/haiku")],
  tools: [tool("find")],
  recentErrors: [],
};

function open(value, { columns = 120, rows = 40, focused = true } = {}) {
  let closed = 0;
  const view = new StatsView({
    ...standaloneStatsHost({ terminal: { rows, columns }, requestRender() {} }, focused),
    theme,
    snapshot: () => value,
    close: () => closed++,
  });
  const width = Math.min(columns, view.preferredWidth(columns - 4));
  const paint = () => view.render(width);
  return {
    width,
    paint,
    closed: () => closed,
    plain: () => paint().map((row) => stripTerminalSequences(row)),
    press: (...keys) => {
      for (const key of keys) {
        paint();
        view.handleInput(key);
      }
    },
    clickAt: (x, y) => {
      const at = { x, y, width, height: paint().length, button: "left" };
      view.handleMouse({ ...at, type: "press" });
      view.handleMouse({ ...at, type: "click" });
    },
    /** Click the first cell of `text` in the row that has it. */
    click: (text) => {
      const plain = paint().map((row) => stripTerminalSequences(row));
      const y = plain.findIndex((row) => row.includes(text));
      assert.notEqual(y, -1, `${text} is not painted\n${plain.join("\n")}`);
      const at = { x: plain[y].indexOf(text), y, width, height: plain.length, button: "left" };
      view.handleMouse({ ...at, type: "press" });
      view.handleMouse({ ...at, type: "click" });
    },
    dispose: () => view.dispose(),
  };
}

const body = (rows) => rows.slice(1, -1).map((row) => row.slice(2, -2).trimEnd());

test("Stats follows the panel rules at every size, view and label placement", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  const states = {
    main: snapshot(),
    sources: snapshot({ sources, partial: true }),
    unavailable: undefined,
  };
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (const [name, value] of Object.entries(states))
      for (const columns of [50, 60, 80, 120])
        for (const rows of [16, 24, 40])
          for (const keys of [[], ["2"], ["3"], ["n"]]) {
            const panel = open(value, { columns, rows });
            panel.press(...keys);
            assertPanelRules(panel.paint(), {
              width: panel.width,
              borderLabels,
              focused: true,
              where: `${name} ${columns}x${rows} ${keys} ${borderLabels}`,
            });
            panel.dispose();
          }
  }
});

test("every key Stats shows can be clicked, at any size", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  const seen = new Set();
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (const columns of [20, 30, 50, 80])
      for (const rows of [6, 8, 16, 40])
        for (const keys of [[], ["2"], ["n"]]) {
          const start = () => {
            const panel = open(snapshot({ partial: true }), { columns, rows });
            t.after(panel.dispose);
            panel.press(...keys);
            return {
              paint: panel.paint,
              key: (data) => panel.press(data),
              click: (x, y) => panel.clickAt(x, y),
              outcome: panel.closed,
            };
          };
          const where = `${columns}x${rows} ${keys} ${borderLabels}`;
          if (start().paint().length < (borderLabels ? 2 : 4)) continue;
          for (const name of assertHintsAct(start, { borderLabels, where })) seen.add(name);
        }
  }
  assert.deepEqual([...seen].sort(), ["Esc", "N", "Tab", "n"]);
});

test("Stats marks its tab without color or brackets, and any moving key switches it", () => {
  const panel = open(snapshot());
  const names = () => selectedTab(panel.paint());
  assert.equal(names(), "Overview");
  assert.match(
    panel.plain()[0],
    /^╭─ Stats · main session · Overview {2}Models {2}Tools ─+ ● busy · open 3h02m ✕ ─╮$/u,
  );
  for (const [key, expected] of [
    ["\t", "Models"],
    ["l", "Tools"],
    ["\x1b[C", "Overview"],
    ["h", "Tools"],
    ["\x1b[Z", "Models"],
    ["1", "Overview"],
  ]) {
    panel.press(key);
    assert.equal(names(), expected, JSON.stringify(key));
  }
  panel.click("Tools");
  assert.equal(names(), "Tools");
});

test("the notes are one key or click away and Esc returns to the same rows", () => {
  const panel = open(snapshot({ sources }), { columns: 60, rows: 20 });
  panel.press("j", "j");
  const before = body(panel.plain());
  assert.doesNotMatch(before.join("\n"), /overlap|preflight|zero/u, "no caveats under the figures");
  for (const enter of [() => panel.press("n"), () => panel.click("notes")]) {
    enter();
    const notes = panel.plain();
    assert.equal(body(notes)[0], "Notes");
    assert.match(edgeLabel(notes, "bottom", true), /Esc back/u);
    assert.equal(notes.length, before.length + 2, "the frame does not move");
    panel.press("\x1b");
    assert.deepEqual(body(panel.plain()), before);
  }
  panel.press("n", "\t");
  assert.match(panel.plain().join("\n"), /Model +Req/u, "another view leaves the notes");
  assert.equal(panel.closed(), 0);
  panel.press("\x1b");
  assert.equal(panel.closed(), 1);
});

test("missing data turns the notes hint into a warning and marks its own row", () => {
  const panel = open(
    snapshot({ partial: true, models: [model("a/opus", { partial: true, cost: undefined })] }),
  );
  assert(panel.paint().at(-1).includes("\x1b[33m! "));
  assert.match(edgeLabel(panel.plain(), "bottom", true), /· ! notes ·/u);
  panel.press("2");
  const row = panel.plain().find((line) => line.includes("a/opus"));
  assert.match(row, /a\/opus ! /u);
  assert.match(row, /\?\s*│$/u, "an unreported cost is ? and not —");
  assert.doesNotMatch(panel.plain().join("\n"), /\*/u);
});

test("— is a figure that does not apply and ? one that nobody reported", () => {
  const cell = (rows, name) =>
    rows
      .find((row) => row.includes(name))
      ?.slice(0, -1)
      .trim()
      .split(/ {2,}/u);
  const quiet = open(
    snapshot({ activeTools: 0, longestActiveToolMs: undefined, models: [], lastTtftMs: undefined }),
  ).plain();
  assert.match(quiet.join("\n"), /Oldest tracked call +—/u, "no tool runs");
  assert.match(quiet.join("\n"), /TTFT +—/u, "no request has ended");
  for (const [requests, activeRequests, shown] of [
    [1, 1, "—"], // The first one is still running.
    [2, 1, "\\?"],
    [1, 0, "\\?"],
  ]) {
    const models = [model("a/opus", { requests })];
    const data = snapshot({ models, activeRequests, lastTtftMs: undefined, lastTextMs: undefined });
    const text = open(data).plain().join("\n");
    for (const label of ["TTFT", "First text"])
      assert.match(text, new RegExp(`${label} +${shown}`, "u"), `${activeRequests}/${requests}`);
  }
  const lost = open(snapshot({ longestActiveToolMs: undefined, lastTtftMs: undefined })).plain();
  assert.match(lost.join("\n"), /Oldest tracked call +\?/u);
  assert.match(lost.join("\n"), /TTFT +\?/u);
  assert.ok(cell(open(snapshot({ sources })).plain(), "Approval wait").includes("—"));
});

test("each state has its own mark, so color is never the only sign", () => {
  for (const [health, words] of [
    ["busy", "● busy"],
    ["idle", "○ idle"],
    ["waiting", "? waiting"],
    ["error", "✗ error"],
    ["unknown", "○ no activity yet"],
  ])
    assert.ok(open(snapshot({ health })).plain()[0].includes(`${words} · open `), health);
});

test("Stats accents only the name in its title and leaves the scope dim", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (const focused of [true, false])
      for (const [data, columns, scope] of [
        [snapshot(), 120, " · main session"],
        [snapshot({ sources }), 120, " · main session + sources"],
        [snapshot({ sources }), 48, " · main + sources"],
      ]) {
        const panel = open(data, { focused, columns });
        t.after(panel.dispose);
        const title = panel.paint()[borderLabels ? 0 : 1];
        assertAnsiStyle(title, "Stats", [1, inks.accent]);
        assertAnsiStyle(title, scope, [inks.dim]);
        if (columns === 120) {
          assertAnsiStyle(title, "Overview", focused ? [1, 4, inks.accent] : [1, 4]);
          assertAnsiStyle(title, "● busy", [inks.accent]);
        }
      }
  }
});

test("Stats keeps its bold accent even when only the title ellipsis fits", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    const panel = open(snapshot(), { columns: 9, focused: false });
    t.after(panel.dispose);
    const title = panel.paint()[borderLabels ? 0 : 1];
    assertAnsiStyle(title, borderLabels ? "…" : "S…", [1, inks.accent]);
  }
});

test("Stats distinguishes column labels from section titles and group names", (t) => {
  const recentErrors = [{ message: "failed", ageMs: 0 }];
  const panel = open(snapshot({ sources, recentErrors }), { focused: false });
  t.after(panel.dispose);
  const row = (name) => panel.paint().find((line) => stripTerminalSequences(line).includes(name));
  for (const [title, ...columns] of [
    ["Time", "Main", "Attached sources"],
    ["Recent errors", "When", "Model", "Message"],
  ]) {
    const header = row(title);
    assertAnsiStyle(header, title, [1]);
    for (const column of columns) assertAnsiStyle(header, column, [1, inks.dim]);
  }
  panel.click("Models");
  const models = row("Req");
  for (const label of ["Model", "Req", "Err"]) assertAnsiStyle(models, label, [1, inks.dim]);
  for (const group of ["Main", "Attached sources"]) assertAnsiStyle(row(group), group, [1]);
});

test("Stats corners and scroll thumb reflect keyboard focus", (t) => {
  for (const focused of [true, false]) {
    const panel = open(snapshot(), { rows: 8, focused });
    t.after(panel.dispose);
    const rows = panel.paint();
    const corner = focused ? [1, inks.borderAccent] : [inks.border];
    for (const [row, left, right] of [
      [rows[0], "╭", "╮"],
      [rows.at(-1), "╰", "╯"],
    ]) {
      assertAnsiStyle(row, left, corner);
      assertAnsiStyle(row, "─", [inks.borderMuted]);
      assertAnsiStyle(row, "─", [inks.borderMuted], panel.width - 2);
      assertAnsiStyle(row, right, corner);
    }
    assertAnsiStyle(rows[1], "│", [inks.borderMuted]);
    assertAnsiStyle(rows[1], "┃", [focused ? inks.borderAccent : inks.borderMuted]);
  }
});

test("a passive 20-column Stats dock can reach every tab and return to Overview", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    const panel = open(snapshot(), { columns: 20, focused: false });
    t.after(panel.dispose);
    for (const tab of ["M", "T", "O"]) {
      panel.click(tab);
      assert.equal(selectedTab(panel.paint()), tab);
    }
    panel.click("✕");
    assert.equal(panel.closed(), 1);
  }
});

test("a narrow unavailable panel never invents a session scope", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (let columns = 27; columns <= 39; columns++) {
      const panel = open(undefined, { columns });
      const title = edgeLabel(panel.plain(), "top", borderLabels);
      assert.match(title, /Stats · O/u);
      assert.doesNotMatch(title, /main|sources/u);
      panel.dispose();
    }
  }
});

test("tiny panels drop the frame before clipping Esc and keep its click target", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (let columns = 1; columns <= 19; columns++) {
      const panel = open(snapshot(), { columns });
      const rows = panel.plain();
      for (const row of rows) assert.equal(visibleWidth(row), columns);
      if (columns < 5) {
        const text = columns < 3 ? "…" : "Esc";
        assert.deepEqual(rows, [text.padEnd(columns)]);
        const passive = open(snapshot(), { columns, focused: false });
        assert.deepEqual(passive.plain(), ["…".padEnd(columns)]);
        passive.dispose();
        if (columns === 4) {
          panel.clickAt(3, 0);
          assert.equal(panel.closed(), 0, "padding is not part of Esc");
        }
      }
      if (columns >= 3) {
        panel.click("Esc");
        assert.equal(panel.closed(), 1, `${columns} columns, border labels: ${borderLabels}`);
      }
      panel.dispose();
    }
  }
});

test("a panel too narrow for figures says how to see them and keeps Esc", () => {
  const panel = open(snapshot(), { columns: 19 });
  const rows = panel.plain();
  assert.match(rows.join("\n"), /Enlarge/u);
  assert.match(edgeLabel(rows, "bottom", true), /^─ Esc close/u);
  panel.press("n", "\x1b");
  assert.equal(panel.closed(), 1, "there are no notes to go back from");
});

for (const borderLabels of [true, false])
  test(`a passive Stats dock keeps tabs and ! notes clickable without key hints (border labels: ${borderLabels})`, (t) => {
    applyPanelAppearance({ borderLabels });
    t.after(() => applyPanelAppearance({ borderLabels: true }));
    const panel = open(snapshot({ partial: true }), { focused: false });
    t.after(panel.dispose);
    const paint = () => {
      const rows = panel.paint();
      assertPanelRules(rows, { width: panel.width, borderLabels, focused: false, where: "pinned" });
      return rows;
    };
    assert.match(edgeLabel(paint(), "bottom", borderLabels), /! notes/u);
    panel.click("! notes");
    assert.match(panel.plain().join("\n"), /│ Notes /u);
    panel.click("Overview");
    assert.match(panel.plain().join("\n"), /│ Time /u);
    panel.click("Models");
    assert.equal(selectedTab(paint()), "Models");
    panel.click("✕");
    assert.equal(panel.closed(), 1);
  });
