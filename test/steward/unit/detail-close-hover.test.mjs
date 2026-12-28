import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { stripTerminalSequences } from "@earendil-works/pi-tui";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { AgentsPanel } = await jiti.import("../../../packages/steward/ui/agents-panel.ts");
const theme = {
  fg: (color, text) =>
    `\x1b[${color === "muted" ? 90 : color === "error" ? 31 : 36}m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
};
const move = (x = 76, y = 0) => ({ type: "move", button: "none", x, y });
function host() {
  let component,
    renders = 0;
  const tui = {
    terminal: { columns: 100, rows: 40 },
    requestRender: () => renders++,
    handleViewportInput: (event) => (event.outside ? "outside" : component?.handleMouse(event)),
  };
  return {
    tui,
    original: tui.handleViewportInput,
    renders: () => renders,
    mount: (view) => {
      component = view;
    },
  };
}
function hover(t, f, component) {
  f.mount(component);
  t.after(() => component.dispose());
  const initial = component.render(80);
  const before = f.renders();
  f.tui.handleViewportInput(move());
  assert.equal(f.renders(), before + 1);
  const hovered = component.render(80);
  assert.notEqual(hovered[0], initial[0]);
  assert.equal(stripTerminalSequences(hovered[0]), stripTerminalSequences(initial[0]));
  assert.deepEqual(hovered.slice(1), initial.slice(1));
  f.tui.handleViewportInput(move(76));
  assert.equal(f.renders(), before + 1);
  assert.deepEqual(component.render(80), hovered, "normal repaint preserves hover");
  f.tui.handleViewportInput(move(5, 2));
  assert.deepEqual(component.render(80), initial, "within-panel leave clears hover");
  f.tui.handleViewportInput(move());
  assert.equal(f.tui.handleViewportInput({ outside: true }), "outside");
  assert.deepEqual(
    component.render(80),
    initial,
    "other components clear hover without retargeting",
  );
  assert.equal(f.tui.handleViewportInput, f.original);
  return initial;
}
function detail(t, extra = {}) {
  const f = host(),
    stops = [],
    closes = [],
    selections = [];
  const view = {
    owner_id: "owner",
    generation: "generation",
    agent_id: "agent",
    run_id: "run",
    name: "worker",
    description: "Fixture task",
    status: "running",
    phase: "executing",
    execution_exited: false,
    finalization_pending: false,
    elapsed_ms: 0,
    turns: 0,
    cleanup_errors: [],
    discarded_inputs: [],
    spec: {
      provider: "fixture",
      model: "model",
      thinking: "low",
      role: "worker",
      difficulty: 3,
      cwd: "/fixture",
      context_mode: "none",
    },
  };
  const pane = new AgentsPanel({
    tui: f.tui,
    theme,
    frame: true,
    initialAgentId: "agent",
    snapshot: () => [
      { agent_id: "agent", input: { view, live: { active_tools: [], tool_uses: 0, preview: "" } } },
    ],
    transcript: () => undefined,
    done: () => closes.push(true),
    onStop: (run) => stops.push(run),
    onSelect: (id) => selections.push(id),
    ...extra,
  });
  t.after(() => pane.dispose());
  f.mount(pane);
  return { ...f, pane, view, stops, closes, selections };
}

test("AgentsPanel hover affects only close chrome, never Stop intent or selection", (t) => {
  const f = detail(t);
  hover(t, f, f.pane);
  f.pane.handleInput("s");
  const armed = f.pane.render(80);
  assert(stripTerminalSequences(armed.at(-1)).includes("Ctrl+S stop"));
  f.tui.handleViewportInput(move());
  const hovered = f.pane.render(80);
  assert.deepEqual(hovered.slice(1), armed.slice(1), "hover does not cancel or confirm Stop");
  assert.deepEqual(f.stops, []);
  assert.deepEqual(f.closes, []);
  assert.deepEqual(f.selections, []);
  assert.match(stripTerminalSequences(hovered[0]), /Fixture task/);
  f.pane.resetCloseHover();
  assert.equal(f.tui.handleViewportInput, f.original, "approval hiding detaches hover immediately");
  f.tui.handleViewportInput(move());
  assert.equal(f.tui.handleViewportInput, f.original, "hidden geometry cannot reenter hover");
  f.tui.handleViewportInput({ type: "click", button: "left", x: 76, y: 0 });
  assert.deepEqual(f.closes, []);
  assert.deepEqual(f.pane.render(80), armed, "reveal repaints without stale close hover");
});

test("AgentsPanel height-only relayout clears returned hover without Stop or selection effects", (t) => {
  let count = 0;
  const f = detail(t, {
    transcript: () => ({
      frame: () => ({
        lineCount: count,
        slice: (_start, size) => Array(size).fill("Transcript row"),
      }),
    }),
  });
  const initial = f.pane.render(80);
  f.tui.handleViewportInput(move());
  assert.notEqual(f.pane.render(80)[0], initial[0]);
  count = 30;
  const grown = f.pane.render(80);
  assert.notEqual(grown.length, initial.length);
  assert.equal(grown[0], initial[0], "first grown paint is not stale-highlighted");
  assert.equal(f.tui.handleViewportInput, f.original);
  f.tui.handleViewportInput(move());
  const hovered = f.pane.render(80);
  assert.notEqual(hovered[0], grown[0]);
  assert.deepEqual(f.pane.render(80), hovered, "unchanged actual height retains hover");
  assert.deepEqual(f.stops, []);
  assert.deepEqual(f.closes, []);
  assert.deepEqual(f.selections, []);
  assert.match(stripTerminalSequences(hovered[0]), /Fixture task/);
});

test("AgentsPanel narrow, invalidated, docked and disposed geometry never keeps hover", (t) => {
  const f = detail(t);
  f.pane.render(80);
  f.tui.handleViewportInput(move());
  assert.deepEqual(f.pane.render(10), []);
  assert.equal(f.tui.handleViewportInput, f.original);
  f.tui.handleViewportInput(move());
  assert.equal(f.tui.handleViewportInput, f.original);
  f.pane.render(80);
  f.tui.handleViewportInput(move());
  f.pane.invalidate();
  assert.equal(f.tui.handleViewportInput, f.original);
  f.pane.render(80);
  f.tui.handleViewportInput(move());
  f.pane.dispose();
  assert.equal(f.tui.handleViewportInput, f.original);
  assert.deepEqual(f.pane.render(80), []);
  const docked = detail(t, { frame: false });
  const initial = docked.pane.render(80);
  docked.tui.handleViewportInput(move());
  assert.deepEqual(docked.pane.render(80), initial);
  assert.equal(docked.tui.handleViewportInput, docked.original);
});
