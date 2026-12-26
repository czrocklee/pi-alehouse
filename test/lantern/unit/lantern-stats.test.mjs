import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createJiti } from "jiti";
import {
  fixtureWorkspace,
  isolateFixtureAgentDir,
  widgetSetter,
} from "../../../scripts/checks/ui-fixture.mjs";
import {
  FOOTER_INDICATOR_CLICK_EVENT,
  HEALTH_INDICATOR,
} from "../../../src/shared/overlay-protocol.mjs";
import { STATS_SOURCE_ATTACH } from "../../../src/shared/stats-protocol.mjs";
import { APPROVAL_UI_EVENT } from "../../../src/shared/ui-prompt-observer.mjs";

isolateFixtureAgentDir();
const jiti = createJiti(import.meta.url, { fsCache: false });
const { registerStats } = await jiti.import("../../../packages/lantern/stats.ts");
const { default: lanternExtension } = await jiti.import("../../../packages/lantern/index.ts");
const text = (_color, value) => value;
const sourcesTitle = /Stats · main session \+ sources\b/u;
const sourceLabel = /\b(?:sources?|open connections|active runs)\b/iu;
const connectionNote = (count) =>
  `Total connections: ${count}. Reconnecting the same source ID counts again.`;
const statsOnly = (pi) => registerStats(pi);
const entries = [
  ["standalone", lanternExtension],
  ["stats-only", statsOnly],
];

function fixture(t, { fullscreen = false } = {}) {
  const session = new EventEmitter();
  const events = new EventEmitter();
  const notices = [];
  const statuses = new Map();
  const widgets = new Map();
  const commands = new Map();
  const theme = { fg: text, bg: text, bold: String };
  let failedChannel;
  let sessionId = "host";
  let view;
  const subscribe = (emitter) => (channel, listener) => {
    if (channel === failedChannel) throw new Error(`failed subscription: ${channel}`);
    emitter.on(channel, listener);
    return () => emitter.off(channel, listener);
  };
  const tui = {
    mode: fullscreen ? "fullscreen" : "regular",
    terminal: { columns: 120, rows: 60 },
    requestRender() {},
    showOverlay(component) {
      view = component;
      let focused = false;
      return {
        hide: () => (view = undefined),
        focus: () => {
          focused = true;
        },
        isFocused: () => focused && view === component,
      };
    },
  };
  const context = {
    cwd: fixtureWorkspace(),
    mode: "tui",
    hasUI: true,
    isProjectTrusted: () => true,
    sessionManager: { getSessionId: () => sessionId },
    ui: {
      theme,
      setStatus(key, value) {
        if (value === undefined) statuses.delete(key);
        else statuses.set(key, value);
      },
      setWidget: widgetSetter(widgets, tui, theme),
      notify: (message) => notices.push(message),
    },
  };
  const pi = {
    on: subscribe(session),
    events: { on: subscribe(events) },
    getCommands: () => [...commands.keys()].map((name) => ({ name, source: "extension" })),
    registerCommand(name, spec) {
      assert.ok(!commands.has(name), `duplicate command: /${name}`);
      commands.set(name, spec);
    },
  };
  const shutdown = () => session.emit("session_shutdown");
  t.after(shutdown);
  return {
    context,
    events,
    notices,
    pi,
    session,
    statuses,
    widgets,
    tui,
    commands,
    get view() {
      return view;
    },
    failSubscription(channel) {
      failedChannel = channel;
    },
    open: (args = "") => commands.get("alehouse-stats").handler(args, context),
    start(id = sessionId) {
      sessionId = id;
      session.emit("session_start", {}, context);
    },
    shutdown,
    mainTool() {
      session.emit("agent_start", {});
      session.emit("tool_execution_start", { toolCallId: "host-call", toolName: "host-tool" });
      session.emit("tool_execution_end", {
        toolCallId: "host-call",
        isError: false,
        durationMs: 125,
      });
      session.emit("agent_settled", {});
    },
  };
}

