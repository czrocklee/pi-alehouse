import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";
import {
  Container,
  Editor,
  sliceByColumn,
  stripTerminalSequences,
  TuiAltScreen,
  visibleWidth,
  VStack,
} from "@earendil-works/pi-tui";
import { fixtureWorkspace, isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";
import {
  applyPanelAppearance,
  joinDock,
  mountOverlay,
  mountPassiveDock,
  panelAppearance,
  panelChrome,
  stackedOverlayOptions,
} from "../../../packages/joinery/controls.ts";
import { dockRoom } from "../../../packages/joinery/internal/dock.mjs";
import * as joinery from "../../../packages/joinery/index.ts";

// A second ESM instance of the Joinery entry and its internal adapter, without
// copying files. Dependencies outside Joinery still resolve normally.
const joineryRoot = new URL("../../../packages/joinery/", import.meta.url).href;
const copyTag = "?joinery-focus-copy";
const copyHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    const resolved = nextResolve(specifier, context);
    return context.parentURL?.endsWith(copyTag) && resolved.url.startsWith(joineryRoot)
      ? { ...resolved, url: resolved.url + copyTag }
      : resolved;
  },
});
let otherJoinery;
try {
  otherJoinery = await import("../../../packages/joinery/index.ts?joinery-focus-copy");
} finally {
  copyHook.deregister();
}
assert.notEqual(joinery.openDockedPanel, otherJoinery.openDockedPanel);

const noop = () => {};
const escape = "\x1b";
const enter = "\r";
const theme = { fg: (_role, text) => text, bold: (text) => text };
const subscriptions = new WeakMap();

class FixtureTui extends TuiAltScreen {
  addInputListener(listener) {
    const unsubscribe = super.addInputListener(listener);
    subscriptions.set(this, (subscriptions.get(this) ?? 0) + 1);
    return () => {
      subscriptions.set(this, subscriptions.get(this) - 1);
      unsubscribe();
    };
  }

  showOverlay(component, options) {
    this.lastOverlay = super.showOverlay(component, options);
    return this.lastOverlay;
  }
}

function fixture(t, rows = 24) {
  const previousPlacement = panelAppearance();
  applyPanelAppearance({ borderLabels: true });
  let input;
  const terminal = {
    columns: 80,
    rows,
    kittyProtocolActive: false,
    start(handler) {
      input = handler;
    },
    stop: noop,
    drainInput: async () => {},
    write: noop,
    moveBy: noop,
    hideCursor: noop,
    showCursor: noop,
    clearLine: noop,
    clearFromCursor: noop,
    clearScreen: noop,
    setTitle: noop,
    setProgress: noop,
    setProgramStatus: noop,
  };
  const tui = new FixtureTui(terminal, false, undefined, { copyOnSelect: false });
  const keys = [];
  const key = (title) => (data) => keys.push([title, data]);
  // Stands in for Pi's editor, which has the keyboard by default.
  const root = {
    handleInput: key("editor"),
    render: () => ["editor"],
    invalidate: noop,
    getText: () => "",
    setText: noop,
  };
  tui.setLayoutRoot(root);
  tui.setFocus(root);
  tui.start();
  const count = () => subscriptions.get(tui) ?? 0;
  const nativeCount = count();
  const releases = [];
  t.after(() => {
    try {
      for (const release of releases.reverse()) release();
    } finally {
      tui.stop({ preserveScreen: true });
      applyPanelAppearance(previousPlacement);
    }
  });
  function mountPanel(factory, title, reference, options) {
    const panel = factory(reference, theme, {
      title,
      width: 36,
      renderBody: () => [`${title} body`],
      ...options,
      handleInput: key(title),
    });
    releases.push(panel.close);
    return { panel, overlay: tui.lastOverlay };
  }
  function open(title, library = joinery, reference = tui, options) {
    return mountPanel(library.openDockedPanel, title, reference, options);
  }
  function centered(title) {
    return mountPanel(joinery.openCenteredPanel, title, tui);
  }
  function native({ title = "native dialog", lines = [title], ...options } = {}) {
    const overlay = tui.showOverlay(
      { render: () => lines, invalidate: noop, handleInput: key(title) },
      { width: 20, ...options },
    );
    releases.push(overlay.hide);
    return overlay;
  }
  function paint() {
    tui.renderNow();
    return tui.getScreenLines().map(stripTerminalSequences);
  }
  function click(x, y) {
    input(`\x1b[<0;${x + 1};${y + 1}M`);
    input(`\x1b[<0;${x + 1};${y + 1}m`);
  }
  function titleClick(overlay) {
    const box = overlay.getBounds();
    assert.ok(box);
    click(box.col + 5, box.row);
  }
  return {
    tui,
    terminal,
    root,
    keys,
    count,
    nativeCount,
    open,
    centered,
    native,
    paint,
    click,
    titleClick,
    input,
  };
}

isolateFixtureAgentDir("dock");
const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
const interactive = (name) => import(new URL(`modes/interactive/${name}.js`, sdk).href);

async function chatViewport(f, footer) {
  const { createChatViewport } = await interactive("chat-viewport");
  f.tui.setLayoutRoot(
    createChatViewport({
      document: new Container(),
      pendingMessages: new Container(),
      status: new Container(),
      editor: f.root,
      widgetsBelow: new Container(),
      footer,
    }).root,
  );
}

test("passive corners follow Pi's live theme across a theme change", async () => {
  const { initTheme, theme } = await interactive("theme/theme");
  for (const name of ["light", "dark"]) {
    initTheme(name, false);
    assert.equal(theme.name, name);
    const row = panelChrome.rule(theme, 9, "top", { focused: false });
    assert.equal(sliceByColumn(row, 0, 1), sliceByColumn(theme.fg("border", "╭"), 0, 1));
  }
});

