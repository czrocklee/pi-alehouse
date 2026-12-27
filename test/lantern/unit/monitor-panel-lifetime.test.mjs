import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { widgetSetter } from "../../../scripts/checks/ui-fixture.mjs";
import { costBill } from "../../support/cost-bill.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { registerMonitoring } = await jiti.import("../../../packages/lantern/monitoring.ts");
const { createMonitorPanels } = await jiti.import("../../../packages/lantern/monitor-panels.ts");
const { panelAppearance, applyPanelAppearance } = await jiti.import(
  "../../../packages/joinery/controls.ts",
);
const { dockRoom } = await jiti.import("../../../packages/joinery/internal/dock.mjs");
const labelListeners = () => {
  // The registry is shared across bundles; check for leaks even with no open view to repaint.
  panelAppearance().borderLabels;
  return globalThis[Symbol.for("pi-alehouse:joinery:panel-appearance:v1")].listeners.size;
};

function fixture({ rows = 20, inputError, hideError } = {}) {
  const inputs = new Set();
  const notices = [];
  const overlays = [];
  let focusCalls = 0;
  // Stands in for Pi's editor.
  const editor = { render: () => [], invalidate() {}, getText: () => "", setText() {} };
  let focused = editor;
  const tui = {
    mode: "fullscreen",
    terminal: { columns: 100, rows },
    overlayStack: overlays,
    getFocusedComponent: () => focused,
    requestRender() {},
    showOverlay(component, options) {
      const entry = { component, options, hidden: false };
      overlays.push(entry);
      return {
        hide() {
          entry.hidden = true;
          if (hideError && entry === overlays[0]) throw hideError;
        },
        isHidden: () => entry.hidden,
        isFocused: () => false,
        focus() {
          focusCalls++;
        },
      };
    },
  };
  const options = {
    ctx: {
      hasUI: true,
      ui: {
        notify: (text) => notices.push(text),
        onTerminalInput(listener) {
          inputs.add(listener);
          return () => {
            inputs.delete(listener);
            if (inputError) throw inputError;
          };
        },
      },
    },
    tui,
    theme: { fg: (_color, text) => text, bold: (text) => text },
    usage: () =>
      costBill([
        { key: "fixture/model", input: 12, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0.001 },
      ]),
    contextSnapshot: () => ({
      usage: { tokens: 30, contextWindow: 100, percent: 30 },
      categories: [],
      items: [],
      note: "Fixture estimate",
    }),
    compaction: () => undefined,
    isCurrent: () => true,
  };
  return {
    options,
    /** A dialog takes the editor's place and the keyboard, or gives them back. */
    dialog(open) {
      focused = open ? { render: () => ["Allow?"], invalidate() {} } : editor;
    },
    inputs,
    notices,
    overlays,
    tui,
    get focusCalls() {
      return focusCalls;
    },
  };
}

for (const order of ["before", "after"]) {
  test(`disposing the old monitor widget ${order} rebuilding leaves only the new pins`, (t) => {
    const before = labelListeners();
    const { options, tui, overlays } = fixture();
    const { ctx, theme } = options;
    const widgets = new Map();
    const setWidget = t.mock.fn(widgetSetter(widgets, tui, theme));
    ctx.ui.setWidget = setWidget;
    const handlers = {};
    const unsubscribeProgress = t.mock.fn();
    const pi = {
      events: { on: () => unsubscribeProgress },
      on(name, handler) {
        handlers[name] = handler;
      },
    };
    const current = registerMonitoring(pi, { registerCommand() {} });
    handlers.session_start(
      {},
      {
        ...ctx,
        mode: "tui",
        sessionManager: { getSessionId: () => "session", getEntries: () => [] },
      },
    );
    t.after(handlers.session_shutdown);
    const [key, rebuild] = setWidget.mock.calls[0].arguments;
    const original = widgets.get(key);
    const pinBoth = () => {
      current().toggleContext();
      current().toggleCost();
    };
    pinBoth();
    const pinned = labelListeners();
    assert.ok(pinned > before);
    const hidden = () => overlays.map((entry) => entry.hidden);
    assert.deepEqual(hidden(), [false, false]);

    if (order === "before") setWidget(key, rebuild);
    else widgets.set(key, rebuild(tui, theme));
    assert.deepEqual(hidden(), [true, true]);
    pinBoth();
    if (order === "after") original.dispose();
    assert.deepEqual(hidden(), [true, true, false, false]);
    assert.equal(labelListeners(), pinned);

    handlers.session_shutdown();
    assert.equal(unsubscribeProgress.mock.callCount(), 1);
    assert.equal(widgets.size, 0);
    assert.ok(overlays.every((entry) => entry.hidden));
    assert.equal(labelListeners(), before);
  });
}

