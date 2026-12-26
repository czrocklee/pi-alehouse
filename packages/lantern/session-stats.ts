import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  MAX_OPEN_APPROVALS,
  observeApprovalUi,
  type ApprovalSnapshot,
} from "../../src/shared/ui-prompt-observer.mjs";
import {
  addBounded,
  copyAggregates,
  finiteNonNegative,
  label,
  MAX_NUMBER,
  modelAggregate,
  projectModelRows,
  SettledRows,
  statsName,
  toolAggregate,
  type StatsName,
  type ModelAggregate,
  type SessionModelStats,
  type SessionToolStats,
} from "./stats-model-projection.ts";

export { label, type SessionModelStats, type SessionToolStats };
export type SessionHealth = "unknown" | "idle" | "busy" | "waiting" | "error";

/** A failed response or Run behind a current or cleared Stats warning. */
export interface SessionErrorStats {
  /** Age of the failure; the collector keeps no wall timestamps. */
  ageMs: number;
  provider?: string;
  /** Model that answered or was requested, if known. */
  model?: string;
  /** One bounded line. Attached sources supply safe summaries, not raw provider errors. */
  message?: string;
  /** No longer an active warning. A source disconnect also clears it. */
  cleared: boolean;
}

export interface ObservationStatus {
  /** Live, incomplete or missing observations, not merely the scope of this window. */
  partial: boolean;
  /** The only pending figures are the execution times of calls still running. */
  pendingToolsOnly?: true;
}

export function observationStatus(incomplete: boolean, activeTools: number): ObservationStatus {
  return !incomplete && activeTools > 0
    ? { partial: true, pendingToolsOnly: true }
    : { partial: incomplete };
}

export function hasObservationGaps(scope?: ObservationStatus): boolean {
  return scope?.partial === true && !scope.pendingToolsOnly;
}

export interface ActivityStats extends ObservationStatus {
  /** Whether an activity start was observed in this window. */
  observedActivity: boolean;
  /** At least one busy interval lost its settlement. */
  busyPartial?: true;
  /** Cumulative SDK-turn time from turn_start; includes preflight and is not transport-only. */
  llmMs: number;
  /** Sum of reported tool execution times; running calls are not included. */
  toolMs: number;
  /** Tool rows omit an unmatched start or an unavailable timing snapshot. */
  toolTrackingPartial?: true;
  activeRequests: number;
  activeTools: number;
  /** Age including permission wait. Absent when no tool runs or the oldest start is ambiguous. */
  longestActiveToolMs?: number;
  health: SessionHealth;
  models: SessionModelStats[];
  tools: SessionToolStats[];
}

export interface SessionStatsSnapshot extends ActivityStats {
  elapsedMs: number;
  /** Union of observed foreground activity intervals, through the last boundary if partial. */
  busyMs: number;
  idleMs: number;
  /** Union time across overlapping permission prompts. */
  approvalMs: number;
  pendingApprovals: number;
  /** Age of the most recent observed foreground event. */
  lastActivityMs?: number;
  /** Most recently completed request's effective-output latency. */
  lastTtftMs?: number;
  /** Most recently completed request's first non-empty text latency. */
  lastTextMs?: number;
  /** Most recently completed request's end-to-end reported-token rate. */
  lastTps?: number;
  /** Newest first, at most MAX_RECENT_ERRORS. Counters keep the full totals. */
  recentErrors: SessionErrorStats[];
}

/** Successful foreground throughput, keyed by the exact requested physical model. */
export interface SuccessfulRequestSample {
  provider: string;
  model: string;
  api: string;
  thinkingLevel?: string;
  outputTokens: number;
  elapsedMs: number;
}

export interface RequestStartOptions {
  api?: string;
  thinkingLevel?: string;
}

