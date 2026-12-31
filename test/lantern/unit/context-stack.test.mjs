import assert from "node:assert/strict";
import {
  fixtureWorkspace,
  isolateFixtureAgentDir,
  widgetSetter,
} from "../../../scripts/checks/ui-fixture.mjs";
import test from "node:test";
import { stripVTControlCharacters as plain } from "node:util";
import { createJiti } from "jiti";
import { createEventBus, initTheme } from "@earendil-works/pi-coding-agent";
import { Container, TuiAltScreen } from "@earendil-works/pi-tui";
import { panelAppearance, applyPanelAppearance } from "../../../packages/joinery/controls.ts";
import { openDockedPanel } from "../../../packages/joinery/index.ts";
import { withTestFooter } from "../../support/footer-recipe.mjs";
import { costBill } from "../../support/cost-bill.mjs";

isolateFixtureAgentDir();
// Lantern's Context and Cost panels over real SDK layout and input; no provider or session IO.
const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
const { createMonitorPanels } = await jiti.import("../../../packages/lantern/monitor-panels.ts");
const { registerFooter, registerLanternSettings } = await jiti.import(
  "../../../packages/lantern/footer.ts",
);
const { registerMonitoring } = await jiti.import("../../../packages/lantern/monitoring.ts");
const statusFooter = (pi) =>
  registerLanternSettings(pi, (settings) => {
    registerFooter(pi, registerMonitoring(pi), withTestFooter(settings));
  });
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const theme = {
  fg: (_tone, text) => text,
  bg: (_tone, text) => text,
  bold: (text) => text,
};
const snapshot = {
  usage: { tokens: 300, contextWindow: 1000, percent: 30 },
  categories: ["system", "messages", "tools"].map((id) => ({
    id,
    label: id,
    rawTokens: 100,
    tokens: 100,
    count: 1,
  })),
  items: ["system", "messages", "tools"].map((category) => ({
    id: `${category}:1`,
    category,
    label: `${category} item`,
    kind: category,
    rawTokens: 100,
    tokens: 100,
    count: 1,
    rawState: "estimate",
  })),
  allocation: "proportional",
  attribution: "complete",
  replay: "selected",
  rawTokens: 300,
  note: "Controlled context estimate",
};

function fixture(t, rows = 60, { readContext = () => snapshot } = {}) {
  const terminal = { columns: 100, rows, write() {}, hideCursor() {} };
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  tui.requestRender = tui.requestImmediateRender = () => {};
  const editorInputs = [];
  const editor = {
    render: () => Array(terminal.rows).fill("Transcript"),
    invalidate() {},
    handleInput: (key) => editorInputs.push(key),
    getText: () => "",
    setText() {},
  };
  tui.setLayoutRoot(editor);
  tui.setFocus(editor);
  const notices = [];
  const ctx = {
    mode: "tui",
    hasUI: true,
    ui: {
      theme,
      notify(message) {
        notices.push(message);
      },
      onTerminalInput: (listener) => tui.addInputListener(listener),
    },
  };
  const monitors = createMonitorPanels({
    ctx,
    tui,
    theme,
    isCurrent: () => true,
    contextSnapshot: readContext,
    compaction: () => undefined,
    usage: () =>
      costBill([
        { key: "controlled/model", input: 10, output: 1, cacheRead: 0, cacheWrite: 0, cost: 0.1 },
      ]),
  });
  const context = () => {
    monitors.inspectContext(true);
    return tui.overlayStack.at(-1);
  };
  const screen = () => tui.getScreenLines().map(plain).join("\n");
  const paintOnce = () => {
    tui.doRender();
    return screen();
  };
  const paint = () => {
    // Heights flow upward, so settle the native compositor's subsequent layout passes.
    for (let i = 0; i < 4; i++) tui.doRender();
    return screen();
  };
  tui.beforeTerminalStart();
  t.after(() => {
    monitors.dispose();
    tui.stopped = true;
    tui.cancelRenderTimer();
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
  });
  return { tui, terminal, editorInputs, notices, context, paintOnce, paint };
}

