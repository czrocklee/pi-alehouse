import { stripVTControlCharacters } from "node:util";

export const MAX_AGGREGATE_ROWS = 32;
export const MAX_NUMBER = Number.MAX_SAFE_INTEGER;
export const OVERFLOW = "(other)";

export function finiteNonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.min(value, MAX_NUMBER)
    : undefined;
}

export function addBounded(left: number, right: number): number {
  return Math.min(MAX_NUMBER, left + right);
}

/** Strip VT sequences and control/format/line-break characters into one trimmed line. */
export function sanitizeSingleLine(value: unknown): string {
  return typeof value === "string"
    ? stripVTControlCharacters(value)
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
        .replace(/ +/g, " ")
        .trim()
    : "";
}

/** Display metadata only: bound code points without splitting surrogate pairs. */
export function label(value: unknown, fallback = "(unknown)", max = 160): string {
  const clean = sanitizeSingleLine(value);
  if (!clean) return fallback;
  if (clean.length <= max) return clean;
  const points = Array.from(clean);
  return points.length <= max ? clean : `${points.slice(0, max - 1).join("")}…`;
}

export interface SessionToolStats {
  /** Tool name, or `(other)` for the bounded overflow bucket. */
  tool: string;
  calls: number;
  errors: number;
  /** Completed calls with a reported execution time, including measured zero. */
  timedCalls: number;
  /** Sum of reported execution times. Parallel calls are additive and may exceed wall time. */
  totalMs: number;
  maxMs: number;
  /** At least one completed call has no known execution time, or the row is the overflow bucket. */
  partial: boolean;
}

interface ModelCounters {
  /** Provider-reported identity. Omitted for the explicit overflow bucket. */
  provider?: string;
  /** Actual response model when the provider reports one, otherwise the requested model. */
  model: string;
  /** Observed foreground SDK turns only; provider-internal retries are not observable. */
  requests: number;
  errors: number;
  /** Omitted until at least one response reports usage. Zero is retained. */
  outputTokens?: number;
  /** Provider-reported cost. Omitted until reported; zero is retained. */
  cost?: number;
  /** SDK-turn end-to-end time from turn_start, including preflight and live time. */
  llmMs: number;
  ttftSamples: number;
  /** Requests contributing to both timed totals, including reported zero output. */
  tpsSamples: number;
  /** At least one request is unfinished, aborted, missing usage, or overflowed. */
  partial: boolean;
}

export interface SessionModelStats extends ModelCounters {
  /** Mean time to first non-empty effective output over observed samples. */
  ttftMs?: number;
  /** Output tokens from reports with a positive corresponding request duration. */
  timedOutputTokens: number;
  /** Positive request durations corresponding exactly to timedOutputTokens. */
  timedOutputMs: number;
  /** Reported timed output tokens / their corresponding end-to-end request time. */
  tps?: number;
}

export interface ModelAggregate extends ModelCounters {
  ttftTotalMs: number;
  tpsTokens: number;
  tpsMs: number;
}

function modelKey(provider: string | undefined, model: string): string {
  return `${provider ?? ""}\u0000${model}`;
}

export function modelAggregate(
  values: Map<string, ModelAggregate>,
  provider: string | undefined,
  model: string,
): { value: ModelAggregate; overflow: boolean } {
  const key = modelKey(provider, model);
  const found = values.get(key);
  if (found) return { value: found, overflow: found.model === OVERFLOW && !found.provider };

  const overflow =
    (model === OVERFLOW && provider === undefined) || values.size >= MAX_AGGREGATE_ROWS - 1;
  const target = overflow ? modelKey(undefined, OVERFLOW) : key;
  if (overflow) {
    const other = values.get(target);
    if (other) return { value: other, overflow };
  }
  const created: ModelAggregate = {
    ...(!overflow && provider ? { provider } : {}),
    model: overflow ? OVERFLOW : model,
    requests: 0,
    errors: 0,
    llmMs: 0,
    ttftTotalMs: 0,
    ttftSamples: 0,
    tpsTokens: 0,
    tpsMs: 0,
    tpsSamples: 0,
    partial: overflow,
  };
  values.set(target, created);
  return { value: created, overflow };
}

export function toolAggregate(
  values: Map<string, SessionToolStats>,
  tool: string,
): { value: SessionToolStats; overflow: boolean } {
  const found = values.get(tool);
  if (found) return { value: found, overflow: found.tool === OVERFLOW };
  const overflow = tool === OVERFLOW || values.size >= MAX_AGGREGATE_ROWS - 1;
  if (overflow) {
    const other = values.get(OVERFLOW);
    if (other) return { value: other, overflow };
  }
  const created: SessionToolStats = {
    tool: overflow ? OVERFLOW : tool,
    calls: 0,
    errors: 0,
    timedCalls: 0,
    totalMs: 0,
    maxMs: 0,
    partial: overflow,
  };
  values.set(created.tool, created);
  return { value: created, overflow };
}

/** Live observations are folded into a copy, never into the settled counters. */
export function copyAggregates<T extends ModelAggregate | SessionToolStats>(
  rows: ReadonlyMap<string, T>,
): Map<string, T> {
  const copy = new Map<string, T>();
  for (const [key, row] of rows) copy.set(key, { ...row });
  return copy;
}

/** Project detached snapshot rows in aggregate insertion order. */
export function projectModelRows(
  values: ReadonlyMap<string, Readonly<ModelAggregate>>,
): SessionModelStats[] {
  return Array.from(values.values(), (value) => ({
    ...(value.provider ? { provider: value.provider } : {}),
    model: value.model,
    requests: value.requests,
    errors: value.errors,
    ...(value.outputTokens !== undefined ? { outputTokens: value.outputTokens } : {}),
    ...(value.cost !== undefined ? { cost: value.cost } : {}),
    llmMs: value.llmMs,
    ...(value.ttftSamples > 0 ? { ttftMs: value.ttftTotalMs / value.ttftSamples } : {}),
    ttftSamples: value.ttftSamples,
    timedOutputTokens: value.tpsTokens,
    timedOutputMs: value.tpsMs,
    tpsSamples: value.tpsSamples,
    ...(value.tpsMs > 0 ? { tps: value.tpsTokens / (value.tpsMs / 1_000) } : {}),
    partial: value.partial,
  }));
}
