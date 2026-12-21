export function hasUsageValue(value: unknown, partial?: boolean): boolean;
export function formatUsageTokens(
  value: number | null | undefined,
  partial?: boolean,
  precision?: "compact" | "detailed",
): string;
interface PromptUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  promptPartial?: boolean;
  cacheReadPartial?: boolean;
}
export function formatPrompt(usage: PromptUsage): string;
export function cacheHitRate(usage: PromptUsage): number | null;
export function formatPrice(
  cost: number,
  partial: boolean,
  digits: 2 | 3,
  currency?: boolean,
): string;
