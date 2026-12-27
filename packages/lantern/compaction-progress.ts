import { formatClock } from "../joinery/format.ts";
import {
  COMPACTION_FRAME_MS,
  compactionFrame,
  nextCompactionFrameDelay,
} from "./compaction-animation.ts";

export interface CompactionProgressStart {
  modelKey?: string;
  /** Output tokens of the summary this compaction updates; absent on a first compaction. */
  previousOutputTokens?: number;
}

export interface CompactionProgressSnapshot {
  barText: string;
  text: string;
  frame: string;
  duration: string;
  percent: number | undefined;
}

/**
 * Output tokens of the summary a compaction is about to update. The stored entry
 * may carry reported usage. Without a positive output count, estimate the
 * size from the text, even if the entry was found.
 */
export function previousSummaryTokens(
  previousSummary: string | undefined,
  branchEntries: readonly { type: string; summary?: unknown; usage?: { output?: unknown } }[],
): number | undefined {
  if (!previousSummary) return undefined;
  const entry = branchEntries.findLast(
    (candidate) => candidate.type === "compaction" && candidate.summary === previousSummary,
  );
  return summaryOutputTokens(entry) ?? Math.ceil(previousSummary.length / 4);
}

export interface CompactionSample {
  modelKey: string;
  outputTokens: number;
  elapsedMs: number;
}

/** Requested identity, not a provider's optional response-model display alias. */
export function compactionModelKey(
  model: { provider: string; id: string; api: string } | undefined,
  thinkingLevel?: string,
): string | undefined {
  if (!model?.provider || !model.id || !model.api || model.api === "pi-virtual") return undefined;
  return JSON.stringify([model.provider, model.id, model.api, thinkingLevel]);
}

interface Active {
  modelKey: string | undefined;
  startedAt: number | undefined;
  elapsedMs: number;
  estimateMs: number | undefined;
}

/** Summary length remains a heuristic even when throughput has been observed. */
const SUMMARY_GROWTH = 1.15;
const positive = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;

/** Successful observations per throughput source; each source is bounded on its own. */
export interface CompactionHistoryData {
  compaction: CompactionSample[];
  response: CompactionSample[];
}

function appendSample(samples: CompactionSample[], sample: CompactionSample): void {
  const { modelKey, outputTokens, elapsedMs } = sample;
  if (
    !modelKey ||
    !positive(outputTokens) ||
    !positive(elapsedMs) ||
    outputTokens > Number.MAX_SAFE_INTEGER ||
    elapsedMs > Number.MAX_SAFE_INTEGER ||
    !positive((outputTokens / elapsedMs) * 1000)
  )
    return;
  const sameModel = (value: CompactionSample) => value.modelKey === modelKey;
  if (samples.filter(sameModel).length >= 8) samples.splice(samples.findIndex(sameModel), 1);
  samples.push(sample);
  if (samples.length > 64) samples.shift();
}

/** Total reported output over total corresponding duration, not a mean of ratios. */
function outputRate(samples: readonly CompactionSample[], modelKey: string): number | undefined {
  let tokens = 0;
  let ms = 0;
  for (const sample of samples) {
    if (sample.modelKey !== modelKey) continue;
    tokens += sample.outputTokens;
    ms += sample.elapsedMs;
  }
  const rate = (tokens / ms) * 1000;
  return positive(rate) ? rate : undefined;
}

/**
 * Prefer matching compactions: ordinary turns can spend more time waiting per
 * output token, so their end-to-end rates are only a cold-start fallback.
 * Separate bounds keep frequent turns from evicting compaction samples.
 * Neither source measures decoding speed. No sessions or text are retained.
 */
export class CompactionHistory {
  constructor(private readonly data: CompactionHistoryData = { compaction: [], response: [] }) {}

  estimateMs(modelKey: string, previousOutputTokens: number): number | undefined {
    if (!positive(previousOutputTokens) || previousOutputTokens > Number.MAX_SAFE_INTEGER)
      return undefined;
    const rate =
      outputRate(this.data.compaction, modelKey) ?? outputRate(this.data.response, modelKey);
    if (rate === undefined) return undefined;
    const estimate = (previousOutputTokens / rate) * SUMMARY_GROWTH * 1000;
    return positive(estimate) ? estimate : undefined;
  }

  /** A successful compaction attributed to the requested model. */
  recordCompaction(modelKey: string, outputTokens: number, elapsedMs: number): void {
    appendSample(this.data.compaction, { modelKey, outputTokens, elapsedMs });
  }

  /** A successful ordinary main-model response: a cold-start fallback only. */
  recordResponse(modelKey: string, outputTokens: number, elapsedMs: number): void {
    appendSample(this.data.response, { modelKey, outputTokens, elapsedMs });
  }
}

