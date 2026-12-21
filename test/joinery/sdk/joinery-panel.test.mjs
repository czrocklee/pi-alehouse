import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { Container, stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";
import { openCenteredPanel, openDockedPanel } from "../../../packages/joinery/index.ts";
import {
  applyPanelAppearance,
  joinDock,
  mountOverlay,
  panelAppearance,
} from "../../../packages/joinery/controls.ts";

const { createInteractiveTuiReference } = await import(
  new URL(
    "modes/interactive/tui-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);
const theme = { fg: (_role, s) => s, bold: (s) => s };

class NestedTui extends TuiAltScreen {
  showOverlay(component, options) {
    if (options?.nonCapturing) return super.showOverlay(component, options);
    const container = new Container();
    container.addChild({ render: () => ["Container header"], invalidate() {} });
    container.addChild(component);
    return super.showOverlay(container, options);
  }
}

// Use Pi's native terminal input callback and compositor without opening a TTY.
function fixture(t, Tui = TuiAltScreen) {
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
  const previous = panelAppearance();
  applyPanelAppearance({ borderLabels: true });
  const tui = new Tui(terminal, false, undefined, { copyOnSelect: false });
  // Stands in for Pi's editor, which has the keyboard by default.
  const root = {
    render: () => Array(terminal.rows).fill(".".repeat(terminal.columns)),
    invalidate() {},
    getText: () => "",
    setText() {},
  };
  tui.setLayoutRoot(root);
  tui.setFocus(root);
  tui.start();
  t.after(() => {
    tui.stop({ preserveScreen: true });
    applyPanelAppearance(previous);
  });
  const send = ([x, y], action) => input(`\x1b[<0;${x + 1};${y + 1}${action}`);
  const paint = () => {
    tui.renderNow();
    return tui.getScreenLines().map(stripTerminalSequences);
  };
  const closed = [];
  return {
    tui,
    root,
    paint,
    get closed() {
      return [...closed];
    },
    sendKey: (data) => input(data),
    press: (point) => send(point, "M"),
    release: (point) => send(point, "m"),
    click(point) {
      send(point, "M");
      send(point, "m");
    },
    glyph(mark, title) {
      const rows = paint();
      const y = rows.findIndex((row) => row.includes(title) && row.includes(mark));
      assert(y >= 0, `expected ${mark} on ${title}'s painted title row`);
      return [rows[y].indexOf(mark), y];
    },
    open(factory, title, renderBody = () => ["Panel body"]) {
      const handle = factory(tui, theme, {
        title,
        width: 40,
        renderBody,
        onClose: () => closed.push(title),
      });
      t.after(() => handle.close());
    },
    cover([col, row], events) {
      const handle = tui.showOverlay(
        {
          render: () => ["COVER"],
          invalidate() {},
          handleMouse(event) {
            events.push(event.type);
            // An uncaptured release can continue to Pi's text-selection fallback.
            return { handled: event.type !== "release" };
          },
        },
        { col, row, width: 5, nonCapturing: true },
      );
      t.after(() => handle.hide());
      return handle;
    },
  };
}

// Observe native capture without replacing, retargeting, or injecting SDK events.
const pressTarget = (tui) => tui.mouseCapture ?? tui.mousePressTarget;

test("Joinery isolates renderer and close callback failures, then releases native mouse capture", (t) => {
  const { tui, root, paint, click } = fixture(t);
  const errors = [];
  let reads = 0;
  const broken = new Error("fixture detail not for display");
  const before = tui.dispatchMouseToOverlay;
  const handle = openCenteredPanel(tui, theme, {
    title: "Example",
    width: 40,
    renderBody() {
      reads++;
      throw broken;
    },
    onClose() {
      throw broken;
    },
    onError(error) {
      errors.push(error);
      throw new Error("broken reporter");
    },
  });
  t.after(() => handle.close());
  const rows = paint();
  assert(rows.some((row) => row.includes("Panel content unavailable")));
  assert(!rows.some((row) => row.includes(broken.message)));
  paint();
  assert.equal(reads, 1, "don't repeatedly run a failing body renderer");
  const y = rows.findIndex((row) => row.includes("Example"));
  const x = rows[y].indexOf("✕");
  assert(x >= 0);
  click([x, y]);
  assert.deepEqual(errors, [broken, broken]);
  assert.equal(tui.hasOverlay(), false);
  assert.equal(tui.getFocusedComponent(), root);
  assert.equal(tui.dispatchMouseToOverlay, before);
  assert(!tui.mousePressTarget, "Pi finished its native release despite callback failures");
  handle.close();
  assert.equal(errors.length, 2);
});

test("input after a body failure sees zero painted body rows: the status is not the caller's", (t) => {
  const { tui, paint, sendKey } = fixture(t);
  let fail = false;
  const seen = [];
  const handle = openCenteredPanel(tui, theme, {
    title: "Paged",
    renderBody: () => {
      if (fail) throw new Error("body failed");
      return ["one", "two", "three"];
    },
    handleInput: (data, rows) => seen.push([data, rows]),
    onError() {},
  });
  t.after(() => handle.close());
  paint();
  sendKey("j");
  fail = true;
  assert(paint().some((row) => row.includes("Panel content unavailable")));
  sendKey("j");
  assert.deepEqual(seen, [
    ["j", 3],
    ["j", 0],
  ]);
});

test("a JS body returning a promise fails the synchronous contract without a late rejection", async (t) => {
  const { tui, paint } = fixture(t);
  const pending = Promise.withResolvers();
  const errors = [];
  const panel = openCenteredPanel(tui, theme, {
    title: "Invalid body",
    renderBody: () => pending.promise,
    onError: (error) => errors.push(error),
  });
  t.after(() => panel.close());
  assert(paint().some((row) => row.includes("Panel content unavailable")));
  assert.equal(errors.length, 1);
  assert(errors[0] instanceof TypeError);
  panel.close();
  pending.reject(new Error("body rejected after close"));
  await setImmediate(); // node:test fails if the invalid result escaped as an unhandled rejection.
  assert.equal(errors.length, 1);
});

test("body spans take the theme's colors, lose their own sequences and clip inside the frame", (t) => {
  const { tui } = fixture(t);
  const codes = { accent: 36, muted: 90, warning: 33 };
  const roles = [];
  const styled = {
    fg(role, s) {
      roles.push(role);
      return `\x1b[${codes[role] ?? 37}m${s}\x1b[39m`;
    },
    bold: (s) => `\x1b[1m${s}\x1b[22m`,
  };
  const panel = openCenteredPanel(tui, styled, {
    title: "Styled",
    width: 40,
    renderBody: () => [
      ["▸ ", { text: "team", color: "accent", bold: true }, { text: " (default)", color: "muted" }],
      [{ text: "\x1b[31mred\x1b[0m‮ unavailable", color: "warning" }, "\x1b[32m plain"],
      [{ text: "x".repeat(80), color: "accent" }],
      "short",
    ],
  });
  t.after(() => panel.close());
  tui.renderNow();
  const raw = tui.getScreenLines();
  const text = raw.map(stripTerminalSequences);
  const row = (needle) => raw[text.findIndex((line) => line.includes(needle))];

  assert(text.some((line) => line.includes("│ ▸ team (default)")));
  assert(row("▸ team").includes("\x1b[1m\x1b[36mteam"), "bold accent from the theme");
  assert(row("▸ team").includes("\x1b[90m (default)"));
  const warning = row("red unavailable plain");
  assert(warning, "span text is cleaned, not dropped");
  assert(warning.includes("\x1b[33mred unavailable"));
  assert(
    !warning.includes("\x1b[31m") && !warning.includes("\x1b[32m"),
    "caller sequences removed",
  );
  assert.doesNotMatch(text.join("\n"), /\p{Bidi_Control}/u);
  const long = text.find((line) => line.includes("xxx"));
  const short = text.find((line) => line.includes("short"));
  assert.match(long, /x… │/);
  assert.equal(long.lastIndexOf("│"), short.lastIndexOf("│"), "a clipped row keeps the frame");
  assert(["accent", "muted", "warning"].every((role) => roles.includes(role)));
});

for (const [name, rows] of [
  ["an unknown color", [[{ text: "x", color: "purple" }]]],
  ["a span without text", [[{ color: "accent" }]]],
  ["a non-boolean bold", [[{ text: "x", bold: "yes" }]]],
  ["a number row", [42]],
  ["a missing array element", new Array(1)],
]) {
  test(`a body row with ${name} is reported, not painted`, (t) => {
    const { tui, paint } = fixture(t);
    const errors = [];
    let reads = 0;
    const panel = openCenteredPanel(tui, theme, {
      title: "Invalid row",
      renderBody() {
        reads++;
        return rows;
      },
      onError: (error) => errors.push(error),
    });
    t.after(() => panel.close());
    assert(paint().some((row) => row.includes("Panel content unavailable")));
    assert(paint().some((row) => row.includes("Panel content unavailable")));
    assert.equal(reads, 1, "a broken renderer is called once");
    assert.equal(errors.length, 1);
    assert(errors[0] instanceof TypeError);
  });
}

test("Joinery reports an async input rejection once without blocking native keys", async (t) => {
  const { tui, paint, sendKey } = fixture(t);
  const pending = Promise.withResolvers();
  const broken = new Error("async input failed");
  const inputs = [];
  const errors = [];
  const handle = openCenteredPanel(tui, theme, {
    title: "Async input",
    renderBody: () => ["Panel body"],
    async handleInput(data) {
      inputs.push(data);
      if (data === "x") await pending.promise;
    },
    onError: (error) => errors.push(error),
  });
  t.after(() => handle.close());
  paint();

  sendKey("x");
  sendKey("y");
  assert.deepEqual(inputs, ["x", "y"], "both keys reach the panel before settlement");
  assert.deepEqual(errors, []);

  pending.reject(broken);
  await setImmediate();
  assert.equal(errors.length, 1);
  assert.equal(errors[0], broken);
  assert.equal(tui.hasOverlay(), true);
  sendKey("z");
  assert.deepEqual(inputs, ["x", "y", "z"]);
});

test("Joinery closes synchronously and contains async close and reporter rejections", async (t) => {
  const { tui, root, paint, sendKey } = fixture(t);
  const pending = Promise.withResolvers();
  const reporter = Promise.withResolvers();
  const broken = new Error("async close failed");
  const errors = [];
  const inputs = [];
  let closes = 0;
  root.handleInput = (data) => inputs.push(data);
  const handle = openCenteredPanel(tui, theme, {
    title: "Async close",
    renderBody: () => ["Panel body"],
    async onClose() {
      closes++;
      await pending.promise;
    },
    async onError(error) {
      errors.push(error);
      if (errors.length === 1) await reporter.promise;
    },
  });
  t.after(() => handle.close());
  paint();

  sendKey("\x1b");
  assert.equal(closes, 1);
  assert.equal(tui.hasOverlay(), false, "Escape removes the overlay before callback settlement");
  assert.equal(tui.getFocusedComponent(), root);
  assert.deepEqual(errors, []);
  handle.close();
  assert.equal(closes, 1, "the handle is already closed");
  sendKey("x");
  assert.deepEqual(inputs, ["x"], "the root receives input while onClose is pending");

  pending.reject(broken);
  await setImmediate();
  assert.equal(errors.length, 1);
  assert.equal(errors[0], broken);

  reporter.reject(new Error("async reporter failed"));
  await setImmediate(); // Let node:test detect any escaped rejection.
  assert.equal(errors.length, 1, "a failing reporter is not called recursively");
  sendKey("y");
  assert.deepEqual(inputs, ["x", "y"]);
});

test("a failed dock or centered mount does not leave a stack slot, observer or hook", (t) => {
  const { tui } = fixture(t);
  let renders = 0,
    closed = 0;
  tui.requestRender = () => renders++;
  const originals = [tui.handleViewportInput, tui.handleSelectionMouseEvent];
  tui.showOverlay = () => {
    throw new Error("fixture mount failure");
  };
  for (const open of [openDockedPanel, openCenteredPanel]) {
    assert.throws(
      () => open(tui, theme, { title: "Partial", renderBody: () => [], onClose: () => closed++ }),
      /fixture mount failure/,
    );
    assert.deepEqual([tui.handleViewportInput, tui.handleSelectionMouseEvent], originals);
  }
  const probe = joinDock(tui);
  assert.equal(probe.width, 1, "no preferred width left by the failed mount");
  probe.leave();
  const before = renders;
  applyPanelAppearance({ borderLabels: false });
  assert.equal(renders, before);
  assert.equal(closed, 0, "never tell the consumer that an unmounted panel closed");
});

for (const factory of [openCenteredPanel, openDockedPanel]) {
  for (const site of ["requestRender", "hideCursor"]) {
    test(`${factory.name} rolls back insertion when native ${site} throws`, (t) => {
      const { tui, root, paint, sendKey } = fixture(t);
      const initialHooks = [tui.handleSelectionMouseEvent, tui.dispatchMouseToOverlay];
      const entries = tui.overlayStack;
      const keys = [];
      root.handleInput = (data) => keys.push(data);
      const fault = new Error(site);
      let closes = 0;
      const host = site === "requestRender" ? tui : tui.terminal;
      const original = host[site];
      host[site] = function (...args) {
        if (!tui.hasOverlayEntries) return original.apply(this, args);
        host[site] = original;
        assert.equal(entries.length, 1, "the native insert has already happened");
        if (factory === openCenteredPanel) assert.notEqual(tui.getFocusedComponent(), root);
        assert.match(paint().join("\n"), /Failed mount/, "a host can already have painted it");
        throw fault;
      };
      assert.throws(
        () =>
          factory(tui, theme, {
            title: "Failed mount",
            renderBody: () => ["Partial body"],
            onClose: () => closes++,
          }),
        (error) => error === fault,
      );
      assert.equal(tui.overlayStack, entries, "do not replace the host's list");
      assert.equal(tui.hasOverlayEntries, false);
      assert.equal(tui.renderedOverlayLayouts.length, 0, "no stale mouse hit before repaint");
      assert.equal(tui.getFocusedComponent(), root);
      assert.deepEqual([tui.handleSelectionMouseEvent, tui.dispatchMouseToOverlay], initialHooks);
      sendKey("q");
      assert.deepEqual(keys, ["q"], "native input returns to the editor without another paint");
      assert.doesNotMatch(paint().join("\n"), /Failed mount|Partial body/);
      assert.equal(closes, 0);
    });
  }
}

test("mountOverlay removes only its own inserted entry when Pi throws before returning", (t) => {
  const { tui, root, paint } = fixture(t);
  const foreign = { render: () => ["Foreign overlay"], invalidate() {} };
  const kept = tui.showOverlay(foreign, { width: 25, nonCapturing: true });
  t.after(() => kept.hide());
  const view = { render: () => ["Own view"], invalidate() {} };
  const fault = new Error("requestRender");
  const original = tui.requestRender;
  tui.requestRender = () => {
    tui.requestRender = original;
    assert.equal(tui.getFocusedComponent(), view, "Pi already focused the inserted view");
    throw fault;
  };
  assert.throws(
    () => mountOverlay(tui, view, { width: 30 }),
    (error) => error === fault,
  );
  assert.deepEqual(
    tui.overlayStack.map(({ component }) => component),
    [foreign],
    "the foreign overlay stays",
  );
  assert.equal(tui.getFocusedComponent(), root, "the focus it took went back");
  assert.doesNotMatch(paint().join("\n"), /Own view/);
  const handle = mountOverlay(tui, view, { width: 30 });
  assert.equal(handle.isFocused(), true, "without a failure it is showOverlay");
  handle.hide();
  assert.equal(tui.getFocusedComponent(), root);
});

test("failure through Pi's stable reference preserves a foreign overlay, its focus and its hook", (t) => {
  const old = fixture(t);
  const next = fixture(t);
  let current = old.tui;
  let calls = 0;
  const reference = new Proxy(
    createInteractiveTuiReference(() => current),
    {
      get(target, key, receiver) {
        const method = Reflect.get(target, key, receiver);
        if (key !== "showOverlay") return method;
        return (...args) => {
          calls++;
          return method(...args);
        };
      },
    },
  );
  const keys = [];
  const rootKeys = [];
  old.root.handleInput = (key) => rootKeys.push(key);
  const dialog = {
    render: () => ["Foreign overlay"],
    invalidate() {},
    handleInput: (key) => keys.push(key),
  };
  const replacementOverlay = next.tui.showOverlay(dialog, { width: 25 });
  t.after(() => replacementOverlay.hide());
  const nextHook = next.tui.handleSelectionMouseEvent;
  const oldHook = old.tui.handleSelectionMouseEvent;
  let foreignCalls = 0;
  const replacementHook = function (...args) {
    foreignCalls++;
    return oldHook.apply(this, args);
  };
  const oldStack = old.tui.overlayStack;
  const nextStack = next.tui.overlayStack;
  const requestRender = old.tui.requestRender;
  const fault = new Error("reentrant mount failed");
  let foreign, foreignEntry, layouts;
  old.tui.requestRender = () => {
    old.tui.requestRender = requestRender;
    assert.equal(oldStack.length, 1, "first entry is only partially mounted");
    foreign = old.tui.showOverlay(dialog, { row: 2, col: 2, width: 25 });
    foreignEntry = oldStack.at(-1);
    old.tui.handleSelectionMouseEvent = replacementHook;
    old.paint();
    layouts = old.tui.renderedOverlayLayouts;
    assert.equal(layouts.length, 2);
    current = next.tui;
    throw fault;
  };
  t.after(() => foreign?.hide());
  assert.throws(
    () => openCenteredPanel(reference, theme, { title: "Fault", renderBody: () => [] }),
    (error) => error === fault,
  );
  assert.equal(calls, 1, "the caller's showOverlay wrapper still runs");
  assert.equal(old.tui.overlayStack, oldStack);
  assert.deepEqual(oldStack, [foreignEntry], "do not pop the later foreign entry");
  assert.equal(old.tui.renderedOverlayLayouts, layouts);
  assert.deepEqual(
    layouts.map((layout) => layout.entry),
    [foreignEntry],
  );
  assert.equal(old.tui.handleSelectionMouseEvent, replacementHook);
  assert.equal(old.tui.getFocusedComponent(), dialog);
  assert.equal(next.tui.overlayStack, nextStack);
  assert.equal(nextStack.length, 1);
  assert.equal(next.tui.handleSelectionMouseEvent, nextHook);
  assert.equal(replacementOverlay.isFocused(), true);

  old.click([0, 0]);
  assert.ok(foreignCalls > 0, "normal mouse dispatch still reaches the foreign hook");
  old.sendKey("f");
  assert.deepEqual(keys, ["f"]);
  foreign.hide();
  assert.equal(
    old.tui.getFocusedComponent(),
    old.root,
    "foreign focus returns past the failed overlay",
  );
  old.sendKey("q");
  assert.deepEqual(rootKeys, ["q"]);
});

test("a rejected showOverlay wrapper leaves an existing dialog on the renderer", (t) => {
  const { tui, sendKey } = fixture(t);
  const keys = [];
  const dialog = tui.showOverlay({
    render: () => ["Existing dialog"],
    invalidate() {},
    handleInput: (key) => keys.push(key),
  });
  t.after(() => dialog.hide());
  const fault = new Error("caller refused the overlay");
  const reference = new Proxy(
    createInteractiveTuiReference(() => tui),
    {
      get(target, key, receiver) {
        if (key !== "showOverlay") return Reflect.get(target, key, receiver);
        return () => {
          throw fault;
        };
      },
    },
  );
  const [entry] = tui.overlayStack;
  assert.throws(
    () => openCenteredPanel(reference, theme, { title: "Refused", renderBody: () => [] }),
    (error) => error === fault,
  );
  assert.deepEqual(tui.overlayStack, [entry]);
  assert.equal(dialog.isFocused(), true);
  sendKey("e");
  assert.deepEqual(keys, ["e"]);
});

test("a failed dock listener registration removes only its own listener and overlay", (t) => {
  const { tui, root, sendKey } = fixture(t);
  const editorKeys = [];
  const peerKeys = [];
  root.handleInput = (key) => editorKeys.push(key);
  const removePeer = tui.addInputListener((key) => {
    peerKeys.push(key);
  });
  t.after(removePeer);
  const listeners = [...tui.inputListeners];
  const addInputListener = tui.addInputListener;
  const fault = new Error("registration threw after inserting its listener");
  tui.addInputListener = (listener) => {
    addInputListener.call(tui, listener);
    assert.equal(tui.hasOverlayEntries, true, "native handle already exists");
    assert.equal(tui.inputListeners.has(listener), true);
    throw fault;
  };
  assert.throws(
    () => openDockedPanel(tui, theme, { title: "Partial dock", renderBody: () => [] }),
    (error) => error === fault,
  );
  assert.equal(tui.hasOverlayEntries, false);
  assert.deepEqual([...tui.inputListeners], listeners);
  assert.equal(tui.getFocusedComponent(), root);
  sendKey("q");
  assert.deepEqual(peerKeys, ["q"]);
  assert.deepEqual(editorKeys, ["q"]);
});

for (const scenario of ["opens", "moves"]) {
  test(`a dock that ${scenario} under a root text press requires a fresh close press`, (t) => {
    const f = fixture(t);
    const title = "Target dock";
    // First inlaid dock: four cells from the right and four rows from the bottom.
    let point = [76, 20];
    let lowerRows = 1;
    if (scenario === "moves") {
      f.open(openDockedPanel, "Lower dock", () => Array(lowerRows).fill("Body"));
      f.paint(); // Establish the lower dock's measured height before stacking.
      f.open(openDockedPanel, title);
      const [x, y] = f.glyph("✕", title);
      point = [x, y - 4];
    }

    const [x, y] = point;
    assert.equal(f.paint()[y][x], ".", "the press hits root text, not a panel");
    f.press(point);
    assert.equal(f.tui.selectionPressActive, true, "Pi owns a native text-selection press");
    assert.equal(pressTarget(f.tui), undefined);
    if (scenario === "moves") {
      lowerRows += 4;
      f.paint(); // Measure the lower dock's new height before checking the shifted frame.
    } else {
      f.open(openDockedPanel, title);
    }
    assert.deepEqual(f.glyph("✕", title), point);
    f.release(point);
    assert.deepEqual(f.closed, [], "a selection fallback click must not close the dock");
    assert.equal(f.tui.selectionPressActive, false, "Pi finishes the original selection gesture");

    f.press(point);
    assert.deepEqual(f.closed, [], "a close press only arms the button");
    f.release(point);
    assert.deepEqual(f.closed, [title], "a fresh gesture on the visible close button succeeds");
  });
}

test("Joinery preserves native selection fallback to an unrelated overlay", (t) => {
  const f = fixture(t);
  f.open(openDockedPanel, "Dock");
  f.paint();
  const point = [5, 5];
  const events = [];
  f.press(point);
  assert.equal(f.tui.selectionPressActive, true);
  f.cover(point, events);
  f.paint();
  f.release(point);
  assert.deepEqual(events, ["release", "click"], "Pi still delivers its native fallback click");
  assert.equal(f.tui.selectionPressActive, false);
  assert.deepEqual(f.closed, []);
});

for (const when of ["before release", "during release"]) {
  test(`a dialog taking a Container's focus ${when} interrupts its child's gesture`, (t) => {
    const f = fixture(t, NestedTui);
    const events = [];
    const interrupt = () => {
      const dialog = f.tui.showOverlay({ render: () => ["Allow?"], invalidate() {} });
      t.after(() => dialog.hide());
    };
    const handle = openCenteredPanel(f.tui, theme, {
      title: "Nested",
      renderBody: () => ["action"],
      handlePointer({ type }) {
        events.push(type);
        if (type === "release" && when === "during release") interrupt();
        return true;
      },
    });
    t.after(() => handle.close());
    const point = f.glyph("action", "action");
    f.press(point);
    if (when === "before release") interrupt();
    // Pi still targets the child, which never owned the Container's keyboard.
    f.release(point);
    assert.deepEqual(events, ["press", when === "before release" ? "cancel" : "release"]);
  });
}

const buttons = [
  ["✕", "close"],
  ["□", "maximize"],
];
for (const [mark, button] of buttons) {
  test(`Pi Container forwards a visible centered ${button} below its first child`, (t) => {
    const f = fixture(t, NestedTui);
    f.open(openCenteredPanel, "Center");
    const point = f.glyph(mark, "Center");
    const [, y] = point;
    assert(f.paint()[y - 1].includes("Container header"));
    f.press(point);
    assert.equal(
      pressTarget(f.tui)?.originY,
      y,
      "native capture starts at the child, not the root",
    );
    f.release(point);
    if (button === "close") assert.deepEqual(f.closed, ["Center"]);
    else assert.notDeepEqual(f.glyph("▣", "Center"), point);
  });
}

for (const [mark, button, nested] of buttons.flatMap(([mark, button]) => [
  [mark, button, false],
  [mark, button, true],
])) {
  test(`covering a pressed centered ${button}${nested ? " inside a Container" : ""} cancels activation without redirecting capture`, (t) => {
    const f = fixture(t, nested ? NestedTui : TuiAltScreen);
    f.open(openCenteredPanel, "Center");
    const point = f.glyph(mark, "Center");
    const [x, y] = point;
    const focus = f.tui.getFocusedComponent();
    assert.notEqual(focus, f.root);
    f.press(point);
    const captured = pressTarget(f.tui);
    assert.ok(captured, "Pi owns the original press");
    assert.deepEqual(f.closed, []);
    assert.deepEqual(f.glyph(mark, "Center"), point, "a press alone does not activate the button");

    const events = [];
    const cover = f.cover(point, events);
    assert.equal(f.paint()[y].slice(x, x + 5), "COVER");
    assert.equal(f.tui.getFocusedComponent(), focus, "covering the button does not blur the panel");
    assert.equal(pressTarget(f.tui), captured, "the cover does not steal native capture");
    f.release(point);
    assert.deepEqual(
      events,
      [],
      "neither release nor synthetic click is sent through to the cover",
    );
    assert.equal(pressTarget(f.tui), undefined, "Pi retires capture after release");
    assert.deepEqual(f.closed, [], "a covered close button must not dismiss the panel");
    assert(
      !f.paint().some((row) => row.includes("▣")),
      "a covered maximize button must not toggle",
    );
    f.click(point);
    assert.deepEqual(
      events,
      ["press", "release", "click"],
      "a fresh click goes to the cover normally",
    );
    cover.hide();

    assert.deepEqual(f.glyph(mark, "Center"), point);
    f.press(point);
    const disjoint = f.cover([x, y - 1], events);
    assert.equal(f.paint()[y - 1].slice(x, x + 5), "COVER");
    assert.deepEqual(f.glyph(mark, "Center"), point);
    f.release(point);
    assert.deepEqual(events, ["press", "release", "click"], "no events go to the disjoint cover");
    if (button === "close") {
      assert.deepEqual(f.closed, ["Center"], "the still-visible close button works");
    } else {
      const restore = f.glyph("▣", "Center");
      assert.notDeepEqual(restore, point, "the still-visible maximize button works");
      disjoint.hide();
      f.click(restore);
      assert.deepEqual(f.glyph("□", "Center"), point, "an unobstructed restore click works");
      assert.deepEqual(f.closed, []);
    }
  });
}
