import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { panelChrome } from "../../../packages/joinery/controls.ts";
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

  const top = panelInlay(theme, 40, "title", "top", inlayMetrics, true);
  assert.equal(top, "╭─ title " + "─".repeat(26) + " ✕ ─╮");
  assert.equal(visibleWidth(top), 40);

  const flushStart = panelInlay(theme, 40, "title", "top", inlayMetrics, true, false, {
    start: true,
  });
  assert.equal(flushStart, "╭──title " + "─".repeat(26) + " ✕ ─╮");

  const flushEnd = panelInlay(theme, 40, "footer", "bottom", inlayMetrics, false, false, {
    end: true,
  });
  assert.equal(flushEnd, "╰─ footer" + "─".repeat(30) + "╯");

  const both = panelInlay(theme, 40, "footer", "bottom", inlayMetrics, false, false, {
    start: true,
    end: true,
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
      const row = panelInlay(theme, width, "title", kind, inlayMetrics, true, true, {
        start: true,
        end: true,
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
      const row = panelInlay(theme, width, "title", kind, inlayMetrics, true, true, {
        start: true,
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
  assert.equal(panelInlay(theme, 9, "x", "top", inlayMetrics, true), "╭─ x ✕ ─╮");
});

test("panelInlay bounds long and wide labels without overflow", () => {
  for (const width of [9, 14, 24, 40, 80])
    for (const label of ["x".repeat(200), "标题".repeat(40), ""]) {
      const row = panelInlay(theme, width, label, "top", inlayMetrics, true);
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
