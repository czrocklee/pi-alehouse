import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";
import {
  addToLedger,
  normalizeLedger,
  USAGE_COMPONENTS,
} from "../../../dist/packages/hearth/core/usage-ledger.js";
import { boundedOutput } from "../../../dist/packages/hearth/core/result-text.js";
import { SessionUnavailableError } from "../../../dist/packages/hearth/core/ports.js";
import {
  childUsageRecords,
  recordChildUsage,
} from "../../../dist/packages/hearth/runtime/usage-delivery.js";
import { ended, fixture, task, until } from "../../support/controller-fixture.mjs";

const usage = (input, output, cache_read, cache_write, cost) => ({
  input,
  output,
  cache_read,
  cache_write,
  cost,
});
const components = (input, output, cache_read, cache_write, cost) => ({
  input,
  output,
  cache_read,
  cache_write,
  cost,
});
// The fixture submits every Run with the same config, so one model owns the split.
const MODEL = "fixture/controlled";
const ledger = (input, output, cache_read, cache_write, cost, partial = [], byModel) => ({
  total: components(input, output, cache_read, cache_write, cost),
  partial,
  byModel: byModel ?? { [MODEL]: components(input, output, cache_read, cache_write, cost) },
});
/** One response's usage, attributed the way a port attributes it. */
const spent = (u, model = MODEL) => addToLedger(undefined, u, model);
const settle = (port, facts) => {
  port.callbacks.output(boundedOutput("done", 1_048_576));
  port.callbacks.turnEnd();
  port.calls
    .at(-1)
    .done.resolve({ kind: "success", output: boundedOutput("done", 1_048_576), ...facts });
};

const accrue = (...amounts) =>
  amounts.reduce((l, [u, m]) => addToLedger(l, u, m ?? MODEL), undefined);

test("addToLedger sums what was reported and remembers what was not", () => {
  const two = accrue([usage(1, 2, 3, 4, 0.5)], [usage(10, 20, 30, 40, 1.5)]);
  assert.deepEqual(two, ledger(11, 22, 33, 44, 2));
  // An unpriced Run is not free, but it also does not erase the priced one.
  assert.deepEqual(
    accrue([usage(1, 2, 3, 4, 0.5)], [usage(10, 20, 30, 40, null)]),
    ledger(11, 22, 33, 44, 0.5, ["cost"]),
  );
  // Unknown token components are marked the same way, each on its own.
  assert.deepEqual(
    accrue([usage(1, 2, 3, 4, 1)], [usage(null, 20, null, 40, 1)]),
    ledger(1, 22, 3, 44, 2, ["input", "cache_read"]),
  );
  assert.deepEqual(accrue([usage(1, 2, 3, 4, 5)]), ledger(1, 2, 3, 4, 5));
  assert.deepEqual(addToLedger(ledger(1, 2, 3, 4, 5), undefined, MODEL), ledger(1, 2, 3, 4, 5));
  assert.equal(addToLedger(undefined, undefined, MODEL), undefined);
});

/**
 * A flat total cannot say which model spent it, so the ledger carries the
 * per-model split -- and it must divide the totals exactly, or a reader that
 * bills the parts and drops the whole would change the bill.
 */
test("the per-model split is a partition of the total, never a second copy of it", () => {
  const sol = "openai-codex/gpt-5.6-sol",
    luna = "openai-codex/gpt-5.6-luna";
  const owed = accrue(
    [usage(10, 1, 100, 0, 0.5), sol],
    [usage(20, 2, 200, 0, 0.25), luna],
    [usage(30, 3, 300, 0, 1), sol],
  );
  assert.deepEqual(owed.byModel, {
    [sol]: components(40, 4, 400, 0, 1.5),
    [luna]: components(20, 2, 200, 0, 0.25),
  });
  for (const key of ["input", "output", "cache_read", "cache_write", "cost"]) {
    const summed = Object.values(owed.byModel).reduce((sum, share) => sum + share[key], 0);
    assert.equal(summed, owed.total[key], `${key} splits exactly`);
  }
  // What nobody reported is missing from both halves, so they still agree.
  const withUnknown = accrue([usage(10, null, 0, 0, null), sol], [usage(5, 5, 0, 0, 2), luna]);
  assert.deepEqual(withUnknown.total, components(15, 5, 0, 0, 2));
  assert.deepEqual(withUnknown.byModel[sol], components(10, 0, 0, 0, 0));
  assert.deepEqual(withUnknown.partial, ["output", "cost"]);
});