// A generic producer on the in-process bus: no Owner, Steward, or Hearth.
function requestSource(events, sessionId = "host", sourceId = "fixture-source") {
  const request = { sessionId, sourceId };
  events.emit(STATS_SOURCE_ATTACH, request);
  return request.sink;
}

function sourceTool(sink, durationMs = 250) {
  sink.toolStart("source-call", "source-tool");
  sink.toolEnd("source-call", false, durationMs);
}

function rejectInvalidAttachments(t, events) {
  assert.equal(requestSource(events, "other"), undefined);
  assert.equal(requestSource(events, "host", ""), undefined);
  const frozen = Object.freeze({ sessionId: "host", sourceId: "frozen" });
  const readonly = Object.defineProperty({ sessionId: "host", sourceId: "readonly" }, "sink", {
    value: undefined,
  });
  const setter = t.mock.fn();
  const accessor = Object.defineProperty({ sessionId: "host", sourceId: "accessor" }, "sink", {
    set: setter,
  });
  for (const request of [frozen, readonly, accessor]) {
    events.emit(STATS_SOURCE_ATTACH, request);
    assert.equal(request.sink, undefined);
  }
  assert.equal(setter.mock.callCount(), 0);
}

for (const [name, extension] of entries) {
  test(`${name} /alehouse-stats attaches only a request with both identity fields`, async (t) => {
    const f = fixture(t);
    extension(f.pi);
    f.start();
    assert.equal(STATS_SOURCE_ATTACH, "pi-alehouse:lantern:stats-source-attach:v1");
    const cases = [
      ["no identity fields", { session: "host", source: "same" }],
      ["no source ID", { sessionId: "host", source: "same" }],
      ["no session ID", { session: "host", sourceId: "same" }],
    ].map(([label, request]) => [label, STATS_SOURCE_ATTACH, request]);
    for (const [label, event, request] of cases) {
      await t.test(label, async () => {
        f.events.emit(event, request);
        assert.equal(Object.hasOwn(request, "sink"), false);
        await f.open();
        const notice = f.notices.at(-1);
        assert.match(notice, /^Stats · main session\n/u);
        assert.doesNotMatch(notice, sourceLabel);
      });
    }
    assert.ok(requestSource(f.events, "host", "same"));
    await f.open();
    assert.match(f.notices.at(-1), sourcesTitle);
    assert.ok(f.notices.at(-1).includes(connectionNote(1)));
  });

  test(`${name} /alehouse-stats summary follows actual source observations in this session`, async (t) => {
    const f = fixture(t);
    extension(f.pi);
    f.start();
    f.mainTool();
    const summary = async () => {
      await f.open();
      return f.notices.at(-1);
    };
    const mainOnly = (notice) => {
      assert.match(notice, /^Stats · main session\n\n[●○] /u);
      assert.match(notice, /Tools[^\n]*\b125\s*ms\b/u);
      assert.doesNotMatch(notice, sourceLabel);
    };
    mainOnly(await summary());
    rejectInvalidAttachments(t, f.events);
    mainOnly(await summary());
    assert.match(f.notices[0], /\n\nUse fullscreen Pi to see the full panel\.$/u);

    const sink = requestSource(f.events);
    assert.ok(sink, "v1 handshake returned a sink synchronously");
    assert.equal(requestSource(f.events), sink, "an open source reuses its sink");
    sink.beginRun();
    sink.startActivity();
    sourceTool(sink);
    sink.endRun("success");
    const withSourceTotals = (notice, connections = 1) => {
      assert.match(notice.split("\n", 1)[0], sourcesTitle);
      assert.match(notice, /Tools[^\n]*\b125\s*ms\b[^\n]*\b250\s*ms\b/u);
      assert.ok(notice.includes(connectionNote(connections)));
    };
    withSourceTotals(await summary());
    sink.dispose();
    withSourceTotals(await summary());
    const reconnected = requestSource(f.events);
    assert.ok(reconnected);
    assert.notEqual(reconnected, sink, "a reconnect gets a fresh sink");
    withSourceTotals(await summary(), 2);

    f.start("fresh-host");
    assert.equal(requestSource(f.events), undefined, "old session cannot attach to the new window");
    f.mainTool();
    const fresh = await summary();
    mainOnly(fresh);
    assert.doesNotMatch(fresh, /\b250\s*ms\b/u);
  });

  test(`${name} fullscreen /alehouse-stats updates the open view when a source attaches and disconnects`, async (t) => {
    const f = fixture(t, { fullscreen: true });
    extension(f.pi);
    f.start();
    f.mainTool();
    await f.open();
    const view = f.view;
    assert.ok(view);
    const render = (tab) => {
      f.view.handleInput(tab);
      return f.view.render(120).join("\n");
    };
    const mainOnly = () => {
      const overview = render("1");
      assert.match(overview.split("\n", 1)[0], /Stats[^\n]*main session/iu);
      assert.match(overview, /Tools[^\n]*\b125\s*ms\b/u);
      const models = render("2");
      const tools = render("3");
      assert.match(tools, /host-tool/u);
      for (const tab of [overview, models, tools]) {
        assert.doesNotMatch(tab, sourceLabel);
        assert.doesNotMatch(tab, /\b250\s*ms\b/u);
      }
    };
    mainOnly();
    assert.equal(requestSource(f.events, "other"), undefined);
    mainOnly();

    const sink = requestSource(f.events);
    assert.ok(sink);
    sink.beginRun();
    sink.startActivity();
    const active = render("1");
    assert.match(active, /Attached sources/u);
    assert.match(active, /Open connections\s+—\s+1\b/u);
    assert.match(active, /Active runs\s+—\s+1\b/u);
    assert.match(f.view.render(39).join("\n"), /Stats · main \+ sources\b/u);
    sink.requestStart("synthetic-model", "synthetic-provider");
    sink.messageEnd({ role: "assistant", stopReason: "stop", usage: { output: 2 } });
    sourceTool(sink);
    sink.endRun("success");
    const withSourceTotals = () => {
      const overview = render("1");
      assert.match(overview.split("\n", 1)[0], sourcesTitle);
      assert.match(overview, /Tools[^\n]*\b125\s*ms\b[^\n]*\b250\s*ms\b/u);
      assert.ok(render("n").includes(connectionNote(1)));
      assert.match(render("2"), /Attached sources[\s\S]*synthetic-model/u);
      const tools = render("3");
      assert.match(tools, /host-tool/u);
      assert.match(tools, /Attached sources[\s\S]*source-tool[^\n]*\b250\s*ms\b/u);
    };
    withSourceTotals();
    sink.dispose();
    withSourceTotals();
    const disconnected = render("1");
    assert.match(disconnected, /Open connections\s+—\s+0\b/u);
    assert.match(disconnected, /Active runs\s+—\s+0\b/u);
    assert.equal(f.view, view);

    f.start("fresh-host");
    assert.equal(f.view, undefined);
    assert.deepEqual(view.render(120), []);
    f.mainTool();
    await f.open();
    mainOnly();
    f.shutdown();
    assert.equal(f.view, undefined);
    assert.equal(f.statuses.size, 0);
    assert.equal(f.widgets.size, 0);
  });
}

