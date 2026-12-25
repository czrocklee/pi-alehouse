// Focused border-label layout regressions for the Context and Stats views.
// Direct source via jiti: no generated runtime, build, sessions, providers or
// network. The shared chrome state lives behind a process-wide symbol, so the
// test toggles the same switch the views subscribe to.
import assert from "node:assert/strict";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { createJiti } from "jiti";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  onPanelAppearanceChange,
  panelChrome,
  applyPanelAppearance,
} from "../../../packages/joinery/controls.ts";
import { selectedTab } from "../../support/panel-rules.mjs";
import { standaloneStatsHost } from "../../support/stats-view.mjs";
const panelChromeCloseHit = panelChrome.closeHit;

const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
const { ContextView } = await jiti.import("../../../packages/lantern/context-view.ts");
const { StatsView } = await jiti.import("../../../packages/lantern/stats-view.ts");

const theme = {
  fg: (_tone, text) => text,
  bold: (text) => text,
  bg: (_tone, text) => text,
  underline: (text) => `\x1b[4m${text}\x1b[24m`,
};

/** A pure rule edge or divider: no label, tab, close or figure anywhere. */
const isBareRule = (line, left, right) => {
  const text = plain(line);
  return (
    text.length > 0 &&
    text[0] === left &&
    text[text.length - 1] === right &&
    text
      .slice(1, -1)
      .split("")
      .every((character) => character === "─")
  );
};
const bareTop = (line) => isBareRule(line, "╭", "╮");
const bareBottom = (line) => isBareRule(line, "╰", "╯");
const bareDivider = (line) => isBareRule(line, "├", "┤");
/** Column of a glyph inside a plain-rendered row. */
const columnOf = (rows, y, text) => plain(rows[y]).indexOf(text);
const click = (view, x, y, width = 80) =>
  view.handleMouse({ type: "click", button: "left", x, y, width });
const press = (view, x, y, width = 80) =>
  view.handleMouse({ type: "press", button: "left", x, y, width });
const release = (view, x, y, width = 80) =>
  view.handleMouse({ type: "release", button: "left", x, y, width });

const CATEGORIES = ["system", "summary", "messages", "tools", "other"];
const contextSnapshot = (items = 12) => ({
  usage: { tokens: 5000, contextWindow: 10000, percent: 50 },
  rawTokens: 10000,
  categories: CATEGORIES.map((id) => ({ id, label: id, rawTokens: 2000, tokens: 1000, count: 1 })),
  items: Array.from({ length: items }, (_, index) => ({
    id: `item:${index}`,
    category: CATEGORIES[index % 4],
    label: `source ${index}`,
    kind: "metadata",
    rawTokens: 2000,
    tokens: 1000,
    count: 1,
    rawState: "estimate",
    detail: ["Safe metadata"],
  })),
  allocation: "proportional",
  attribution: "complete",
  replay: "selected",
  note: "proportional estimates",
});

function mountContext({ rows = 30, items = 12, focused = true } = {}) {
  let renders = 0;
  let closes = 0;
  const data = contextSnapshot(items);
  const view = new ContextView({
    theme,
    snapshot: () => data,
    availableRows: () => rows,
    requestRender: () => renders++,
    close: () => closes++,
    isFocused: () => focused,
  });
  return { view, renders: () => renders, closes: () => closes };
}

const models = Array.from({ length: 20 }, (_, index) => ({
  model: `m${index}`,
  provider: "p",
  requests: 2,
  errors: index % 3 === 0 ? 1 : 0,
  outputTokens: 10,
  cost: 0.1,
  llmMs: 100,
  tps: 5,
  ttftMs: 10,
  ttftSamples: 1,
}));
const tools = Array.from({ length: 8 }, (_, index) => ({
  tool: `tool${index}`,
  calls: 3,
  errors: 0,
  totalMs: 100,
  maxMs: 20,
}));
const statsSnapshot = () => ({
  health: "busy",
  elapsedMs: 60000,
  busyMs: 1000,
  idleMs: 2000,
  llmMs: 3000,
  toolMs: 400,
  approvalMs: 50,
  activeRequests: 1,
  activeTools: 0,
  pendingApprovals: 0,
  lastActivityMs: 5000,
  lastTtftMs: 100,
  lastTextMs: 900,
  lastTps: 12.5,
  partial: true,
  models,
  tools,
  recentErrors: [{ ageMs: 4000, provider: "p", model: "m0", message: "boom", cleared: false }],
});