test("records carry the split, so a Run is billed to the model that ran it", () => {
  const sol = "openai-codex/gpt-5.6-sol",
    astra = "openai-codex/fixture-strong-model";
  const owed = accrue([usage(10, 1, 100, 0, 0.25), sol], [usage(20, 2, 200, 0, 1), astra]);
  const records = childUsageRecords(owed);
  assert.deepEqual(
    records.map(({ key }) => key),
    [sol, astra],
    "ledger insertion order decides delivery order",
  );
  assert.deepEqual(
    records.map(({ record }) => [record.provider, record.model]),
    [
      ["openai-codex", "gpt-5.6-sol"],
      ["openai-codex", "fixture-strong-model"],
    ],
    "the display key provider/model is preserved exactly",
  );
  assert.equal(
    records.every(({ record }) => record.kind === "subagent"),
    true,
  );
  const astraRow = records[1].record.usage;
  assert.deepEqual(astraRow, {
    input: 20,
    output: 2,
    cacheRead: 200,
    cacheWrite: 0,
    totalTokens: 222,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
  });
  assert.equal(Object.hasOwn(astraRow, "alehousePartial"), false, "a priced row claims no floor");
});

test("compaction rows keep their display key and degenerate keys stay on both sides", () => {
  const owed = accrue([usage(1, 1, 0, 0, 0.5), "compaction/openai-codex/gpt-5.6-sol"]);
  assert.deepEqual(
    childUsageRecords(owed).map(({ record }) => [record.provider, record.model]),
    [["compaction", "openai-codex/gpt-5.6-sol"]],
  );
  const unknown = accrue([usage(1, 1, 0, 0, 0.5), "compaction/unknown"]);
  assert.deepEqual(
    childUsageRecords(unknown).map(({ record }) => [record.provider, record.model]),
    [["compaction", "unknown"]],
  );
  // Only a custom host's unusual port can produce a key without a separator.
  const bare = childUsageRecords({
    ...ledger(1, 1, 0, 0, 0.5),
    byModel: { degenerate: components(1, 1, 0, 0, 0.5) },
  });
  assert.deepEqual(
    bare.map(({ record }) => [record.provider, record.model]),
    [["degenerate", "degenerate"]],
  );
});

test("unknown model usage is marked as a floor while genuinely free rows survive", () => {
  const owed = accrue(
    [usage(20, 10, 0, 0, 2), "p/m"],
    [usage(null, null, null, null, null), "compaction/p/m"],
  );
  const before = structuredClone(owed);
  const records = childUsageRecords(owed);
  const all = ["input", "output", "cache_read", "cache_write", "cost"];
  for (const { record } of records) {
    assert.equal(record.usage.cost.total, record.usage.input ? 2 : 0);
    assert.deepEqual(record.usage.alehousePartial, all);
  }
  assert.equal(
    records.reduce((sum, { record }) => sum + record.usage.cost.total, 0),
    2,
    "every reported dollar is delivered exactly once",
  );
  // Flag arrays are fresh per record: no shared mutable state between rows.
  records[0].record.usage.alehousePartial.pop();
  assert.deepEqual(records[1].record.usage.alehousePartial, all);
  assert.deepEqual(owed, before, "recording never mutates the ledger marker");
  const free = childUsageRecords(accrue([usage(0, 0, 0, 0, 0), "free/model"]));
  assert.equal(free[0].record.usage.alehousePartial, undefined);
  assert.equal(free[0].record.usage.totalTokens, 0);
});

test("bill-wide partial markers qualify every record; drain timing sets their reach", () => {
  const priced = [usage(10, null, 0, 0, null), "p/m"];
  const later = [usage(1, null, 0, 0, 1), "q/m"];
  // One drain carries both rows, so each record repeats the whole warning.
  const batched = childUsageRecords(accrue(priced, later));
  assert.deepEqual(
    batched.map(({ record }) => record.usage.alehousePartial),
    [
      ["output", "cost"],
      ["output", "cost"],
    ],
  );
  // Separate drains warn per drain: the later row never saw the priced row's
  // unpriced cost. Both orders bill the same money and never claim more.
  const separate = [...childUsageRecords(accrue(priced)), ...childUsageRecords(accrue(later))];
  assert.equal(
    batched.reduce((sum, { record }) => sum + record.usage.cost.total, 0),
    separate.reduce((sum, { record }) => sum + record.usage.cost.total, 0),
  );
  assert.deepEqual(
    separate.map(({ record }) => record.usage.alehousePartial),
    [["output", "cost"], ["output"]],
  );
});