test("source gaps warn on Models, but a running tool alone belongs to Overview and Tools", async (t) => {
  const f = fixture(t, { fullscreen: true });
  statsOnly(f.pi);
  f.start();
  const sink = requestSource(f.events);
  sink.beginRun();
  sink.startActivity();
  sink.toolStart("call", "read");
  await f.open();
  const render = (key) => {
    f.view.handleInput(key);
    return f.view.render(120).join("\n");
  };
  assert.match(render("1"), /! notes/u);
  assert.match(render("3"), /! notes/u);
  assert.doesNotMatch(render("2"), /! notes/u);
  assert.doesNotMatch(render("n"), /running calls|observations are incomplete/u);
  sink.requestStart("demo", "fixture");
  sink.messageEnd({ role: "assistant", stopReason: "stop" });
  assert.match(render("2"), /! notes/u);
  const notes = render("n");
  assert.match(notes, /Some observations are incomplete/u);
  assert.doesNotMatch(notes, /running calls/u);
});

test("regular /alehouse-stats distinguishes live tools from unrelated gaps in archived sources", async (t) => {
  const f = fixture(t);
  statsOnly(f.pi);
  f.start();
  const active = requestSource(f.events, "host", "active");
  active.beginRun();
  active.startActivity();
  active.toolStart("call", "read");
  const summary = async () => {
    await f.open();
    const text = f.notices.at(-1);
    assert.match(text, /Tools Σ excludes running calls/u);
    return text;
  };
  assert.doesNotMatch(await summary(), /Some observations are incomplete/u);
  const other = requestSource(f.events, "host", "other");
  other.beginRun();
  other.endRun("aborted"); // Missing observations, but no model or tool row to mark.
  other.dispose();
  assert.match(await summary(), /Some observations are incomplete/u);
});