function mountStats(rows = 24, data = statsSnapshot()) {
  let renders = 0;
  let closes = 0;
  let reads = 0;
  const terminal = { rows };
  const view = new StatsView({
    ...standaloneStatsHost({ terminal, requestRender: () => renders++ }),
    theme,
    snapshot: () => {
      reads++;
      return data;
    },
    close: () => closes++,
  });
  return {
    view,
    renders: () => renders,
    closes: () => closes,
    reads: () => reads,
    setRows: (next) => {
      terminal.rows = next;
    },
  };
}

test("panelChromeCloseHit keeps the glyph column and moves only its row", () => {
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(panelChromeCloseHit(80), { x: 76, width: 1, y: 0 });
  applyPanelAppearance({ borderLabels: false });
  assert.deepEqual(panelChromeCloseHit(80), { x: 76, width: 1, y: 1 });
  assert.equal(panelChromeCloseHit(8), undefined);
  assert.equal(panelChromeCloseHit(0), undefined);
  applyPanelAppearance({ borderLabels: true });
});

test("onPanelAppearanceChange notifies only actual changes and unsubscribes", () => {
  applyPanelAppearance({ borderLabels: true });
  let calls = 0;
  const unsubscribe = onPanelAppearanceChange(() => calls++);
  applyPanelAppearance({ borderLabels: false });
  applyPanelAppearance({ borderLabels: false }); // same value: no notification
  assert.equal(calls, 1);
  applyPanelAppearance({ borderLabels: true });
  assert.equal(calls, 2);
  unsubscribe();
  unsubscribe(); // idempotent
  applyPanelAppearance({ borderLabels: false });
  assert.equal(calls, 2);
  applyPanelAppearance({ borderLabels: true });
});

test("context ON baseline keeps border labels and byte geometry", () => {
  applyPanelAppearance({ borderLabels: true });
  const { view, closes } = mountContext();
  const rows = view.render(80);
  assert.equal(rows.length, 9);
  assert.ok(plain(rows[0]).includes("Context"));
  assert.ok(plain(rows[0]).includes("System"));
  assert.equal(columnOf(rows, 0, "✕"), 76);
  // Close activates at the border row when labels are on.
  press(view, 76, 0);
  release(view, 76, 0);
  assert.equal(closes(), 1);
  view.dispose();
});

test("context OFF moves all chrome off the border lines", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view } = mountContext();
  const rows = view.render(80);
  assert.equal(rows.length, 13);
  assert.ok(bareTop(rows[0]));
  assert.ok(bareDivider(rows[2]));
  assert.ok(bareDivider(rows[10]));
  assert.ok(bareBottom(rows[12]));
  for (const [y, row] of rows.entries()) assert.equal(visibleWidth(row), 80, `row ${y}`);
  // The label row carries title, tabs and the close glyph at the shared column.
  const label = plain(rows[1]);
  assert.equal(label.indexOf("Context"), 2, "level with the body text");
  assert.ok(label.includes("System"));
  assert.equal(columnOf(rows, 1, "✕"), 76);
  // Content keeps its interior rows: bar, header and table.
  assert.ok(plain(rows[3]).includes("5.0k/10k"));
  assert.ok(plain(rows[4]).includes("Source"));
  assert.ok(plain(rows[5]).includes("Other (unattributed)"));
  assert.ok(plain(rows[6]).includes("source 0"));
  // The pager label row sits above the bare bottom edge.
  assert.ok(plain(rows[11]).endsWith(" 1–5 of 13 › │"));
  view.dispose();
});

test("context OFF close target lives on the inset label row only", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view, closes } = mountContext();
  view.render(80);
  // The old border-row position is inert when labels are off.
  click(view, 76, 0);
  assert.equal(closes(), 0);
  press(view, 76, 1);
  release(view, 76, 1);
  assert.equal(closes(), 1);
  view.dispose();
});

test("context OFF tab targets follow the inset label row", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view } = mountContext();
  view.render(80);
  const systemX = columnOf(view.render(80), 1, "System");
  click(view, systemX, 1);
  assert.equal(selectedTab(view.render(80)), "System", "tab click selects");
  click(view, columnOf(view.render(80), 1, "All"), 1);
  assert.equal(selectedTab(view.render(80)), "All", "the first tab shows every source");
  view.dispose();
});

test("context OFF body rows open details at their shifted coordinates", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view } = mountContext();
  view.render(80);
  click(view, 2, 6);
  const detail = view.render(80).map(plain);
  assert.ok(detail[4].includes("source 0"), "detail label row moved below the band");
  assert.ok(detail.some((row) => row.includes("Source source 0")));
  // Escape returns to the table; the body target works again after repaint.
  view.handleInput("\x1b");
  click(view, 2, 7);
  assert.ok(view.render(80).some((row) => plain(row).includes("source 1")));
  view.dispose();
});

