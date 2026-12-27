import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { openCenteredPanel, openDockedPanel } from "../../../packages/joinery/index.ts";
import { applyPanelAppearance, panelAppearance } from "../../../packages/joinery/controls.ts";
import { assertAnsiStyle } from "../../support/panel-style.mjs";
import { plainTheme as theme, testTerminal } from "./terminal.mjs";

const noop = () => {};
const rootText = "VISIBLE ROOT TEXT";
const f2 = "\x1bOQ";
const right = "\x1b[C";
const escape = "\x1b";

// Real Pi compositor, terminal-input callback and selection; no TTY or system clipboard.
function fixture(t, { columns = 80, rows = 24 } = {}) {
  const { terminal, key, mouse, press, release } = testTerminal(columns, rows);
  const copies = [];
  const tui = new TuiAltScreen(terminal, false, undefined, {
    copyOnSelect: false,
    async copySelection(text) {
      copies.push(text);
      return true;
    },
  });
  // Stands in for Pi's editor, which has the keyboard by default.
  const root = {
    render: (width) => Array(rows).fill(`${rootText} `.repeat(columns).slice(0, width)),
    invalidate: noop,
    getText: () => "",
    setText: noop,
  };
  const previous = panelAppearance();
  applyPanelAppearance({ borderLabels: true });
  tui.setLayoutRoot(root);
  tui.setFocus(root);
  tui.start();
  const panels = [];
  t.after(() => {
    try {
      for (const panel of panels.reverse()) panel.close();
    } finally {
      tui.stop({ preserveScreen: true });
      applyPanelAppearance(previous);
    }
  });
  return {
    tui,
    open(factory, options, panelTheme = theme) {
      const panel = factory(tui, panelTheme, { renderBody: () => ["Panel body"], ...options });
      panels.push(panel);
      return panel;
    },
    paint() {
      tui.renderNow();
      return tui.getScreenLines().map(stripTerminalSequences);
    },
    key,
    focusRoot: () => tui.setFocus(root),
    press,
    release,
    drag(from, to, modifiers = 0) {
      mouse(from, "M", modifiers);
      mouse(to, "M", modifiers | 32);
      mouse(to, "m", modifiers);
    },
    copy: () => tui.copySelectionToClipboard(),
    copies,
  };
}

function assertDockFrame(screen, lowerRows, stage) {
  const markers = screen.flatMap(
    (line) => line.match(/\b(?:UPPER|MIDDLE|LOWER)(?: BODY)?\b|╰─/g) ?? [],
  );
  assert.deepEqual(
    markers,
    [
      "UPPER",
      "UPPER BODY",
      "╰─",
      "MIDDLE",
      "MIDDLE BODY",
      "MIDDLE BODY",
      "╰─",
      "LOWER",
      ...Array(lowerRows).fill("LOWER BODY"),
      "╰─",
    ],
    `${stage}: each dock title, body and bottom edge is visible in stack order`,
  );
  assert.deepEqual(
    screen.filter((line) => line.includes("Esc close")),
    [screen[screen.findLastIndex((line) => line.includes("UPPER BODY")) + 1]],
    `${stage}: only the dock with the keyboard says what Esc does`,
  );
}

function dockTitleRows(screen) {
  return screen.flatMap((line, y) => (/╭─ (?:UPPER|MIDDLE|LOWER) /.test(line) ? [y] : []));
}

function mountThreeDocks(f, { mixed, middleRows = () => 2, onUpperClose }) {
  let lowerRows = 6;
  function add(title, count, onClose) {
    const panel = f.open(openDockedPanel, {
      title,
      width: 35,
      renderBody: (_width, budget) => Array(count(budget)).fill(`${title} BODY`),
      onClose,
    });
    f.paint();
    return panel;
  }
  const lower = add("LOWER", () => lowerRows);
  add("MIDDLE", middleRows);
  // Focus raises LOWER above MIDDLE in native paint order, not in dock layout.
  if (mixed) lower.focus();
  add("UPPER", () => 1, onUpperClose);
  return () => {
    lowerRows = 3;
  };
}

