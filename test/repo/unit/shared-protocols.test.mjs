import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FOOTER_INDICATOR_CLICK_EVENT } from "../../../src/shared/overlay-protocol.mjs";
import { approvalLedger } from "../../../src/shared/ui-prompt-observer.mjs";
import { attributeUsage, readUsageAttribution } from "../../../src/shared/usage-attribution.mjs";
import { showApproval, closeApproval, PARENT_SESSION } from "../../support/approval-ui.mjs";

const usageFor = (cost = 0) => ({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost });
const attributed = (overrides = {}) => ({
  ...usageFor(),
  cost: { total: 0.5 },
  alehouseModels: [{ ...usageFor(0.5), model: "provider/model" }],
  ...overrides,
});

test("the footer click channel retains its versioned wire name", () => {
  assert.equal(FOOTER_INDICATOR_CLICK_EVENT, "pi-alehouse:lantern:footer-click:v1");
});

test("approval overflow survives closing every known span before binding and stays session-local", () => {
  const events = new EventEmitter();
  const ledger = approvalLedger({
    on(channel, listener) {
      events.on(channel, listener);
      return () => events.off(channel, listener);
    },
  });
  for (let i = 0; i < 129; i++) showApproval(events, `ask-${i}`);
  showApproval(events, "ask-0", "other");
  for (let i = 0; i < 129; i++) closeApproval(events, `ask-${i}`);
  assert.deepEqual(ledger.snapshot(PARENT_SESSION), { ids: [], saturated: true });
  assert.deepEqual(ledger.snapshot("other"), { ids: ["ask-0"], saturated: false });
  ledger.dispose();
  assert.deepEqual(events.eventNames(), []);
});

test("the compatibility index names every literal versioned pi-alehouse channel in source", () => {
  const root = join(import.meta.dirname, "../../..");
  const guide = readFileSync(join(root, "docs/reference/protocols.md"), "utf8");
  const index = guide.split("\n## Compatibility index\n")[1]?.split("\n## ")[0];
  assert(index, "missing compatibility index in docs/reference/protocols.md");
  const names = new Set();
  for (const top of ["packages", "src"])
    for (const file of readdirSync(join(root, top), { recursive: true, encoding: "utf8" }))
      if (/\.(?:ts|mts|mjs)$/u.test(file))
        for (const [, name] of readFileSync(join(root, top, file), "utf8").matchAll(
          /["'`](pi-alehouse:[a-z-]+:[a-z0-9-]+:v\d+)["'`]/gu,
        ))
          names.add(name);
  assert(names.size > 0);
  for (const name of names) assert(index.includes(`\`${name}\``), name);
});

test("attribution reader rejects malformed or overclaimed session-file shares", () => {
  assert.deepEqual(readUsageAttribution(attributed()), {
    totals: usageFor(0.5),
    partial: [],
    shares: attributed().alehouseModels,
  });
  for (const invalid of [
    undefined,
    null,
    [],
    {},
    attributed({ alehouseModels: [] }),
    attributed({ alehouseModels: [null] }),
    attributed({ alehouseModels: {} }),
    attributed({ alehouseModels: [{ ...usageFor(0.5), model: "provider/model", input: 2 }] }),
    attributed({ alehouseModels: [{ ...usageFor(0.5), model: "provider/model", cacheRead: 4 }] }),
    attributed({
      alehouseModels: [...attributed().alehouseModels, ...attributed().alehouseModels],
    }),
    attributed({ alehouseModels: [{ ...usageFor(0.6), model: "provider/model" }] }),
    attributed({ alehouseModels: [{ ...usageFor(0.5), model: "" }] }),
    attributed({ alehouseModels: [{ ...usageFor(0.5), model: "provider/model", input: -1 }] }),
    attributed({ alehouseModels: [{ ...usageFor(Infinity), model: "provider/model" }] }),
    attributed({ alehouseModels: [{ ...usageFor(0.5), model: "provider/model", output: "2" }] }),
  ])
    assert.deepEqual(readUsageAttribution(invalid).shares, []);
});

test("attribution allows known zero but no tiny overclaim on a zero or missing budget", () => {
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const known = { ...zero, cost: { total: 0 } };
  const share = { ...zero, model: "provider/unpriced" };
  assert.deepEqual(readUsageAttribution({ ...known, alehouseModels: [share] }).shares, [share]);
  for (const field of Object.keys(zero)) {
    const missing = { ...known };
    delete missing[field];
    for (const budget of [known, missing]) {
      assert.deepEqual(
        readUsageAttribution({ ...budget, alehouseModels: [{ ...share, [field]: 5e-10 }] }).shares,
        [],
        `${field}: no positive share without a positive flat total`,
      );
    }
  }
});

test("attribution preserves partial shares, floating tolerance and foreign model labels", () => {
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const parts = [
    { ...zero, cost: 0.1, model: "compaction/provider/model" },
    { ...zero, cost: 0.2, model: "opaque" },
  ];
  assert.deepEqual(
    readUsageAttribution({ ...zero, cost: { total: 0.3 }, alehouseModels: parts }).shares,
    parts,
  );
  // Attribution need not exhaust flat totals; the remainder stays tool usage.
  assert.deepEqual(
    readUsageAttribution({ ...zero, cost: { total: 0.9 }, alehouseModels: parts }).shares,
    parts,
  );
  assert.deepEqual(readUsageAttribution({ input: Infinity, output: 2, cost: { total: NaN } }), {
    totals: { ...zero, output: 2 },
    partial: ["input", "cache_read", "cache_write", "cost"],
    shares: [],
  });
  for (const missing of [null, undefined])
    assert.deepEqual(readUsageAttribution(missing), {
      totals: zero,
      partial: ["input", "output", "cache_read", "cache_write", "cost"],
      shares: [],
    });
});

test("one tool bill supplies both the share budget and the completeness flags", () => {
  let reads = 0;
  const usage = attributed({
    cost: {
      get total() {
        return ++reads === 1 ? 0.5 : undefined;
      },
    },
    alehousePartial: ["cache_write"],
  });
  assert.deepEqual(attributeUsage(usage, undefined, "tools"), {
    totals: usageFor(0.5),
    rows: [{ model: "provider/model", ...usageFor(0.5) }],
    partial: ["cache_write"],
  });
  assert.equal(reads, 1);
});

test("rejected legacy claims can still mark a whole charge incomplete", () => {
  const usage = attributed({
    alehouseModels: [null, { partial: ["cost", "input", "other"] }],
    alehousePartial: ["input", "output"],
  });
  for (const model of ["direct", undefined])
    assert.deepEqual(attributeUsage(usage, model, "tools"), {
      totals: usageFor(0.5),
      rows: [{ model: model ?? "tools", ...usageFor(0.5) }],
      partial: ["input", "output", "cost"],
    });
});