test("the shared column follows the painted Pi footer on the first frame of each change", async (t) => {
  const { FooterComponent } = await interactive("components/footer");
  const { initTheme } = await interactive("theme/theme");
  initTheme("dark", false);
  const statuses = new Map();
  const builtIn = new FooterComponent(
    {
      state: { model: { id: "dock-model", provider: "fixture", contextWindow: 1000 } },
      sessionManager: {
        getEntryCount: () => 0,
        getSessionId: () => "dock",
        getLeafId: () => null,
        getEntries: () => [],
        getCwd: fixtureWorkspace,
        getSessionName: () => undefined,
      },
      modelRuntime: { isUsingSubscription: () => false },
      getContextUsage: () => ({ percent: 10 }),
    },
    {
      getGitBranch: () => undefined,
      getAvailableProviderCount: () => 1,
      getExtensionStatuses: () => statuses,
    },
  );
  const f = fixture(t);
  const footer = new Container();
  footer.addChild(builtIn);
  await chatViewport(f, footer);
  const bare = f.paint().slice(-2);
  assert.match(bare[0], /~\/dock/u);
  assert.match(bare[1], /dock-model/u);
  assert.equal(dockRoom(f.tui), f.terminal.rows - 2);
  const factory = f.open("factory");
  assert.ok(factory.overlay.isFocused());
  const member = joinDock(f.tui);
  const custom = f.tui.showOverlay(
    {
      render() {
        member.measure(3);
        return ["top", "custom body", "bottom"];
      },
      invalidate: noop,
    },
    stackedOverlayOptions(member, { width: 36, nonCapturing: true }),
  );
  t.after(() => {
    custom.hide();
    member.leave();
  });

  function check(expectedFooter) {
    const screen = f.paint();
    const low = factory.overlay.getBounds();
    const high = custom.getBounds();
    assert.equal(low.row + low.height, screen.length - expectedFooter.length);
    assert.equal(high.row + high.height, low.row);
    assert.match(screen[high.row + 1], /custom body/u);
    assert.match(screen[low.row + 1], /factory body/u);
    assert.deepEqual(screen.slice(low.row + low.height), expectedFooter);
  }
  check(bare);
  statuses.set("build", "compiling");
  check([...bare, "compiling"]);
  f.terminal.columns = 50;
  f.terminal.rows = 18;
  check(builtIn.render(50).map(stripTerminalSequences));
  statuses.clear();
  check(builtIn.render(50).map(stripTerminalSequences));
  footer.clear();
  footer.addChild({ render: () => ["custom footer"], invalidate: noop });
  check(["custom footer"]);
  footer.clear();
  check([]);

  // With three footer rows and a three-row predecessor, the newcomer must
  // not take the keyboard on the strength of the old one-row assumption.
  custom.hide();
  member.leave();
  footer.addChild(builtIn);
  statuses.set("build", "compiling");
  f.terminal.rows = 8;
  f.paint();
  const newcomer = f.open("newcomer");
  assert.ok(factory.overlay.isFocused());
  f.paint();
  assert.equal(newcomer.overlay.getBounds(), undefined);
  statuses.clear();
  f.paint();
  assert.equal(newcomer.overlay.getBounds().height, 3);
  assert.ok(factory.overlay.isFocused(), "a revealed factory never requests focus");
});

test("a covered footer measurement hook neither guesses room nor stacks wrappers on reopen", async (t) => {
  const f = fixture(t);
  await chatViewport(f, { render: () => ["one", "two", "three"], invalidate: noop });
  f.paint();
  const original = f.tui.compositeScrollToEndIndicator;
  const first = f.open("first");
  const observed = f.tui.compositeScrollToEndIndicator;
  assert.notEqual(observed, original);
  f.paint();
  assert.ok(first.overlay.getBounds());
  function covering(...args) {
    return observed.apply(this, args);
  }
  f.tui.compositeScrollToEndIndicator = covering;
  f.paint();
  assert.equal(first.overlay.getBounds(), undefined, "stale footer geometry cannot admit a dock");
  first.panel.close();
  assert.equal(dockRoom(f.tui), 0, "the hook is still covered before the next mount");
  for (const library of [otherJoinery, joinery]) {
    const next = f.open("unknown layout", library);
    f.paint();
    assert.equal(next.overlay.getBounds(), undefined);
    assert.equal(next.overlay.isFocused(), false);
    next.panel.close();
    assert.equal(f.tui.compositeScrollToEndIndicator, covering);
  }
  f.tui.compositeScrollToEndIndicator = observed; // The foreign owner removes its wrapper.
  const recovered = f.open("recovered");
  assert.equal(f.tui.compositeScrollToEndIndicator, observed);
  f.paint();
  const { row, height } = recovered.overlay.getBounds();
  assert.equal(row + height, f.terminal.rows - 3);
  recovered.panel.close();
  assert.equal(f.tui.compositeScrollToEndIndicator, original);
});

test("a failing focus unsubscribe does not strand the dock's column slot", (t) => {
  const f = fixture(t);
  const add = f.tui.addInputListener.bind(f.tui);
  f.tui.addInputListener = (listener) => {
    const off = add(listener);
    return () => {
      off();
      throw new Error("retiring renderer");
    };
  };
  const before = dockRoom(f.tui);
  const member = joinDock(f.tui);
  member.measure(5);
  assert.equal(dockRoom(f.tui), before - 5);
  assert.throws(() => member.leave(), /retiring renderer/);
  assert.equal(dockRoom(f.tui), before);
  member.leave();
  assert.equal(f.count(), f.nativeCount);
});

test("the first key after a dock stack disappears reaches its editor", (t) => {
  const f = fixture(t);
  const bottom = f.open("bottom");
  f.tui.renderNow();
  const top = f.open("top", otherJoinery);
  assert.ok(top.overlay.isFocused());
  f.tui.renderNow();

  f.terminal.rows = 3;
  f.tui.renderNow();
  assert.equal(bottom.overlay.getBounds(), undefined);
  assert.equal(top.overlay.getBounds(), undefined);
  f.input("q");
  assert.deepEqual(f.keys, [["editor", "q"]]);
  assert.equal(f.tui.getFocusedComponent(), f.root);

  f.terminal.rows = 24;
  f.tui.renderNow();
  assert.ok(top.overlay.getBounds());
  assert.equal(
    f.tui.getFocusedComponent(),
    f.root,
    "a surrendered focus is not restored on reveal",
  );
});

