import { stripVTControlCharacters } from "node:util";

export const MAX_AGGREGATE_ROWS = 32;
export const MAX_NUMBER = Number.MAX_SAFE_INTEGER;
export const OVERFLOW = "(other)";

export function nonNegative(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** Cap collector counters, not derived display figures such as rates. */
export function finiteNonNegative(value: unknown): number | undefined {
  const amount = nonNegative(value);
  return amount === undefined ? undefined : Math.min(amount, MAX_NUMBER);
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
  const points = Array.from(clean.slice(0, 2 * max + 1));
  return points.length <= max ? clean : `${points.slice(0, max - 1).join("")}…`;
}

/** Tag only names that still collide after fitting. Reserve existing tags too:
 * a model can itself be called e.g. `1·demo`. */
export function collisionTags(names: readonly string[]): string[] {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  const taken = new Set<string>();
  for (const name of names) {
    if (seen.has(name)) repeated.add(name);
    seen.add(name);
    const tag = /^\d+·/u.exec(name);
    if (tag) taken.add(tag[0]);
  }
  let ordinal = 0;
  return names.map((name) => {
    if (!repeated.has(name)) return "";
    let tag: string;
    do {
      tag = `${++ordinal}·`;
    } while (taken.has(tag));
    return tag;
  });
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
  /** Output tokens from reports with a positive corresponding request duration. */
  timedOutputTokens: number;
  /** Positive request durations corresponding exactly to timedOutputTokens. */
  timedOutputMs: number;
  /** Requests contributing to both timed totals, including reported zero output. */
  tpsSamples: number;
  /** At least one request is unfinished, aborted, missing usage, or overflowed. */
  partial: boolean;
}

export interface SessionModelStats extends ModelCounters {
  /** Mean time to first non-empty effective output over observed samples. */
  ttftMs?: number;
  /** Reported timed output tokens / their corresponding end-to-end request time. */
  tps?: number;
}

export interface ModelAggregate extends ModelCounters {
  ttftTotalMs: number;
}

export class SettledRows {
  readonly models = new Map<string, ModelAggregate>();
  readonly tools = new Map<string, SessionToolStats>();
}

export interface StatsName {
  text: string;
  id: string | undefined;
}

/** Keep exact identities privately, never group by a clipped display label.
 * Names too large to retain count toward the partial overflow row. */
export function statsName(value: unknown, fallback?: StatsName): StatsName {
  const text = label(value, "");
  if (!text || typeof value !== "string") return fallback ?? { text: "(unknown)", id: "" };
  return { text, id: value.length <= 1024 ? value : undefined };
}

function aggregateKey(rows: ReadonlyMap<string, unknown>, ...ids: StatsName["id"][]): string {
  if (ids.includes(undefined)) return OVERFLOW;
  const key = JSON.stringify(ids);
  // Overflow can appear before the first named row. It never takes a named slot.
  const named = rows.size - Number(rows.has(OVERFLOW));
  return named < MAX_AGGREGATE_ROWS - 1 || rows.has(key) ? key : OVERFLOW;
}

export function modelAggregate(
  values: Map<string, ModelAggregate>,
  provider: StatsName,
  model: StatsName,
): { value: ModelAggregate; overflow: boolean } {
  const key = aggregateKey(values, provider.id, model.id);
  const overflow = key === OVERFLOW;
  const found = values.get(key);
  if (found) return { value: found, overflow };
  const created: ModelAggregate = {
    ...(!overflow && provider.text ? { provider: provider.text } : {}),
    model: overflow ? OVERFLOW : model.text,
    requests: 0,
    errors: 0,
    llmMs: 0,
    ttftTotalMs: 0,
    ttftSamples: 0,
    timedOutputTokens: 0,
    timedOutputMs: 0,
    tpsSamples: 0,
    partial: overflow,
  };
  values.set(key, created);
  return { value: created, overflow };
}

export function toolAggregate(
  values: Map<string, SessionToolStats>,
  tool: StatsName,
): { value: SessionToolStats; overflow: boolean } {
  const key = aggregateKey(values, tool.id);
  const overflow = key === OVERFLOW;
  const found = values.get(key);
  if (found) return { value: found, overflow };
  const created: SessionToolStats = {
    tool: overflow ? OVERFLOW : tool.text,
    calls: 0,
    errors: 0,
    timedCalls: 0,
    totalMs: 0,
    maxMs: 0,
    partial: overflow,
  };
  values.set(key, created);
  return { value: created, overflow };
}

/** Live observations are folded into a copy, never into the settled counters. */
export function copyAggregates(
  rows: ReadonlyMap<string, ModelAggregate>,
): Map<string, ModelAggregate> {
  const copy = new Map<string, ModelAggregate>();
  for (const [key, row] of rows) copy.set(key, { ...row });
  return copy;
}

/** Keep snapshot fields in a fixed order, independent of when usage was reported. */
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
    timedOutputTokens: value.timedOutputTokens,
    timedOutputMs: value.timedOutputMs,
    tpsSamples: value.tpsSamples,
    ...(value.timedOutputMs > 0
      ? { tps: value.timedOutputTokens / (value.timedOutputMs / 1_000) }
      : {}),
    partial: value.partial,
  }));
}
