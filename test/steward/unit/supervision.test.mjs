import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { STATS_SOURCE_ATTACH } from "../../../src/shared/stats-protocol.mjs";
import { deferred, ended, fixture, task, until } from "../../support/controller-fixture.mjs";
import { headingClick, theme, viewOf } from "../../support/widget-fixture.mjs";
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

function roster(t) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const ctx = context(PARENT, true);
  const frames = [];
  let component,
    generation = 0,
    scans = 0;
  const tui = {
    mode: "fullscreen",
    terminal: { columns: 120, rows: 40 },
    requestRender: () => frames.push(component.render(120).join("\n")),
  };
  ctx.ui.setWidget = (key, factory) => {
    if (key !== "alehouse-agents") return;
    component = factory?.(tui, theme);
    if (component) tui.requestRender();
    else frames.push("");
  };
  function attach(...views) {
    const { pi, fire, sent } = host();
    const supervision = new StewardSupervision(pi);
    const open = session();
    const { reader, calls } = open;
    reader.identity.generation = `g${++generation}`;
    reader.presentationRevision = 0;
    reader.listAgents = () => {
      scans++;
      return views;
    };
    reader.stats = () => ({ resident: views.length, cleanup_uncertain: false });
    t.after(() => supervision.detach());
    assert.equal(supervision.attach(ctx, open), true);
    function set(...next) {
      views = next;
      reader.presentationRevision++;
    }
    function admit(view) {
      set(...views, view);
      supervision.onRunAdmitted();
    }
    return { pi, supervision, set, admit, fire, calls, sent };
  }
  return { attach, frames, component: () => component, tui, scans: () => scans };
}

test("an admission burst projects the latest roster once, even across microtasks", async (t) => {
  const { attach, frames, scans } = roster(t);
  const { admit } = attach();
  const before = scans();
  admit(viewOf("finch", "running"));
  await Promise.resolve();
  admit(viewOf("robin", "queued"));
  t.mock.timers.tick(0);
  assert.equal(scans(), before + 1);
  assert.equal(frames.length, 1);
  assert.match(frames[0], /▹1/);
  assert.match(frames[0], /◦ 1 queued/);
});

test("a parent result refresh supersedes its pending admission refresh", (t) => {
  const { attach, frames } = roster(t);
  const { admit, fire, set } = attach();
  admit(viewOf("finch", "running"));
  set(viewOf("finch", "completed"));
  fire("tool_result", { toolName: "agent_spawn" });
  assert.match(frames[0], /✓1/);
  t.mock.timers.tick(800);
  assert.equal(frames.length, 1);
});

for (const mounted of [false, true]) {
  test(`a failed tool result paint preserves the queued admission (mounted=${mounted})`, (t) => {
    const { attach, frames, tui } = roster(t);
    const { admit, fire } = mounted ? attach(viewOf("finch", "completed")) : attach();
    const before = frames.length;
    const schedule = t.mock.method(globalThis, "setTimeout");
    admit({ ...viewOf("robin", "running"), name: "robin" });
    const paint = t.mock.method(tui, "requestRender", () => {
      throw new Error("transient render failure");
    });
    fire("tool_result", { toolName: "agent_spawn" });
    assert.equal(paint.mock.callCount(), 1);
    paint.mock.restore();
    t.mock.timers.tick(0);
    assert.equal(frames.length, before + 1);
    assert.match(frames.at(-1), /robin/);
    assert.equal(schedule.mock.callCount(), 1, "only the original admission scheduled a paint");
  });
}

test("a tool result paint cannot consume a newer admission made during rendering", (t) => {
  const { attach, frames, tui } = roster(t);
  const { admit, fire } = attach();
  admit(viewOf("finch", "running"));
  const paint = tui.requestRender;
  tui.requestRender = () => {
    tui.requestRender = paint;
    paint();
    admit(viewOf("robin", "queued"));
  };
  fire("tool_result", { toolName: "agent_spawn" });
  assert.equal(frames.length, 1);
  t.mock.timers.tick(0);
  assert.equal(frames.length, 2);
  assert.match(frames[1], /◦ 1 queued/);
});