test("monitor disposal reaches both views, stack members and subscriptions after failures", (t) => {
  const before = labelListeners();
  const inputError = new Error("terminal input unsubscribe failed");
  const h = fixture({ inputError, hideError: new Error("Cost overlay hide failed") });
  const panels = createMonitorPanels(h.options);
  t.after(() => panels.dispose());
  panels.toggleCost();
  h.overlays[0].component.render(80);
  panels.inspectContext(true);
  assert.equal(h.inputs.size, 1, "fixture left an explicit Context focus request pending");
  const context = h.overlays[1].component;
  assert(dockRoom(h.tui) < h.tui.terminal.rows - 1);

  assert.throws(
    () => panels.dispose(),
    (error) => error === inputError,
  );
  assert.equal(h.inputs.size, 0);
  assert.deepEqual(context.render(80), [], "Context view was disposed");
  assert.deepEqual(h.overlays[0].component.render(80), [], "a retired Cost paint reads no journal");
  assert(
    h.overlays.every((entry) => entry.hidden),
    "both handles were hidden",
  );
  assert.equal(dockRoom(h.tui), h.tui.terminal.rows - 1);
  assert.equal(labelListeners(), before);
  panels.inspectCost();
  assert.equal(h.overlays.length, 2, "a stale command cannot reopen a disposed panel");
});

test("a passive Context request cancels any earlier request for delayed focus", async (t) => {
  const h = fixture({ rows: 3 });
  const panels = createMonitorPanels(h.options);
  t.after(() => panels.dispose());
  panels.inspectContext(true);
  assert.equal(h.inputs.size, 1);
  assert.equal(h.overlays[0].options.visible(), false);
  panels.inspectContext(false);
  assert.equal(h.inputs.size, 0);
  assert.equal(h.overlays.length, 1);
  h.tui.terminal.rows = 20;
  assert.equal(h.overlays[0].options.visible(), true);
  await Promise.resolve(); // Joinery defers reveal until after layout.
  assert.equal(h.focusCalls, 0);
});

test("footer clicks during a dialog cannot queue a pin or silently unpin one stepped aside", (t) => {
  const h = fixture();
  const panels = createMonitorPanels(h.options);
  t.after(() => panels.dispose());
  panels.toggleContext();
  const original = h.overlays[0].component;
  h.dialog(true);
  assert.equal(h.overlays[0].options.visible(), false, "Context steps aside");
  panels.toggleContext();
  panels.toggleCost();
  h.dialog(false);
  assert.deepEqual(
    h.overlays.filter((entry) => !entry.hidden).map((entry) => entry.component),
    [original],
  );
});

test("changing renderers retires pins stepped aside for a dialog", (t) => {
  const h = fixture();
  let renderer = h.tui;
  const tui = new Proxy(
    {},
    {
      get(_target, key) {
        const value = Reflect.get(renderer, key);
        return typeof value === "function" ? value.bind(renderer) : value;
      },
    },
  );
  const panels = createMonitorPanels({ ...h.options, tui });
  t.after(() => panels.dispose());
  panels.toggleContext();
  panels.toggleCost();
  const context = h.overlays[0].component;
  assert.ok(context.render(80).length, "the original Context view can paint");
  h.dialog(true);
  assert(
    h.overlays.every((entry) => entry.options.visible() === false),
    "both step aside",
  );

  renderer = { ...h.tui, mode: "regular" };
  panels.hostChanged();
  assert.deepEqual(context.render(80), [], "the Context view stepped aside was retired");
  assert(h.overlays.every((entry) => entry.hidden));
  const fullscreen = { ...h.tui, terminal: { columns: 100, rows: 30 } };
  renderer = fullscreen;
  panels.hostChanged();
  panels.inspectCost();
  assert.match(h.notices[0], /shows once the open dialog is answered/);
  assert.equal(h.overlays.length, 3, "/alehouse-cost pins on the replacement renderer");
  const entry = h.overlays.at(-1);
  assert.equal(entry.options.visible(), false, "where it steps aside for the dialog too");
  h.dialog(false);
  assert.equal(entry.options.visible(), true, "and shows once it is answered");
  assert.equal(h.overlays.length, 3, "retired pins do not come back");
  assert.equal(entry.options.maxHeight, fullscreen.terminal.rows - 1);
  assert.equal(entry.options.nonCapturing, true);
  assert.equal(h.focusCalls, 0);
});

for (const [labels, minFreeRows] of [
  [true, 4], // An inlaid title, header, one model row and bottom rule.
  [false, 6], // The inset top band adds two rows.
]) {
  test(`/alehouse-cost reports an off-screen pin with border labels ${labels ? "on" : "off"}`, (t) => {
    const previous = panelAppearance().borderLabels;
    applyPanelAppearance({ borderLabels: labels });
    const h = fixture({ rows: minFreeRows }); // The dock uses one more row.
    const panels = createMonitorPanels(h.options);
    t.after(() => {
      panels.dispose();
      applyPanelAppearance({ borderLabels: previous });
    });

    panels.toggleCost();
    const [entry] = h.overlays;
    assert.equal(entry.options.visible(), false);
    assert.deepEqual(h.notices, [], "a footer click remains silent");
    panels.inspectCost();
    assert.equal(h.overlays.length, 1, "the command does not duplicate a pin");
    assert.match(
      h.notices[0],
      /^Usage · estimated cost\n.*fixture\/model.*pinned but needs more free rows/s,
    );

    h.tui.terminal.rows++;
    assert.equal(entry.options.visible(), true, "the same pin reveals with more room");
    const frame = entry.component.render(h.tui.terminal.columns);
    assert.equal(frame.length, minFreeRows);
    assert.match(frame.at(-1), /╰.*╯/, "the smallest visible table retains its bottom rule");
    panels.inspectCost();
    assert.equal(h.notices.length, 1, "a visible pin needs no fallback summary");
    assert.equal(entry.options.nonCapturing, true);
    assert.equal(h.focusCalls, 0);
  });
}
