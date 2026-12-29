import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createEventBus, initTheme, SessionManager } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { SubagentsWidget } from "../../../dist/packages/steward/ui/subagents-widget.js";
import { TranscriptContent } from "../../../dist/packages/steward/ui/transcript.js";
import { ChildActivityRegistry } from "../../../dist/packages/steward/runtime/activity-observer.js";
import { spec } from "../../support/controller-fixture.mjs";
import { panelChrome } from "../../../packages/joinery/controls.ts";
const panelChromeCloseHit = panelChrome.closeHit;

initTheme(undefined, false);
const tick = () => new Promise((resolve) => setImmediate(resolve));
const theme = { fg: (_color, text) => text, bold: (text) => text };
import { PanelCoordinator } from "../../../dist/packages/steward/ui/panel-coordinator.js";
import {
  PARENT_SESSION,
  parentSession,
  showApproval,
  closeApproval,
} from "../../support/approval-ui.mjs";
import { APPROVAL_UI_EVENT } from "../../../src/shared/ui-prompt-observer.mjs";
import {
  DELEGATION_INDICATOR,
  FOOTER_INDICATOR_CLICK_EVENT,
} from "../../../src/shared/overlay-protocol.mjs";

function panelFixture(t, { agents = [], notify = () => {}, custom, bus = createEventBus() } = {}) {
  const shortcuts = new Map();
  let clicked;
  const widget = {
    agents: () => agents,
    onOpen(handler) {
      clicked = handler;
    },
  };
  const panels = new PanelCoordinator({
    pi: { events: bus, registerShortcut: (name, spec) => shortcuts.set(name, spec) },
    widget,
    ready: () => true,
  });
  const ctx = { mode: "tui", ui: { notify, custom }, sessionManager: parentSession };
  panels.attachHost(ctx, bus);
  t.after(() => panels.dispose());
  return { panels, shortcuts, bus, ctx, click: (id) => clicked?.(id), bound: () => !!clicked };
}

test("the delegation status claims only its own session's footer clicks", (t) => {
  const notices = [];
  const h = panelFixture(t, { notify: (message) => notices.push(message) });
  const click = (sessionId) => {
    const event = { key: DELEGATION_INDICATOR, sessionId, handled: false };
    h.bus.emit(FOOTER_INDICATOR_CLICK_EVENT, event);
    return event.handled;
  };
  assert.equal(click("another-session"), false);
  assert.deepEqual(notices, [], "another session's click opens nothing here");
  assert.equal(click(PARENT_SESSION), true);
});

test("Alt+S accounts for a missing Steward command without guessing its name", (t) => {
  const notices = [];
  const { panels, shortcuts, ctx } = panelFixture(t, {
    notify: (message) => notices.push(message),
  });
  const open = () => shortcuts.get("alt+s").handler(ctx);
  open();
  panels.attachDelegation({ routing: { subscribe: () => () => {} } });
  open();
  assert.match(notices[0], /panel is unavailable/u);
  assert.match(notices[1], /needs fullscreen Pi/u);
  for (const notice of notices) {
    assert.match(notice, /\bif\b.*picker.*Steward.*\bon\b.*\boff\b/iu);
    assert.doesNotMatch(notice, /\/alehouse-delegation\b/u);
  }
});

test("a coordinator rejects every second host attachment without orphaning its first binding", async (t) => {
  const bus = createEventBus(),
    on = bus.on.bind(bus);
  let subscriptions = 0,
    active = 0,
    notices = 0,
    foreignSubscriptions = 0;
  bus.on = (channel, listener) => {
    subscriptions++;
    active++;
    const off = on(channel, listener);
    return () => {
      active--;
      off();
    };
  };
  const h = panelFixture(t, {
    bus,
    notify() {
      notices++;
    },
  });
  const foreign = {
    on() {
      foreignSubscriptions++;
      return () => {};
    },
  };
  assert.equal(
    active,
    3,
    "the approval ledger from construction, plus one approval-ui and one footer-click subscription",
  );
  for (const [ctx, events] of [
    [h.ctx, bus],
    [h.ctx, foreign],
    [
      {
        mode: "tui",
        ui: {
          notify() {
            assert.fail("host was replaced");
          },
        },
      },
      foreign,
    ],
  ]) {
    assert.throws(() => h.panels.attachHost(ctx, events), /PANEL_HOST_ALREADY_ATTACHED/);
    assert.equal(subscriptions, 3);
    assert.equal(active, 3);
    assert.equal(foreignSubscriptions, 0);
  }
  h.click("a");
  await tick();
  assert.equal(notices, 1, "the original widget callback and host are still bound");
  h.panels.dispose();
  assert.equal(active, 0);
  assert.equal(h.bound(), false);
  assert.throws(() => h.panels.attachHost(h.ctx, bus), /PANEL_HOST_ALREADY_ATTACHED/);
  assert.equal(subscriptions, 3);
  assert.equal(h.bound(), false);
});