for (const mixed of [false, true]) {
  test(`three docks stay disjoint through a lower dock shrink (${mixed ? "mixed" : "normal"} paint order)`, (t) => {
    const f = fixture(t, { columns: 60, rows: 22 });
    const shrinkLower = mountThreeDocks(f, { mixed });
    const initial = f.paint();
    assertDockFrame(initial, 6, "initial frame");
    assert.deepEqual(dockTitleRows(initial), [6, 9, 13]);

    shrinkLower();
    const first = f.paint();
    const settled = f.paint();
    assertDockFrame(settled, 3, "settled frame");
    assert.deepEqual(dockTitleRows(settled), [9, 12, 16]);
    assertDockFrame(first, 3, "first frame after shrink");
  });
}

function upperClosePoint(screen) {
  const y = screen.findIndex((line) => line.includes("╭─ UPPER "));
  const x = screen[y]?.indexOf("✕");
  assert.ok(x >= 0, "the upper dock paints a close control");
  return [x, y];
}

for (const moves of [false, true]) {
  test(`upper dock close press ${moves ? "expires on actual movement" : "survives when only its requested margin changes"}`, (t) => {
    const f = fixture(t, { columns: 60, rows: 22 });
    let closes = 0;
    const shrinkLower = mountThreeDocks(f, {
      mixed: true,
      // Absorb the newly freed rows on the settled paint, or let UPPER drop.
      middleRows: moves ? () => 2 : (budget) => Math.max(1, budget - 9),
      onUpperClose: () => closes++,
    });
    const initial = upperClosePoint(f.paint());
    shrinkLower();
    const first = upperClosePoint(f.paint());
    assert.deepEqual(first, initial);
    f.press(first);
    assert.equal(closes, 0, "a press alone never closes the dock");

    const settled = upperClosePoint(f.paint());
    assert.deepEqual(settled, moves ? [first[0], first[1] + 3] : first);
    f.release(settled);
    if (moves) {
      assert.equal(closes, 0, "the old release cannot close the moved dock");
      f.press(settled);
      f.release(settled);
    }
    assert.equal(closes, 1, "a press and release on the same painted control closes the dock");
  });
}