test("the first Escape after a native dialog and its predecessor dock disappear reaches the editor", (t) => {
  const f = fixture(t);
  const dock = f.open("dock");
  const dialog = f.native({ visible: (_columns, rows) => rows >= 5 });
  f.tui.renderNow();
  assert.ok(dialog.isFocused());
  assert.ok(dock.overlay.getBounds());

  f.terminal.rows = 3;
  f.tui.renderNow();
  assert.equal(dialog.getBounds(), undefined);
  assert.equal(dock.overlay.getBounds(), undefined);
  f.input(escape);

  assert.deepEqual(f.keys, [["editor", escape]]);
  f.terminal.rows = 24;
  f.tui.renderNow();
  assert.ok(dock.overlay.getBounds(), "Escape did not close the invisible dock");
});

test("the first key after native visibility fallback skips a hidden upper dock", (t) => {
  const f = fixture(t);
  const bottom = f.open("bottom");
  f.tui.renderNow();
  const top = f.open("top", otherJoinery);
  const dialog = f.native({ visible: (_columns, rows) => rows >= 6 });
  assert.ok(dialog.isFocused());

  f.terminal.rows = 5;
  f.tui.renderNow();
  assert.ok(bottom.overlay.getBounds());
  assert.equal(top.overlay.getBounds(), undefined);
  assert.equal(dialog.getBounds(), undefined);
  f.input("x");
  assert.deepEqual(f.keys, [["bottom", "x"]]);
});

test("the visible native dialog keeps input, and Pi hands off to an unrelated capture when it disappears", (t) => {
  const f = fixture(t);
  const dock = f.open("dock");
  const dialog = f.native({ visible: (_columns, rows) => rows >= 3 });
  const other = f.native({ title: "other dialog" });
  dialog.focus();

  f.terminal.rows = 3;
  f.tui.renderNow();
  assert.ok(dialog.isFocused());
  assert.ok(dialog.getBounds());
  assert.equal(dock.overlay.getBounds(), undefined);
  f.input("x");
  assert.deepEqual(f.keys, [["native dialog", "x"]]);

  f.terminal.rows = 2;
  f.tui.renderNow();
  assert.equal(dialog.getBounds(), undefined);
  assert.ok(other.getBounds());
  f.input("y");
  assert.deepEqual(f.keys, [
    ["native dialog", "x"],
    ["other dialog", "y"],
  ]);
});

for (const [kind, openDialog] of [
  ["centered", (f) => f.centered("dialog").overlay],
  ["native", (f) => f.native({ title: "dialog" })],
]) {
  test(`Escape closes an explicitly refocused dock and returns the next key to its ${kind} dialog`, (t) => {
    const f = fixture(t);
    const dock = f.open("dock");
    const dialog = openDialog(f);
    assert.ok(dialog.isFocused());
    dock.panel.focus();
    assert.ok(dock.overlay.isFocused());

    f.input(escape);
    f.input("x");
    f.tui.renderNow();
    assert.equal(dock.overlay.getBounds(), undefined);
    assert.ok(dialog.getBounds());
    assert.deepEqual(f.keys, [["dialog", "x"]]);
  });
}

for (const removal of ["hide", "setHidden", "resize"]) {
  for (const kind of ["dock", "native control"]) {
    test(`${kind} hands off to the topmost remaining capture after predecessor ${removal}`, (t) => {
      const f = fixture(t);
      const predecessor = f.native({
        title: "opening dialog",
        row: 0,
        visible: (_columns, rows) => rows >= 5,
      });
      const capture = f.native({ title: "front capture", row: 1 });
      f.native({ title: "later capture", row: 0, col: 0 });
      capture.focus(); // Native visual priority is focus order, not mount order.
      predecessor.focus(); // Its own preFocus is the editor, not either remaining capture.
      const subject =
        kind === "dock"
          ? f.open("subject").overlay
          : f.native({
              title: "subject",
              nonCapturing: true,
              visible: (_columns, rows) => rows >= 4,
            });
      if (kind === "native control") subject.focus();
      f.native({ title: "passive popup", row: 2, col: 0, nonCapturing: true });
      assert.match(f.paint().join("\n"), /subject/u);
      f.input("v");
      assert.deepEqual(f.keys.splice(0), [["subject", "v"]]);

      if (removal === "resize") {
        f.terminal.rows = 3; // The first key, before repaint, must not go to either hidden pane.
        assert.equal(predecessor.getBounds(), undefined);
        assert.equal(subject.getBounds(), undefined);
      } else {
        if (removal === "hide") predecessor.hide();
        else predecessor.setHidden(true);
        assert.ok(subject.isFocused());
        if (kind === "dock") f.input(escape);
        else subject.hide();
      }
      f.input(enter);
      f.input("x");
      assert.match(f.paint().join("\n"), /front capture/u);
      assert.deepEqual(f.keys, [
        ["front capture", enter],
        ["front capture", "x"],
      ]);
      if (removal === "resize") {
        f.terminal.rows = 24;
        assert.match(f.paint().join("\n"), /subject/u);
        f.input("r");
        assert.deepEqual(f.keys.at(-1), ["front capture", "r"], "reveal is passive");
      } else assert.equal(subject.getBounds(), undefined);
    });
  }
}

test("closing a dock restores its still-visible opening pane before an unrelated capture", (t) => {
  const f = fixture(t);
  const pane = f.native({ title: "opening pane", nonCapturing: true });
  f.native({ title: "background capture", row: 1 });
  pane.focus();
  f.open("dock");
  f.paint();
  f.input(escape);
  f.input(enter);
  assert.deepEqual(f.keys, [["opening pane", enter]]);
});

for (const removePopup of [false, true]) {
  test(`closing an explicitly refocused dock with ${removePopup ? "removed" : "visible"} displaced popup`, (t) => {
    const f = fixture(t);
    const dock = f.open("dock");
    f.native({ title: "background capture", row: 1 });
    const popup = f.native({ title: "displaced popup", nonCapturing: true });
    popup.focus();
    dock.panel.focus();
    f.paint();
    f.input("v");
    if (removePopup) popup.hide();
    f.input(escape);
    f.input(enter);
    assert.deepEqual(f.keys, [
      ["dock", "v"],
      [removePopup ? "background capture" : "displaced popup", enter],
    ]);
  });
}

