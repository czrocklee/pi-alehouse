import assert from "node:assert/strict";
import test from "node:test";
import { STATS_SOURCE_ATTACH } from "../../../src/shared/stats-protocol.mjs";
import { userStopMessage } from "../../../dist/packages/steward/runtime/user-stop.js";
import { StewardSupervision } from "../../../dist/packages/steward/supervision.js";
import { applyPanelAppearance, panelAppearance } from "../../../dist/packages/joinery/controls.js";

const PARENT = "parent-session";

/** The parts of ExtensionAPI supervision touches, recording what it registers. */
function host() {
  const handlers = new Map(),
    shortcuts = new Map(),
    listeners = new Map(),
    sent = [];
  const pi = {
    on(name, handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
    registerShortcut: (key, spec) => shortcuts.set(key, spec),
    sendMessage: (message, options) => sent.push({ message, options }),
    events: {
      on(channel, listener) {
        listeners.set(channel, [...(listeners.get(channel) ?? []), listener]);
        return () =>
          listeners.set(
            channel,
            (listeners.get(channel) ?? []).filter((entry) => entry !== listener),
          );
      },
      emit(channel, data) {
        for (const listener of listeners.get(channel) ?? []) listener(data);
      },
    },
  };
  const fire = (name, event, ctx) => (handlers.get(name) ?? []).map((fn) => fn(event, ctx));
  return { pi, handlers, shortcuts, listeners, sent, fire };
}

const context = (sessionId = PARENT, hasUI = false) => ({
  hasUI,
  mode: hasUI ? "tui" : "print",
  cwd: "/work",
  ui: {},
  sessionManager: { getSessionId: () => sessionId },
});

function session(overrides = {}) {
  const calls = [];
  return {
    calls,
    state: "open",
    stopRun(run_id) {
      calls.push(["stop", run_id]);
      return {
        result: "stop_requested",
        already_stopping: false,
        snapshot: { name: "finch", task: 1, run_id },
      };
    },
    steerRun(run_id, message) {
      calls.push(["steer", run_id, message]);
      return { accepted: true };
    },
    reader: {
      identity: { owner_id: PARENT, generation: "g1" },
      getResult(run_id, options) {
        calls.push(["result", run_id, options]);
        return {
          snapshot: { agent_id: "a1", run_id, phase: "settled" },
          text: "Done.",
          retained_chars: 5,
          total_chars: 9,
          complete: false,
          truncated: true,
          next_cursor: "more",
          result_ref: { truncated: true },
        };
      },
      listAgents: () => [],
      stats: () => ({ resident: 0, cleanup_uncertain: false }),
    },
    ...overrides,
  };
}

test("supervision registers Alt+A, Alt+S and its observers at load, inert until an Owner opens", () => {
  const h = host();
  new StewardSupervision(h.pi);
  assert.deepEqual([...h.shortcuts.keys()], ["alt+a", "alt+s"]);
  // ui_prompt_*: the panels give way to Pi's own dialogs.
  assert.deepEqual([...h.handlers.keys()].sort(), [
    "tool_call",
    "tool_result",
    "turn_start",
    "ui_prompt_end",
    "ui_prompt_start",
  ]);
  assert.deepEqual(h.fire("tool_result", { toolName: "agent_spawn" }), [undefined]);
});

test("supervision attaches once and leaves child usage delivery to Hearth", () => {
  const h = host();
  const supervision = new StewardSupervision(h.pi);
  const open = session();
  assert.equal(supervision.attach(context(), open), true, "a UI-less host needs no view");
  assert.throws(() => supervision.attach(context(), open), /already attached/);
  // A tool result never carries supervision output; usage belongs to Hearth.
  assert.deepEqual(h.fire("tool_result", { toolName: "agent_spawn" }), [undefined]);
  supervision.detach();
});

test("only a UI attach applies the Owner snapshot's panel appearance and beer mugs", (t) => {
  const previous = panelAppearance();
  t.after(() => applyPanelAppearance(previous));
  applyPanelAppearance({ borderLabels: true });
  const presentation = { appearance: { borderLabels: false }, beerMugs: true };
  const headless = new StewardSupervision(host().pi);
  assert.equal(headless.attach(context(), session(), presentation), true);
  assert.equal(panelAppearance().borderLabels, true, "a UI-less host shows no panel");
  assert.equal(headless.widget.beerMugs, false);

  const kept = new StewardSupervision(host().pi);
  kept.attach(context(PARENT, true), session(), {});
  assert.equal(panelAppearance().borderLabels, true, "an omitted choice keeps the current one");
  assert.equal(kept.widget.beerMugs, false);
  kept.detach();

  const shown = new StewardSupervision(host().pi);
  shown.attach(context(PARENT, true), session(), presentation);
  assert.equal(panelAppearance().borderLabels, false, "every Joinery panel follows the snapshot");
  assert.equal(shown.widget.beerMugs, true);
  shown.detach();
});

test("Info reads the first retained page of the exact Run, and only from this Owner", () => {
  const h = host();
  const supervision = new StewardSupervision(h.pi);
  const open = session();
  const target = { owner_id: PARENT, generation: "g1", agent_id: "a1", run_id: "r1" };
  assert.equal(supervision.readRetainedResult(target), undefined, "no Owner yet");
  supervision.attach(context(), open);
  assert.deepEqual(supervision.readRetainedResult(target), {
    text: "Done.",
    moreRetained: true,
    retentionTruncated: true,
  });
  assert.deepEqual(open.calls, [["result", "r1", { limit: 4096 }]]);
  for (const stale of [
    { ...target, owner_id: "replaced" },
    { ...target, generation: "g2" },
    { ...target, agent_id: "a2" },
  ])
    assert.equal(supervision.readRetainedResult(stale), undefined, JSON.stringify(stale));
});

test("child observers feed activity and a Stats source without owning the child", () => {
  const h = host();
  const supervision = new StewardSupervision(h.pi);
  const calls = [];
  const sink = {
    beginRun: () => calls.push("beginRun"),
    endRun: (kind) => calls.push(`endRun:${kind}`),
    dispose: () => calls.push("dispose"),
  };
  const attachments = [];
  h.pi.events.on(STATS_SOURCE_ATTACH, (attachment) => {
    attachments.push({ ...attachment });
    attachment.sink = sink;
  });
  const observe = supervision.observer(PARENT);
  const observer = observe(
    Object.freeze({
      agentId: "a1",
      name: "finch",
      role: "scout",
      cwd: "/work",
      tools: Object.freeze(["read", "tell_parent"]),
    }),
  );
  assert.deepEqual(Object.keys(observer).sort(), [
    "beginRun",
    "bindToolRenderers",
    "endRun",
    "extension",
    "recordInput",
    "release",
  ]);
  // A failing part loses only its own view: the other still installs.
  const childEvents = [];
  observer.extension({
    on(name) {
      childEvents.push(name);
      if (name === "message_update") throw new Error("broken child channel");
    },
  });
  assert.ok(childEvents.includes("agent_start"));
  assert.equal(attachments.length, 0, "a source attaches only when a Run begins");
  observer.beginRun();
  assert.deepEqual(attachments, [{ sessionId: PARENT, sourceId: "a1" }]);
  observer.endRun("aborted");
  observer.release();
  observer.release();
  assert.deepEqual(calls, ["beginRun", "endRun:aborted", "dispose"]);
});

test("user Stop goes through the session and tells the parent model; Steer is the session's", () => {
  const h = host();
  const supervision = new StewardSupervision(h.pi);
  const open = session();
  supervision.attach(context(), open);
  const stop = supervision.panels.options.stopRun("r1");
  assert.deepEqual(stop, { result: "stop_requested", already_stopping: false });
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].message.customType, userStopMessage);
  assert.deepEqual(h.sent[0].options, { triggerTurn: false });
  assert.deepEqual(supervision.panels.options.steerRun("r1", "Check the tests."), {
    accepted: true,
  });
  assert.deepEqual(open.calls, [
    ["stop", "r1"],
    ["steer", "r1", "Check the tests."],
  ]);
  supervision.detach();
  assert.throws(() => supervision.panels.options.stopRun("r1"), /Delegation is closed/);
  assert.equal(supervision.panels.options.ready(), false);
});

test("a UI that fails to attach reports false but keeps the session supervised", () => {
  const h = host();
  const supervision = new StewardSupervision(h.pi);
  const ctx = {
    ...context(PARENT, true),
    ui: {
      notify() {},
      setWidget() {
        throw new Error("widget host gone");
      },
    },
  };
  const open = session();
  assert.equal(supervision.attach(ctx, open), false);
  assert.equal(
    supervision.panels.options.ready(),
    true,
    "supervision stays ready without the view",
  );
  assert.deepEqual(supervision.panels.options.stopRun("r1"), {
    result: "stop_requested",
    already_stopping: false,
  });
  assert.equal(h.sent.length, 1, "the user stop notice does not depend on the view");
  assert.equal(h.sent[0].message.customType, userStopMessage);
  assert.doesNotThrow(() => supervision.detach());
  assert.equal(supervision.panels.options.ready(), false);
});