for (const empty of [false, true])
  for (const brokenNotification of [false, true]) {
    test(`Alt+A returns an observed Promise (empty=${empty}, broken notify=${brokenNotification})`, async (t) => {
      const notification = new Error("NOTIFY_FAILED"),
        notices = [];
      const h = panelFixture(t, {
        agents: empty ? [] : [{ agent_id: "a" }],
        custom: async () => {
          throw new Error("CUSTOM_FAILED");
        },
        notify(message) {
          notices.push(message);
          if (brokenNotification) throw notification;
        },
      });
      const opening = h.shortcuts.get("alt+a").handler();
      assert(
        opening instanceof Promise,
        "the SDK, not a detached catch, observes notification failures",
      );
      if (brokenNotification) await assert.rejects(opening, (error) => error === notification);
      else await opening;
      assert(notices.some((message) => message.includes(empty ? "No agents" : "CUSTOM_FAILED")));
    });
  }

for (const hostileError of [false, true])
  test(`row-click final observer cannot reject (hostile error=${hostileError})`, async (t) => {
    let reported = 0;
    const failure = hostileError
      ? {
          toString() {
            throw new Error("FORMAT_FAILED");
          },
        }
      : new Error("NOTIFY_FAILED");
    const h = panelFixture(t, {
      agents: [{ agent_id: "a" }],
      custom: async () => {
        throw new Error("CUSTOM_FAILED");
      },
      notify() {
        reported++;
        throw failure;
      },
    });
    assert.equal(h.click("a"), undefined, "mouse callbacks have no Promise consumer");
    await tick();
    await tick(); // node:test fails on unhandled rejections, including after test completion.
    assert.equal(
      reported,
      hostileError ? 1 : 2,
      "the last observer contains formatting as well as notifier failures",
    );
  });

test("row-click on an open pane observes synchronous close and notification failures", async (t) => {
  let reports = 0;
  const h = panelFixture(t, {
    agents: [{ agent_id: "a" }],
    custom(factory) {
      return new Promise((resolve) =>
        factory({ terminal: { columns: 100, rows: 40 }, requestRender() {} }, theme, {}, () => {
          resolve();
          throw new Error("CLOSE_FAILED");
        }),
      );
    },
    notify() {
      reports++;
      throw new Error("NOTIFY_FAILED");
    },
  });
  const opening = h.shortcuts.get("alt+a").handler();
  assert.doesNotThrow(() => h.click("a"));
  await opening;
  await tick();
  assert.equal(
    reports,
    1,
    "the void callback has a non-throwing final observer even without mounting again",
  );
});

test("docked yield observes reopen rejection and disposal cancels a pending reopen timer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  let calls = 0,
    reports = 0;
  const tui = { terminal: { columns: 100, rows: 40 }, requestRender() {} };
  const h = panelFixture(t, {
    agents: [{ agent_id: "a" }],
    custom(factory) {
      if (++calls === 2) return Promise.reject(new Error("REOPEN_FAILED"));
      return new Promise((resolve) => factory(tui, theme, {}, resolve));
    },
    notify() {
      reports++;
      throw new Error("NOTIFY_FAILED");
    },
  });
  const opening = h.shortcuts.get("alt+a").handler();
  showApproval(h.bus, "first");
  await opening;
  closeApproval(h.bus, "first");
  t.mock.timers.tick(1);
  await tick();
  await tick();
  assert.equal(calls, 2);
  assert.equal(reports, 2);
  const again = h.shortcuts.get("alt+a").handler();
  showApproval(h.bus, "second");
  await again;
  closeApproval(h.bus, "second");
  h.panels.dispose();
  t.mock.timers.tick(1000);
  await tick();
  assert.equal(calls, 3, "shutdown must cancel the deferred reopen, not create another pane");
  assert.equal(h.bound(), false);
});