for (const returnToEditor of [true, false]) {
  test(`an explicitly focused dock restores ${returnToEditor ? "the editor" : "null focus"} despite a visible capture`, (t) => {
    const f = fixture(t);
    const dock = f.open("dock");
    const capture = f.native({ title: "background capture", row: 1 });
    const target = returnToEditor ? f.root : null;
    assert.ok(capture.isFocused());
    capture.unfocus({ target });
    f.input("p");
    assert.equal(f.tui.getFocusedComponent(), target);
    assert.deepEqual(f.keys.splice(0), returnToEditor ? [["editor", "p"]] : []);

    dock.panel.focus();
    f.input("v");
    f.input(escape);
    f.input("x");
    assert.equal(dock.overlay.getBounds(), undefined);
    assert.match(f.paint().join("\n"), /background capture/u);
    assert.deepEqual(f.keys.shift(), ["dock", "v"]);
    assert.deepEqual(f.keys, returnToEditor ? [["editor", "x"]] : []);
    assert.equal(f.tui.getFocusedComponent(), target);
  });
}

test("closing a dock does not restore a noncapturing dialog that explicitly unfocused", (t) => {
  const f = fixture(t);
  const dock = f.open("dock");
  const dockView = f.tui.getFocusedComponent();
  const dialog = f.native({ nonCapturing: true });
  dialog.focus();
  dock.panel.focus(); // This explicit handoff would normally return to the dialog.
  assert.ok(dock.overlay.isFocused());
  dialog.focus(); // A new focus interval ends that earlier handoff.
  assert.ok(dialog.isFocused());
  dialog.unfocus({ target: dockView });
  assert.ok(dock.overlay.isFocused());

  dock.panel.close();
  f.input("x");
  f.tui.renderNow();
  assert.ok(dialog.getBounds());
  assert.deepEqual(f.keys, [["editor", "x"]]);
});

for (const handoff of ["dock return", "popup yield", "popup yield after close"]) {
  test(`a nested dock preserves the displaced popup only on a normal return (${handoff})`, (t) => {
    const f = fixture(t);
    const lower = f.open("lower");
    const lowerView = f.tui.getFocusedComponent();
    f.paint();
    const popup = f.native({ title: "popup", nonCapturing: true });
    popup.focus();
    lower.panel.focus();
    const upper = f.open("upper", otherJoinery);
    assert.ok(upper.overlay.isFocused());
    if (handoff === "dock return") upper.panel.close();
    else {
      popup.focus();
      if (handoff === "popup yield after close") upper.panel.close();
      popup.unfocus({ target: lowerView });
    }
    assert.ok(lower.overlay.isFocused());
    lower.panel.close();
    f.input("x");
    assert.deepEqual(f.keys, [[handoff === "dock return" ? "popup" : "editor", "x"]]);
  });
}

for (const interruption of ["passive sibling", "cancelled dialog return"]) {
  test(`a popup yielding after a mouse click ends the earlier handoff (${interruption})`, (t) => {
    const f = fixture(t);
    const dock = f.open("dock");
    const dockView = f.tui.getFocusedComponent();
    const popup = f.tui.showOverlay(
      {
        render: () => ["Popup"],
        invalidate: noop,
        handleInput: (key) => f.keys.push(["popup", key]),
        handleMouse: ({ type }) => (type === "click" ? { handled: true, focus: true } : undefined),
      },
      { nonCapturing: true, width: 12, row: 0, col: 0 },
    );
    t.after(() => popup.hide());
    popup.focus();
    dock.panel.focus();
    assert.ok(dock.overlay.isFocused());
    if (interruption === "passive sibling") {
      f.native({ title: "passive", nonCapturing: true });
      assert.ok(dock.overlay.isFocused());
    } else {
      f.tui.setFocus({ render: () => ["Question"], invalidate: noop });
      f.paint();
      f.tui.setFocus(f.root);
      f.input("k");
      assert.deepEqual(f.keys.splice(0), [["editor", "k"]]);
    }
    f.paint();
    f.click(1, 0);
    assert.ok(popup.isFocused());
    popup.unfocus({ target: dockView });
    assert.ok(dock.overlay.isFocused());
    dock.panel.close();
    f.input("z");
    assert.deepEqual(f.keys, [["editor", "z"]]);
  });
}

test("closing a refocused dock with its displaced dialog already closed returns input to the editor", (t) => {
  const f = fixture(t);
  const dock = f.open("dock");
  const dialog = f.native();
  assert.ok(dialog.isFocused());
  dock.panel.focus();
  assert.ok(dock.overlay.isFocused());
  dialog.hide();

  dock.panel.close();
  f.input("x");
  assert.deepEqual(f.keys, [["editor", "x"]]);
});

test("two copies share one listener; deferred docks reveal passively and accept explicit focus", async (t) => {
  const f = fixture(t, 2);
  const bottom = f.open("bottom");
  const top = f.open("top", otherJoinery);
  const retired = f.open("retired", otherJoinery);
  retired.panel.close();
  top.panel.focus(); // Unavailable: must not enqueue a future focus request.
  assert.equal(f.count(), f.nativeCount + 1);
  f.terminal.rows = 24;
  f.tui.renderNow();
  await Promise.resolve();
  assert.ok(bottom.overlay.getBounds());
  assert.ok(top.overlay.getBounds());
  assert.equal(
    f.tui.getFocusedComponent(),
    f.root,
    "simultaneous reveal leaves the editor focused",
  );
  assert.equal(retired.overlay.getBounds(), undefined);

  f.terminal.rows = 2;
  f.tui.renderNow();
  const dialog = f.native();
  assert.ok(dialog.isFocused());
  f.terminal.rows = 24;
  f.tui.renderNow();
  await Promise.resolve();
  assert.ok(dialog.isFocused(), "visible native dialog keeps its focus");
  dialog.hide();
  assert.equal(f.tui.getFocusedComponent(), f.root, "revealed docks did not request focus");

  f.titleClick(top.overlay);
  assert.ok(top.overlay.isFocused());
  f.input("x");
  bottom.panel.focus();
  assert.ok(bottom.overlay.isFocused());
  f.input("y");
  assert.deepEqual(f.keys, [
    ["top", "x"],
    ["bottom", "y"],
  ]);
  bottom.panel.close();
  top.panel.close();
  retired.panel.focus();
  assert.equal(f.tui.getFocusedComponent(), f.root);
  assert.equal(f.count(), f.nativeCount, "last close detaches the listener");
});