test("context OFF position and hint targets sit on the footer label row", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view } = mountContext();
  view.render(80);
  const pager = view.render(80).map(plain);
  const nextX = columnOf(pager, 11, "›");
  assert.ok(nextX > 0, "next pager painted");
  click(view, nextX, 11);
  const scrolled = view.render(80).map(plain);
  assert.ok(scrolled[11].includes("‹ 6–10 of 13 ›"), "next page target");
  const prevX = columnOf(scrolled, 11, "‹");
  click(view, prevX, 11);
  assert.ok(view.render(80).map(plain)[11].includes(" 1–5 of 13 ›"), "prev page target");
  click(view, columnOf(view.render(80), 11, "notes"), 11);
  assert.ok(
    view
      .render(80)
      .map(plain)
      .some((row) => /^│ Notes +│$/u.test(row)),
  );
  view.dispose();
});

test("context OFF width bound falls back to one line in a bare frame", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view, closes } = mountContext();
  const narrow = view.render(27);
  assert.equal(narrow.length, 3);
  assert.ok(bareTop(narrow[0]));
  assert.ok(bareBottom(narrow[2]));
  assert.ok(plain(narrow[1]).includes("Context"), "fallback text row");
  // No close, tab, row or footer targets exist in the fallback.
  click(view, 23, 0);
  click(view, 5, 1);
  assert.equal(closes(), 0);
  const full = view.render(28);
  assert.equal(full.length, 13);
  assert.ok(plain(full[1]).includes("Context"));
  view.dispose();
});

test("context OFF height bounds: full frame from 10 rows, minimal below", () => {
  applyPanelAppearance({ borderLabels: false });
  const full = mountContext({ rows: 10 });
  const fullRows = full.view.render(80);
  assert.equal(fullRows.length, 10);
  assert.ok(bareTop(fullRows[0]));
  assert.ok(bareBottom(fullRows[9]));
  assert.ok(plain(fullRows[1]).includes("Context"));
  full.view.dispose();

  const compact = mountContext({ rows: 9 });
  const compactRows = compact.view.render(80);
  assert.equal(compactRows.length, 3);
  assert.ok(bareTop(compactRows[0]));
  assert.ok(bareBottom(compactRows[2]));
  compact.view.dispose();

  const clipped = mountContext({ rows: 2 });
  const clippedRows = clipped.view.render(80);
  assert.equal(clippedRows.length, 1);
  assert.match(plain(clippedRows[0]), /^Context · 5\.0k\/10k 50% +Esc close$/u);
  clipped.view.dispose();
});

test("context stale targets die with the border-label switch until repaint", () => {
  applyPanelAppearance({ borderLabels: true });
  const { view, renders } = mountContext();
  view.render(80);
  const before = renders();
  applyPanelAppearance({ borderLabels: false });
  assert.ok(renders() > before, "the switch requests a repaint");
  // Old border-row coordinates and keyboard activation are inert pre-repaint.
  click(view, 12, 0);
  view.handleInput("\r");
  const afterToggle = view.render(80).map(plain);
  assert.equal(selectedTab(view.render(80)), "All", "stale tab click did nothing");
  assert.ok(!afterToggle.some((row) => row.includes("Source source")), "stale enter did nothing");
  // After the repaint the same intent works at the new coordinates.
  const systemX = columnOf(afterToggle, 1, "System");
  click(view, systemX, 1);
  assert.equal(selectedTab(view.render(80)), "System");
  view.dispose();
});

test("context OFF round trip restores the ON layout byte for byte", () => {
  applyPanelAppearance({ borderLabels: true });
  const baseline = mountContext();
  const expected = baseline.view.render(80);
  applyPanelAppearance({ borderLabels: false });
  const off = mountContext();
  off.view.render(80);
  off.view.dispose();
  applyPanelAppearance({ borderLabels: true });
  const restored = baseline.view.render(80);
  assert.deepEqual(restored, expected);
  baseline.view.dispose();
});

test("stats ON baseline keeps the border title, tabs and footer inlay", () => {
  applyPanelAppearance({ borderLabels: true });
  const { view, closes } = mountStats();
  const rows = view.render(80);
  assert.equal(rows.length, 18);
  assert.match(plain(rows[0]), /^╭─ Stats · main session · Overview {2}Models {2}Tools .* ✕ ─╮$/u);
  assert.equal(columnOf(rows, 0, "✕"), 76);
  assert.equal(selectedTab(rows), "Overview");
  assert.match(plain(rows[1]), /Time/u);
  assert.ok(plain(rows[rows.length - 1]).includes("Esc"));
  press(view, 76, 0);
  release(view, 76, 0);
  assert.equal(closes(), 1);
  view.dispose();
});