test("panel disposal tries every unsubscriber and closes a throwing pane before detaching", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
  const bus = createEventBus(),
    originalOn = bus.on.bind(bus),
    unbound = [];
  bus.on = (channel, handler) => {
    const off = originalOn(channel, handler);
    return () => {
      unbound.push(channel);
      off();
      throw new Error(`UNSUBSCRIBE_FAILED:${channel}`);
    };
  };
  let renders = 0,
    doneCalls = 0;
  const h = panelFixture(t, {
    bus,
    agents: [{ agent_id: "a" }],
    notify() {
      throw new Error("NOTIFY_FAILED");
    },
    custom(factory) {
      return new Promise((resolve) =>
        factory(
          {
            terminal: { columns: 100, rows: 40 },
            requestRender() {
              renders++;
            },
          },
          theme,
          {},
          () => {
            doneCalls++;
            resolve();
            throw new Error("DONE_FAILED");
          },
        ),
      );
    },
  });
  const opening = h.shortcuts.get("alt+a").handler();
  t.mock.timers.tick(120);
  assert.equal(renders, 1);
  assert.doesNotThrow(() => h.panels.dispose());
  await opening;
  // The approval ledger, then the host's footer-click and approval-ui subscriptions.
  assert.deepEqual(unbound, [APPROVAL_UI_EVENT, FOOTER_INDICATOR_CLICK_EVENT, APPROVAL_UI_EVENT]);
  assert.equal(doneCalls, 1);
  assert.equal(h.bound(), false);
  t.mock.timers.tick(1000);
  await h.shortcuts.get("alt+a").handler();
  h.panels.dispose();
  assert.equal(doneCalls, 1);
  assert.deepEqual(
    unbound,
    [APPROVAL_UI_EVENT, FOOTER_INDICATOR_CLICK_EVENT, APPROVAL_UI_EVENT],
    "a second dispose unsubscribes nothing",
  );
  assert.equal(renders, 1);
});

