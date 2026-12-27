// Source-loaded panel regressions: no generated runtime, sessions, providers,
// host UI, network or publication.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import * as tuiSdk from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";
import { costBill } from "../../support/cost-bill.mjs";

isolateFixtureAgentDir();
const { visibleWidth } = tuiSdk;
let finalFits;
// Use the normal source loader, observing only the SDK boundary. The final
// row fit uses an empty ellipsis; title/key fits use a nonempty one.
const jiti = createJiti(import.meta.url, {
  fsCache: false,
  moduleCache: true,
  virtualModules: {
    "@earendil-works/pi-tui": {
      ...tuiSdk,
      truncateToWidth(input, width, ellipsis, pad) {
        const fitted = tuiSdk.truncateToWidth(input, width, ellipsis, pad);
        if (ellipsis === "") finalFits?.push({ input, width, fitted });
        return fitted;
      },
    },
  },
});
const { costChromeRows, costTable, costTitle, createCostFramePainter, costSummary } =
  await jiti.import("../../../packages/lantern/cost-view.ts");

function costFrame(table, rowTheme, width) {
  const raw = [];
  const saved = finalFits;
  finalFits = raw;
  let painted;
  try {
    painted = createCostFramePainter().paint(table, rowTheme, width);
  } finally {
    finalFits = saved;
  }
  assert.equal(raw.length, painted.length);
  return raw.map(({ input }) => {
    const fitted = tuiSdk.truncateToWidth(input, width, "");
    finalFits?.push({ input, width, fitted });
    return fitted;
  });
}
const { createMonitorPanels } = await jiti.import("../../../packages/lantern/monitor-panels.ts");
const { panelAppearance, panelChrome, applyPanelAppearance } = await jiti.import(
  "../../../packages/joinery/controls.ts",
);
const panelChromeCloseHit = panelChrome.closeHit;

