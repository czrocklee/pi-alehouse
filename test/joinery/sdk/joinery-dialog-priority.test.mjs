import assert from "node:assert/strict";
import test from "node:test";
import { Container, stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";
import { openCenteredPanel, openDockedPanel } from "../../../packages/joinery/index.ts";
import {
  joinDock,
  mountOverlay,
  stackedOverlayOptions,
} from "../../../packages/joinery/controls.ts";

const theme = { fg: (_role, s) => s, bold: (s) => s };
const tick = () => new Promise((resolve) => setImmediate(resolve));

// Pi's fullscreen renderer with its editor slot: a dialog takes the editor's
// place and the keyboard at once, and paints with the next frame.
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
  tui.requestRender = () => {};
  const keys = [];
  const editor = {
    render: () => ["> editor"],
    invalidate() {},
    handleInput: (data) => keys.push(["editor", data]),
    getText: () => "",
    setText() {},
  };
  const root = new Container();
  root.addChild({
    render: () => Array.from({ length: terminal.rows - 1 }, () => "transcript"),
    invalidate() {},
  });
  const slot = new Container();
  slot.addChild(editor);
  root.addChild(slot);
  tui.setLayoutRoot(root);
  tui.setFocus(editor);
  tui.start();
  t.after(() => tui.stop({ preserveScreen: true }));
  const paint = () => {
    tui.renderNow();
    return tui.getScreenLines().map(stripTerminalSequences).join("\n");
  };
  return {
    tui,
    editor,
    keys,
    paint,
    key: (data) => input(data),
    /** Show a dialog in the editor's place, as Pi's confirm does. */
    dialog(title = "Allow fixture?") {
      const dialog = {
        render: () => [title],
        invalidate() {},
        handleInput: (data) => keys.push([title, data]),
      };
      slot.clear();
      slot.addChild(dialog);
      tui.setFocus(dialog);
      return () => {
        slot.clear();
        slot.addChild(editor);
        tui.setFocus(editor);
      };
    },
  };
}

function panelWithKeys(t, f, open, title, width) {
  const keys = [];
  const panel = open(f.tui, theme, {
    title,
    width,
    renderBody: () => [`${title} body`],
    handleInput: (data) => keys.push(data),
  });
  t.after(() => panel.close());
  return { panel, keys };
}

function centered(t, f, title = "Panel") {
  return panelWithKeys(t, f, openCenteredPanel, title, 40);
}

test("a centered panel steps aside for a dialog, and has the keyboard again when it ends", async (t) => {
  const f = fixture(t);
  const { keys } = centered(t, f);
  assert.match(f.paint(), /Panel body/);
  f.key("a");
  assert.deepEqual(keys, ["a"]);

  const close = f.dialog();
  // Pi has not painted the dialog: the screen still shows the panel.
  f.key("\r");
  assert.deepEqual(f.keys, [], "the unseen dialog was not answered");
  const screen = f.paint();
  assert.doesNotMatch(screen, /Panel body/, "the panel stepped aside");
  assert.match(screen, /Allow fixture\?/);
  f.key("n");
  assert.deepEqual(f.keys, [["Allow fixture?", "n"]]);

  close();
  assert.match(f.paint(), /Panel body/, "the panel is back");
  await tick();
  assert.notEqual(f.tui.getFocusedComponent(), f.editor, "with the frame that shows it");
  f.key("b");
  assert.deepEqual(keys, ["a", "b"], "with the keyboard it had");
  assert.deepEqual(f.keys, [["Allow fixture?", "n"]]);
});

test("a centered panel opened during a dialog takes focus on reveal and returns it to the editor on close", async (t) => {
  const f = fixture(t);
  const close = f.dialog();
  const dialog = f.tui.getFocusedComponent();
  assert.equal(f.tui.isComponentMounted(dialog), true);
  f.paint();
  const { keys } = centered(t, f);
  const screen = f.paint();
  assert.doesNotMatch(screen, /Panel body/);
  assert.match(screen, /Allow fixture\?/);
  f.key("y");
  assert.deepEqual(f.keys, [["Allow fixture?", "y"]]);
  close();
  assert.equal(f.tui.isComponentMounted(dialog), false);
  assert.match(f.paint(), /Panel body/);
  await tick();
  f.key("x");
  assert.deepEqual(keys, ["x"], "the revealed panel has focus");
  f.key("\x1b");
  f.key("e");
  assert.deepEqual(f.keys, [
    ["Allow fixture?", "y"],
    ["editor", "e"],
  ]);
  assert.equal(f.tui.getFocusedComponent(), f.editor);
});

