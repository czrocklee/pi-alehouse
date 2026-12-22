import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { contextColumns, contextTable, contextDetailLines, orderedContextItems } = await jiti.import(
  "../../../packages/lantern/context-rows.ts",
);

const item = Object.freeze({
  id: "missing",
  category: "tools",
  label: "unmeasured",
  kind: "file",
  count: 1,
  rawState: "unknown",
  rawTokens: 0,
  tokens: null,
});
const zero = Object.freeze({ ...item, id: "zero", label: "empty", rawState: "estimate" });
const snapshot = Object.freeze({
  allocation: "unattributed",
  attribution: "partial",
  usage: { tokens: 42 },
  categories: [{ id: "other", count: 1, rawTokens: 0, tokens: 42 }],
  items: Object.freeze([item, zero]),
});

test("Context keeps unattributed SDK tokens separate from unknown and measured zero estimates", () => {
  const rows = orderedContextItems(snapshot, undefined, []);
  const table = contextTable(contextColumns(snapshot), rows, 72);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["category:other", "zero", "missing"],
  );
  assert.match(table.cell(rows[0]), /— +42$/);
  assert.match(table.cell(zero), /0 +\?$/);
  assert.match(table.cell(item), /\? +\?$/);
  assert.match(contextDetailLines(snapshot, 72, item).join("\n"), /Raw estimate \? · unknown/);
  assert.deepEqual(orderedContextItems(snapshot, "tools", [item.id]), [item, zero]);
});

test("Context uses the same allocation for a refitted header and its visible cells", () => {
  let reads = 0;
  const proportional = {
    ...snapshot,
    get allocation() {
      return ++reads === 1 ? "proportional" : "raw";
    },
  };
  let sdkReads = 0;
  const measured = {
    ...zero,
    get rawTokens() {
      throw new Error("proportional columns need no raw estimate");
    },
    get tokens() {
      sdkReads++;
      return 21;
    },
  };
  const columns = contextColumns(proportional);
  const { metrics } = contextTable(columns, [measured], 72);
  const table = contextTable(columns, [measured], 60, metrics);
  assert.match(table.header, /≈tok +%used/);
  assert.match(table.cell(measured), /21 +50\.0%$/);
  assert.ok(sdkReads <= 2, "at most one SDK read for measurement and one for the visible cell");
  assert.equal(reads, 1);
});

test("Context can refit a table without measuring hidden items or reading their labels", () => {
  let measures = 0;
  const hidden = {
    ...item,
    get kind() {
      measures++;
      return "file";
    },
    get label() {
      throw new Error("an offscreen label is not part of column measurement");
    },
  };
  const rows = [zero, hidden];
  const columns = contextColumns(snapshot);
  const wide = contextTable(columns, rows, 72);
  assert.match(wide.header, /≈raw +SDK tok/);
  const narrow = contextTable(columns, rows, 24, Object.freeze(wide.metrics));
  assert.equal(measures, 1);
  assert.doesNotMatch(narrow.header, /SDK tok/);
  assert.match(narrow.cell(zero), /^empty +0$/);
});