test("records carry the reported floor and omit what nobody reported", () => {
  const owed = addToLedger(undefined, usage(100, null, null, null, null), MODEL);
  assert.deepEqual(owed.partial, ["output", "cache_read", "cache_write", "cost"]);
  const [record] = childUsageRecords(owed).map(({ record }) => record);
  assert.deepEqual(
    { ...record.usage, alehousePartial: undefined },
    {
      input: 100,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 100,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      alehousePartial: undefined,
    },
  );
  assert.deepEqual(record.usage.alehousePartial, ["output", "cache_read", "cache_write", "cost"]);
});

test("session usage entries preserve the unknown-usage floor marker", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "alehouse-partial-host-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const manager = SessionManager.create(root, root);
  manager.appendMessage({
    role: "assistant",
    api: "fixture",
    provider: "p",
    model: "m",
    content: [{ type: "text", text: "fixture" }],
    stopReason: "stop",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } },
    timestamp: Date.now(),
  });
  const [record] = childUsageRecords(
    accrue([usage(null, null, null, null, null), "compaction/p/m"]),
  ).map(({ record }) => record);
  // The exact call Pi's appendUsage action makes, at the layer that persists.
  manager.appendUsage(record.kind, record.provider, record.model, record.usage);
  const saved = (await readFile(manager.getSessionFile(), "utf8"))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line))
    .find((entry) => entry.type === "usage");
  assert.equal(saved.kind, "subagent");
  assert.equal(saved.provider, "compaction");
  assert.equal(saved.model, "p/m");
  assert.deepEqual(saved.usage, record.usage);
  assert.deepEqual(saved.usage.alehousePartial, [
    "input",
    "output",
    "cache_read",
    "cache_write",
    "cost",
  ]);
});

test("a settled Run's usage is accrued once and handed over exactly once", async (t) => {
  const { controller: c, ports } = await fixture(t);
  assert.equal(c.drainUsage(), undefined, "nothing is owed before any Run settles");

  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  settle(ports[0], { usage: spent(usage(100, 20, 500, 10, 0.004)) });
  await ended(c, a);

  assert.deepEqual(c.drainUsage(), ledger(100, 20, 500, 10, 0.004));
  // Draining is a handover, not a read: the host now owns that usage.
  assert.equal(c.drainUsage(), undefined, "a drained total is never replayed");
});

test("usage from several Runs accumulates until the host takes it", async (t) => {
  const { controller: c, ports } = await fixture(t);
  for (const [i, amount] of [usage(100, 20, 0, 10, 0.004), usage(7, 3, 0, 1, 0.001)].entries()) {
    const run = await c.submit(`r${i}`, task(`r${i}`));
    // Each submission is its own Agent, so each gets its own port.
    await until(() => ports[i]?.streaming);
    settle(ports[i], { usage: spent(amount) });
    await ended(c, run);
  }
  assert.deepEqual(c.drainUsage(), ledger(107, 23, 0, 11, 0.005));
});

test("a failed Run still cost money, so its usage is accrued too", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.turnEnd();
  ports[0].calls.at(-1).done.resolve({
    kind: "error",
    error: "boom",
    output: boundedOutput("", 1_048_576),
    usage: spent(usage(50, 5, 0, 0, 0.002)),
  });
  const result = await ended(c, a);
  assert.equal(result.snapshots[0].status, "failed");
  assert.deepEqual(
    c.drainUsage(),
    ledger(50, 5, 0, 0, 0.002),
    "a failure is billed like any other call",
  );
});

test("a Run whose result nobody fetches is still accounted for", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  settle(ports[0], { usage: spent(usage(9, 1, 0, 0, 0.0007)) });
  await ended(c, a);
  // No getResult call anywhere in this test — accrual happens at settle, not at fetch.
  assert.deepEqual(c.drainUsage(), ledger(9, 1, 0, 0, 0.0007));
});