test("stats OFF moves title, close and hints off the border lines", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view } = mountStats();
  const rows = view.render(80);
  assert.equal(rows.length, 18, "the frame still fits the 75% budget");
  const height = rows.length;
  assert.ok(bareTop(rows[0]));
  assert.ok(bareDivider(rows[2]));
  assert.ok(bareDivider(rows[height - 3]));
  assert.ok(bareBottom(rows[height - 1]));
  for (const [y, row] of rows.entries()) assert.equal(visibleWidth(row), 80, `row ${y}`);
  const title = plain(rows[1]);
  assert.match(title, /^│ Stats · main session · Overview {2}Models {2}Tools /u);
  assert.equal(columnOf(rows, 1, "✕"), 76);
  assert.match(plain(rows[3]), /Time/u);
  // The hints moved above the bare bottom edge.
  const footer = plain(rows[height - 2]);
  assert.match(footer, /^│ ↑↓ scroll · Tab view · ! notes · Esc close /u);
  view.dispose();
});

test("stats source scope title stays whole on the border and in the inset", () => {
  const { view } = mountStats(40, {
    ...statsSnapshot(),
    sources: {
      connections: 1,
      attached: 1,
      activeRuns: 0,
      models: [],
      tools: [],
      recentErrors: [],
    },
  });
  try {
    for (const labels of [true, false]) {
      applyPanelAppearance({ borderLabels: labels });
      const y = labels ? 0 : 1;
      const wide = view.render(80).map(plain);
      assert.match(wide[y], /Stats · main session \+ sources · Overview {2}Models {2}Tools /u);
      const medium = view.render(58).map(plain);
      assert.match(medium[y], /Stats · main \+ sources · Overview {2}Models {2}Tools /u);
      for (const width of [42, 38])
        assert.match(plain(view.render(width)[y]), /Stats · main \+ sources · O +M +T /u);
      const compact = view.render(36).map(plain);
      assert.match(compact[y], /Stats · main\+sources · O +M +T /u);
      assert.equal(compact[y].indexOf("✕"), 32);
      assert(compact.every((row) => visibleWidth(row) === 36));
      const narrow = view.render(24).map(plain);
      assert.match(narrow[y], /Stats · O +M +T\b/u);
      assert.equal(narrow[y].indexOf("✕"), 20);
      assert(narrow.every((row) => visibleWidth(row) === 24));
    }
  } finally {
    view.dispose();
    applyPanelAppearance({ borderLabels: true });
  }
});

test("stats OFF close and tab targets follow the shifted rows", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view, closes } = mountStats();
  view.render(80);
  click(view, 76, 0); // old border-row position is inert
  assert.equal(closes(), 0);
  press(view, 76, 1);
  release(view, 76, 1);
  assert.equal(closes(), 1);

  const tabs = mountStats();
  const x = columnOf(tabs.view.render(80), 1, "Models");
  click(tabs.view, x, 0);
  assert.equal(selectedTab(tabs.view.render(80)), "Overview", "bare edge is inert");
  click(tabs.view, x, 1);
  assert.equal(selectedTab(tabs.view.render(80)), "Models", "tab click selects");
  // A hint in the inset band does what its key does; the space around it nothing.
  const y = tabs.view.render(80).length - 2;
  click(tabs.view, 70, y);
  assert.equal(selectedTab(tabs.view.render(80)), "Models");
  click(tabs.view, columnOf(tabs.view.render(80), y, "Tab"), y);
  assert.equal(selectedTab(tabs.view.render(80)), "Tools");
  tabs.view.dispose();
  view.dispose();
});

test("stats OFF scrolls by wheel after the repaint", () => {
  applyPanelAppearance({ borderLabels: false });
  const { view } = mountStats();
  view.render(80);
  view.handleInput("2"); // Models tab is taller than the viewport
  const before = view.render(80).map(plain);
  assert.ok(before[3].endsWith("┃"), "the thumb starts beside the first body row");
  view.handleMouse({ type: "wheel", wheelDelta: 4, width: 80 });
  const after = view.render(80).map(plain);
  assert.notEqual(before[3], after[3], "wheel scrolls the OFF frame");
  assert.ok(!after[3].endsWith("┃"), "the thumb leaves the top");
  view.dispose();
});