// Stable process-local data only: Pi can re-evaluate independently bundled
// modules on session replacement. Never retain observers, callbacks or sessions.
const COMPACTION_HISTORY_KEY = Symbol.for("pi-alehouse:lantern:compaction-history:v1");

const isHistoryData = (value: unknown): value is CompactionHistoryData =>
  typeof value === "object" &&
  value !== null &&
  Array.isArray((value as Partial<CompactionHistoryData>).compaction) &&
  Array.isArray((value as Partial<CompactionHistoryData>).response);

export function sharedCompactionHistory(): CompactionHistory {
  const globals = globalThis as unknown as { [COMPACTION_HISTORY_KEY]?: unknown };
  globals[COMPACTION_HISTORY_KEY] ??= { compaction: [], response: [] };
  const data = globals[COMPACTION_HISTORY_KEY];
  // A foreign or stale value is left alone: estimates then stay local to this
  // module instance instead of throwing inside a compaction hook.
  return new CompactionHistory(isHistoryData(data) ? data : undefined);
}

/** Reported output usage only; a text-length guess must never train real TPS. */
export function summaryOutputTokens(
  entry: { summary?: unknown; usage?: { output?: unknown } } | undefined,
): number | undefined {
  const reported = entry?.usage?.output;
  return positive(reported) ? reported : undefined;
}

/** Pure UI observation only: no timers, IO, events, or compaction control. */
export class CompactionProgress {
  private active: Active | undefined;

  constructor(
    private readonly now: () => number = () => performance.now(),
    private readonly history = new CompactionHistory(),
  ) {}

  start(options: CompactionProgressStart): void {
    const modelKey = typeof options.modelKey === "string" ? options.modelKey : undefined;
    // No summary size, no observed model throughput, or virtual routing means
    // elapsed-only. There is no fixed TPS prior to present as measured progress.
    const estimate =
      modelKey && positive(options.previousOutputTokens)
        ? this.history.estimateMs(modelKey, options.previousOutputTokens)
        : undefined;
    const startedAt = this.readClock();
    // Repeated starts discard, rather than train on, the unfinished observation.
    this.active = {
      modelKey,
      startedAt,
      elapsedMs: 0,
      estimateMs: estimate,
    };
  }

  /** Keep the running clock but neither show nor train a model-specific estimate. */
  discardAttribution(): void {
    if (!this.active) return;
    this.active.modelKey = undefined;
    this.active.estimateMs = undefined;
  }

  /** `outputTokens` is the finished summary's size; without it nothing is learned. */
  finish(success: boolean, outputTokens?: number): void {
    const active = this.active;
    if (!active) return;
    this.measure(active);
    this.active = undefined;
    if (success && active.modelKey && positive(outputTokens) && active.elapsedMs > 0)
      this.history.recordCompaction(active.modelKey, outputTokens, active.elapsedMs);
  }

  /** Use the paint's elapsed clock without computing or formatting a snapshot. */
  frameTiming(
    previousElapsed?: number,
  ): { elapsedMs: number; delay: number; stalled: boolean } | undefined {
    const active = this.active;
    if (!active) return undefined;
    const stalled = !this.measure(active) || active.elapsedMs === previousElapsed;
    return {
      elapsedMs: active.elapsedMs,
      delay: stalled ? COMPACTION_FRAME_MS : nextCompactionFrameDelay(active.elapsedMs),
      stalled,
    };
  }

  snapshot(): CompactionProgressSnapshot | undefined {
    const active = this.active;
    if (!active) return undefined;
    this.measure(active);
    const elapsedMs = active.elapsedMs;
    let percent: number | undefined;
    if (active.estimateMs !== undefined) {
      const estimatedPercent = Math.floor((elapsedMs / active.estimateMs) * 100);
      // Overruns are valid; retire an estimate only if the calculation overflowed.
      if (Number.isFinite(estimatedPercent)) percent = Math.max(0, estimatedPercent);
      else active.estimateMs = undefined;
    }
    const frame = compactionFrame(elapsedMs, "compact");
    const duration = formatClock(elapsedMs);
    const timing = percent === undefined ? duration : `≈${percent}% ${duration}`;
    return {
      barText: `${compactionFrame(elapsedMs, "bar")} ${timing}`,
      text: `${frame} ${timing}`,
      frame,
      duration,
      percent,
    };
  }

  private readClock(): number | undefined {
    try {
      const value = this.now();
      return Number.isFinite(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private measure(active: Active): boolean {
    const current = this.readClock();
    const elapsed =
      current !== undefined && active.startedAt !== undefined ? current - active.startedAt : NaN;
    if (!Number.isFinite(elapsed) || elapsed < active.elapsedMs) {
      // Later samples can advance the display, but never revive an estimate or train TPS.
      this.discardAttribution();
      return false;
    }
    active.elapsedMs = elapsed;
    return true;
  }
}
