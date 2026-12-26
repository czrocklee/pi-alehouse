import assert from "node:assert/strict";
import test from "node:test";
import { ProcessTerminal, ScrollView, TuiAltScreen } from "@earendil-works/pi-tui";
import { openCenteredPanel, openDockedPanel } from "../../../packages/joinery/index.ts";
import { applyPanelAppearance } from "../../../packages/joinery/controls.ts";
import { plainTheme as theme, startPanelScreen, testTerminal } from "./terminal.mjs";

function fixture(t, { processTerminal = false, observeCapture = true } = {}) {
  const { terminal, key, mouse, press, release, click } = testTerminal();
  // Advertise Pi's stdout resize source while keeping all terminal I/O stubbed.
  if (processTerminal) Object.setPrototypeOf(terminal, ProcessTerminal.prototype);
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  if (!observeCapture)
    Object.defineProperty(tui, "handleViewportInput", { value: tui.handleViewportInput });
  const { root, paint } = startPanelScreen(t, tui, terminal);
  /** The screen cell of `text`'s first character. */
  const at = (text) => {
    const rows = paint();
    const y = rows.findIndex((row) => row.includes(text));
    assert(y >= 0, `${text} is on screen`);
    return [rows[y].indexOf(text), y];
  };
  return {
    tui,
    terminal,
    root,
    paint,
    at,
    key,
    press,
    release,
    click,
    drag: (point) => mouse(point, "M", 32),
    wheel: (point, down = true) => mouse(point, "M", down ? 65 : 64),
  };
}

/** A panel whose body records each pointer event and claims what `claim` says. */
function open(t, f, { docked = true, claim = () => true, rows, ...more } = {}) {
  const events = [];
  const keys = [];
  const handle = (docked ? openDockedPanel : openCenteredPanel)(f.tui, theme, {
    title: "Pointer",
    width: 40,
    renderBody: () => rows ?? ["alpha row", "bravo row", "charlie row"],
    handleInput: (data) => keys.push(data),
    handlePointer(event, paintedBodyRows) {
      events.push(
        event.type === "cancel"
          ? "cancel"
          : `${event.type} ${event.row},${event.column}${event.wheelDelta ? ` ${event.wheelDelta}` : ""}`,
      );
      return claim(event, paintedBodyRows);
    },
    ...more,
  });
  t.after(() => handle.close());
  f.paint();
  return { events, keys, handle };
}

function closeOnCancel(t, f, options) {
  const panel = open(t, f, {
    ...options,
    claim({ type }) {
      if (type === "cancel") panel.handle.close();
      return true;
    },
    onClose: () => panel.events.push("close"),
  });
  return panel;
}

for (const docked of [true, false]) {
  test(`a ${docked ? "docked" : "centered"} body reports a claimed press, its drag, release and click in body cells`, (t) => {
    const f = fixture(t);
    const { events } = open(t, f, { docked });
    const [x, y] = f.at("bravo");
    f.press([x + 2, y]);
    // The rest of the gesture follows the pointer out of the panel.
    f.drag([x - 10, y - 5]);
    f.release([x - 10, y - 5]);
    assert.deepEqual(events, ["press 1,2", "drag -4,-10", "release -4,-10"], "moved: no click");
    assert.equal(f.tui.selectionPressActive, false, "a claimed press starts no text selection");
    assert.equal(f.tui.hasActiveSelection(), false);

    events.length = 0;
    f.press([x, y + 1]);
    f.release([x, y + 1]);
    assert.deepEqual(events, ["press 2,0", "release 2,0", "click 2,0"]);
  });
}

test("an unclaimed press selects text and the rest of its gesture stays native", (t) => {
  const f = fixture(t);
  const { events } = open(t, f, { claim: () => false });
  const [x, y] = f.at("alpha");
  f.press([x, y]);
  assert.equal(f.tui.selectionPressActive, true, "Pi's selection owns the press");
  f.drag([x + 4, y]);
  f.release([x + 4, y]);
  assert.deepEqual(events, ["press 0,0"]);
  assert.equal(f.tui.hasActiveSelection(), true);
});