test("regular /alehouse-stats distinguishes unreported source time from measured zero and mixed totals", async (t) => {
  const f = fixture(t);
  lanternExtension(f.pi);
  f.start();
  f.mainTool();
  const summary = async () => {
    await f.open();
    return f.notices.at(-1);
  };
  const first = requestSource(f.events, "host", "first");
  first.beginRun();
  first.startActivity();
  sourceTool(first, 0);
  first.endRun("success");
  assert.match(await summary(), /Tools Σ\s+125ms\s+0ms(?:\s|$)/u);

  f.start("new-window");
  f.mainTool();
  const untimed = requestSource(f.events, "new-window", "untimed");
  untimed.beginRun();
  untimed.startActivity();
  untimed.toolStart("source-call", "source-tool");
  untimed.toolEnd("source-call", false);
  untimed.endRun("success");
  assert.match(await summary(), /Tools Σ\s+125ms\s+\?(?:\s|$)/u);
  untimed.dispose();
  assert.match(await summary(), /Tools Σ\s+125ms\s+\?(?:\s|$)/u);

  const timed = requestSource(f.events, "new-window", "timed");
  timed.beginRun();
  timed.startActivity();
  sourceTool(timed, 0);
  assert.match(await summary(), /Tools Σ\s+125ms\s+\?(?:\s|$)/u);
  sourceTool(timed, 250.75);
  timed.endRun("success");
  const mixed = await summary();
  assert.match(mixed, /Tools Σ\s+125ms\s+≥250ms(?:\s|$)/u);
  assert.match(mixed, /≥ is a lower bound/u);
});

test("/alehouse-stats qualifies tool totals after the tracking cap, even after a source disconnects", async (t) => {
  const f = fixture(t);
  lanternExtension(f.pi);
  f.start();
  const sink = requestSource(f.events);
  assert.ok(sink);
  f.session.emit("agent_start", {});
  sink.beginRun();
  sink.startActivity();
  for (let n = 0; n <= 128; n++) {
    const id = `call:${n}`;
    f.session.emit("tool_execution_start", { toolCallId: id, toolName: "host-tool" });
    sink.toolStart(id, "source-tool");
  }
  // The first untracked call was timed but cannot safely be matched to a start.
  f.session.emit("tool_execution_end", { toolCallId: "call:128", isError: false, durationMs: 123 });
  sink.toolEnd("call:128", false, 123);
  for (let n = 0; n < 128; n++) {
    const id = `call:${n}`;
    f.session.emit("tool_execution_end", { toolCallId: id, isError: false, durationMs: 0 });
    sink.toolEnd(id, false);
  }
  f.session.emit("agent_settled", { aborted: false });
  sink.settleActivity();
  sink.endRun("success");
  await f.open();
  const missing = f.notices.at(-1);
  assert.match(missing, /Tools Σ\s+\?\s+\?(?:\s|$)/u);
  assert.match(missing, /Some tool calls were not tracked/u);

  sink.beginRun();
  sink.startActivity();
  sourceTool(sink, 0);
  sink.settleActivity();
  sink.endRun("success");
  await f.open();
  assert.match(f.notices.at(-1), /Tools Σ\s+\?\s+\?(?:\s|$)/u);
  sink.dispose();
  await f.open();
  assert.match(f.notices.at(-1), /Tools Σ\s+\?\s+\?(?:\s|$)/u);
  assert.doesNotMatch(f.notices.at(-1), /123ms/u, "never invent a matching start");
});

