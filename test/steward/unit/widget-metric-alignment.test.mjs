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
const spans = (line) =>
  line.split("\x1b[").flatMap((part) => {
    const match = /^(\d+)m(.*)$/s.exec(part);
    return match && Number(match[1]) !== 0 ? [[Number(match[1]), match[2].trim()]] : [];
  });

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

function assertBoldColor(line, color, text) {
  const painted = line
    .split("\x1b[0m")
    .filter((span) => span.includes(`\x1b[${CODE[color]}m`) && span.includes("\x1b[1m"))
    .map(stripTerminalSequences)
    .join(" ");
  assert.deepEqual(painted.trim().split(/ +/), text.trim().split(/ +/), line);
}

test("expanding the same roster adds dim column labels without moving any figures", () => {
  const compact = frame(roster(), { theme: styled, beerMugs: true });
  const expanded = frame(roster(), { expanded: true, theme: styled, beerMugs: true });
  assert.equal(stripTerminalSequences(compact.lines[0]), "🍺 Subagents · ▹1 ✓3");
  const title = stripTerminalSequences(expanded.lines[0]);
  assert.match(title, /^🍻 Subagents · ▹1 ✓3 +Turns +Ctx +Run +\(Total\) +Time +Task$/u);
  const labels = title.slice(title.indexOf("Turns")).replaceAll(" ", "");
  const dim = expanded.lines[0]
    .split("\x1b[0m")
    .filter((span) => !span.includes("\x1b[1m"))
    .flatMap(spans)
    .filter(([color]) => color === CODE.dim)
    .map(([, text]) => text)
    .join("")
    .replaceAll(" ", "");
  assert.ok(dim.endsWith(labels), expanded.lines[0]);
  assert.deepEqual(compact.lines.slice(1), expanded.lines.slice(1));
  assert.deepEqual(compact.hits, expanded.hits);
  assert.equal(compact.headingWidth, visibleWidth("🍺 Subagents · ▹1 ✓3"));
  assert.equal(expanded.headingWidth, compact.headingWidth);
  assert.equal(expanded.lines.length, 6, "one heading, four Agents, one activity");
  for (const [id, turns, context, price, total, time] of [
    ["复核", "23/65", "17%", "$0.27", "$1.25", "12s"],
    ["calm", "9/60", "5%", "$12.30", "≥$15.00", "1h02m"],
    ["mystery", "3/256", "—", "—", "", "12s"],
    ["unknown", "3/256", "?", "$?", "$3.00", "12s"],
  ]) {
    const line = header(expanded, id);
    assert.match(line, /worker\/d3 +m\/high/);
    assert.doesNotMatch(line, /↻|ctx|total/);
    let start = 0;
    for (const [label, value] of Object.entries({
      Turns: turns,
      Ctx: context,
      Run: price,
      "(Total)": total && `(${total})`,
      Time: time,
    })) {
      if (!value) continue;
      const index = line.indexOf(value, start);
      assert(index >= start, `${label}: ${line}`);
      start = index + value.length;
      assert.equal(visibleWidth(line.slice(0, start)), at(title, label, true), `${label}: ${line}`);
    }
    assert.equal(at(line, "Review task"), at(title, "Task"));
    assert.match(line, /(?:12s|1h02m) {2}Review task$/);
    if (id === "mystery") assert.match(line, /— +— +12s/, "absent observations are not zeroes");
  }
});

const mixedRoster = () =>
  ["needs_input", "running", "queued", "completed", "failed", "stopped"].map((status, index) =>
    run(String(index), { name: `a${index}`, role: "r", model: "m", effort: "off", status }),
  );

test("a nonfullscreen table uses the space under the summary without reserving column labels", () => {
  const rows = mixedRoster().map((row) => ({
    ...row,
    description: "Review the pending changes",
    cost: 0.4,
    agent_cost: { amount: 0.4, partial: false },
    elapsed_ms: 384_000,
    turn_elapsed_ms: row.status === "running" ? 15_000 : undefined,
  }));
  const options = {
    disclosure: false,
    width: 90,
    maxLines: 7,
    owner: { ...owner, resident: 6, resident_limit: 6 },
  };
  const result = frame(rows, options);
  assert.equal(result.lines[0], "● Subagents (full) · ?1 ▹1 ◦1 ✓1 ✗1 ■1");
  const live = header(result, "1");
  assert.match(live, /m\/off +3\/256 +15s +\$0\.40 +6m24s +Review/);
  assert.ok(at(live, "3/256") < visibleWidth(result.lines[0]));
  const done = header(result, "3");
  for (const value of ["3/256", "$0.40", "6m24s", "Review"])
    assert.equal(at(live, value), at(done, value), value);
  assert.ok(result.lines.every((line) => visibleWidth(line) <= options.width));
});