test("the wheel over the body is reported, and claimed only when the body says so", (t) => {
  const f = fixture(t);
  const transcript = new ScrollView(
    { render: () => Array(100).fill("transcript"), invalidate() {} },
    { primary: true },
  );
  f.tui.setLayoutRoot(transcript);
  const { events } = open(t, f, { claim: (event) => event.wheelDelta > 0 });
  transcript.scrollTo(20);
  const point = f.at("charlie");
  const before = transcript.scrollTop;
  assert.equal(before, 20, "the transcript has room to scroll either way");
  f.wheel(point);
  assert.equal(transcript.scrollTop, before, "a claimed wheel stays with the panel");
  f.wheel(point, false);
  assert.equal(transcript.scrollTop, before - 1, "Pi scrolls on an unclaimed wheel");
  assert.deepEqual(events, ["wheel 2,0 1", "wheel 2,0 -1"]);
});

test("chrome, dividers' frame edges and unpainted rows are not body cells", (t) => {
  const f = fixture(t);
  const { events } = open(t, f, { rows: ["alpha row", { divider: true }, "bravo row"] });
  const [x, y] = f.at("alpha");
  const [hint, bottom] = f.at("Esc close");
  for (const point of [
    f.at("Pointer"), // the title
    [hint + "Esc close ─".length, bottom], // the bottom edge
    [x - 2, y], // the left edge
    [x - 1, y], // the gutter
  ]) {
    f.press(point);
    f.release(point);
  }
  assert.deepEqual(events, []);
  // A divider row is a body row: the caller decides what it does.
  f.press([x, y + 1]);
  f.release([x, y + 1]);
  assert.deepEqual(events, ["press 1,0", "release 1,0", "click 1,0"]);
});

test("empty bodies and extra height from a centered resize are not caller rows", (t) => {
  const f = fixture(t);
  const counts = [];
  const rows = ["alpha"];
  const { events } = open(t, f, {
    docked: false,
    rows,
    handleInput: (_, count) => counts.push(count),
    claim: (_, count) => {
      counts.push(count);
      return true;
    },
  });
  f.key("\x1bOQ"); // F2
  f.key("j");
  f.key("\r");
  const [x, y] = f.at("alpha");
  assert(f.paint()[y + 1].includes("│"), "the frame has extra height");
  f.key("x");
  f.click([x, y + 1]);
  f.wheel([x, y + 1]);
  assert.deepEqual(events, [], "filler is not a body hit");
  f.click([x, y]);
  assert.deepEqual(counts, [1, 1, 1, 1]);
  rows.length = 0;
  f.paint();
  f.key("x");
  f.click([x, y]);
  assert.deepEqual(counts, [1, 1, 1, 1, 0]);
});

for (const docked of [true, false]) {
  const kind = docked ? "dock" : "centered panel";
  test(`a ${kind} retires key and pointer geometry together until the next paint`, (t) => {
    const f = fixture(t);
    const counts = [];
    const { events } = open(t, f, { docked, handleInput: (_, count) => counts.push(count) });
    const point = f.at("alpha");
    f.key("x");
    applyPanelAppearance({ borderLabels: false });
    f.key("x");
    f.click(point);
    f.wheel(point);
    assert.deepEqual(events, []);
    const next = f.at("alpha");
    f.key("x");
    f.terminal.rows++;
    f.key("x");
    f.terminal.rows--;
    f.click(next);
    assert.deepEqual(events, [], "returning to the old size does not revive invalidated geometry");
    f.click(f.at("alpha"));
    f.key("x");
    // A dock without a current viewport also yields the keyboard to the editor.
    assert.deepEqual(counts, docked ? [3, 0, 3, 3] : [3, 0, 3, 0, 3]);
    assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
  });

  test(`a ${kind} cancels a press on a same-size row replacement, not a stable paint`, (t) => {
    const f = fixture(t);
    const rows = ["alpha", "bravo"];
    const { events } = open(t, f, { docked, rows });
    const point = f.at("alpha");
    f.press(point);
    rows.reverse();
    assert.deepEqual(f.at("bravo"), point);
    f.release(point);
    assert.deepEqual(events.splice(0), ["press 0,0", "cancel"]);
    f.press(point);
    f.paint();
    f.release(point);
    assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
  });
}