const theme = {
  fg: (tone, text) => `\x1b[${tone === "accent" ? 36 : tone === "muted" ? 90 : 37}m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
  bg: (_tone, text) => `\x1b[44m${text}\x1b[0m`,
};
const usageRow = {
  key: "anthropic/claude-sonnet",
  input: 1200,
  output: 200,
  cacheRead: 300,
  cacheWrite: 0,
  cost: 0.123,
};
const contextSnapshot = () => ({
  usage: { tokens: 100, contextWindow: 1000, percent: 10 },
  categories: [],
  items: [],
  allocation: "proportional",
  attribution: "complete",
  replay: "selected",
  rawTokens: 100,
  note: "estimates",
});

const withBorderLabels = (enabled) => {
  applyPanelAppearance({ borderLabels: enabled });
  return enabled;
};

test("shared close hit stays put and moves from the border to the interior row", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  assert.equal(panelAppearance().borderLabels, true);
  assert.deepEqual(panelChromeCloseHit(80), { x: 76, width: 1, y: 0 });
  withBorderLabels(false);
  assert.equal(panelAppearance().borderLabels, false);
  assert.deepEqual(panelChromeCloseHit(80), { x: 76, width: 1, y: 1 });
});

test("Cost panel title and chrome budget share the top band size", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  const table = costTable(costBill([usageRow]), 20);
  withBorderLabels(true);
  const onTitle = costTitle(theme, 80);
  assert.equal(onTitle.length, 1);
  assert.equal(costChromeRows(), 6);
  const onFrame = costFrame(table, theme, 80);

  withBorderLabels(false);
  const offTitle = costTitle(theme, 80);
  assert.equal(offTitle.length, 3);
  const offHover = costTitle(theme, 80, true);
  assert.notDeepEqual(offHover, offTitle, "the close glyph still has a hover repaint");
  assert.equal(plain(offHover[1]).includes("✕"), true);
  assert.equal(costChromeRows(), 8, "budget includes the two inserted rows");
  const offFrame = costFrame(table, theme, 80);
  assert.equal(offFrame.length, onFrame.length + 2, "frame grows by exactly the band");
  assert.equal(plain(offFrame[0]).includes("Usage"), false);
  assert.match(plain(offFrame[1]), /Usage · estimated cost/);
  assert.equal(plain(offFrame[1]).includes("✕"), true);
  assert.match(plain(offFrame[2]), /^├─+┤$/);
  for (const line of offFrame) assert.equal(visibleWidth(line), 80);
});

test("Cost paints bounded single-line model labels without changing accounting keys", () => {
  const keys = [
    "compaction/local/\x1b[31mmeter\x1b[0m\npart\u202enext\u2028row",
    `local/bounded${"\u0301".repeat(200)}`,
    `local/${"測".repeat(200)}`,
  ];
  const rows = keys.map((key) => ({
    key,
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cost: 0,
    costPartial: true,
  }));
  const bill = costBill(rows);
  const table = costTable(bill, 20);
  const labels = table.body.slice(0, rows.length).map((row) => row.key);
  assert.deepEqual(
    table.body.slice(0, rows.length).map((row) => row.usage.key),
    keys,
  );
  assert.equal(labels[0], "Agent compact · meter part next row");
  assert.ok(labels[1].endsWith("…"));
  assert.ok(labels[2].endsWith("…"));
  for (const label of labels) {
    assert.ok([...label].length <= 97);
    assert.ok(visibleWidth(label) <= 72);
  }
  const plainTheme = { fg: (_tone, text) => text, bold: String, bg: (_tone, text) => text };
  const frame = costFrame(table, plainTheme, 120);
  assert.ok(frame.some((line) => /Agent compact · meter part next row\s.*\? │/u.test(line)));
  for (const line of frame) assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  const summary = costSummary(bill).split("\n");
  assert.equal(summary.length, 5);
  assert.match(summary[1], /^Agent compact · local\/meter part next row: .* \$\?$/u);
  for (const line of summary) assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
});

test("default Cost titles keep a narrow-width readability floor", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  for (let width = 8; width < 13; width++) {
    const [title] = costTitle(theme, width).map(plain);
    assert.equal(visibleWidth(title), width);
    assert.match(title, width >= 9 ? /^╭─+ ✕ ─╮$/ : /^╭─+╮$/);
  }
  assert.equal(plain(costTitle(theme, 13)[0]), "╭─ Usage ✕ ─╮");
  withBorderLabels(false);
  assert.match(plain(costTitle(theme, 20)[0]), /^╭─+╮$/);
  assert.match(plain(costTitle(theme, 20)[1]), /Usage/);
});

test("Cost drops the whole title scope before crowding the close control", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  for (const inlaid of [true, false]) {
    withBorderLabels(inlaid);
    const full = inlaid ? 30 : 29;
    for (const width of [14, full - 1, full, full + 1]) {
      const title = plain(costTitle(theme, width)[inlaid ? 0 : 1]);
      assert.equal(visibleWidth(title), width);
      assert.equal(title.indexOf("✕"), width - 4);
      assert.match(title, width < full ? / Usage [─ ]*✕/u : / Usage · estimated cost [─ ]*✕/u);
    }
  }
});

test("narrow widths keep exact line widths in both modes", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  const table = costTable(costBill([usageRow]), 20);
  for (const width of [1, 2, 3, 5, 6, 7, 8, 9, 12, 20]) {
    for (const enabled of [true, false]) {
      withBorderLabels(enabled);
      for (const line of costTitle(theme, width)) assert.equal(visibleWidth(line), width);
      for (const line of costFrame(table, theme, width)) assert.equal(visibleWidth(line), width);
    }
  }
});

function footerFixture(usageRows = [usageRow], panelTheme = theme) {
  let renders = 0;
  const events = new EventEmitter();
  const listeners = new EventEmitter();
  const overlays = [];
  const tui = {
    mode: "fullscreen",
    terminal: { rows: 40, columns: 80 },
    requestRender() {
      renders++;
    },
    showOverlay(component, options) {
      const entry = { component, options, hidden: false };
      overlays.push(entry);
      return {
        hide() {
          entry.hidden = true;
        },
        isFocused: () => false,
        isHidden: () => entry.hidden,
        focus() {},
      };
    },
  };
  const on = (emitter) => (name, fn) => {
    emitter.on(name, fn);
    return () => emitter.off(name, fn);
  };
  const panels = createMonitorPanels({
    pi: { events: { on: on(events) }, on: on(listeners) },
    ctx: { hasUI: true, ui: {} },
    tui,
    theme: panelTheme,
    usage: () => costBill(usageRows),
    contextSnapshot,
    compaction: () => undefined,
    isCurrent: () => true,
  });
  return {
    panels,
    overlays,
    tui,
    get renders() {
      return renders;
    },
    paint(width = 80) {
      return overlays.length ? overlays.at(-1).component.render(width) : [];
    },
  };
}

test("footer Cost panel re-budgets and repaints on a live switch flip", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  const h = footerFixture();
  t.after(() => h.panels.dispose());
  h.panels.toggleCost();
  const on = h.paint();
  const onRenders = h.renders;
  assert.equal(h.overlays.length, 1);

  withBorderLabels(false);
  assert.equal(h.renders, onRenders + 1, "open footer panel repaints on the switch");
  const off = h.paint();
  assert.equal(off.length, on.length + 2, "painted stack height tracks the new band");
  assert.equal(plain(off[0]).includes("Usage"), false);
  assert.match(plain(off[1]), /Usage · estimated cost/);

  h.panels.dispose();
  const afterDispose = h.renders;
  withBorderLabels(true);
  assert.equal(h.renders, afterDispose, "footer teardown unsubscribes its listener");
});

test("repeated Cost panel paints preserve exact styled bytes and follow live changes", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  const usageRows = Array.from({ length: 8 }, (_, index) => ({
    ...usageRow,
    key: `fixture/\x1b]8;;https://example.invalid/\x1b\\模型 e\u0301 ${index} long label\x1b]8;;\x1b\\`,
  }));
  let muted = 90;
  const liveTheme = {
    ...theme,
    fg: (tone, text) => (tone === "muted" ? `\x1b[${muted}m${text}\x1b[0m` : theme.fg(tone, text)),
  };
  const h = footerFixture(usageRows, liveTheme);
  t.after(() => h.panels.dispose());
  h.panels.toggleCost();
  const { component, options } = h.overlays[0];
  const checkPaint = () => {
    assert(options.visible());
    const { columns, rows } = h.tui.terminal;
    const width = Math.min(columns, options.width);
    const table = costTable(costBill(usageRows), rows - 1 - costChromeRows());
    const expected = costFrame(table, liveTheme, width);
    const actual = component.render(width);
    assert.deepEqual(actual, expected, "memoized paint must byte-match a fresh SDK fit");
    return actual;
  };
  const first = checkPaint();
  assert.notEqual(checkPaint(), first, "the returned render arrays are not reused");
  first[1] = "caller mutation";
  checkPaint();

  const oldTheme = checkPaint();
  muted = 35;
  assert.notDeepEqual(checkPaint(), oldTheme, "same theme object can produce new styling");
  const oldCost = checkPaint();
  usageRows[0].cost = 9.876;
  const newCost = checkPaint();
  assert.notDeepEqual(newCost, oldCost);
  assert.match(newCost.map(plain).join("\n"), /9\.876/);

  h.tui.terminal.columns = 25;
  h.tui.terminal.rows = 11;
  withBorderLabels(false);
  const small = checkPaint();
  assert.match(small.map(plain).join("\n"), /\+6 more/);
  assert(small.every((line) => visibleWidth(line) <= 25));
});

