import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { usageReader, sumUsage, cacheHitRate } = await jiti.import(
  "../../../packages/lantern/session-usage.ts",
);
const { formatPrompt, formatOutput, formatUsageCost } = await jiti.import(
  "../../../packages/lantern/cost-view.ts",
);

const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

function totals(...bills) {
  const entries = bills.map(({ cost, ...tokens }, model) => ({
    type: "usage",
    provider: "fixture",
    model: String(model),
    usage: { ...tokens, cost: { total: cost } },
  }));
  return sumUsage(usageReader()({ manager: { getEntries: () => entries } }));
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
    check(totals(missing), { ...zero, ...warnings }, money ? "cost ?" : "?");
    check(totals(positive, missing), { ...positive, ...warnings }, money ? "≥$0.125" : "17+?");
  });
}

test("Cost cells and currency labels round decimal observations without inventing a free call", () => {
  for (const [cost, costPartial, label, cell] of [
    [0, false, "$0.000", "0.000"],
    [0, true, "cost ?", "?"],
    [0.0004, false, "<$0.001", "<0.001"],
    [0.0004, true, ">$0.000", ">0.000"],
    [0.0005, false, "$0.001", "0.001"],
    [1.2345, false, "$1.235", "1.235"],
    [1.005, true, "≥$1.005", "≥1.005"],
    [1.0049999999999997, true, "≥$1.004", "≥1.004"],
  ]) {
    const amount = { ...zero, cost, costPartial };
    assert.equal(formatUsageCost(amount), label);
    assert.equal(formatUsageCost(amount, false), cell);
  }
});

test("cache hit rate needs a complete numerator and a complete nonempty prompt", () => {
  const bill = totals({ ...zero, input: 3, cacheRead: 2, cacheWrite: 5, output: 10 });
  assert.equal(cacheHitRate(bill), 20);
  assert.equal(cacheHitRate(zero), null);
  for (const flag of ["promptPartial", "cacheReadPartial"]) {
    const partial = { ...bill, [flag]: true };
    assert.equal(cacheHitRate(partial), null);
    assert.equal(formatPrompt(partial), "10+?");
  }
});

test("overflowing prompt totals cannot imply a zero cache hit rate", () => {
  const bill = totals({ ...zero, input: Number.MAX_VALUE, cacheRead: Number.MAX_VALUE });
  assert.equal(cacheHitRate(bill), null);
});