test("a divider joins both sides of the frame between body rows", (t) => {
  const f = fixture(t);
  open(t, f, { rows: ["alpha row", { divider: true }, "bravo row"] });
  const rows = f.paint();
  const [x, y] = f.at("alpha");
  const edge = rows[y].lastIndexOf("│");
  assert.equal(rows[y + 1].slice(x - 2, edge + 1), `├${"─".repeat(edge - x + 1)}┤`);
  assert.match(rows[y + 2], /│ bravo row/);
});

for (const docked of [true, false]) {
  test(`a claimed press takes the ${docked ? "dock's" : "centered panel's"} keyboard`, (t) => {
    const f = fixture(t);
    const { keys } = open(t, f, { docked });
    f.tui.setFocus(f.root);
    const point = f.at("alpha");
    f.press(point);
    f.release(point);
    f.key("x");
    assert.deepEqual(keys, ["x"]);
  });
}

test("a gesture the panel cannot finish is cancelled, and its rest is not reported", (t) => {
  const f = fixture(t);
  const { events } = open(t, f);
  const point = f.at("alpha");
  f.press(point);
  applyPanelAppearance({ borderLabels: false }); // The frame reflows under the pointer.
  f.drag([point[0] + 3, point[1]]);
  f.release([point[0] + 3, point[1]]);
  assert.deepEqual(events, ["press 0,0", "cancel"]);
});

for (const docked of [true, false]) {
  test(`a ${docked ? "docked" : "centered"} body ignores stale press and wheel coordinates until the resized viewport paints`, (t) => {
    const f = fixture(t);
    f.terminal.columns = 120;
    f.terminal.rows = 30;
    const { events } = open(t, f, { docked, width: 84 });
    for (const [axis, extent] of [
      ["columns", 220],
      ["rows", 40],
    ]) {
      const old = f.at("bravo");
      f.terminal[axis] = extent; // Pi still dispatches against the previous overlay layout.
      f.click(old);
      f.wheel(old);
      assert.deepEqual(events, []);

      const next = f.at("bravo");
      assert.notDeepEqual(next, old);
      f.click(next);
      assert.deepEqual(events.splice(0), ["press 1,0", "release 1,0", "click 1,0"]);
    }
  });

  test(`a terminal resize during a ${docked ? "docked" : "centered"} gesture cancels it`, (t) => {
    const f = fixture(t);
    const { events } = open(t, f, { docked });
    const point = f.at("bravo");
    f.press(point);
    // The panel moves with the terminal's right edge or center; Pi keeps the
    // press's old origin, so the same control would be reported off by the move.
    f.terminal.columns = 100;
    const [x, y] = f.at("bravo");
    assert.notEqual(x, point[0], "the panel moved");
    f.drag([x + 1, y]);
    f.release([x + 1, y]);
    assert.deepEqual(events, ["press 1,0", "cancel"]);

    // The next press starts afresh.
    events.length = 0;
    f.press([x, y]);
    f.release([x, y]);
    assert.deepEqual(events, ["press 1,0", "release 1,0", "click 1,0"]);
  });
}

test("a docked gesture is cancelled when the dock itself grows taller at the same size", (t) => {
  const f = fixture(t);
  const rows = ["alpha row", "bravo row", "charlie row"];
  const { events } = open(t, f, { rows });
  const point = f.at("bravo");
  f.press(point);
  // The dock's bottom edge stays put, so its body moves up under the pointer.
  rows.push("delta row", "echo row");
  f.paint();
  const [x, y] = f.at("bravo");
  assert.notEqual(y, point[1], "the body moved");
  f.drag([x + 1, y]);
  f.release([x + 1, y]);
  assert.deepEqual(events, ["press 1,0", "cancel"]);
});