interface ActiveRequest {
  readonly startedAt: number;
  readonly model: StatsName;
  readonly provider: StatsName;
  requested?: Omit<SuccessfulRequestSample, "outputTokens" | "elapsedMs">;
  clockReliable: boolean;
  firstOutputAt?: number;
  firstTextAt?: number;
}

interface ActiveTool {
  readonly startedAt: number;
  readonly tool: StatsName;
}

const MAX_ACTIVE_TOOLS = 128;
const MAX_ID_LENGTH = 512;
const UNKNOWN = "(unknown)";
export const MAX_RECENT_ERRORS = 5;
/** Provider error text is longer than a name; attached sources use the same bound. */
export const MAX_ERROR_LENGTH = 240;
/** A settled response. error/aborted are not, and neither is one that never ended. */
const SUCCESSFUL_STOPS = new Set(["stop", "length", "toolUse"]);
/** A run that ends well ends on an answer; after toolUse another turn was due. */
const FINAL_STOPS = new Set(["stop", "length"]);

export type RecentError = SessionErrorStats & { sourceId?: string };

/** Reserve one row per active warning before filling with history. Both the
 * source collector and the combined view apply this limit, newest first. */
export function selectRecentErrors<T extends RecentError>(errors: T[]) {
  const newestFirst = (a: T, b: T): number =>
    (finiteNonNegative(a.ageMs) ?? 0) - (finiteNonNegative(b.ageMs) ?? 0);
  const active = new Map<string | undefined, T>(); // undefined is the main session
  for (const error of errors.sort(newestFirst)) {
    if (!error.cleared && !active.has(error.sourceId)) active.set(error.sourceId, error);
  }
  const prioritized = new Set([...active.values(), ...errors]);
  const hiddenActiveWarnings = active.size - MAX_RECENT_ERRORS;
  return {
    recentErrors: [...prioritized].slice(0, MAX_RECENT_ERRORS).sort(newestFirst),
    ...(hiddenActiveWarnings > 0 ? { hiddenActiveWarnings } : {}),
  };
}