for (const [kind, factory, reservedRows] of [
  ["centered", openCenteredPanel, 2],
  ["docked", openDockedPanel, 1],
]) {
  for (const placement of ["inlaid", "inset"]) {
    test(`${kind} ${placement}: a blank footer leaves one bottom rule and a usable body`, async (t) => {
      const rows = 10;
      const width = 36;
      const f = fixture(t, { rows });
      applyPanelAppearance({ borderLabels: placement === "inlaid" });
      const inset = placement === "inset";
      const available = rows - reservedRows;
      let budget;
      const renderBody = (_width, maxRows) => {
        budget = maxRows;
        // Deliberately return more than fits, so the paint must honor the budget too.
        return Array.from({ length: rows }, (_, i) => `BODY ${i + 1}`);
      };
      const defaultPanel = f.open(factory, { title: "DEFAULT", width, renderBody });
      assert.ok(f.paint().some((line) => line.includes("Esc close")));
      assert.equal(budget, available - (inset ? 6 : 2));
      defaultPanel.close();

      let closes = 0;
      budget = undefined;
      f.open(factory, {
        title: "",
        footer: inset ? " \t\u2066\u2069" : "",
        width,
        renderBody,
        onClose: () => closes++,
      });
      const screen = f.paint();
      const expectedBudget = available - (inset ? 4 : 2);
      assert.equal(budget, expectedBudget, "only Inset gains two body rows");
      const top = screen.findIndex((line) => line.includes("╭"));
      const bottom = screen.findIndex((line) => line.includes(`╰${"─".repeat(width - 2)}╯`));
      assert.equal(bottom, top + available - 1, "a full frame ends on an unbroken bottom rule");
      const body = screen.flatMap((line) => line.match(/BODY \d+/) ?? []);
      assert.deepEqual(
        body,
        Array.from({ length: expectedBudget }, (_, i) => `BODY ${i + 1}`),
      );
      const last = body.at(-1);
      assert.ok(screen[bottom - 1].includes(last), "the last body row touches the bottom rule");
      if (inset) {
        const x = screen[bottom - 1].indexOf(last);
        f.drag([x, bottom - 1], [x + last.length - 1, bottom - 1]);
        assert.equal(await f.copy(), true);
        assert.deepEqual(f.copies, [last]);
      }

      const closeY = top + (inset ? 1 : 0);
      assert.match(screen[closeY], /\bPanel\b.*✕/);
      const closePoint = [screen[closeY].indexOf("✕"), closeY];
      f.press(closePoint);
      f.release(closePoint);
      assert.equal(closes, 1, "the painted close control is still active");
    });
  }

  test(`${kind}: a leading emoji modifier keeps the right frame outside native body selection`, async (t) => {
    const f = fixture(t);
    const width = 40;
    const styled = "🏽 " + "x".repeat(width - 7);
    const rows = ["🏽 Status", "👍🏽 Ready", [{ text: styled, bold: true }]];
    f.open(
      factory,
      { title: "Selection", width, renderBody: () => rows },
      {
        ...theme,
        bold: (text) => `\x1b[1m${text}\x1b[22m`,
      },
    );
    const screen = f.paint();
    for (const text of ["🏽 Status", "👍🏽 Ready", styled]) {
      const y = screen.findIndex((line) => line.includes(text));
      const line = screen[y];
      const left = line.indexOf("│");
      assert.equal(visibleWidth(line.slice(left, line.lastIndexOf("│") + 1)), width);
      const label = text.split(" ")[1];
      assert.equal(visibleWidth(line.slice(left, line.indexOf(label))), 5);
      f.drag([left + 2, y], [left + width - 3, y]);
      assert.equal(await f.copy(), true);
      assert.equal(f.copies.at(-1).trimStart(), text);
    }
  });

  test(`${kind}: leading zero-width marks stay in the body with or without ANSI styling`, async (t) => {
    const f = fixture(t);
    const width = 40;
    const texts = ["\u0301", "\ufe0f", "\u200d"].flatMap((mark) => [mark + "Plain", mark + "Bold"]);
    f.open(
      factory,
      {
        title: "Selection",
        width,
        renderBody: () =>
          texts.map((text) => (text.endsWith("Bold") ? [{ text, bold: true }] : text)),
      },
      { ...theme, bold: (text) => `\x1b[1m${text}\x1b[22m` },
    );
    const screen = f.paint();
    for (const text of texts) {
      const y = screen.findIndex((line) => line.includes(text));
      const line = screen[y];
      const left = line.indexOf("│");
      assert.equal(visibleWidth(line.slice(left, line.lastIndexOf("│") + 1)), width);
      f.drag([left + 2, y], [left + width - 3, y]);
      assert.equal(await f.copy(), true);
      assert.equal(f.copies.at(-1).trimStart(), text);
    }
  });

  test(`${kind}: a drag starting over stale body paint cannot copy frame or transcript`, async (t) => {
    const f = fixture(t);
    f.open(factory, { title: "Selection", width: 36 });
    const screen = f.paint();
    const row = screen.findIndex((line) => line.includes("Panel body"));
    const inside = [screen[row].indexOf("Panel body"), row];
    const outside = [0, row - 1];
    applyPanelAppearance({ borderLabels: false }); // Retires geometry, but Pi still displays the previous frame.
    f.drag(inside, outside);
    assert.equal(await f.copy(), false);
    assert.deepEqual(f.copies, []);

    f.drag(outside, inside, 4); // Bypass the centered panel's plain-left backdrop gesture.
    assert.equal(await f.copy(), true, "a drag starting in the transcript remains native");
    assert.match(f.copies.at(-1), /^VISIBLE ROOT TEXT/);

    const updated = f.paint();
    const next = updated.findIndex((line) => line.includes("Panel body"));
    const x = updated[next].indexOf("Panel body");
    f.drag([x, next], [x + 9, next]);
    assert.equal(await f.copy(), true);
    assert.equal(f.copies.at(-1), "Panel body");
  });

  test(`${kind}: a title-only paint refreshes the layer Escape can leave`, (t) => {
    const f = fixture(t);
    let layer = "picker";
    const left = [];
    f.open(factory, {
      title: "Layers",
      back: () => layer && { name: layer, run: () => left.push(layer) },
      onClose: () => left.push("close"),
    });
    assert.match(f.paint().join("\n"), /Esc back/);
    f.tui.terminal.columns = 8;
    layer = "details";
    const compact = f.paint().join("\n");
    assert.match(compact, /Layers/);
    assert.doesNotMatch(compact, /Esc back|Panel body/);
    f.key(escape);
    assert.deepEqual(left, ["details"]);
    layer = undefined;
    f.key(escape);
    assert.deepEqual(left, ["details"], "do not dismiss an unpainted replacement");
    f.paint();
    f.key(escape);
    assert.deepEqual(left, ["details", "close"]);
  });

  test(`${kind}: a sanitized-empty compact title paints Panel and keeps Escape`, (t) => {
    const f = fixture(t, { columns: 60, rows: 12 });
    applyPanelAppearance({ borderLabels: false });
    let closes = 0;
    f.open(factory, {
      title: kind === "centered" ? "\x1b[31m\x1b[0m" : "\u202e\u202c",
      width: 8,
      onClose: () => closes++,
    });
    const screen = f.paint();
    assert.equal(screen.filter((line) => line.includes("Panel")).length, 1);
    assert.doesNotMatch(screen.join("\n"), /Panel body|╭|✕/);
    f.key(escape);
    assert.equal(closes, 1);
  });
}