test("fullscreen /alehouse-stats averages only timed samples across attached and disconnected sources", async (t) => {
  const f = fixture(t, { fullscreen: true });
  lanternExtension(f.pi);
  f.start();
  f.mainTool();
  await f.open();
  const tools = () => {
    f.view.handleInput("3");
    return f.view.render(120).join("\n");
  };
  const first = requestSource(f.events, "host", "first");
  first.beginRun();
  first.startActivity();
  const call = (source, name, ...duration) => {
    source.toolStart("call", name);
    source.toolEnd("call", false, ...duration);
  };
  call(first, "untimed");
  call(first, "zero", 0);
  call(first, "mixed", 120.8);
  call(first, "mixed", Number.NaN);
  first.endRun("success");
  first.dispose();

  const second = requestSource(f.events, "host", "second");
  second.beginRun();
  second.startActivity();
  call(second, "mixed", 0);
  second.toolStart("call", "mixed"); // Running calls are not yet in the sum or the mean.
  const active = tools();
  assert.match(active, /untimed !\s+1\s+0\s+\?\s+\?\s+\?/u);
  assert.match(active, /zero\s+1\s+0\s+0ms\s+0ms\s+0ms/u);
  assert.match(active, /mixed !\s+3\s+0\s+≥120ms\s+≈60ms\s+≥120ms/u);
  f.view.handleInput("n");
  assert.match(f.view.render(120).join("\n"), /Avg uses timed calls only/u);
  second.dispose(); // The cut-short sample retains its call count but no timing.
  assert.match(tools(), /mixed !\s+4\s+0\s+≥120ms\s+≈60ms\s+≥120ms/u);
});

test("/alehouse-stats explains a dialog that holds the UI; a footer click stays quiet", async (t) => {
  const f = fixture(t, { fullscreen: true });
  lanternExtension(f.pi);
  f.start();
  f.session.emit("ui_prompt_start", {});
  const click = { key: HEALTH_INDICATOR, sessionId: "host", handled: false };
  f.events.emit(FOOTER_INDICATOR_CLICK_EVENT, click);
  assert.equal(click.handled, true);
  assert.equal(f.view, undefined);
  assert.deepEqual(f.notices, [], "a click during a dialog opens and says nothing");

  await f.open();
  assert.equal(f.view, undefined, "the Stats view does not cover the dialog");
  assert.match(f.notices.at(-1), /^Stats · main session\n/u);
  assert.match(f.notices.at(-1), /Answer the open dialog to see the full panel\.$/u);

  f.session.emit("ui_prompt_end", {});
  await f.open();
  assert.notEqual(f.view, undefined, "the view opens once the dialog ends");
  const pin = f.view;
  f.session.emit("ui_prompt_start", {});
  click.handled = false;
  f.events.emit(FOOTER_INDICATOR_CLICK_EVENT, click);
  assert.equal(click.handled, true);
  assert.equal(f.view, pin, "the click cannot dismiss an existing pin either");
  await f.open("close");
  assert.equal(f.view, undefined, "explicit close is still available");
});