test("an open queued pane follows late child history and streaming without remounting", async (t) => {
  const activities = new ChildActivityRegistry();
  const view = {
    agent_id: "a",
    run_id: "r",
    name: "scout",
    description: "queued fixture",
    status: "queued",
    phase: "queued",
    execution_exited: false,
    finalization_pending: false,
    resident: true,
    resumable: false,
    owner_blocked: false,
    pending_updates: 0,
    elapsed_ms: 1,
    turns: 0,
    max_turns: 8,
    cleanup_errors: [],
    discarded_inputs: [],
    spec: spec,
  };
  const widget = new SubagentsWidget(
    { listAgents: () => [view], stats: () => ({ resident: 1, cleanup_uncertain: false }) },
    activities.observations,
    (ids) => activities.retain(ids),
  );
  const retained = widget.agents()[0];
  const shortcuts = new Map(),
    bus = createEventBus();
  const panels = new PanelCoordinator({
    pi: { events: bus, registerShortcut: (name, spec) => shortcuts.set(name, spec) },
    widget,
    ready: () => true,
  });
  let pane,
    mounts = 0;
  panels.attachHost(
    {
      mode: "tui",
      sessionManager: parentSession,
      ui: {
        notify() {
          assert.fail("no UI errors expected");
        },
        custom(factory) {
          mounts++;
          return new Promise((resolve) => {
            pane = factory(
              { terminal: { columns: 120, rows: 100 }, requestRender() {} },
              theme,
              {},
              resolve,
            );
          });
        },
      },
    },
    bus,
  );
  t.after(() => {
    panels.dispose();
    widget.dispose();
    activities.clear();
  });
  const opening = shortcuts.get("alt+a").handler();
  assert.match(pane.render(120).join("\n"), /queued/);
  assert.equal(retained.entries(), undefined);
  view.status = "running";
  view.phase = "initializing";
  const child = activities.track("a", spec.cwd),
    handlers = new Map();
  child.extension({ on: (event, handler) => handlers.set(event, handler) });
  assert.doesNotThrow(() => pane.render(120)); // Observer exists, SDK session not bound yet.
  const sessionManager = SessionManager.inMemory(spec.cwd);
  const user = sessionManager.appendMessage({
    role: "user",
    content: "LATE_CHILD_HISTORY",
    timestamp: 0,
  });
  handlers.get("session_start")({}, { sessionManager });
  view.phase = "streaming";
  const draft = {
    role: "assistant",
    content: [{ type: "text", text: "LATE_CHILD_STREAM" }],
    stopReason: "pending",
  };
  handlers.get("message_update")({
    message: draft,
    assistantMessageEvent: {
      type: "text_delta",
      contentIndex: 0,
      partial: draft,
      delta: "LATE_CHILD_STREAM",
    },
  });
  assert.deepEqual(retained.entries(), sessionManager.getEntries());
  assert.equal(retained.inFlight(), draft);
  // Match the scrolling body between the title and the bottom dock's plain
  // separator, not the title or the dock's activity-free metrics row.
  const transcript = () => {
    const rows = pane.render(120).map(stripTerminalSequences);
    const rule = rows.findLastIndex((row) => /^─+$/.test(row));
    return rows.slice(1, rule === -1 ? rows.length - 1 : rule).join("\n");
  };
  assert.match(transcript(), /LATE_CHILD_HISTORY/);
  assert.match(transcript(), /LATE_CHILD_STREAM/);
  sessionManager.appendMessage({ ...draft, stopReason: "stop" });
  handlers.get("message_end")({ message: draft });
  assert.equal(
    transcript().match(/LATE_CHILD_STREAM/g)?.length,
    1,
    "settlement does not duplicate the live tail",
  );
  const failed = sessionManager.appendMessage({
    role: "assistant",
    stopReason: "error",
    timestamp: 1,
    content: [{ type: "text", text: "FAILED_ATTEMPT_STAYS_VISIBLE" }],
    errorMessage: "retryable fixture",
  });
  sessionManager.appendContextEdit(failed, null);
  sessionManager.appendContextEdit(user, { content: "MODEL_ONLY_REPLACEMENT" });
  sessionManager.appendMessage({
    role: "assistant",
    stopReason: "stop",
    timestamp: 2,
    content: [{ type: "text", text: "SUCCESSFUL_RETRY" }],
  });
  assert.match(
    transcript(),
    /FAILED_ATTEMPT_STAYS_VISIBLE/,
    "context omission is not transcript deletion",
  );
  assert.match(
    transcript(),
    /LATE_CHILD_HISTORY/,
    "raw user text stays visible after a context edit",
  );
  assert.doesNotMatch(transcript(), /MODEL_ONLY_REPLACEMENT/);
  assert.match(transcript(), /SUCCESSFUL_RETRY/);
  assert.equal(mounts, 1);
  pane.handleInput("\x1b");
  await opening;
  const reopening = shortcuts.get("alt+a").handler();
  assert.equal(mounts, 2);
  // A fresh transcript must also use raw text, not just retain an older cached
  // user component after the SDK's model projection replaced its content.
  assert.match(transcript(), /LATE_CHILD_HISTORY/);
  assert.doesNotMatch(transcript(), /MODEL_ONLY_REPLACEMENT/);
  assert.match(transcript(), /FAILED_ATTEMPT_STAYS_VISIBLE/);
  panels.dispose();
  await reopening;
});

