import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { FOOTER_INDICATOR_CLICK_EVENT } from "../../../src/shared/overlay-protocol.mjs";
import { usageTotals, readUsageAttribution } from "../../../src/shared/usage-attribution.mjs";

const usageFor = (cost = 0) => ({ input: 1, output: 2, cacheRead: 3, cacheWrite: 4, cost });
const attributed = (overrides = {}) => ({
  ...usageFor(),
  cost: { total: 0.5 },
  alehouseModels: [{ ...usageFor(0.5), model: "provider/model" }],
  ...overrides,
});

test("overlay protocol stays stable across independently bundled consumers", () => {
  assert.equal(FOOTER_INDICATOR_CLICK_EVENT, "pi-alehouse:lantern:footer-click:v1");
});

test("the compatibility index names every pi-alehouse channel the sources define", () => {
  const root = new URL("../../../", import.meta.url).pathname;
  const index = readFileSync(join(root, "docs/development.md"), "utf8");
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
  assert.deepEqual(usageTotals(attributed()), usageFor(0.5));
  assert.deepEqual(readUsageAttribution(attributed()), attributed().alehouseModels);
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
    assert.deepEqual(readUsageAttribution(invalid), []);
});

test("attribution allows known zero but no tiny overclaim on a zero or missing budget", () => {
  const zero = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  const known = { ...zero, cost: { total: 0 } };
  const share = { ...zero, model: "provider/unpriced" };
  assert.deepEqual(readUsageAttribution({ ...known, alehouseModels: [share] }), [share]);
  for (const field of Object.keys(zero)) {
    const missing = { ...known };
    delete missing[field];
    for (const budget of [known, missing]) {
      assert.deepEqual(
        readUsageAttribution({ ...budget, alehouseModels: [{ ...share, [field]: 5e-10 }] }),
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
    readUsageAttribution({ ...zero, cost: { total: 0.3 }, alehouseModels: parts }),
    parts,
  );
  // Attribution need not exhaust flat totals; the remainder stays tool usage.
  assert.deepEqual(
    readUsageAttribution({ ...zero, cost: { total: 0.9 }, alehouseModels: parts }),
    parts,
  );
  assert.deepEqual(usageTotals({ input: Infinity, output: 2, cost: { total: NaN } }), {
    ...zero,
    output: 2,
  });
  assert.deepEqual(usageTotals(null), zero);
  assert.deepEqual(usageTotals(undefined), zero);
});
