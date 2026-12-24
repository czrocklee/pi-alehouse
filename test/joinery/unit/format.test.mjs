import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  formatAge,
  formatClock,
  formatCost,
  formatDuration,
  formatModel,
  formatOccupancy,
  formatPercent,
  formatTokens,
} = await createJiti(import.meta.url, { fsCache: false }).import(
  "../../../packages/joinery/format.ts",
);

const unknown = [undefined, null, NaN, Infinity, -Infinity, -1];

test("an unknown figure is never a zero", () => {
  for (const value of unknown)
    for (const format of [
      formatAge,
      formatClock,
      formatCost,
      formatDuration,
      formatPercent,
      formatTokens,
      (figure) => formatOccupancy(figure).text,
    ])
      assert.equal(format(value), "?", String(value));
});

test("a zero with a part missing is unknown, and a zero on its own is a zero", () => {
  for (const [format, zero] of [
    [formatCost, "$0.00"],
    [formatDuration, "0ms"],
    [formatTokens, "0"],
  ]) {
    assert.equal(format(0), zero);
    assert.equal(format(0, { partial: true }), "?");
  }
  assert.equal(formatDuration(0.7, { partial: true }), "?", "at least 0ms says nothing");
  assert.equal(formatTokens(0.25, { partial: true }), "?", "nor does 0+?");
  assert.equal(formatTokens(0.25), "0");
  assert.equal(formatTokens(0.5, { partial: true }), "1+?");
});

test("tokens keep one decimal below ten of a unit", () => {
  for (const [value, text] of [
    [999, "999"],
    [1_000, "1.0k"],
    [8_000, "8.0k"],
    [9_949, "9.9k"],
    [9_950, "9.9k"],
    [9_951, "10k"],
    [9_999, "10k"],
    [61_200, "61k"],
    [999_499, "999k"],
    [999_500, "1.0M"],
    [1_500_000, "1.5M"],
    [10_000_000, "10M"],
  ]) {
    assert.equal(formatTokens(value), text, String(value));
    assert.equal(formatTokens(value, { partial: true }), `${text}+?`, String(value));
  }
  for (let value = 999_400; value <= 1_000_100; value++)
    assert.match(formatTokens(value), /^(?:999k|1\.0M)$/u, String(value));
});

test("costs round decimals as reported, and never call a small amount free", () => {
  for (const [amount, options, text] of [
    [-0, undefined, "$0.00"],
    [-0, { partial: true }, "?"],
    [Number.MIN_VALUE, undefined, "<$0.01"],
    [Number.MIN_VALUE, { partial: true }, ">$0.00"],
    [1.005, undefined, "$1.01"],
    [1.0049999999999997, undefined, "$1.00"],
    [1.25, undefined, "$1.25"],
    [999.995, undefined, "$1000.00"],
    [1e21, { digits: 3 }, "$1000000000000000000000.000"],
    [0.004, undefined, "<$0.01"],
    [0.005, undefined, "$0.01"],
    [0.0004, { digits: 3 }, "<$0.001"],
    [1.2345, { digits: 3 }, "$1.235"],
    [12, { digits: 3 }, "$12.000"],
    [1.259, { partial: true }, "≥$1.25"],
    [0.0004, { digits: 3, partial: true }, ">$0.000"],
    [1.005, { digits: 3, partial: true }, "≥$1.005"],
    [1.0049999999999997, { digits: 3, partial: true }, "≥$1.004"],
  ])
    assert.equal(formatCost(amount, options), text, `${amount} ${JSON.stringify(options)}`);
});

test("durations round down in every unit, so a floor stays true", () => {
  for (const [ms, text] of [
    [850.9, "850ms"],
    [999.9, "999ms"],
    [9_449, "9.4s"],
    [9_999, "9.9s"],
    [10_000, "10s"],
    [59_999, "59s"],
    [64_000, "1m04s"],
    [3_599_999, "59m59s"],
    [7_500_000, "2h05m"],
  ]) {
    assert.equal(formatDuration(ms), text, String(ms));
    assert.equal(formatDuration(ms, { partial: true }), `≥${text}`, String(ms));
  }
});

test("a clock changes once a second, and an age has one unit", () => {
  assert.deepEqual([0, 999, 9_400, 64_000].map(formatClock), ["0s", "0s", "9s", "1m04s"]);
  assert.deepEqual([0, 999, 4_000, 200_000, 7_500_000].map(formatAge), [
    "now",
    "now",
    "4s ago",
    "3m ago",
    "2h ago",
  ]);
});

test("a model and its effort share one slash", () => {
  assert.equal(formatModel("opus", "high"), "opus/high");
  assert.equal(formatModel("opus", undefined), "opus");
  assert.equal(formatModel(undefined, "high"), "high");
  assert.equal(formatModel(undefined, ""), "");
});
