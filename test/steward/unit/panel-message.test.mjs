import assert from "node:assert/strict";
import test from "node:test";
import { createEventBus, initTheme, InteractiveMode } from "@earendil-works/pi-coding-agent";
import {
  Container,
  getKeybindings,
  stripTerminalSequences,
  TuiMainScreen,
} from "@earendil-works/pi-tui";
import { PanelCoordinator } from "../../../dist/packages/steward/ui/panel-coordinator.js";
import { spec } from "../../support/controller-fixture.mjs";
import promptQueue from "../../support/prompt-queue-fixture.mjs";
import { parentSession, showApproval, closeApproval } from "../../support/approval-ui.mjs";

initTheme(undefined, false);
const theme = { fg: (_color, text) => text, bold: (text) => text };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const view = (agent_id) => ({
  owner_id: "owner",
  generation: "generation",
  agent_id,
  run_id: `run-${agent_id}`,
  name: agent_id,
  description: `Task for ${agent_id}`,
  spec: spec,
  status: "running",
  phase: "executing",
  execution_exited: false,
  finalization_pending: false,
  resident: true,
  resumable: false,
  owner_blocked: false,
  pending_updates: 0,
  elapsed_ms: 0,
  turns: 1,
  max_turns: 8,
  cleanup_errors: [],
  discarded_inputs: [],
});

function fixture(t, options = {}) {
  const { mode = "regular", failure, brokenNotify = false, brokenWake = false, stop } = options;
  // A destructuring default would silently rewrite an explicitly missing
  // registry (`keybindings: undefined`) into a present-but-empty one, so the
  // pane would never see the structural-host case. Only an absent option
  // defaults to the shared empty registry; explicit undefined/null reach the
  // pane's factory argument unchanged.
  const keybindings = Object.hasOwn(options, "keybindings") ? options.keybindings : {};
  const shortcuts = new Map(),
    bus = createEventBus(),
    notices = [],
    sent = [],
    stopped = [],
    hidden = [],
    panes = [];
  let clicked,
    wakes = 0;
  // Fullscreen, the pane floats on the captured renderer; regular, it docks.
  const renderer = {
    mode,
    terminal: { columns: 120, rows: 40 },
    requestRender() {},
    showOverlay(component) {
      panes.push(component);
      return { hide() {}, setHidden: (value) => hidden.push(value) };
    },
  };
  const agents = ["a", "b"].map((agent_id) => ({
    agent_id,
    cwd: spec.cwd,
    view: view(agent_id),
    live: { active_tools: [], tool_uses: 0, preview: "" },
    entries: () => undefined,
    inFlight: () => undefined,
  }));
  const panels = new PanelCoordinator({
    pi: {
      events: bus,
      registerShortcut: (name, spec) => shortcuts.set(name, spec),
      sendMessage() {
        assert.fail("user steering must not publish a parent message");
      },
    },
    widget: {
      agents: () => agents,
      onOpen: (handler) => {
        clicked = handler;
      },
      wake() {
        wakes++;
        if (brokenWake) throw new Error("REFRESH_FAILED");
      },
    },
    ready: () => true,
    steerRun(run_id, message) {
      sent.push([run_id, message]);
      if (failure) throw new Error(failure);
      return { accepted: true };
    },
    ...(stop
      ? {
          stopRun(run_id) {
            stopped.push(run_id);
            return { result: "stop_requested", already_stopping: false };
          },
        }
      : {}),
  });
  panels.attachHost(
    {
      mode: "tui",
      sessionManager: parentSession,
      ui: {
        notify(message, kind) {
          notices.push({ message, kind });
          if (brokenNotify) throw new Error("NOTIFY_FAILED");
        },
        theme,
        setWidget: (_key, factory) => factory?.(renderer),
        custom(factory) {
          return new Promise((resolve) => {
            panes.push(factory(renderer, theme, keybindings, resolve));
          });
        },
        ...options.ui,
      },
    },
    bus,
  );
  t.after(() => panels.dispose());
  const current = () => panes.at(-1);
  const type = (text) => {
    for (const ch of text) current().handleInput(ch);
  };
  return {
    panels,
    agents,
    bus,
    panes,
    hidden,
    notices,
    sent,
    stopped,
    open: () => shortcuts.get("alt+a").handler(),
    click: (id) => clicked?.(id),
    pane: current,
    footer: () => stripTerminalSequences(current().render(120).at(-1)),
    // The two-row composer tray keeps the draft on its own input row above
    // the footer, so draft assertions read the tray's input row and its
    // heading, which names the draft's own Enter/Esc.
    draft: () => stripTerminalSequences(current().render(120).at(-2)),
    heading: () => stripTerminalSequences(current().render(120).at(-3)),
    // The compact actions menu carries the body's page and tools-expansion
    // state. It overlays the bottom of the viewport from the footer's [⋯], so
    // open it only when it is not already painted.
    menu: () => {
      const paint = () => current().render(120).map(stripTerminalSequences).join("\n");
      let text = paint();
      if (!/Expand tools|Collapse tools/.test(text)) {
        current().handleInput(".");
        text = paint();
      }
      return text;
    },
    type,
    compose(text) {
      current().render(120);
      current().handleInput("m");
      type(text);
    },
    get wakes() {
      return wakes;
    },
  };
}

