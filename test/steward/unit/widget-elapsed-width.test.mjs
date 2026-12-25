import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

// Exercise current source without a build or a dependency on dist output.
const jiti = createJiti(import.meta.url, { fsCache: false });
const { renderWidget } = await jiti.import("../../../packages/steward/ui/widget-render.ts");
const { prepareWidgetRow, widgetColumns } = await jiti.import(
  "../../../packages/steward/ui/widget-row.ts",
);
const { formatClock, formatDuration } = await jiti.import("../../../packages/joinery/format.ts");
const theme = { fg: (_color, text) => text, bold: (text) => text };
const styled = {
  fg: (color, text) =>
    `\x1b[${color === "warning" ? 33 : color === "error" ? 31 : 36}m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
  italic: (text) => `\x1b[3m${text}\x1b[23m`,
};
const run = (id, overrides = {}) => ({
  agent_id: id,
  run_id: `${id}-run`,
  resident: true,
  status: "completed",
  name: id,
  role: "editor",
  difficulty: 3,
  model: "m",
  effort: "high",
  description: "Review task",
  turns: 3,
  max_turns: 256,
  elapsed_ms: 12_400,
  active_tools: [],
  preview: "",
  pending_updates: 0,
  has_run_warnings: false,
  limit_reached: false,
  question: false,
  finishing: false,
  ...overrides,
});
const frame = (runs, options = {}) =>
  renderWidget({
    runs,
    owner: { blocked: false, resident: runs.length, resident_limit: 12 },
    spinnerFrame: 0,
    width: 160,
    maxLines: 13,
    theme,
    shouldShowFinished: () => true,
    ...options,
  });
const header = (result, id) => stripTerminalSequences(result.lines[result.hits.indexOf(id)]);
const position = (line, token, end = false) => {
  const index = line.indexOf(token);
  assert(index >= 0, `${token}: ${line}`);
  return visibleWidth(line.slice(0, index)) + (end ? visibleWidth(token) : 0);
};
/** The elapsed column shares one width across the roster; 160 - 3 is the
 * painted row width the widget hands to widgetColumns. */
const elapsedWidth = (runs, width = 157) => {
  const columns = widgetColumns(
    runs.map((row) => prepareWidgetRow(row)),
    width,
  );
  assert(columns, "columns must fit the painted width");
  return columns.metrics.find((column) => column.key === "elapsed")?.width ?? 0;
};
const priced = (cost, amount = cost) => ({ cost, agent_cost: { amount, partial: false } });
const partial = (cost, amount) => ({
  cost,
  cost_partial: true,
  agent_cost: { amount, partial: true },
});

test("a lone 6m48s paints a 5-cell elapsed column with the ordinary two-space gap", () => {
  const row = run("otter", { elapsed_ms: 408_000, ...priced(1.45, 4.75) });
  assert.equal(formatClock(row.elapsed_ms), "6m48s");
  assert.equal(elapsedWidth([row]), 5, "the column hugs the longest visible value");
  const line = header(frame([row]), "otter");
  assert.match(line, /\$1\.45 {2}\$4\.75 {2}6m48s/);
});

test("Run cost stands out from the dim Agent total and elapsed time", () => {
  const row = run("otter", { elapsed_ms: 408_000, ...priced(1.45, 4.75) });
  const colors = { text: 39, dim: 90 };
  const fg = (color, text) => `\x1b[${colors[color] ?? 37}m${text}\x1b[0m`;
  const { lines, hits } = frame([row], { theme: { ...theme, fg } });
  const line = lines[hits.indexOf("otter")];
  assert.ok(line.includes(fg("text", "$1.45")), line);
  assert.ok(line.includes(fg("dim", "$4.75")), line);
  assert.ok(line.includes(fg("dim", "6m48s")), line);
});

test("identical 5-cell elapsed rows share the column without phantom padding", () => {
  const rows = [
    run("otter", { elapsed_ms: 408_000, ...priced(1.45, 4.75) }),
    run("badger", { elapsed_ms: 408_000, ...priced(12.3, 25) }),
    run("复核🦉", { elapsed_ms: 408_000, ...priced(0) }),
  ];
  assert.equal(elapsedWidth(rows), 5);
  const result = frame(rows);
  for (const row of rows) {
    const line = header(result, row.agent_id);
    const totalEnd = position(result.lines[0], "Total", true);
    assert.equal(position(line, "6m48s") - totalEnd, 2, line);
    if (row.cost !== row.agent_cost.amount)
      assert.equal(position(line, `$${row.agent_cost.amount.toFixed(2)}`, true), totalEnd, line);
  }
});

test("mixed durations set one shared width from the longest visible value", () => {
  const durations = [0, 1_900, 59_900, 408_000, 600_000, 6_000_000];
  const rows = durations.map((elapsed_ms, index) =>
    run(`agent-${index}`, { elapsed_ms, ...priced(0.27, 1.25) }),
  );
  assert.equal(elapsedWidth(rows), 6, "10m00s is the longest visible value");
  const result = frame(rows);
  const ends = rows.map((row) =>
    position(header(result, row.agent_id), formatDuration(row.elapsed_ms), true),
  );
  assert.equal(new Set(ends).size, 1, "numeric right ends share one column");
  assert.match(header(result, "agent-5"), / 1h40m /, "hours keep to two units");
  const longest = header(result, "agent-4");
  assert.equal(position(longest, "10m00s") - position(longest, "$1.25", true), 2);
  // Short values may pad; they stay right-aligned instead of forcing a fixed
  // two-space gap per row.
  const shortest = header(result, "agent-0");
  assert.equal(position(shortest, " 0ms") - position(shortest, "$1.25", true), 4);
});

test("a ticking clock reserves six cells; settled rows fit the figure and Time heading", () => {
  for (const [ms, ended, ticking = ended] of [
    [0, "0ms", "0s"],
    [850, "850ms", "0s"],
    [9_400, "9.4s", "9s"],
    [59_900, "59s"],
    [60_000, "1m00s"],
    [599_999, "9m59s"],
    [600_000, "10m00s"],
  ])
    for (const [status, text] of [
      ["completed", ended],
      ["failed", ended],
      ["running", ticking],
    ]) {
      const row = run("otter", { elapsed_ms: ms, status });
      const where = `${status} ${text}`;
      assert.equal(elapsedWidth([row]), status === "running" ? 6 : Math.max(4, text.length), where);
      assert(header(frame([row]), "otter").includes(` ${text} `), where);
    }
});

test("live minutes, prices and percentages can gain a digit without shifting the task", () => {
  const headings = new Set();
  for (const [elapsed_ms, turns, tokens, price] of [
    [59_000, 9, 9, 9.99],
    [60_000, 10, 10, 10],
    [599_000, 99, 99, 10.01],
    [600_000, 100, 100, 11],
  ]) {
    const row = run("live", {
      status: "running",
      elapsed_ms,
      turns,
      ...priced(price, price + 1),
      runtime: { activity: "idle", context: { tokens, context_window: 100 } },
    });
    const result = frame([row]);
    const title = result.lines[0];
    assert.match(title, /Turns +Ctx +Run +Total +Time +Task$/);
    const line = header(result, "live");
    assert.equal(position(title, "Task"), position(line, "Review task"));
    assert.ok(line.includes(formatClock(elapsed_ms)));
    assert.ok(line.includes(`$${price.toFixed(2)}`));
    headings.add(title);
  }
  assert.equal(headings.size, 1);
});

for (const width of [160, 94]) {
  test(`a reused Agent keeps stable columns across cent rounding at ${width} cells`, () => {
    const headings = new Set();
    const showTotal = width === 160;
    for (const [cost, price, total] of [
      [0.004, "<$0.01", "$0.01"],
      [0.006, "$0.01"],
      [0.012, "$0.01", "$0.02"],
      [0.016, "$0.02"],
      [0.022, "$0.02", "$0.03"],
    ]) {
      const row = run("otter", {
        status: "running",
        description: "Review pending changes",
        pending_updates: 1,
        ...priced(cost, cost + 0.004),
      });
      const result = frame([row], { width });
      const title = result.lines[0];
      const line = header(result, "otter");
      assert.equal(title.includes("Total"), showTotal, `${cost}: ${title}`);
      assert.equal(position(line, price, true), position(title, "Run", true), line);
      if (showTotal && total)
        assert.equal(position(line, ` ${total}`, true), position(title, "Total", true), line);
      const prices = line.match(
        /m\/high +3\/256 +(.+?) +12s +Review pending changes \(1 pending\)$/,
      );
      assert(prices, line);
      assert.deepEqual(prices[1].split(/ {2,}/), showTotal && total ? [price, total] : [price]);
      assert.equal(position(line, row.description), position(title, "Task"));
      headings.add(title);
    }
    assert.equal(headings.size, 1);
  });
}

test("a reused Agent's first quote, even a floor, keeps the model, Total and task anchors", () => {
  for (const [width, previous, showTotal] of [
    [99, 0.5, true],
    [90, 0.5, false],
    [98, 0.5, false],
    [100, 0.5, true],
    [99, 100.5, false],
    [160, 100.5, true],
  ]) {
    const headings = new Set();
    const before = `$${previous.toFixed(2)}`;
    const after = `$${(previous + 0.12).toFixed(2)}`;
    for (const [fields, price, total] of [
      [priced(undefined, previous), "$?", before],
      [{ ...priced(undefined, previous), cost_partial: true }, "$?", before],
      [{ agent_cost: { amount: previous, partial: true } }, "$?", `≥${before}`],
      [partial(undefined, previous), "$?", `≥${before}`],
      [partial(0.12, previous + 0.12), "≥$0.12", `≥${after}`],
      [priced(0.12, previous + 0.12), "$0.12", after],
    ]) {
      const row = run("otter", {
        status: "running",
        role: "worker",
        description: "Review pending changes",
        pending_updates: 1,
        ...fields,
      });
      const result = frame([row], { width });
      const title = result.lines[0];
      const line = header(result, "otter");
      assert.match(line, /m\/high +3\/256/);
      assert.ok(line.endsWith("Review pending changes (1 pending)"), line);
      assert.ok(visibleWidth(line) <= width, line);
      assert.equal(position(line, ` ${price}`, true), position(title, "Run", true));
      assert.equal(title.includes("Total"), showTotal, title);
      if (showTotal)
        assert.equal(position(line, ` ${total}`, true), position(title, "Total", true));
      else assert.ok(!line.includes(total), line);
      assert.equal(position(line, row.description), position(title, "Task"));
      headings.add(title);
    }
    assert.equal(headings.size, 1, `${width}: ${[...headings].join("\n")}`);
  }
});

test("only a price that needs the seventh cell can displace Total at 99 columns", () => {
  for (const width of [99, 100]) {
    const headings = [9.99, 10].map((cost) => {
      const row = run("otter", {
        status: "running",
        role: "worker",
        description: "Review pending changes",
        pending_updates: 1,
        ...partial(cost, cost + 0.5),
      });
      const result = frame([row], { width });
      const line = header(result, "otter");
      const showTotal = width === 100 || cost < 10;
      assert.equal(result.lines[0].includes("Total"), showTotal);
      assert.ok(line.includes(` ≥$${cost.toFixed(2)} `), line);
      assert.equal(line.includes(` ≥$${(cost + 0.5).toFixed(2)} `), showTotal);
      assert.ok(line.endsWith("Review pending changes (1 pending)"), line);
      return result.lines[0];
    });
    if (width === 100) assert.equal(headings[1], headings[0]);
  }
});

test("no Total is reserved for a first Run or a settled Agent with equal displayed prices", () => {
  for (const row of [
    run("otter", { status: "running", ...priced(0.016) }),
    run("otter", { status: "completed", ...priced(0.016, 0.02) }),
  ]) {
    const result = frame([row]);
    assert.doesNotMatch(result.lines[0], /Total/);
    assert.match(header(result, "otter"), /\$0\.02 +12s +Review task$/);
  }
});

for (const [metric, before, after] of [
  ["Run", [partial(9.99, 10.99), "≥$9.99"], [partial(10, 11), "≥$10.00"]],
  ["Total", [partial(8.99, 9.99), "≥$9.99"], [partial(9, 10), "≥$10.00"]],
  [
    "Turns",
    [{ turns: 99, max_turns: 1024 }, "99/1024"],
    [{ turns: 100, max_turns: 1024 }, "100/1024"],
  ],
]) {
  test(`live ${metric} columns stay fixed from ${before[1]} to ${after[1]}`, () => {
    const titles = [before, after].map(([fields, expected]) => {
      const row = run("otter", { status: "running", ...fields });
      const result = frame([row]);
      const title = result.lines[0];
      const line = header(result, "otter");
      assert.equal(position(line, expected, true), position(title, metric, true));
      assert.equal(position(line, row.description), position(title, "Task"));
      return title;
    });
    assert.equal(titles[1], titles[0]);
  });
}

test("CJK/emoji/ANSI themes do not shift the roster, the turn clock or hits", () => {
  const rows = [
    run("复核🦉", {
      description: "复核路径规范化及 lint 修复",
      elapsed_ms: 408_000,
      ...priced(1.45, 4.75),
    }),
    run("runner", {
      status: "running",
      elapsed_ms: 1_200_000,
      turn_elapsed_ms: 75_000,
      active_tools: [],
    }),
  ];
  const plain = frame(rows);
  const fancy = frame(rows, { theme: styled });
  assert.deepEqual(fancy.hits, plain.hits, "click targets are theme-independent");
  assert.deepEqual(
    fancy.lines.map(stripTerminalSequences),
    plain.lines.map(stripTerminalSequences),
    "styling must not move any painted cell",
  );
  // The current-turn clock stays on the activity subline, tinted by its age.
  const clockAt = plain.hits.indexOf("runner") + 1;
  assert.ok(clockAt > 0, "the running Agent keeps an activity subline");
  assert.match(stripTerminalSequences(plain.lines[clockAt]), /1m15s/);
  assert.doesNotMatch(stripTerminalSequences(plain.lines[clockAt - 1]), /1m15s/);
  assert.ok(fancy.lines[clockAt].includes("\x1b[33m1m15s"), "warning tint survives");
});

test("widths 80–240 keep painted rows and pagination geometry inside the viewport", () => {
  const roster = [
    ...["r1", "r2", "r3", "r4", "r5"].map((id, index) =>
      run(id, {
        status: "running",
        elapsed_ms: [0, 1_900, 59_900, 408_000, 6_000_000][index],
        turn_elapsed_ms: 75_000,
        active_tools: [],
      }),
    ),
    ...["c1", "c2", "c3", "c4"].map((id) => run(id, { elapsed_ms: 600_000, ...priced(12.3) })),
  ];
  for (let width = 80; width <= 240; width++) {
    for (const [mode, result] of [
      ["compact", frame(roster, { width })],
      ["expanded", frame(roster, { width, expanded: true, maxLines: 7 })],
    ]) {
      for (const line of result.lines)
        assert.ok(
          visibleWidth(stripTerminalSequences(line)) <= width,
          `${mode} overflow at width ${width}: ${line}`,
        );
      assert.equal(result.hits.length, result.lines.length, `${mode} hits at width ${width}`);
      const { pagination } = result;
      if (pagination) {
        assert.ok(pagination.pages >= 2, `${mode} pages at width ${width}`);
        assert.ok(pagination.row < result.lines.length, `${mode} pagination row at width ${width}`);
        assert.match(stripTerminalSequences(result.lines[pagination.row]), /\d+\/\d+ Next/);
        if (pagination.next) assert.ok(pagination.next[1] <= width, `${mode} next at ${width}`);
      }
    }
  }
});

test("click-only pagination paints plain labels and visibleWidth hit ranges under ANSI", () => {
  const tints = { dim: "\x1b[2m", muted: "\x1b[36m" };
  const tinted = {
    fg: (color, text) => `${tints[color] ?? "\x1b[32m"}${text}\x1b[0m`,
    bold: (text) => text,
  };
  const roster = Array.from({ length: 9 }, (_, i) => run(`p${i}`));
  const options = { width: 80, maxLines: 7, expanded: true, theme: tinted };
  const first = frame(roster, options);
  assert.equal(first.pagination.pages, 2);
  const row = first.lines[first.pagination.row];
  assert.equal(
    stripTerminalSequences(row),
    "Prev 1/2 Next",
    "click-only controls carry no bracket mnemonics",
  );
  assert.ok(row.includes(`${tints.dim}Prev`), "the disabled Prev stays dim");
  assert.ok(row.includes(`${tints.muted}Next`), "the active Next is muted");
  assert.equal(first.pagination.prev, undefined, "page 0 paints no Prev hit range");
  assert.deepEqual(first.pagination.next, [9, 13], "Next starts past the visible prefix");
  const last = frame(roster, { ...options, page: 1 });
  const lastRow = last.lines[last.pagination.row];
  assert.equal(stripTerminalSequences(lastRow), "Prev 2/2 Next");
  assert.deepEqual(last.pagination.prev, [0, 4], "Prev owns the leading columns");
  assert.equal(last.pagination.next, undefined, "the last page paints no Next hit range");
  assert.ok(lastRow.includes(`${tints.muted}Prev`), "the active Prev is muted");
  assert.ok(lastRow.includes(`${tints.dim}Next`), "the disabled Next stays dim");
});
