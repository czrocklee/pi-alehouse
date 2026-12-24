import assert from "node:assert/strict";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { contextColumns, contextTable, contextDetailLines, contextSummary, orderedContextItems } =
  await jiti.import("../../../packages/lantern/context-rows.ts");
const { collectContextSnapshot } = await jiti.import("../../../packages/lantern/context-stats.ts");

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

/** One table row as the view paints it, without its colors. */
const line = ({ name, rest }) => name + rest;

test("Context keeps unattributed SDK tokens separate from unknown and measured zero estimates", () => {
  const rows = orderedContextItems(snapshot, undefined, []);
  const table = contextTable(contextColumns(snapshot), rows, 72);
  assert.deepEqual(
    rows.map((row) => row.id),
    ["category:other", "zero", "missing"],
  );
  assert.match(line(table.cell(rows[0])), /— +42$/);
  assert.match(line(table.cell(zero)), /0 +\?$/);
  assert.match(line(table.cell(item)), /\? +\?$/);
  assert.match(contextDetailLines(snapshot, 72, item).join("\n"), /Raw estimate \? · unknown/);
  assert.deepEqual(orderedContextItems(snapshot, "tools", [item.id]), [item, zero]);
});

test("Context restores surviving rows without comparing their IDs on every sort step", () => {
  let reads = 0;
  const kept = Array.from({ length: 64 }, (_, index) => ({
    ...zero,
    label: `old-${index}`,
    get id() {
      reads++;
      return this.label;
    },
    rawTokens: index,
  }));
  const order = kept.map((row) => row.label);
  const fresh = (label, rawTokens) => ({ ...zero, id: label, label, rawTokens });
  const shuffled = kept.map((_, index) => kept[(index * 17) % kept.length]);
  const duplicate = { ...fresh("heavier", 90), id: "old-1" };
  const items = [fresh("small", 2), ...shuffled.slice(1), duplicate, fresh("large", 500)];
  const rows = orderedContextItems({ ...snapshot, items }, "tools", order);
  assert.deepEqual(
    rows.map((row) => row.label),
    ["heavier", ...order.slice(1), "large", "small"],
  );
  assert.ok(reads <= kept.length * 2, `repeated identity lookups: ${reads}`);
});

test("Context ranks duplicate IDs by their last position in the previous frame", () => {
  const a9 = { ...zero, id: "a", rawTokens: 9 };
  const b5 = { ...zero, id: "b", rawTokens: 5 };
  const a1 = { ...zero, id: "a", rawTokens: 1 };
  const data = { ...snapshot, items: [a1, b5, a9] };
  const first = orderedContextItems(data, "tools", []);
  assert.deepEqual(first, [a9, b5, a1]);
  const order = first.map((row) => row.id);
  assert.deepEqual(orderedContextItems(data, "tools", order), [b5, a9, a1]);
});

test("the notes tell an unknown raw estimate from a partial and a measured one", () => {
  const known = { ...zero, rawTokens: 12_000 };
  for (const [items, rawTokens, shown] of [
    [[item], 0, "?"],
    [[item, known], 12_000, "12k+?"],
    [[known], 12_000, "12k"],
    [[zero], 0, "0"],
  ])
    assert.match(
      contextDetailLines({ ...snapshot, items, rawTokens }, 100).join("\n"),
      new RegExp(`Raw estimates ${shown.replace(/[+?]/gu, "\\$&")} · SDK total 42 ·`),
    );
});

test("resolving missing weights can shrink a proportional share but only add to a raw subtotal", () => {
  const summary = (userText, toolText, tokens = 100) => {
    const messages = [
      ...["abcd", userText].map((text) => ({ role: "user", content: [{ type: "text", text }] })),
      ...["abcd", toolText].map((text, index) => ({
        role: "toolResult",
        toolName: "read",
        toolCallId: String(index),
        content: [{ type: "text", text }],
      })),
    ];
    const data = collectContextSnapshot(
      {
        model: { provider: "test", api: "test", id: "test" },
        getSystemPrompt: () => "",
        sessionManager: { buildSessionProjection: () => ({ entries: [{ messages }] }) },
      },
      { usage: { tokens, contextWindow: 1000, percent: null } },
    );
    return contextSummary(data, "Regular mode");
  };
  const invalid = { length: NaN };
  const partial = summary(invalid, invalid);
  assert.match(partial, /Messages: ≈50\nTools: ≈50\n/);
  assert.match(partial, /source estimates are unknown/i);
  assert.match(summary("abcd".repeat(196), "abcd"), /Messages: ≈99\nTools: ≈1\n/);
  assert.match(summary("abcd", "abcd", 0), /Messages: ≈0\nTools: ≈0\n/);
  assert.match(summary(invalid, invalid, null), /Tools: ≈1\+\? raw tokens/);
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
  assert.match(table.header, /≈Tokens +Share/);
  assert.match(line(table.cell(measured)), /21 +50%$/);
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
  assert.match(wide.header, /≈Raw +SDK tokens/);
  const narrow = contextTable(columns, rows, 24, Object.freeze(wide.metrics));
  assert.equal(measures, 1);
  assert.doesNotMatch(narrow.header, /SDK tokens/);
  assert.match(line(narrow.cell(zero)), /^empty +0$/);
});