test("a growing, refocused Lantern Context pin preserves the factory dock in its first paint", (t) => {
  const previousLabels = panelAppearance().borderLabels;
  applyPanelAppearance({ borderLabels: true });
  t.after(() => applyPanelAppearance({ borderLabels: previousLabels }));
  let metadata = false;
  const h = fixture(t, 16, {
    readContext() {
      if (!metadata) throw new Error("Fixture metadata unavailable");
      return snapshot;
    },
  });
  const lower = h.context();
  const initial = h.paint();
  assert.match(initial, /Context is unavailable\./);
  assert.equal(lower.bounds.height, 3);

  const keys = [];
  const factory = openDockedPanel(h.tui, theme, {
    title: "Factory dock",
    renderBody: () => ["Factory body"],
    handleInput: (key) => keys.push(key),
  });
  t.after(factory.close);
  const upper = h.tui.overlayStack.at(-1);
  assert.match(h.paint(), /Factory body/);
  h.context(); // Focus order now paints the lower Context pin last.
  assert.equal(h.tui.getFocusedComponent(), lower.component);

  metadata = true;
  const growth = h.paintOnce();
  assert.match(growth, /Factory body/);
  assert.match(growth, /╰─+╯/u, "whole, and quiet without the keyboard");
  assert.doesNotMatch(growth, /Context|Source +Kind/, "no partial Context frame is painted");
  assert.equal(lower.bounds?.height, 0);
  assert.equal(upper.bounds?.height, 3);
  h.tui.handleTerminalInput("z");
  assert.deepEqual(keys, ["z"], "the factory dock gets back the key Context cannot take");

  const settled = h.paintOnce();
  assert.match(settled, /Context/);
  assert.match(settled, /Source +Kind/);
  assert.match(settled, /Factory body/);
  assert.equal(lower.bounds.height, 9, "temporary suppression retained the natural size");
  assert.equal(upper.bounds.row + upper.bounds.height, lower.bounds.row);
  assert.equal(lower.bounds.row + lower.bounds.height, h.terminal.rows - 1);
  assert.equal(h.tui.getFocusedComponent(), upper.component, "the revealed pin stays passive");
  h.tui.handleTerminalInput("y");
  assert.deepEqual(keys, ["z", "y"]);
  assert.deepEqual(h.editorInputs, []);
});

test("a popup opened while Context checks its click target cancels the close", (t) => {
  let interrupt;
  const h = fixture(t, 60, {
    readContext() {
      interrupt?.();
      return snapshot;
    },
  });
  const pin = h.context();
  h.paint();
  const rows = h.tui.getScreenLines().map(plain);
  const y = rows.findIndex((line) => line.includes("✕"));
  assert.ok(y >= 0);
  const x = rows[y].indexOf("✕");
  const mouse = `\x1b[<0;${x + 1};${y + 1}`;
  h.tui.handleTerminalInput(`${mouse}M`);
  let popup;
  interrupt = () => {
    interrupt = undefined;
    popup = h.tui.showOverlay({ render: () => ["Dialog"], invalidate() {} });
  };
  t.after(() => popup?.hide());
  h.tui.handleTerminalInput(`${mouse}m`);
  assert.ok(popup?.isFocused());
  assert.ok(h.tui.overlayStack.includes(pin), "the interrupted close must not unpin Context");
});

test("input with no room for the focused Context pin retires its later restore", (t) => {
  const h = fixture(t);
  h.context();
  assert.match(h.paint(), /Context/);
  h.terminal.rows = 3;
  assert.doesNotMatch(h.paint(), /Context/);
  h.tui.handleTerminalInput("x");
  h.terminal.rows = 60;
  assert.match(h.paint(), /Context/);
  h.tui.handleTerminalInput("y");
  assert.deepEqual(h.editorInputs, ["x", "y"]);
});

for (const [labels, minRows] of [
  [false, 10],
  [true, 6],
]) {
  test(`Context reports and opens at ${minRows} free rows with border labels ${labels ? "on" : "off"}`, async (t) => {
    const previousLabels = panelAppearance().borderLabels;
    applyPanelAppearance({ borderLabels: labels });
    t.after(() => applyPanelAppearance({ borderLabels: previousLabels }));
    // The footer uses one row, leaving the stack one row short of its minimum.
    const h = fixture(t, minRows);
    const origin = h.tui.getFocusedComponent();
    const context = h.context();
    assert.doesNotMatch(h.paint(), /Context/);
    assert.equal(h.tui.getFocusedComponent(), origin);
    assert.equal(h.notices.length, 1);
    assert.match(h.notices[0], new RegExp(`needs at least ${minRows} free rows`));

    h.terminal.rows++;
    const screen = h.paint();
    await Promise.resolve(); // The reveal callback runs outside the layout pass.
    assert.match(screen, /Context/);
    assert.match(screen, /Source +Kind/);
    assert.equal(context.bounds?.height, minRows);
    assert.equal(h.tui.getFocusedComponent(), context.component);
    assert.equal(h.notices.length, 1, "the pin reveals without another notice");
  });
}

