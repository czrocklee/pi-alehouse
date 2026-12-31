import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createEventBus, initTheme, InteractiveMode } from "@earendil-works/pi-coding-agent";
import { Container, TuiAltScreen, stripTerminalSequences } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { detailView, plainTheme } from "../../support/detail-fixture.mjs";
import { parentSession, showApproval, closeApproval } from "../../support/approval-ui.mjs";

const { createInteractiveTuiReference } = await import(
  new URL(
    "modes/interactive/tui-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);
const jiti = createJiti(import.meta.url, { fsCache: false });
const { PanelCoordinator } = await jiti.import("../../../packages/steward/ui/panel-coordinator.ts");
const { registerStats } = await jiti.import("../../../packages/lantern/stats.ts");
initTheme(undefined, false);

const url = "https://example.invalid/transcript";
// Zero-based screen cells, outside every panel in this fixture.
const link = [1, 2];
const rootControl = [1, 4];
const draft = "unsent fixture message";
const tick = () => new Promise((resolve) => setImmediate(resolve));

// The real pinned SDK mounts/removes the overlay around its async factory
// handoff. Only the terminal and surrounding session/UI services are inert.
function fixture(t) {
  const terminal = { columns: 100, rows: 30, write() {}, hideCursor() {} };
  const opened = [],
    settled = [],
    notices = [],
    rootClicks = [],
    rootKeys = [];
  const tui = new TuiAltScreen(terminal, false, undefined, {
    copyOnSelect: false,
    openUrl: (value) => opened.push(value),
  });
  const nativeDispatch = tui.dispatchMouseToOverlay;
  // Track the Agents panel's backdrop, not Pi's search overlay or the Stats dock.
  const shown = new Set();
  const showOverlay = tui.showOverlay.bind(tui);
  tui.showOverlay = (component, options) => {
    const handle = showOverlay(component, options);
    if (typeof component.attachBackdrop !== "function") return handle;
    const hide = handle.hide.bind(handle);
    shown.add(handle);
    handle.hide = () => {
      if (shown.delete(handle)) settled.push(undefined);
      hide();
    };
    return handle;
  };
  tui.requestRender = () => {};
  tui.requestViewRender = () => {};
  const root = {
    render: () =>
      Array.from({ length: terminal.rows }, (_, row) => {
        if (row === link[1]) return `\x1b]8;;${url}\x1b\\Transcript link\x1b]8;;\x1b\\`;
        return row === rootControl[1] ? "Root control" : "Main transcript text";
      }),
    handleMouse({ type, x, y }) {
      if (type !== "click" || x !== rootControl[0] || y !== rootControl[1]) return;
      rootClicks.push([x, y]);
      return { handled: true };
    },
    invalidate() {},
    // Stands in for Pi's editor, which has the keyboard by default.
    handleInput: (key) => rootKeys.push(key),
    getText: () => "",
    setText() {},
  };
  const slot = new Container();
  slot.addChild(root);
  tui.setLayoutRoot(slot);
  tui.setFocus(root);
  tui.beforeTerminalStart();
  t.after(() => {
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
  });

  const ref = createInteractiveTuiReference(() => tui);
  const host = {
    ui: ref,
    editor: { getText: () => "" },
    keybindings: {},
    extensionOverlays: new Map(),
  };
  const ui = {
    theme: plainTheme,
    notify: (...args) => notices.push(args),
    setStatus() {},
    setWidget: (_key, factory) => factory?.(ref),
    custom: (factory, options) =>
      InteractiveMode.prototype.showExtensionCustom.call(
        host,
        (tui, theme, keys, done) =>
          factory(tui, theme, keys, (value) => {
            settled.push(value);
            done(value);
          }),
        options,
      ),
  };
  const bus = createEventBus();
  const input = (data) => tui.handleTerminalInput(data);
  const pointer = ([x, y], release) => input(`\x1b[<0;${x + 1};${y + 1}${release ? "m" : "M"}`);
  const press = (point = link) => pointer(point, false);
  const release = (point = link) => pointer(point, true);
  const click = (point = link) => {
    press(point);
    release(point);
  };
  const paint = () => {
    tui.doRender();
    return tui.getScreenLines().map(stripTerminalSequences);
  };
  const crossNativeSearch = () => {
    const panel = tui.getFocusedComponent();
    assert.ok(panel && panel !== root, "the panel has focus before search");
    input("\x1b[102;6u"); // Kitty Ctrl+Shift+F, Pi's default transcript search binding.
    const searchPainted = () => paint().some((line) => line.includes("Find in transcript"));
    assert.ok(searchPainted(), "Pi painted its native transcript search");
    const search = tui.getFocusedComponent();
    assert.ok(search && search !== panel && search !== root, "search took focus from the panel");
    input("\x1b"); // Esc closes native search, not the panel.
    assert.equal(searchPainted(), false, "Esc closed native search");
  };
  const visibleHandle = () => {
    assert.equal(shown.size, 1, "exactly one overlay is mounted");
    assert.equal(host.extensionOverlays.size, 0, "none through ui.custom");
    const [handle] = shown;
    assert.ok(handle.isFocused() && handle.getBounds(), "overlay is focused and painted");
    return handle;
  };
  const assertDismissedLink = (paused) => {
    assert.equal(tui.hasOverlay(), false, "the owner removed the overlay");
    assert.deepEqual(opened, [], "dismissal did not activate the underlying link");
    // A watcher on a dead handle could still leak even if the link works again.
    assert.equal(tui.dispatchMouseToOverlay, nativeDispatch, "backdrop was unwatched");
    paint();
    click();
    assert.deepEqual(opened, [url], "the same visible link receives a new native click");
    if (paused) assert.match(notices[0][0], /draft.*Alt\+A/i);
    assert.equal(notices.length, Number(paused));
  };
  /** A dialog takes the editor's place and the keyboard, as Pi shows an ask. */
  const dialog = () => {
    tui.setFocus({ render: () => ["Allow?"], invalidate() {}, handleInput() {} });
    return () => tui.setFocus(root);
  };
  return {
    bus,
    ui,
    paint,
    input,
    dialog,
    press,
    release,
    click,
    crossNativeSearch,
    opened,
    settled,
    rootClicks,
    rootKeys,
    visibleHandle,
    assertDismissedLink,
    nativeMouse: () => tui.dispatchMouseToOverlay === nativeDispatch,
    rootFocused: () => tui.getFocusedComponent() === root,
  };
}

function mountAgentsPanel(t, f) {
  const shortcuts = new Map(),
    sent = [],
    stopped = [];
  const agent_id = "fixture-agent";
  const agents = [
    {
      agent_id,
      cwd: "/workspace",
      view: detailView(agent_id, {
        status: "running",
        phase: "executing",
        execution_exited: false,
      }),
      live: { active_tools: [], tool_uses: 0, preview: "" },
      entries: () => undefined,
      inFlight: () => undefined,
    },
  ];
  const panels = new PanelCoordinator({
    pi: { events: f.bus, registerShortcut: (name, spec) => shortcuts.set(name, spec) },
    widget: {
      agents: () => agents,
      onOpen() {},
      wake() {},
    },
    ready: () => true,
    steerRun(id, text) {
      sent.push([id, text]);
      return { accepted: true };
    },
    stopRun(id) {
      stopped.push(id);
      return { result: "stop_requested", already_stopping: false };
    },
  });
  panels.attachHost({ mode: "tui", ui: f.ui, sessionManager: parentSession }, f.bus);
  let current;
  t.after(async () => {
    panels.dispose();
    await current;
  });
  const open = () => (current = shortcuts.get("alt+a").handler());
  return { open, sent, stopped };
}

for (const [scenario, sequence] of [
  ["direct", "no permission prompt"],
  ["hidden", "click while hidden"],
  ["interrupted", "press before pause, release after reopen"],
  ["search", "press before native search, release after reopening Agents"],
]) {
  test(`Agents panel real onHandle: ${sequence} keeps the draft until a fresh backdrop click`, async (t) => {
    const f = fixture(t);
    const { open, sent, stopped } = mountAgentsPanel(t, f);
    let done = open();
    await tick();
    f.paint();
    let handle = f.visibleHandle();
    const paused = scenario !== "direct";
    f.input("m");
    f.input(draft);
    const draftPainted = () => f.paint().some((line) => line.includes(draft));
    assert.ok(draftPainted(), "the pane is composing an unsent draft");

    const interrupted = scenario === "interrupted" || scenario === "search";
    if (interrupted) {
      assert.ok(handle.isFocused(), "the panel has focus before the backdrop press");
      f.press();
    }
    if (scenario === "search") {
      f.crossNativeSearch();
    } else if (paused) {
      showApproval(f.bus, "fixture-ask");
      const answered = f.dialog();
      assert.equal(draftPainted(), false, "the draft is out of the way during the ask");
      assert.equal(handle.isHidden(), false, "the pane has not been removed inside setFocus");
      assert.equal(handle.isFocused(), false);
      if (scenario === "hidden") {
        f.click(rootControl);
        assert.deepEqual(f.rootClicks, [rootControl], "a click during the ask is routed natively");
      }
      assert.equal(f.settled.length, 0);
      closeApproval(f.bus, "fixture-ask");
      answered();
    }
    if (paused) {
      await tick();
      assert.equal(f.settled.length, 1, "the interrupted panel was unmounted");
      await done;
      assert.ok(f.rootFocused(), "ending the interruption returned the keyboard to the editor");
      assert.ok(f.nativeMouse(), "the old backdrop was unwatched");
      done = open();
      assert.ok(draftPainted(), "the draft returned with the same Run");
      handle = f.visibleHandle();
    }
    if (interrupted) {
      f.release();
      await tick(); // Let any owner settlement propagate before a fresh click.
      assert.deepEqual(f.opened, [], "the stale release did not activate the link underneath");
      assert.equal(
        f.settled.length,
        Number(paused),
        "an interrupted gesture cannot close on release",
      );
      assert.ok(draftPainted(), "the trailing release did not drop the draft");
      assert.equal(f.visibleHandle(), handle, "the same Agents panel stays open");
    }

    f.press();
    assert.equal(f.settled.length, Number(paused), "a fresh press alone does not dismiss");
    f.release();
    assert.equal(f.settled.length, Number(paused) + 1, "a fresh click settles exactly once");
    await done;
    f.assertDismissedLink(paused);
    assert.deepEqual(sent, [], "dismissing does not send the draft");
    assert.deepEqual(stopped, [], "dismissing does not request Stop");

    open();
    await tick();
    assert.equal(draftPainted(), false, "a deliberate close discards the draft on reopening");
    f.visibleHandle();
  });
}

for (const crossSearch of [false, true]) {
  test(`Stats leaves links and root controls native ${crossSearch ? "after search" : "on open"}`, async (t) => {
    const f = fixture(t);
    const commands = new Map(),
      events = new EventEmitter();
    registerStats({
      events: f.bus,
      registerCommand: (name, spec) => commands.set(name, spec),
      on(name, handler) {
        events.on(name, handler);
        return () => events.off(name, handler);
      },
    });
    t.after(() => events.emit("session_shutdown", {}));
    // Session events use a separate subscription surface; only this synthetic
    // start is driven here, not real telemetry or an approval flow.
    const ctx = {
      mode: "tui",
      hasUI: true,
      ui: f.ui,
      sessionManager: { getSessionId: () => "fixture-session" },
    };
    events.emit("session_start", {}, ctx);
    await commands.get("alehouse-stats").handler("", ctx);
    const statsPainted = () => f.paint().some((line) => line.includes("Stats"));
    assert.ok(statsPainted(), "Stats was painted");
    if (crossSearch) {
      f.crossNativeSearch();
      f.input("z");
      assert.deepEqual(f.rootKeys, ["z"]);
      await tick();
      assert.ok(f.rootFocused(), "Stats left the keyboard with the editor");
      assert.ok(statsPainted(), "Stats stayed pinned after search");
    }
    assert.ok(f.nativeMouse(), "Stats did not install a backdrop watcher");
    f.click(rootControl);
    assert.deepEqual(f.rootClicks, [rootControl]);
    assert.ok(statsPainted(), "the outside click did not dismiss Stats");
    f.click();
    assert.deepEqual(f.opened, [url]);
    assert.ok(statsPainted(), "opening the underlying link left Stats pinned");
  });
}