function traceFinalFits(paint) {
  const fits = [];
  finalFits = fits;
  try {
    return { lines: paint(), fits };
  } finally {
    finalFits = undefined;
  }
}

const linked = (text, path = "") =>
  `\x1b]8;;https://example.invalid/${path}\x1b\\${text}\x1b]8;;\x1b\\`;

test("Cost panel clips styled overflow on a miss and reuses those exact bytes on a hit", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  const modelName = "e\u0301";
  const usageRows = [{ ...usageRow, key: `fixture/${modelName}` }];
  const linkedTheme = {
    ...theme,
    fg: (tone, text) => (text === modelName ? linked(theme.fg(tone, text)) : theme.fg(tone, text)),
  };
  const h = footerFixture(usageRows, linkedTheme);
  t.after(() => h.panels.dispose());
  // Narrower than a frame around one cell; at any other width a row fits as it is.
  h.tui.terminal.columns = 3;
  h.panels.toggleCost();
  const paint = () => traceFinalFits(() => h.paint(h.tui.terminal.columns));

  const table = costTable(costBill(usageRows), 20);
  const narrow = traceFinalFits(() => costFrame(table, linkedTheme, 3));
  const model = narrow.fits[2];
  assert(visibleWidth(model.input) > 3, "the frame and one cell overflow the raw row");
  assert.notEqual(model.fitted, model.input, "final clipping must actually change the bytes");
  assert.equal(visibleWidth(model.fitted), 3);

  assert.deepEqual(paint(), narrow, "cold paint uses the exact SDK fit");
  const warm = paint();
  assert.deepEqual(
    warm.lines,
    narrow.lines,
    "a cache hit must return the clipped bytes, not raw input",
  );
  assert.deepEqual(warm.fits, [], "an identical short frame skips all final fits");

  const wider = traceFinalFits(() => costFrame(table, linkedTheme, 4));
  assert.equal(wider.fits[2].input, model.input, "resize leaves the raw model row unchanged");
  assert.notEqual(
    wider.lines[2],
    narrow.lines[2],
    "the same raw row clips differently at the new width",
  );
  h.tui.terminal.columns = 4;
  assert.deepEqual(paint(), wider, "resize refits even identical raw rows");
});

