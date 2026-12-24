import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { usageReader, cacheHitRate } = await jiti.import(
  "../../../packages/lantern/session-usage.ts",
);
const { createSessionReader } = await jiti.import("../../../packages/lantern/session-monitor.ts");
const { paintFooter } = await jiti.import("../../../packages/lantern/footer-layout.ts");
const { costSummary, costTable, formatPrompt, formatOutput, formatUsageCost, usageLine } =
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
    const reader = createSessionReader({ on() {} }, () => undefined);
    t.after(() => reader.dispose());
    const ctx = { sessionManager: manager };
    const check = (bill, amount, price) => {
      assert.equal(bill.total.cost, amount);
      assert.equal(usageLine(bill.total)[2], price);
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
  assert.deepEqual(usageLine(bill), ["10 (20%)", "10", "$0.000"]);
  assert.equal(usageLine({ ...zero, costPartial: true })[2], "$?", "a figure keeps its currency");
  assert.equal(cacheHitRate(zero), null);
  for (const flag of ["promptPartial", "cacheReadPartial"]) {
    const partial = { ...bill, [flag]: true };
    assert.equal(cacheHitRate(partial), null);
    assert.equal(formatPrompt(partial), "10+?");
    assert.deepEqual(usageLine(partial), ["10+?", "10", "$0.000"], "an unknown share is left out");
  }
});

test("overflowing prompt totals cannot imply a zero cache hit rate", () => {
  const bill = totals({ ...zero, input: Number.MAX_VALUE, cacheRead: Number.MAX_VALUE });
  assert.equal(cacheHitRate(bill), null);
});
