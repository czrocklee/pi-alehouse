export interface Usage {
  input: number | null;
  output: number | null;
  cache_read: number | null;
  cache_write: number | null;
  /** SDK-observed cost in USD (catalog estimate or provider total).
   * Null is "nobody said", not zero; billing-source metadata is not retained. */
  cost: number | null;
}

export const USAGE_COMPONENTS = Object.freeze([
  "input",
  "output",
  "cache_read",
  "cache_write",
  "cost",
] as const);
export type UsageComponent = (typeof USAGE_COMPONENTS)[number];

/** Usage accrued across responses and Runs, partitioned by responding model. */
export interface UsageLedger {
  /** Derived from `byModel`, never accumulated beside it. */
  total: Record<UsageComponent, number>;
  /** Components with missing measurements or unconfirmed delivery to the parent. */
  partial: UsageComponent[];
  /** The same money split by model. The Pi adapter escapes physical names
   * that would otherwise collide with compaction or tool usage. */
  byModel: Record<string, Record<UsageComponent, number>>;
}

const zeroComponents = (): Record<UsageComponent, number> => ({
  input: 0,
  output: 0,
  cache_read: 0,
  cache_write: 0,
  cost: 0,
});
/** A model key is data: never read an inherited property such as
 * `constructor` as a share. */
export const modelShare = (
  byModel: UsageLedger["byModel"],
  model: string,
): Record<UsageComponent, number> | undefined =>
  Object.hasOwn(byModel, model) ? byModel[model] : undefined;

/** Define the share as an own property, even for a key such as `__proto__`
 * that plain assignment would treat as the prototype. */
export const setModelShare = (
  byModel: UsageLedger["byModel"],
  model: string,
  share: Record<UsageComponent, number>,
): void => {
  Object.defineProperty(byModel, model, {
    value: share,
    enumerable: true,
    writable: true,
    configurable: true,
  });
};

const usable = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

export const totalOf = (byModel: UsageLedger["byModel"]): Record<UsageComponent, number> => {
  const total = zeroComponents();
  for (const share of Object.values(byModel))
    for (const key of USAGE_COMPONENTS) total[key] += share[key];
  return total;
};
const ledgerOf = (byModel: UsageLedger["byModel"], partial: Set<UsageComponent>): UsageLedger => ({
  total: totalOf(byModel),
  partial: USAGE_COMPONENTS.filter((key) => partial.has(key)),
  byModel,
});

export const emptyLedger = (): UsageLedger => ({
  total: zeroComponents(),
  partial: [],
  byModel: {},
});

/** Accrues one response's reported usage against the model that produced it.
 * A reported subtotal can still be incomplete, independently of its value. */
export const addToLedger = (
  ledger: UsageLedger | undefined,
  usage: Usage | undefined,
  model: string,
  incomplete: readonly UsageComponent[] = [],
): UsageLedger | undefined => {
  if (!usage) return ledger;
  const base = ledger ?? emptyLedger();
  const share = { ...(modelShare(base.byModel, model) ?? zeroComponents()) };
  const partial = new Set([...base.partial, ...incomplete]);
  for (const key of USAGE_COMPONENTS) {
    if (usable(usage[key])) share[key] += usage[key];
    else partial.add(key);
  }
  return ledgerOf({ ...base.byModel, [model]: share }, partial);
};

/** Only the in-memory handoff needs to distinguish a disputed delivery from
 * missing measurements. Public snapshots and ordinary copies keep the union
 * in `partial`, never a private field or a second set of amounts. */
const scope = Symbol("usage warning scope");
interface PendingUsage extends UsageLedger {
  [scope]?: { bill: UsageComponent[]; byModel: Map<string, UsageComponent[]> };
}
export const warningScope = (ledger: PendingUsage) => ledger[scope];

/** structuredClone deliberately omits symbols. Preserve the scope only when
 * transferring the pending ledger between the Owner and its delivery adapter. */
export function clonePendingUsage(ledger: PendingUsage): UsageLedger {
  const copy = structuredClone(ledger);
  if (ledger[scope]) Object.defineProperty(copy, scope, { value: structuredClone(ledger[scope]) });
  return copy;
}

export function pendingUsage(
  byModel: UsageLedger["byModel"],
  bill: UsageComponent[],
  disputed: Map<string, UsageComponent[]>,
): UsageLedger {
  const partial = new Set(bill);
  for (const components of disputed.values()) for (const key of components) partial.add(key);
  const ledger = ledgerOf(byModel, partial);
  if (disputed.size) Object.defineProperty(ledger, scope, { value: { bill, byModel: disputed } });
  return ledger;
}

/** Rolls a settled Run or an undelivered remainder into the running ledger. */
export const mergeLedgers = (
  left: UsageLedger | undefined,
  right: UsageLedger | undefined,
): UsageLedger | undefined => {
  if (!left) return right;
  if (!right) return left;
  const byModel = { ...left.byModel };
  for (const [model, share] of Object.entries(right.byModel)) {
    const seen = modelShare(byModel, model);
    if (!seen) {
      setModelShare(byModel, model, { ...share });
      continue;
    }
    const sum = zeroComponents();
    for (const key of USAGE_COMPONENTS) sum[key] = seen[key] + share[key];
    setModelShare(byModel, model, sum);
  }
  const a = warningScope(left);
  const b = warningScope(right);
  const bill = new Set([...(a?.bill ?? left.partial), ...(b?.bill ?? right.partial)]);
  if (!a && !b) return ledgerOf(byModel, bill);
  const disputed = new Map(a?.byModel);
  for (const [model, keys] of b?.byModel ?? [])
    disputed.set(model, [...new Set([...(disputed.get(model) ?? []), ...keys])]);
  return pendingUsage(
    byModel,
    USAGE_COMPONENTS.filter((key) => bill.has(key)),
    disputed,
  );
};

/** Normalizes an untrusted Run ledger without trusting its declared total. */
export const normalizeLedger = (value: unknown): UsageLedger | undefined => {
  if (!value || typeof value !== "object") return undefined;
  const raw = (value as Partial<UsageLedger>).byModel;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const declared = (value as Partial<UsageLedger>).partial;
  const partial = new Set<UsageComponent>(
    Array.isArray(declared)
      ? declared.filter((key): key is UsageComponent => USAGE_COMPONENTS.includes(key))
      : [],
  );
  const byModel: UsageLedger["byModel"] = {};
  for (const [model, share] of Object.entries(raw as Record<string, unknown>)) {
    if (!model || !share || typeof share !== "object" || Array.isArray(share)) return undefined;
    const components = zeroComponents();
    for (const key of USAGE_COMPONENTS) {
      const metric = (share as Record<string, unknown>)[key];
      if (usable(metric)) components[key] = metric;
      else partial.add(key);
    }
    setModelShare(byModel, model, components);
  }
  // A port can report an incomplete bill without attributing any amount.
  return partial.size || Object.keys(byModel).length ? ledgerOf(byModel, partial) : undefined;
};

/** A component's figure, or undefined when nothing anywhere reported it. */
export const reported = (
  ledger: UsageLedger | undefined,
  key: UsageComponent,
): number | undefined =>
  !ledger || (ledger.total[key] === 0 && ledger.partial.includes(key))
    ? undefined
    : ledger.total[key];