test("Context pinned under a dialog shows once it is answered, and steps aside for overlapping confirms", async (t) => {
  const { tui } = fixture(t);
  const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
  const { createExtensionRuntime, loadExtensionFromFactory } = await import(
    new URL("core/extensions/loader.js", sdk).href
  );
  const { ExtensionRunner } = await import(new URL("core/extensions/runner.js", sdk).href);
  const { InteractiveMode } = await import(
    new URL("modes/interactive/interactive-mode.js", sdk).href
  );
  initTheme("dark", false);
  const editor = tui.getFocusedComponent();
  const editorContainer = new Container();
  editorContainer.addChild(editor);
  tui.setLayoutRoot(editorContainer);
  // Use Pi's native dialog stack and focus handoff without starting a host session.
  const native = InteractiveMode.prototype;
  const host = {
    ui: tui,
    editor,
    editorContainer,
    extensionDialogs: [],
    programStatus: { setBlocked() {} },
    disposeActiveSelector() {},
    showExtensionSelector: native.showExtensionSelector,
    pushExtensionDialog: native.pushExtensionDialog,
    removeExtensionDialog: native.removeExtensionDialog,
    showTopExtensionDialog: native.showTopExtensionDialog,
  };
  const runtime = createExtensionRuntime();
  const bus = createEventBus();
  const cwd = fixtureWorkspace();
  const cleanup = new AbortController();
  const firstAbort = new AbortController();
  let startup, first, second;
  const earlier = await loadExtensionFromFactory(
    (pi) => {
      pi.on("session_start", (_event, ctx) => {
        startup = ctx.ui.confirm("Earlier extension", "Wait", { signal: cleanup.signal });
      });
    },
    cwd,
    bus,
    runtime,
  );
  const extension = await loadExtensionFromFactory(statusFooter, cwd, bus, runtime);
  const manager = { getBranch: () => [], getEntries: () => [], getSessionId: () => "stack" };
  const runner = new ExtensionRunner([earlier, extension], runtime, cwd, manager, {});
  runner.bindCore(
    { ...runtime, getThinkingLevel: () => "off" },
    {
      getModel: () => undefined,
      getContextUsage: () => undefined,
      getSystemPrompt: () => "",
      isIdle: () => true,
      isProjectTrusted: () => true,
    },
  );
  const errors = [];
  const notices = [];
  runner.onError((error) => errors.push(error));
  let footer;
  runner.setUIContext(
    {
      confirm: (...args) => native.showExtensionConfirm.call(host, ...args),
      notify: (message, level) => notices.push({ message, level }),
      setWidget: widgetSetter(new Map(), tui, theme),
      setFooter(factory) {
        footer?.dispose?.();
        footer = factory?.(tui, theme, { onBranchChange: () => () => {} });
      },
    },
    "tui",
  );
  try {
    await runner.emit({ type: "session_start", reason: "startup" });
    const context = () =>
      runner.getCommand("alehouse-context").handler("", runner.createCommandContext());
    await context();
    assert.equal(tui.overlayStack.length, 1, "Context is pinned");
    assert.equal(tui.hasOverlay(), false, "and stays aside for the dialog that predates it");
    const dialog = tui.getFocusedComponent();
    assert.equal(dialog, host.extensionDialogs[0].component, "the dialog keeps the keyboard");
    assert.equal(typeof footer?.dispose, "function", "the custom footer was mounted");
    runner.getUIContext().setFooter(() => ({ render: () => [], invalidate() {} }));
    await context();
    assert.equal(tui.overlayStack.length, 1, "displacing the footer keeps the one pin");
    assert.equal(tui.getFocusedComponent(), dialog);
    assert.equal(notices.length, 2);
    for (const { level, message } of notices) {
      assert.equal(level, "info");
      assert.match(message, /Context is pinned and shows once the open dialog is answered/);
    }
    assert.equal(host.extensionDialogs.length, 1, "the startup dialog is still pending");
    tui.handleTerminalInput("\r");
    assert.equal(await startup, true, "Enter answered the dialog it was meant for");
    await tick();
    assert.equal(tui.hasOverlay(), true, "the pin shows once the dialog is answered");
    assert.equal(tui.getFocusedComponent(), editor, "without taking the keyboard");
    await context();
    const pin = tui.overlayStack.at(-1).component;
    assert.equal(tui.getFocusedComponent(), pin, "explicit Context takes keyboard focus");

    const ui = runner.getUIContext();
    first = ui.confirm("First prompt", "Wait", { signal: firstAbort.signal });
    await tick(); // Deliver the first start before changing the native dialog stack again.
    assert.equal(tui.hasOverlay(), false, "the pinned panel steps aside for the dialog");
    second = ui.confirm("Second prompt", "Wait", { signal: cleanup.signal });
    assert.equal(host.extensionDialogs.length, 2, "both native dialogs are open at once");
    const remaining = host.extensionDialogs[1].component;
    assert.equal(tui.getFocusedComponent(), remaining, "the top dialog takes the keyboard");

    // Cancel the covered dialog first; Pi coalesces both calls into one outer span.
    firstAbort.abort();
    assert.equal(await first, false);
    await tick();
    assert.equal(host.extensionDialogs.length, 1, "the second dialog is still pending");
    assert.equal(tui.hasOverlay(), false, "Context stays aside for the remaining dialog");
    assert.equal(tui.getFocusedComponent(), remaining, "the remaining dialog keeps focus");

    tui.handleTerminalInput("\r");
    assert.equal(await second, true);
    tui.doRender(); // The frame that shows Context again.
    await tick();
    assert.equal(host.extensionDialogs.length, 0);
    assert.equal(tui.hasOverlay(), true, "Context returns once the last dialog is answered");
    assert.equal(tui.overlayStack.at(-1).component, pin, "the same pinned view returns");
    assert.ok(tui.getFocusedComponent() === editor, "Context returns without taking focus");
    await context();
    assert.equal(tui.getFocusedComponent(), pin, "a fresh command takes the keyboard");
    assert.deepEqual(errors, []);
  } finally {
    firstAbort.abort();
    cleanup.abort();
    await Promise.allSettled([startup, first, second]);
    await runner.emit({ type: "session_shutdown", reason: "quit" });
    footer?.dispose?.();
  }
});