test("back-to-back opens never give an invisible upper dock the first key", async (t) => {
  const f = fixture(t, 5);
  const lower = f.open("lower");
  assert.ok(lower.overlay.isFocused(), "the first dock has known room and focuses before paint");
  const upper = f.open("upper", otherJoinery);
  upper.panel.focus(); // Its predecessor has not painted; an explicit request cannot assume room.
  assert.ok(lower.overlay.isFocused());
  f.input("x");
  assert.doesNotMatch(f.paint().join("\n"), /upper/u);
  assert.equal(upper.overlay.getBounds(), undefined);
  assert.deepEqual(f.keys, [["lower", "x"]]);

  f.terminal.rows = 24;
  assert.match(f.paint().join("\n"), /upper body/u);
  await Promise.resolve();
  assert.ok(lower.overlay.isFocused(), "reveal does not request focus");
  f.input("y");
  upper.panel.focus();
  f.input("z");
  assert.deepEqual(f.keys, [
    ["lower", "x"],
    ["lower", "y"],
    ["upper", "z"],
  ]);
});

test("a provisionally visible dock cannot take focus from a dialog on first paint", async (t) => {
  const f = fixture(t);
  const lower = f.open("lower");
  const upper = f.open("upper");
  assert.ok(lower.overlay.isFocused());
  const dialog = f.native();
  assert.match(f.paint().join("\n"), /upper body/u);
  await Promise.resolve();
  assert.ok(dialog.isFocused());
  f.input("x");
  upper.panel.focus();
  f.input("y");
  assert.deepEqual(f.keys, [
    ["native dialog", "x"],
    ["upper", "y"],
  ]);
});

test("an upper dock with known room takes focus immediately", (t) => {
  const f = fixture(t);
  f.open("lower");
  f.paint();
  const upper = f.open("upper");
  assert.ok(upper.overlay.isFocused());
  assert.equal(upper.overlay.getBounds(), undefined, "the new dock has not needed to paint");
  f.input("x");
  assert.deepEqual(f.keys, [["upper", "x"]]);
});

test("widening the column cannot focus an upper dock before its predecessor reflows", (t) => {
  const f = fixture(t, 16);
  const lower = f.open("lower", joinery, f.tui, {
    width: 30,
    renderBody: (width, budget) => Array(width > 30 ? budget : 1).fill("Lower body"),
  });
  f.paint();
  assert.equal(lower.overlay.getBounds()?.height, 3);

  const upper = f.open("upper", otherJoinery, f.tui, { width: 56 });
  assert.equal(upper.overlay.isFocused(), false);
  upper.panel.focus();
  f.input("x"); // Before a paint can correct the reservation from the narrower column.
  assert.deepEqual(f.keys, [["lower", "x"]]);
  assert.doesNotMatch(f.paint().join("\n"), /upper/u);
  assert.equal(lower.overlay.getBounds()?.height, 15);
  assert.equal(upper.overlay.getBounds(), undefined);
});

test("a hidden predecessor's zero reservation does not let a new upper dock take input", (t) => {
  const f = fixture(t, 16);
  const lower = f.open("lower", joinery, f.tui, {
    renderBody: (_width, budget) => Array(budget).fill("Lower body"),
  });
  f.paint();
  f.terminal.rows = 2;
  f.paint();
  f.input("x");
  f.terminal.rows = 16;
  const upper = f.open("upper");
  lower.panel.focus(); // It too is waiting on a new frame, not its old visible state.
  f.input("y");
  assert.deepEqual(f.keys, [
    ["editor", "x"],
    ["editor", "y"],
  ]);
  assert.doesNotMatch(f.paint().join("\n"), /upper/u);
  assert.equal(upper.overlay.getBounds(), undefined);
  lower.panel.focus();
  f.input("z");
  assert.deepEqual(f.keys.at(-1), ["lower", "z"]);
});

function openUpper(t, f, kind) {
  if (kind === "factory") return f.open("upper");
  const member = joinDock(f.tui);
  const view = {
    invalidate: noop,
    handleInput: (key) => f.keys.push(["upper", key]),
    render() {
      member.measure(3);
      return member.paintBounds().room >= 3 ? ["upper", "upper body", "end"] : [];
    },
  };
  const layout = { width: 36, fitPainted: kind.startsWith("fitted") };
  const panel = kind.endsWith("capturing")
    ? mountOverlay(f.tui, view, stackedOverlayOptions(member, layout))
    : mountPassiveDock(
        f.tui,
        {
          ...view,
          set focused(value) {
            panel.onFocusChange(value);
          },
        },
        member,
        layout,
      );
  t.after(() => {
    panel.hide();
    member.leave();
  });
  return { panel, overlay: panel, member };
}

test("a height-only resize invalidates a passive dock's paint until the next frame", (t) => {
  const f = fixture(t);
  const { member } = openUpper(t, f, "natural passive");
  f.paint();
  assert.equal(member.isPainted(), true);
  let duringPaint;
  f.open("observer", joinery, f.tui, {
    renderBody() {
      duringPaint = member.isPainted();
      return ["Observer body"];
    },
  });
  f.terminal.rows--;
  assert.equal(member.isPainted(), false);
  f.tui.renderNow(true);
  assert.equal(duringPaint, false, "the new pass has not replaced the old overlay bounds yet");
  assert.equal(member.isPainted(), true);
});

function resizingColumn(t, kind) {
  const f = fixture(t, 16);
  f.open("lower", joinery, f.tui, {
    renderBody: (width, budget) => Array(width < 30 ? budget : 1).fill("Lower body"),
  });
  f.paint();
  const upper = openUpper(t, f, kind);
  assert.match(f.paint().join("\n"), /upper body/u);
  f.tui.setFocus(f.root);
  return { f, upper };
}