for (const [previous, open, bothNew] of [
  ["centered panel", openCenteredPanel, false],
  ["dock", openDockedPanel, false],
  ["panel opened during the dialog", openCenteredPanel, true],
]) {
  test(`the top centered panel opened during a dialog wins over a ${previous} on reveal`, async (t) => {
    const f = fixture(t);
    const earlyDialog = bothNew ? f.dialog() : undefined;
    const { keys } = panelWithKeys(t, f, open, "First");
    if (!bothNew) assert.match(f.paint(), /First body/);
    const dismiss = earlyDialog ?? f.dialog();
    const top = centered(t, f, "Top");
    assert.doesNotMatch(f.paint(), /First body|Top body/);
    dismiss();
    assert.match(f.paint(), /Top body/);
    await tick();
    f.key("z");
    assert.deepEqual(top.keys, ["z"]);
    assert.deepEqual(keys, []);
    assert.deepEqual(f.keys, []);
    if (open === openCenteredPanel) {
      top.panel.close();
      f.key("x");
      assert.deepEqual(keys, ["x"], "Pi returns the keyboard to the lower panel on close");
    }
  });
}

test("closing a dialog-held panel focused by a body click returns the next key to the editor", async (t) => {
  const f = fixture(t);
  const dismiss = f.dialog();
  const keys = [];
  const panel = openCenteredPanel(f.tui, theme, {
    title: "Review",
    width: 40,
    renderBody: () => ["Click here"],
    handlePointer: () => true,
    handleInput: (data) => keys.push(data),
  });
  t.after(() => panel.close());
  const outside = { render: () => ["Outside"], invalidate() {} };
  const other = f.tui.showOverlay(outside, { anchor: "top-left", width: 10, nonCapturing: true });
  t.after(() => other.hide());
  dismiss();
  other.focus();
  const screen = f.paint().split("\n");
  await tick();
  assert.equal(f.tui.getFocusedComponent(), outside, "revealing does not pull focus away");

  const y = screen.findIndex((row) => row.includes("Click here"));
  assert(y >= 0);
  const x = screen[y].indexOf("Click here");
  f.key(`\x1b[<0;${x + 1};${y + 1}M`);
  f.key(`\x1b[<0;${x + 1};${y + 1}m`);
  f.key("p");
  assert.deepEqual(keys, ["p"], "Pi gives the clicked panel focus directly");

  f.key("\x1b");
  f.key("e");
  assert.equal(f.tui.getFocusedComponent(), f.editor);
  assert.deepEqual(f.keys, [["editor", "e"]]);
});

test("closing the revealed panel leaves a later overlay focused and its native return intact", async (t) => {
  const f = fixture(t);
  const dismiss = f.dialog();
  const { panel } = centered(t, f);
  dismiss();
  f.paint();
  await tick();
  const later = {
    render: () => ["Later overlay"],
    invalidate() {},
    handleInput: (data) => f.keys.push(["later", data]),
  };
  const handle = f.tui.showOverlay(later);
  t.after(() => handle.hide());
  panel.close();
  assert.equal(f.tui.getFocusedComponent(), later);
  f.key("l");
  handle.hide();
  f.key("e");
  assert.deepEqual(f.keys, [
    ["later", "l"],
    ["editor", "e"],
  ]);
});

test("closing a panel while its opening dialog is still live leaves the dialog focused", (t) => {
  const f = fixture(t);
  const dismiss = f.dialog();
  t.after(dismiss);
  const dialog = f.tui.getFocusedComponent();
  const { panel } = centered(t, f);
  f.paint();
  panel.close();
  f.key("d");
  assert.deepEqual(f.keys, [["Allow fixture?", "d"]]);
  assert.equal(f.tui.getFocusedComponent(), dialog);
});

test("closing a revealed panel does not return focus to an editor detached after reveal", async (t) => {
  const f = fixture(t);
  const dismiss = f.dialog();
  const { panel } = centered(t, f);
  dismiss();
  f.paint();
  await tick();
  f.tui.setLayoutRoot(new Container());
  assert.equal(f.tui.isComponentMounted(f.editor), false);
  panel.close();
  f.key("e");
  assert.deepEqual(f.keys, []);
  assert.equal(f.tui.getFocusedComponent(), null);
});

test("a panel that did not have the keyboard does not take it back after a dialog", async (t) => {
  const f = fixture(t);
  const { keys } = centered(t, f);
  f.paint();
  const dock = openDockedPanel(f.tui, theme, {
    title: "Dock",
    width: 30,
    renderBody: () => ["dock body"],
    handleInput: (data) => f.keys.push(["dock", data]),
  });
  t.after(() => dock.close());
  f.paint();
  dock.focus();
  const close = f.dialog();
  f.paint();
  close();
  f.paint();
  await tick();
  f.key("z");
  assert.deepEqual(keys, [], "the centered panel stays without the keyboard");
});

test("mountOverlay gives a custom view the same dialog priority, and its hide ends it", async (t) => {
  const f = fixture(t);
  const keys = [];
  const view = {
    render: () => ["custom view"],
    invalidate() {},
    handleInput: (data) => keys.push(data),
  };
  const handle = mountOverlay(f.tui, view, { anchor: "center", width: 20 });
  const listeners = f.tui.inputListeners.size;
  assert.match(f.paint(), /custom view/);
  const close = f.dialog();
  f.key("\r");
  assert.deepEqual(f.keys, []);
  assert.doesNotMatch(f.paint(), /custom view/);
  close();
  assert.match(f.paint(), /custom view/);
  await tick();
  f.key("k");
  assert.deepEqual(keys, ["k"]);
  handle.hide();
  assert.equal(f.tui.inputListeners.size, listeners - 1, "its Joinery listener is gone");
  assert.doesNotMatch(f.paint(), /custom view/);
});