for (const docked of [true, false]) {
  test(`a ${docked ? "docked" : "centered"} body accepts the first click after focus loss without a release`, (t) => {
    const f = fixture(t);
    const { events } = open(t, f, { docked });
    const point = f.at("bravo");
    const original = f.tui.handleViewportInput;
    f.press(point);
    f.key("\x1b[O");
    assert.deepEqual(events.splice(0), ["press 1,0", "cancel"]);
    f.key("\x1b[I");
    f.click(point);
    assert.deepEqual(events, ["press 1,0", "release 1,0", "click 1,0"]);
    assert.equal(f.tui.handleViewportInput, original);
  });

  test(`a ${docked ? "docked" : "centered"} body accepts the first click after a drag shrinks the frame`, (t) => {
    const f = fixture(t);
    const rows = ["alpha", "bravo", "charlie"];
    const { events } = open(t, f, {
      docked,
      rows,
      claim(event) {
        if (event.type === "release") rows.splice(1);
        return true;
      },
    });
    const [x, y] = f.at("alpha");
    const original = f.tui.handleViewportInput;
    f.press([x, y]);
    f.drag([x + 2, y]);
    f.release([x + 2, y]);
    assert.deepEqual(events.splice(0), ["press 0,0", "drag 0,2", "release 0,2"]);
    assert.equal(f.tui.handleViewportInput, original);
    const next = f.at("alpha");
    assert.notEqual(next[1], y);
    f.click(next);
    assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
  });

  test(`a ${docked ? "docked" : "centered"} gesture is cancelled when the terminal loses focus`, (t) => {
    const f = fixture(t);
    const { events } = open(t, f, { docked });
    const point = f.at("bravo");
    f.press(point);
    f.key("\x1b[O"); // Pi drops its mouse capture; the release may never come.
    f.drag([point[0] + 1, point[1]]);
    f.release([point[0] + 1, point[1]]);
    assert.deepEqual(events, ["press 1,0", "cancel"], "no drag, release or click after cancel");
  });
}

for (const docked of [true, false]) {
  test(`a press on a ${docked ? "dock" : "centered panel"} while a dialog overlay has the keyboard neither acts nor takes it`, (t) => {
    const f = fixture(t);
    const { events, keys } = open(t, f, { docked });
    const point = f.at("alpha");
    const dialogKeys = [];
    const dialog = f.tui.showOverlay(
      { render: () => ["Allow?"], invalidate() {}, handleInput: (data) => dialogKeys.push(data) },
      { width: 10, anchor: "top-left" },
    );
    t.after(() => dialog.hide());
    f.paint();
    assert.deepEqual(f.at("alpha"), point, "the panel is still on screen");
    f.press(point);
    const end = [point[0] + 2, point[1]];
    f.drag(end);
    f.release(end);
    assert.equal(f.tui.hasActiveSelection(), false);
    f.wheel(point);
    if (!docked) {
      f.click(f.at("□"));
      assert.deepEqual(f.at("alpha"), point, "the covered panel did not zoom");
    }
    f.click(f.at("✕"));
    assert.deepEqual(f.at("alpha"), point, "the covered panel did not close");
    f.key("\r");
    assert.deepEqual(events, []);
    assert.deepEqual(keys, []);
    assert.deepEqual(dialogKeys, ["\r"]);
  });
}

function pressThenCover(t, f, offset) {
  const { events } = open(t, f);
  const [x, y] = f.at("alpha");
  f.press([x, y]);
  const cover = f.tui.showOverlay(
    { render: () => ["cover"], invalidate() {} },
    { col: x + offset, row: y, width: 5, nonCapturing: true },
  );
  t.after(() => cover.hide());
  const point = f.at("cover");
  assert.deepEqual(point, [x + offset, y]);
  return { events, cover, point };
}

