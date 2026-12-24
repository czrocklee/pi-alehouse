export interface UsageWarnings {
  costPartial?: true;
  promptPartial?: true;
  cacheReadPartial?: true;
  outputPartial?: true;
}
export function usageWarnings(partial: readonly string[]): UsageWarnings;
export interface PromptUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  promptPartial?: boolean;
  cacheReadPartial?: boolean;
}
export function promptUsage(usage: PromptUsage): { tokens: number; partial: boolean };
export function cacheHitRate(usage: PromptUsage): number | null;