for (const [name, invalidate] of [
  ["requestRender(true)", (f) => f.tui.requestRender(true)],
  ["setLayoutRoot", (f) => f.tui.setLayoutRoot(new VStack([{ component: f.root }]))],
]) {
  for (const kind of ["natural passive", "natural capturing", "fitted capturing"]) {
    test(`a ${kind} dock keeps the first key after ${name} only at the painted size`, (t) => {
      const { f, upper } = resizingColumn(t, kind);
      upper.panel.focus();
      assert.ok(upper.overlay.isFocused());
      f.terminal.columns = 30;
      invalidate(f);
      f.input("x");
      assert.deepEqual(f.keys.splice(0), [["editor", "x"]]);
      assert.doesNotMatch(f.paint().join("\n"), /upper body/u);

      f.terminal.columns = 80;
      f.paint(); // Measure the shorter lower dock before Pi admits the upper one again.
      assert.match(f.paint().join("\n"), /upper body/u);
      upper.panel.focus();
      invalidate(f);
      f.input("v");
      assert.deepEqual(f.keys, [["upper", "v"]]);
    });
  }
}

for (const kind of ["factory", "fitted passive", "natural passive"]) {
  for (const timing of ["before", "after"]) {
    test(`a ${kind} dock requesting focus ${timing} resize cannot take a key from stale bounds`, (t) => {
      const { f, upper } = resizingColumn(t, kind);
      if (timing === "before") {
        upper.panel.focus();
        assert.ok(upper.overlay.isFocused());
      }
      f.terminal.columns = 30;
      if (timing === "after") {
        upper.panel.focus();
        assert.equal(upper.overlay.isFocused(), false);
      }
      f.input("x");
      assert.deepEqual(f.keys, [["editor", "x"]]);
      assert.doesNotMatch(f.paint().join("\n"), /upper body/u);
    });
  }

  test(`a ${kind} dock cannot take a key while a later-painted custom dock covers its frame`, (t) => {
    const f = fixture(t, 16);
    let rows = 3;
    const lower = joinDock(f.tui);
    const overlay = f.tui.showOverlay(
      {
        invalidate: noop,
        render() {
          lower.measure(rows);
          return Array(rows).fill("Lower custom dock");
        },
        handleInput: (key) => f.keys.push(["custom", key]),
      },
      stackedOverlayOptions(lower, { width: 36, nonCapturing: true }),
    );
    t.after(() => {
      overlay.hide();
      lower.leave();
    });
    f.paint();
    const upper = openUpper(t, f, kind);
    assert.match(f.paint().join("\n"), /upper body/u);
    overlay.focus(); // Pi paints the lower custom overlay last, over the fitted upper frame.
    rows = 8;
    assert.doesNotMatch(f.paint().join("\n"), /upper body/u);
    assert.equal(upper.overlay.getBounds()?.height, 3, "a nonempty render is not enough");
    upper.panel.focus();
    f.input("x");
    assert.deepEqual(f.keys, [["custom", "x"]]);

    assert.match(f.paint().join("\n"), /upper body/u);
    upper.panel.focus();
    f.input("y");
    assert.deepEqual(f.keys.at(-1), ["upper", "y"]);
  });
}

test("focus repair skips hidden foreign overlays but returns to a visible predecessor", (t) => {
  const f = fixture(t);
  f.open("bottom");
  f.tui.renderNow();
  const foreign = f.native({ visible: (_columns, rows) => rows >= 5 });
  const top = f.open("top", otherJoinery);
  f.tui.renderNow();
  assert.ok(top.overlay.isFocused());

  f.terminal.rows = 5;
  f.input("x"); // Before repaint: visibility must not rely on cached bounds.
  assert.ok(foreign.isFocused());
  assert.deepEqual(f.keys, [["native dialog", "x"]]);
  f.terminal.rows = 24;
  f.tui.renderNow();
  top.panel.focus();
  assert.ok(top.overlay.isFocused());

  f.terminal.rows = 3;
  f.input("y");
  assert.deepEqual(f.keys, [
    ["native dialog", "x"],
    ["editor", "y"],
  ]);
  assert.equal(f.tui.getFocusedComponent(), f.root);
});

for (const room of [1, 0]) {
  test(`a growing lower dock hides the upper dock on the first frame (free rows: ${room})`, async (t) => {
    const f = fixture(t, 8);
    let lowerBodyRows = 1;
    const lower = f.open("lower", joinery, f.tui, {
      renderBody: () => Array(lowerBodyRows).fill("lower body"),
    });
    f.paint();
    const upper = f.open("upper");
    assert.match(f.paint().join("\n"), /upper body/u);
    assert.ok(upper.overlay.isFocused());

    lowerBodyRows = f.terminal.rows - 1 - 2 - room; // One footer row, two Inlaid chrome rows.
    const firstFrame = f.paint();
    assert.doesNotMatch(firstFrame.join("\n"), /upper/u, "no upper title or body flashes");
    assert.equal(lower.overlay.getBounds()?.row, room);
    // Pi snapshots visibility before rendering the lower member. It may retain
    // a zero-height upper layout this frame, but that cannot intercept a hit.
    assert.equal(f.tui.renderedOverlayLayouts.filter(({ height }) => height > 0).length, 1);
    f.input("x");
    assert.deepEqual(f.keys, [["lower", "x"]]);

    lowerBodyRows = 1;
    f.paint(); // Pi can only admit the upper member after measuring the lower one.
    assert.match(f.paint().join("\n"), /upper body/u);
    await Promise.resolve();
    f.input("y");
    assert.deepEqual(f.keys, [
      ["lower", "x"],
      ["lower", "y"],
    ]);
  });
}

test("when the focused lower dock paints last, growth cannot clip the upper to its title", (t) => {
  const f = fixture(t, 8);
  let lowerBodyRows = 1;
  const lower = f.open("lower", joinery, f.tui, {
    renderBody: () => Array(lowerBodyRows).fill("lower body"),
  });
  f.paint();
  f.open("upper", joinery, f.tui, { renderBody: () => ["upper first", "upper second"] });
  lower.panel.focus(); // Pi now paints the lower member last, independent of stack order.
  assert.ok(lower.overlay.isFocused());
  const before = f.paint();
  assert.match(before.join("\n"), /upper second/u);

  lowerBodyRows = 4; // The grown lower dock leaves only row 0 above it.
  const firstFrame = f.paint();
  if (firstFrame.some((line) => line.includes("upper"))) {
    assert.deepEqual(
      firstFrame,
      before,
      "if the upper is still painted, keep the previous layout whole",
    );
  } else {
    assert.equal(f.tui.renderedOverlayLayouts.filter(({ height }) => height > 0).length, 1);
  }
  assert.doesNotMatch(f.paint().join("\n"), /upper/u);
  assert.equal(lower.overlay.getBounds()?.row, 1);
});