test("the status summary keeps its space even when a short identity would start Turns too early", () => {
  const rows = mixedRoster();
  const result = frame(rows, {
    width: 100,
    expanded: true,
    owner: { ...owner, resident: 6, resident_limit: 6 },
  });
  const title = result.lines[0];
  const summary = "▾ Subagents (full) · ?1 ▹1 ◦1 ✓1 ✗1 ■1";
  assert.equal(title.slice(0, result.headingWidth), summary);
  assert.match(title.slice(result.headingWidth), /^ {2,}Turns +Time +Task$/);
  for (const id of ["0", "1", "3", "4", "5"]) {
    const line = header(result, id);
    assert.equal(at(line, "3/256", true), at(title, "Turns", true));
    assert.equal(at(line, "Task"), at(title, "Task"));
  }
  assert.ok(result.lines.every((line) => visibleWidth(line) <= 100));
  const crowded = frame(
    rows.map((row) => ({ ...row, description: "Check all the metrics and report back", cost: 1 })),
    { width: 94, owner: { ...owner, resident: 6, resident_limit: 6 } },
  );
  assert.match(
    header(crowded, "0"),
    /m\/off +3\/256 +Check .*\(needs input\)$/,
    "the model fits under the summary even when other columns must yield",
  );
  const compact = frame(rows, { width: 72 });
  assert.doesNotMatch(compact.lines[0], /Turns|Time|Task/);
  assert.match(header(compact, "3"), /↻3\/256/);
});

test("a long nickname cannot displace Run and Time from a mixed 100-column roster", () => {
  const multiple = roster();
  const result = frame(
    [
      { ...multiple[0], elapsed_ms: 754000, cost_partial: true },
      {
        ...multiple[1],
        name: "international-reviewer",
        model: "qwen3-coder-480b-a35b-instruct",
      },
      run("ask", {
        status: "needs_input",
        name: "iron",
        question: true,
        description: "Confirm keyboard shortcuts",
      }),
      run("fail", {
        status: "failed",
        name: "nickel",
        description: "验证鼠标与窗口变化",
        error: "test timed out",
      }),
      run("queue", { status: "queued", name: "tin" }),
    ],
    { width: 100, expanded: true, theme: styled },
  );
  assert.match(stripTerminalSequences(result.lines[0]), /Run +Time +Task$/);
  assert.match(header(result, "复核"), /≥\$0\.27 +12m34s/);
  const done = header(result, "calm");
  assert.match(done, /internation\w*….*\$12\.30/);
  const label = done.split(" ")[2];
  assert.ok(result.lines[result.hits.indexOf("calm")].includes(styled.fg("accent", label)), done);
  assert.match(header(result, "ask"), /Confirm .*\(needs answer\)$/);
  assert.match(header(result, "fail"), /验证鼠标与窗口变化 \(failed: test timed out\)$/);
  assert.ok(result.lines.every((line) => visibleWidth(line) <= 100));
});

test("when Time has to go, the remaining space goes back to the nickname", () => {
  const common = {
    description: "Review the parser and check edge cases",
    cost: 0.4,
    agent_cost: { amount: 0.4, partial: false },
    elapsed_ms: 745000,
  };
  const result = frame(
    [
      run("a", { ...common, name: "settings-reviewer", status: "completed" }),
      run("b", { ...common, name: "ember", status: "failed", error: "test timed out" }),
    ],
    { width: 100, expanded: true },
  );
  assert.match(result.lines[0], /Turns +Run +Task$/);
  assert.match(header(result, "a"), /settings-reviewer +worker\/d3 +3\/256 +\$0.40/);
  assert.match(header(result, "b"), /Review the parser and c.*\(failed: test timed out\)$/);
  assert.ok(result.lines.every((line) => visibleWidth(line) <= 100));
});