test("paint failures stay isolated during parent events and deferred admissions", (t) => {
  const { attach, frames, tui } = roster(t);
  const { fire, calls, admit } = attach(viewOf("finch", "running"));
  const repaint = t.mock.method(tui, "requestRender", () => {
    throw new Error("renderer retired");
  });
  for (const event of ["tool_call", "tool_result", "turn_start"])
    assert.deepEqual(fire(event, { toolName: "agent_spawn" }), [undefined]);
  assert.equal(repaint.mock.callCount(), 3);
  admit(viewOf("robin", "queued"));
  t.mock.timers.tick(800);
  assert.equal(repaint.mock.callCount(), 4, "a failed admission paint does not retry itself");
  assert.equal(frames.length, 1);
  assert.deepEqual(calls, []);

  repaint.mock.restore();
  admit(viewOf("jay", "queued"));
  t.mock.timers.tick(0);
  assert.match(frames.at(-1), /◦ 2 queued/);
});

test("animation follows queued and running work, stops at settlement and restarts on admission", (t) => {
  const { attach, frames, scans } = roster(t);
  const { supervision, fire, set, admit } = attach();
  fire("tool_call", { toolName: "agent_spawn" });
  const empty = scans();
  t.mock.timers.tick(800);
  assert.equal(scans(), empty);
  assert.equal(frames.length, 0);

  admit(viewOf("finch", "queued"));
  t.mock.timers.tick(0);
  assert.match(frames.at(-1), /◦ 1 queued/);
  set(viewOf("finch", "running"));
  t.mock.timers.tick(80);
  assert.match(frames.at(-1), /▹1/);
  const running = frames.length;
  t.mock.timers.tick(80);
  assert.equal(frames.length, running + 1, "one spinner tick");
  set(viewOf("finch", "completed"));
  t.mock.timers.tick(80);
  assert.match(frames.at(-1), /✓1/);

  const idle = [frames.length, scans()];
  set(viewOf("finch", "running", "finch-2"));
  t.mock.timers.tick(800);
  assert.deepEqual([frames.length, scans()], idle, "no background polling of idle residents");
  supervision.onRunAdmitted();
  t.mock.timers.tick(0);
  assert.match(frames.at(-1), /▹1/);
  t.mock.timers.tick(80);
  assert.equal(frames.length, idle[0] + 2, "the new Run animates");
});

for (const fail of [false, true]) {
  test(`a late release ${fail ? "failure blocks" : "success clears"} the idle widget`, async (t) => {
    const gate = deferred();
    const { controller, ports } = await fixture(t, {
      beforeShutdown: () => gate.resolve(),
      cleanupUncertainExpected: fail,
    });
    const job = await controller.submit("plan", task("Plan", { name: "elm" }));
    await until(() => ports[0]?.streaming);
    ports[0].finish();
    await ended(controller, job);
    ports[0].dispose = async () => {
      await gate.promise;
      return { shutdownExited: !fail, errors: fail ? ["late cleanup failure"] : [] };
    };

    t.mock.timers.enable({ apis: ["setInterval"] });
    const ctx = context(PARENT, true);
    const { pi, fire } = host();
    const supervision = new StewardSupervision(pi);
    t.after(() => supervision.detach());
    let reads = 0,
      component,
      screen;
    const reader = {
      ...controller.reader,
      get presentationRevision() {
        reads++;
        return controller.reader.presentationRevision;
      },
    };
    const tui = {
      mode: "fullscreen",
      terminal: { columns: 120, rows: 40 },
      requestRender: () => {
        screen = component?.render(120).join("\n");
      },
    };
    ctx.ui.setWidget = (_key, factory) => {
      component = factory?.(tui, theme);
      tui.requestRender();
    };
    assert.equal(supervision.attach(ctx, session({ reader })), true);
    assert.equal((await controller.kill(job.agent_id, 0)).state, "exiting");
    fire("tool_result", { toolName: "agent_kill" });
    t.mock.timers.tick(800);
    assert.match(screen, /elm/);
    assert.doesNotMatch(screen, /owner blocked/);

    gate.resolve();
    await until(() => controller.stats().cleaning === 0);
    t.mock.timers.tick(800);
    if (fail) assert.match(screen, /owner blocked: cleanup uncertain/);
    else assert.equal(component, undefined);
    const idle = reads;
    t.mock.timers.tick(800);
    assert.equal(reads, idle, "no polling once cleanup is settled");
  });
}