for (const offset of [0, 5]) {
  const cell = offset ? "drag destination" : "pressed cell";
  test(`a noncapturing overlay covering the ${cell} cancels the gesture`, (t) => {
    const f = fixture(t);
    const { events, cover, point } = pressThenCover(t, f, offset);
    if (offset) f.drag(point);
    f.release(point);
    assert.deepEqual(events.splice(0), ["press 0,0", "cancel"]);
    cover.hide();
    f.click(f.at("alpha"));
    assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
  });
}

test("a noncapturing overlay removed before release still allows the click", (t) => {
  const f = fixture(t);
  const { events, cover, point } = pressThenCover(t, f, 0);
  cover.hide();
  assert.deepEqual(f.at("alpha"), point);
  f.release(point);
  assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
});

test("Pi's process terminal resize retires a press even when the size returns before paint", (t) => {
  const f = fixture(t, { processTerminal: true });
  const before = process.stdout.listenerCount("resize");
  const { handle, events } = open(t, f);
  const point = f.at("alpha");
  f.press(point);
  f.terminal.columns--;
  process.stdout.emit("resize");
  f.terminal.columns++;
  process.stdout.emit("resize");
  f.release(point);
  f.click(point);
  assert.deepEqual(events.splice(0), ["press 0,0", "cancel"]);
  f.click(f.at("alpha"));
  assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
  handle.close();
  assert.equal(process.stdout.listenerCount("resize"), before);
});

test("a repaint notices dropped capture even outside viewport input", (t) => {
  const f = fixture(t);
  const { events } = open(t, f);
  const point = f.at("alpha");
  f.press(point);
  f.tui.clearComponentMouseGesture(); // e.g. stop/resume, with no focus-out input
  f.paint();
  assert.deepEqual(events.splice(0), ["press 0,0", "cancel"]);
  f.click(point);
  assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
});

test("a fresh press retires a lost gesture even without the native capture observer", (t) => {
  const f = fixture(t, { observeCapture: false });
  const { events } = open(t, f);
  const point = f.at("alpha");
  f.press(point);
  f.key("\x1b[O");
  f.click(point);
  assert.deepEqual(events, ["press 0,0", "cancel", "press 0,0", "release 0,0", "click 0,0"]);
});

test("a drag without a capture observer leaves no press for a later fallback click", (t) => {
  const f = fixture(t, { observeCapture: false });
  const { events } = open(t, f);
  const point = f.at("alpha");
  f.press(point);
  f.drag([point[0] + 1, point[1]]);
  f.release(point);
  f.tui.dispatchMouseToOverlay(f.tui.createMouseEvent("click", 0, ...point));
  assert.deepEqual(events.splice(0), ["press 0,0", "drag 0,1", "release 0,0"]);
  f.click(point);
  assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
});

test("a synchronous repaint while a dock takes focus does not lose the pending capture", (t) => {
  const f = fixture(t);
  const { events } = open(t, f);
  f.tui.setFocus(f.root);
  const point = f.at("alpha");
  t.mock.method(f.tui, "requestRender", f.paint);
  f.click(point);
  assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
});

for (const docked of [true, false]) {
  const kind = docked ? "dock" : "centered panel";
  for (const change of ["body replacement", "compact layout"]) {
    test(`closing a ${kind} during ${change} leaves no trace in that frame`, (t) => {
      const f = fixture(t);
      const rows = ["alpha"];
      const { events } = closeOnCancel(t, f, { docked, rows });
      f.press(f.at("alpha"));
      if (change === "compact layout") f.terminal.columns = 8;
      else rows[0] = "bravo";
      const first = f.paint();
      assert.deepEqual(events, ["press 0,0", "cancel", "close"]);
      assert.equal(f.tui.overlayStack.length, 0);
      assert.deepEqual(first, f.paint(), "neither the title nor the body survives until repaint");
    });
  }
}

