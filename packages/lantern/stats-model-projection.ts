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

export interface SessionModelStats {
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
  /** Mean time to first non-empty effective output over observed samples. */
  ttftMs?: number;
  ttftSamples: number;
  /** Output tokens from reports with a positive corresponding request duration. */
  timedOutputTokens: number;
  /** Positive request durations corresponding exactly to timedOutputTokens. */
  timedOutputMs: number;
  /** Reported timed output tokens / their corresponding end-to-end request time. */
  tps?: number;
  /** At least one request is unfinished, aborted, missing usage, or overflowed. */
  partial: boolean;
}

export interface ModelAggregate {
  provider?: string;
  model: string;
  requests: number;
  errors: number;
  outputTokens?: number;
  cost?: number;
  llmMs: number;
  ttftTotalMs: number;
  ttftSamples: number;
  tpsTokens: number;
  tpsMs: number;
  partial: boolean;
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

  const explicitOverflow = model === OVERFLOW && provider === undefined;
  if (!explicitOverflow && values.size < MAX_AGGREGATE_ROWS - 1) {
    const created: ModelAggregate = {
      ...(provider ? { provider } : {}),
      model,
      requests: 0,
      errors: 0,
      llmMs: 0,
      ttftTotalMs: 0,
      ttftSamples: 0,
      tpsTokens: 0,
      tpsMs: 0,
      partial: false,
    };
    values.set(key, created);
    return { value: created, overflow: false };
  }

  const overflowKey = modelKey(undefined, OVERFLOW);
  const foundOverflow = values.get(overflowKey);
  if (foundOverflow) return { value: foundOverflow, overflow: true };
  const created: ModelAggregate = {
    model: OVERFLOW,
    requests: 0,
    errors: 0,
    llmMs: 0,
    ttftTotalMs: 0,
    ttftSamples: 0,
    tpsTokens: 0,
    tpsMs: 0,
    partial: true,
  };
  values.set(overflowKey, created);
  return { value: created, overflow: true };
}

export function toolAggregate(
  values: Map<string, SessionToolStats>,
  tool: string,
): { value: SessionToolStats; overflow: boolean } {
  const found = values.get(tool);
  if (found) return { value: found, overflow: found.tool === OVERFLOW };
  if (tool !== OVERFLOW && values.size < MAX_AGGREGATE_ROWS - 1) {
    const created: SessionToolStats = {
      tool,
      calls: 0,
      errors: 0,
      timedCalls: 0,
      totalMs: 0,
      maxMs: 0,
      partial: false,
    };
    values.set(tool, created);
    return { value: created, overflow: false };
  }
  const foundOverflow = values.get(OVERFLOW);
  if (foundOverflow) return { value: foundOverflow, overflow: true };
  const created: SessionToolStats = {
    tool: OVERFLOW,
    calls: 0,
    errors: 0,
    timedCalls: 0,
    totalMs: 0,
    maxMs: 0,
    partial: true,
  };
  values.set(OVERFLOW, created);
  return { value: created, overflow: true };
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
    ...(value.tpsMs > 0 ? { tps: value.tpsTokens / (value.tpsMs / 1_000) } : {}),
    partial: value.partial,
  }));
}
