// The shared parts of a panel's edges and lists, on plain rows and bare themes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences as plain, visibleWidth } from "@earendil-works/pi-tui";
import {
  fitKeyHints,
  fitPanelEdge,
  fitTabs,
  joinGroups,
  listCursor,
  movingKey,
  panelChrome,
  scrollThumb,
} from "../../../packages/joinery/controls.ts";
import { formatOccupancy, formatPercent, formatRange } from "../../../packages/joinery/format.ts";

const codes = { accent: 36, muted: 90, dim: 37, warning: 33, borderAccent: 34, borderMuted: 35 };
const theme = {
  fg: (color, text) => `\x1b[${codes[color]}m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
  underline: (text) => `\x1b[4m${text}\x1b[24m`,
};
const hints = ({ attention } = {}) => [
  { key: "↑↓", label: "choose", role: "move" },
  { key: "Enter", label: "open", role: "main", action: "open" },
  { key: "Tab", label: "view", action: "view" },
  { key: "N", label: "notes", attention, action: "notes" },
  { key: "Esc", label: "close", role: "escape", action: "close" },
];

test("hints give up labels, then themselves, from the least important one", () => {
  const at = (width, options) => plain(fitKeyHints(theme, width, hints(options)).text);
  assert.deepEqual(
    [60, 50, 40, 30, 20, 12, 8, 2].map((width) => at(width)),
    [
      "↑↓ choose · Enter open · Tab view · notes · Esc close",
      "↑↓ · Enter open · Tab view · notes · Esc close",
      "Enter open · Tab view · N · Esc close",
      "Enter open · Tab · Esc close",
      "Enter · Esc close",
      "Esc close",
      "Esc",
      "",
    ],
  );
  assert.deepEqual(
    [60, 40, 30, 20, 15].map((width) => at(width, { attention: true })),
    [
      "↑↓ choose · Enter open · Tab view · ! notes · Esc close",
      "Enter open · Tab · ! notes · Esc close",
      "Enter · ! notes · Esc close",
      "! notes · Esc close",
      "! N · Esc close",
    ],
  );
});

test("a hint's cells are exactly its own, at every width", () => {
  const actions = { Enter: "open", Tab: "view", notes: "notes", N: "notes", Esc: "close" };
  for (const attention of [false, true])
    for (let width = 0; width <= 70; width++) {
      const { text, width: used, areas } = fitKeyHints(theme, width, hints({ attention }));
      assert.equal(visibleWidth(text), used);
      assert(used <= width);
      assert.doesNotMatch(plain(text), /^ · | · $|· {1,}·/u);
      const expected = [];
      for (const match of plain(text).matchAll(/[^·]+/gu)) {
        const label = match[0].trim();
        if (label.startsWith("↑↓")) continue;
        const key = label.replace(/^! /u, "").split(" ")[0];
        const action = actions[key];
        assert(action, label);
        const start = match.index + match[0].indexOf(label);
        expected.push({ start, end: start + label.length, action });
      }
      assert.deepEqual(areas, expected, `${width}: ${plain(text)}`);
    }
});

test("a problem is painted as one, with or without its key", () => {
  const paint = (hint) => fitKeyHints(theme, 40, [{ label: "notes", attention: true, ...hint }]);
  assert.equal(
    paint({ key: "N" }).text,
    `${theme.fg("warning", "! ")}${theme.fg("accent", theme.bold("n"))}${theme.fg("warning", "otes")}`,
  );
  assert.equal(paint({}).text, theme.fg("warning", "! ") + theme.fg("warning", "notes"));
  assert.equal(plain(fitKeyHints(theme, 3, [{ label: "notes", attention: true }]).text), "!");
});

test("an edge keeps Esc, a problem, the position and then the other hints", () => {
  const position = { first: 6, last: 10, total: 20, previous: "back", next: "on" };
  const at = (width, options, where = position) => {
    const { label } = fitPanelEdge(theme, width, hints(options), where);
    return [plain(label.left), plain(label.right)];
  };
  assert.deepEqual(at(60), ["Enter open · Tab view · notes · Esc close", "‹ 6–10 of 20 ›"]);
  assert.deepEqual(at(22), ["Esc", "‹ 6–10 of 20 ›"]);
  assert.deepEqual(at(19), ["Esc close", "‹ ›"], "the figures go before the arrows");
  assert.deepEqual(at(8), ["Esc", ""], "Esc goes last");
  assert.deepEqual(at(22, { attention: true }), ["! N · Esc close", "‹ ›"]);
  assert.deepEqual(at(60, {}, { first: 1, last: 5, total: 5 })[1], "", "all of it is in view");
  assert.deepEqual(at(60, {}, { first: 1, last: 5, total: 9, next: "on" })[1], "1–5 of 9 ›");
});

test("an edge skips painting the arrows-only fallback when the range fits", (t) => {
  const paint = { ...theme };
  const fg = t.mock.method(paint, "fg");
  const position = { first: 1, last: 5, total: 9, next: "on" };
  const { label } = fitPanelEdge(paint, 40, [], position);
  assert.equal(plain(label.right), "1–5 of 9 ›");
  assert.equal(fg.mock.calls.filter(({ arguments: [, text] }) => text === "›").length, 1);
});

test("a range never displaces a warning that fits beside Esc", () => {
  const position = { first: 1, last: 2, total: 12, next: "next" };
  for (let width = 9; width <= 60; width++) {
    const { label, areas } = fitPanelEdge(theme, width, hints({ attention: true }), position);
    const left = plain(label.left);
    assert.match(left, /! (?:N|notes) · Esc/u, `${width}: ${left}`);
    assert(areas.some(({ action }) => action === "notes"));
    assert(visibleWidth(left) + (label.right ? visibleWidth(label.right) + 3 : 0) <= width);
  }
});

test("tiny inset bands have no hint targets until the label paints", () => {
  for (const kind of ["top", "bottom"])
    for (const width of [4, 5, 6, 7]) {
      const room = panelChrome.labelWidth(width, kind, false, false);
      const { text, areas } = fitKeyHints(theme, room, [
        { key: "N", label: "notes", action: "notes" },
      ]);
      const [, band] = panelChrome.labelRows(theme, width, text, kind, { borderLabels: false });
      const row = plain(band);
      if (width < 7) {
        assert.equal(row, `│${" ".repeat(width - 2)}│`);
        assert.deepEqual(areas, [], `${kind} ${width}: ${row}`);
        assert.equal(room, 0);
      } else {
        assert.equal(row, "│ N   │");
        const x = panelChrome.labelColumn(false);
        assert.deepEqual(areas, [{ start: 0, end: 1, action: "notes" }]);
        assert.equal(row[x + areas[0].start], "N");
      }
    }
});

test("an edge's areas land on what they name, on the line and in its band", () => {
  const position = { first: 6, last: 10, total: 20, previous: "back", next: "on" };
  for (const borderLabels of [true, false])
    for (let width = 12; width <= 90; width++) {
      const room = panelChrome.labelWidth(width, "bottom", false, borderLabels);
      const x = panelChrome.labelColumn(borderLabels);
      const { label, areas } = fitPanelEdge(theme, room, hints(), position);
      const rows = panelChrome
        .labelRows(theme, width, label, "bottom", { borderLabels })
        .map(plain);
      const row = rows[borderLabels ? 0 : 1];
      const seen = Object.fromEntries(
        areas.map(({ start, end, action }) => [action, row.slice(x + start, x + end)]),
      );
      assert.equal("back" in seen, row.includes("‹"), row);
      assert.equal("on" in seen, row.includes("›"), row);
      if ("back" in seen) assert.match(seen.back, /^‹ ?$/u, row);
      if ("on" in seen) assert.match(seen.on, /^ ?›$/u, row);
      assert.equal("close" in seen, row.includes("Esc"), row);
      if ("close" in seen) assert.match(seen.close, /^Esc/u, row);
      if (room >= 3) assert.match(row, /Esc/u, `${width}`);
    }
});

const tabs = (selected = 0) =>
  [
    ["All", "All", "A"],
    ["System", "Sys", "S"],
    ["Messages", "Msg", "M"],
  ].map((labels, index) => ({ labels, selected: index === selected, action: labels[0] }));

test("tabs shorten together and keep the selected one to the last", () => {
  const at = (width, selected) => plain(fitTabs(theme, width, tabs(selected)).text);
  assert.equal(at(40), "All  System  Messages");
  assert.equal(at(20), "All  Sys  Msg");
  assert.equal(at(7), "A  S  M");
  assert.equal(at(5), "A S M");
  assert.equal(at(3, 0), "A S");
  assert.equal(at(3, 2), "S M");
  assert.equal(at(1, 2), "M");
  assert.equal(at(0, 2), "");
  assert.deepEqual(fitTabs(theme, 40, []), { text: "", width: 0, areas: [] });
});

test("the selected tab is marked without color, and quietly without focus", () => {
  const marked = theme.underline(theme.bold("System"));
  assert(fitTabs(theme, 40, tabs(1)).text.includes(theme.fg("accent", marked)));
  const quiet = fitTabs(theme, 40, tabs(1), false).text;
  assert(quiet.includes(marked));
  assert(!quiet.includes(theme.fg("accent", marked)));
  const bare = { fg: theme.fg, bold: theme.bold };
  assert(fitTabs(bare, 40, tabs(1)).text.includes(theme.bold("System")), "underline is optional");
});

test("a tab owns the space beside it, and no cell belongs to two", () => {
  for (let width = 0; width <= 30; width++) {
    const options = tabs();
    const { text, areas } = fitTabs(theme, width, options);
    const labels = plain(text).split(/ +/u).filter(Boolean);
    assert.equal(areas.length, labels.length, plain(text));
    let end = 0;
    for (const [index, area] of areas.entries()) {
      assert(area.start >= end && area.end > area.start && area.end <= width);
      if (area.start > 0) assert.equal(area.start, end, "no dead cell between two tabs");
      end = area.end;
      assert.equal(plain(text).slice(area.start, area.end).trim(), labels[index]);
      const tab = options.find((item) => item.labels.includes(labels[index]));
      assert.equal(area.action, tab.action);
    }
  }
});

test("groups, cursor and movement read the same everywhere", () => {
  assert.equal(plain(joinGroups(theme, ["a", undefined, "", "b"])), "a · b");
  assert.equal(joinGroups(theme, [undefined, ""]), "");
  assert.equal(listCursor(theme, true), `${theme.fg("accent", "▸")} `);
  assert.equal(listCursor(theme, true, false), `${theme.fg("dim", "▸")} `);
  assert.equal(listCursor(theme, false), "  ");
  for (const [direction, keys] of Object.entries({
    up: ["\x1b[A", "k", "K"],
    down: ["\x1b[B", "j", "J"],
    left: ["\x1b[D", "h", "H"],
    right: ["\x1b[C", "l", "L"],
    pageUp: ["\x1b[5~", "\x1b[1;2A"],
    pageDown: ["\x1b[6~", "\x1b[1;2B"],
    home: ["\x1b[H"],
    end: ["\x1b[F"],
  }))
    for (const key of keys) assert.equal(movingKey(key), direction, JSON.stringify(key));
  for (const key of ["x", "\r", "\x1b", "\t", " ", "jj"]) assert.equal(movingKey(key), undefined);
});

test("an edge without focus is quiet: no accent, the same cells", () => {
  const paint = (focused, borderLabels) => [
    ...panelChrome.labelRows(theme, 40, "title", "top", {
      closable: true,
      borderLabels,
      focused,
    }),
    panelChrome.rule(theme, 40, "divider", { focused }),
    ...panelChrome.labelRows(theme, 40, "", "bottom", { borderLabels, focused }),
  ];
  for (const borderLabels of [true, false]) {
    const loud = paint(true, borderLabels);
    const quiet = paint(false, borderLabels);
    assert.deepEqual(quiet.map(plain), loud.map(plain));
    assert.deepEqual(paint(undefined, borderLabels), loud, "focused is the default");
    assert(loud.join("").includes("\x1b[34m"));
    assert(!quiet.join("").includes("\x1b[34m"));
  }
});

test("shares and ranges never claim more than they know", () => {
  assert.deepEqual([0, 0.2, 0.5, 1, 40.4, 99.4, 99.6, 100, 104.2].map(formatPercent), [
    "0%",
    "<1%",
    "1%",
    "1%",
    "40%",
    "99%",
    ">99%",
    "100%",
    "104%",
  ]);
  for (const unknown of [undefined, null, NaN, Infinity, -1])
    assert.equal(formatPercent(unknown), "?");
  assert.equal(formatRange(1, 12, 60), "1–12 of 60");
});

test("occupancy has two levels, and its figure agrees with them", () => {
  assert.deepEqual(formatOccupancy(40), { text: "40%" });
  assert.deepEqual(formatOccupancy(69.9), { text: "69%" });
  assert.deepEqual(formatOccupancy(70), { text: "70%", level: "warning" });
  assert.deepEqual(formatOccupancy(89.9), { text: "89%", level: "warning" });
  assert.deepEqual(formatOccupancy(90), { text: "90%", level: "error" });
  assert.deepEqual(formatOccupancy(99.9), { text: ">99%", level: "error" });
  assert.deepEqual(formatOccupancy(104.2), { text: "104%", level: "error" });
  assert.deepEqual(formatOccupancy(null), { text: "?" });
});

test("the scroll thumb spans what is shown, and ends exactly at both ends", () => {
  const rows = (scroll, focused) => {
    const thumb = scrollThumb(theme, scroll, focused);
    return Array.from({ length: scroll.height }, (_, row) => plain(thumb(row) ?? " ")).join("");
  };
  assert.equal(rows({ offset: 0, height: 6, total: 12 }), "┃┃┃   ");
  assert.equal(rows({ offset: 3, height: 6, total: 12 }), "  ┃┃┃ ");
  assert.equal(rows({ offset: 6, height: 6, total: 12 }), "   ┃┃┃");
  // One row always remains, and the ends of a long text still differ.
  assert.equal(rows({ offset: 0, height: 4, total: 4000 }), "┃   ");
  assert.equal(rows({ offset: 3996, height: 4, total: 4000 }), "   ┃");
  // Nothing marks a text that is in view whole, or a pane without rows.
  assert.equal(rows({ offset: 0, height: 4, total: 4 }), "    ");
  assert.equal(rows({ offset: 0, height: 0, total: 4 }), "");
  const at = (focused) => scrollThumb(theme, { offset: 0, height: 1, total: 2 }, focused)(0);
  assert.equal(at(), theme.fg("borderAccent", "┃"));
  assert.equal(at(true), at());
  assert.equal(at(false), theme.fg("borderMuted", "┃"), "quiet without the keyboard");
});

test("two keys can share a label, each with cells of its own", () => {
  const save = { key: "g", label: "save as default", action: "user" };
  const pair = [{ ...save, also: { key: "W", action: "workspace" } }];
  const full = fitKeyHints(theme, 40, pair);
  assert.equal(plain(full.text), "G/W save as default");
  assert.deepEqual(full.areas, [
    { start: 0, end: 1, action: "user" },
    { start: 2, end: 3, action: "workspace" },
  ]);
  const bare = fitKeyHints(theme, 5, pair);
  assert.equal(plain(bare.text), "G/W");
  assert.deepEqual(bare.areas, full.areas);
  const failing = fitKeyHints(theme, 40, [{ ...pair[0], attention: true }]);
  assert.equal(plain(failing.text), "! G/W save as default");
  assert.deepEqual(failing.areas[0], { start: 2, end: 3, action: "user" });
});