test("Cost painter only reuses the first 32 rows of a stable frame", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  const usageRows = Array.from({ length: 36 }, (_, i) => ({
    ...usageRow,
    key: `fixture/model-${i}`,
  }));
  const table = costTable(costBill(usageRows), usageRows.length);
  const painter = createCostFramePainter();
  const expected = traceFinalFits(() => costFrame(table, theme, 80));
  assert(expected.fits.length > 32);
  assert(expected.fits.every(({ input, fitted }) => input.length <= 2048 && fitted.length <= 2048));
  assert.deepEqual(
    traceFinalFits(() => painter.paint(table, theme, 80)),
    expected,
  );

  const warm = traceFinalFits(() => painter.paint(table, theme, 80));
  assert.deepEqual(warm.lines, expected.lines, "uncached tail rows are still drawn normally");
  assert.deepEqual(
    warm.fits,
    expected.fits.slice(32),
    "index 31 is reused and index 32 is refitted",
  );
});

test("Cost painter bounds both raw and fitted strings at 2048 UTF-16 units", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  const modelName = "a";
  const table = costTable(costBill([{ ...usageRow, key: `fixture/${modelName}` }]), 1);
  const modelRow = 2;
  for (const [bounded, other, width] of [
    ["input", "fitted", 2],
    ["fitted", "input", 4],
  ]) {
    // To isolate the raw limit, put the long OSC bytes past the clip. To
    // isolate the fitted limit, keep the OSC bytes and clip just one plain
    // cell: the SDK appends a reset, so the fitted string actually grows.
    const paddedTheme = (path) => ({
      bold: (text) => text,
      fg(_tone, text) {
        if (text !== modelName) return text;
        return bounded === "input" ? text + linked("", path) : linked(text, path);
      },
    });
    const base = traceFinalFits(() => costFrame(table, paddedTheme(""), width)).fits[modelRow];
    for (const units of [2048, 2049]) {
      const extra = units - base[bounded].length;
      const path = "😀".repeat(Math.floor(extra / 2)) + "a".repeat(extra % 2);
      const decorated = paddedTheme(path);
      const expected = traceFinalFits(() => costFrame(table, decorated, width));
      const target = expected.fits[modelRow];
      const label = `${bounded} at ${units} units`;
      assert.equal(target[bounded].length, units, label);
      assert(target[other].length <= 2048, `${label}: only one bound is under test`);

      const painter = createCostFramePainter();
      assert.deepEqual(
        traceFinalFits(() => painter.paint(table, decorated, width)),
        expected,
        label,
      );
      const warm = traceFinalFits(() => painter.paint(table, decorated, width));
      assert.deepEqual(warm.lines, expected.lines, `${label}: retention must not change display`);
      assert.deepEqual(warm.fits, units === 2048 ? [] : [target], `${label}: final refits`);
    }
  }
});

