import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, styleText, visibleWidth } from "@earendil-works/pi-tui";
import { resolveUsageThresholds } from "../../../src/settings/ui.ts";
import { renderWidget } from "../../../dist/packages/steward/ui/subagents-widget.js";
import { owner, run, theme } from "../../support/widget-fixture.mjs";

const CODE = { success: 32, warning: 33, error: 31, dim: 90, muted: 35, text: 36, accent: 34 };
const styled = {
  fg: (color, text) => `\x1b[${CODE[color] ?? 37}m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
};

const frame = (runs, options = {}) =>
  renderWidget({
    runs,
    owner,
    theme,
    width: 160,
    maxLines: 13,
    spinnerFrame: 0,
    shouldShowFinished: () => true,
    ...options,
  });
const header = (result, id) => stripTerminalSequences(result.lines[result.hits.indexOf(id)]);
const at = (line, token, end = false) => {
  const index = line.indexOf(token);
  assert(index >= 0, `${token}: ${line}`);
  return visibleWidth(line.slice(0, index)) + (end ? visibleWidth(token) : 0);
};
// Identify the cost itself before elapsed/task, not an unrelated later dash.
const costEnd = (line) => {
  const match =
    /(—|\$(?:\d+\.\d{2}|\?) \(≥?\$\d+\.\d{2} total\)) +(?:12s|1h02m) {2}Review task$/.exec(line);
  assert(match, `missing cost/elapsed/task suffix: ${line}`);
  return visibleWidth(line.slice(0, match.index)) + visibleWidth(match[1]);
};
const spans = (line) =>
  line.split("\x1b[").flatMap((part) => {
    const match = /^(\d+)m(.*)$/s.exec(part);
    return match && Number(match[1]) !== 0 ? [[Number(match[1]), match[2]]] : [];
  });

/** Mixed-width roster: CJK identity, differing turn/context/cost/elapsed
 * widths, missing snapshots and an unknown context observation. */
const roster = () => [
  run("复核", {
    name: "复核",
    description: "Review task",
    status: "running",
    turns: 23,
    max_turns: 65,
    cost: 0.27,
    agent_cost: { amount: 1.25, partial: false },
    runtime: { activity: "idle", context: { tokens: 170, context_window: 1000 } },
  }),
  run("calm", {
    name: "calm",
    description: "Review task",
    status: "completed",
    turns: 9,
    max_turns: 60,
    cost: 12.3,
    agent_cost: { amount: 15, partial: true },
    elapsed_ms: 3723000,
    runtime: { activity: "idle", context: { tokens: 50, context_window: 1000 } },
  }),
  run("mystery", { name: "mystery", description: "Review task", status: "completed" }),
  run("unknown", {
    name: "unknown",
    description: "Review task",
    status: "completed",
    agent_cost: { amount: 3, partial: false },
    runtime: { activity: "idle", context: { tokens: null, context_window: 1000 } },
  }),
];

test("metric labels align left and numbers right while extra width pads internally", () => {
  for (const expanded of [false, true]) {
    const result = frame(roster(), { expanded });
    const [busy, calm, mystery, unknown] = ["复核", "calm", "mystery", "unknown"].map((id) =>
      header(result, id),
    );
    // The requested example values, byte for byte: the label sits at the
    // shared left edge, the value at the shared right edge, and the extra
    // width becomes internal padding between them.
    // Sanity baseline: the widest row (busy) still matches exactly; the
    // padded calm assertion below is the real feature regression.
    assert(busy.includes("↻23/65  ctx 17%"), busy);
    assert(calm.includes("↻ 9/60  ctx  5%"), calm);

    // Turn marker and ctx label start at the shared metric left edge; all
    // four rows share it, including the unknown-context row.
    assert.equal(
      new Set([at(busy, "↻"), at(calm, "↻"), at(mystery, "↻"), at(unknown, "↻")]).size,
      1,
    );
    assert.equal(new Set([at(busy, "ctx"), at(calm, "ctx"), at(unknown, "ctx")]).size, 1);
    // Numeric suffixes share the right edge; the unknown row's value ends
    // there too (its turns come from the base snapshot: 3/256).
    assert.equal(
      new Set([
        at(busy, "23/65", true),
        at(calm, "9/60", true),
        at(mystery, "3/256", true),
        at(unknown, "3/256", true),
      ]).size,
      1,
    );
    assert.equal(
      new Set([at(busy, "17%", true), at(calm, "5%", true), at(unknown, "?", true)]).size,
      1,
    );

    // An absent context is a bare dash in the same column: no label, no
    // invented zero. Like every unlabeled cell it right-aligns to the
    // numeric edge and pads on the left instead of reserving label width.
    assert.doesNotMatch(mystery, /ctx/);
    assert.equal(at(mystery, "—", true), at(busy, "17%", true));
    assert(at(mystery, "—") > at(busy, "ctx"), "the dash pads left like unlabeled cells");
    assert(unknown.includes("ctx   ?"), unknown);
    assert.equal(at(unknown, "ctx"), at(busy, "ctx"));
    assert.equal(at(unknown, "?", true), at(busy, "17%", true));
    assert.doesNotMatch(unknown, /ctx\s+0%/);

    // Non-labeled metrics stay purely right-aligned: shorter values pad left.
    assert.equal(
      new Set([busy, calm, mystery, unknown].map(costEnd)).size,
      1,
      "unlabeled cost right-aligns and a missing cost keeps its dash",
    );
    assert(
      at(busy, "$0.27 (") > at(calm, "$12.30 (≥$15.00 total)"),
      "shorter pair pads on the left",
    );
    assert.match(unknown, /\$\? \(\$3\.00 total\)/);
    assert.equal(
      new Set(
        [busy, calm, mystery, unknown].map((line) =>
          at(line, line.includes("1h02m") ? "1h02m" : "12s", true),
        ),
      ).size,
      1,
      "unlabeled elapsed right-aligns",
    );

    // Task starts share one column and follow elapsed by exactly two spaces.
    const taskStarts = new Set(
      [busy, calm, mystery, unknown].map((line) => at(line, "Review task")),
    );
    assert.equal(taskStarts.size, 1, "all four task labels share one start column");
    for (const line of [busy, calm, mystery, unknown])
      assert.match(line, /(?:12s|1h02m) {2}Review task$/, line);
    assert(result.lines.every((line) => visibleWidth(line) <= 160));
  }
});

test("custom context bands guard rounding and only alerts get narrow-row priority", () => {
  const ui = {
    contextUsage: {
      warningAt: 40,
      criticalAt: 60,
      colors: { normal: "error", warning: "success", critical: "accent" },
    },
  };
  const { thresholds } = resolveUsageThresholds({ user: { ui } });
  const paint = (tokens, width) => {
    const row = run("orca", {
      name: "orca",
      status: "completed",
      description: "Review lifecycle transitions",
      cost: 0.27,
      runtime: { activity: "idle", context: { tokens, context_window: 1000 } },
    });
    const result = frame([row], { width, theme: styled, thresholds });
    const line = result.lines[result.hits.indexOf("orca")];
    assert.ok(visibleWidth(line) <= width, line);
    return spans(line).filter(([, text]) => text.startsWith("ctx "));
  };
  assert.deepEqual(paint(399, 160), [[CODE.error, "ctx 39%"]]);
  assert.deepEqual(paint(599, 160), [[CODE.success, "ctx 59%"]]);
  assert.deepEqual(paint(600, 160), [[CODE.accent, "ctx 60%"]]);
  assert.deepEqual(paint(null, 160), [[CODE.dim, "ctx ?"]]);
  assert.deepEqual(paint(399, 55), []);
  assert.deepEqual(paint(400, 55), [[CODE.success, "ctx 40%"]]);
  assert.deepEqual(paint(600, 55), [[CODE.accent, "ctx 60%"]]);
});

test("a full context reaches the 100% critical band even when scaling loses precision", () => {
  const { thresholds } = resolveUsageThresholds({
    user: { ui: { contextUsage: { criticalAt: 100 } } },
  });
  const tokens = 400_000_000_000_001;
  const row = run("full", {
    status: "completed",
    runtime: { activity: "idle", context: { tokens, context_window: tokens } },
  });
  const result = frame([row], { thresholds, theme: styled });
  const line = result.lines[result.hits.indexOf("full")];
  assert.ok(line.includes(styled.fg("error", "ctx 100%")), line);
});

test("the aligned widget uses the configured terminal color without moving the context cells", () => {
  const ui = {
    contextUsage: { warningAt: 15, colors: { normal: "cyan", warning: "orange" } },
  };
  const { thresholds } = resolveUsageThresholds({ user: { ui } });
  const result = frame(roster(), {
    thresholds,
    theme: { ...styled, style: (text, options) => styleText(text, options, "truecolor") },
  });
  const plain = frame(roster());
  for (const [id, expected] of [
    ["calm", "\x1b[38;5;6mctx  5%\x1b[39m"],
    ["复核", "\x1b[38;5;16mctx 17%\x1b[39m"],
  ]) {
    const line = result.lines[result.hits.indexOf(id)];
    assert.ok(line.includes(expected), line);
    assert.equal(stripTerminalSequences(line), header(plain, id));
  }
});

test("severity tints wrap the whole realigned cell without changing thresholds", () => {
  const cases = [
    ["near", 55, 65, 920, CODE.warning, CODE.error, "ctx 92%"],
    ["calm", 9, 60, 50, CODE.dim, CODE.success, "ctx  5%"],
    ["复核", 52, 65, 750, CODE.warning, CODE.warning, "ctx 75%"],
    ["below", 51, 65, 699, CODE.dim, CODE.success, "ctx 69%"],
    ["unknown", 9, 60, null, CODE.dim, CODE.dim, "ctx   ?"],
    ["absent", 9, 60, undefined, CODE.dim, CODE.dim, "      —"],
  ];
  const result = frame(
    cases.map(([id, turns, max_turns, tokens]) =>
      run(id, {
        status: "completed",
        name: id,
        turns,
        max_turns,
        runtime:
          tokens === undefined
            ? undefined
            : { activity: "idle", context: { tokens, context_window: 1000 } },
      }),
    ),
    { theme: styled },
  );
  for (const [id, turns, max_turns, , turnColor, contextColor, contextText] of cases) {
    const value = `${turns}/${max_turns}`;
    const turnText = "↻" + " ".repeat(5 - visibleWidth(value)) + value;
    const actual = spans(result.lines[result.hits.indexOf(id)]).filter(
      ([_code, text]) => text.startsWith("↻") || text.startsWith("ctx ") || text === "      —",
    );
    assert.deepEqual(
      actual,
      [
        [turnColor, turnText],
        [contextColor, contextText],
      ],
      id,
    );
  }
});
