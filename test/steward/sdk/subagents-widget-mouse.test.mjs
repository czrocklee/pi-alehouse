import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { createEventBus, initTheme } from "@earendil-works/pi-coding-agent";
import { closeApproval, parentSession, showApproval } from "../../support/approval-ui.mjs";
import {
  Container,
  stripTerminalSequences,
  TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";

const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
const { createChatViewport } = await import(new URL("modes/interactive/chat-viewport.js", sdk));
const { createInteractiveTuiReference } = await import(
  new URL("modes/interactive/tui-renderer.js", sdk)
);
const jiti = createJiti(import.meta.url, { fsCache: false });
const { SubagentsWidget } = await jiti.import("../../../packages/steward/ui/subagents-widget.ts");
const { PanelCoordinator } = await jiti.import("../../../packages/steward/ui/panel-coordinator.ts");

const theme = { fg: (_color, text) => text, bold: (text) => text };
const view = (name, enqueue_sequence) => ({
  agent_id: name,
  run_id: `run-${name}`,
  enqueue_sequence,
  name,
  description: "Roster fixture",
  spec: {
    role: "editor",
    provider: "fixture",
    model: "controlled",
    difficulty: 3,
    thinking: "off",
  },
  status: "completed",
  resident: true,
  turns: 1,
  max_turns: 8,
  cleanup_errors: [],
  elapsed_ms: 1000,
  pending_updates: 0,
});

function fixture(
  t,
  { docked = false, initial = [view("amber", 2), view("bronze", 1)], copySelection } = {},
) {
  const terminal = { columns: 120, rows: 40, write() {}, hideCursor() {} };
  const tui = new TuiAltScreen(terminal, false, undefined, {
    copyOnSelect: !!copySelection,
    copySelection,
  });
  tui.requestViewRender = () => {};
  const ref = createInteractiveTuiReference(() => tui);
  const widgets = new Container();
  const text = (lines) => ({ render: () => lines, invalidate() {} });
  const viewport = docked
    ? createChatViewport({
        document: text(["chat"]),
        pendingMessages: text([]),
        status: text([]),
        widgetsAbove: widgets,
        editor: text(["╭editor", "body", "╰editor"]),
        footer: text(["footer"]),
      })
    : undefined;
  const opened = [],
    clicks = [];
  let views = initial,
    component;
  const widget = new SubagentsWidget({
    listAgents: () => views,
    stats: () => ({ resident: views.length, cleanup_uncertain: false }),
  });
  widget.onOpen((id) => opened.push(id));
  widget.setUi({
    setWidget(_key, factory) {
      widgets.clear();
      if (!factory) return;
      component = factory(ref, theme);
      const pointer = component.handleMouse;
      component.handleMouse = (event) => {
        if (event.type === "click") clicks.push(event);
        return pointer(event);
      };
      widgets.addChild(component);
      tui.setLayoutRoot(viewport?.root ?? component);
    },
  });
  tui.beforeTerminalStart();
  widget.wake();
  t.after(() => {
    widget.dispose();
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
  });
  return {
    widget,
    component,
    tui,
    terminal,
    opened,
    clicks,
    set(next, wake = true) {
      views = next;
      if (wake) widget.wake();
    },
    paint() {
      tui.doRender();
      return tui.getScreenLines().map(stripTerminalSequences);
    },
    mouse(x, y, release = false, drag = false) {
      tui.handleTerminalInput(`\x1b[<${drag ? 32 : 0};${x + 1};${y + 1}${release ? "m" : "M"}`);
    },
  };
}

test("native roster clicks toggle only the heading and counts, not the gap or column labels", (t) => {
  const h = fixture(t, {
    initial: [
      { ...view("amber", 2), status: "running" },
      {
        ...view("bronze", 1),
        runtime: { activity: "idle", context: { tokens: 250, context_window: 1000 } },
        usage: { total: { cost: 0.01 }, partial: [] },
        agent_cost: { amount: 0.11, partial: false },
      },
    ],
  });
  const click = (x, y) => {
    h.mouse(x, y);
    h.mouse(x, y, true);
  };
  const [heading, amber, activity, bronze] = h.paint();
  const column = (line, text) => visibleWidth(line.slice(0, line.indexOf(text)));
  assert.match(amber, /amber/);
  assert.match(activity, /thinking/);
  assert.match(bronze, /bronze.*\$0\.01 +\(\$0\.11\).*Roster fixture/);
  click(column(activity, "thinking"), 2);
  click(column(bronze, "Roster fixture"), 3);
  assert.deepEqual(h.opened, ["amber", "bronze"]);

  assert.equal(heading.trimEnd(), "▸ Subagents · ▹1 ✓1");
  const gap = visibleWidth(heading.trimEnd());
  click(gap, 0);
  assert.equal(h.paint()[0], heading);
  click(gap - 1, 0);
  const [expanded, ...body] = h.paint();
  assert.match(
    expanded.trimEnd(),
    /^▾ Subagents · ▹1 ✓1 {2,}Turns +Ctx +Run +\(Total\) +Time +Task$/,
  );
  assert.deepEqual(body.slice(0, 3), [amber, activity, bronze]);
  for (const x of [
    gap,
    column(expanded, "Turns"),
    column(expanded, "(Total)"),
    column(expanded, "Task"),
  ]) {
    click(x, 0);
    assert.equal(h.paint()[0], expanded, `column ${x} must not toggle the roster`);
  }
  click(column(bronze, "($0.11)"), 3);
  click(gap - 1, 0);
  assert.equal(h.paint()[0], heading);
  assert.deepEqual(h.opened, ["amber", "bronze", "bronze"], "heading clicks never open Detail");
});

test("native roster clicks stay bound to the pressed Agent, not the repainted row", (t) => {
  const h = fixture(t);
  assert.match(h.paint()[1], /amber/);
  h.mouse(0, 1);
  assert.deepEqual(h.opened, [], "press alone is inert");
  h.set([view("amber", 2), view("bronze", 3)]);
  assert.match(h.paint()[1], /bronze/);
  h.mouse(0, 1, true);
  assert.deepEqual(h.opened, [], "release cannot open the replacement row");

  h.mouse(0, 1);
  h.set([view("amber", 2), { ...view("bronze", 4), description: "Roster changed" }]);
  assert.match(h.paint()[1], /bronze.*Roster changed/);
  h.mouse(0, 1, true);
  assert.deepEqual(h.opened, ["bronze"], "a stable Agent remains clickable through repaint");

  h.mouse(0, 1);
  h.mouse(1, 1, false, true);
  h.mouse(0, 1, true);
  assert.deepEqual(h.opened, ["bronze"], "dragging away then back is not a click");
});

for (const restoreHeight of [false, true])
  test(`held native roster click is cancelled by dock reflow (height restored=${restoreHeight})`, (t) => {
    const initial = [view("amber", 3), view("bronze", 2), view("coral", 1)].map((agent) => ({
      ...agent,
      status: "running",
    }));
    const h = fixture(t, { docked: true, initial });
    const bronzeRow = (lines) => lines.findIndex((line) => line.includes("bronze"));
    const pressY = bronzeRow(h.paint());
    assert(pressY >= 0);
    h.mouse(0, pressY);
    h.set([initial[0], { ...initial[1], status: "completed" }, initial[2]]);
    const shrunk = h.paint();
    assert.notEqual(bronzeRow(shrunk), pressY);
    assert.match(shrunk[pressY - 1], /amber/, "the held point is now on amber's activity row");
    assert.match(shrunk[pressY], /thinking/);
    if (restoreHeight) {
      h.set(initial);
      assert.equal(bronzeRow(h.paint()), pressY);
    }
    h.mouse(0, pressY, true);
    assert.equal(h.clicks.length, 1, "Pi still delivered the captured native click");
    assert.deepEqual(h.opened, []);
    h.mouse(0, pressY);
    h.mouse(0, pressY, true);
    assert.deepEqual(h.opened, [restoreHeight ? "bronze" : "amber"], "a fresh click works");
  });

function dialogFixture(t, options) {
  initTheme(undefined, false);
  const h = fixture(t, options);
  const bus = createEventBus();
  const panels = new PanelCoordinator({
    pi: { events: bus, registerShortcut() {} },
    widget: h.widget,
    ready: () => true,
  });
  t.after(() => panels.dispose());
  panels.attachHost(
    {
      mode: "tui",
      ui: { theme, setWidget: (_key, factory) => factory?.(h.tui) },
      sessionManager: parentSession,
    },
    bus,
  );
  return { ...h, bus };
}

for (const start of ["before", "during"])
  test(`a roster press ${start} a dialog cannot open Detail after dismissal`, (t) => {
    const h = dialogFixture(t);
    const { bus } = h;
    assert.match(h.paint()[1], /amber/);
    if (start === "during") showApproval(bus, "dialog");
    h.mouse(0, 1);
    if (start === "before") showApproval(bus, "dialog");
    closeApproval(bus, "dialog");
    h.mouse(0, 1, true);
    assert.equal(h.tui.hasOverlayEntries, false, "a stable row cannot revive the press");
    h.mouse(0, 1);
    h.mouse(0, 1, true);
    assert.equal(h.tui.hasOverlayEntries, true, "a fresh click opens Detail");
  });

test("a dialog blocks roster controls without turning a drag on them into a copy", (t) => {
  const copySelection = t.mock.fn(() => true);
  const h = dialogFixture(t, { copySelection });
  const row = h.paint()[1];
  assert.match(row, /amber/);
  showApproval(h.bus, "dialog");
  const drag = (y, from, to) => {
    h.mouse(from, y);
    h.mouse(to, y, false, true);
    h.mouse(to, y, true);
    return h.tui.hasActiveSelection();
  };
  assert.equal(drag(1, 0, 18), false, "the blocked Agent row still claims the press");
  assert.equal(drag(0, 0, 6), false, "so does the heading");
  assert.equal(copySelection.mock.callCount(), 0);
  assert.equal(drag(1, visibleWidth(row.trimEnd()) + 1, 0), true, "blank space allows selection");
  assert.match(copySelection.mock.calls[0].arguments[0], /amber/);
  closeApproval(h.bus, "dialog");
});

test("native roster rejects a selection-derived click with no painted row press", (t) => {
  const h = fixture(t);
  const line = h.paint()[1];
  const x = visibleWidth(line.trimEnd()) + 1;
  h.mouse(x, 1);
  h.set([{ ...view("amber", 2), description: "w".repeat(110) }, view("bronze", 1)]);
  assert(x < visibleWidth(h.paint()[1].trimEnd()), "the new paint places a row under the press");
  h.mouse(x, 1, true);
  assert.equal(h.clicks.length, 1, "Pi delivered a text-selection synthetic click");
  assert.deepEqual(h.opened, []);
});

test("click-only roster hosts use the last paint and revalidate that Agent", (t) => {
  const h = fixture(t);
  h.paint();
  const click = { type: "click", button: "left", x: 0, y: 1 };
  h.component.handleMouse(click);
  assert.deepEqual(h.opened, ["amber"]);
  h.set([view("bronze", 1)], false);
  h.component.handleMouse(click);
  assert.deepEqual(h.opened, ["amber"], "unpainted removal invalidates the old Agent");
  h.set([view("bronze", 1)]);
  assert.match(h.paint()[1], /bronze/);
  h.component.handleMouse(click);
  assert.deepEqual(h.opened, ["amber", "bronze"]);
});
