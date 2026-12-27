import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { setImmediate } from "node:timers/promises";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  createCenteredPanel,
  joinGroups,
  panelChrome,
} from "../../../packages/joinery/controls.ts";
import { styledText as inkCells } from "../../support/panel-style.mjs";
import {
  panelAppearance,
  panelChromeCloseHit,
  panelChromeLayout,
  panelInlay,
  panelInlayWidth,
  panelInsetLabelRows,
  panelTitleRows,
  panelTextRect,
  applyPanelAppearance,
  onPanelAppearanceChange,
} from "../../../packages/joinery/internal/panel-chrome.mjs";
import {
  panelCloseHit,
  panelRule,
  panelTitleRow,
} from "../../../packages/joinery/internal/panel-frame.mjs";

const inlayMetrics = {
  clip: (text, columns) => truncateToWidth(text, columns),
  width: visibleWidth,
};
const titleMetrics = {
  clip: (text, columns) => truncateToWidth(text, columns, "…"),
  width: visibleWidth,
};
const theme = { fg: (_color, text) => text, bold: (text) => text };
const ansi = {
  fg: (color, text) =>
    `\x1b[${color === "accent" ? 36 : color === "borderAccent" ? 34 : 2}m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
};

const inks = { border: 94, borderMuted: 90, borderAccent: 34, accent: 36, muted: 37, dim: 35 };
const piTheme = {
  style(text, { fg }) {
    return this.fg(fg, text);
  },
  fg(role, text) {
    assert.ok(Object.hasOwn(inks, role), role);
    return `\x1b[${inks[role]}m${text}\x1b[39m`;
  },
  bold: ansi.bold,
};

function painted(row, role) {
  return inkCells(row)
    .filter(([, codes]) => codes.includes(inks[role]))
    .map(([glyph]) => glyph)
    .join("");
}

function corner(glyph, focused) {
  return focused ? piTheme.fg("borderAccent", ansi.bold(glyph)) : piTheme.fg("border", glyph);
}

const original = panelAppearance().borderLabels;
afterEach(() => applyPanelAppearance({ borderLabels: original }));

test("panel appearance defaults to border labels and validates before applying", () => {
  assert.deepEqual(panelAppearance(), { borderLabels: true });
  assert.ok(Object.isFrozen(panelAppearance()), "readers get a frozen copy");
  assert.notEqual(panelAppearance(), panelAppearance());
  applyPanelAppearance({ borderLabels: false });
  assert.equal(panelAppearance().borderLabels, false);
  applyPanelAppearance({ borderLabels: true });
  assert.equal(panelAppearance().borderLabels, true);
  assert.throws(() => applyPanelAppearance({ borderLabels: "yes" }), TypeError);
  assert.throws(() => applyPanelAppearance({ borderLabels: 1 }), TypeError);
  assert.throws(() => applyPanelAppearance({ borderLabels: null }), TypeError);
  for (const value of [undefined, null, false, "inset"])
    assert.throws(() => applyPanelAppearance(value), TypeError);
  assert.equal(panelAppearance().borderLabels, true);
  applyPanelAppearance({});
  applyPanelAppearance({ futureField: 1 });
  assert.equal(panelAppearance().borderLabels, true, "an omitted field keeps its value");
});

test("applying an appearance notifies only real changes and isolates observer failures", (t) => {
  const calls = [];
  const offA = onPanelAppearanceChange(() => calls.push("a"));
  const offThrow = onPanelAppearanceChange(() => {
    throw new Error("boom");
  });
  const offB = onPanelAppearanceChange(() => calls.push("b"));
  t.after(() => {
    offA();
    offThrow();
    offB();
  });
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(calls, []);
  applyPanelAppearance({ borderLabels: false });
  assert.deepEqual(calls, ["a", "b"]);
  offA();
  offA();
  offThrow();
  offB();
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(calls, ["a", "b"]);
});

test("appearance listeners are validated and dispose idempotently", () => {
  assert.throws(() => onPanelAppearanceChange("nope"), TypeError);
  let calls = 0;
  const off = onPanelAppearanceChange(() => {
    calls += 1;
  });
  off();
  off();
  applyPanelAppearance({ borderLabels: false });
  assert.equal(calls, 0);
});

test("reusing an appearance callback gives each subscriber its own disposer", (t) => {
  let calls = 0;
  const listener = () => calls++;
  const first = onPanelAppearanceChange(listener);
  const second = onPanelAppearanceChange(listener);
  t.after(first);
  t.after(second);
  applyPanelAppearance({ borderLabels: false });
  assert.equal(calls, 2);
  first();
  first();
  applyPanelAppearance({ borderLabels: true });
  assert.equal(calls, 3, "disposing one registration leaves the other live");
  second();
  applyPanelAppearance({ borderLabels: false });
  assert.equal(calls, 3);
});

test("cross-bundle state shares the versioned global symbol", async () => {
  const other = await import(
    new URL("../../../packages/joinery/internal/panel-chrome.mjs?bundle=2", import.meta.url).href
  );
  assert.equal(typeof globalThis[Symbol.for("pi-alehouse:joinery:panel-appearance:v1")], "object");
  applyPanelAppearance({ borderLabels: false });
  assert.equal(other.panelAppearance().borderLabels, false);
  other.applyPanelAppearance({ borderLabels: true });
  assert.equal(panelAppearance().borderLabels, true);
});

test("panelChromeLayout defaults to unframed plain chrome", () => {
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(panelChromeLayout(), {
    top: { placement: "plain", rows: 1, labelY: 0 },
    bottom: { placement: "plain", rows: 1, labelY: 0 },
    rows: 2,
    bodyY: 1,
    footerFromBottom: 1,
  });
});

test("panelChromeLayout follows the global switch for framed chrome", () => {
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(panelChromeLayout({ framed: true }), {
    top: { placement: "border", rows: 1, labelY: 0 },
    bottom: { placement: "border", rows: 1, labelY: 0 },
    rows: 2,
    bodyY: 1,
    footerFromBottom: 1,
  });
  applyPanelAppearance({ borderLabels: false });
  assert.deepEqual(panelChromeLayout({ framed: true }), {
    top: { placement: "inside", rows: 3, labelY: 1 },
    bottom: { placement: "inside", rows: 3, labelY: 1 },
    rows: 6,
    bodyY: 3,
    footerFromBottom: 2,
  });
});

test("panelTextRect shares border-label bands and excludes gutters", () => {
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(panelTextRect(40, 12), { x: 1, y: 1, width: 38, height: 10 });
  applyPanelAppearance({ borderLabels: false });
  assert.deepEqual(panelTextRect(40, 12), { x: 1, y: 3, width: 38, height: 6 });
  assert.deepEqual(panelTextRect(40, 12, { inset: 2, bottom: 1 }), {
    x: 2,
    y: 3,
    width: 36,
    height: 8,
  });
  assert.deepEqual(panelTextRect(40, 12, { inset: 3, top: 4, bottom: 2 }), {
    x: 3,
    y: 4,
    width: 34,
    height: 6,
  });
});

test("panelTextRect refuses empty, fractional and unverifiable geometry", () => {
  for (const value of [NaN, Infinity, -1, 0, 0.5]) {
    assert.equal(panelTextRect(value, 12), undefined);
    assert.equal(panelTextRect(40, value), undefined);
    for (const key of ["inset", "top", "bottom"])
      assert.equal(panelTextRect(40, 12, { [key]: value }), undefined);
  }
  assert.equal(panelTextRect(2, 12), undefined);
  assert.equal(panelTextRect(40, 2), undefined);
  assert.equal(panelTextRect(40, 12, { inset: 20 }), undefined);
  assert.equal(panelTextRect(40, 12, { top: 11 }), undefined);
  assert.equal(panelTextRect(40, 12, { bottom: 11 }), undefined);
});

test("panelChromeLayout bands count independently", () => {
  applyPanelAppearance({ borderLabels: false });
  const layout = panelChromeLayout({ framed: true });
  assert.equal(layout.rows, layout.top.rows + layout.bottom.rows);
  assert.equal(layout.bodyY, layout.top.rows);
  assert.equal(layout.footerFromBottom, layout.bottom.rows - layout.bottom.labelY);
  assert.equal(layout.top.rows, 3);
  assert.equal(layout.bottom.rows, 3);
});

test("panelChromeCloseHit moves the shared hit's row with the global switch", () => {
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(panelChromeCloseHit(40), { x: 36, y: 0, width: 1 });
  assert.deepEqual(panelChromeCloseHit(9), { x: 5, y: 0, width: 1 });
  assert.equal(panelChromeCloseHit(8), undefined);
  applyPanelAppearance({ borderLabels: false });
  assert.deepEqual(panelChromeCloseHit(40), { x: 36, y: 1, width: 1 });
  assert.deepEqual(panelChromeCloseHit(9), { x: 5, y: 1, width: 1 });
  assert.equal(panelChromeCloseHit(8), undefined);
});

test("panelChromeCloseHit normalizes nonfinite and narrow widths", () => {
  for (const width of [NaN, Infinity, -Infinity, -5, 0, 8])
    assert.equal(panelChromeCloseHit(width), undefined);
  assert.deepEqual(panelChromeCloseHit(9), { x: 5, y: 0, width: 1 });
  assert.deepEqual(panelChromeCloseHit(9.9), { x: 5, y: 0, width: 1 });
});

test("panelInlayWidth keeps the shared capacity and closable bound", () => {
  assert.equal(panelInlayWidth(40, "top", true), 32);
  assert.equal(panelInlayWidth(40, "top", false), 34);
  assert.equal(panelInlayWidth(40, "bottom", true), 34);
  assert.equal(panelInlayWidth(9, "top", true), 1);
  assert.equal(panelInlayWidth(8, "top", true), 2);
  assert.equal(panelInlayWidth(0, "top", false), 0);
  assert.equal(panelInlayWidth(-5, "top", false), 0);
});

test("panelInlayWidth normalizes nonfinite, negative and fractional widths", () => {
  for (const width of [NaN, Infinity, -Infinity, -5, -0.5])
    assert.equal(panelInlayWidth(width, "top", false), 0);
  assert.equal(panelInlayWidth(5, "top", false), 0);
  assert.equal(panelInlayWidth(6, "top", false), 0);
  assert.equal(panelInlayWidth(7, "top", false), 1);
  assert.equal(panelInlayWidth(8, "top", false), 2);
  assert.equal(panelInlayWidth(9, "top", false), 3);
  assert.equal(panelInlayWidth(8.9, "top", false), 2);
  assert.equal(panelInlayWidth(9.9, "top", true), 1);
});

test("panelInlay keeps its border geometry and close tail", () => {
  const bottom = panelInlay(theme, 40, "footer", "bottom", inlayMetrics);
  assert.equal(bottom, "╰─ footer " + "─".repeat(29) + "╯");
  assert.equal(visibleWidth(bottom), 40);

  const top = panelInlay(theme, 40, "title", "top", inlayMetrics, { closable: true });
  assert.equal(top, "╭─ title " + "─".repeat(26) + " ✕ ─╮");
  assert.equal(visibleWidth(top), 40);

  const flushStart = panelInlay(theme, 40, "title", "top", inlayMetrics, {
    closable: true,
    flush: { start: true },
  });
  assert.equal(flushStart, "╭──title " + "─".repeat(26) + " ✕ ─╮");

  const flushEnd = panelInlay(theme, 40, "footer", "bottom", inlayMetrics, {
    flush: { end: true },
  });
  assert.equal(flushEnd, "╰─ footer" + "─".repeat(30) + "╯");

  const both = panelInlay(theme, 40, "footer", "bottom", inlayMetrics, {
    flush: { start: true, end: true },
  });
  assert.equal(both, "╰──footer" + "─".repeat(30) + "╯");
});

test("a leading grapheme modifier keeps close hits aligned with both painted label bands", () => {
  const width = 24;
  const label = "🏽 Status";
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    const { x, y } = panelChromeCloseHit(width);
    for (const rows of [
      panelChrome.labelRows(ansi, width, label, "top", { closable: true }),
      panelTitleRows(ansi, width, label, titleMetrics, true),
    ]) {
      const row = stripTerminalSequences(rows[y]);
      assert(row.includes(label));
      assert.equal(visibleWidth(row), width);
      assert.equal(visibleWidth(row.slice(0, row.indexOf("✕"))), x);
    }
  }
});

test("panelInlay degrades to a bare rule below six columns", () => {
  for (const width of [0, 1, 2, 3, 4, 5])
    for (const kind of ["top", "bottom"]) {
      const row = panelInlay(theme, width, "title", kind, inlayMetrics, {
        closable: true,
        closeHovered: true,
        flush: { start: true, end: true },
      });
      assert.equal(row, panelRule(theme, width, kind));
      assert.equal(visibleWidth(row), width);
    }
  // Six and seven columns still fit the inlay chrome.
  assert.equal(panelInlay(theme, 6, "x", "top", inlayMetrics), "╭─  ─╮");
  assert.equal(panelInlay(theme, 7, "x", "top", inlayMetrics), "╭─ x ─╮");
  assert.equal(visibleWidth(panelInlay(theme, 6, "x", "top", inlayMetrics)), 6);
});

test("panelInlay normalizes nonfinite geometry instead of overflowing", () => {
  for (const width of [NaN, Infinity, -Infinity, -5])
    for (const kind of ["top", "bottom"]) {
      const row = panelInlay(theme, width, "title", kind, inlayMetrics, {
        closable: true,
        closeHovered: true,
        flush: { start: true },
      });
      assert.equal(row, panelRule(theme, 0, kind));
      assert.equal(visibleWidth(row), 0);
    }
});

test("panelInlay keeps exact bytes at supported eight-plus widths", () => {
  const expected = [
    [8, "╭─ x ──╮"],
    [9, "╭─ x ───╮"],
    [10, "╭─ x ────╮"],
    [11, "╭─ x ─────╮"],
    [12, "╭─ x ──────╮"],
  ];
  for (const [width, row] of expected) {
    assert.equal(panelInlay(theme, width, "x", "top", inlayMetrics), row);
    assert.equal(visibleWidth(row), width);
  }
  assert.equal(panelInlay(theme, 9, "x", "top", inlayMetrics, { closable: true }), "╭─ x ✕ ─╮");
});

test("panelInlay bounds long and wide labels without overflow", () => {
  for (const width of [9, 14, 24, 40, 80])
    for (const label of ["x".repeat(200), "标题".repeat(40), ""]) {
      const row = panelInlay(theme, width, label, "top", inlayMetrics, { closable: true });
      assert.equal(visibleWidth(row), width);
      assert.ok(stripTerminalSequences(row).endsWith(" ✕ ─╮"));
    }
});

const labels = [
  "Stats",
  "用量 · 👩‍💻",
  "a very long label that must be clipped",
  "\x1b[31mred\x1b[39m",
];

for (const [name, th] of [
  ["plain", theme],
  ["ANSI", ansi],
])
  for (const kind of ["top", "bottom"])
    test(`inset label rows preserve width and chrome: ${name}/${kind}`, () => {
      for (const width of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 24, 64])
        for (const label of labels)
          for (const closable of [false, true]) {
            const rows = panelInsetLabelRows(th, width, label, kind, titleMetrics, { closable });
            assert.equal(rows.length, 3);
            assert.equal(rows[0], panelRule(th, width, kind === "top" ? "top" : "divider"));
            assert.equal(rows[2], panelRule(th, width, kind === "top" ? "divider" : "bottom"));
            for (const row of rows) assert.equal(visibleWidth(row), width);
            const body = stripTerminalSequences(rows[1]);
            if (width === 0) {
              assert.equal(body, "");
              continue;
            }
            assert.equal(body[0], "│");
            assert.equal(body[body.length - 1], "│");
            if (width >= 7) assert.ok(body.startsWith("│ "));
            const close = kind === "top" && closable && panelCloseHit(width);
            if (close) {
              const index = body.indexOf("✕");
              assert.ok(index >= 0);
              assert.equal(visibleWidth(body.slice(0, index)), width - 4);
              assert.equal(close.x, width - 4);
              assert.ok(body.endsWith("✕  │"));
              assert.ok(!body.includes("─"));
            } else {
              assert.ok(!body.includes("✕"));
              if (width >= 7) assert.ok(body.endsWith(" │"));
            }
          }
    });

test("inset label rows degrade to blank bodies at tiny widths", () => {
  for (const [width, expected] of [
    [0, ""],
    [1, "│"],
    [2, "││"],
    [3, "│ │"],
    [4, "│  │"],
    [5, "│   │"],
    [6, "│    │"],
  ]) {
    const rows = panelInsetLabelRows(theme, width, "Stats", "top", titleMetrics, {
      closable: true,
    });
    assert.equal(stripTerminalSequences(rows[1]), expected);
    assert.equal(visibleWidth(rows[1]), width);
  }
});

test("inset label rows reject nonfinite geometry without overflow", () => {
  for (const width of [NaN, Infinity, -Infinity, -5]) {
    const rows = panelInsetLabelRows(theme, width, "Stats", "top", titleMetrics, {
      closable: true,
    });
    assert.deepEqual(rows, ["", "", ""]);
  }
});

test("an inset label lines up with the body text on both sides", () => {
  for (const width of [24, 64])
    for (const closable of [false, true]) {
      const rows = panelInsetLabelRows(theme, width, "Stats", "top", titleMetrics, { closable });
      const body = stripTerminalSequences(rows[1]);
      assert.ok(body.startsWith("│ Stats"));
      assert.equal(body.indexOf("Stats"), panelChrome.labelColumn(false));
    }
  const { x, width } = panelChrome.textRect(24, 9, { inset: 2 }, false);
  assert.equal(panelChrome.labelColumn(false), x);
  assert.equal(panelChrome.labelWidth(24, "bottom", false, false), width);
  const label = { left: "keys", right: "1–4 of 9" };
  const [, row] = panelChrome.labelRows(theme, 24, label, "bottom", { borderLabels: false });
  assert.equal(stripTerminalSequences(row), "│ keys        1–4 of 9 │");
});

test("close glyph keeps the shared x and moves to the inset row", () => {
  for (const width of [9, 10, 11, 24, 64]) {
    const rows = panelInsetLabelRows(theme, width, "Stats", "top", titleMetrics, {
      closable: true,
    });
    const body = stripTerminalSequences(rows[1]);
    const index = body.indexOf("✕");
    assert.equal(index, width - 4);
    assert.equal(panelCloseHit(width).x, index);
    applyPanelAppearance({ borderLabels: false });
    assert.deepEqual(panelChromeCloseHit(width), { x: index, y: 1, width: 1 });
    applyPanelAppearance({ borderLabels: true });
    assert.deepEqual(panelChromeCloseHit(width), { x: index, y: 0, width: 1 });
  }
});

test("bottom inset rows never draw the close glyph", () => {
  for (const width of [9, 24, 64]) {
    const rows = panelInsetLabelRows(theme, width, "Stats", "bottom", titleMetrics, {
      closable: true,
    });
    assert.ok(!stripTerminalSequences(rows[1]).includes("✕"));
  }
});

test("close hover changes only glyph emphasis in the inset row", () => {
  for (const width of [9, 10, 24, 64]) {
    const idle = panelInsetLabelRows(ansi, width, "Stats", "top", titleMetrics, {
      closable: true,
    });
    const hovered = panelInsetLabelRows(ansi, width, "Stats", "top", titleMetrics, {
      closable: true,
      closeHovered: true,
    });
    assert.equal(stripTerminalSequences(hovered[1]), stripTerminalSequences(idle[1]));
    assert.equal(visibleWidth(hovered[1]), width);
    assert.notEqual(hovered[1], idle[1]);
    assert.ok(idle[1].includes("\x1b[2m✕\x1b[39m"));
    assert.ok(hovered[1].includes("\x1b[36m\x1b[1m✕\x1b[22m\x1b[39m"));
  }
  const idle = panelInsetLabelRows(theme, 24, "Stats", "top", titleMetrics, { closable: true });
  const hovered = panelInsetLabelRows(theme, 24, "Stats", "top", titleMetrics, {
    closable: true,
    closeHovered: true,
  });
  assert.deepEqual(hovered, idle);
});

test("focus colors and bolds only the four corners, never a stroke or divider", () => {
  const muted = (text) => piTheme.fg("borderMuted", text);
  for (const focused of [true, false]) {
    const edge = (left, count, right) =>
      corner(left, focused) + muted("─".repeat(count)) + corner(right, focused);
    for (const [kind, width, expected] of [
      ["top", 1, muted("─")],
      ["top", 2, edge("╭", 0, "╮")],
      ["top", 3, edge("╭", 1, "╮")],
      ["top", 4, edge("╭", 2, "╮")],
      ["top", 7, edge("╭", 5, "╮")],
      ["top", 24, edge("╭", 22, "╮")],
      ["bottom", 1, muted("─")],
      ["bottom", 2, edge("╰", 0, "╯")],
      ["bottom", 24, edge("╰", 22, "╯")],
      ["divider", 1, muted("─")],
      ["divider", 2, muted("├┤")],
      ["divider", 24, muted("├" + "─".repeat(22) + "┤")],
    ]) {
      const row = panelChrome.rule(piTheme, width, kind, { focused });
      assert.deepEqual(inkCells(row), inkCells(expected));
      if (focused) assert.deepEqual(inkCells(panelRule(piTheme, width, kind)), inkCells(expected));
      assert.equal(stripTerminalSequences(row), panelChrome.rule(theme, width, kind));
    }
  }
});

test("double edges leave split-label seams, sides and dividers muted even with focus", () => {
  const edges = { top: false, bottom: true, left: true, right: false };
  const label = { left: "L", right: "R" };
  const { fg } = piTheme;
  for (const borderLabels of [true, false]) {
    const middle = borderLabels
      ? " L " + fg("borderMuted", "══") + " R "
      : fg("borderMuted", "═".repeat(8));
    for (const focused of [true, false]) {
      const options = { focused, borderLabels, edges };
      const rows = panelChrome.labelRows(piTheme, 12, label, "bottom", options);
      const stroke = fg("borderMuted", "═");
      const expected = corner("╚", focused) + stroke + middle + stroke + corner("╛", focused);
      assert.deepEqual(inkCells(rows.at(-1)), inkCells(expected));
      assert.deepEqual(
        rows.map((row) => stripTerminalSequences(row)),
        panelChrome.labelRows(theme, 12, label, "bottom", options),
      );
      if (!borderLabels) {
        assert.equal(painted(rows[0], "borderMuted"), "╟──────────┤");
        assert.equal(painted(rows[1], "borderMuted"), "║│");
      }
    }
  }
});

test("explicit flush choices override only the specified end of a split label", () => {
  const label = { left: "", right: "R" };
  const edge = (flush) => panelChrome.labelRows(theme, 12, label, "bottom", { flush })[0];
  assert.equal(edge({ end: true }), "╰────── R──╯");
  assert.equal(edge({ start: false }), "╰─ ──── R ─╯");
});

test("a flush label adds muted strokes just inside the corner highlights", () => {
  for (const focused of [true, false]) {
    const [row] = panelChrome.labelRows(piTheme, 7, "X", "bottom", {
      focused,
      flush: { start: true, end: true },
    });
    assert.equal(stripTerminalSequences(row), "╰──X──╯");
    assert.equal(painted(row, "borderMuted"), "────");
    assert.equal(painted(row, focused ? "borderAccent" : "border"), "╰╯");
  }
});

test("titles stay bold accent in either layout; hover changes only the close glyph", () => {
  for (const borderLabels of [true, false]) {
    for (const focused of [true, false]) {
      for (const closeHovered of [false, true]) {
        const options = { focused, closable: true, borderLabels, closeHovered };
        const rows = panelChrome.titleRows(piTheme, 14, "Tab", options);
        const title = rows[borderLabels ? 0 : 1];
        const cells = inkCells(title).filter(([glyph]) => "Tab✕".includes(glyph));
        assert.deepEqual(cells, [
          ["T", [1, inks.accent]],
          ["a", [1, inks.accent]],
          ["b", [1, inks.accent]],
          ["✕", closeHovered ? [1, inks.accent] : [inks.muted]],
        ]);
        assert.equal(painted(rows[0], focused ? "borderAccent" : "border"), "╭╮");
      }
    }
  }
});

test("a custom title drops its whole scope before clipping the bold accent name", () => {
  const name = (text) => piTheme.fg("accent", ansi.bold(text));
  const builds = name("Builds");
  const scoped = builds + piTheme.fg("dim", " · local");
  for (const [columns, expected] of [
    [undefined, scoped],
    [14, scoped],
    [13, builds],
    [6, builds],
    [4, name("Bui…")],
    [1, name("…")],
  ]) {
    const title = panelChrome.title(
      piTheme,
      "\x1b[4mBuilds\x1b[24m",
      "\x1b[31mlocal\x1b[39m",
      columns,
    );
    assert.deepEqual(inkCells(title), inkCells(expected));
  }
  for (const blank of ["", " ", "\u200b"]) {
    assert.deepEqual(inkCells(panelChrome.title(piTheme, "Builds", blank)), inkCells(builds));
    assert.equal(panelChrome.title(piTheme, blank, "local"), "");
  }
  for (const columns of [0, -1, NaN]) {
    const title = panelChrome.title(piTheme, "Builds", "local", columns);
    assert.equal(joinGroups(piTheme, [title, "Status"]), "Status");
  }
});

test("simple and custom titles keep the centered controls aligned through ANSI slicing", () => {
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    const width = 30;
    const resize = createCenteredPanel({
      terminal: () => ({ columns: 80, rows: 24 }),
      minHeight: 3,
      minWidth: width,
      theme: piTheme,
      requestRender() {},
      changed() {},
    });
    for (const [name, scope] of [
      ["🏽 Status"],
      ["A\u0d4e"],
      ["🏽 Status", "local"],
      ["A\u0d4e", "local"],
      ["Builds", "x\u0d4e"],
      ["Builds", "🏽 Status"],
    ]) {
      const label = scope
        ? panelChrome.title(piTheme, name, scope, resize.titleWidth(width))
        : name;
      const top = scope
        ? panelChrome.labelRows(piTheme, width, label, "top", { closable: true })
        : panelChrome.titleRows(piTheme, width, label, { closable: true });
      const rows = [
        ...top,
        "│" + " ".repeat(width - 2) + "│",
        panelChrome.rule(piTheme, width, "bottom"),
      ];
      const frame = resize.paint(rows, width, visibleWidth(label));
      const row = stripTerminalSequences(frame[borderLabels ? 0 : 1]);
      assert.ok(row.includes(name), row);
      if (scope) assert.ok(row.includes(` · ${scope}`), row);
      assert.equal(visibleWidth(row), width, row);
      assert.equal(visibleWidth(row.split("□")[0]), width - 6, row);
      assert.equal(visibleWidth(row.split("✕")[0]), width - 4, row);
    }
  }
});

test("title corners never tint the label padding, with or without focus", () => {
  for (const width of [6, 9]) {
    for (const focused of [true, false]) {
      const [row] = panelChrome.titleRows(piTheme, width, "X", { focused });
      const expected =
        corner("╭", focused) +
        piTheme.fg("borderMuted", "─") +
        piTheme.fg("accent", ansi.bold(" X ")) +
        piTheme.fg("borderMuted", "─".repeat(width - 6)) +
        corner("╮", focused);
      assert.deepEqual(inkCells(row), inkCells(expected));
    }
  }
});

test("focus changes only the corners of a bare closable rule", () => {
  const { fg } = piTheme;
  for (const options of [{}, { focused: true }, { focused: false }]) {
    const row = panelChrome.rule(piTheme, 10, "top", { ...options, closable: true });
    const focused = options.focused !== false;
    const expected =
      corner("╭", focused) +
      fg("borderMuted", "────") +
      ` ${fg("muted", "✕")} ` +
      fg("borderMuted", "─") +
      corner("╮", focused);
    assert.deepEqual(inkCells(row), inkCells(expected));
  }
});

test("a minimal theme never receives an unknown border role", () => {
  const roles = new Set();
  const minimal = {
    fg(role, text) {
      roles.add(role);
      return text;
    },
  };
  assert.equal(panelChrome.rule(minimal, 6, "bottom", { focused: false }), "╰────╯");
  assert.deepEqual([...roles], ["borderMuted"]);
});

test("an unrelated bold property cannot break a foreground-only frame adapter", () => {
  const { fg } = piTheme;
  const expected = fg("borderAccent", "╭") + fg("borderMuted", "─") + fg("borderAccent", "╮");
  for (const bold of [false, undefined, () => "wrong glyph"]) {
    assert.deepEqual(inkCells(panelChrome.rule({ fg, bold }, 3, "top")), inkCells(expected));
  }
});

test("a public palette does not add a border role to a fixed fg adapter", () => {
  const palette = { borderAccent: "\x1b[34m", borderMuted: "\x1b[90m" };
  const roles = new Set();
  const adapter = {
    colors: { border: 123 },
    fg(role, text) {
      roles.add(role);
      return palette[role] + text + "\x1b[39m";
    },
  };
  for (const width of [2, 4, 9, 24]) {
    const row = panelChrome.rule(adapter, width, "top", { focused: false });
    assert.equal(visibleWidth(row), width);
    assert.equal(painted(row, "borderMuted"), `╭${"─".repeat(width - 2)}╮`);
  }
  assert.deepEqual([...roles], ["borderMuted"]);
});

test("optional corner styling can add SGR but cannot replace, move or add glyphs", () => {
  for (const style of [
    () => {
      throw new Error("unsupported role");
    },
    () => undefined,
    (text) => piTheme.fg("border", "─".repeat(text.length)),
    (text) => `\x1b[2C${text}`,
    (text) => `undefined${text}`,
  ]) {
    const row = panelChrome.rule({ ...piTheme, style }, 9, "top", { focused: false });
    assert.deepEqual(inkCells(row), inkCells(piTheme.fg("borderMuted", "╭───────╮")));
  }
});

test("a passive edge falls back synchronously and contains a late style rejection", async () => {
  const adapter = {
    ...piTheme,
    async style() {
      await setImmediate();
      throw new Error("unrelated async style");
    },
  };
  const row = panelChrome.rule(adapter, 4, "top", { focused: false });
  assert.deepEqual(inkCells(row), inkCells(piTheme.fg("borderMuted", "╭──╮")));
  await setImmediate(); // Let node:test detect an unhandled rejection.
});

test("a required stroke failure is not retried as an optional corner failure", () => {
  let failed = false;
  const adapter = {
    ...piTheme,
    fg(role, text) {
      if (role === "borderMuted" && !failed) {
        failed = true;
        throw new Error("required role failed");
      }
      return piTheme.fg(role, text);
    },
  };
  assert.throws(
    () => panelChrome.rule(adapter, 8, "top", { focused: false }),
    /required role failed/,
  );
});

test("panelChrome.labelRows follows the shared placement unless a panel overrides it", () => {
  const close = { closable: true, flush: { start: true } };
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(panelChrome.labelRows(theme, 14, "footer", "bottom"), ["╰─ footer ───╯"]);
  assert.deepEqual(panelChrome.labelRows(theme, 14, "title", "top", close), ["╭──title─ ✕ ─╮"]);

  applyPanelAppearance({ borderLabels: false });
  assert.deepEqual(panelChrome.labelRows(theme, 14, "footer", "bottom"), [
    "├────────────┤",
    "│ footer     │",
    "╰────────────╯",
  ]);
  assert.deepEqual(panelChrome.labelRows(theme, 14, "title", "top", close), [
    "╭────────────╮",
    "│ title   ✕  │",
    "├────────────┤",
  ]);
  assert.deepEqual(
    panelChrome.labelRows(theme, 14, "title", "top", { ...close, borderLabels: true }),
    ["╭──title─ ✕ ─╮"],
  );
  assert.equal(panelAppearance().borderLabels, false);
});

test("panelTitleRows uses the title primitive on and the inset band off", () => {
  applyPanelAppearance({ borderLabels: true });
  assert.deepEqual(panelTitleRows(theme, 40, "Stats", titleMetrics, true, false), [
    panelTitleRow(theme, 40, "Stats", titleMetrics, true, false),
  ]);
  applyPanelAppearance({ borderLabels: false });
  assert.deepEqual(
    panelTitleRows(theme, 40, "Stats", titleMetrics, true, false),
    panelInsetLabelRows(theme, 40, theme.fg("accent", theme.bold("Stats")), "top", titleMetrics, {
      closable: true,
      closeHovered: false,
    }),
  );
});

test("panelTitleRows keeps the close glyph on the border or the inset row", () => {
  for (const width of [9, 24, 64]) {
    applyPanelAppearance({ borderLabels: true });
    const on = panelTitleRows(theme, width, "Stats", titleMetrics, true, false);
    assert.equal(on.length, 1);
    assert.equal(stripTerminalSequences(on[0]).indexOf("✕"), width - 4);
    assert.deepEqual(panelChromeCloseHit(width), { x: width - 4, y: 0, width: 1 });
    applyPanelAppearance({ borderLabels: false });
    const off = panelTitleRows(theme, width, "Stats", titleMetrics, true, false);
    assert.equal(off.length, 3);
    assert.equal(stripTerminalSequences(off[1]).indexOf("✕"), width - 4);
    assert.deepEqual(panelChromeCloseHit(width), { x: width - 4, y: 1, width: 1 });
  }
});

test("panelTitleRows bounds every row at the requested width", () => {
  for (const global of [true, false]) {
    applyPanelAppearance({ borderLabels: global });
    for (const width of [0, 1, 8, 9, 24, 64])
      for (const closable of [false, true]) {
        const rows = panelTitleRows(theme, width, "Stats", titleMetrics, closable, false);
        for (const row of rows) assert.equal(visibleWidth(row), width);
      }
  }
});

test("panelTitleRows normalizes nonfinite geometry in both modes", () => {
  for (const global of [true, false]) {
    applyPanelAppearance({ borderLabels: global });
    for (const width of [NaN, Infinity, -Infinity, -5]) {
      const rows = panelTitleRows(theme, width, "Stats", titleMetrics, true, false);
      for (const row of rows) assert.equal(visibleWidth(row), 0);
    }
  }
});

test("panelChrome.labelRows normalizes nonfinite geometry in both modes", () => {
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (const width of [NaN, Infinity, -Infinity, -5])
      assert.deepEqual(
        panelChrome.labelRows(theme, width, "Stats", "top", { closable: true }),
        borderLabels ? [""] : ["", "", ""],
      );
  }
});

test("panelChrome.labelRows bounds both modes across zero through twelve", () => {
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (let width = 0; width <= 12; width++)
      for (const kind of ["top", "bottom"])
        for (const closable of [false, true]) {
          const rows = panelChrome.labelRows(theme, width, "Stats", kind, { closable });
          assert.equal(rows.length, borderLabels ? 1 : 3);
          for (const row of rows) assert.equal(visibleWidth(row), width);
        }
  }
});