for (const order of ["before", "after"]) {
  for (const fails of [false, true]) {
    test(`disposing the old Stats widget ${order} rebuilding leaves only the new pin (${fails ? "failed" : "normal"} redraw)`, async (t) => {
      const f = fixture(t, { fullscreen: true });
      const setWidget = t.mock.method(f.context.ui, "setWidget");
      statsOnly(f.pi);
      f.start();
      const [key, rebuild] = setWidget.mock.calls[0].arguments;
      const original = f.widgets.get(key);
      await f.open();
      const first = f.view;
      const redraw = t.mock.method(f.tui, "requestRender");
      if (fails)
        redraw.mock.mockImplementationOnce(() => {
          throw new Error("retiring renderer");
        });
      if (order === "before") setWidget(key, rebuild);
      else f.widgets.set(key, rebuild(f.tui));
      assert.ok(redraw.mock.callCount() > 0);
      assert.notEqual(f.widgets.get(key), original);
      assert.equal(f.view, undefined);
      assert.deepEqual(first.render(96), []);
      await f.open();
      if (order === "after") original.dispose();
      assert.match(f.view.render(96).join("\n"), /Stats · main session/u);
      f.shutdown();
      assert.equal(f.widgets.size, 0);
      assert.equal(f.view, undefined);
    });
  }
}

test("a renderer switch retires Stats even when the old pin cannot request a redraw", async (t) => {
  const f = fixture(t, { fullscreen: true });
  statsOnly(f.pi);
  f.start();
  const [widget] = f.widgets.values();
  await f.open();
  const first = f.view;
  const next = { ...f.tui };
  t.mock.method(f.tui, "valueOf", () => next);
  const redraw = t.mock.method(f.tui, "requestRender");
  redraw.mock.mockImplementationOnce(() => {
    throw new Error("retiring renderer");
  });
  widget.invalidate();
  assert.ok(redraw.mock.callCount() > 0);
  assert.equal(f.view, undefined);
  assert.deepEqual(first.render(96), []);
  await f.open();
  assert.match(f.view.render(96).join("\n"), /Stats · main session/u);
});

test("the health status claims only its own session's footer clicks", (t) => {
  const f = fixture(t, { fullscreen: true });
  lanternExtension(f.pi);
  f.start();
  const click = (sessionId) => {
    const event = { key: HEALTH_INDICATOR, sessionId, handled: false };
    f.events.emit(FOOTER_INDICATOR_CLICK_EVENT, event);
    return event.handled;
  };
  assert.equal(click("another-session"), false);
  assert.equal(f.view, undefined, "another session's click opens nothing here");
  assert.equal(click("host"), true);
});

test("an attach request without a sourceId cannot mark an attached session partial", async (t) => {
  const f = fixture(t, { fullscreen: true });
  lanternExtension(f.pi);
  f.start();
  assert.ok(requestSource(f.events));
  await f.open();
  const status = () => f.view.render(120).find((line) => line.includes("○ idle"));
  assert.match(status(), /○ idle/u);
  const request = { sessionId: "host", id: "unrecognized" };
  f.events.emit(STATS_SOURCE_ATTACH, request);
  assert.equal(Object.hasOwn(request, "sink"), false);
  assert.doesNotMatch(f.view.render(120).at(-1), /! notes/u);
});

