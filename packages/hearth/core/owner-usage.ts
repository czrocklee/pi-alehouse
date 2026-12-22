import {
  emptyLedger,
  mergeLedgers,
  modelShare,
  setModelShare,
  totalOf,
  USAGE_COMPONENTS,
  type UsageLedger,
} from "./usage-ledger.ts";

/** Treat these results as immutable. A Run, its contribution and the first
 * pending bill can share the same ledger until the Owner drains a copy. */
export function uncertainUsage(ledger: UsageLedger = emptyLedger()): UsageLedger {
  return { ...ledger, partial: [...USAGE_COMPONENTS] };
}

export const cumulativeUsage = (
  previous: UsageLedger | undefined,
  next: UsageLedger | undefined,
): UsageLedger | undefined => {
  if (!next) return previous;
  if (!previous) return next;
  // Cumulative observations are not deltas. Keep every observed floor, even
  // when a faulty final snapshot regresses one model but adds another.
  const byModel = structuredClone(previous.byModel);
  for (const [model, after] of Object.entries(next.byModel)) {
    const before = modelShare(byModel, model);
    if (!before) {
      setModelShare(byModel, model, { ...after });
      continue;
    }
    for (const key of USAGE_COMPONENTS) before[key] = Math.max(before[key], after[key]);
  }
  return {
    byModel,
    total: totalOf(byModel),
    partial: USAGE_COMPONENTS.filter(
      (key) => previous.partial.includes(key) || next.partial.includes(key),
    ),
  };
};

/** The Run retains only observed usage. An attempted Run without measurements
 * contributes a warning to the Owner, never a guessed model or a free Run. */
export function settledUsage(
  observed: UsageLedger | undefined,
  final: UsageLedger | undefined,
  attempted: boolean,
) {
  const usage = cumulativeUsage(observed, final);
  const contribution = usage ?? (attempted ? uncertainUsage() : undefined);
  return { usage, contribution };
}

/** Finalization failed before accrual. The Run keeps its observed floor.
 * If merging also fails, the pending bill retains only its prior subtotal.
 * Both are marked incomplete in every component. */
export function recoverUsage(
  observed: UsageLedger | undefined,
  unreported: UsageLedger | undefined,
) {
  const usage = uncertainUsage(structuredClone(observed));
  try {
    return { usage, unreported: mergeLedgers(unreported, usage) };
  } catch {
    return { usage, unreported: uncertainUsage(unreported) };
  }
}
