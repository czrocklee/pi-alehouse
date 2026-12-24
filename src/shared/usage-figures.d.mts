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
export function usagePercent(part: number, total: number): number;
export function cacheHitRate(usage: PromptUsage): number | null;
export function paintFigure<Role extends string, Color>(
  theme: {
    fg: (role: Role, text: string) => string;
    style?: (text: string, options: { fg: Color }) => string;
  },
  color: Role | { fg: Color },
  text: string,
): string;
type UsageColors<T> = { normal: T; warning: T; critical: T };
export function cacheHitFigure<T>(
  usage: PromptUsage,
  limits: { warningBelow: number; criticalBelow: number; colors: UsageColors<T> },
): { text: string; color: T } | undefined;
export function contextFigure<T>(
  percent: number | null | undefined,
  limits: { warningAt: number; criticalAt: number; colors: UsageColors<T> },
  formatPercent: (percent: number) => string,
): { text: string; color: T | "dim"; level?: "warning" | "critical" };