test("teardown cancels pending refreshes; stale callbacks cannot affect a replacement Owner", (t) => {
  const { attach, frames, component, scans } = roster(t);
  const pending = [];
  for (const name of ["setInterval", "setTimeout"]) {
    const schedule = globalThis[name];
    t.mock.method(globalThis, name, (callback, delay) => {
      const task = t.mock.fn(callback);
      pending.push(task);
      return schedule(task, delay);
    });
  }
  const running = viewOf("finch", "running");
  const first = attach(running);
  const old = component();
  const { stopRun, steerRun } = first.supervision.panels.options;
  first.admit(viewOf("robin", "queued"));
  assert.equal(pending.length, 2, "animation and admission refresh");
  first.supervision.detach();
  assert.equal(component(), undefined);

  const next = attach(viewOf("finch", "completed"));
  const current = component();
  const counts = [scans(), frames.length];
  t.mock.timers.tick(800);
  for (const task of pending.slice()) {
    assert.equal(task.mock.callCount(), 0, "teardown cancelled the timer");
    task(); // A host may still deliver a callback it already dequeued.
  }
  first.supervision.onRunAdmitted();
  first.fire("tool_result", { toolName: "agent_spawn" });
  first.fire("turn_start");
  assert.equal(old.handleMouse({ ...headingClick, y: 1 }), undefined);
  assert.deepEqual(old.render(120), []);
  assert.throws(() => stopRun(running.run_id), /closed/);
  assert.throws(() => steerRun(running.run_id, "late"), /closed/);
  t.mock.timers.tick(800);
  assert.equal(pending.length, 2, "retired callbacks scheduled no more work");
  assert.equal(component(), current);
  assert.match(current.render(120)[0], /✓1/);
  assert.deepEqual([scans(), frames.length], counts);
  assert.deepEqual(first.calls, []);
  assert.deepEqual(next.calls, []);
  assert.deepEqual(first.sent, []);
});

test("panel host installation and removal tolerate late failures", async (t) => {
  const supervision = new StewardSupervision(host().pi);
  const ctx = context(PARENT, true);
  const late = Promise.withResolvers();
  ctx.ui.setWidget = t.mock.fn(async () => late.promise);
  assert.equal(supervision.attach(ctx, session()), true);
  supervision.detach();
  assert.deepEqual(
    ctx.ui.setWidget.mock.calls.map(({ arguments: [key, factory] }) => [key, typeof factory]),
    [
      ["alehouse-panel-host", "function"],
      ["alehouse-panel-host", "undefined"],
    ],
  );
  late.reject(new Error("retired panel host"));
  await nextTurn();
});