test("source handoff never runs producer traps or accessors before committing a connection", async (t) => {
  const f = fixture(t);
  lanternExtension(f.pi);
  f.start();
  const reenter = t.mock.fn(() => requestSource(f.events, "host", "nested"));
  const record = { sessionId: "host", sourceId: "outer" };
  const request = new Proxy(record, {
    set(target, key, sink) {
      reenter(); // A successful write used to overwrite the nested collector.
      return Reflect.set(target, key, sink);
    },
    defineProperty(target, key, descriptor) {
      reenter();
      return Reflect.defineProperty(target, key, descriptor);
    },
  });
  f.events.emit(STATS_SOURCE_ATTACH, request);
  assert.equal(Object.hasOwn(record, "sink"), false);

  for (const key of ["sessionId", "sourceId"]) {
    const accessor = Object.defineProperty({ ...record }, key, { get: reenter });
    f.events.emit(STATS_SOURCE_ATTACH, accessor);
    assert.equal(Object.hasOwn(accessor, "sink"), false);
  }
  const inherited = Object.create(record);
  f.events.emit(STATS_SOURCE_ATTACH, inherited);
  assert.equal(Object.hasOwn(inherited, "sink"), false);
  assert.equal(reenter.mock.callCount(), 0);
  await f.open();
  assert.doesNotMatch(f.notices.at(-1), sourceLabel, "rejected handoffs do not open a window");

  const valid = Object.seal({ ...record, sink: undefined });
  f.events.emit(STATS_SOURCE_ATTACH, valid);
  assert.ok(valid.sink, "a preallocated writable slot works without extending the record");
  valid.sink.beginRun();
  valid.sink.startActivity();
  sourceTool(valid.sink, 91);
  valid.sink.settleActivity();
  valid.sink.endRun("success");
  await f.open();
  assert.ok(f.notices.at(-1).includes(connectionNote(1)));
  assert.match(f.notices.at(-1), /Tools Σ[^\n]*\b91ms\b/u);
});

for (const reentry of ["attach", "change session"]) {
  test(`a first-connection status repaint may synchronously ${reentry}`, async (t) => {
    const f = fixture(t);
    lanternExtension(f.pi);
    f.start();
    let nested;
    // A changed palette forces an actual status write on the next paint.
    f.context.ui.theme.fg = (color, value) => `${color}:${value}`;
    const setStatus = f.context.ui.setStatus;
    f.context.ui.setStatus = (key, value) => {
      f.context.ui.setStatus = setStatus;
      setStatus(key, value);
      if (reentry === "attach") nested = requestSource(f.events);
      else f.start("replacement");
    };
    const first = requestSource(f.events);
    assert.ok(first);
    first.beginRun();
    first.endRun("error");
    await f.open();
    if (reentry === "attach") {
      assert.equal(nested, first);
      assert.ok(f.notices.at(-1).includes(connectionNote(1)));
    } else {
      assert.doesNotMatch(f.notices.at(-1), sourceLabel);
      assert.ok(requestSource(f.events, "replacement"));
    }
  });
}

test("SDK abort after a final answer does not clear an idle source's failure", async (t) => {
  const f = fixture(t, { fullscreen: true });
  f.context.ui.theme.fg = (color, value) => (/^[●○✗]$/u.test(value) ? `${color}:${value}` : value);
  statsOnly(f.pi);
  f.start();
  const sink = requestSource(f.events, "host", "failed-source");
  assert.ok(sink);
  sink.beginRun();
  sink.startActivity();
  sink.requestStart("source-model", "source-provider");
  sink.messageEnd({
    role: "assistant",
    model: "source-model",
    provider: "source-provider",
    stopReason: "error",
    errorMessage: "source failed",
  });
  sink.endRun("error");

  const readContent = t.mock.fn();
  function answerAndSettle(aborted) {
    f.session.emit("agent_start", {});
    f.session.emit("turn_start", {}, f.context);
    f.session.emit("message_end", {
      message: {
        role: "assistant",
        stopReason: "stop",
        usage: { output: 1, cost: { total: 0 } },
        get content() {
          return readContent();
        },
      },
    });
    f.session.emit("agent_settled", { aborted });
  }

  const health = () => f.statuses.get(HEALTH_INDICATOR);
  assert.equal(health(), "error:✗");
  answerAndSettle(true); // Stop after message_end; no aborted assistant message follows it.
  assert.equal(health(), "error:✗");
  await f.open();
  assert.match(f.view.render(140).join("\n"), /! failed-source .+source failed/u);

  answerAndSettle(false);
  assert.equal(health(), "dim:○");
  assert.match(f.view.render(140).join("\n"), /│ {5}failed-source .+source failed/u);
  assert.equal(readContent.mock.callCount(), 0);
});

