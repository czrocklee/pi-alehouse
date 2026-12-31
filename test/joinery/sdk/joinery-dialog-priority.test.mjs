import assert from "node:assert/strict";
import test from "node:test";
import { Box, Container, stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";
import { openCenteredPanel, openDockedPanel } from "../../../packages/joinery/index.ts";
import {
  joinDock,
  mountOverlay,
  stackedOverlayOptions,
} from "../../../packages/joinery/controls.ts";
import { plainTheme as theme, testTerminal } from "./terminal.mjs";

const tick = () => new Promise((resolve) => setImmediate(resolve));

// Pi's fullscreen renderer with its editor slot: a dialog takes the editor's
// place and the keyboard at once, and paints with the next frame.
function fixture(t) {
  const { terminal, key } = testTerminal();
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
    key,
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
      return (recipient = editor) => {
        slot.clear();
        slot.addChild(recipient);
        tui.setFocus(recipient);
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

for (const [lower, open, replace, duringDialog] of [
  ["no lower panel", undefined, true],
  ["centered panel", openCenteredPanel, false],
  ["centered panel", openCenteredPanel, true],
  ["centered panel opened during an earlier dialog", openCenteredPanel, true, true],
  ["custom overlay", mountOverlay, true],
  ["factory dock", openDockedPanel, true],
]) {
  const recipient = replace ? "replacement" : "editor";
  test(`closing the top panel returns input to the ${recipient} after a dialog (${lower})`, async (t) => {
    const f = fixture(t);
    const firstDialog = duringDialog && f.dialog("First dialog");
    const dialog = firstDialog && f.tui.getFocusedComponent();
    let closeLower;
    if (open === mountOverlay) {
      const handle = mountOverlay(f.tui, { render: () => ["Lower"], invalidate() {} });
      closeLower = () => handle.hide();
    } else if (open) closeLower = panelWithKeys(t, f, open, "Lower", 30).panel.close;
    if (firstDialog) {
      assert.doesNotMatch(f.paint(), /Lower/);
      firstDialog();
      f.paint();
      await tick();
      const lowerFocus = f.tui.getFocusedComponent();
      assert.ok(lowerFocus && lowerFocus !== f.editor && lowerFocus !== dialog);
    }
    if (closeLower) assert.match(f.paint(), /Lower/);
    const { keys } = centered(t, f);
    f.paint();
    const top = f.tui.getFocusedComponent();
    const dismiss = f.dialog();
    assert.match(f.paint(), /Allow fixture\?/);
    // Pi retargets the surviving panel's return when its predecessor closes.
    closeLower?.();
    const editor = replace
      ? { ...f.editor, handleInput: (data) => f.keys.push(["replacement", data]) }
      : f.editor;
    dismiss(editor);
    f.paint();
    await tick();
    assert.equal(f.tui.getFocusedComponent(), top);
    f.key("p");
    assert.deepEqual(keys, ["p"], "the panel regained the keyboard");
    f.key("\x1b");
    f.key("e");
    assert.deepEqual(f.keys, [[recipient, "e"]]);
    assert.equal(f.tui.getFocusedComponent(), editor);
  });
}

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

for (const editable of [true, false]) {
  const child = editable ? "editor" : "control";
  test(`a centered panel revealed behind a popup leaves its ${child} focused`, async (t) => {
    const f = fixture(t);
    const dismiss = f.dialog();
    const { keys } = centered(t, f);
    assert.doesNotMatch(f.paint(), /Panel body/);
    dismiss();
    const field = {
      ...(editable ? f.editor : {}),
      render: () => ["Popup"],
      invalidate() {},
      handleInput: (data) => f.keys.push(["popup", data]),
    };
    const container = new Container();
    container.addChild(field);
    const popup = f.tui.showOverlay(container, { anchor: "top-left", width: 10 });
    t.after(() => popup.hide());
    f.tui.setFocus(field);
    assert.match(f.paint(), /Panel body/);
    await tick();
    f.key("x");
    assert.deepEqual(f.keys, [["popup", "x"]]);
    assert.deepEqual(keys, []);
  });
}

for (const open of [openDockedPanel, openCenteredPanel]) {
  test(`${open.name} ignores a hidden popup's old reference to the returning editor`, async (t) => {
    const f = fixture(t);
    const history = new Container();
    history.addChild(f.editor);
    const hidden = f.tui.showOverlay(history, { nonCapturing: true, visible: () => false });
    t.after(() => hidden.hide());
    const { keys } = panelWithKeys(t, f, open, "Panel", 30);
    const panel = f.tui.getFocusedComponent();
    f.paint();
    const dismiss = f.dialog();
    f.paint();
    dismiss();
    f.paint();
    await tick();
    assert.ok(f.tui.getFocusedComponent() === panel);
    f.key("x");
    assert.deepEqual(keys, ["x"]);
  });
}

test("a delayed request cannot take the same editor away from its new capture", (t) => {
  const f = fixture(t);
  const member = joinDock(f.tui);
  const restore = member.captureRevealFocus();
  const pin = f.tui.showOverlay(
    { render: () => ["Waiting"], invalidate() {} },
    { nonCapturing: true },
  );
  const box = new Box();
  box.addChild(f.editor);
  // Let the popup become visible without Pi first focusing its root.
  let visible = false;
  const popup = f.tui.showOverlay(box, { visible: () => visible });
  t.after(() => {
    popup.hide();
    pin.hide();
    member.leave();
  });
  visible = true;
  f.paint();
  restore(pin);
  assert.ok(f.tui.getFocusedComponent() === f.editor);
  f.key("x");
  assert.deepEqual(f.keys, [["editor", "x"]]);
});

test("a pending centered return cannot override an explicit unfocus target", async (t) => {
  const f = fixture(t);
  const view = {
    render: () => ["Panel"],
    invalidate() {},
    handleInput: (key) => f.keys.push(["panel", key]),
  };
  const panel = mountOverlay(f.tui, view);
  t.after(() => panel.hide());
  f.paint();
  const dismiss = f.dialog();
  f.paint();
  panel.unfocus({ target: f.editor });
  dismiss();
  f.paint();
  await tick();
  f.key("x");
  assert.deepEqual(f.keys, [["editor", "x"]]);
});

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
  t.after(() => dismiss());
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
  assert.deepEqual(f.keys, [["dock", "z"]], "the dock that had focus receives the key");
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

for (const release of ["setHidden", "unfocus"]) {
  test(`${release} returns input to the editor that replaced an opening dialog`, async (t) => {
    const f = fixture(t);
    const dismiss = f.dialog();
    const handle = mountOverlay(f.tui, { render: () => ["custom view"], invalidate() {} });
    t.after(() => handle.hide());
    assert.doesNotMatch(f.paint(), /custom view/);
    dismiss();
    f.paint();
    await tick();
    assert.ok(handle.isFocused());
    if (release === "setHidden") handle.setHidden(true);
    else handle.unfocus();
    f.paint();
    f.key("\r");
    assert.deepEqual(f.keys, [["editor", "\r"]]);
    assert.equal(f.tui.getFocusedComponent(), f.editor);
  });
}

test("a custom view hidden by visible() returns the first key to the editor and keeps Pi's restore", async (t) => {
  const f = fixture(t);
  const dismiss = f.dialog();
  let visible = true;
  const view = {
    render: () => ["custom view"],
    invalidate() {},
    handleInput: (data) => f.keys.push(["view", data]),
  };
  const handle = mountOverlay(f.tui, view, { visible: () => visible });
  t.after(() => handle.hide());
  assert.doesNotMatch(f.paint(), /custom view/);
  dismiss();
  assert.match(f.paint(), /custom view/);
  await tick();
  f.key("a");
  assert.deepEqual(f.keys.splice(0), [["view", "a"]]);

  visible = false;
  assert.doesNotMatch(f.paint(), /custom view/);
  f.key("b");
  assert.deepEqual(f.keys.splice(0), [["editor", "b"]]);
  assert.equal(f.tui.getFocusedComponent(), f.editor);

  visible = true;
  f.paint();
  f.key("c");
  assert.deepEqual(f.keys, [["view", "c"]]);
});

test("mountOverlay keeps a frozen visibility predicate live behind dialog priority", (t) => {
  const f = fixture(t);
  let visible = true;
  const handle = mountOverlay(
    f.tui,
    { render: () => ["frozen view"], invalidate() {} },
    Object.freeze({ visible: () => visible }),
  );
  t.after(() => handle.hide());
  assert.match(f.paint(), /frozen view/);
  visible = false;
  assert.doesNotMatch(f.paint(), /frozen view/);
  visible = true;
  f.dialog();
  assert.doesNotMatch(f.paint(), /frozen view/);
});

function capturingDock(t, f, render = () => ["Dock body"]) {
  const member = joinDock(f.tui);
  const keys = [];
  const handle = mountOverlay(
    f.tui,
    { render, invalidate() {}, handleInput: (data) => keys.push(data) },
    stackedOverlayOptions(member, { width: 30 }),
  );
  const close = () => {
    handle.hide();
    member.leave();
  };
  t.after(close);
  return { handle, keys, close };
}

test("hiding a refocused capturing dock returns input to the visible centered panel", (t) => {
  const f = fixture(t);
  const dock = capturingDock(t, f);
  f.paint();
  const top = centered(t, f);
  f.paint();
  assert.equal(dock.handle.isFocused(), false);
  dock.handle.focus();
  f.paint();
  assert.ok(dock.handle.isFocused());
  dock.close();
  assert.match(f.paint(), /Panel body/);
  f.key("x");
  assert.deepEqual(top.keys, ["x"]);
  assert.deepEqual(f.keys, []);
});

for (const capturing of [true, false]) {
  const kind = capturing ? "custom capturing" : "factory";
  test(`a ${kind} dock opened during a dialog reveals ${capturing ? "with" : "without"} focus`, async (t) => {
    const f = fixture(t);
    const dismiss = f.dialog();
    const dialog = f.tui.getFocusedComponent();
    f.paint();
    const listeners = f.tui.inputListeners.size;
    const dock = capturing ? capturingDock(t, f) : panelWithKeys(t, f, openDockedPanel, "Dock", 30);
    assert.doesNotMatch(f.paint(), /Dock body/);
    assert.equal(f.tui.getFocusedComponent(), dialog);
    dismiss();
    assert.match(f.paint(), /Dock body/);
    await tick();
    if (capturing) assert.ok(dock.handle.isFocused());
    else assert.equal(f.tui.getFocusedComponent(), f.editor);
    f.key("x");
    assert.deepEqual(dock.keys, capturing ? ["x"] : []);
    assert.deepEqual(f.keys.splice(0), capturing ? [] : [["editor", "x"]]);
    if (capturing) dock.close();
    else dock.panel.close();
    assert.equal(f.tui.inputListeners.size, listeners, "the last dock released its listener");
    f.key("e");
    assert.deepEqual(f.keys, [["editor", "e"]]);
    assert.equal(f.tui.getFocusedComponent(), f.editor);
  });
}

for (const loss of ["no room", "empty frame"]) {
  test(`a revealed capturing dock returns the first key to the replacement editor (${loss})`, async (t) => {
    const f = fixture(t);
    const dismiss = f.dialog();
    let empty = false;
    const dock = capturingDock(t, f, () => (empty ? [] : ["Dock body"]));
    assert.doesNotMatch(f.paint(), /Dock body/);
    dismiss();
    assert.match(f.paint(), /Dock body/);
    await tick();
    assert.ok(dock.handle.isFocused());
    if (loss === "no room") f.tui.terminal.rows = 3;
    else empty = true;
    assert.doesNotMatch(f.paint(), /Dock body/);
    f.key("a");
    f.key("b");
    assert.deepEqual(dock.keys, []);
    assert.deepEqual(f.keys, [
      ["editor", "a"],
      ["editor", "b"],
    ]);
    assert.equal(f.tui.getFocusedComponent(), f.editor);
  });
}

test("mountOverlay preserves a capturing dock's painted membership and reveals", async (t) => {
  const f = fixture(t);
  const member = joinDock(f.tui);
  const reveals = [];
  const placement = stackedOverlayOptions(member, {
    width: 30,
    fitPainted: true,
    onReveal: () => reveals.push(member.isPainted()),
  });
  const handle = mountOverlay(
    f.tui,
    {
      render() {
        member.measure(3);
        return ["top", "capturing dock", "bottom"];
      },
      invalidate() {},
    },
    placement,
  );
  t.after(() => {
    handle.hide();
    member.leave();
  });
  assert.match(f.paint(), /capturing dock/);
  assert.ok(handle.isFocused());
  assert.equal(member.isPainted(), true);
  f.tui.terminal.rows = 3;
  assert.doesNotMatch(f.paint(), /capturing dock/);
  assert.equal(member.isPainted(), false);
  f.tui.terminal.rows = 24;
  assert.match(f.paint(), /capturing dock/);
  assert.deepEqual(reveals, []);
  await tick();
  assert.deepEqual(reveals, [true]);
  const dismiss = f.dialog();
  f.key("\r");
  assert.deepEqual(f.keys, [], "the as-yet unseen dialog did not receive the key");
  assert.doesNotMatch(f.paint(), /capturing dock/);
  dismiss();
  f.paint();
  await tick();
  assert.ok(handle.isFocused());
  assert.deepEqual(reveals, [true, true]);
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

for (const docked of [false, true])
  test(`a custom view's captured press ends when it steps aside (docked=${docked})`, async (t) => {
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
    const member = docked && joinDock(f.tui);
    const handle = mountOverlay(
      f.tui,
      view,
      member ? stackedOverlayOptions(member, { width: 30 }) : { anchor: "center", width: 30 },
    );
    t.after(() => {
      handle.hide();
      if (member) member.leave();
    });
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