test("a press a centered panel claimed ends when a dialog takes its keyboard", async (t) => {
  const f = fixture(t);
  const events = [];
  const panel = openCenteredPanel(f.tui, theme, {
    title: "Pointer",
    width: 40,
    renderBody: () => ["alpha row", "bravo row"],
    handlePointer(event) {
      events.push(event.type);
      return true;
    },
  });
  t.after(() => panel.close());
  const rows = f.paint().split("\n");
  const y = rows.findIndex((row) => row.includes("bravo"));
  const x = rows[y].indexOf("bravo");
  const mouse = (dx, action, button = 0) =>
    f.key(`\x1b[<${button};${x + dx + 1};${y + 1}${action}`);
  mouse(0, "M");
  const close = f.dialog();
  f.paint();
  mouse(2, "M", 32);
  mouse(2, "m");
  assert.deepEqual(events, ["press", "cancel"], "nothing after the dialog reaches the panel");
  close();
  f.paint();
  await tick();
});

test("a custom view's captured press gets nothing more once it steps aside", async (t) => {
  const f = fixture(t);
  const events = [];
  const view = {
    render: () => ["custom pointer view"],
    invalidate() {},
    handleMouse(event) {
      events.push(event.type);
      return { handled: true, capture: event.type === "press" };
    },
  };
  const handle = mountOverlay(f.tui, view, { anchor: "center", width: 30 });
  t.after(() => handle.hide());
  const rows = f.paint().split("\n");
  const y = rows.findIndex((row) => row.includes("custom pointer view"));
  const x = rows[y].indexOf("custom pointer view");
  const mouse = (dx, action, button = 0) =>
    f.key(`\x1b[<${button};${x + dx + 1};${y + 1}${action}`);
  mouse(0, "M");
  assert.deepEqual(events, ["press"]);
  const close = f.dialog();
  f.paint();
  // Pi would deliver the rest of a captured gesture to the view, wherever it is.
  mouse(2, "M", 32);
  mouse(2, "m");
  assert.deepEqual(events, ["press"], "nothing reaches a view that stepped aside");
  close();
  f.paint();
  await tick();
});

test("a dock steps aside for a dialog, and has the keyboard again with the frame that shows it", async (t) => {
  const f = fixture(t);
  const keys = [];
  const dock = openDockedPanel(f.tui, theme, {
    title: "Dock",
    width: 30,
    renderBody: () => ["dock body"],
    handleInput: (data) => keys.push(data),
  });
  t.after(() => dock.close());
  f.paint();
  dock.focus();
  f.key("a");
  assert.deepEqual(keys, ["a"]);
  const close = f.dialog();
  f.key("\r");
  assert.deepEqual(f.keys, [], "the unseen dialog was not answered");
  assert.doesNotMatch(f.paint(), /dock body/, "the dock stepped aside");
  f.key("n");
  assert.deepEqual(f.keys, [["Allow fixture?", "n"]]);
  close();
  assert.match(f.paint(), /dock body/);
  await tick();
  assert.notEqual(f.tui.getFocusedComponent(), f.editor, "the dock has the keyboard on screen");
  f.key("b");
  assert.deepEqual(keys, ["a", "b"]);
});

test("a dock that still lacks room at dismissal can recover focus once it fits", async (t) => {
  const f = fixture(t);
  const { keys } = panelWithKeys(t, f, openDockedPanel, "Dock", 30);
  assert.match(f.paint(), /Dock body/);
  const dismiss = f.dialog();
  f.tui.terminal.rows = 3;
  assert.doesNotMatch(f.paint(), /Dock body/);
  dismiss();
  assert.doesNotMatch(f.paint(), /Dock body/);
  await tick();
  assert.equal(f.tui.getFocusedComponent(), f.editor);
  f.tui.terminal.rows = 24;
  assert.match(f.paint(), /Dock body/);
  await tick();
  f.key("k");
  assert.deepEqual(keys, ["k"]);
  assert.deepEqual(f.keys, []);
});

test("a dock without the keyboard comes back without it", async (t) => {
  const f = fixture(t);
  const member = joinDock(f.tui);
  const view = {
    render: () => ["passive dock"],
    invalidate() {},
    handleInput: () => assert.fail("no key for a passive dock"),
  };
  const handle = f.tui.showOverlay(
    view,
    stackedOverlayOptions(member, { width: 30, nonCapturing: true }),
  );
  t.after(() => {
    handle.hide();
    member.leave();
  });
  assert.match(f.paint(), /passive dock/);
  const close = f.dialog();
  assert.doesNotMatch(f.paint(), /passive dock/);
  close();
  assert.match(f.paint(), /passive dock/);
  await tick();
  f.key("e");
  assert.deepEqual(f.keys.at(-1), ["editor", "e"]);
});