function detailRosterPanels(
  t,
  {
    mode = "regular",
    ids = ["a"],
    runs = false,
    dequeue,
    closeFailure,
    notificationFailure,
    prompts,
    overlayFailure,
  } = {},
) {
  const agentView = (id) => ({
    owner_id: "owner",
    generation: "generation",
    task: 1,
    agent_id: id,
    run_id: `run-${id}`,
    name: `agent-${id}`,
    description: "roster fixture",
    status: "completed",
    phase: "settled",
    execution_exited: true,
    finalization_pending: false,
    resident: true,
    resumable: true,
    owner_blocked: false,
    pending_updates: 0,
    elapsed_ms: 1,
    turns: 1,
    max_turns: 8,
    cleanup_errors: [],
    discarded_inputs: [],
    spec: spec,
  });
  const views = ids.map(agentView);
  const widget = new SubagentsWidget({
    listAgents: () => views,
    stats: () => ({
      resident: views.filter((view) => view.resident).length,
      cleanup_uncertain: false,
    }),
  });
  widget.setUi({}); // Projection updates work without mounting or painting a widget.
  const shortcuts = new Map(),
    bus = createEventBus(),
    settlements = [],
    hidden = [],
    mounts = [],
    notices = [];
  let pane,
    closes = 0;
  // Fullscreen, the pane floats on the captured renderer; regular, it docks
  // through ui.custom. Both record a mount and settle once as "done".
  let refuseOverlay = overlayFailure;
  const renderer = {
    mode,
    terminal: { columns: 120, rows: 100 },
    layers: [],
    popped: 0,
    requestRender() {},
    showOverlay(component, options) {
      if (refuseOverlay) {
        const error = refuseOverlay;
        refuseOverlay = undefined;
        throw error;
      }
      const layer = { component };
      renderer.layers.push(layer);
      const own = typeof component.attachBackdrop === "function";
      if (own) {
        mounts.push({ overlay: true, options });
        pane = component;
      }
      return {
        hide() {
          const index = renderer.layers.indexOf(layer);
          if (index >= 0) renderer.layers.splice(index, 1);
          if (!own) return;
          closes++;
          settlements.push("done");
          if (closeFailure) throw closeFailure;
        },
        setHidden: (value) => hidden.push(value),
      };
    },
    hideOverlay() {
      renderer.popped++;
      renderer.layers.pop();
    },
  };
  const panels = new PanelCoordinator({
    pi: {
      events: bus,
      registerShortcut: (name, spec) => shortcuts.set(name, spec),
      // Pi's ui_prompt_start/end, when a case drives them.
      ...(prompts && {
        on: (name, handler) => {
          prompts.on(name, handler);
          return () => prompts.off(name, handler);
        },
      }),
    },
    widget,
    ready: () => true,
  });
  panels.attachHost(
    {
      mode: "tui",
      sessionManager: parentSession,
      ui: {
        notify(message) {
          notices.push(message);
          if (notificationFailure) throw notificationFailure;
        },
        theme,
        setWidget: (_key, factory) => factory?.(renderer),
        async custom(factory, options) {
          mounts.push(options);
          if (dequeue) await dequeue;
          return new Promise((resolve) => {
            pane = factory(renderer, theme, {}, () => {
              closes++;
              settlements.push("done");
              resolve();
              if (closeFailure) throw closeFailure;
            });
          });
        },
      },
    },
    bus,
    runs
      ? {
          reader: {
            identity: views[0],
            listRuns: () => views.slice(),
            view: (id) => views.find((view) => view.run_id === id),
          },
        }
      : undefined,
  );
  t.after(() => {
    panels.dispose();
    widget.dispose();
    if (!closeFailure && !notificationFailure && !overlayFailure)
      assert.deepEqual(notices, [], "no unexpected UI failures");
  });
  return {
    panels,
    widget,
    views,
    bus,
    renderer,
    settlements,
    hidden,
    mounts,
    notices,
    open: () => shortcuts.get("alt+a").handler(),
    refresh: () => widget.wake(),
    admit: (id) => views.push(agentView(id)),
    key: (data) => pane.handleInput(data),
    render: (width = 120) => pane.render(width).join("\n"),
    mouse: (event) => pane.handleMouse(event),
    get closes() {
      return closes;
    },
  };
}

for (const mode of ["regular", "fullscreen"])
  for (const width of [undefined, 8, 120]) {
    test(`the ${mode} Agents panel closes on roster refresh without painting (width=${width ?? "unpainted"})`, async (t) => {
      const h = detailRosterPanels(t, { mode }),
        opening = h.open();
      assert.equal(h.mounts[0].overlay, mode === "fullscreen");
      h.refresh();
      if (width !== undefined) h.render(width);
      h.views[0].resident = false;
      assert.equal(h.widget.agents().length, 0);
      if (width !== undefined) {
        h.render(width);
        h.render(width);
      }
      assert.equal(h.closes, 0, "projection reads and paints cannot settle ui.custom");
      assert.deepEqual(h.settlements, []);
      h.refresh(); // Tool-result wake, not a terminal paint or an animation timer.
      assert.equal(h.closes, 1);
      assert.deepEqual(h.settlements, ["done"], "auto-close uses the ordinary close path");
      h.refresh();
      await opening;
      await tick();
      assert.equal(h.closes, 1);
      assert.equal(h.mounts.length, 1, "empty-roster close must not reopen the pane");
    });
  }

