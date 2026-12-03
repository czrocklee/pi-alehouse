import { USAGE_COMPONENTS, type UsageComponent, type UsageLedger } from "../core/usage-ledger.ts";

import {
  readUsageAttribution,
  type HostModelUsage,
  type HostUsage,
} from "../../../src/shared/usage-attribution.mjs";
const observed = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;
const amount = (n: unknown): number => (observed(n) ? n : 0);
const hostRows = (child: UsageLedger): HostModelUsage[] =>
  Object.entries(child.byModel).map(([model, t]) => ({
    model,
    input: t.input,
    output: t.output,
    cacheRead: t.cache_read,
    cacheWrite: t.cache_write,
    cost: t.cost,
  }));

/**
 * Projects settled child usage onto a tool result, so Pi's footer and
 * Lantern's Cost panel account for work done in sessions it cannot see.
 *
 * Takes a ledger rather than a Usage: only the ledger separates what was
 * reported from what nobody reported, so what a Run DID bill survives a
 * sibling that billed nothing. `prior` is the usage the tool reported for
 * itself, which must survive: this adds to it, never replaces it. Delegation-owned
 * metadata preserves incomplete components, but Pi's footer ignores it and
 * displays observed lower bounds without a marker. Never discard known usage,
 * unknown marker rows, or genuinely free rows to hide this SDK limitation.
 */
export function hostUsage(child: UsageLedger, prior?: HostUsage): HostUsage {
  const { input, output, cache_read: cacheRead, cache_write: cacheWrite } = child.total;
  const totalTokens = input + output + cacheRead + cacheWrite;
  // Only the total is ours to report; a per-component split nobody measured
  // would be an invented number, so the components stay the caller's own.
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: child.total.cost };
  // The split has to be merged the same way the totals are, or a second drain
  // onto the same result would leave rows that no longer add up to them.
  // Foreign rows are claims against prior flat totals, not additional usage.
  // Invalid claims stay unattributed; the tool's own flat usage still survives.
  const priorRows = readUsageAttribution(prior);
  // The reader intentionally strips completeness metadata for display. Preserve
  // conservative markers separately, even when a malformed share is rejected.
  const rawRows = Array.isArray(prior?.alehouseModels) ? prior.alehouseModels : [];
  const has = (value: unknown, key: UsageComponent): boolean =>
    Array.isArray(value) && value.includes(key);
  // No prior usage is not an extra bill. A present bill with a missing or
  // invalid component, however, must not erase the child's measured floor.
  const previous = {
    input: prior?.input,
    output: prior?.output,
    cache_read: prior?.cacheRead,
    cache_write: prior?.cacheWrite,
    cost: prior?.cost?.total,
  };
  const partial = USAGE_COMPONENTS.filter(
    (key) =>
      child.partial.includes(key) ||
      (prior && !observed(previous[key])) ||
      has(prior?.alehousePartial, key) ||
      rawRows.some((row) => has(row?.partial, key)),
  );
  const merged = new Map<string, HostModelUsage>();
  for (const row of [...priorRows, ...hostRows(child)]) {
    const seen = merged.get(row.model);
    if (!seen) {
      merged.set(row.model, { ...row });
      continue;
    }
    seen.input += row.input;
    seen.output += row.output;
    seen.cacheRead += row.cacheRead;
    seen.cacheWrite += row.cacheWrite;
    seen.cost += row.cost;
  }
  // Biggest bill first, ties by name: the same ledger always serializes the same.
  const rows = [...merged.values()]
    .sort((a, b) => b.cost - a.cost || a.model.localeCompare(b.model))
    .map(({ partial: _old, ...row }) => ({
      ...row,
      ...(partial.length ? { partial: [...partial] } : {}),
    }));
  const metadata = {
    ...(rows.length ? { alehouseModels: rows } : {}),
    ...(partial.length ? { alehousePartial: partial } : {}),
  };
  if (!prior) return { input, output, cacheRead, cacheWrite, totalTokens, cost, ...metadata };
  const { reasoning, imageOutput, cacheWrite1h } = prior;
  const priorInput = amount(previous.input),
    priorOutput = amount(previous.output),
    priorRead = amount(previous.cache_read),
    priorWrite = amount(previous.cache_write);
  const subset = (n: unknown, total: number): n is number =>
    typeof n === "number" && Number.isSafeInteger(n) && n >= 0 && n <= total;
  return {
    input: priorInput + input,
    output: priorOutput + output,
    ...(subset(reasoning, priorOutput) ? { reasoning } : {}),
    ...(subset(imageOutput, priorOutput) ? { imageOutput } : {}),
    cacheRead: priorRead + cacheRead,
    cacheWrite: priorWrite + cacheWrite,
    ...(subset(cacheWrite1h, priorWrite) ? { cacheWrite1h } : {}),
    totalTokens:
      (observed(prior.totalTokens)
        ? prior.totalTokens
        : priorInput + priorOutput + priorRead + priorWrite) + totalTokens,
    cost: {
      ...prior.cost,
      input: amount(prior.cost?.input),
      output: amount(prior.cost?.output),
      cacheRead: amount(prior.cost?.cacheRead),
      cacheWrite: amount(prior.cost?.cacheWrite),
      total: amount(previous.cost) + cost.total,
      // The child ledger retains amounts, not Pi's billing-source flag.
      // A provider-reported prior cannot certify the newly combined total.
      ...(prior.cost?.totalFromProvider !== undefined ? { totalFromProvider: false } : {}),
    },
    ...metadata,
  };
}