export function identifier(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH
    ? value
    : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

/**
 * Timer-free, bounded, in-memory observations for one currently open Pi session.
 *
 * The supplied clock must be monotonic. Samples are still clamped against
 * backwards/non-finite values so a broken test clock or suspend anomaly cannot
 * produce negative durations. The default deliberately uses performance.now(),
 * never wall-clock time.
 *
 * Provider errors and runs that fail between turns latch red health until a
 * later response succeeds, including an SDK auto-retry of the failed one, or
 * the next startActivity(). A pending approval has display precedence because
 * it is immediately actionable.
 */
export class SessionStats {
  readonly #clock: () => number;
  readonly #onSuccessfulRequest?: (sample: SuccessfulRequestSample) => void;
  #lastClockReliable = true;
  readonly #openedAt: number;
  #lastNow: number;
  #lastEventAt?: number;
  #activityStartedAt?: number;
  #busyMs = 0;
  #busyPartial = false;
  #hasActivityEvidence = false;
  /** Whether the latest finished response succeeded; an unfinished one did not. */
  #lastResponseSucceeded = false;
  /** stopReason of the current run's latest assistant message, inside a request or not. */
  #runStop: unknown;
  #lastRunSucceeded = false;
  readonly #recentErrors: {
    at: number;
    provider?: string;
    model: string;
    message?: string;
    cleared: boolean;
  }[] = [];
  #request?: ActiveRequest;
  readonly #activeTools = new Map<string, ActiveTool | { ambiguous: number }>();
  #toolCapacityLost = false;
  readonly #pendingApprovals = new Set<string>();
  #approvalTrackingLost = false;
  #approvalStartedAt?: number;
  #approvalMs = 0;
  #llmMs = 0;
  #toolMs = 0;
  #toolTrackingPartial = false;
  #lastTtftMs?: number;
  #lastTextMs?: number;
  #lastTps?: number;
  #partial = false;
  readonly #rows: SettledRows;

  constructor(
    now: () => number = () => performance.now(),
    onSuccessfulRequest?: (sample: SuccessfulRequestSample) => void,
    rows = new SettledRows(),
  ) {
    this.#rows = rows;
    this.#clock = now;
    this.#onSuccessfulRequest = onSuccessfulRequest;
    const openedAt = this.#readClock(0);
    this.#openedAt = openedAt;
    this.#lastNow = openedAt;
  }

  #readClock(fallback: number): number {
    try {
      const sampled = this.#clock();
      const now = finiteNonNegative(sampled);
      this.#lastClockReliable = now !== undefined && now === sampled;
      return now ?? fallback;
    } catch {
      this.#lastClockReliable = false;
      return fallback;
    }
  }

  #now(): number {
    const sampled = this.#readClock(this.#lastNow);
    this.#lastClockReliable &&= sampled >= this.#lastNow;
    if (this.#request && !this.#lastClockReliable) this.#request.clockReliable = false;
    this.#lastNow = Math.max(this.#lastNow, sampled);
    return this.#lastNow;
  }

  #touch(now = this.#now()): number {
    this.#lastEventAt = now;
    return now;
  }

  #duration(startedAt: number, now: number): number {
    return Math.max(0, Math.min(MAX_NUMBER, now - startedAt));
  }

  /** Constant-time status read: no clock sampling, copies or aggregate traversal. */
  get health(): SessionHealth {
    return this.#pendingApprovals.size > 0
      ? "waiting"
      : this.#recentErrors[0]?.cleared === false
        ? "error"
        : this.#activityStartedAt !== undefined
          ? "busy"
          : this.#hasActivityEvidence
            ? "idle"
            : "unknown";
  }

  get requestIdentity(): { provider?: string; model: string } | undefined {
    if (!this.#request) return;
    const { provider, model } = this.#request;
    return { provider: provider.text || undefined, model: model.text };
  }

  /** Constant-time: whether the latest finished response succeeded. */
  get lastResponseSucceeded(): boolean {
    return this.#lastResponseSucceeded;
  }

  /**
   * Constant-time: whether the latest settlement closed an observed run
   * without abort and with a final answer. A successful toolUse response
   * alone is not a final answer.
   */
  get lastRunSucceeded(): boolean {
    return this.#lastRunSucceeded;
  }

  startActivity(): void {
    const now = this.#touch();
    if (this.#activityStartedAt !== undefined) return;
    this.#activityStartedAt = now;
    this.#hasActivityEvidence = true;
    this.#lastResponseSucceeded = false;
    this.#runStop = undefined;
    this.#lastRunSucceeded = false;
    // A new foreground run is a recovery boundary. Errors remain visible after
    // settlement and are not erased by unrelated successful tools.
    this.#recover();
  }

  #recover(): void {
    for (const error of this.#recentErrors) error.cleared = true;
  }

  settleActivity(aborted = false): void {
    this.#lastRunSucceeded = false;
    const startedAt = this.#activityStartedAt;
    if (startedAt === undefined) return;
    this.#finishActivity(startedAt, this.#touch(), aborted);
  }

  /** A source Run end or disconnect retires observations, but supplies no SDK settlement time. */
  retireActivity(): void {
    const startedAt = this.#activityStartedAt;
    if (startedAt === undefined) return;
    this.#busyPartial = true;
    this.#finishActivity(startedAt, this.#lastEventAt ?? startedAt, true);
  }

  #finishActivity(startedAt: number, through: number, aborted: boolean): void {
    this.#busyMs = addBounded(this.#busyMs, this.#duration(startedAt, through));
    this.#activityStartedAt = undefined;
    if (this.#request) this.#finishRequest(through);
    const cutShort = this.#activeTools.size > 0;
    for (const active of this.#activeTools.values()) {
      if (!("ambiguous" in active)) this.#finishTool(active, false, undefined);
    }
    this.#activeTools.clear();
    this.#toolCapacityLost = false;
    this.#lastRunSucceeded =
      !aborted && !cutShort && typeof this.#runStop === "string" && FINAL_STOPS.has(this.#runStop);
    // Permission prompts belong to the main Pi UI, not the agent loop. A prompt
    // can outlive settlement (or originate while idle), so only its matching
    // decision or collector destruction may close it.
  }

  requestStart(model: string, provider?: string, options?: RequestStartOptions): void {
    const now = this.#now();
    if (this.#activityStartedAt === undefined) return;
    this.#touch(now);
    if (this.#request) this.#finishRequest(now);
    this.#request = {
      startedAt: now,
      model: statsName(model),
      provider: statsName(provider, { text: "", id: "" }),
      clockReliable: this.#lastClockReliable,
    };
    // Reuse needs exact model IDs; the dashboard can still use display labels
    // if the optional metadata is missing or invalid.
    if (this.#onSuccessfulRequest) {
      try {
        const requestedModel = identifier(model);
        const requestedProvider = identifier(provider);
        const api = identifier(options?.api);
        const thinkingLevel = options?.thinkingLevel;
        if (
          requestedModel &&
          requestedProvider &&
          api &&
          api !== "pi-virtual" &&
          (thinkingLevel === undefined || identifier(thinkingLevel))
        ) {
          this.#request.requested = {
            provider: requestedProvider,
            model: requestedModel,
            api,
            ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
          };
        }
      } catch {
        // No reusable sample, but the panel still owns its ordinary totals.
      }
    }
  }

  delta(kind: string, delta: string): void {
    if (!this.#request || typeof delta !== "string" || delta.length === 0) return;
    if (kind !== "text_delta" && kind !== "thinking_delta" && kind !== "toolcall_delta") return;
    const now = this.#touch();
    this.#request.firstOutputAt ??= now;
    if (kind === "text_delta") this.#request.firstTextAt ??= now;
  }

  messageEnd(message: unknown): void {
    if (!this.#request) {
      // The SDK reports a run that threw as an aborted/error message outside
      // any request; it still decides how the run ended.
      if (this.#activityStartedAt !== undefined) this.#runFailure(message);
      return;
    }
    let response: Record<string, unknown> | undefined;
    try {
      response = record(message);
      if (response?.role !== "assistant") return;
    } catch {
      this.#request.requested = undefined;
      this.#partial = true;
      this.#runStop = undefined;
      return;
    }
    this.#finishRequest(this.#touch(), response);
  }

  /**
   * A throw between turns (finishTurn, compaction, the next turn's setup) is
   * no request: no model counters, but an error is red and listed like one.
   * An abort only ends the run.
   */
  #runFailure(message: unknown): void {
    try {
      const response = record(message);
      if (response?.role !== "assistant") return;
      this.#runStop = response.stopReason;
      if (response.stopReason !== "error") return;
      const now = this.#touch();
      this.#lastResponseSucceeded = false;
      this.#latch(
        now,
        label(response.provider, ""),
        label(response.responseModel ?? response.model),
        label(response.errorMessage, "", MAX_ERROR_LENGTH),
      );
    } catch {
      this.#runStop = undefined;
    }
  }

  #latch(
    at: number,
    provider: string | undefined,
    model: string,
    message: string | undefined,
  ): void {
    this.#recentErrors.unshift({
      at,
      ...(provider ? { provider } : {}),
      model,
      ...(message ? { message } : {}),
      cleared: false,
    });
    this.#recentErrors.length = Math.min(this.#recentErrors.length, MAX_RECENT_ERRORS);
  }

  toolStart(id: string, name: string): void {
    const now = this.#now();
    if (this.#activityStartedAt === undefined) return;
    const safeId = identifier(id);
    if (!safeId) {
      this.#toolTrackingPartial = true;
      return;
    }
    this.#touch(now);
    const current = this.#activeTools.get(safeId);
    if (current) {
      // Ends identify only the ID, not which overlapping call finished. Drop
      // both names and drain every end before trusting this ID again.
      const pending = "ambiguous" in current ? current.ambiguous : 1;
      this.#activeTools.set(safeId, { ambiguous: addBounded(pending, 1) });
      this.#toolTrackingPartial = true;
    } else if (this.#toolCapacityLost || this.#activeTools.size >= MAX_ACTIVE_TOOLS) {
      // Once a start was dropped for capacity, a new ID could collide with
      // it even after a slot opens. Resume admission at the next activity.
      this.#toolCapacityLost = this.#toolTrackingPartial = true;
    } else {
      this.#activeTools.set(safeId, { startedAt: now, tool: statsName(name) });
    }
  }

  /**
   * `durationMs` is the execution time Pi measured, which leaves out argument
   * validation and the permission gate. A call without one adds no time and
   * marks its row partial.
   */
  toolEnd(id: string, isError: boolean, durationMs?: number): void {
    const safeId = identifier(id);
    if (!safeId) return;
    const active = this.#activeTools.get(safeId);
    if (!active) return;
    this.#touch();
    if ("ambiguous" in active) {
      if (--active.ambiguous === 0) this.#activeTools.delete(safeId);
      return;
    }
    this.#activeTools.delete(safeId);
    this.#finishTool(active, isError === true, finiteNonNegative(durationMs));
  }

  /** Refuse a new overlay after overflow, but count wait time only for
   * dialogs we can observe, not for the rest of the session. */
  get approvalTrackingLost(): boolean {
    return this.#approvalTrackingLost;
  }

  restoreApprovals({ ids, saturated }: ApprovalSnapshot): void {
    if (saturated) this.#partial = this.#approvalTrackingLost = true;
    for (const id of ids) this.approvalStart(id);
  }

  approvalStart(id: string): void {
    const safeId = identifier(id);
    if (!safeId) {
      this.#partial = true;
      return;
    }
    if (this.#pendingApprovals.has(safeId)) return;
    if (this.#pendingApprovals.size >= MAX_OPEN_APPROVALS) {
      this.#partial = this.#approvalTrackingLost = true;
      return;
    }
    const now = this.#touch();
    if (this.#pendingApprovals.size === 0) this.#approvalStartedAt = now;
    this.#pendingApprovals.add(safeId);
  }

  approvalEnd(id: string): void {
    const safeId = identifier(id);
    if (!safeId || !this.#pendingApprovals.has(safeId)) return;
    const now = this.#touch();
    this.#pendingApprovals.delete(safeId);
    if (this.#pendingApprovals.size === 0) this.#closeApprovalInterval(now);
  }

  /** No response means another request or settlement cut this one short. */
  #finishRequest(now: number, response?: Record<string, unknown>): void {
    const active = this.#request;
    if (!active) return;
    this.#request = undefined;
    const duration = this.#duration(active.startedAt, now);
    this.#llmMs = addBounded(this.#llmMs, duration);

    let provider = active.provider;
    let model = active.model;
    let stopReason: unknown;
    let errorMessage: string | undefined;
    let outputTokens: number | undefined;
    let reportedOutput: unknown;
    let cost: number | undefined;
    let malformed = false;
    if (response) {
      try {
        provider = statsName(response.provider, provider);
        model = statsName(response.responseModel ?? response.model, model);
        stopReason = response.stopReason;
        if (stopReason === "error")
          errorMessage = label(response.errorMessage, "", MAX_ERROR_LENGTH) || undefined;
        const usage = record(response.usage);
        reportedOutput = usage?.output;
        outputTokens = finiteNonNegative(reportedOutput);
        cost = finiteNonNegative(record(usage?.cost)?.total);
      } catch {
        malformed = true;
      }
    }

    const isError = stopReason === "error";
    const aborted = stopReason === "aborted";
    const missingUsage = outputTokens === undefined || cost === undefined;
    const partial = !response || malformed || aborted || isError || missingUsage;
    const { value: aggregate, overflow } = modelAggregate(this.#rows.models, provider, model);
    aggregate.requests = addBounded(aggregate.requests, 1);
    aggregate.errors = addBounded(aggregate.errors, isError ? 1 : 0);
    aggregate.llmMs = addBounded(aggregate.llmMs, duration);
    aggregate.partial ||= partial;

    this.#lastTps = undefined;
    if (outputTokens !== undefined) {
      aggregate.outputTokens = addBounded(aggregate.outputTokens ?? 0, outputTokens);
      if (duration > 0) {
        aggregate.timedOutputTokens = addBounded(aggregate.timedOutputTokens, outputTokens);
        aggregate.timedOutputMs = addBounded(aggregate.timedOutputMs, duration);
        aggregate.tpsSamples = addBounded(aggregate.tpsSamples, 1);
        this.#lastTps = outputTokens / (duration / 1_000);
      }
    }
    if (cost !== undefined) aggregate.cost = addBounded(aggregate.cost ?? 0, cost);

    if (active.firstOutputAt !== undefined) {
      const ttft = this.#duration(active.startedAt, active.firstOutputAt);
      aggregate.ttftTotalMs = addBounded(aggregate.ttftTotalMs, ttft);
      aggregate.ttftSamples = addBounded(aggregate.ttftSamples, 1);
      this.#lastTtftMs = ttft;
    } else {
      this.#lastTtftMs = undefined;
    }
    this.#lastTextMs =
      active.firstTextAt === undefined
        ? undefined
        : this.#duration(active.startedAt, active.firstTextAt);

    this.#runStop = stopReason;
    this.#lastResponseSucceeded =
      typeof stopReason === "string" && SUCCESSFUL_STOPS.has(stopReason);
    // A later success, e.g. the SDK's auto-retry of this very request, clears it.
    if (this.#lastResponseSucceeded) this.#recover();
    if (isError) this.#latch(now, provider.text, model.text, errorMessage);
    if (partial || overflow) this.#partial = true;

    // Publish only after all panel counters/health have settled, using this very
    // timing boundary. Cost completeness and panel overflow do not decide TPS.
    if (
      this.#onSuccessfulRequest &&
      active.requested &&
      active.clockReliable &&
      response &&
      !malformed &&
      this.#lastResponseSucceeded &&
      typeof reportedOutput === "number" &&
      Number.isFinite(reportedOutput) &&
      reportedOutput > 0 &&
      duration > 0
    ) {
      try {
        const requested = active.requested;
        if (
          response.provider === requested.provider &&
          response.model === requested.model &&
          response.api === requested.api &&
          response.thinkingLevel === requested.thinkingLevel
        ) {
          this.#onSuccessfulRequest({
            ...requested,
            outputTokens: reportedOutput,
            elapsedMs: duration,
          });
        }
      } catch {
        // A reuse observer (or malformed metadata) never changes panel behavior.
      }
    }
  }

  #finishTool(active: ActiveTool, isError: boolean, executionMs: number | undefined): void {
    // Time since toolStart includes the permission gate, so it never stands
    // in for an unknown execution time, such as a call cut short at settlement.
    const unknown = executionMs === undefined;
    const { value: aggregate, overflow } = toolAggregate(this.#rows.tools, active.tool);
    aggregate.calls = addBounded(aggregate.calls, 1);
    aggregate.errors = addBounded(aggregate.errors, isError ? 1 : 0);
    if (!unknown) {
      aggregate.timedCalls = addBounded(aggregate.timedCalls, 1);
      aggregate.totalMs = addBounded(aggregate.totalMs, executionMs);
      aggregate.maxMs = Math.max(aggregate.maxMs, executionMs);
      this.#toolMs = addBounded(this.#toolMs, executionMs);
    }
    aggregate.partial ||= unknown;
    // Nonzero shell exits, denied permissions and fixable builds are tool
    // outcomes, not provider/Run failures. Retain their counts without red health.
    if (unknown || overflow) this.#partial = true;
  }

  #closeApprovalInterval(now: number): void {
    if (this.#approvalStartedAt === undefined) return;
    this.#approvalMs = addBounded(this.#approvalMs, this.#duration(this.#approvalStartedAt, now));
    this.#approvalStartedAt = undefined;
  }

  /** Attached sources project their shared rows once, after every connection
   * has added its own unfinished request to the same snapshot copy. */
  snapshot(sourceModels?: Map<string, ModelAggregate>): SessionStatsSnapshot {
    const now = this.#now();
    const elapsedMs = this.#duration(this.#openedAt, now);
    const liveBusyMs =
      this.#activityStartedAt === undefined ? 0 : this.#duration(this.#activityStartedAt, now);
    const busyMs = Math.min(elapsedMs, addBounded(this.#busyMs, liveBusyMs));
    let llmMs = this.#llmMs;
    let modelValues = this.#rows.models;
    if (this.#request) {
      const duration = this.#duration(this.#request.startedAt, now);
      llmMs = addBounded(llmMs, duration);
      modelValues = sourceModels ?? copyAggregates(modelValues);
      const { value: aggregate } = modelAggregate(
        modelValues,
        this.#request.provider,
        this.#request.model,
      );
      aggregate.requests = addBounded(aggregate.requests, 1);
      aggregate.llmMs = addBounded(aggregate.llmMs, duration);
      aggregate.partial = true;
    }

    // Running calls stay out of the execution totals: their time so far
    // includes the permission gate. The longest one is reported on its own.
    let activeTools = 0;
    let longestActiveToolMs = 0;
    let ageKnown = !this.#toolCapacityLost;
    for (const active of this.#activeTools.values()) {
      if ("ambiguous" in active) {
        activeTools = addBounded(activeTools, active.ambiguous);
        ageKnown = false;
      } else {
        activeTools = addBounded(activeTools, 1);
        longestActiveToolMs = Math.max(longestActiveToolMs, this.#duration(active.startedAt, now));
      }
    }

    const approvalMs =
      this.#approvalStartedAt === undefined
        ? this.#approvalMs
        : addBounded(this.#approvalMs, this.#duration(this.#approvalStartedAt, now));
    const models = sourceModels ? [] : projectModelRows(modelValues);
    const tools = sourceModels
      ? []
      : Array.from(this.#rows.tools.values(), (value) => ({ ...value }));

    return {
      elapsedMs,
      busyMs,
      ...(this.#busyPartial ? { busyPartial: true } : {}),
      idleMs: Math.max(0, elapsedMs - busyMs),
      llmMs,
      toolMs: this.#toolMs,
      ...(this.#toolTrackingPartial ? { toolTrackingPartial: true } : {}),
      approvalMs,
      activeRequests: this.#request ? 1 : 0,
      activeTools,
      ...(ageKnown && activeTools > 0 ? { longestActiveToolMs } : {}),
      pendingApprovals: this.#pendingApprovals.size,
      health: this.health,
      observedActivity: this.#hasActivityEvidence,
      ...(this.#lastEventAt === undefined
        ? {}
        : { lastActivityMs: this.#duration(this.#lastEventAt, now) }),
      ...(this.#lastTtftMs === undefined ? {} : { lastTtftMs: this.#lastTtftMs }),
      ...(this.#lastTextMs === undefined ? {} : { lastTextMs: this.#lastTextMs }),
      ...(this.#lastTps === undefined ? {} : { lastTps: this.#lastTps }),
      ...observationStatus(
        this.#partial || this.#busyPartial || this.#toolTrackingPartial || !!this.#request,
        activeTools,
      ),
      models,
      tools,
      recentErrors: this.#recentErrors.map(({ at, ...error }) => ({
        ageMs: this.#duration(at, now),
        ...error,
      })),
    };
  }
}

/**
 * Bind foreground-only observations. Every callback is fail-open: malformed
 * telemetry or a throwing redraw callback must never block a provider request,
 * tool, approval prompt, or lifecycle transition. Notify only health transitions;
 * the owner refreshes numeric metrics on its timer and when the view renders.
 */
export function bindStatsEvents(
  pi: ExtensionAPI,
  getStats: () => SessionStats | undefined,
  changed: () => void,
  options: {
    sessionId: () => string | undefined;
    onSuccessfulSettlement?: () => void;
  },
): () => void {
  const unsubscribers: Array<() => void> = [];
  let disposed = false;

  const observe = (operation: (stats: SessionStats) => void): void => {
    if (disposed) return;
    try {
      const stats = getStats();
      if (!stats) return;
      const before = stats.health;
      operation(stats);
      if (stats.health !== before) changed();
    } catch {
      // Telemetry must never become lifecycle authority.
    }
  };

  const register = (subscribe: () => unknown): void => {
    try {
      const unsubscribe = subscribe();
      if (typeof unsubscribe === "function") unsubscribers.push(unsubscribe as () => void);
    } catch {
      // A missing optional channel must not prevent the remaining observations.
    }
  };

  register(() => pi.on("agent_start", () => observe((stats) => stats.startActivity())));
  register(() =>
    pi.on("agent_settled", (event) =>
      observe((stats) => {
        // Pi can report an abort after the final assistant message. Only an
        // explicit non-aborted settlement qualifies for visual recovery.
        stats.settleActivity(event?.aborted !== false);
        if (stats.lastRunSucceeded) options.onSuccessfulSettlement?.();
      }),
    ),
  );
  // turn_start is the foreground SDK attempt boundary. before_provider_request
  // is deliberately not observed: cache warming reuses onPayload and can emit it
  // concurrently with a foreground turn, without a request id to correlate it.
  register(() =>
    pi.on("turn_start", (_event, ctx) =>
      observe((stats) => {
        const model = ctx.model;
        stats.requestStart(model?.id ?? UNKNOWN, model?.provider, {
          // Pi types the model's API as any; record only a string.
          api: typeof model?.api === "string" ? model.api : undefined,
          thinkingLevel: ctx.thinkingLevel,
        });
      }),
    ),
  );
  register(() =>
    pi.on("message_update", (event) =>
      observe((stats) => {
        const update = event.assistantMessageEvent;
        if (
          update.type === "text_delta" ||
          update.type === "thinking_delta" ||
          update.type === "toolcall_delta"
        ) {
          stats.delta(update.type, update.delta);
        }
      }),
    ),
  );
  register(() =>
    pi.on("message_end", (event) => observe((stats) => stats.messageEnd(event.message))),
  );
  register(() =>
    pi.on("tool_execution_start", (event) =>
      observe((stats) => {
        stats.toolStart(event.toolCallId, event.toolName);
      }),
    ),
  );
  // A blocked or otherwise unexecuted call counts, but supplies no timing sample.
  register(() =>
    pi.on("tool_execution_end", (event) =>
      observe((stats) => {
        stats.toolEnd(event.toolCallId, event.isError, event.durationMs);
      }),
    ),
  );
  // Open synchronously updates wait state. Only a close for the original UI
  // ID ends its wait.
  register(() =>
    observeApprovalUi(pi.events, options.sessionId, (phase, requestId) => {
      observe((stats) => {
        if (phase === "open") stats.approvalStart(requestId);
        else stats.approvalEnd(requestId);
      });
    }),
  );

  return () => {
    if (disposed) return;
    disposed = true;
    for (const unsubscribe of unsubscribers.splice(0).reverse()) {
      try {
        unsubscribe();
      } catch {
        // Idempotent fail-open teardown.
      }
    }
  };
}
