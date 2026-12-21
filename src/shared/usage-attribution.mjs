/** Session-file attribution divides a charge; it never adds one. */
export const USAGE_FIELDS = Object.freeze(
  /** @type {const} */ (["input", "output", "cacheRead", "cacheWrite", "cost"]),
);
/** Model key prefix for a child's compaction usage: `compaction/<provider>/<id>`,
 * or `compaction/unknown` when the child model could not be read. */
export const COMPACTION_MODEL_PREFIX = "compaction/";
const COST_EPSILON = 1e-9;
const partialKey = /** @type {const} */ ({
  input: "input",
  output: "output",
  cacheRead: "cache_read",
  cacheWrite: "cache_write",
  cost: "cost",
});
const empty = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
/** @param {unknown} value @returns {value is number} */
const reported = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** @param {unknown} usage */
function figures(usage) {
  const raw = /** @type {{ input?: unknown, output?: unknown, cacheRead?: unknown,
    cacheWrite?: unknown, cost?: { total?: unknown } | null } | null | undefined} */ (usage);
  return {
    input: raw?.input,
    output: raw?.output,
    cacheRead: raw?.cacheRead,
    cacheWrite: raw?.cacheWrite,
    cost: raw?.cost?.total,
  };
}

/** Unknown components contribute no amount, not evidence of a free response.
 * @param {unknown} usage
 */
export function usageTotals(usage) {
  const values = figures(usage);
  const totals = empty();
  for (const field of USAGE_FIELDS) {
    const value = values[field];
    if (reported(value)) totals[field] = value;
  }
  return totals;
}

/** Honour only finite, nonnegative shares bounded by the usage they ride on.
 * Shares may cover only part of the flat totals; the remainder is tool usage.
 * @param {unknown} usage
 */
export function readUsageAttribution(usage) {
  const raw = /** @type {{ alehouseModels?: unknown } | null | undefined} */ (usage)
    ?.alehouseModels;
  if (!usage || !Array.isArray(raw) || raw.length === 0) return [];
  const rows = [],
    claimed = empty();
  for (const row of /** @type {Record<string, unknown>[]} */ (raw)) {
    if (!row || typeof row !== "object" || typeof row.model !== "string" || row.model === "")
      return [];
    const totals = empty();
    for (const field of USAGE_FIELDS) {
      const value = row[field];
      if (!reported(value)) return [];
      totals[field] = value;
      claimed[field] += value;
    }
    rows.push({ model: row.model, ...totals });
  }
  // Missing or invalid components have no budget, just like explicit zero.
  // They cannot back a positive claim or erase valid shares of other fields.
  const totals = usageTotals(usage);
  for (const field of USAGE_FIELDS) {
    const budget = totals[field];
    if (claimed[field] > (budget > 0 ? budget + COST_EPSILON : budget)) return [];
  }
  return rows;
}

/** Keep totals and completeness separate: a partial figure may still be positive.
 * Legacy row annotations, even on rejected splits, qualify the whole bill.
 * @param {unknown} usage
 */
export function usagePartial(usage) {
  const raw = /** @type {Partial<Record<string, unknown>> | null | undefined} */ (usage);
  const flags = new Set(Array.isArray(raw?.alehousePartial) ? raw.alehousePartial : []);
  if (Array.isArray(raw?.alehouseModels)) {
    for (const row of raw.alehouseModels)
      if (Array.isArray(row?.partial)) for (const key of row.partial) flags.add(key);
  }
  const values = figures(usage);
  return USAGE_FIELDS.filter(
    (field) => flags.has(partialKey[field]) || !reported(values[field]),
  ).map((field) => partialKey[field]);
}

/** A validated share may exceed the budget by rounding error. Cap each
 * claim and subtract the accumulated claims once: repeatedly subtracting
 * individual shares can leave a phantom tools row for a fully split bill.
 * @param {unknown} usage
 * @param {string} unattributed Model key for the unclaimed portion of this bill.
 */
export function splitToolUsage(usage, unattributed) {
  const shares = readUsageAttribution(usage);
  const remainder = usageTotals(usage);
  for (const field of USAGE_FIELDS) {
    const budget = remainder[field];
    let allocated = 0;
    for (const row of shares) {
      row[field] = Math.min(row[field], Math.max(0, budget - allocated));
      allocated += row[field];
    }
    const difference = budget - allocated;
    remainder[field] = difference > Number.EPSILON * allocated ? difference : 0;
  }
  if (!shares.length || USAGE_FIELDS.some((key) => remainder[key] > 0))
    shares.push({ model: unattributed, ...remainder });
  return shares;
}