test("a new press that closes the panel on cancellation cannot start text selection", (t) => {
  const f = fixture(t, { observeCapture: false });
  const { events } = closeOnCancel(t, f);
  const point = f.at("alpha");
  f.press(point);
  f.key("\x1b[O"); // Pi lost capture; the panel finds out on the next press.
  f.key("\x1b[I");
  f.press(point);
  assert.deepEqual(events, ["press 0,0", "cancel", "close"]);
  assert.equal(f.tui.selectionPressActive, false);
  f.release(point);
});

test("a wheel that closes the panel on cancellation cannot scroll the viewport", (t) => {
  const f = fixture(t);
  const wheel = t.mock.method(f.tui, "routeWheel");
  const { events } = closeOnCancel(t, f, { docked: false });
  const point = f.at("alpha");
  f.press(point);
  f.wheel(point);
  assert.deepEqual(events, ["press 0,0", "cancel", "close"]);
  assert.equal(wheel.mock.callCount(), 0);
});

test("a key observes a resize even on a pointer-only centered panel", (t) => {
  const f = fixture(t);
  const events = [];
  const handle = openCenteredPanel(f.tui, theme, {
    title: "Pointer",
    renderBody: () => ["alpha"],
    handlePointer({ type }) {
      events.push(type);
      return true;
    },
  });
  t.after(() => handle.close());
  const point = f.at("alpha");
  f.press(point);
  f.terminal.rows++;
  f.key("x");
  f.terminal.rows--; // No paint between the two resizes.
  f.release(point);
  assert.deepEqual(events, ["press", "cancel"]);
});

test("a resize cancellation that closes the panel also stops the pending key", (t) => {
  const f = fixture(t);
  const { events, keys } = closeOnCancel(t, f, { docked: false });
  f.key("a");
  f.press(f.at("alpha"));
  f.terminal.rows++; // This terminal exposes the resize only when the next key arrives.
  f.key("b");
  assert.deepEqual(events, ["press 0,0", "cancel", "close"]);
  assert.deepEqual(keys, ["a"]);
});

for (const [trigger, dockRows] of [
  ["key after resize"],
  ["press after lost capture"],
  ["wheel"],
  ["key after a dock resize", 25],
  ["key after a dock loses room", 3],
]) {
  test(`a ${trigger} that opens a dialog on cancellation stops at the handoff`, (t) => {
    const press = trigger === "press after lost capture";
    const f = fixture(t, { observeCapture: !press });
    const wheel = t.mock.method(f.tui, "routeWheel");
    const selection = t.mock.method(f.tui, "handleSelectionMouseEvent");
    const received = [];
    const dialog = {
      render: () => ["Allow?"],
      invalidate() {},
      handleInput: (data) => received.push(data),
      handleMouse(event) {
        received.push(event.type);
        return { handled: true };
      },
    };
    const { events, keys } = open(t, f, {
      docked: dockRows !== undefined,
      claim({ type }) {
        if (type === "cancel") {
          const overlay = f.tui.showOverlay(dialog);
          t.after(() => overlay.hide());
        }
        return true;
      },
    });
    const point = f.at("alpha");
    f.press(point);
    if (press) {
      f.key("\x1b[O");
      f.key("\x1b[I");
      assert.deepEqual(events, ["press 0,0"]);
      f.press(point);
    } else if (trigger === "wheel") f.wheel(point);
    else {
      f.terminal.rows = dockRows ?? f.terminal.rows + 1;
      f.key(dockRows === undefined ? "x" : "\r");
    }
    assert.deepEqual(events, ["press 0,0", "cancel"]);
    assert.deepEqual(keys, []);
    assert.deepEqual(received, []);
    assert.equal(selection.mock.callCount(), 0);
    assert.equal(f.tui.selectionPressActive, false);
    assert.equal(wheel.mock.callCount(), 0);
    assert.equal(f.tui.getFocusedComponent(), dialog);
    f.key("y");
    assert.deepEqual(received, ["y"]);
  });
}