for (const closeUpper of [false, true]) {
  test(`a dock with no painted rows hands off to its ${closeUpper ? "native fallback" : "displaced dock"}`, async (t) => {
    const f = fixture(t, 8);
    const lower = f.open("lower", joinery, f.tui, { width: 8 });
    f.paint();
    assert.equal(lower.overlay.getBounds()?.height, 1);

    f.native({ title: "native fallback", row: 0, col: 0 });
    const upper = f.open("upper", joinery, f.tui, {
      width: 16,
      renderBody: () => Array(4).fill("upper body"),
    });
    assert.equal(upper.overlay.isFocused(), false, "the widened column has not painted yet");
    upper.overlay.focus(); // Seed Pi's native displacement chain for this handoff test.
    lower.panel.focus(); // Paints last, but now needs a full frame at the shared width.
    assert.ok(lower.overlay.isFocused());
    const firstFrame = f.paint().join("\n");
    assert.match(firstFrame, /upper body/u);
    assert.doesNotMatch(firstFrame, /lower/u);
    if (closeUpper) upper.panel.close(); // Lower still has no rows in the last paint.
    const recipient = closeUpper ? "native fallback" : "upper";
    f.input("a");
    assert.deepEqual(f.keys, [[recipient, "a"]]);

    assert.match(f.paint().join("\n"), closeUpper ? /lower/u : /lower body/u);
    await Promise.resolve();
    f.input("b");
    lower.panel.focus();
    f.input("c");
    assert.deepEqual(f.keys, [
      [recipient, "a"],
      [recipient, "b"],
      ["lower", "c"],
    ]);
  });
}

function occludeLowerDock(f) {
  const lower = f.open("lower", joinery, f.tui, { width: 8 });
  f.paint();
  const upper = f.open("upper", joinery, f.tui, {
    width: 16,
    renderBody: () => Array(4).fill("upper body"),
  });
  upper.overlay.focus(); // Seed native focus order independently of factory admission.
  lower.panel.focus();
  f.paint();
  assert.ok(lower.overlay.isFocused());
  assert.equal(lower.overlay.getBounds()?.height, 0, "Pi admits the dock but it paints no rows");
  return { lower, upper };
}

test("an SDK Editor click leaves the first key with the editor instead of restoring an unpainted dock", (t) => {
  const f = fixture(t, 8);
  const editor = new Editor(f.tui, { borderColor: (text) => text, selectList: {} });
  f.tui.setLayoutRoot(new VStack([{ component: editor, basis: "auto" }]));
  f.tui.setFocus(editor);
  const { lower, upper } = occludeLowerDock(f);

  f.click(1, 1); // Outside both docks, on the native editor's text row.
  assert.equal(f.tui.getFocusedComponent(), editor);
  f.input("q");
  assert.deepEqual(f.keys, []);
  assert.equal(editor.getText(), "q");

  upper.panel.close();
  f.paint();
  assert.equal(lower.overlay.getBounds()?.height, 1, "the compact lower dock is painted again");
  f.input("r");
  assert.equal(editor.getText(), "qr", "the dock reveals without retaking focus");
  assert.deepEqual(f.keys, []);
  lower.panel.focus();
  f.input("s");
  assert.deepEqual(f.keys, [["lower", "s"]]);
});

for (const inputWhileHidden of [true, false]) {
  test(`a dock that hides and reveals ${inputWhileHidden ? "stays passive after offscreen input" : "keeps its native restore without offscreen input"}`, (t) => {
    const f = fixture(t);
    const dock = f.open("dock");
    assert.ok(dock.overlay.isFocused());
    f.tui.setFocus(f.root);

    f.terminal.rows = 3;
    f.paint();
    assert.equal(dock.overlay.getBounds(), undefined);
    if (inputWhileHidden) {
      f.input("q");
      assert.deepEqual(f.keys.splice(0), [["editor", "q"]]);
    }

    f.terminal.rows = 24;
    f.paint();
    assert.ok(dock.overlay.getBounds());
    assert.equal(f.tui.getFocusedComponent(), f.root, "layout itself does not restore focus");
    f.input("r");
    assert.deepEqual(f.keys, [[inputWhileHidden ? "editor" : "dock", "r"]]);
  });
}

test("while a dialog has the keyboard but is not painted yet, keys are dropped", (t) => {
  const f = fixture(t, 8);
  const dock = f.open("dock");
  f.paint();
  assert(dock.overlay.getBounds()?.height);
  const dialog = {
    render: () => ["dialog"],
    invalidate: noop,
    handleInput: (data) => f.keys.push(["dialog", data]),
  };
  f.tui.setFocus(dialog); // In the editor's place, as Pi shows a confirm.
  f.input("k");
  assert.deepEqual(f.keys, []);
  f.paint();
  assert(!dock.overlay.getBounds()?.height, "the dock stepped aside");
  f.input("k");
  assert.deepEqual(f.keys, [["dialog", "k"]]);
});

for (const explicitTarget of [false, true]) {
  test(`after focus left the blocker, Pi ${explicitTarget ? "keeps its explicit restore target" : "does not restore to an invisible dock"}`, (t) => {
    const f = fixture(t, 8);
    const pane = (title) => ({
      render: () => [title],
      invalidate: noop,
      handleInput: (data) => f.keys.push([title, data]),
    });
    const blocker = pane("blocker");
    const target = pane("explicit target");
    f.tui.setLayoutRoot(new VStack([f.root, blocker, target].map((component) => ({ component }))));
    const { lower } = occludeLowerDock(f);
    f.tui.setFocus(blocker); // Not the opening editor: Pi blocks its automatic restore.
    // A dialog in the editor's place: the screen still shows the dock over it,
    // so the first key is dropped until a frame takes the dock away.
    f.input("a");
    assert.deepEqual(f.keys.splice(0), []);
    f.paint();
    f.input("b");
    assert.deepEqual(f.keys.splice(0), [["blocker", "b"]]);
    if (explicitTarget) lower.overlay.unfocus({ target });

    f.terminal.rows = 2;
    f.tui.setFocus(f.root); // Dock is hidden, so Pi doesn't update the blocker.
    f.terminal.rows = 8; // Before repaint, native visibility is back but the last paint was empty.
    assert.equal(f.tui.getFocusedComponent(), f.root);
    assert.ok(!lower.overlay.getBounds()?.height, "the last paint left the dock out");
    f.input("q");
    assert.deepEqual(f.keys, [[explicitTarget ? "explicit target" : "editor", "q"]]);
  });
}