for (const labels of [true, false]) {
  const mode = labels ? "ON" : "OFF";
  const y = labels ? 0 : 1;
  const chrome = labels ? 2 : 6;

  test(`stats ${mode} needs two body rows and retires hidden targets`, (t) => {
    applyPanelAppearance({ borderLabels: labels });
    t.after(() => applyPanelAppearance({ borderLabels: true }));
    const minRows = chrome + 2;
    const { view, reads, setRows, closes } = mountStats(minRows - 1);
    t.after(() => view.dispose());
    const frame = () => {
      const width = view.preferredWidth(80);
      const rows = view.render(width);
      assert.equal(view.preferredWidth(80), width);
      return rows;
    };
    assert.deepEqual(frame(), []);
    assert.equal(reads(), 0, "cold layout and paint skip the hidden snapshot");
    setRows(minRows);
    const rows = frame();
    assert.equal(reads(), 1, "one snapshot serves layout and paint");
    assert.equal(rows.length, minRows, "the minimum overrides the 75% cap");
    assert.match(plain(rows[chrome / 2]), /Time/u);
    const x = columnOf(rows, y, "Models");
    assert.ok(x > 0);
    setRows(minRows - 1);
    assert.deepEqual(frame(), []);
    assert.equal(reads(), 1, "no snapshot below the minimum height");
    click(view, x, y);
    click(view, 76, y);
    assert.equal(closes(), 0);
    setRows(minRows);
    assert.equal(selectedTab(frame()), "Overview", "the hidden tab was inert");
    assert.equal(reads(), 2, "restoring the panel reads one fresh snapshot");
    click(view, x, y);
    assert.equal(selectedTab(view.render(80)), "Models", "the smallest frame has live tabs");
    setRows(40);
    assert.equal(view.render(80).length, chrome + 16, "the dock caps the body at 16 rows");
  });

  test(`stats ${mode} compact width keeps close but has no tab targets or snapshot`, (t) => {
    applyPanelAppearance({ borderLabels: labels });
    t.after(() => applyPanelAppearance({ borderLabels: true }));
    const { view, reads, closes } = mountStats();
    t.after(() => view.dispose());
    const tabs = view.render(20);
    const x = columnOf(tabs, y, "M");
    assert.ok(x > 0);
    const before = reads();
    const narrow = view.render(19);
    assert.equal(reads(), before);
    assert.equal(selectedTab(narrow), undefined);
    assert.equal(columnOf(narrow, y, "✕"), 15);
    click(view, x, y, 19);
    assert.equal(selectedTab(view.render(80)), "Overview", "no phantom tab");
    view.render(20);
    click(view, x, y, 20);
    assert.equal(selectedTab(view.render(80)), "Models", "abbreviated tabs work");
    view.render(19);
    press(view, 15, y, 19);
    release(view, 15, y, 19);
    assert.equal(closes(), 1);
  });
}

test("stats stale targets die with the border-label switch until repaint", () => {
  applyPanelAppearance({ borderLabels: true });
  const { view, renders } = mountStats();
  view.render(80);
  view.handleInput("2"); // Models tab, taller than the viewport
  view.render(80);
  view.handleMouse({ type: "wheel", wheelDelta: 3, width: 80 });
  const scrolled = view.render(80).map(plain);
  const before = renders();
  applyPanelAppearance({ borderLabels: false });
  assert.ok(renders() > before, "the switch requests a repaint");
  // Old tab-row coordinates are inert pre-repaint.
  click(view, columnOf(scrolled, 0, "Tools"), 0);
  // Nor can a wheel scroll by a layout that is gone.
  view.handleMouse({ type: "wheel", wheelDelta: 5, width: 80 });
  assert.equal(selectedTab(view.render(80)), "Models", "stale tab click did nothing");
  const after = view.render(80).map(plain);
  assert.equal(after[3], scrolled[1], "the same row stays at the top of the page");
  // After the repaint the tab row lives at its new coordinate.
  click(view, columnOf(after, 1, "Tools"), 1);
  assert.equal(selectedTab(view.render(80)), "Tools");
  view.dispose();
});

test("views stop observing the switch after dispose", () => {
  applyPanelAppearance({ borderLabels: true });
  const context = mountContext();
  context.view.render(80);
  context.view.dispose();
  const stats = mountStats();
  stats.view.render(80);
  stats.view.dispose();
  const beforeContext = context.renders();
  const beforeStats = stats.renders();
  applyPanelAppearance({ borderLabels: false });
  applyPanelAppearance({ borderLabels: true });
  assert.equal(context.renders(), beforeContext, "context unsubscribed");
  assert.equal(stats.renders(), beforeStats, "stats unsubscribed");
});
