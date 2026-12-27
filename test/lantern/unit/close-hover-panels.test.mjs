import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { createJiti } from "jiti";
import { TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { joinDock, stackedOverlayOptions } from "../../../packages/joinery/controls.ts";
import { costBill } from "../../support/cost-bill.mjs";
import { standaloneStatsHost } from "../../support/stats-view.mjs";

// Source-loaded views: no generated runtime, sessions, providers or approval IO.
const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
const { ContextView } = await jiti.import("../../../packages/lantern/context-view.ts");
const { StatsView } = await jiti.import("../../../packages/lantern/stats-view.ts");
const { createMonitorPanels } = await jiti.import("../../../packages/lantern/monitor-panels.ts");
const theme = {
  fg: (tone, text) => `\x1b[${tone === "accent" ? 36 : tone === "muted" ? 90 : 37}m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
  bg: (_tone, text) => `\x1b[44m${text}\x1b[0m`,
};
const hasCloseAccent = (line) => line.includes("\x1b[36m✕") || line.includes("\x1b[36m\x1b[1m✕");
const contextSnapshot = () => ({
  usage: { tokens: 100, contextWindow: 1000, percent: 10 },
  categories: [{ id: "system", label: "System", rawTokens: 100, tokens: 100, count: 1 }],
  items: [
    {
      id: "system:1",
      category: "system",
      label: "Instructions",
      kind: "system",
      rawTokens: 100,
      tokens: 100,
      count: 1,
      rawState: "estimate",
    },
  ],
  allocation: "proportional",
  attribution: "complete",
  replay: "selected",
  rawTokens: 100,
  note: "Estimates only",
});

/** Stands in for Pi's editor. */
const editorRoot = () => ({
  render: () => [],
  invalidate() {},
  handleInput() {},
  getText: () => "",
  setText() {},
});
/** A dialog Pi shows in the editor's place. */
const dialogRoot = () => ({ render: () => ["Allow?"], invalidate() {}, handleInput() {} });

function mount(kind, { supported = true, owner = false } = {}) {
  let renders = 0,
    closes = 0;
  let view,
    panels,
    width = 80,
    height = 0,
    available = 30,
    unavailable = false;
  const data = contextSnapshot();
  const events = new EventEmitter();
  const listeners = new EventEmitter();
  const overlays = [];
  const editor = editorRoot();
  let focused = editor;
  const tui = {
    mode: "fullscreen",
    terminal: { rows: 40, columns: 100 },
    overlayStack: overlays,
    getFocusedComponent: () => focused,
    requestRender() {
      renders++;
    },
    // Match the optional native adapter seam; normalized events are routed to
    // the local component by the host, not parsed or swallowed by the tracker.
    ...(supported
      ? {
          handleViewportInput(event) {
            return view.handleMouse({ width, height, ...event });
          },
        }
      : {}),
    showOverlay(component, options) {
      view = component;
      const entry = { component, options, hidden: false };
      overlays.push(entry);
      return {
        hide() {
          entry.hidden = true;
        },
        isFocused: () => false,
        isHidden: () => entry.hidden,
        focus() {},
      };
    },
  };
  const original = tui.handleViewportInput;
  const options = {
    tui,
    theme,
    close: () => {
      closes++;
    },
    requestRender: () => tui.requestRender(),
  };
  if (kind === "Context" && !owner)
    view = new ContextView({
      ...options,
      snapshot: () => {
        if (unavailable) throw Error("unavailable");
        return data;
      },
      availableRows: () => available,
    });
  else if (kind === "Stats")
    view = new StatsView({
      ...options,
      ...standaloneStatsHost(tui),
      snapshot: () => ({ health: "idle", models: [], tools: [], recentErrors: [] }),
    });
  else {
    const on = (emitter) => (name, fn) => {
      emitter.on(name, fn);
      return () => emitter.off(name, fn);
    };
    panels = createMonitorPanels({
      pi: { events: { on: on(events) }, on: on(listeners) },
      ctx: { hasUI: true, ui: {} },
      tui,
      theme,
      usage: () => costBill([]),
      contextSnapshot: () => data,
      compaction: () => undefined,
      isCurrent: () => true,
    });
    if (kind === "Context") panels.toggleContext();
    else panels.toggleCost();
  }
  return {
    view,
    tui,
    original,
    events,
    /** A dialog takes the editor's place and the keyboard, or gives them back. */
    dialog(open) {
      focused = open ? dialogRoot() : editor;
    },
    overlays,
    get renders() {
      return renders;
    },
    get actions() {
      return { closes };
    },
    get panels() {
      return panels;
    },
    set available(value) {
      available = value;
    },
    set unavailable(value) {
      unavailable = value;
    },
    paint(columns = width) {
      width = columns;
      const lines = view.render(width);
      height = lines.length;
      return lines;
    },
    move(x = width - 4, y = 0, extra = {}) {
      const event = { type: "move", button: "none", x, y, ...extra };
      return supported
        ? tui.handleViewportInput(event)
        : view.handleMouse({ width, height, ...event });
    },
    dispose() {
      if (panels) panels.dispose();
      else view.dispose();
    },
  };
}

for (const [kind, tab] of [
  ["Context", "System"],
  ["Stats", "Models"],
])
  test(`${kind}: a click rejected during a dialog cannot start a repeat on a tab`, (t) => {
    const h = mount(kind, { owner: true });
    t.after(() => h.dispose());
    const before = h.paint();
    const y = before.findIndex((row) => plain(row).includes(tab));
    assert(y >= 0, before.map(plain).join("\n"));
    const x = plain(before[y]).indexOf(tab);
    const click = (clickCount) => {
      for (const type of ["press", "release", "click"])
        h.tui.handleViewportInput({ type, x, y, button: "left", clickCount });
    };
    h.dialog(true);
    click(1);
    h.dialog(false);
    assert.deepEqual(h.paint(), before);
    click(2);
    assert.deepEqual(h.paint(), before, "no tab was available on the first press");
    click(1);
    assert.notDeepEqual(h.paint(), before, "a fresh click selects the tab");
  });

for (const kind of ["Context", "Stats", "Cost"]) {
  test(`${kind}: close hover changes only chrome, coalesces moves and clears within-panel leave`, (t) => {
    const h = mount(kind);
    t.after(() => h.dispose());
    const normal = h.paint();
    assert.match(plain(normal[0]), /✕/);
    const actions = h.actions;
    const before = h.renders;
    assert.equal(h.move(), undefined, "hover never captures or requests focus");
    assert.equal(h.renders, before + 1);
    const hovered = h.paint();
    assert.notEqual(hovered[0], normal[0]);
    assert.deepEqual(hovered.map(plain), normal.map(plain));
    assert.deepEqual(hovered.slice(1), normal.slice(1));
    for (const x of [75, 77, 78, 79]) {
      h.move();
      const entered = h.renders;
      assert.equal(h.move(x), undefined);
      assert.equal(h.renders, entered + 1, `adjacent tail column ${x} never holds the hover`);
    }
    assert.equal(h.move(), undefined);
    const back = h.renders;
    assert.equal(h.move(), undefined);
    assert.equal(h.renders, back, "same-cell motion is not another repaint");
    assert.equal(h.move(74), undefined);
    assert.equal(h.renders, back + 1);
    assert.deepEqual(h.paint(), normal);
    h.move(74);
    assert.equal(h.renders, back + 1);
    assert.deepEqual(h.actions, actions);
    assert.equal(h.tui.handleViewportInput, h.original, "leave retires the optional observer");
  });

  test(`${kind}: resize, invalidation, empty paint and teardown retire hover`, (t) => {
    const h = mount(kind);
    t.after(() => h.dispose());
    h.paint();
    h.move();
    const resized = h.paint(79);
    assert.deepEqual(h.paint(79), resized);
    h.move(75);
    h.view.invalidate();
    assert.equal(h.tui.handleViewportInput, h.original);
    const normal = h.paint(79);
    h.move(75);
    assert.notEqual(h.paint()[0], normal[0]);
    h.paint(0);
    assert.equal(h.tui.handleViewportInput, h.original);
    h.paint(79);
    h.move(75);
    h.dispose();
    assert.equal(h.tui.handleViewportInput, h.original);
    assert.deepEqual(h.actions, { closes: 0 });
  });

  test(`${kind}: unsupported host keeps original bytes and actions`, (t) => {
    const h = mount(kind, { supported: false });
    t.after(() => h.dispose());
    const normal = h.paint();
    const before = h.renders;
    h.move();
    assert.deepEqual(h.paint(), normal);
    assert.equal(h.renders, before);
    assert.deepEqual(h.actions, { closes: 0 });
  });
}

test("Context: readonly width/height/unavailable fallbacks have no hover geometry", (t) => {
  const h = mount("Context");
  t.after(() => h.dispose());
  for (const fallback of ["width", "height", "unavailable"]) {
    h.available = 30;
    h.unavailable = false;
    h.paint(80);
    h.move();
    if (fallback === "height") h.available = 3;
    if (fallback === "unavailable") h.unavailable = true;
    const lines = h.paint(fallback === "width" ? 27 : 80);
    assert.doesNotMatch(plain(lines[0]), /✕/);
    assert.equal(h.tui.handleViewportInput, h.original);
    const before = h.renders;
    h.move();
    assert.equal(h.renders, before);
    for (const key of ["\x1b[B", "\t", "\r", "n"]) h.view.handleInput(key);
    assert.equal(h.view.detail, undefined);
    assert.equal(h.view.selected, undefined);
    assert.equal(h.view.showingNote, false, "the one-line fallback cannot activate unseen content");
    assert.deepEqual(h.paint(), lines);
  }
});

test("Stats and Cost: narrow rules are inert, while compact/untitled visible closes hover", (t) => {
  for (const kind of ["Stats", "Cost"]) {
    const h = mount(kind);
    t.after(() => h.dispose());
    h.paint(8);
    const before = h.renders;
    h.move(3);
    assert.equal(h.renders, before);
    if (kind === "Stats") h.tui.terminal.rows = 4;
    const normal = h.paint(9);
    assert.match(plain(normal[0]), /✕/);
    h.move(5);
    assert.notEqual(h.paint()[0], normal[0]);
    if (kind === "Stats") {
      h.tui.terminal.rows = 3;
      assert.deepEqual(h.paint(), []);
      assert.equal(h.tui.handleViewportInput, h.original);
    }
  }
});

for (const kind of ["Context", "Cost"]) {
  test(`${kind}: a pinned view that steps aside for a dialog returns without stale hover`, (t) => {
    const h = mount(kind, { owner: true });
    t.after(() => h.dispose());
    const normal = h.paint();
    h.move();
    h.dialog(true);
    assert.equal(h.overlays[0].options.visible(), false, "the pin steps aside");
    assert.equal(h.tui.handleViewportInput, h.original);
    h.dialog(false);
    assert.equal(h.overlays[0].options.visible(), true);
    assert.equal(h.overlays.length, 1, "the same mount returns");
    assert.deepEqual(h.paint(), normal);
    h.move();
    assert.notEqual(h.paint()[0], normal[0]);
  });

  test(`${kind}: stack offscreen geometry retires the leave observer`, (t) => {
    const h = mount(kind, { owner: true });
    t.after(() => h.dispose());
    const normal = h.paint();
    h.move();
    h.tui.terminal.rows = 1;
    assert.equal(h.overlays[0].options.visible(), false);
    assert.equal(h.tui.handleViewportInput, h.original);
    h.tui.terminal.rows = 40;
    assert.equal(h.overlays[0].options.visible(), true);
    assert.deepEqual(h.paint(), normal);
  });
}

for (const kind of ["Context", "Stats", "Cost"]) {
  test(`${kind}: only an explicit close click closes and disposes the observer`, (t) => {
    const h = mount(kind);
    t.after(() => h.dispose());
    h.paint();
    h.move();
    h.tui.handleViewportInput({ type: "click", button: "left", x: 76, y: 0 });
    assert.equal(h.tui.handleViewportInput, h.original);
    assert.deepEqual(h.actions, { closes: kind === "Cost" ? 0 : 1 });
    if (kind === "Cost") {
      assert.equal(h.overlays[0].hidden, true);
      h.panels.toggleCost();
      const normal = h.paint();
      h.move();
      assert.notEqual(h.paint()[0], normal[0], "a new pin gets a fresh tracker");
    }
  });
}

// Real pinned SDK compositor and native input, with source-loaded extension
// owners. No terminal starts, provider calls, approval choices or session files.
function nativeFixture(t, kind, { below = false, scheduler = false } = {}) {
  const terminal = { columns: 100, rows: 40, write() {}, hideCursor() {} };
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  let requests = 0,
    frames = 0,
    closeCount = 0,
    bodyActions = 0;
  let panels, view;
  const mouseDispatches = [];
  const showOverlay = tui.showOverlay.bind(tui);
  tui.showOverlay = (component, options) => {
    const handle = showOverlay(component, options);
    if (kind === "Cost") {
      const hide = handle.hide.bind(handle);
      handle.hide = () => {
        if (component === view) closeCount++;
        return hide();
      };
    }
    return handle;
  };
  const requestRender = tui.requestRender.bind(tui);
  const immediateRender = tui.requestImmediateRender.bind(tui);
  const doRender = tui.doRender.bind(tui);
  tui.requestRender = (...args) => {
    requests++;
    if (scheduler) requestRender(...args);
  };
  tui.requestImmediateRender = (...args) => {
    if (scheduler) immediateRender(...args);
  };
  tui.doRender = () => {
    frames++;
    return doRender();
  };
  const editor = { ...editorRoot(), render: () => Array(50).fill("Transcript") };
  tui.setLayoutRoot(editor);
  tui.setFocus(editor);
  const events = new EventEmitter(),
    listeners = new EventEmitter();
  const on = (emitter) => (name, fn) => {
    emitter.on(name, fn);
    return () => emitter.off(name, fn);
  };
  const pi = {
    events: { on: on(events), emit: events.emit.bind(events) },
    on: on(listeners),
    registerCommand() {},
    appendEntry() {
      assert.fail("no approval choice may be recorded");
    },
  };
  const ctx = {
    mode: "tui",
    hasUI: true,
    sessionManager: { getSessionId: () => "close-hover-native", getBranch: () => [] },
    ui: {
      theme,
      setStatus() {},
      onTerminalInput: (listener) => tui.addInputListener(listener),
      setWidget(_key, factory) {
        factory?.(tui, theme);
      },
      notify() {},
    },
  };
  let lowerHeight = 3;
  const lower = below ? joinDock(tui) : undefined;
  lower?.measure(lowerHeight);
  const lowerHandle =
    lower &&
    tui.showOverlay(
      {
        render() {
          lower.measure(lowerHeight);
          return Array.from({ length: lowerHeight }, () => "Lower pinned panel");
        },
        invalidate() {},
      },
      stackedOverlayOptions(lower, { width: 1, nonCapturing: true }),
    );
  let data = contextSnapshot();
  data.items = ["system", "messages", "tools"].map((category) => ({
    ...data.items[0],
    id: `${category}:1`,
    category,
    label: `${category} item`,
  }));
  data.categories = data.items.map((item) => ({ ...item, id: item.category }));
  const usageRows = [
    { key: "provider/model-a", input: 10, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.1 },
  ];
  const stats = { health: "idle", models: [], tools: [], recentErrors: [] };
  if (kind === "Stats") {
    const place = joinDock(tui);
    view = new StatsView({
      tui,
      theme,
      place,
      isFocused: () => view.focused,
      snapshot: () => stats,
      close() {},
    });
    const handle = tui.showOverlay(
      view,
      stackedOverlayOptions(place, {
        width: 80,
        fitPainted: true,
        nonCapturing: true,
        onMove: () => view.resetPointer(),
        onHide: () => view.resetPointer(),
      }),
    );
    t.after(() => {
      handle.hide();
      place.leave();
    });
  } else {
    panels = createMonitorPanels({
      pi,
      ctx,
      tui,
      theme,
      usage: () => costBill(usageRows),
      contextSnapshot: () => data,
      compaction: () => undefined,
      isCurrent: () => true,
    });
    if (kind === "Cost") panels.toggleCost();
    else panels.inspectContext(true);
    view = tui.overlayStack.at(-1).component;
  }
  const entry = tui.overlayStack.at(-1);
  // Count actual owner callbacks, not dispose calls: Context owners may
  // dispose again during close; Cost has no view.dispose or close callback.
  if (kind !== "Cost") {
    const close = view.options.close;
    view.options.close = (...args) => {
      closeCount++;
      return close(...args);
    };
  }
  const bodyMethod = { Context: "open", Stats: "select" }[kind];
  if (bodyMethod) {
    const action = view[bodyMethod].bind(view);
    view[bodyMethod] = (...args) => {
      bodyActions++;
      return action(...args);
    };
  }
  const handleMouse = view.handleMouse;
  view.handleMouse = function (event) {
    const result = handleMouse.call(this, event);
    mouseDispatches.push({ view: this, event: { ...event }, result });
    return result;
  };
  let painted = { width: 0, height: 0 };
  const render = view.render.bind(view);
  view.render = (width) => {
    const lines = render(width);
    painted = { width, height: lines.length };
    return lines;
  };
  tui.beforeTerminalStart();
  t.after(() => {
    tui.stopped = true;
    tui.cancelRenderTimer();
    if (panels) panels.dispose();
    else view.dispose();
    lowerHandle?.hide();
    lower?.leave();
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
  });
  const paint = () => {
    tui.doRender();
    return tui.getScreenLines();
  };
  const header = () => {
    const screen = paint();
    const title = kind === "Cost" ? "Usage" : kind;
    const y = screen.findIndex((line) => plain(line).includes(`─ ${title} `));
    assert(y >= 0, `missing ${kind} header`);
    const text = plain(screen[y]);
    const index = text.lastIndexOf("✕");
    assert(index >= 0, `missing ${kind} close`);
    return { y, x: visibleWidth(text.slice(0, index)), raw: screen[y], ...painted };
  };
  const hover = () => {
    const at = header();
    tui.handleTerminalInput(`\x1b[<35;${at.x + 1};${at.y + 1}M`);
    assert.ok(hasCloseAccent(header().raw), `${kind} native hover`);
    return at;
  };
  return {
    tui,
    view,
    entry,
    usageRows,
    stats,
    /** A dialog takes the editor's place and the keyboard, and Pi paints it;
     * or Pi puts the editor back. */
    dialog(open) {
      tui.setFocus(open ? dialogRoot() : editor);
      if (open) paint();
    },
    mouseDispatches,
    get actions() {
      return { closes: closeCount, bodyActions };
    },
    get requests() {
      return requests;
    },
    get frames() {
      return frames;
    },
    get snapshot() {
      return data;
    },
    set snapshot(value) {
      data = value;
    },
    input(key) {
      tui.handleTerminalInput(key);
    },
    pointer(type, x, y) {
      tui.handleTerminalInput(`\x1b[<0;${x + 1};${y + 1}${type === "release" ? "m" : "M"}`);
    },
    drag(x, y) {
      tui.handleTerminalInput(`\x1b[<32;${x + 1};${y + 1}M`);
    },
    motion(x, y) {
      tui.handleTerminalInput(`\x1b[<35;${x + 1};${y + 1}M`);
    },
    get closes() {
      return closeCount;
    },
    closed() {
      return kind === "Stats"
        ? closeCount > 0
        : !tui.overlayStack.some((entry) => entry.component === view);
    },
    header,
    hover,
    paint,
    events,
    growBelow() {
      lowerHeight = 6;
      lower.measure(lowerHeight);
    },
    removeBelow() {
      lowerHandle.hide();
      lower.leave();
    },
  };
}

const KEYS = { Up: "\x1b[A", Down: "\x1b[B", Tab: "\t", Enter: "\r" };

async function focusedContext(t) {
  const h = nativeFixture(t, "Context", { below: true });
  h.paint();
  await Promise.resolve(); // The unmeasured lower dock delayed the initial focus request.
  assert.equal(h.tui.getFocusedComponent(), h.view);
  return h;
}

for (const change of ["growBelow", "removeBelow"]) {
  for (const key of Object.keys(KEYS)) {
    test(`native Context: ${change} preserves first ${key} without hover or intermediate paint`, async (t) => {
      const h = await focusedContext(t);
      if (key === "Up") {
        h.input(KEYS.Down);
        h.paint();
      }
      const cursor = h.view.cursor;
      const item = h.view.rows[cursor];
      h[change]();
      h.input(KEYS[key]);
      if (key === "Up") assert.equal(h.view.cursor, cursor - 1);
      if (key === "Down") assert.equal(h.view.cursor, cursor + 1);
      if (key === "Tab") assert.equal(h.view.selected, "system");
      if (key === "Enter") assert.equal(h.view.detail?.id, item.id);
      const screen = h.paint().map(plain).join("\n");
      if (key === "Enter") assert.match(screen, new RegExp(`Source ${item.label}`));
      else assert.equal(h.view.navigationReady, true, "active frame commits the keyboard layout");
    });
  }
}

for (const kind of ["Context", "Cost"]) {
  for (const change of ["growBelow", "removeBelow", "hide"]) {
    for (const target of kind === "Cost" ? ["close"] : ["row", "close"]) {
      test(`native ${kind}: ${change} rejects stale ${target} click before repaint`, (t) => {
        const h = nativeFixture(t, kind, { below: true });
        const at = h.header();
        const x = target === "close" ? at.x : h.entry.bounds.col + 5;
        const y = at.y + (target === "close" ? 0 : 3);
        if (change === "hide") {
          h.tui.terminal.rows = 1;
          assert.equal(h.entry.options.visible(), false);
        } else h[change]();
        h.pointer("press", x, y);
        h.pointer("release", x, y);
        assert(h.tui.overlayStack.includes(h.entry), "stale close never removes the panel");
        if (kind === "Context") assert.equal(h.view.detail, undefined);
      });
    }
  }

  test(`native ${kind}: a dialog interrupts close before its first paint`, (t) => {
    const h = nativeFixture(t, kind);
    const at = h.header();
    h.pointer("press", at.x, at.y);
    const dialog = dialogRoot();
    h.tui.setFocus(dialog); // Pi can deliver the release against the last painted frame.
    h.pointer("release", at.x, at.y);
    assert.equal(h.closed(), false, "the interrupted release keeps the pin");
    assert.equal(h.tui.getFocusedComponent(), dialog);
    h.paint();
    h.dialog(false);
    const fresh = h.header();
    h.pointer("press", fresh.x, fresh.y);
    h.pointer("release", fresh.x, fresh.y);
    assert.equal(h.closed(), true, "a fresh click closes the returning pin");
  });

  test(`native ${kind}: a press during dialog startup cannot select the old close control`, (t) => {
    const h = nativeFixture(t, kind);
    const at = h.header();
    h.tui.setFocus(dialogRoot());
    h.pointer("press", at.x, at.y);
    h.drag(at.x - 7, at.y);
    h.pointer("release", at.x - 7, at.y);
    assert.equal(h.tui.hasActiveSelection(), false);
    assert.equal(h.closed(), false);
  });

  test(`native ${kind}: pending close press cannot activate after hide and repaint`, (t) => {
    const h = nativeFixture(t, kind, { below: true });
    const at = h.header();
    h.pointer("press", at.x, at.y);
    h.dialog(true);
    h.dialog(false);
    h.paint();
    h.pointer("release", at.x, at.y);
    assert(h.tui.overlayStack.some((entry) => entry.component === h.view));
    const fresh = h.header();
    h.pointer("press", fresh.x, fresh.y);
    h.pointer("release", fresh.x, fresh.y);
    assert(
      !h.tui.overlayStack.some((entry) => entry.component === h.view),
      "fresh click still closes",
    );
  });
}

for (const kind of ["Context", "Stats", "Cost"]) {
  test(`native ${kind}: tail press claims without closing; an adjacent tail release cancels`, (t) => {
    const h = nativeFixture(t, kind);
    const at = h.header();
    h.pointer("press", at.x, at.y);
    assert.equal(h.closed(), false, "a claimed press never closes by itself");
    h.pointer("release", at.x + 2, at.y);
    assert.equal(h.closed(), false, "a release outside the ✕ cell cancels, never closes");
    if (kind === "Stats") assert.equal(h.closes, 0);
    h.pointer("press", at.x, at.y);
    h.pointer("release", at.x, at.y);
    assert.equal(h.closed(), true, "a fresh same-cell gesture still closes exactly once");
    if (kind === "Stats") assert.equal(h.closes, 1);
  });

  test(`native ${kind}: same-cell motion keeps the claimed press closable`, (t) => {
    const h = nativeFixture(t, kind);
    const at = h.header();
    h.pointer("press", at.x, at.y);
    h.motion(at.x, at.y);
    h.pointer("release", at.x, at.y);
    assert.equal(h.closed(), true, "stationary within-cell motion preserves the gesture");
    if (kind === "Stats") assert.equal(h.closes, 1);
  });

  test(`native ${kind}: the captured view consumes the synthetic click after its closing release`, (t) => {
    const h = nativeFixture(t, kind);
    const at = h.header();
    h.pointer("press", at.x, at.y);
    assert.deepEqual(h.actions, { closes: 0, bodyActions: 0 });
    h.pointer("release", at.x, at.y);
    assert.equal(h.closed(), true, "the same-cell release closes");
    assert.deepEqual(
      h.mouseDispatches.map(({ event }) => [event.type, event.button]),
      [
        ["press", "left"],
        ["release", "left"],
        ["click", "left"],
      ],
      "the SDK really delivers a synthetic click, even after the close callback",
    );
    for (const dispatch of h.mouseDispatches) {
      assert.equal(dispatch.view, h.view, "dispatch stays with the original captured view");
      assert.equal(dispatch.event.y, 0);
      assert.equal(dispatch.result?.handled, true, `${dispatch.event.type} is consumed`);
    }
    assert.equal(h.mouseDispatches[2].event.clickCount, 1);
    // This asserts consumption at the component boundary, not which internal
    // guard consumed it. Shared-control consumption has its own unit oracles.
    assert.deepEqual(h.actions, { closes: 1, bodyActions: 0 });
  });

  test(`native ${kind}: raw drag outside the tail spends the claimed press; returning cannot revive it`, (t) => {
    const h = nativeFixture(t, kind);
    const at = h.header();
    h.pointer("press", at.x, at.y);
    h.drag(at.x - 6, at.y + 2);
    h.drag(at.x, at.y);
    h.pointer("release", at.x, at.y);
    assert.equal(h.closed(), false, "a gesture that left the tail cannot close on return");
    if (kind === "Stats") assert.equal(h.closes, 0);
  });

  test(`native ${kind}: ordinary body movement never closes`, (t) => {
    const h = nativeFixture(t, kind);
    const at = h.header();
    for (const [x, y] of [
      [3, at.y + 2],
      [10, at.y],
      [20, at.y + 1],
      [40, at.y],
    ])
      h.motion(x, y);
    assert.equal(h.closed(), false, "body motion is never a close gesture");
    if (kind === "Stats") assert.equal(h.closes, 0);
  });
}

test("native Context: pointer cleanup preserves true snapshot and data-epoch activation guards", async (t) => {
  const h = await focusedContext(t);
  h.snapshot = { ...h.snapshot };
  h.growBelow();
  for (const key of [KEYS.Down, KEYS.Tab, KEYS.Enter]) h.input(key);
  assert.equal(h.view.cursor, 0);
  assert.equal(h.view.selected, undefined);
  assert.equal(h.view.detail, undefined);
  h.paint();
  h.input(KEYS.Down);
  h.input(KEYS.Enter);
  assert.equal(h.view.cursor, 1);
  assert.equal(h.view.detail, undefined, "unpainted cursor cannot activate a row");
  h.paint();
  h.input(KEYS.Enter);
  assert.equal(h.view.detail?.id, h.view.rows[1].id);
});

for (const hovered of [false, true]) {
  test(`native Context: stack movement clears chrome in the active frame, no extra frame (hover=${hovered})`, async (t) => {
    const h = nativeFixture(t, "Context", { below: true, scheduler: true });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 80));
    await settle();
    if (hovered) {
      h.hover();
      await settle();
    }
    const frames = h.frames;
    h.growBelow();
    await settle();
    assert.equal(h.frames - frames, 1, "one stack layout request, no repaint from pointer cleanup");
    const top = h.tui.getScreenLines().find((line) => plain(line).includes(" Context "));
    assert.ok(top.includes("\x1b[90m✕"), "the active frame already has cleared chrome");
  });
}

test("native Cost: same-width usage growth clears hover before emitting its translated top", (t) => {
  const h = nativeFixture(t, "Cost");
  const before = h.hover();
  h.usageRows.push({ ...h.usageRows[0], key: "provider/model-b" });
  const moved = h.header();
  assert.equal(moved.width, before.width);
  assert(moved.height > before.height);
  assert(moved.y < before.y, "adding usage rows raises the bottom-anchored top");
  assert.ok(
    moved.raw.includes("\x1b[90m✕"),
    "new location must be muted without a new pointer observation",
  );
  h.hover();
  assert.ok(hasCloseAccent(h.header().raw), "unchanged repaint retains hover");
});

for (const kind of ["Context", "Stats", "Cost"]) {
  test(`native ${kind}: lower pinned member growth/removal clears same-size translated hover`, (t) => {
    const h = nativeFixture(t, kind, { below: true });
    let before = h.hover();
    h.growBelow();
    let moved = h.header();
    assert.equal(moved.width, before.width);
    assert.equal(moved.height, before.height);
    assert(moved.y < before.y, "lower member growth raises the same-height panel");
    assert.ok(moved.raw.includes("\x1b[90m✕"));
    before = h.hover();
    h.removeBelow();
    moved = h.header();
    assert.equal(moved.width, before.width);
    assert.equal(moved.height, before.height);
    assert(moved.y > before.y, "removing lower member drops the same-height panel");
    assert.ok(moved.raw.includes("\x1b[90m✕"));
    h.hover();
    assert.ok(hasCloseAccent(h.header().raw), "stable geometry does not clear every paint");
  });
}

test("native Stats: docked content-height growth clears hover at the new top", (t) => {
  const h = nativeFixture(t, "Stats");
  const before = h.hover();
  h.stats.models = Array.from({ length: 40 }, (_, index) => ({
    model: `model-${index}`,
    requests: 1,
  }));
  const moved = h.header();
  assert.equal(moved.width, before.width);
  assert(moved.height > before.height);
  assert.equal(moved.y + moved.height, before.y + before.height, "the bottom stays docked");
  assert.ok(moved.raw.includes("\x1b[90m✕"));
  h.hover();
});