for (const foreign of [false, true]) {
  test(`native focus restore still reaches a ${foreign ? "foreign zero-row overlay" : "visible dock"}`, (t) => {
    const f = fixture(t);
    const title = foreign ? "foreign" : "visible dock";
    if (foreign) {
      f.open("unrelated dock"); // Keep Joinery's listener installed for this control.
      f.tui.setFocus(f.root);
    }
    const overlay = foreign ? f.native({ title, lines: [] }) : f.open(title).overlay;
    f.paint();
    assert.equal(overlay.getBounds()?.height, foreign ? 0 : 3);
    assert.ok(overlay.isFocused());
    f.tui.setFocus(f.root);
    assert.equal(f.tui.getFocusedComponent(), f.root);

    f.input("q");
    assert.deepEqual(f.keys, [[title, "q"]]);
    assert.ok(overlay.isFocused());
  });
}

test("a foreign hidden restore stays native without Joinery probing its visibility", (t) => {
  const f = fixture(t);
  f.open("unrelated dock");
  f.tui.setFocus(f.root);
  let visible = true;
  let checks = 0;
  const overlay = f.native({
    title: "foreign",
    visible() {
      checks++;
      return visible;
    },
  });
  assert.ok(overlay.isFocused());
  f.tui.setFocus(f.root);
  // The native focus dispatcher runs after the listener chain.
  t.after(f.tui.addInputListener(() => assert.equal(checks, 0)));

  visible = false;
  checks = 0;
  f.input("q");
  assert.deepEqual(f.keys.splice(0), [["editor", "q"]]);

  visible = true;
  checks = 0;
  f.input("r");
  assert.deepEqual(f.keys, [["foreign", "r"]]);
});

for (const [kind, width] of [
  ["compact", 8],
  ["framed", 16],
]) {
  test(`clicking a ${kind} dock's painted title focuses it in both label placements, never over a dialog`, (t) => {
    const f = fixture(t, 8);
    const compact = kind === "compact";
    const title = "Title";
    let bodyCalls = 0;
    const dock = f.open(title, joinery, f.tui, {
      width,
      renderBody() {
        bodyCalls++;
        return ["body"];
      },
    });
    const dialog = f.native();

    function clickTitle(placement) {
      applyPanelAppearance({ borderLabels: placement === "inlaid" });
      f.tui.setFocus(f.root);
      const frame = f.paint();
      const box = dock.overlay.getBounds();
      assert.equal(box?.width, width);
      const y = frame.findIndex((line) => line.includes(title));
      assert.equal(y, box.row + Number(!compact && placement === "inset"));
      const x = visibleWidth(frame[y].slice(0, frame[y].indexOf(title)));
      if (compact) {
        assert.equal(box.height, 1);
        assert.equal(sliceByColumn(frame[y], box.col, width).trim(), title);
        assert.equal(bodyCalls, 0);
      } else if (placement === "inset") {
        f.click(x, box.row); // The bare border above the title must not take focus.
        assert.equal(dock.overlay.isFocused(), false);
      }
      // A dialog keeps the keyboard: the title click neither takes it nor acts.
      dialog.focus();
      f.click(x, y);
      f.input("d");
      assert.deepEqual(f.keys.splice(0), [["native dialog", "d"]], `${kind} ${placement} dialog`);
      f.tui.setFocus(f.root);
      f.click(x, y);
      f.input("x");
      assert.deepEqual(f.keys.splice(0), [[title, "x"]], `${kind} ${placement} title`);
      return [x, y];
    }

    clickTitle("inlaid");
    const insetTitle = clickTitle("inset");
    if (compact) {
      dialog.focus();
      // Drop below Inset's row minimum while the old title cell is still on screen.
      f.terminal.rows = 7;
      assert.doesNotMatch(f.paint().join("\n"), /Title/u);
      f.click(...insetTitle);
      f.input("h");
      assert.deepEqual(f.keys.splice(0), [["native dialog", "h"]]);
      f.terminal.rows = 8;
    }
    clickTitle("inlaid");
  });
}

test("a renderer change during passive mount rolls back only that overlay", (t) => {
  const old = fixture(t);
  const current = fixture(t);
  let renderer = old.tui;
  const ref = Object.create(old.tui, {
    valueOf: { value: () => renderer },
    showOverlay: {
      value: (...args) => {
        const handle = old.tui.showOverlay(...args);
        renderer = current.tui;
        return handle;
      },
    },
  });
  const member = joinDock(ref);
  const view = { render: () => ["pin"], invalidate: noop };
  assert.throws(() => mountPassiveDock(ref, view, member, { width: 30 }), /renderer changed/i);
  member.leave();
  for (const f of [old, current]) {
    assert.equal(f.count(), f.nativeCount);
    assert.equal(f.tui.hasOverlayEntries, false);
    assert.equal(f.tui.getFocusedComponent(), f.root);
  }
});

test("cleanup through a stable reference remains on the mounted renderer", (t) => {
  const old = fixture(t);
  const current = fixture(t);
  let renderer = old.tui;
  const ref = new Proxy(
    {},
    {
      get(_target, key) {
        const value = Reflect.get(renderer, key);
        return typeof value === "function" ? value.bind(renderer) : value;
      },
    },
  );
  const lower = old.open("old renderer", joinery, ref);
  assert.ok(lower.overlay.isFocused());
  assert.equal(old.count(), old.nativeCount + 1);

  renderer = current.tui;
  const upper = current.open("new renderer", otherJoinery, ref);
  assert.ok(upper.overlay.isFocused());
  lower.panel.focus();
  lower.panel.close();
  assert.ok(upper.overlay.isFocused(), "retiring old state did not affect the new renderer");
  assert.equal(old.count(), old.nativeCount);
  assert.equal(current.count(), current.nativeCount + 1);
});
