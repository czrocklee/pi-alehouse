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
