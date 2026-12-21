import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createEventBus, initTheme, InteractiveMode } from "@earendil-works/pi-coding-agent";
import {
  Container,
  TuiAltScreen,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { detailView, plainTheme } from "./detail-fixture.mjs";
import { parentSession, showApproval } from "./approval-ui.mjs";

const { createInteractiveTuiReference } = await import(
  new URL(
    "modes/interactive/tui-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);
const jiti = createJiti(import.meta.url, { fsCache: false });
const { PanelCoordinator } = await jiti.import("../../packages/steward/ui/panel-coordinator.ts");
const { SessionRouting } = await jiti.import("../../packages/steward/runtime/session-routing.ts");
const { resolveDelegationSettings } = await jiti.import(
  "../../packages/steward/settings/delegation.ts",
);
const { parseSettingsLayers } = await jiti.import("../../src/settings/layers.ts");
const { packagedModes } = await jiti.import("../../packages/steward/runtime/packaged-modes.ts");
initTheme(undefined, false);

function routing(slotModel) {
  const slots = [1, 2, 3, 4, 5].map((n) => {
    const model = slotModel ?? `local/d${n}`;
    return `          d${n}: { model: ${JSON.stringify(model)} }`;
  });
  return new SessionRouting(
    resolveDelegationSettings(
      parseSettingsLayers({
        user: `version: 1
delegation:
  enabled: true
  mode: lead
  models:
    defaultPreset: team
    presets:
      team:
        version: "1"
        slots:
${slots.join("\n")}
`,
        workspace: undefined,
      }),
      packagedModes(),
    ),
    ["worker"],
  );
}

// Pi's own dialog stack and overlays on the real pinned TUI. A Pi dialog
// takes the keyboard in the editor slot; an overlay above it can still cover
// it and show its own key hints. No approval span announces these dialogs.
export function panelHost(t, options = {}) {
  const {
    lag = 0,
    peer = false,
    earlyApproval,
    manualPaint = false,
    save,
    firstTranscriptRow,
    slotModel,
    copySelection,
  } = options;
  const writes = [];
  const terminal = {
    columns: 100,
    rows: 30,
    write: (data) => writes.push(data),
    hideCursor() {},
    showCursor() {},
  };
  const tui = new TuiAltScreen(terminal, false, undefined, {
    copyOnSelect: false,
    copySelection,
    openUrl() {},
  });
  tui.requestRender = () => {};
  tui.requestViewRender = () => {};
  if (manualPaint) tui.requestImmediateRender = () => {};
  const editorContainer = new Container();
  const editorInputs = [];
  const editor = {
    render: () => ["> editor"],
    handleInput: (data) => editorInputs.push(data),
    invalidate() {},
    getText: () => "",
    setText() {},
  };
  editorContainer.addChild(editor);
  tui.setLayoutRoot({
    render: (width) => {
      const bottom = editorContainer.render(width);
      return [
        ...Array.from({ length: terminal.rows - bottom.length }, (_, row) =>
          row === 0 ? (firstTranscriptRow?.() ?? "transcript") : "transcript",
        ),
        ...bottom,
      ];
    },
    invalidate() {},
  });
  tui.setFocus(editor);
  tui.beforeTerminalStart();
  // Record the real SDK handles; Pi still owns focus, bounds and composition.
  let paneHandle;
  const overlays = [];
  const showOverlay = tui.showOverlay.bind(tui);
  tui.showOverlay = (component, options) => {
    const handle = showOverlay(component, options);
    overlays.push({ component, handle });
    if (typeof component.attachBackdrop === "function") paneHandle = handle;
    return handle;
  };
  const ref = createInteractiveTuiReference(() => tui);
  const mode = Object.assign(Object.create(InteractiveMode.prototype), {
    ui: ref,
    editor,
    editorContainer,
    extensionDialogs: [],
    extensionOverlays: new Map(),
    keybindings: {},
    programStatus: { setBlocked() {} },
    disposeActiveSelector() {},
    toggleToolOutputExpansion() {},
  });
  // Pi's runner reports the outermost prompt span to `pi.on` handlers, from
  // a microtask, after awaiting each earlier extension's handler (`lag`).
  const runner = new EventEmitter();
  const report = (name) =>
    queueMicrotask(async () => {
      for (let handler = 0; handler < lag; handler++) await undefined;
      runner.emit(name);
    });
  let depth = 0;
  const prompt = (show) => {
    if (depth++ === 0) report("ui_prompt_start");
    return show().finally(() => {
      if (--depth === 0) report("ui_prompt_end");
    });
  };
  const bus = createEventBus();
  const shortcuts = new Map();
  const sent = [];
  let rowClick;
  const agents = [
    {
      agent_id: "fixture-agent",
      cwd: "/workspace",
      view: detailView("fixture-agent", {
        status: "running",
        phase: "executing",
        execution_exited: false,
      }),
      live: { active_tools: [], tool_uses: 0, preview: "" },
      entries: () => undefined,
      inFlight: () => undefined,
    },
  ];
  if (peer)
    agents.push({
      ...agents[0],
      agent_id: "fixture-peer",
      view: detailView("fixture-peer", {
        status: "running",
        phase: "executing",
        execution_exited: false,
      }),
    });
  const panels = new PanelCoordinator({
    pi: {
      events: bus,
      on: (name, handler) => {
        runner.on(name, handler);
        return () => runner.off(name, handler);
      },
      registerShortcut: (name, spec) => shortcuts.set(name, spec),
    },
    widget: {
      agents: () => agents,
      onOpen(handler) {
        rowClick = handler;
      },
      onRosterUpdate() {},
      wake() {},
    },
    ready: () => true,
    steerRun(run_id, message) {
      sent.push([run_id, message]);
      return { accepted: true };
    },
  });
  const notices = [];
  const noticeLevels = [];
  const ctx = {
    mode: "tui",
    ui: {
      theme: plainTheme,
      notify(message, level) {
        notices.push(message);
        noticeLevels.push(level);
      },
      setWidget: (_key, factory) => factory?.(ref),
      custom: (factory, options) => prompt(() => mode.showExtensionCustom(factory, options)),
    },
    sessionManager: parentSession,
  };
  // As an earlier extension's session_start handler would, before Steward binds.
  if (earlyApproval) showApproval(bus, earlyApproval);
  panels.attachHost(ctx, bus);
  panels.attachDelegation(
    {
      routing: routing(slotModel),
      models: () => [],
      parentThinking: () => "off",
      unfinished: () => 0,
    },
    save,
  );
  t.after(() => {
    panels.dispose();
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
  });
  const paint = () => {
    if (manualPaint) tui.renderNow();
    else tui.doRender();
    return tui.getScreenLines().map(stripTerminalSequences);
  };
  const shows = (text) => paint().some((line) => line.includes(text));
  const at = (text) => {
    const screen = paint();
    const y = screen.findIndex((line) => line.includes(text));
    assert(y >= 0, `${text} is on screen`);
    return [visibleWidth(screen[y].slice(0, screen[y].indexOf(text))), y];
  };
  const mouse = ([x, y], action, button = 0) =>
    tui.handleTerminalInput(`\x1b[<${button};${x + 1};${y + 1}${action}`);
  const click = (position) => {
    mouse(position, "M");
    mouse(position, "m");
  };
  const confirm = (title = "Allow fixture?", opts) =>
    prompt(() => mode.showExtensionConfirm(title, "A tool asks to run.", opts));
  const select = (title, opts) =>
    prompt(() => mode.showExtensionSelector(title, ["First", "Second"], opts));
  return {
    tui,
    terminal,
    writes,
    overlays,
    editorInputs,
    bus,
    mode,
    panels,
    ctx,
    notices,
    noticeLevels,
    sent,
    paint,
    shows,
    at,
    mouse,
    click,
    confirm,
    select,
    input: (data) => tui.handleTerminalInput(data),
    focus: () => tui.getFocusedComponent(),
    openDetail: () => shortcuts.get("alt+a").handler(),
    toggleDelegation: () => shortcuts.get("alt+s").handler(ctx),
    clickRow: (id = "fixture-agent") => rowClick(id),
    pane: () => paneHandle,
    detailOpen: () => paneHandle !== undefined && tui.hasOverlay() && !paneHandle.isHidden(),
  };
}