test("an ordinary cancellation on a dock losing room leaves the first key with the editor", (t) => {
  const f = fixture(t);
  const editor = [];
  f.root.handleInput = (data) => editor.push(data);
  const { events, keys } = open(t, f);
  f.press(f.at("alpha"));
  f.terminal.rows = 3;
  f.key("\r");
  assert.deepEqual(events, ["press 0,0", "cancel"]);
  assert.deepEqual(keys, []);
  assert.deepEqual(editor, ["\r"]);
});

test("a stable pointer revision keeps a drag preview, not a changed target or frame", (t) => {
  const f = fixture(t);
  const rows = ["slider 1"];
  let revision = 1;
  const { events } = open(t, f, { rows, pointerRevision: () => revision });
  const point = f.at("slider 1");
  f.press(point);
  const next = [point[0] + 1, point[1]];
  f.drag(next);
  rows[0] = "slider 2";
  assert.deepEqual(f.at("slider 2"), point);
  f.release(next);
  assert.deepEqual(events.splice(0), ["press 0,0", "drag 0,1", "release 0,1"]);

  f.press(point);
  revision++; // A different slider with the same visible label.
  f.paint();
  f.release(point);
  assert.deepEqual(events.splice(0), ["press 0,0", "cancel"]);

  f.press(point);
  rows.push("more");
  assert.notDeepEqual(f.at("slider 2"), point, "the dock grew and the slider moved");
  f.release(point);
  assert.deepEqual(events, ["press 0,0", "cancel"]);
});

test("a layout change during pointer revision retires the whole paint", (t) => {
  const f = fixture(t);
  const counts = [];
  let reflow = false;
  const { events } = open(t, f, {
    handleInput: (_, rows) => counts.push(rows),
    pointerRevision() {
      if (reflow) applyPanelAppearance({ borderLabels: false });
      return 1;
    },
  });
  const point = f.at("alpha");
  reflow = true;
  f.paint();
  f.click(point);
  f.key("x");
  assert.deepEqual(counts, [0]);
  assert.deepEqual(events, []);
  f.click(f.at("alpha"));
  assert.deepEqual(events, ["press 0,0", "release 0,0", "click 0,0"]);
});

test("a broken pointer revision disables hits once, not keys or native selection", async (t) => {
  const f = fixture(t);
  const errors = [];
  let broken = false;
  const { events, keys } = open(t, f, {
    pointerRevision: () => (broken ? Promise.reject(new Error("invalid async revision")) : 1),
    onError: (error) => errors.push(error),
  });
  const point = f.at("alpha");
  f.press(point);
  broken = true;
  f.paint();
  f.release(point);
  f.paint();
  f.key("x");
  f.press(point);
  assert.equal(f.tui.selectionPressActive, true);
  f.release(point);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ["press 0,0", "cancel"]);
  assert.deepEqual(keys, ["x"]);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /pointerRevision/);
});

test("a failing pointer handler is reported and claims nothing", (t) => {
  const f = fixture(t);
  const errors = [];
  const failure = new Error("pointer");
  const { events } = open(t, f, {
    claim() {
      throw failure;
    },
    onError: (error) => errors.push(error),
  });
  const point = f.at("alpha");
  f.press(point);
  assert.deepEqual(events, ["press 0,0"]);
  assert.deepEqual(errors, [failure]);
  assert.equal(f.tui.selectionPressActive, true, "the press falls back to text selection");
  f.release(point);
});

test("a panel without a pointer handler keeps native selection on its body", (t) => {
  const f = fixture(t);
  const handle = openDockedPanel(f.tui, theme, {
    title: "Plain",
    renderBody: () => ["alpha row"],
  });
  t.after(() => handle.close());
  const point = f.at("alpha");
  f.press(point);
  assert.equal(f.tui.selectionPressActive, true);
  f.release(point);
});