test("Lantern retries only unregistered commands after unavailable discovery or a prompt collision", (t) => {
  const f = fixture(t);
  f.pi.getCommands = () => {
    throw new Error("discovery not bound");
  };
  lanternExtension(f.pi);
  f.start();
  assert.equal(f.commands.size, 0);

  f.pi.getCommands = () => [{ name: "alehouse-stats", source: "prompt" }];
  f.start();
  assert.deepEqual([...f.commands.keys()].sort(), ["alehouse-context", "alehouse-cost"]);

  f.pi.getCommands = () => [];
  f.start();
  assert.deepEqual([...f.commands.keys()].sort(), [
    "alehouse-context",
    "alehouse-cost",
    "alehouse-stats",
  ]);
});

test("factory and session subscription failures roll back preceding Stats listeners", async (t) => {
  const f = fixture(t);
  f.failSubscription("session_shutdown");
  assert.throws(() => lanternExtension(f.pi), /failed subscription: session_shutdown/u);
  assert.deepEqual(f.session.eventNames(), []);
  assert.deepEqual(f.events.eventNames(), []);
  assert.equal(f.commands.size, 0, "a failed factory does not register commands");

  f.failSubscription(FOOTER_INDICATOR_CLICK_EVENT);
  lanternExtension(f.pi);
  assert.throws(f.start, /failed subscription: pi-alehouse:lantern:footer-click:v1/u);
  // Only the approval ledger Stats keeps from load on.
  assert.deepEqual(
    f.events.eventNames(),
    [APPROVAL_UI_EVENT],
    "no partial stats or optional bus subscriptions",
  );
  assert.equal(f.events.listenerCount(APPROVAL_UI_EVENT), 1);
  assert.equal(f.session.listenerCount("agent_start"), 0);
  assert.equal(f.statuses.size, 0);
  assert.equal(f.widgets.size, 0);
  await f.open();
  assert.deepEqual(f.notices, []);

  f.failSubscription(undefined);
  f.start();
  assert.equal(f.events.listenerCount(STATS_SOURCE_ATTACH), 1);
  await f.open();
  assert.match(f.notices[0], /^Stats · main session\n/u);
  f.shutdown();
  assert.deepEqual(f.events.eventNames(), []);
  assert.deepEqual(f.session.eventNames(), []);
  assert.equal(f.widgets.size, 0);
  const before = f.notices.length;
  await f.open();
  assert.equal(f.notices.length, before, "a retired /alehouse-stats command cannot notify");
});

test("a failed interval setup clears Stats status, widget and session subscriptions", (t) => {
  const f = fixture(t);
  const interval = {
    unref: () => {
      throw new Error("timer failed");
    },
  };
  const schedule = t.mock.method(globalThis, "setInterval", () => interval);
  const cleared = [];
  t.mock.method(globalThis, "clearInterval", (handle) => cleared.push(handle));
  const { setWidget, setStatus } = f.context.ui;
  f.context.ui.setWidget = (key, value) => {
    setWidget(key, value);
    f.widgets.get(key)?.invalidate(); // Host can paint synchronously during setup.
  };
  f.context.ui.setStatus = (key, value) => {
    setStatus(key, value);
    if (key === HEALTH_INDICATOR && value === undefined) throw new Error("UI closed");
  };
  lanternExtension(f.pi);
  assert.throws(f.start, /timer failed/u);
  assert.equal(schedule.mock.callCount(), 1);
  assert.deepEqual(cleared, [interval]);
  assert.equal(f.statuses.size, 0);
  assert.equal(f.widgets.size, 0, "one throwing UI cleanup must not strand the other");
  assert.deepEqual(f.events.eventNames(), [APPROVAL_UI_EVENT], "only the load-time ledger");
  assert.equal(f.session.listenerCount("agent_start"), 0);
});
