import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

// Direct source import: this regression must not depend on a build.
const { createJiti } = await import("jiti");
const jiti = createJiti(import.meta.url, { fsCache: false });
const { detailMenuFits, renderDetailActionsMenu } = await jiti.import(
  "../../../packages/steward/ui/agent-detail-actions-menu.ts",
);

const plain = { fg: (_color, text) => text, bold: (text) => text };
const ansi = {
  fg: (color, text) =>
    `\x1b[${color === "accent" ? 36 : color === "muted" ? 2 : 34}m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
};
/** A theme that paints with visible CJK-width decoration, not zero-width ANSI. */
const cjk = { fg: (_color, text) => `「${text}」`, bold: (text) => text };

const menu = (overrides = {}) =>
  renderDetailActionsMenu({
    width: 40,
    height: 6,
    info: false,
    toolsExpanded: false,
    theme: plain,
    ...overrides,
  });

const stripped = (rows) => rows.map((row) => stripTerminalSequences(row));
const label = (out, index) => {
  const item = out.items[index];
  return stripped(out.rows)[item.y].slice(item.from, item.to);
};

test("menu is undefined below or at the minimum viewport and for invalid dimensions", () => {
  for (const width of [0, 1, 7, 15, -3, Number.NaN, Number.POSITIVE_INFINITY, 15.9])
    assert.equal(menu({ width }), undefined, `width ${width}`);
  for (const height of [0, 1, -1, Number.NaN, Number.POSITIVE_INFINITY, 1.9])
    assert.equal(menu({ height }), undefined, `height ${height}`);
  for (const width of [undefined, null, "40", Number("x")])
    assert.equal(menu({ width }), undefined, `non-number width ${String(width)}`);
  // Fractional viewports floor to whole cells: 16.9 cells is 16.
  assert.ok(menu({ width: 16.9 }), "16.9 floors to a usable 16");
  assert.equal(menu({ width: 15.9 }), undefined, "15.9 floors to an unusable 15");
});

test("Runs adds a selectable third row and takes priority over the frame", () => {
  assert.deepEqual(menu({ selected: 2 }), menu(), "no third selection without Runs");
  assert.equal(detailMenuFits(16, 2, true), false);
  assert.equal(menu({ height: 2, showRunsEntry: true }), undefined);
  for (const height of [3, 4, 5]) {
    assert.equal(detailMenuFits(16, height, true), true);
    const out = menu({ width: 16, height, showRunsEntry: true, selected: 2, info: true });
    assert.equal(out.rows.length, height === 5 ? 5 : 3);
    assert.deepEqual(
      out.items.map(({ kind }) => kind),
      ["transcript", "tools", "runs"],
    );
    assert.equal(label(out, 0), "  Transcript");
    assert.equal(label(out, 2), "▸ Runs");
    for (const row of out.rows) assert.equal(visibleWidth(row), 16);
  }
  const idle = menu({ showRunsEntry: true, theme: ansi });
  assert.equal(label(idle, 2), "  Runs");
  assert.ok(idle.rows[idle.items[2].y].includes("\x1b[36m\x1b[1mR\x1b[22m"));
});

test("sizes 1..200: every row spans the viewport and every item stays inside it", () => {
  for (let width = 1; width <= 200; width++) {
    const out = menu({ width });
    if (width < 16) {
      assert.equal(out, undefined, `width ${width}`);
      continue;
    }
    assert.equal(out.rows.length, 4, `width ${width} keeps the compact box`);
    for (const row of out.rows) assert.equal(visibleWidth(row), width, `width ${width}`);
    assert.deepEqual(
      out.items.map((item) => item.kind),
      ["info", "tools"],
      `width ${width}`,
    );
    for (const item of out.items) {
      assert.ok(item.from >= 0 && item.from < item.to && item.to <= width, `width ${width}`);
      const cells = stripped(out.rows)[item.y].slice(item.from, item.to);
      assert.ok(cells.length > 0 && !cells.includes("│"), `width ${width} targets only text`);
    }
    // Everything left of the popup edge is pure padding a caller may skip.
    assert.ok(out.from >= 0 && out.from < width, `width ${width}`);
    for (const row of stripped(out.rows))
      assert.match(row.slice(0, out.from), /^ *$/, `width ${width} keeps left cells blank`);
    // Keyboard discoverability is part of the contract at every width. The
    // mnemonic lives inside the label, so no bracket keycap or trailing repeat.
    // The first option is selected, so it has the list cursor.
    assert.match(label(out, 0), /^▸ (Info( \+\d+)?|Transcript)$/, `width ${width}`);
    assert.match(label(out, 1), /^ {2}(Expand tools|Collapse tools|Tools)$/, `width ${width}`);
  }
  for (let height = 1; height <= 200; height++) {
    const out = menu({ height });
    if (height < 2) {
      assert.equal(out, undefined, `height ${height}`);
      continue;
    }
    assert.equal(out.rows.length, height >= 4 ? 4 : 2, `height ${height}`);
    for (const row of out.rows) assert.equal(visibleWidth(row), 40, `height ${height}`);
    assert.deepEqual(
      out.items.map((item) => item.y),
      height >= 4 ? [1, 2] : [0, 1],
      `height ${height}`,
    );
  }
});

test("sizes 1..200: click ranges slice exactly to the painted labels", () => {
  for (let width = 16; width <= 200; width++) {
    const out = menu({ width, height: 2 });
    assert.equal(label(out, 0), "▸ Info", `width ${width}`);
    // `Expand tools` and the cursor column need 14 cells, so the borderless
    // floor keeps the full label.
    assert.equal(label(out, 1), "  Expand tools", `width ${width}`);
  }
});

test("every option paints its mnemonic inline, without brackets or a repeat", () => {
  assert.equal(label(menu({}), 0), "▸ Info");
  assert.equal(label(menu({}), 1), "  Expand tools");
  assert.equal(label(menu({ info: true }), 0), "▸ Transcript");
  assert.equal(label(menu({ toolsExpanded: true }), 1), "  Collapse tools");
  assert.equal(label(menu({ selected: 1 }), 0), "  Info");
  assert.equal(label(menu({ selected: 1 }), 1), "▸ Expand tools");
  // The box takes four cells and the cursor two. A label that does not fit
  // drops to the whole word `Tools`, never to an ellipsis.
  for (const [width, expand, collapse] of [
    [16, "Tools", "Tools"],
    [17, "Tools", "Tools"],
    [18, "Expand tools", "Tools"],
    [19, "Expand tools", "Tools"],
    [20, "Expand tools", "Collapse tools"],
    [22, "Expand tools", "Collapse tools"],
  ]) {
    assert.equal(label(menu({ width }), 1), `  ${expand}`, `width ${width}`);
    const expanded = menu({ width, toolsExpanded: true });
    assert.equal(label(expanded, 1), `  ${collapse}`, `width ${width}`);
    assert.ok(!stripped(expanded.rows).join("").includes("…"), `width ${width}: no ellipsis`);
  }
});

test("Info and Transcript swap by page, and the tools label follows its state", () => {
  const transcript = menu({ info: true });
  assert.equal(transcript.items[0].kind, "transcript");
  assert.equal(label(transcript, 0), "▸ Transcript");
  const info = menu({});
  assert.equal(info.items[0].kind, "info");
  assert.equal(label(info, 0), "▸ Info");
  assert.equal(label(info, 1), "  Expand tools");
  assert.equal(label(menu({ toolsExpanded: true }), 1), "  Collapse tools");
});

test("attention diagnostics ride Info as +N and are dropped whole when they cannot fit", () => {
  assert.equal(label(menu({ hiddenNotes: 5 }), 0), "▸ Info +5");
  // The Transcript row never carries the count.
  assert.equal(menu({ info: true, hiddenNotes: 5 }).items[0].kind, "transcript");
  // The count survives the box floor while the inline hint keeps its cells.
  assert.equal(label(menu({ width: 16, hiddenNotes: 5 }), 0), "▸ Info +5");
  // A count that does not fit disappears whole: never a partial `+1` fact,
  // and the mnemonic always survives it.
  for (const [height, counts] of [
    [4, [1e9, 1e10, Number.MAX_SAFE_INTEGER]],
    [2, [1e10, Number.MAX_SAFE_INTEGER]],
  ])
    for (const hiddenNotes of counts) {
      const out = menu({ width: 16, height, hiddenNotes });
      assert.ok(!stripped(out.rows).join("").includes("+"), `+${hiddenNotes} drops whole`);
      assert.equal(label(out, 0), "▸ Info", `count dropped, hint kept (${height})`);
    }
  const fraction = menu({ hiddenNotes: 0.9 });
  assert.ok(fraction, "a fraction of a note is no note");
  assert.equal(fraction.items[0].kind, "info");
  assert.ok(!stripped(fraction.rows).join("").includes("+"), "no count renders for a fraction");
});

test("the selected row paints accent and bold; the other keeps a muted body with an accented key", () => {
  for (const selected of [0, 1]) {
    const out = menu({ theme: ansi, selected });
    const active = out.rows[selected === 0 ? 1 : 2];
    const idle = out.rows[selected === 0 ? 2 : 1];
    assert.ok(active.includes("\x1b[36m\x1b[1m"), `selected ${selected} is accent and bold`);
    assert.ok(!active.includes("\x1b[2m"), `selected ${selected} is not muted`);
    assert.ok(idle.includes("\x1b[2m"), `unselected row of ${selected} is muted`);
    assert.ok(
      idle.includes("\x1b[36m\x1b[1m") || idle.includes("\x1b[1m\x1b[36m"),
      `unselected row of ${selected} keeps its mnemonic accented and bold`,
    );
    assert.equal(visibleWidth(out.rows[1]), 40, "styling never widens a row");
  }
  assert.deepEqual(menu({ selected: 7 }), menu({ selected: 0 }), "unknown selection defaults");
  assert.deepEqual(menu({}), menu({ selected: 0 }), "selection defaults to the first row");
});

test("the menu anchors at the right edge with padding and borders never targeted", () => {
  const out = menu({ width: 60 });
  const rows = stripped(out.rows);
  // The box hugs its widest hinted option: the cursor, `Expand tools`, frame.
  assert.equal(rows[0], `${" ".repeat(42)}╭${"─".repeat(16)}╮`);
  assert.equal(rows[3], `${" ".repeat(42)}╰${"─".repeat(16)}╯`);
  assert.ok(rows[1].startsWith(" ".repeat(42)), "the box hugs the right edge");
  assert.equal(rows[1].trimEnd().endsWith("│"), true, "the box closes at the viewport edge");
  for (const item of out.items) {
    assert.equal(item.from, 44, "options start inside the border and pad");
    assert.ok(rows[item.y][item.from - 1] === " " && rows[item.y][item.to] === " ");
    assert.equal(rows[item.y][item.from - 2], "│", "the border itself never targets");
  }
  const bare = menu({ width: 60, height: 2 });
  // Without a border the widest option hugs the right edge and the other
  // starts beside it, so the cursor keeps its column.
  assert.deepEqual(
    stripped(bare.rows).map((row) => row.slice(46)),
    ["▸ Info        ", "  Expand tools"],
  );
  assert.deepEqual(
    bare.items.map(({ from, to }) => [from, to]),
    [
      [46, 52],
      [46, 60],
    ],
  );
});

test("from reports the popup's left edge so callers can overlay only from there", () => {
  // Boxed: the box's left border column.
  const boxed = menu({ width: 60 });
  assert.equal(boxed.from, 42);
  assert.equal(stripped(boxed.rows)[0][boxed.from], "╭");
  assert.equal(stripped(boxed.rows)[2].slice(boxed.from, 44), "│ ");
  // Borderless: the leftmost option start across both rows.
  const bare = menu({ width: 40, height: 2 });
  assert.equal(bare.from, Math.min(bare.items[0].from, bare.items[1].from));
  assert.equal(bare.from, 40 - visibleWidth("  Expand tools"));
  assert.equal(stripped(bare.rows)[0].slice(0, bare.from), " ".repeat(bare.from));
  // At the floor the capped box spans the whole viewport, so its left edge
  // is column 0 even though the option text starts inside at column 2.
  const floor = menu({ width: 16 });
  assert.equal(floor.from, 0);
  assert.equal(stripped(floor.rows)[1][2], "▸");
});

test("metrics stay cell-based through real ANSI and CJK-width decoration", () => {
  const styled = menu({ theme: ansi, hiddenNotes: 3, selected: 1 });
  for (const row of styled.rows) assert.equal(visibleWidth(row), 40, "ANSI is zero-width");
  assert.equal(label(styled, 0), "  Info +3", "ranges are terminal columns, not indices");
  // A theme that paints visible wide glyphs keeps borderless rows exact and
  // ranges pointing at the painted option, because padding follows cells.
  const decorated = menu({ theme: cjk, height: 2, hiddenNotes: 3, selected: 0 });
  assert.equal(visibleWidth(decorated.rows[0]), 40);
  assert.equal(visibleWidth(decorated.rows[1]), 40);
  assert.equal(label(decorated, 0).trimEnd(), "「▸」 「Info +3」");
  assert.equal(label(decorated, 1).trimEnd(), "  「Expand 」「t」「ools」");
  assert.doesNotThrow(() => menu({ theme: cjk }), "wide decoration never crashes the box");
});
