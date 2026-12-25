// Agent Detail as a whole centered panel, at every width it opens in.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { applyPanelAppearance } from "../../../packages/joinery/controls.ts";
import { assertHintsAct, assertPanelRules, edgeLabel } from "../../support/panel-rules.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { DetailPane } = await jiti.import("../../../packages/steward/ui/agent-detail.ts");
const { addToLedger } = await jiti.import("../../../packages/hearth/core/usage-ledger.ts");

const style = (code, off) => (text) => `\x1b[${code}m${text}\x1b[${off}m`;
const colors = {
  accent: 36,
  muted: 90,
  dim: 37,
  warning: 33,
  error: 31,
  borderAccent: 34,
  borderMuted: 35,
};
const theme = {
  fg: (color, text) => style(colors[color] ?? 39, 39)(text),
  bold: style(1, 22),
  underline: style(4, 24),
};

const agent = (name, overrides = {}) => ({
  agent_id: name,
  input: {
    view: {
      owner_id: "o",
      generation: "g",
      agent_id: name,
      run_id: `run-${name}`,
      name,
      task: 2,
      description: "Review the parser",
      spec: {
        provider: "anthropic",
        model: "opus",
        thinking: "high",
        role: "reviewer",
        difficulty: 4,
        cwd: "/work",
        context_mode: "none",
      },
      status: "running",
      phase: "executing",
      execution_exited: false,
      finalization_pending: false,
      resident: true,
      resumable: false,
      owner_blocked: false,
      pending_updates: 0,
      elapsed_ms: 64_900,
      turn_elapsed_ms: 9_400,
      turns: 4,
      max_turns: 80,
      runtime: { activity: "generating", context: { tokens: 42_000, context_window: 200_000 } },
      usage: addToLedger(
        undefined,
        { input: 12_000, output: 8_000, cache_read: 410_000, cache_write: 0, cost: 0.4 },
        "anthropic/opus",
      ),
      agent_cost: { amount: 1.25, partial: false },
      cleanup_errors: [],
      discarded_inputs: [],
      ...overrides,
    },
    live: { active_tools: [], tool_uses: 12, preview: "" },
  },
});
const waiting = { status: "needs_input", outcome: { question: "Which one?" } };
const settled = { status: "completed", phase: "settled", execution_exited: true };
const troubled = { cleanup_errors: ["a", "b", "c"], discarded_inputs: ["d"], pending_updates: 3 };
const rosters = {
  one: [agent("elm")],
  waiting: [agent("elm", waiting), agent("oak")],
  settled: [agent("elm", settled), agent("oak", waiting), agent("fir", settled)],
  many: ["elm", "oak", "fir", "ash", "yew", "bay", "box"].map((name, index) =>
    agent(name, index === 0 ? troubled : index % 3 === 0 ? waiting : {}),
  ),
  none: [],
};

function mount(
  t,
  { roster = rosters.settled, rows = 30, frame = true, lines = 60, centeredResize = false } = {},
) {
  let closes = 0;
  const stops = [];
  const pane = new DetailPane({
    tui: { terminal: { columns: 160, rows }, requestRender() {} },
    theme,
    snapshot: () => roster,
    transcript: () => ({
      frame: () => ({
        lineCount: lines,
        slice: (start, count) =>
          Array.from({ length: Math.min(count, lines - start) }, (_, i) => `line ${start + i}`),
      }),
    }),
    initial: "elm",
    done: () => closes++,
    onStop: (run) => stops.push(run),
    onSteer: () => true,
    frame,
    centeredResize,
  });
  t.after(() => pane.dispose());
  return { pane, stops, closes: () => closes };
}
const plain = (rows) => rows.map((row) => stripTerminalSequences(row));
/** A press, its release and the click they make, as Pi sends them. */
function click(pane, rows, text, clickCount = 1) {
  const y = plain(rows).findLastIndex((row) => row.includes(text));
  assert.notEqual(y, -1, `${text}\n${plain(rows).join("\n")}`);
  const row = plain(rows)[y];
  const at = { x: visibleWidth(row.slice(0, row.indexOf(text))), y, width: 96, button: "left" };
  for (const type of ["press", "release", "click"]) pane.handleMouse({ ...at, type, clickCount });
}

test("every key Agent Detail shows can be clicked, in every layer", (t) => {
  t.after(() => applyPanelAppearance({ borderLabels: true }));
  const seen = new Set();
  const layers = { transcript: [], info: ["i"], menu: ["."], draft: ["m", "h", "i"], stop: ["s"] };
  for (const borderLabels of [true, false]) {
    applyPanelAppearance({ borderLabels });
    for (const [layer, keys] of Object.entries(layers))
      for (const width of [40, 60, 96]) {
        const start = () => {
          const { pane, stops, closes } = mount(t, { roster: rosters.many });
          const paint = () => pane.render(width);
          for (const key of keys) {
            paint();
            pane.handleInput(key);
          }
          return {
            paint,
            key: (data) => pane.handleInput(data),
            click: (x, y) => {
              for (const type of ["press", "release", "click"])
                pane.handleMouse({ type, x, y, width, button: "left", clickCount: 1 });
            },
            outcome: () => ({ closes: closes(), stops: stops.length }),
          };
        };
        const where = `${layer} ${width} ${borderLabels}`;
        // A menu takes the first click beside it, also one on another key.
        const except = layer === "menu" ? ["m", "s", "M", "S"] : [];
        for (const name of assertHintsAct(start, { borderLabels, where, except })) seen.add(name);
      }
  }
  // Before the panel closes by itself, an empty roster still offers the way out.
  const empty = mount(t, { roster: rosters.none });
  click(empty.pane, empty.pane.render(96), "Esc close");
  assert.equal(empty.closes(), 1);
  for (const name of [".", "m", "s", "Esc"]) assert(seen.has(name), `${name} was painted`);
});