test("a Run that reported no usage owes the parent an unattributed floor marker", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  settle(ports[0], {});
  await ended(c, a);
  assert.equal(c.reader.view(a.run_id).usage, undefined);

  const owed = c.drainUsage();
  assert.deepEqual(owed, ledger(0, 0, 0, 0, 0, [...USAGE_COMPONENTS], {}));
  const records = childUsageRecords(owed);
  assert.equal(records.length, 1, "one unattributed marker, not silence");
  assert.deepEqual(records[0].record, {
    kind: "subagent",
    provider: "unknown",
    model: "unknown",
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      alehousePartial: [...USAGE_COMPONENTS],
    },
  });
  assert.equal(c.drainUsage(), undefined, "the same marker is not handed over twice");
});

test("an unpriced Run costs the priced ones nothing", async (t) => {
  const { controller: c, ports } = await fixture(t);
  for (const [i, amount] of [usage(10, 1, 0, 0, 0.001), usage(20, 2, 0, 0, null)].entries()) {
    const run = await c.submit(`r${i}`, task("r"));
    await until(() => ports[i]?.streaming);
    settle(ports[i], { usage: spent(amount) });
    await ended(c, run);
  }
  const owed = c.drainUsage();
  assert.equal(
    owed.total.cost,
    0.001,
    "money that WAS reported survives a sibling that reported none",
  );
  assert.deepEqual(owed.partial, ["cost"], "and the total is known to be a floor");
  assert.equal(owed.total.input, 30, "tokens both Runs reported are counted as before");
  const records = childUsageRecords(owed);
  assert.equal(
    records.reduce((sum, { record }) => sum + record.usage.cost.total, 0),
    0.001,
    "which is what reaches the parent session",
  );
});

/**
 * The bug this whole shape exists to prevent: with a contagious unknown, the
 * bill depended on where usage happened to fall between settlements.
 */
test("batched and separate drains bill the same, whatever went unreported", async (t) => {
  const amounts = [usage(100, 10, 0, 0, 1.25), usage(20, 2, 0, 0, null), usage(30, 3, 0, 0, 0.75)];
  const drainAfterEach = async (batched) => {
    const { controller: c, ports } = await fixture(t);
    const records = [];
    for (const [i, amount] of amounts.entries()) {
      const run = await c.submit(`r${i}`, task("r"));
      await until(() => ports[i]?.streaming);
      settle(ports[i], { usage: spent(amount) });
      await ended(c, run);
      if (!batched) records.push(...childUsageRecords(c.drainUsage()));
    }
    if (batched) records.push(...childUsageRecords(c.drainUsage()));
    return records;
  };
  const sum = (records) => records.reduce((sum, { record }) => sum + record.usage.cost.total, 0);
  const batched = await drainAfterEach(true);
  const separate = await drainAfterEach(false);
  assert.equal(sum(batched), 2, "every reported dollar is billed exactly once");
  assert.equal(sum(batched), sum(separate), "and drain timing cannot change the bill");
  assert.equal(
    batched.reduce((sum, { record }) => sum + record.usage.input, 0),
    separate.reduce((sum, { record }) => sum + record.usage.input, 0),
  );
});

/**
 * Adding a component that is not a number silently turned the total into NaN
 * while `partial` reported everything as known -- a ledger that looked exact
 * and printed "NaN". Anything unusable is simply unknown, like null.
 */
test("a component that is not a usable number is unknown, never NaN", () => {
  const cases = [
    [{ input: 10, output: 5, cache_read: 0, cache_write: 0 }, ["cost"]],
    [{ input: 10, output: 5, cache_read: 0, cache_write: 0, cost: Number.NaN }, ["cost"]],
    [{ input: 10, output: 5, cache_read: 0, cache_write: 0, cost: -1 }, ["cost"]],
    [{ input: 10, output: 5, cache_read: 0, cache_write: 0, cost: "1.25" }, ["cost"]],
    [{ input: 10, output: 5, cache_read: 0, cache_write: 0, cost: Infinity }, ["cost"]],
  ];
  for (const [bad, partial] of cases) {
    const owed = addToLedger(undefined, bad, MODEL);
    assert.deepEqual(owed.partial, partial, JSON.stringify(bad));
    for (const key of ["input", "output", "cache_read", "cache_write", "cost"]) {
      assert.ok(
        Number.isFinite(owed.total[key]),
        `${key} is not a number for ${JSON.stringify(bad)}`,
      );
      assert.equal(
        owed.total[key],
        Object.values(owed.byModel).reduce((sum, share) => sum + share[key], 0),
      );
    }
    assert.equal(owed.total.input, 10, "what WAS reported still counts");
  }
});

