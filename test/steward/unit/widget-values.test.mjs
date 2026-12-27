import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { contextPercent } from "../../../dist/packages/steward/ui/format.js";
import { widgetCosts } from "../../../dist/packages/steward/ui/widget-cost.js";
import {
  prepareWidgetRow,
  renderHeader,
  widgetColumns,
} from "../../../dist/packages/steward/ui/widget-row.js";
import { owner, render, run, theme } from "../../support/widget-fixture.mjs";

test("a row names the Run's cost and the Agent's total only where they differ", () => {
  for (const [cost, partial, total, text, short] of [
    [0.396, false, { amount: 1.25, partial: false }, "$0.40 ($1.25 total)", "$0.40"],
    [0.4, false, { amount: 0.4, partial: false }, "$0.40", "$0.40"],
    // Equal as shown is equal: twice the same figure says nothing more. A floor is another figure.
    [0.401, false, { amount: 0.404, partial: false }, "$0.40", "$0.40"],
    [0.4, false, { amount: 0.4, partial: true }, "$0.40 (≥$0.40 total)", "$0.40"],
    // Known partial Runs make the total a floor too, whatever it says itself.
    [0.256, true, { amount: 1.259, partial: false }, "≥$0.25 (≥$1.25 total)", "≥$0.25"],
    [0.256, false, { amount: 0.259, partial: true }, "$0.26 (≥$0.25 total)", "$0.26"],
    [0.001, true, { amount: 1.259, partial: true }, ">$0.00 (≥$1.25 total)", ">$0.00"],
    // A free Run plus an unpriced Run does not establish a zero Agent total.
    [0, false, { amount: 0, partial: true }, "$0.00 ($? total)", "$0.00"],
    [0, true, { amount: 1, partial: true }, "$? (≥$1.00 total)", ""],
    [undefined, true, { amount: 1.25, partial: false }, "$? ($1.25 total)", ""],
    [0.27, false, undefined, "$0.27 ($? total)", "$0.27"],
    [undefined, undefined, undefined, "", ""],
  ]) {
    const pair = widgetCosts(cost, partial, total);
    assert.equal(pair.text, text);
    assert.equal(pair.short, short);
    const row = run("cost", {
      status: "completed",
      cost,
      cost_partial: partial,
      agent_cost: total,
    });
    const [heading, line] = render([row], { expanded: true });
    const labels = text.includes("total") ? "Run (Total) " : text ? "Run " : "";
    assert.ok(heading.replace(/ +/g, " ").endsWith(`Turns ${labels}Time Task`), heading);
    const prices = text ? `${text.replace(" total)", ")")} ` : "";
    assert.ok(line.replace(/ +/g, " ").endsWith(`3/256 ${prices}12s Task`), line);
  }
});

test("the Total heading and its column disappear together when no displayed amount differs", () => {
  const priced = (cost, amount) =>
    run(`priced-${amount}`, {
      status: "completed",
      cost,
      agent_cost: { amount, partial: false },
    });
  const [heading, same, unknown] = render(
    [priced(0.401, 0.404), run("absent", { status: "completed" })],
    { expanded: true },
  );
  assert.match(heading, /Run +Time +Task$/);
  assert.match(same, /\$0\.40 +12s/);
  assert.match(unknown, /— +12s/);
  const [mixed, first, second] = render([priced(0.401, 0.404), priced(0.4, 0.41)], {
    expanded: true,
  });
  assert.match(mixed, /Run +\(Total\) +Time +Task$/);
  assert.match(first, /\$0\.40 +12s/);
  assert.match(second, /\$0\.40 \(\$0\.41\) +12s/);
  assert.equal(first.indexOf("$0.40"), second.indexOf("$0.40"));
  assert.equal(first.indexOf("12s"), second.indexOf("12s"));
});

