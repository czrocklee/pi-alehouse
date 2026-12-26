import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { cacheHitRate } from "../../../src/shared/usage-figures.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { usageReader } = await jiti.import("../../../packages/lantern/session-usage.ts");
const { createSessionReader } = await jiti.import("../../../packages/lantern/session-monitor.ts");
const { paintFooter } = await jiti.import("../../../packages/lantern/footer-layout.ts");
const { costSummary, costTable, formatPrompt, formatOutput, formatUsageCost, usageFigures } =
  await jiti.import("../../../packages/lantern/cost-view.ts");

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

function totals(...bills) {
  const entries = bills.map(({ cost, ...tokens }, model) => ({
    type: "usage",
    provider: "fixture",
    model: String(model),
    usage: { ...tokens, cost: { total: cost } },
  }));
  return usageReader()({ manager: { getEntries: () => entries } }).total;
}

const prompt = { promptPartial: true };
for (const [field, warnings, format] of [
  ["input", prompt, formatPrompt],
  ["output", { outputPartial: true }, formatOutput],
  ["cacheRead", { ...prompt, cacheReadPartial: true }, formatPrompt],
  ["cacheWrite", prompt, formatPrompt],
  ["cost", { costPartial: true }, formatUsageCost],
]) {
  test(`${field}: distinguish measured zero and positive from unknown and a floor`, () => {
    // Keep the zero bill visible without contributing to the figure under test.
    const money = field === "cost";
    const measured = { ...zero, [money ? "output" : "cost"]: 1 };
    const positive = { ...zero, [field]: money ? 0.1259 : 17 };
    const missing = { ...zero, [field]: undefined };
    const check = (actual, expected, text) => {
      assert.deepEqual(actual, expected);
      assert.equal(format(actual), text);
    };
    check(totals(measured), measured, money ? "$0.000" : "0");
    check(totals(positive), positive, money ? "$0.126" : "17");
    check(totals(missing), { ...zero, ...warnings }, "?");
    check(totals(positive, missing), { ...positive, ...warnings }, money ? "≥$0.125" : "17+?");
  });
}

test("costs round decimal observations without inventing a free call", () => {
  for (const [cost, costPartial, label] of [
    [0, false, "$0.000"],
    [0, true, "?"],
    [0.0004, false, "<$0.001"],
    [0.0004, true, ">$0.000"],
    [0.0005, false, "$0.001"],
    [1.2345, false, "$1.235"],
    [1.005, true, "≥$1.005"],
    [1.0049999999999997, true, "≥$1.004"],
  ]) {
    const amount = { ...zero, cost, costPartial };
    assert.equal(formatUsageCost(amount), label);
  }
});

for (const [total, shares, alehousePartial, label, updated] of [
  [1.2345, [0.0007, 0.001, 1.2328], [], "$1.235", "$1.360"],
  [1.005, [0.001, 0.001, 1.003], ["cost"], "≥$1.005", "≥$1.130"],
]) {
  test(`Cost and footer keep Pi's ${label} across grouping, append and rebuild`, (t) => {
    let reads = 0;
    const usage = {
      ...zero,
      input: 150,
      cost: {
        get total() {
          reads++;
          return total;
        },
      },
      alehousePartial,
      alehouseModels: shares.map((cost, i) => ({ ...zero, model: `p/${i}`, input: 50, cost })),
    };
    const message = { role: "toolResult", usage };
    const entries = [{ type: "message", id: "split", parentId: null, message }];
    const manager = {
      getSessionId: () => "session",
      getLeafId: () => entries.at(-1).id,
      getEntryCount: () => entries.length,
      getEntries: () => entries,
      getEntry: (id) => entries.find((entry) => entry.id === id),
    };
    const reader = createSessionReader({ on() {} }, { hasUI: false }, () => undefined);
    t.after(() => reader.dispose());
    const ctx = { sessionManager: manager };
    const check = (bill, amount, price) => {
      assert.equal(bill.total.cost, amount);
      assert.equal(usageFigures(bill.total).cost, price);
      assert.equal(formatUsageCost(costTable(bill, 1).body.at(-1).usage), price);
      assert.ok(costSummary(bill).endsWith(` ${price}`));
    };
    const checkCurrent = (amount, price) => {
      const bill = reader.usage(ctx);
      check(bill, amount, price);
      const { totals } = reader.frame(ctx, { cost: true });
      const { row } = paintFooter(
        { width: 90, theme: { fg: (_tone, text) => text }, totals, statuses: [] },
        { left: ["cost"], right: [] },
      );
      assert.ok(row.trim().endsWith(` ${price}`), row);
      return bill;
    };
    const initial = checkCurrent(total, label);
    assert.equal(initial.rows.length, 3);
    assert.equal(initial.rows[0].key, "p/2");
    assert.equal(initial.rows[0].cost, shares[2]);
    entries.push({
      type: "usage",
      id: "next",
      parentId: "split",
      provider: "p",
      model: "other",
      usage: { ...zero, cost: { total: 0.125 } },
    });
    checkCurrent(total + 0.125, updated);
    assert.equal(reads, 1, "appending does not reread the split bill");
    ctx.sessionManager = { ...manager };
    checkCurrent(total + 0.125, updated);
    assert.equal(reads, 2, "a rebuild reads each charge once");
    check(initial, total, label);
  });
}