test("clipped names keep distinguishing endings and the whole label stays accented", () => {
  const names = ["integration-tasks-east", "integration-tasks-west"];
  const rows = [
    ...names.map((name) =>
      run(name, {
        name,
        status: "running",
        description: "Check offline package output",
        cost: 0.96,
        agent_cost: { amount: 2.25, partial: false },
        elapsed_ms: 745000,
      }),
    ),
    run("oak", {
      name: "oak",
      status: "failed",
      description: "验证鼠标与窗口变化",
      error: "test timed out",
    }),
  ];
  for (const width of [40, 100]) {
    const result = frame(rows, { width, theme: styled, expanded: true });
    if (width === 100) assert.match(stripTerminalSequences(result.lines[0]), /Run +Time +Task$/);
    for (const name of names) {
      const label = header(result, name).split(" ")[2];
      assert.match(label, /^int.*…/);
      assert.ok(label.endsWith(name.slice(-4)), label);
      const line = result.lines[result.hits.indexOf(name)];
      assertBoldColor(line, "accent", label);
      assert.ok(visibleWidth(line) <= width);
    }
  }
});

test("three or four cells distinguish nicknames beside the role and both attention notes", () => {
  const rows = ["probe-a", "probe-b"].map((name) =>
    run(name, { name, status: "running", has_run_warnings: true, pending_updates: 12 }),
  );
  for (const width of [32, 33]) {
    const result = frame(rows, { width, theme: styled });
    for (const { name } of rows) {
      const line = header(result, name);
      const label = line.split(" ")[2];
      assert.match(label, /^p.*…/);
      assert.ok(label.endsWith(name.at(-1)), line);
      assert.match(line, /\(worker\/d3\) +\(! 12pend\)$/);
      assert.ok(visibleWidth(line) <= width, line);
    }
  }
});

test("full names do not block other rows' distinguishing suffixes, even across pages", () => {
  const busy = { status: "running", has_run_warnings: true, pending_updates: 12 };
  const rows = [
    run("probe-a", { name: "probe-a", ...busy }),
    run("p-a", { name: "p-a", ...busy }),
    run("probe-b", { name: "probe-b", ...busy }),
    run("pod-b", { name: "pod-b", status: "running" }),
  ];
  for (const expanded of [false, true]) {
    const labels = rows.map(({ agent_id }, page) => {
      const result = frame(rows, { width: 32, expanded, page, maxLines: expanded ? 4 : 9 });
      const line = header(result, agent_id);
      assert.ok(visibleWidth(line) <= 32, line);
      return line.split(" ")[2];
    });
    assert.deepEqual(labels, ["p…a", "p-a", "p…b", "pod-b"]);
  }
});

for (const [width, name, literal] of [
  [32, "probe-a", "pr…"],
  [89, "abcdefghijklmnopqrstuvwx", "abcdefghijk…"],
]) {
  test(`a literal ellipsis cannot steal a clipped name at ${width} columns`, () => {
    const rows = [name, literal].map((name) =>
      run(name, {
        name,
        status: "running",
        description: "Review lifecycle transitions",
        turns: 80,
        max_turns: 100,
        has_run_warnings: true,
        pending_updates: width === 32 ? 12 : 1,
      }),
    );
    const result = frame(rows, { width, expanded: true });
    assert.equal(header(result, literal).split(" ")[2], literal);
    const label = header(result, name).split(" ")[2];
    assert.notEqual(label, literal);
    assert.ok(label.endsWith(name.at(-1)), label);
    if (width === 89) assert.match(result.lines[0], /Turns +Task$/);
  });
}

for (const width of [55, 32]) {
  test(`inline names leave unrelated pages' task budgets untouched at ${width} columns`, () => {
    const names = ["probe-a", "probe-b", ...Array.from({ length: 6 }, (_, i) => `otter${i}`)];
    const reads = new Set();
    const rows = names.map((name) => {
      const row = run(name, { name, status: "running", has_run_warnings: width === 32 });
      return Object.defineProperty(row, "pending_updates", {
        get() {
          reads.add(name);
          return width === 32 ? 12 : 1;
        },
      });
    });
    const result = frame(rows, { width, expanded: true, maxLines: 4 });
    assert.equal(result.pagination.pages, 8);
    const label = header(result, "probe-a").split(" ")[2];
    assert.equal(label, width === 32 ? "p…a" : "probe-a");
    if (width === 32) reads.delete("probe-b"); // A possible collision on the next page.
    assert.deepEqual([...reads], ["probe-a"]);
  });
}