test("the heading never aggregates task prices; each row keeps its own cents", () => {
  for (const [values, floor] of [
    [[0.29, 0.29], "≥$0.29"],
    [[0.57, 0.58], "≥$0.57"],
    [[0.01, 0.06], "≥$0.01"],
    [[0.149, 0.149], "≥$0.14"],
    [[0.004, 0.006], ">$0.00"],
    [Array.from({ length: 16 }, () => 0.01), "≥$0.01"],
  ]) {
    const rows = values.map((cost, index) =>
      run(String(index), {
        status: "completed",
        name: `agent${index}`,
        cost,
        cost_partial: index === 0,
      }),
    );
    const heading = render(rows, {
      width: 200,
      owner: { ...owner, resident: rows.length, resident_limit: 16 },
    })[0];
    assert.match(heading, /Subagents/);
    assert.doesNotMatch(heading, /latest|Σ|\$/, "heading never aggregates task prices");
    const partialLine = render([rows[0]], { width: 160 })[1];
    assert(partialLine.trim().split(/ +/).includes(floor), partialLine);
    assert.match(partialLine, / +\(\$\?\) +12s/);
  }
  const measured = run("measured", { status: "completed", cost: 0.29 });
  const unknown = run("unknown", { status: "queued" });
  const mixed = render([measured, unknown], { width: 160 });
  assert.doesNotMatch(mixed[0], /latest|Σ|\$/);
  assert.match(mixed.slice(1).join("\n"), /\$0\.29 +\(\$\?\)/);
  assert.doesNotMatch(render([unknown], { width: 160 })[0], /latest|Σ|\$/);
  const zero = render([run("zero", { status: "completed", cost: 0 })]);
  assert.doesNotMatch(zero[0], /latest|Σ|\$/);
  assert.match(zero[1], /\$0\.00 +\(\$\?\)/);
});

test("invalid cost telemetry stays unknown without hiding valid neighboring prices", () => {
  for (const cost of [NaN, Infinity, -Infinity, -0.01, "0.29", "bad", null, {}, undefined]) {
    const invalid = run("invalid", { status: "completed", name: "Invalid", cost });
    assert.equal(prepareWidgetRow(invalid).cells.cost.text, "");
    const total = { ...invalid, agent_cost: { amount: 1.25, partial: false } };
    assert.match(render([total])[1], /\$\? +\(\$1\.25\)/);
    const invalidTotal = { ...total, cost: 0.4, agent_cost: { amount: cost, partial: false } };
    assert.match(render([invalidTotal])[1], /\$0\.40 +\(\$\?\)/);
    for (const width of [70, 200]) {
      const unknown = render([invalid], { width }).join("\n");
      assert.doesNotMatch(unknown, /latest|Σ|\$|NaN|Infinity/);
      const mixed = render(
        [
          invalid,
          run("first", { status: "completed", name: "First", cost: 0.29 }),
          run("second", { status: "completed", name: "Second", cost: 0.58 }),
        ],
        { width },
      );
      assert.doesNotMatch(mixed[0], /latest|Σ|\$/);
      const body = mixed.slice(1).join("\n");
      if (width === 70) {
        assert.match(body, /\$0\.29 \(\$\? total\)/);
        assert.match(body, /\$0\.58 \(\$\? total\)/);
      } else {
        assert.match(body, /\$0\.29 +\(\$\?\)/);
        assert.match(body, /\$0\.58 +\(\$\?\)/);
      }
      assert.doesNotMatch(mixed.join("\n"), /NaN|Infinity|-\$|\$-|\$0\.00/);
    }
  }
});