for (const mode of ["regular", "fullscreen"])
  test(`a permission yield preserves a same-Run draft and its continuation editing (${mode})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
    const h = fixture(t, { mode });
    h.click("b");
    h.compose("keep this draft");
    const original = h.pane();
    showApproval(h.bus, "ask");
    await tick();
    assert.deepEqual(h.sent, []);
    // Docked, the pane closes for the ask; floating, it stays and Joinery steps it aside.
    if (mode === "regular") assert.equal(original.isOpen(), false);
    else assert.equal(original.isOpen(), true);
    closeApproval(h.bus, "ask");
    t.mock.timers.tick(1);
    await tick();
    if (mode === "regular") assert.notEqual(h.pane(), original);
    else assert.equal(h.pane(), original);
    assert.deepEqual(h.hidden, []);
    assert.match(h.draft(), /keep this draft/);
    // While typing, the tray's heading names the draft's own Enter/Esc, and
    // the edge offers no keyboard affordance the input would swallow: no
    // ←/→ arrows, no M, no Esc close. Its tabs stay clickable.
    assert.match(h.heading(), /Enter send · Esc discard/);
    assert.match(h.footer(), /⠋ a .*⠋ b/);
    assert.doesNotMatch(h.footer(), /[‹›]|\[M message\]|Esc/);
    h.type("!");
    h.pane().handleInput("\r");
    assert.deepEqual(h.sent, [["run-b", "keep this draft!"]]);
    assert.equal(h.notices.at(-1).kind, "info");
    assert.match(h.notices.at(-1).message, /^Message queued.*delivery is not confirmed/);
    h.panels.dispose();
    await tick();
  });

test("opening another Agent before a docked yield reopens discards the old host-held draft", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = fixture(t);
  h.click("b");
  h.compose("discard this draft");
  showApproval(h.bus, "ask");
  await tick();
  closeApproval(h.bus, "ask");
  // An explicit selection wins the deferred permission-reopen callback.
  h.click("a");
  t.mock.timers.tick(1);
  await tick();
  assert.equal(h.panes.length, 2);
  assert.doesNotMatch(h.footer(), /discard this draft|^› /);
  h.pane().handleInput("\x1b");
  await tick();
  h.click("b");
  assert.doesNotMatch(h.footer(), /discard this draft|^› /);
  h.pane().handleInput("\r");
  assert.deepEqual(h.sent, []);
});

test("an explicit opening consumes an older permission-reopen timer before the user closes it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = fixture(t);
  h.click("b");
  h.compose("discard this draft");
  showApproval(h.bus, "ask");
  await tick();
  closeApproval(h.bus, "ask");
  h.click("a");
  h.pane().handleInput("\x1b");
  await tick();
  assert.equal(h.pane().isOpen(), false);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(h.panes.length, 2, "the superseded timer must not reopen the closed pane");
  assert.equal(h.pane().isOpen(), false);
  h.click("b");
  assert.doesNotMatch(h.footer(), /discard this draft|^› /);
  assert.deepEqual(h.sent, []);
});

for (const lateApproval of [false, true])
  test(`inline watchdog discards the draft without touching a stacked dialog (late approval=${lateApproval})`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const terminal = { columns: 120, rows: 40, write() {}, hideCursor() {}, showCursor() {} };
    const tui = new TuiMainScreen(terminal, false);
    tui.requestRender = () => {};
    const editor = { getText: () => "", setText() {}, render: () => ["editor"], invalidate() {} };
    const editorContainer = new Container();
    editorContainer.addChild(editor);
    tui.addChild(editorContainer);
    tui.setFocus(editor);
    const host = {
      ui: tui,
      editor,
      editorContainer,
      keybindings: getKeybindings(),
      extensionDialogs: [],
      programStatus: { setBlocked() {} },
      disposeActiveSelector() {},
      pushExtensionDialog: InteractiveMode.prototype.pushExtensionDialog,
      removeExtensionDialog: InteractiveMode.prototype.removeExtensionDialog,
      showTopExtensionDialog: InteractiveMode.prototype.showTopExtensionDialog,
    };
    const custom = (factory, options) =>
      InteractiveMode.prototype.showExtensionCustom.call(host, factory, options);
    const unused = async () => undefined;
    const ui = { custom, input: unused, select: unused, confirm: unused, editor: unused };
    promptQueue({ on: (_event, handler) => handler({}, { mode: "tui", hasUI: true, ui }) });
    const h = fixture(t, { ui });
    const paint = (pane) => pane.render(120).map(stripTerminalSequences).join("\n");
    const opening = h.open();
    await tick();
    const original = host.extensionDialogs[0].component;
    paint(original);
    tui.handleTerminalInput("m");
    tui.handleTerminalInput("unsent watchdog draft");
    assert.match(paint(original), /unsent watchdog draft/);

    // An independent UI context can stack a native dialog above the queue slot.
    let endSibling;
    const sibling = { render: () => ["another dialog"], invalidate() {} };
    const stacked = custom((_tui, _theme, _keys, done) => {
      endSibling = done;
      return sibling;
    });
    t.after(() => endSibling?.());
    await tick();
    assert.equal(host.extensionDialogs.length, 2);
    t.mock.timers.tick(600_000);
    // A permission event during teardown must not turn the already closed pane
    // into a permission yield. The queue triggered ordinary native dismissal.
    if (lateApproval) showApproval(h.bus, "late-ask");
    await opening;
    if (lateApproval) closeApproval(h.bus, "late-ask");
    t.mock.timers.tick(1);
    await tick();
    assert.equal(original.isOpen(), false);
    assert.equal(host.extensionDialogs.length, 1);
    assert.equal(host.extensionDialogs[0].component, sibling);
    assert(h.notices.some(({ message }) => message.includes("PromptQueueStallError")));

    endSibling();
    await stacked;
    const reopening = h.open();
    await tick();
    const reopened = host.extensionDialogs[0].component;
    assert.notEqual(reopened, original);
    assert.doesNotMatch(paint(reopened), /unsent watchdog draft/);
    tui.handleTerminalInput("\r");
    assert.deepEqual(h.sent, []);
    h.panels.dispose();
    await reopening;
  });

test("a docked yield never restores a draft onto a replacement Run", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = fixture(t);
  h.click("b");
  h.compose("for the original task");
  showApproval(h.bus, "ask");
  await tick();
  h.agents[1].view = { ...h.agents[1].view, run_id: "replacement-run-b", task: 2 };
  closeApproval(h.bus, "ask");
  t.mock.timers.tick(1);
  await tick();
  assert.doesNotMatch(h.footer(), /for the original task|^› /);
  h.pane().handleInput("\r");
  assert.deepEqual(h.sent, []);
});

for (const [failure, reason] of [
  ["DELEGATION_OFF", "delegation is off"],
  ["RUN_INPUT_CLOSED", "not accepting input"],
  ["INPUT_LIMIT", "input limit"],
  ["INVALID_MESSAGE", "empty or longer than 16223 characters"],
])
  for (const brokenNotify of [false, true])
    test(`message rejection keeps the draft and explains ${failure} (broken notify=${brokenNotify})`, async (t) => {
      const h = fixture(t, { failure, brokenNotify });
      const opening = h.open();
      h.compose("keep the refused message");
      assert.doesNotThrow(() => h.pane().handleInput("\r"));
      assert.deepEqual(h.sent, [["run-a", "keep the refused message"]]);
      assert.equal(h.wakes, 0);
      assert.match(h.draft(), /keep the refused message/);
      assert.match(h.heading(), /Enter send · Esc discard/);
      assert.equal(h.notices.at(-1).kind, "warning");
      assert(h.notices.at(-1).message.includes(reason));
      assert.match(h.notices.at(-1).message, /Your text is kept/);
      h.panels.dispose();
      await opening;
    });

for (const brokenNotify of [false, true])
  for (const brokenWake of [false, true])
    test(`accepted user input is never resent after display errors (notify=${brokenNotify}, wake=${brokenWake})`, async (t) => {
      const h = fixture(t, { brokenNotify, brokenWake });
      const opening = h.open();
      h.compose("one user correction");
      assert.doesNotThrow(() => h.pane().handleInput("\r"));
      assert.doesNotMatch(h.footer(), /^› |one user correction/);
      h.pane().handleInput("\r");
      assert.deepEqual(h.sent, [["run-a", "one user correction"]]);
      assert.equal(h.wakes, 1);
      assert.match(h.notices.at(-1).message, /^Message queued.*delivery is not confirmed/);
      assert.equal(h.notices.at(-1).kind, brokenWake ? "warning" : "info");
      if (brokenWake) assert.match(h.notices.at(-1).message, /display refresh failed/);
      h.panels.dispose();
      await opening;
    });

for (const keybindings of [undefined, null])
  test(`pane keys survive a missing host keybinding registry (${String(keybindings)})`, async (t) => {
    const h = fixture(t, { keybindings, stop: true });
    const opening = h.open();
    assert.match(h.menu(), /Expand tools/);
    h.pane().handleInput("t");
    assert.match(h.menu(), /Collapse tools/);
    h.pane().handleInput("t");
    assert.match(h.menu(), /Expand tools/);
    h.pane().handleInput("l");
    h.compose("steers the selected agent");
    h.pane().handleInput("\r");
    assert.deepEqual(h.sent, [["run-b", "steers the selected agent"]]);
    // Stop stays deliberate: arming then Esc cancels without a cancellation.
    // S arms only from painted geometry, and the fixture's requestRender is a
    // no-op, so the post-send paint -- which must offer Stop again once
    // message mode ends -- is also what makes arming possible.
    assert.match(h.footer(), /\bstop\b/);
    h.pane().handleInput("s");
    assert.match(h.footer(), /confirm stop/);
    h.pane().handleInput("\x1b");
    assert.deepEqual(h.stopped, []);
    assert.equal(h.pane().isOpen(), true);
    h.pane().handleInput("\x1b");
    await tick();
    assert.equal(h.pane().isOpen(), false);
    assert.deepEqual(h.sent, [["run-b", "steers the selected agent"]]);
    assert.deepEqual(h.stopped, []);
    h.panels.dispose();
    await opening;
  });

test("an exact host tools-expand binding is honored when the registry is present", async (t) => {
  const seen = [];
  const h = fixture(t, {
    keybindings: {
      matches(data, binding) {
        seen.push([data, binding]);
        return binding === "app.tools.expand" && data === "expand!";
      },
    },
  });
  const opening = h.open();
  assert.match(h.menu(), /Expand tools/);
  h.pane().handleInput("t");
  assert.match(h.menu(), /Collapse tools/);
  h.pane().handleInput("t");
  assert.match(h.menu(), /Expand tools/);
  h.pane().handleInput("expand!");
  assert.match(h.menu(), /Collapse tools/);
  h.pane().handleInput("x");
  assert.match(h.menu(), /Collapse tools/);
  assert.deepEqual(seen.at(-1), ["x", "app.tools.expand"]);
  h.panels.dispose();
  await opening;
});
