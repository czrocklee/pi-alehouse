/** Stable keys in the existing delegation usage annotations. */
type PartialUsageComponent = "input" | "output" | "cache_read" | "cache_write" | "cost";
export interface UsageTotals {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
}
/** Shares divide the flat usage; partial flags are conservative bill-wide
 * markers, not evidence locating the unknown amount to a particular model. */
export interface HostModelUsage extends UsageTotals {
  model: string;
  partial?: PartialUsageComponent[];
}
export interface HostUsage {
  input: number;
  output: number;
  reasoning?: number;
  imageOutput?: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite1h?: number;
  totalTokens: number;
  cost: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
    totalFromProvider?: boolean;
  };
  alehouseModels?: HostModelUsage[];
  alehousePartial?: PartialUsageComponent[];
}
export const USAGE_FIELDS: readonly ["input", "output", "cacheRead", "cacheWrite", "cost"];
/** Model key prefix for a child's compaction usage. */
export const COMPACTION_MODEL_PREFIX: "compaction/";
export function usageTotals(usage: unknown): UsageTotals;
export function readUsageAttribution(usage: unknown): Array<UsageTotals & { model: string }>;
export function usagePartial(usage: unknown): PartialUsageComponent[];
export function splitToolUsage(
  usage: unknown,
  unattributed: string,
): Array<UsageTotals & { model: string }>;