test("reentrant unsubscribe and late status failure cannot revive a retired display", async () => {
  const supervision = new StewardSupervision(host().pi);
  const ctx = context(PARENT, true);
  const statuses = [];
  const late = Promise.withResolvers();
  ctx.ui.setStatus = (_key, status) => {
    statuses.push(status);
    if (status) return late.promise;
  };
  let refresh,
    removals = 0;
  const routing = {
    status: () => "on",
    subscribe(listener) {
      if (refresh) return () => {}; // Separate Delegation panel subscription.
      refresh = listener;
      return () => {
        if (++removals === 1) supervision.detach();
        throw new Error("listener already gone");
      };
    },
  };
  assert.equal(supervision.attach(ctx, session(), {}, routing), true);
  supervision.detach();
  refresh();
  late.reject(new Error("old status failed"));
  await nextTurn();
  assert.equal(removals, 1);
  assert.deepEqual(statuses, ["on", undefined]);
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

function supervisedChild(t) {
  const { attach } = roster(t);
  const view = (task, status) => ({ ...viewOf("a1", status, `r${task}`), task });
  const { supervision, set } = attach(view(1, "running"));
  const observer = supervision.observer(PARENT)({
    agentId: "a1",
    name: "finch",
    role: "scout",
    cwd: "/work",
    tools: [],
  });
  const child = host();
  observer.extension(child.pi);
  child.fire("session_start", {}, context("child"));
  observer.beginRun(1);
  const channel = "pi-alehouse:steward:run-badge:v1";
  return {
    observer,
    show: (task, status) => set(view(task, status)),
    badges: () => supervision.widget.presentationAgents()[0].live.badges,
    request() {
      const badge = { sessionId: "child", key: "mode" };
      child.pi.events.emit(channel, badge);
      return badge.setIcon;
    },
    listeners: () => child.listeners.get(channel)?.length ?? 0,
  };
}

for (const [kind, status] of [
  ["success", "completed"],
  ["error", "failed"],
  ["aborted", "stopped"],
]) {
  test(`a ${status} Run keeps its final badge but accepts no more reports`, (t) => {
    const h = supervisedChild(t);
    const held = h.request();
    held("A");
    h.observer.endRun(kind);
    h.show(1, status);
    held("B");
    assert.equal(h.request(), undefined);
    assert.equal(h.listeners(), 0);
    assert.deepEqual(h.badges(), ["A"]);
  });
}

test("reuse needs a new badge setter and release retires it even without endRun", (t) => {
  const h = supervisedChild(t);
  const first = h.request();
  first("A");
  h.observer.endRun("success");
  h.show(2, "running");
  h.observer.beginRun(2);
  assert.equal(h.badges(), undefined);
  const second = h.request();
  second("B");
  first(null);
  assert.deepEqual(h.badges(), ["B"]);
  h.observer.release();
  second("C");
  assert.equal(h.request(), undefined);
  assert.equal(h.listeners(), 0);
  assert.deepEqual(h.badges(), ["B"]);
});

test("child activity and Stats still observe work when a preview hook fails to install", (t) => {
  const { attach, frames } = roster(t);
  const { pi, supervision, fire } = attach({ ...viewOf("a1", "running"), task: 1 });
  const calls = [];
  const sink = {
    beginRun: () => calls.push("beginRun"),
    startActivity: () => calls.push("startActivity"),
    endRun: (kind) => calls.push(`endRun:${kind}`),
    dispose: () => calls.push("dispose"),
  };
  const attachments = [];
  pi.events.on(STATS_SOURCE_ATTACH, (attachment) => {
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
  const child = host();
  let failed = false;
  observer.extension({
    on(name, handler) {
      if (name === "message_update") {
        failed = true;
        throw new Error("broken child channel");
      }
      child.pi.on(name, handler);
    },
  });
  assert.ok(failed, "the host refused the preview hook");
  assert.equal(attachments.length, 0, "a source attaches only when a Run begins");
  observer.beginRun(1);
  assert.deepEqual(attachments, [{ sessionId: PARENT, sourceId: "a1" }]);
  child.fire("agent_start");
  child.fire("tool_execution_start", {
    toolCallId: "c1",
    toolName: "read",
    args: { path: "/work/notes.txt" },
  });
  fire("turn_start");
  assert.match(frames.at(-1), /reading notes\.txt/);
  observer.endRun("aborted");
  observer.release();
  observer.release();
  assert.deepEqual(calls, ["beginRun", "startActivity", "endRun:aborted", "dispose"]);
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
