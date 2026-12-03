import assert from "node:assert/strict";
import test from "node:test";
import { TuiAltScreen } from "@earendil-works/pi-tui";
import { openCenteredPanel } from "../../../packages/joinery/index.ts";

const F2 = "\x1bOQ";
const theme = { fg: (_role, text) => text, bold: (text) => text };

function fixture(t) {
  let input;
  const terminal = {
    columns: 80,
    rows: 24,
    start(callback) {
      input = callback;
    },
    stop() {},
    write() {},
    hideCursor() {},
    showCursor() {},
  };
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  // Stands in for Pi's editor, which has the keyboard by default.
  const root = { render: () => [], invalidate() {}, getText: () => "", setText() {} };
  tui.setLayoutRoot(root);
  tui.setFocus(root);
  tui.start();
  const panel = openCenteredPanel(tui, theme, {
    title: "BOX",
    width: 42,
    renderBody: () => Array(10).fill("Panel body"),
  });
  t.after(() => {
    panel.close();
    tui.stop({ preserveScreen: true });
  });
  const paint = () => {
    tui.renderNow();
    const { width, height, col, row } = tui.overlayStack.at(-1).bounds;
    assert.equal(col, Math.floor((terminal.columns - width) / 2));
    assert.equal(row, Math.floor((terminal.rows - height) / 2));
    assert(col >= 1 && row >= 1, "centered frames keep their one-cell margin");
    return { width, height };
  };
  assert.deepEqual(paint(), { width: 42, height: 12 });
  input(F2);
  input("l");
  input("j");
  input("\r");
  assert.deepEqual(paint(), { width: 44, height: 14 });
  return { input, terminal, paint };
}

for (const [axis, terminalAxis, saved, shrink, grow] of [
  ["width", "columns", 44, "h", "l"],
  ["height", "rows", 14, "k", "j"],
]) {
  for (const offset of [-1, 0, 1, 2]) {
    const available = saved + offset;
    test(`Joinery ${axis} uses a two-cell step with ${available} ${terminalAxis}`, (t) => {
      const { input, terminal, paint } = fixture(t);
      const roomy = { columns: terminal.columns, rows: terminal.rows };
      const tight = { columns: 44, rows: 14, [terminalAxis]: available };
      const savedSize = { width: 44, height: 14 };
      Object.assign(terminal, tight);
      const start = paint();
      assert.deepEqual(start, { width: tight.columns - 2, height: tight.rows - 2 });
      input(F2);
      input(shrink);
      assert.deepEqual(paint(), { ...start, [axis]: start[axis] - 2 });
      input(shrink);
      assert.deepEqual(paint(), { ...start, [axis]: start[axis] - 4 });
      input("\x1b");
      assert.deepEqual(paint(), start, "Esc restores the clipped frame");

      input(F2);
      input(grow); // Already at the margin; a no-op must not replace the saved size.
      input("\r");
      Object.assign(terminal, roomy);
      assert.deepEqual(paint(), savedSize);

      Object.assign(terminal, tight);
      assert.deepEqual(paint(), start);
      input(F2);
      input(shrink);
      input(shrink);
      input("\r");
      assert.deepEqual(paint(), { ...start, [axis]: start[axis] - 4 });
      Object.assign(terminal, roomy);
      assert.deepEqual(paint(), { ...savedSize, [axis]: start[axis] - 4 });
    });
  }
}
