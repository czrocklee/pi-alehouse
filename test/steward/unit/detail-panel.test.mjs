// Agent Detail at every width of the centered Agents panel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { applyPanelAppearance } from "../../../packages/joinery/controls.ts";
import { runningDetailView } from "../../support/detail-fixture.mjs";
import { styledText } from "../../support/panel-style.mjs";
import { assertHintsAct, assertPanelRules, edgeLabel } from "../../support/panel-rules.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { AgentsPanel } = await jiti.import("../../../packages/steward/ui/agents-panel.ts");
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
    view: runningDetailView(name, {
      owner_id: "o",
      generation: "g",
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
      elapsed_ms: 64_900,
      turn_elapsed_ms: 9_400,
      turns: 4,
      runtime: { activity: "generating", context: { tokens: 42_000, context_window: 200_000 } },
      usage: addToLedger(
        undefined,
        { input: 12_000, output: 8_000, cache_read: 410_000, cache_write: 0, cost: 0.4 },
        "anthropic/opus",
      ),
      agent_cost: { amount: 1.25, partial: false },
      ...overrides,
    }),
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
  const pane = new AgentsPanel({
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
    initialAgentId: "elm",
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

test("a narrow empty transcript wraps the wait reason and clears it when work starts", (t) => {
  const roster = [agent("elm", { status: "queued", queued_for: "capacity" })];
  const { pane } = mount(t, { roster, lines: 0 });
  const rows = plain(pane.render(32));
  assert.match(rows.join("\n"), /Waiting for provider[\s\S]*capacity · anthropic/);
  roster[0] = agent("elm");
  assert.doesNotMatch(plain(pane.render(32)).join("\n"), /Waiting for/);
});

test("one narrow transcript row distinguishes capacity from a blocking task", (t) => {
  const roster = [agent("elm", { status: "queued", queued_for: "capacity" })];
  const { pane } = mount(t, { roster, frame: false, rows: 6, lines: 0 });
  const widths = [12, 20, 21, 22, 28];
  for (const width of widths) assert.match(plain(pane.render(width))[1], /capacity/i);
  roster[0] = agent("elm", {
    status: "queued",
    queued_for: "dependencies",
    dependencyLabels: ["provider #2"],
  });
  for (const width of widths) assert.match(plain(pane.render(width))[1], /provider #2/);
});

test("two narrow transcript rows never cut the capacity reason in half", (t) => {
  const roster = [agent("elm", { status: "queued", queued_for: "capacity" })];
  const { pane } = mount(t, { roster, frame: false, rows: 8, lines: 0 });
  for (const width of [12, 14, 16, 17])
    assert.match(plain(pane.render(width)).slice(1, 3).join("\n"), /capacity/i, `width ${width}`);
});

test("a long list of dependencies starts with the wait reason, not the last name", (t) => {
  const dependencyLabels = ["oak", "ash", "pine", "fir"].map(
    (name) => `${name.padEnd(24, "a")} #1`,
  );
  const roster = [agent("elm", { status: "queued", queued_for: "dependencies", dependencyLabels })];
  const { pane } = mount(t, { roster, rows: 8, lines: 0 });
  const text = plain(pane.render(40)).join("\n");
  assert.match(text, /Waiting for oak/);
  assert.match(text, /pine.*…/, "the last visible wait row signals omitted dependencies");

  const tall = mount(t, { roster, rows: 30, lines: 0 });
  assert.ok(plain(tall.pane.render(40)).join("\n").includes(dependencyLabels.at(-1)));
});

test("a queued follow-up keeps the Agent's transcript and Stop control", (t) => {
  const roster = [agent("elm", { status: "queued", queued_for: "capacity" })];
  const { pane, stops } = mount(t, { roster, lines: 1 });
  const text = plain(pane.render(96)).join("\n");
  assert.match(text, /line 0/);
  assert.doesNotMatch(text, /Waiting for provider capacity/);
  pane.handleInput("s");
  pane.render(96);
  pane.handleInput("\x13");
  assert.deepEqual(stops, [roster[0].input.view.run_id]);
});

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
    const cells = styledText(row);
    for (const [, style] of [...cells.slice(0, 2), ...cells.slice(-2)])
      assert.deepEqual(style, [1, colors.borderAccent]);
    for (const [glyph, style] of cells.slice(2, -2)) {
      if (glyph === "─") assert.deepEqual(style, [colors.borderMuted]);
      else assert.ok(!style.includes(colors.borderAccent));
    }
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