test("cache hit rate needs a complete numerator and a complete nonempty prompt", () => {
  const bill = totals({ ...zero, input: 3, cacheRead: 2, cacheWrite: 5, output: 10 });
  assert.equal(cacheHitRate(bill), 20);
  const summary = (total) => costSummary({ rows: [{ ...total, key: "p/model" }], total });
  assert.match(summary(bill), /↑10 \(20\.0%\) ↓10 \$0\.000/);
  assert.match(
    summary({ ...zero, costPartial: true }),
    /↑0 ↓0 \$\?/,
    "a figure keeps its currency",
  );
  assert.equal(cacheHitRate(zero), null);
  for (const flag of ["promptPartial", "cacheReadPartial"]) {
    const partial = { ...bill, [flag]: true };
    assert.equal(cacheHitRate(partial), null);
    assert.equal(formatPrompt(partial), "10+?");
    assert.match(summary(partial), /↑10\+\? ↓10 \$0\.000/, "an unknown share is left out");
  }
});

test("exact cache shares survive scaling past the safe integer range", () => {
  for (const [input, cacheRead, percent] of [
    [0, 0.17, 100],
    [0, 1_000_000_000_000_002, 100],
    [50_000_000_000_006, 950_000_000_000_114, 95],
    [100_000_000_000_002, 900_000_000_000_018, 90],
    [430_000_000_000_043, 570_000_000_000_057, 57],
  ]) {
    const bill = totals({ ...zero, input, cacheRead });
    assert.equal(cacheHitRate(bill), percent, `${cacheRead} cached, ${input} uncached`);
  }
  const justBelow = totals({
    ...zero,
    input: 640_000_000_000_001,
    cacheRead: 7_359_999_999_999_999,
  });
  const share = cacheHitRate(justBelow);
  assert.ok(share > 91.9 && share < 92, "one token short of 92% must stay below the boundary");
});

test("a large prompt just short of a cache threshold keeps its label and color", () => {
  for (const [input, cacheRead, text, color] of [
    [50_000_000_000_001, 950_000_000_000_018, "94.9%", "warning"],
    [50_000_000_000_001, 950_000_000_000_019, "95.0%", "success"],
    [200_000_000_000_001, 1_800_000_000_000_008, "89.9%", "error"],
    [200_000_000_000_001, 1_800_000_000_000_009, "90.0%", "warning"],
  ]) {
    const bill = totals({ ...zero, input, cacheRead });
    assert.deepEqual(usageFigures(bill).cache, { text, color }, `${cacheRead} cached`);
  }
});

test("overflowing prompt totals cannot imply a zero cache hit rate", () => {
  const bill = totals({ ...zero, input: Number.MAX_VALUE, cacheRead: Number.MAX_VALUE });
  assert.equal(cacheHitRate(bill), null);
});
