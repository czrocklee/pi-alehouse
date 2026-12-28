import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { TuiAltScreen, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { applyPanelAppearance } from "../../../packages/joinery/controls.ts";
import { detailEntry } from "../../support/detail-fixture.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { AgentsPanel } = await jiti.import("../../../packages/steward/ui/agents-panel.ts");
const theme = {
  fg: (_color, text) => text,
  bg: (_color, text) => text,
  bold: (text) => text,
};
const transcript = ["Copyable first line", "Second body line", "Last transcript line"];

// Controlled pinned SDK compositor/input/clipboard callback only: no real TTY,
// provider, credentials, OS clipboard or human interaction is exercised.
function fixture(t, borderLabels, { scrollable = false } = {}) {
  applyPanelAppearance({ borderLabels: borderLabels });
  const terminal = { columns: 110, rows: 50, write() {}, hideCursor() {} };
  const copies = [],
    actions = [];
  const tui = new TuiAltScreen(terminal, false, undefined, {
    copySelection: async (text) => {
      copies.push(text);
      return true;
    },
  });
  tui.requestRender = () => {};
  tui.setLayoutRoot({
    render: () => Array(50).fill("BACKGROUND ".repeat(10)),
    invalidate() {},
  });
  const body = scrollable
    ? [...transcript, ...Array.from({ length: 60 }, (_, index) => `Extra transcript row ${index}`)]
    : transcript;
  const view = {
    owner_id: "owner",
    generation: "generation",
    agent_id: "worker",
    run_id: "run-worker",
    name: "worker",
    task: 1,
    description: "Fixture task",
    status: "completed",
    phase: "settled",
    execution_exited: true,
    finalization_pending: false,
    turns: 1,
    elapsed_ms: 100,
    cleanup_errors: [],
    discarded_inputs: [],
    spec: {
      provider: "fixture",
      model: "model",
      thinking: "off",
      role: "worker",
      cwd: "/fixture",
      context_mode: "none",
    },
  };
  const panel = new AgentsPanel({
    tui,
    theme,
    frame: true,
    initialAgentId: "worker",
    done: () => actions.push("close"),
    snapshot: () => [detailEntry(view)],
    transcript: () => ({
      frame: () => ({
        lineCount: body.length,
        slice: (start, count) => body.slice(start, start + count),
      }),
    }),
  });
  const first = transcript[0],
    last = transcript[2];
  const handle = tui.showOverlay(panel, { row: 3, col: 7, width: 80 });
  tui.beforeTerminalStart();
  t.after(() => {
    panel.dispose();
    handle.hide();
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
    applyPanelAppearance({ borderLabels: true });
  });
  const paint = () => tui.doRender();
  paint();
  if (scrollable) {
    tui.handleTerminalInput("\x1b[H");
    paint();
  }
  const bounds = handle.getBounds();
  assert(bounds);
  const lines = tui.getScreenLines().map(stripTerminalSequences);
  const top = lines.findIndex((line) => line.includes(first));
  const bottom = lines.findIndex((line) => line.includes(last));
  assert(top >= 0 && bottom > top, "the pane must paint at least two selectable text rows");
  const start = { x: lines[top].indexOf(first), y: top };
  const end = { x: lines[bottom].trimEnd().length - 2, y: bottom };
  const pointer = (type, point) =>
    tui.handleTerminalInput(
      `\x1b[<${type === "drag" ? 32 : 0};${point.x + 1};${point.y + 1}${type === "release" ? "m" : "M"}`,
    );
  return { tui, panel, handle, copies, actions, bounds, paint, pointer, start, end };
}

function assertHighlightInside(h) {
  let highlighted = 0;
  for (const [row, line] of h.tui.getScreenLines().entries()) {
    const begin = line.indexOf("\x1b[7m");
    if (begin < 0) continue;
    highlighted++;
    const end = line.lastIndexOf("\x1b[27m");
    assert(end > begin);
    const from = visibleWidth(line.slice(0, begin));
    const to = visibleWidth(line.slice(0, end));
    assert(row >= h.start.y && row <= h.end.y);
    assert(from > h.bounds.col, "left frame/background must not be highlighted");
    assert(to < h.bounds.col + h.bounds.width, "right frame/background must not be highlighted");
  }
  assert(highlighted >= 2, "multiple actual screen rows must be highlighted");
}

for (const borderLabels of [true, false])
  test(`Agents: body selection bounds native highlight and copy (labels=${borderLabels})`, async (t) => {
    const h = fixture(t, borderLabels);
    assert.equal(h.start.x, h.bounds.col + 2, "transcript begins after frame and one gutter cell");
    h.pointer("press", h.start);
    h.pointer("drag", h.end);
    h.paint();
    assertHighlightInside(h);
    h.pointer("release", h.end);
    await Promise.resolve();
    assert.equal(h.copies.length, 1, "native copy-on-select path must run");
    const copied = h.copies[0];
    assert(copied.includes("\n"));
    assert(!/BACKGROUND|[│┃╭╮╰╯✕]/u.test(copied), copied);
    assert.equal(copied, transcript.join("\n"));
    assert.deepEqual(h.actions, [], "selecting text must not activate a control");
  });

test("Agents: actual transcript scrolling cancels selection before release or copy", async (t) => {
  const h = fixture(t, true, { scrollable: true });
  h.pointer("press", h.start);
  h.pointer("drag", h.end);
  assert.equal(h.tui.hasActiveSelection(), true);
  h.tui.handleTerminalInput("\x1b[B");
  h.paint();
  assert(
    !h.tui.getScreenLines().some((line) => stripTerminalSequences(line).includes(transcript[0])),
    "Down must actually move away from the first transcript row",
  );
  assert.equal(h.tui.hasActiveSelection(), false);
  assert.equal(await h.tui.copyActiveSelectionToClipboard(), false);
  h.pointer("release", h.end);
  assert.deepEqual(h.copies, []);
});

test("Agents: page navigation retires native text selection", async (t) => {
  const h = fixture(t, true);
  h.pointer("press", h.start);
  h.pointer("drag", h.end);
  assert.equal(h.tui.hasActiveSelection(), true);
  h.panel.handleInput("i");
  assert.equal(h.tui.hasActiveSelection(), false);
  assert.equal(await h.tui.copyActiveSelectionToClipboard(), false);
  assert.deepEqual(h.copies, []);
});