test("Cost panel explicitly invalidates before repainting an unchanged frame", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  const h = footerFixture();
  t.after(() => h.panels.dispose());
  h.panels.toggleCost();
  const paint = () => traceFinalFits(() => h.paint());
  const initial = paint();
  assert.equal(initial.fits.length, initial.lines.length);
  assert.deepEqual(paint().fits, []);

  // Do not paint between flips: the next raw frame matches the cached one,
  // so a refit proves explicit invalidation, not a changed cache key.
  withBorderLabels(false);
  withBorderLabels(true);
  assert.deepEqual(paint(), initial, "the chrome listener clears a byte-identical frame");
  assert.deepEqual(paint().fits, []);

  h.panels.toggleCost();
  h.panels.toggleCost();
  assert.deepEqual(paint(), initial, "closing the panel clears its cache before reopening");
});

test("a tiny OFF hides the Cost panel rather than clipping its bottom", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(false);
  const h = footerFixture([usageRow, { ...usageRow, key: "openai/gpt-5", cost: 0.2 }]);
  h.tui.terminal.rows = 10; // one dock row leaves nine stack rows
  t.after(() => h.panels.dispose());
  h.panels.toggleCost();
  const options = h.overlays[0].options;
  assert.equal(options.visible(), true, "the minimal OFF frame fits nine rows");
  const frame = h.paint();
  assert.equal(frame.length, 9, "the complete frame includes model, total and overflow");
  assert.match(plain(frame.at(-1)), /^╰─+╯$/, "the bottom edge is painted, not clipped");

  h.tui.terminal.rows = 9; // one row short of the complete frame
  assert.equal(options.visible(), false, "the stack hides instead of clipping the bottom");

  h.tui.terminal.rows = 10;
  assert.equal(options.visible(), true, "the same options reveal the complete frame again");
  assert.deepEqual(h.paint(), frame);
});

test("context footer panel hides instead of compacting when the OFF bands cannot fit", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  withBorderLabels(true);
  const h = footerFixture();
  h.tui.terminal.rows = 9;
  t.after(() => h.panels.dispose());
  h.panels.toggleContext();
  assert.equal(h.overlays.length, 1);
  const options = h.overlays[0].options;
  assert.equal(options.visible(), true, "the six-row ON floor fits");
  const renders = h.renders;

  withBorderLabels(false);
  assert.equal(options.visible(), false, "the ten-row OFF floor hides the panel");
  assert.ok(h.renders > renders, "the host repaints after the switch");

  withBorderLabels(true);
  assert.equal(options.visible(), true, "the six-row ON floor fits again");

  h.panels.dispose();
  const afterDispose = h.renders;
  withBorderLabels(false);
  assert.equal(h.renders, afterDispose, "context teardown unsubscribes its listener");
});