test("centered selection stops at the fitted rows, not the height added by zoom", async (t) => {
  const f = fixture(t);
  const rows = ["start", "end"];
  f.open(openCenteredPanel, { title: "Zoom", renderBody: () => rows });
  f.paint();
  f.key(f2);
  f.key("z");
  f.key("\r");
  const screen = f.paint();
  const y = screen.findIndex((line) => line.includes("start"));
  const x = screen[y].indexOf("start");
  assert(screen[y + 5].includes("│"), "there is space below the last row");
  f.drag([x, y], [x + 8, y + 5]);
  f.paint();
  assert.equal(await f.copy(), true);
  assert.deepEqual(f.copies, ["start\nend"]);
  f.drag([x, y + 5], [x, y]);
  assert.equal(await f.copy(), false, "a press in filler cannot start a selection");
});

test("compact dock claims modified title drags but leaves transcript selection and focus alone", async (t) => {
  const f = fixture(t, { columns: 72, rows: 20 });
  const keys = [];
  f.open(openDockedPanel, {
    title: "TITLE",
    width: 8,
    handleInput: (key) => keys.push(key),
  });
  f.tui.setFocus(null); // Clear Pi's native pending restore before focusing the root.
  f.focusRoot();
  const screen = f.paint();
  const y = screen.findIndex((line) => line.includes("TITLE"));
  assert.ok(y > 1);
  assert.doesNotMatch(screen.join("\n"), /Panel body|✕/);
  const titleEnd = [screen[y].indexOf("TITLE") + "TITLE".length - 1, y];
  for (const modifiers of [4, 8, 16]) {
    f.drag(titleEnd, [0, y - 1], modifiers);
    assert.equal(await f.copy(), false, `no selection with mouse modifier ${modifiers}`);
    f.key("q");
  }
  assert.deepEqual(f.copies, []);
  assert.deepEqual(keys, [], "a modified title gesture does not focus the dock");

  f.drag([0, y - 1], [rootText.length - 1, y - 1], 4);
  assert.equal(await f.copy(), true);
  assert.deepEqual(f.copies, [rootText]);
  f.drag([0, y - 1], titleEnd, 4);
  assert.equal(await f.copy(), true, "a transcript drag still ends natively over the title");
  assert.match(f.copies.at(-1), /^VISIBLE ROOT TEXT/);

  f.press(titleEnd);
  f.release(titleEnd);
  assert.equal(await f.copy(), false, "an ordinary title press also clears the selection");
  f.key("r");
  assert.deepEqual(keys, ["r"], "an ordinary title click still focuses the dock");
});