test("a roster refresh cannot cancel direct Runs while the dock is queued", async (t) => {
  const queue = Promise.withResolvers();
  const h = detailRosterPanels(t, { runs: true, dequeue: queue.promise });
  h.views[0].resident = false;
  const opening = h.open();
  h.refresh();
  queue.resolve();
  await tick();
  assert.match(h.render(), /Runs[\s\S]*agent-a #1/);
  assert.equal(h.closes, 0);
  h.key("\x1b");
  await opening;
});

test("queued direct Runs vacates the prompt slot and returns after approval", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const queue = Promise.withResolvers();
  const h = detailRosterPanels(t, { runs: true, dequeue: queue.promise });
  h.views[0].resident = false;
  const opening = h.open();
  showApproval(h.bus, "queued");
  queue.resolve();
  await tick();
  assert.equal(h.closes, 1, "the cancelled request settles as soon as Pi supplies done");
  await opening;
  t.mock.timers.tick(1);
  assert.equal(h.mounts.length, 1, "no reopen over the approval");
  closeApproval(h.bus, "queued");
  t.mock.timers.tick(1);
  await tick();
  assert.equal(h.mounts.length, 2);
  assert.match(h.render(), /Runs[\s\S]*agent-a #1/);
});

test("direct Runs stays direct when approval ends and an Agent arrives before dequeue", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const queue = Promise.withResolvers();
  const h = detailRosterPanels(t, { runs: true, dequeue: queue.promise });
  h.views[0].resident = false;
  const opening = h.open();
  showApproval(h.bus, "queued");
  closeApproval(h.bus, "queued");
  h.admit("b");
  h.refresh();
  queue.resolve();
  await opening;
  t.mock.timers.tick(1);
  await tick();
  assert.match(h.render(), /Runs[\s\S]*agent-b #1[\s\S]*Esc close/);
  h.key("\x1b");
  assert.equal(h.closes, 2, "no Agent Detail layer was opened");
});

test("a new Agent during approval does not give direct Runs a back layer", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = detailRosterPanels(t, { runs: true });
  h.views[0].resident = false;
  const opening = h.open();
  assert.match(h.render(), /Esc close/);
  showApproval(h.bus, "direct");
  await opening;
  h.admit("b");
  h.refresh();
  closeApproval(h.bus, "direct");
  t.mock.timers.tick(1);
  assert.match(h.render(), /agent-b #1[\s\S]*▸.*agent-a #1[\s\S]*Esc close/);
  h.key("\x1b");
  assert.equal(h.closes, 2, "Esc closes rather than entering the new Agent's Detail");
});

test("approval restores the selected Run independently of the Agent to return to", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = detailRosterPanels(t, { runs: true, ids: ["a", "b"] });
  const opening = h.open();
  h.key("\t");
  assert.match(h.render(), /^agent-b/);
  h.key("r");
  assert.match(h.render(), /▸.*agent-b #1/);
  h.key("\x1b[B");
  assert.match(h.render(), /▸.*agent-a #1/);
  showApproval(h.bus, "from-detail");
  await opening;
  h.admit("c");
  h.refresh();
  closeApproval(h.bus, "from-detail");
  t.mock.timers.tick(1);
  assert.match(h.render(), /▸.*agent-a #1[\s\S]*Esc back/);
  h.key("\x1b");
  assert.match(h.render(), /^agent-b/);
});

test("Runs drops only departed Agents' transcripts without another Detail paint", async (t) => {
  const h = detailRosterPanels(t, { runs: true, ids: ["a", "b"] });
  h.views[0].status = "failed";
  const frames = t.mock.method(TranscriptContent.prototype, "frame");
  const opening = h.open();
  assert.match(h.render(), /^agent-a/);
  const a = t.mock.method(frames.mock.calls.at(-1).this, "dispose");
  h.key("\t");
  assert.match(h.render(), /^agent-b/);
  const source = frames.mock.calls.at(-1).this;
  const b = t.mock.method(source, "dispose");
  const messages = [{ role: "user", content: "line\n".repeat(120), timestamp: 0 }];
  t.mock.method(source.options.source, "messages", () => messages);
  h.render();
  h.key("\x1b[A");
  h.render();
  const detail = h.panels.agentsPanel.agentDetailView;
  h.key("r");
  assert.match(h.render(), /▸.*agent-b #1/);

  h.views[0].resident = false;
  h.refresh();
  assert.equal(b.mock.callCount(), 0, "the selected Agent is still resident");
  assert.equal(detail.transcriptRead?.source, source);
  h.views[1].resident = false;
  h.refresh();
  assert.equal(b.mock.callCount(), 1);
  assert.ok(!detail.transcriptRead, "the read anchor must not retain the transcript");
  assert.equal(a.mock.callCount(), 0, "a released failure is still inspectable");
  for (let turn = 0; turn < 3; turn++) h.widget.onTurnStart();
  assert.equal(a.mock.callCount(), 1, "the diagnostic linger expired");
  assert.match(h.render(), /▸.*agent-b #1[\s\S]*Esc close/);
  h.key("\x1b");
  await opening;
  assert.equal(a.mock.callCount(), 1);
  assert.equal(b.mock.callCount(), 1);
});

test("Runs reads the return hint from roster updates, not repeated detail projections", async (t) => {
  const h = detailRosterPanels(t, { runs: true });
  const opening = h.open();
  h.render();
  h.key("r");
  const snapshots = t.mock.method(h.widget, "presentationAgents");
  const reads = t.mock.method(h.widget, "agents");
  assert.match(h.render(), /Esc back/);
  h.views[0].resident = false;
  h.refresh();
  assert.match(h.render(), /Esc close/);
  assert.equal(snapshots.mock.callCount(), 0);
  assert.equal(reads.mock.callCount(), 0);

  h.admit("b"); // Ahead of the next roster update, the old hint is no longer authoritative.
  h.key("\x1b");
  assert.equal(h.closes, 0);
  assert.match(h.render(), /agent-b/);
  h.key("r");
  assert.match(h.render(), /Esc back/, "the newer projection updates the hint");
  h.views[1].resident = false;
  h.key("\x1b");
  assert.equal(h.closes, 1, "Esc rechecks a release before the next roster update");
  await opening;
});

test("the centered Agents panel close button settles the pane once, on release", async (t) => {
  const h = detailRosterPanels(t, { mode: "fullscreen" }),
    opening = h.open();
  assert.match(h.render(80), /✕/u);
  const { x, y } = panelChromeCloseHit(80);
  h.mouse({ type: "press", button: "left", x, y });
  assert.deepEqual(h.settlements, []);
  h.mouse({ type: "release", button: "left", x, y });
  assert.deepEqual(h.settlements, ["done"]);
  await opening;
});

test("empty-roster auto-close contains a throwing close callback and a throwing error notifier", async (t) => {
  const h = detailRosterPanels(t, {
      closeFailure: new Error("AUTO_CLOSE_FAILED"),
      notificationFailure: new Error("NOTIFY_FAILED"),
    }),
    opening = h.open();
  h.views[0].resident = false;
  assert.doesNotThrow(() => h.refresh());
  assert.equal(h.closes, 1);
  assert.deepEqual(h.settlements, ["done"]);
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0], /AUTO_CLOSE_FAILED/);
  await opening;
});

test("a transient empty projection cannot close a pane whose next roster refresh has an Agent", async (t) => {
  const h = detailRosterPanels(t),
    opening = h.open();
  h.views[0].resident = false;
  h.render();
  h.views[0].resident = true;
  h.refresh();
  await tick();
  assert.equal(h.closes, 0);
  assert.deepEqual(h.settlements, []);
  assert.match(h.render(), /agent-a/);
  h.views[0].resident = false;
  h.refresh();
  assert.equal(h.closes, 1);
  await opening;
});

test("disposing the coordinator detaches empty-roster refreshes", async (t) => {
  const h = detailRosterPanels(t, { mode: "fullscreen" }),
    opening = h.open();
  h.panels.dispose();
  assert.equal(h.closes, 1, "disposal itself closes the mounted pane");
  const settled = [...h.settlements];
  h.views[0].resident = false;
  h.refresh();
  await tick();
  await opening;
  assert.equal(h.closes, 1, "later roster refreshes cannot close again after disposal");
  assert.deepEqual(h.settlements, settled, "no late settlement through the retired host");
  assert.equal(h.mounts.length, 1);
});

test("losing the selected resident keeps the pane open until the last inspectable failure expires", async (t) => {
  const h = detailRosterPanels(t, { ids: ["a", "b"] }),
    opening = h.open();
  h.views[1].resident = false;
  h.views[1].status = "failed";
  assert.match(h.render(), /agent-a/);
  h.views[0].resident = false;
  h.refresh();
  assert.deepEqual(
    h.widget.agents().map((agent) => agent.agent_id),
    ["b"],
  );
  assert.match(h.render(), /agent-b/, "selection falls back to the remaining inspectable Agent");
  assert.equal(h.closes, 0, "zero residents is not the same as an empty inspectable roster");
  assert.deepEqual(h.settlements, []);
  for (let turn = 0; turn < 3; turn++) h.widget.onTurnStart();
  assert.equal(h.closes, 1, "failure-linger expiration closes without another paint");
  await opening;
});

test("the Agents panel stays open for an inspectable Agent without a transcript", async (t) => {
  const h = detailRosterPanels(t, { mode: "fullscreen" }),
    opening = h.open();
  assert.equal(h.widget.agents()[0].entries(), undefined, "the child has no bound history");
  h.refresh();
  assert.match(h.render(), /agent-a/);
  h.refresh();
  assert.equal(h.closes, 0);
  assert.deepEqual(h.settlements, []);
  h.panels.dispose();
  await opening;
});

test("a floating empty pane waits for the permission decision, then closes without painting", async (t) => {
  const h = detailRosterPanels(t, { mode: "fullscreen" }),
    opening = h.open();
  showApproval(h.bus, "empty-roster-ask");
  assert.deepEqual(h.hidden, [], "a floating pane stays mounted; Joinery steps it aside");
  assert.equal(h.closes, 0);
  h.views[0].resident = false;
  h.refresh();
  assert.equal(h.closes, 0, "the pending ask wins over the roster close");
  assert.deepEqual(h.settlements, []);
  closeApproval(h.bus, "empty-roster-ask");
  assert.deepEqual(h.hidden, []);
  assert.equal(h.closes, 1, "the still-empty pane closes as permission UI settles");
  await opening;
});

test("a docked permission yield silently abandons reopening when the last Agent was released", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const h = detailRosterPanels(t),
    opening = h.open();
  showApproval(h.bus, "docked-empty-roster");
  assert.equal(h.closes, 1);
  await opening;
  h.views[0].resident = false;
  h.refresh();
  closeApproval(h.bus, "docked-empty-roster");
  t.mock.timers.tick(1);
  await tick();
  assert.equal(h.mounts.length, 1, "automatic restoration never queues a new empty pane");
  assert.deepEqual(h.notices, [], "an automatic restore is not an explicit inspect request");
  assert.equal(h.closes, 1);
});

test("a docked permission yield reopens only after Pi reports its prompt span ended", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const prompts = new EventEmitter();
  const h = detailRosterPanels(t, { prompts }),
    opening = h.open();
  prompts.emit("ui_prompt_start"); // The pane's own ui.custom span.
  showApproval(h.bus, "docked-span");
  assert.equal(h.closes, 1);
  await opening;
  // The ask is answered, but Pi has not yet reported the span's end: a Pi
  // dialog may still be on screen.
  closeApproval(h.bus, "docked-span");
  t.mock.timers.tick(1);
  await tick();
  assert.equal(h.mounts.length, 1, "no reopen over a possible Pi dialog");
  prompts.emit("ui_prompt_end");
  t.mock.timers.tick(1);
  await tick();
  assert.equal(h.mounts.length, 2, "the pane comes back once the span ends");
});

test("a floating pane removes only its own overlay, once, even under a newer one", async (t) => {
  const h = detailRosterPanels(t, { mode: "fullscreen" }),
    opening = h.open();
  assert.equal(h.mounts.length, 1);
  const pane = h.renderer.layers[0].component;
  const newer = { render: () => ["newer"], invalidate() {} };
  h.renderer.showOverlay(newer, {});
  pane.handleInput("\x1b");
  await opening;
  assert.deepEqual(
    h.renderer.layers.map(({ component }) => component),
    [newer],
    "the newer overlay stays",
  );
  assert.equal(h.renderer.popped, 0, "never the topmost overlay by position");
  assert.equal(h.closes, 1);
  h.panels.dispose();
  assert.equal(h.closes, 1, "a later teardown does not remove it again");
});

test("a renderer that refuses the floating pane is reported, and the next open works", async (t) => {
  const h = detailRosterPanels(t, {
    mode: "fullscreen",
    overlayFailure: new Error("OVERLAY_FAILED"),
  });
  await h.open();
  assert.equal(h.notices[0], "The Agents panel could not open: Error: OVERLAY_FAILED");
  assert.deepEqual(h.renderer.layers, []);
  assert.equal(h.mounts.length, 0);
  const opening = h.open();
  assert.equal(h.mounts.length, 1, "the failed attempt left nothing open");
  h.panels.dispose();
  await opening;
  assert.equal(h.closes, 1);
});