test("a ledger from a port is trusted only as far as it is well formed", () => {
  // An array is an object, and would have become a model row of zeros.
  assert.equal(normalizeLedger({ byModel: { m: [] } }), undefined);
  assert.equal(normalizeLedger({ byModel: { "": { input: 1 } } }), undefined);
  assert.equal(normalizeLedger({ byModel: { m: null } }), undefined);
  assert.equal(normalizeLedger({ byModel: {} }), undefined);
  const owed = normalizeLedger({
    byModel: { "p/m": { input: 5, output: "x", cache_read: 1, cache_write: 0, cost: 2 } },
  });
  assert.equal(owed.total.input, 5);
  assert.deepEqual(owed.partial, ["output"]);
});

/**
 * The throw path returns no facts, so a session that went bad after streaming
 * priced responses used to bill nothing at all -- contrary to the rule that a
 * failed Run still cost money.
 */
test("a session that fails after it has already billed still hands that usage over", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  const failure = new SessionUnavailableError("sdk_error", new Error("socket hung up"));
  failure.usage = spent(usage(400, 40, 0, 0, 1.75));
  ports[0].calls.at(-1).done.reject(failure);
  const result = await ended(c, a);
  assert.equal(result.snapshots[0].status, "failed");
  assert.deepEqual(c.drainUsage(), ledger(400, 40, 0, 0, 1.75));
});

/** The drain is destructive, so a handover that throws has to be given back. */
test("usage a caller could not deliver goes back on the books", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  settle(ports[0], { usage: spent(usage(10, 1, 0, 0, 0.5)) });
  await ended(c, a);
  const owed = c.drainUsage();
  assert.equal(c.drainUsage(), undefined, "drained once");
  c.returnUsage(owed);
  assert.deepEqual(
    c.drainUsage(),
    ledger(10, 1, 0, 0, 0.5),
    "and owed again after a failed handover",
  );
  // Returning nothing is not an error, and returning twice does not double bill.
  c.returnUsage(undefined);
  assert.equal(c.drainUsage(), undefined);
});

/** The delivery side: a live Owner against a scripted Pi. */
const piAccepting = (manager) => ({
  appendUsage({ kind, provider, model, usage }) {
    manager.appendUsage(kind, provider, model, usage);
  },
});

test("recordChildUsage delivers each row once and empties the Owner", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  settle(ports[0], { usage: spent(usage(10, 1, 100, 0, 0.5)) });
  await ended(c, a);
  const manager = SessionManager.inMemory();
  recordChildUsage(piAccepting(manager), c, manager);
  const delivered = manager.getEntries();
  assert.equal(delivered.length, 1);
  assert.deepEqual([delivered[0].provider, delivered[0].model], ["fixture", "controlled"]);
  assert.equal(delivered[0].usage.cost.total, 0.5);
  assert.equal(c.drainUsage(), undefined, "delivered usage is the session's now");
  // A second trigger with nothing settled appends nothing.
  recordChildUsage(piAccepting(manager), c, manager);
  assert.equal(manager.getEntries().length, 1);
});

test("a Pi that stops taking rows gets exactly the undelivered remainder back", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const amounts = [
    [usage(10, 1, 0, 0, 0.5), "fixture/controlled"],
    [usage(20, 2, 0, 0, 1), "fixture/other"],
  ];
  for (const [i, [amount, model]] of amounts.entries()) {
    const run = await c.submit(`r${i}`, task(`r${i}`));
    await until(() => ports[i]?.streaming);
    settle(ports[i], { usage: spent(amount, model) });
    await ended(c, run);
  }
  const manager = SessionManager.inMemory();
  const pi = piAccepting(manager);
  let attempts = 0;
  const piRefusing = {
    appendUsage: (record) => {
      if (++attempts === 2) throw new Error("session closed");
      pi.appendUsage(record);
    },
  };
  recordChildUsage(piRefusing, c, manager);
  assert.equal(attempts, 2, "each row was offered once");
  const storedModels = () => manager.getEntries().map(({ model }) => model);
  assert.deepEqual(storedModels(), ["controlled"]);
  // The first row reached the session; only the second is owed again.
  assert.deepEqual(c.stats().unreported_usage, {
    total: components(20, 2, 0, 0, 1),
    partial: [],
    byModel: { "fixture/other": components(20, 2, 0, 0, 1) },
  });
  recordChildUsage(pi, c, manager);
  assert.deepEqual(storedModels(), ["controlled", "other"]);
  assert.equal(c.stats().unreported_usage, undefined);
});

