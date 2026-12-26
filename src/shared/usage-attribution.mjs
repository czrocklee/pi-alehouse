/** Session-file attribution divides a charge; it never adds one. */
const components = /** @type {const} */ ({
  input: "input",
  output: "output",
  cacheRead: "cache_read",
  cacheWrite: "cache_write",
  cost: "cost",
});
const fields = /** @type {(keyof typeof components)[]} */ (Object.keys(components));
const partialKeys = Object.values(components);
/** Model key prefix for a child's compaction usage: `compaction/<provider>/<id>`,
 * or `compaction/unknown` when no summary model is known. */
export const COMPACTION_MODEL_PREFIX = "compaction/";
export const CHILD_TOOL_KEY = "unknown/tools";
export const CHILD_USAGE_SOURCE = "pi-alehouse:shared:usage-source:v1";

/** Only a subagent record can override the historical meaning of these keys.
 * An absent or inconsistent marker leaves the old interpretation intact.
 * @param {string} key
 * @param {unknown} [usage]
 * @returns {"model" | "compaction" | "tools"} */
export function childUsageSource(key, usage) {
  if (key !== CHILD_TOOL_KEY && !key.startsWith(COMPACTION_MODEL_PREFIX)) return "model";
  if (
    usage &&
    typeof usage === "object" &&
    Object.getOwnPropertyDescriptor(usage, CHILD_USAGE_SOURCE)?.value === "model"
  )
    return "model";
  return key === CHILD_TOOL_KEY ? "tools" : "compaction";
}

const CLAIM_EPSILON = 1e-9;
const empty = () => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 });
/** @param {unknown} value @returns {value is number} */
const reported = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** @typedef {Record<string, unknown> & { cost?: { total?: unknown } | null }} RawUsage */

/** Read each figure once: its magnitude, completeness and the budget for any
 * shares must all describe the same charge. Even rejected legacy shares can
 * mark the whole bill incomplete.
 * @param {unknown} usage */
function bill(usage) {
  const raw = /** @type {RawUsage | null | undefined} */ (usage);
  const declared = raw?.alehousePartial;
  const models = raw?.alehouseModels;
  let flags = Array.isArray(declared) && declared.length ? new Set(declared) : undefined;
  if (Array.isArray(models)) {
    for (const row of models) {
      const partial = row?.partial;
      if (Array.isArray(partial)) for (const key of partial) (flags ??= new Set()).add(key);
    }
  }
  const totals = empty();
  for (const field of fields) {
    const value = field === "cost" ? raw?.cost?.total : raw?.[field];
    if (reported(value)) totals[field] = value;
    else (flags ??= new Set()).add(components[field]);
  }
  const partial = flags ? partialKeys.filter((key) => flags.has(key)) : [];
  return { totals, partial, models };
}

/** Accept the whole split or none of it. A missing or zero amount cannot
 * back even a tiny positive claim.
 * @param {unknown} models @param {ReturnType<typeof empty>} totals */
function validShares(models, totals) {
  if (!Array.isArray(models) || !models.length) return [];
  const rows = [],
    claimed = empty();
  for (const row of /** @type {Record<string, unknown>[]} */ (models)) {
    if (!row || typeof row !== "object") return [];
    const model = row.model;
    if (typeof model !== "string" || !model) return [];
    const share = { model, ...empty() };
    for (const field of fields) {
      const value = row[field];
      if (!reported(value)) return [];
      share[field] = value;
      claimed[field] += value;
      const budget = totals[field];
      if (claimed[field] > (budget > 0 ? budget + CLAIM_EPSILON : budget)) return [];
    }
    rows.push(share);
  }
  return rows;
}

/** The accepted claims before capping rounding excess or allocating the remainder.
 * @param {unknown} usage */
export function readUsageAttribution(usage) {
  const { totals, partial, models } = bill(usage);
  return { totals, partial, shares: validShares(models, totals) };
}

/** Only tool results can split a bill. Other charges stay with the named
 * model even if the entry carries legacy model annotations.
 * @param {unknown} usage
 * @param {string | undefined} model Responding model, absent for a tool result.
 * @param {string} toolBucket Model key for unattributed tool usage. */
export function attributeUsage(usage, model, toolBucket) {
  if (model !== undefined) {
    const { totals, partial } = bill(usage);
    return { totals, rows: [{ model, ...totals }], partial };
  }
  const { totals, partial, shares } = readUsageAttribution(usage);
  // Keep the original totals: regrouping the shares can change a rounded price.
  // Subtract accumulated claims once to avoid a phantom remainder.
  const remainder = empty();
  for (const field of fields) {
    const budget = totals[field];
    let allocated = 0;
    for (const row of shares) {
      row[field] = Math.min(row[field], Math.max(0, budget - allocated));
      allocated += row[field];
    }
    const difference = budget - allocated;
    remainder[field] = difference > Number.EPSILON * allocated ? difference : 0;
  }
  if (!shares.length || fields.some((field) => remainder[field] > 0))
    shares.push({ model: toolBucket, ...remainder });
  return { totals, rows: shares, partial };
}