test("an Inset dock with no footer fits at five available rows", (t) => {
  const f = fixture(t, { rows: 6 }); // The dock leaves one row for the host footer.
  applyPanelAppearance({ borderLabels: false });
  const labeled = f.open(openDockedPanel, { title: "DOCK", width: 36 });
  assert.doesNotMatch(f.paint().join("\n"), /DOCK|Panel body|✕/);
  labeled.close();

  f.open(openDockedPanel, { title: "DOCK", width: 36, footer: "\u2066\u2069" });
  const screen = f.paint();
  assert.match(screen[1], /DOCK.*✕/);
  assert.match(screen[3], /Panel body/);
  assert.match(screen[4], /╰─+╯/);
});

for (const rows of [12, 8]) {
  test(`a label change during renderBody fits the first centered paint at ${rows} rows`, (t) => {
    const f = fixture(t, { columns: 45, rows });
    const budgets = [];
    f.open(openCenteredPanel, {
      title: "BOX",
      width: 30,
      footer: "FOOTER",
      renderBody: (_width, maxRows) => {
        budgets.push(maxRows);
        applyPanelAppearance({ borderLabels: false });
        return Array(maxRows).fill("BODY");
      },
    });
    const screen = f.paint();
    assert.deepEqual(budgets, [rows - 4], "the callback runs once with its original budget");
    assert.ok(screen.some((line) => line.includes("BOX")));
    const framed = rows === 12;
    assert.equal(screen.filter((line) => line.includes("BODY")).length, framed ? 4 : 0);
    assert.equal(
      screen.some((line) => line.includes("FOOTER")),
      framed,
    );
    assert.equal(
      screen.some((line) => /╰─+╯/.test(line)),
      framed,
    );
  });
}

test("centered Inset resize can reach the one-body-row minimum without a footer", (t) => {
  const f = fixture(t, { rows: 10 });
  applyPanelAppearance({ borderLabels: false });
  let budget;
  f.open(openCenteredPanel, {
    title: "RESIZE ME",
    width: 36,
    footer: " \t",
    renderBody: (_width, maxRows) => {
      budget = maxRows;
      return Array(maxRows).fill("BODY");
    },
  });
  assert.equal(f.paint().filter((line) => line.includes("BODY")).length, 4);
  f.key(f2);
  for (let i = 0; i < 3; i++) {
    f.key("k");
    assert.match(f.paint().join("\n"), /Resize ·/);
  }
  f.key("\r");
  const screen = f.paint();
  const top = screen.findIndex((line) => line.includes("╭"));
  assert.equal(budget, 1);
  assert.match(screen[top + 1], /RESIZE ME.*□.*✕/);
  assert.match(screen[top + 3], /BODY/);
  assert.match(screen[top + 4], /╰─+╯/);
});