test("tool counts stay absent while aligned prices distinguish zero from missing cost/context", () => {
  const rows = [
    run("zero", { status: "completed", name: "Zero", tool_uses: 0 }),
    run("priced-zero", {
      status: "completed",
      name: "Free",
      tool_uses: 77,
      cost: 0,
      agent_cost: { amount: 0, partial: false },
    }),
    run("two", {
      status: "completed",
      name: "Two",
      tool_uses: 2,
      cost: 0.29,
      agent_cost: { amount: 1.35, partial: false },
      runtime: { activity: "idle", context: { tokens: 10, context_window: 100 } },
    }),
  ];
  for (const palette of [
    theme,
    {
      fg: (_color, text) => `\x1b[36m${text}\x1b[0m`,
      bold: (text) => `\x1b[1m${text}\x1b[0m`,
    },
  ]) {
    const body = render(rows, { width: 160, theme: palette }).slice(1).map(stripTerminalSequences);
    assert(
      body.every((line) => !/▸\d/.test(line)),
      "no per-Agent tool-count column",
    );
    assert.match(body[0], /—/, "only genuinely absent cost/context observations use placeholders");
    assert.doesNotMatch(body[0], /\$0\.00| 0%/);
    assert.match(body[1], / \$0\.00 /);
    assert.match(body[2], /\$0\.29 +\(\$1\.35\)/);
    const end = (line, token) => visibleWidth(line.slice(0, line.indexOf(token) + token.length));
    assert.equal(end(body[1], "$0.00"), end(body[2], "$0.29"));
    assert(body.every((line) => visibleWidth(line) <= 160));
  }
  assert.doesNotMatch(render([rows[0]])[1], /▸/, "an all-zero tools column may stay omitted");
});

test("prepared metric values are reused for layout and drawing, not sampled twice", () => {
  let reads = 0;
  const value = run("prepared", { status: "completed", name: "Prepared", cost_partial: true });
  Object.defineProperties(value, {
    cost: {
      get() {
        reads++;
        return 0.29;
      },
    },
    agent_cost: {
      get() {
        reads++;
        return { amount: 1.25, partial: true };
      },
    },
  });
  const row = prepareWidgetRow(value);
  assert.equal(reads, 2);
  const columns = widgetColumns([row], 180);
  assert(columns);
  const output = renderHeader(row, "✓", false, theme, 180, columns);
  assert.match(output, /≥\$0\.29 +\(≥\$1\.25\)/);
  assert.equal(reads, 2, "geometry and painting reuse the prepared pair");
});

test("one turn sample drives the grid and inline warning priority", () => {
  for (const width of [55, 160]) {
    for (const turns of [79, 80]) {
      const value = run("orca", {
        name: "orca",
        status: "running",
        description: "Review lifecycle transitions",
        cost: 0.27,
      });
      const reads = { turns: 0, max_turns: 0 };
      for (const [key, count] of Object.entries({ turns, max_turns: 100 }))
        Object.defineProperty(value, key, {
          get() {
            reads[key]++;
            return count;
          },
        });
      const [, line] = render([value], { width });
      assert.equal(line.includes(`${turns}/100`), width === 160 || turns === 80, line);
      assert.deepEqual(reads, { turns: 1, max_turns: 1 }, line);
    }
  }
});

test("invalid context is unknown; the widget rounds occupancy without capping it", () => {
  for (const context of [
    undefined,
    { tokens: null, context_window: 100 },
    ...[0, -1, NaN, Infinity, 0.5].map((context_window) => ({ tokens: 10, context_window })),
    ...[-1, NaN, Infinity, 0.5].map((tokens) => ({ tokens, context_window: 100 })),
  ]) {
    assert.equal(contextPercent(context), undefined);
    const row = prepareWidgetRow(
      run("invalid", { status: "completed", runtime: { activity: "idle", context } }),
    );
    assert.equal(row.cells.context.elevated, false);
    if (context) assert.equal(row.cells.context.text, "?");
  }
  for (const [tokens, numeric, compact] of [
    [0, 0, "ctx 0%"],
    [267, 26.7, "ctx 27%"],
    [1100, 110, "ctx 110%"],
  ]) {
    const context = { tokens, context_window: 1000 };
    assert.ok(Math.abs(contextPercent(context) - numeric) < 1e-12, `expected ${numeric}%`);
    const row = prepareWidgetRow(
      run("valid", { status: "completed", runtime: { activity: "idle", context } }),
    );
    assert.equal(row.cells.context.inline, compact);
  }
});
