/** Stable keys in the existing delegation usage annotations. */
type PartialUsageComponent = "input" | "output" | "cache_read" | "cache_write" | "cost";
export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}
type Share = UsageTotals & { model: string };
/** Model key prefix for a child's compaction usage. */
export const COMPACTION_MODEL_PREFIX: "compaction/";
export const CHILD_TOOL_KEY: "unknown/tools";
export const CHILD_USAGE_SOURCE: "pi-alehouse:shared:usage-source:v1";
export type ChildUsageSource = "model" | "compaction" | "tools";
export function childUsageSource(key: string, usage?: unknown): ChildUsageSource;
/** Claims before rounding adjustment, not extra amounts on top of totals. */
export function readUsageAttribution(usage: unknown): {
  totals: UsageTotals;
  partial: PartialUsageComponent[];
  shares: Share[];
};
/** The amounts to count once, with completeness flags for the whole charge. */
export function attributeUsage(
  usage: unknown,
  model: string | undefined,
  toolBucket: string,
): { totals: UsageTotals; rows: Share[]; partial: PartialUsageComponent[] };