const titleTheme = {
  fg: (role, text) => `\x1b[${role === "accent" ? 36 : role === "dim" ? 90 : 37}m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
};

test("narrow titles keep their padding and use the space left by a hidden close button", (t) => {
  const f = fixture(t);
  for (const [borderLabels, options, row, blocked = false] of [
    [true, { title: "Builds", width: 15 }, "╭─ Builds  ✕ ─╮"],
    [true, { title: "Builds", width: 11 }, "╭─ Builds ╮", true],
    [true, { title: "A\u0d4e", scope: "local", width: 17 }, "╭─ A\u0d4e ─────── ✕ ─╮"],
    [
      true,
      { title: "Delegation", scope: "this session", width: 34 },
      "╭─ Delegation · this session  ✕ ─╮",
    ],
    [false, { title: "\u0300Builds", width: 13 }, "│ \u0300Builds ✕  │"],
  ]) {
    applyPanelAppearance({ borderLabels });
    const dock = f.open(openDockedPanel, options, titleTheme);
    dock.setInputBlocked(blocked);
    assert.ok(
      f.paint().some((line) => line.includes(row)),
      row,
    );
    dock.close();
  }
});

test("a clipped framed title keeps its ellipsis in bold accent", (t) => {
  const f = fixture(t);
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    const width = borderLabels ? 12 : 11;
    const dock = f.open(openDockedPanel, { title: "Builds", width }, titleTheme);
    const y = f.paint().findIndex((line) => line.includes("✕"));
    assertAnsiStyle(f.tui.getScreenLines()[y], "Bui…", [1, 36]);
    dock.close();
  }
});

test("title and scope modifiers keep zoom and close in their painted cells", (t) => {
  const f = fixture(t);
  const width = 30;
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (const [open, title, scope] of [
      [openCenteredPanel, "🏽 Status"],
      [openCenteredPanel, "🏽 Status", "local"],
      [openCenteredPanel, "A\u0d4e", "local"],
      [openCenteredPanel, "Builds", "x\u0d4e"],
      [openDockedPanel, "Builds", "x\u0d4e"],
    ]) {
      let closes = 0;
      f.open(open, { title, scope, width, onClose: () => closes++ }, titleTheme);
      const screen = f.paint();
      const y = screen.findIndex((line) => line.includes(title));
      const row = screen[y];
      assert.ok(row, `missing ${title}`);
      if (scope) assert.ok(row.includes(` · ${scope}`), row);
      const start = row.indexOf(borderLabels ? "╭" : "│");
      assert.ok(start >= 0);
      for (const [glyph, offset] of [
        ...(open === openCenteredPanel ? [["□", 6]] : []),
        ["✕", 4],
        [borderLabels ? "╮" : "│", 1],
      ]) {
        assert.equal(visibleWidth(row.slice(start, row.lastIndexOf(glyph))), width - offset, row);
      }
      const close = [visibleWidth(row.slice(0, row.indexOf("✕"))), y];
      f.press(close);
      f.release(close);
      assert.equal(closes, 1, row);
    }
  }
});

test("a dock keeps its literal name and fits the sanitized scope as a whole", (t) => {
  const f = fixture(t);
  const title = "Run · #1";
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    const exact = visibleWidth(`${title} · 范围`) + (borderLabels ? 8 : 7);
    for (const width of [exact - 1, exact]) {
      const dock = f.open(
        openDockedPanel,
        { title, scope: "\x1b[31m范\u202e围", width },
        titleTheme,
      );
      f.focusRoot();
      const y = f.paint().findIndex((line) => line.includes(title));
      const row = f.tui.getScreenLines()[y];
      assertAnsiStyle(row, title, [1, 36]);
      const text = stripTerminalSequences(row);
      if (width === exact) assertAnsiStyle(row, " · 范围", [90]);
      else assert.doesNotMatch(text.slice(text.indexOf(title) + title.length), /[·范围…]/u);
      assert.ok(text.includes("✕"));
      dock.close();
    }
  }
});

test("Joinery removes bidi controls without trimming labels or removing joiners", (t) => {
  const f = fixture(t);
  const joiners = "👩\u200d💻 a\u200cb";
  const label = (part) => ` ${part} \u200e\u202e\u2066${joiners}\u2069\u202c\u061c end `;
  f.open(openCenteredPanel, {
    title: label("TITLE"),
    footer: label("FOOTER"),
    renderBody: () => [label("BODY")],
  });
  const screen = f.paint().join("\n");
  assert.doesNotMatch(screen, /\p{Bidi_Control}/u);
  assert.ok(screen.includes(`╭─  TITLE ${joiners} end  ─`));
  assert.ok(screen.includes(`╰─  FOOTER ${joiners} end  ─`));
  assert.ok(screen.includes(`BODY ${joiners} end`));
});

function centeredWidth(screen, label) {
  const frame = screen.find((line) => line.includes(label))?.match(/[╭╔].*[╮╗]/)?.[0];
  assert.ok(frame, `expected a complete centered frame for ${label}`);
  return visibleWidth(frame);
}

for (const refocus of [false, true]) {
  test(`Escape undoes centered resize${refocus ? " after focusing the same panel" : ""}`, (t) => {
    const f = fixture(t);
    const title = "Centered panel";
    let closes = 0;
    const panel = f.open(openCenteredPanel, { title, width: 48, onClose: () => closes++ });
    const original = centeredWidth(f.paint(), title);
    f.key(f2);
    assert.equal(centeredWidth(f.paint(), "Resize ·"), original);
    f.key(right);
    assert.ok(centeredWidth(f.paint(), "Resize ·") > original, "Right changes the visible width");

    if (refocus) panel.focus();
    f.key(escape);
    assert.equal(closes, 0, "the first Escape undoes the resize, not closes the panel");
    assert.equal(centeredWidth(f.paint(), title), original);
    f.key(escape);
    assert.equal(closes, 1, "the next Escape closes the restored panel");
  });
}

for (const { kind, width, rows, framed } of [
  { kind: "framed", width: 24, rows: 12, framed: true },
  { kind: "width-limited title-only", width: 8, rows: 12, framed: false },
  { kind: "height-limited title-only", width: 24, rows: 4, framed: false },
]) {
  test(`${kind} centered chrome does not start selection, but a fresh root drag does`, async (t) => {
    const f = fixture(t, { columns: 60, rows });
    const title = "BOX";
    const paintedRows = [];
    f.open(openCenteredPanel, {
      title,
      width,
      handleInput: (_key, bodyRows) => paintedRows.push(bodyRows),
    });
    const screen = f.paint();
    assert.equal(
      screen.some((line) => line.includes("Panel body")),
      framed,
    );
    f.key("k");
    assert.deepEqual(paintedRows, [framed ? 1 : 0]);
    const y = screen.findIndex((line) => line.includes(title));
    assert.ok(y >= 0 && y + 1 < rows, "title and drag destination are visible");

    const titlePoint = [screen[y].indexOf(title), y];
    f.drag(titlePoint, [50, y + 1]);
    const copied = await f.copy();
    assert.deepEqual(f.copies, [], "a chrome-origin drag may not copy title or transcript text");
    assert.equal(copied, false);

    // Keep the overlay painted but disarm its focused backdrop-dismiss press.
    f.focusRoot();
    assert.ok(f.paint()[y].includes(title), "the overlay is still painted after blur");
    f.drag([0, y], [rootText.length - 1, y]);
    assert.equal(await f.copy(), true);
    assert.deepEqual(f.copies, [rootText]);

    if (!framed) {
      // Flush the selection paint, then observe Pi's real scheduler without a timer.
      f.paint();
      const highlighted = () => f.tui.getScreenLines()[y].includes("\x1b[7m");
      assert.ok(highlighted(), "the root selection was painted");
      const repaint = t.mock.method(f.tui, "requestRender");
      f.press(titlePoint);
      assert.equal(f.tui.hasActiveSelection(), false);
      assert.ok(repaint.mock.callCount() > 0, "clearing the selection must schedule a new paint");
      f.release(titlePoint);
      f.paint();
      assert.equal(highlighted(), false);
    }
  });
}