test("a common ending must not erase the only difference between two nicknames", () => {
  for (const prefix of ["integration-", "integration-aa-"]) {
    const rows = ["x", "y"].map((id) =>
      run(id, {
        name: `${prefix}${id}-manager`,
        status: "running",
        description: "Check offline package output",
      }),
    );
    const result = frame(rows, { width: 40 });
    for (const { agent_id } of rows) {
      const line = header(result, agent_id);
      assert.ok(line.split(" ")[2].includes(agent_id), line);
      assert.ok(visibleWidth(line) <= 40);
    }
  }
});

for (const [width, names] of [
  [
    40,
    [
      "integration-aa-x-manager",
      "integration-aa-y-manager",
      "integration-bb-x-manager",
      "integration-bb-y-manager",
    ],
  ],
  [33, ["alpha-review-north", "alpha-review-south", "alpine-review-north", "alpine-review-south"]],
]) {
  test(`all four clipped nicknames remain distinct at ${width} columns`, () => {
    const rows = names.map((name) =>
      run(name, { name, status: "running", description: "Check offline package output" }),
    );
    const result = frame(rows, { width });
    const labels = names.map((name) => {
      const line = header(result, name);
      assert.ok(visibleWidth(line) <= width, line);
      const match = line.match(/^\S+ +\S+ +(\S+) +\(worker\/d3\)/);
      assert.ok(match, line);
      return match[1];
    });
    assert.equal(new Set(labels).size, names.length, labels.join(", "));
  });
}

test("only live names get bold accent, including on narrow rows", () => {
  for (const width of [72, 160]) {
    const result = frame(roster(), { theme: styled, width });
    const live = result.lines[result.hits.indexOf("复核")];
    const done = result.lines[result.hits.indexOf("calm")];
    assert.equal(stripTerminalSequences(result.lines[0]), "▸ Subagents · ▹1 ✓3");
    assert.equal(live.includes("↻23/65"), width === 72);
    assertBoldColor(live, "accent", "复核");
    assert.ok(!done.includes("\x1b[1m"), done);
    assert.ok(done.includes(styled.fg("accent", "calm")), done);
    assert.ok(done.includes(styled.fg("success", "✓")), done);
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
    return spans(line).filter(([, text]) => /^(?:ctx )?(?:\d+%|\?)$/.test(text));
  };
  assert.deepEqual(paint(399, 160), [[CODE.error, "39%"]]);
  assert.deepEqual(paint(599, 160), [[CODE.success, "59%"]]);
  assert.deepEqual(paint(600, 160), [[CODE.accent, "60%"]]);
  assert.deepEqual(paint(null, 160), [[CODE.dim, "?"]]);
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
  assert.ok(line.includes(styled.fg("error", "100%")), line);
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
    ["calm", "\x1b[38;5;6m5%\x1b[39m"],
    ["复核", "\x1b[38;5;16m17%\x1b[39m"],
  ]) {
    const line = result.lines[result.hits.indexOf(id)];
    assert.ok(line.includes(expected), line);
    assert.equal(stripTerminalSequences(line), header(plain, id));
  }
});

test("aligned figures keep their severity tints, including absent and unknown observations", () => {
  const cases = [
    ["near", 55, 65, 920, CODE.warning, CODE.error, "92%"],
    ["calm", 9, 60, 50, CODE.dim, CODE.success, "5%"],
    ["复核", 52, 65, 750, CODE.warning, CODE.warning, "75%"],
    ["below", 51, 65, 699, CODE.dim, CODE.success, "69%"],
    ["unknown", 9, 60, null, CODE.dim, CODE.dim, "?"],
    ["absent", 9, 60, undefined, CODE.dim, CODE.dim, "—"],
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
    const turnText = `${turns}/${max_turns}`;
    const actual = spans(result.lines[result.hits.indexOf(id)]).filter(
      ([_code, text]) => text === turnText || text === contextText,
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