for (const borderLabels of [true, false])
  test(`Agent Detail follows the panel rules (${borderLabels ? "Inlaid" : "Inset"})`, (t) => {
    applyPanelAppearance({ borderLabels });
    t.after(() => applyPanelAppearance({ borderLabels: true }));
    for (const [name, roster] of Object.entries(rosters))
      for (const [page, keys] of Object.entries({ transcript: [], info: ["i"], menu: ["."] }))
        for (const rows of [16, 40]) {
          const { pane } = mount(t, { roster, rows });
          pane.render(96);
          for (const key of keys) pane.handleInput(key);
          for (let width = 28; width <= 120; width++)
            assertPanelRules(pane.render(width), {
              width,
              borderLabels,
              focused: true,
              where: `${name}, ${page}, ${width}×${rows}`,
            });
        }
  });

test("inlaid title and hint fills stay muted between the focused corners", (t) => {
  const { pane } = mount(t, { centeredResize: true });
  pane.render(96);
  pane.handleInput("\u001b[H"); // Home exposes the jump hint and its separator.
  const rows = pane.render(96);
  const top = rows[0];
  const bottom = rows.at(-1);
  assert.match(stripTerminalSequences(top), /──+ □ ✕ ─╮$/u);
  assert.match(stripTerminalSequences(bottom), /──+ ↓ \d+ more ─ /u);
  for (const row of [top, bottom]) {
    const painted = (role) =>
      row
        .split(`\x1b[${colors[role]}m`)
        .slice(1)
        .map((part) => part.split("\x1b")[0])
        .join("");
    const text = stripTerminalSequences(row);
    assert.equal(painted("borderAccent"), text.slice(0, 2) + text.slice(-2));
    assert.equal(painted("borderMuted"), text.slice(2, -2).replaceAll(/[^─]/gu, ""));
  }
});

test("the title names the Agent, the Run and its task in that order", (t) => {
  const { pane } = mount(t);
  assert.match(
    plain(pane.render(96))[0],
    /^╭─ elm \(reviewer\/d4\) · #2 Review the parser ─+ ✕ ─╮$/u,
  );
});

test("the metrics group what answers one question, under a joined divider", (t) => {
  const { pane } = mount(t, { roster: rosters.one });
  const rows = plain(pane.render(96));
  assert.match(rows.at(-3), /^├─+┤$/u);
  assert.match(
    rows.at(-2),
    /^│ ⠋ opus\/high · ↻4\/80 ctx ≈42k\/200k · ↑422k \(97\.2%\) ↓8\.0k \$0\.40 \(\$1\.25 total\) · 1m04s turn 9s /u,
  );
});

test("an Agent that waits for an answer has one question mark", (t) => {
  const { pane } = mount(t);
  const hints = edgeLabel(pane.render(96), "bottom", true);
  assert.match(hints, / ✓ elm {2}\? oak {2}✓ fir /u);
  assert.doesNotMatch(hints, /‹|›/u);
});

test("Esc says and does what it does next, by key and by click", (t) => {
  const { pane, closes } = mount(t, { roster: rosters.one });
  pane.render(96);
  pane.handleInput("i");
  const info = pane.render(96);
  click(pane, info, "Esc back", 2);
  assert.equal(closes(), 0);
  assert.match(edgeLabel(pane.render(96), "bottom", true), /Esc back/u, "a second click is spent");
  click(pane, info, "Esc back");
  const transcript = pane.render(96);
  assert.match(edgeLabel(transcript, "bottom", true), /Esc close/u);
  click(pane, transcript, "Esc close");
  assert.equal(closes(), 1);
});

test("the Stop prompt names its Agent and shows only where all of it fits", (t) => {
  const prompt = "Stop elm? · Ctrl+S stop · Esc cancel";
  const { pane, stops } = mount(t, { roster: rosters.many });
  for (let width = 28; width <= 120; width++) {
    const offered = / stop |S · /u.test(edgeLabel(pane.render(width), "bottom", true));
    assert.equal(offered, width - 6 >= visibleWidth(prompt), String(width));
    pane.handleInput("s");
    const hints = edgeLabel(pane.render(width), "bottom", true);
    assert.equal(hints.includes(prompt), offered, `${width}: ${hints}`);
    if (offered) pane.handleInput("\x1b");
  }
  pane.render(96);
  pane.handleInput("s");
  click(pane, pane.render(96), "Esc cancel");
  assert.doesNotMatch(edgeLabel(pane.render(96), "bottom", true), /Stop/u);
  click(pane, pane.render(96), "stop");
  click(pane, pane.render(96), "Ctrl+S");
  assert.deepEqual(stops, ["run-elm"]);
});