test("a hostile ledger row delivers nothing and never reaches the session", async (t) => {
  const { controller: c } = await fixture(t);
  const trapped = ledger(1, 1, 0, 0, 0.5);
  Object.defineProperty(trapped.byModel, MODEL, {
    get() {
      throw new Error("hostile getter");
    },
    enumerable: true,
    configurable: true,
  });
  const manager = SessionManager.inMemory();
  const pi = piAccepting(manager);
  recordChildUsage(
    pi,
    {
      drainUsage: () => trapped,
      returnUsage: (value) => c.returnUsage(value),
    },
    manager,
  );
  assert.equal(manager.getEntries().length, 0, "nothing is appended from an unreadable ledger");
  // Even the remainder cannot be copied: reading the hostile row throws
  // before the Owner is asked to take anything back, so the row is lost
  // rather than invented.
  assert.equal(c.stats().unreported_usage, undefined);
  // The failure leaves the drain usable for the next healthy settlement.
  recordChildUsage(pi, c, manager);
  assert.equal(manager.getEntries().length, 0);
});

test("a throw after Pi stored the row still delivered it", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  settle(ports[0], { usage: spent(usage(10, 1, 0, 0, 0.5)) });
  await ended(c, a);
  // Pi persists the entry, then a listener throws: the row was delivered.
  const storedSession = SessionManager.inMemory();
  const throwing = {
    appendUsage: ({ kind, provider, model, usage }) => {
      storedSession.appendUsage(kind, provider, model, usage);
      throw new Error("entry_appended listener fault");
    },
  };
  recordChildUsage(throwing, c, storedSession);
  assert.equal(storedSession.getEntries().length, 1);
  assert.equal(c.stats().unreported_usage, undefined);
});

test("a refusal before Pi stores anything returns the whole bill", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("a", task("a"));
  await until(() => ports[0]?.streaming);
  const owed = spent(usage(5, 1, 0, 0, 0.25));
  settle(ports[0], { usage: owed });
  await ended(c, a);
  const manager = SessionManager.inMemory();
  const refusing = {
    appendUsage() {
      throw new Error("session closed");
    },
  };
  recordChildUsage(refusing, c, manager);
  assert.equal(manager.getEntries().length, 0);
  assert.deepEqual(c.stats().unreported_usage, owed);
});

test("a different usage entry, even for the same model and amount, cannot acknowledge a refusal", () => {
  const manager = SessionManager.inMemory();
  const owed = ledger(10, 1, 0, 0, 0.5);
  let returned;
  recordChildUsage(
    {
      appendUsage({ kind, provider, model, usage }) {
        manager.appendUsage(kind, provider, model, structuredClone(usage));
        throw new Error("refused");
      },
    },
    {
      drainUsage: () => owed,
      returnUsage: (value) => {
        returned = value;
      },
    },
    manager,
  );
  assert.deepEqual(returned, owed);
});

test("Lantern's cost rows read child usage entries with the floor warning intact", async () => {
  const { usageReader, sumUsage } = await createJiti(import.meta.url, { fsCache: false }).import(
    "../../../packages/lantern/session-usage.ts",
  );
  const owed = accrue(
    [usage(10, 2, 0, 0, 0.5), MODEL],
    [usage(20, 3, 0, 0, null), "fixture/other"],
  );
  const entries = childUsageRecords(owed).map(({ record }) => ({
    type: "usage",
    kind: record.kind,
    provider: record.provider,
    model: record.model,
    usage: record.usage,
  }));
  const rows = usageReader()({ manager: { getEntries: () => entries } });
  assert.deepEqual(
    rows.map((row) => row.key),
    ["fixture/controlled", "fixture/other"],
    "each ledger row is its own session entry",
  );
  assert.equal(rows.find((row) => row.key === MODEL).cost, 0.5);
  assert.equal(rows.find((row) => row.key === "fixture/other").cost, 0);
  assert.equal(sumUsage(rows).cost, 0.5);
  assert.equal(Boolean(sumUsage(rows).costPartial), true, "the bill is a floor");
  assert.equal(
    rows.some((row) => row.key === "tools"),
    false,
    "child usage no longer rides the unattributed tool bucket",
  );
});
