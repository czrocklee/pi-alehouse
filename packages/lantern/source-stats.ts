import type { SourceStatsMessage, SourceStatsSink } from "../../src/shared/stats-protocol.mjs";
import {
  hasObservationGaps,
  identifier,
  label,
  MAX_ERROR_LENGTH,
  MAX_RECENT_ERRORS,
  observationStatus,
  selectRecentErrors,
  SessionStats,
  type ActivityStats,
  type SessionErrorStats,
  type SessionHealth,
  type SessionStatsSnapshot,
} from "./session-stats.ts";
import {
  addBounded,
  copyAggregates,
  finiteNonNegative,
  projectModelRows,
  SettledRows,
} from "./stats-model-projection.ts";

export interface SourceStatsSnapshot extends ActivityStats {
  /** Connections opened during this window, including ones that have since closed. */
  connections: number;
  /** Connections still supplying observations, including idle ones. */
  attached: number;
  /** Connections with a reported beginRun and no corresponding endRun yet. */
  activeRuns: number;
  /** Sum of observed busy intervals, even when two sources are busy at the same time. */
  busyMs: number;
  /** Newest first, including observations from closed connections. */
  recentErrors: SourceErrorStats[];
  /** Active source warnings beyond the bounded table. */
  hiddenActiveWarnings?: number;
}

export interface SourceErrorStats extends SessionErrorStats {
  sourceId: string;
}

type SourceFailure = Omit<SourceErrorStats, "ageMs"> & { at: number };

interface SourceConnection {
  readonly id: string;
  readonly stats: SessionStats;
  readonly sink: SourceStatsSink;
  running: boolean;
  /** Pin the latest unresolved failure even if newer history fills the ring. */
  failure?: SourceFailure;
  partial: boolean;
  disposed: boolean;
}

interface SourceTotals {
  busyMs: number;
  observedActivity: boolean;
  busyPartial: boolean;
  toolTrackingPartial: boolean;
  partial: boolean;
}

const MAX_ATTACHED = 32;

const amount = (value: unknown): number => finiteNonNegative(value) ?? 0;

function foldSnapshot(
  target: SourceTotals,
  snapshot: SessionStatsSnapshot,
  recordPartial: boolean,
): void {
  target.busyMs = addBounded(target.busyMs, amount(snapshot.busyMs));
  target.observedActivity ||= snapshot.observedActivity;
  target.busyPartial ||= snapshot.busyPartial === true;
  target.toolTrackingPartial ||= snapshot.toolTrackingPartial === true;
  // Live tools are counted separately across connections, never archived as missing data.
  target.partial ||= recordPartial || hasObservationGaps(snapshot);
}

/**
 * Connections share bounded rows in settlement order. Only connection-local
 * timings and status need folding on disconnect, so no model changes buckets.
 */
export class SourceStats {
  readonly #clock: () => number;
  readonly #changed: () => void;
  readonly #attached = new Map<string, SourceConnection>();
  readonly #rows = new SettledRows();
  readonly #archived: SourceTotals = {
    busyMs: 0,
    observedActivity: false,
    busyPartial: false,
    toolTrackingPartial: false,
    partial: false,
  };
  #connections = 0;
  #disposed = false;
  #notifiedHealth: SessionHealth = "unknown";
  /** After disconnect, retain recent failures only as cleared observations. */
  readonly #recentErrors: SourceFailure[] = [];

  constructor(now: () => number = () => performance.now(), changed: () => void = () => {}) {
    this.#clock = now;
    this.#changed = changed;
  }

  /** Scan open connections only; never collect model/tool snapshots for this signal. */
  get health(): SessionHealth {
    let running = false;
    for (const record of this.#attached.values()) {
      if (record.failure) return "error";
      running ||= record.running;
    }
    return running ? "busy" : this.#connections > 0 ? "idle" : "unknown";
  }

  attach(
    sourceId: string,
    offer?: (sink: SourceStatsSink) => boolean,
  ): SourceStatsSink | undefined {
    // IDs need only distinguish open connections within this session. After
    // disconnect the same source ID can open a fresh connection.
    if (this.#disposed) return undefined;
    if (!identifier(sourceId)) {
      this.#markPartial();
      return undefined;
    }
    const existing = this.#attached.get(sourceId);
    if (existing) return !offer || offer(existing.sink) ? existing.sink : undefined;

    if (this.#attached.size >= MAX_ATTACHED) {
      this.#markPartial();
      return undefined;
    }

    try {
      let record: SourceConnection;
      const sink: SourceStatsSink = {
        beginRun: () => this.#beginRun(record),
        startActivity: () => this.#observe(record, (stats) => stats.startActivity()),
        settleActivity: () => this.#observe(record, (stats) => stats.settleActivity()),
        requestStart: (model, provider) =>
          this.#observe(record, (stats) => stats.requestStart(model, provider)),
        delta: (kind) => this.#observe(record, (stats) => stats.delta(kind, "observed")),
        messageEnd: (message) => this.#messageEnd(record, message),
        toolStart: (id, name) => this.#observe(record, (stats) => stats.toolStart(id, name)),
        toolEnd: (id, isError, durationMs) =>
          this.#observe(record, (stats) => stats.toolEnd(id, isError, durationMs)),
        endRun: (kind) => this.#endRun(record, kind),
        dispose: () => this.#retire(record, true),
      };
      record = {
        id: sourceId,
        stats: new SessionStats(this.#clock, undefined, this.#rows),
        sink,
        running: false,
        partial: false,
        disposed: true,
      };
      // A refused handoff isn't a connection. Publish the sink before notifying
      // a UI that may synchronously attach again or end the observation window.
      if ((offer && !offer(sink)) || this.#disposed) return undefined;
      record.disposed = false;
      this.#attached.set(sourceId, record);
      this.#connections = addBounded(this.#connections, 1);
      this.#notify();
      return sink;
    } catch {
      this.#markPartial();
      return undefined;
    }
  }

  snapshot(): SourceStatsSnapshot {
    try {
      return this.#snapshot();
    } catch {
      // Keep connection state, but discard the entire failed fold of live timings.
      return this.#snapshot({
        ...this.#archived,
        busyPartial: true,
        toolTrackingPartial: true,
        partial: true,
      });
    }
  }

  /**
   * Dim idle sources' indicators after a non-aborted main-session answer. Their
   * error rows remain; the color does not say who received a report.
   */
  clearSettledFailures(): void {
    if (this.#disposed) return;
    for (const record of this.#attached.values()) if (!record.running) this.#clear(record);
    this.#notify();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    for (const record of [...this.#attached.values()]) this.#retire(record, false);
    this.#notify();
  }

  #beginRun(record: SourceConnection): void {
    if (this.#disposed || record.disposed || record.running) return;
    record.running = true;
    // Failure is a latest-outcome indicator; cumulative error counters stay.
    this.#clear(record);
    this.#notify();
  }

  #clear(record: SourceConnection): void {
    record.failure = undefined;
    for (const error of this.#recentErrors) if (error.sourceId === record.id) error.cleared = true;
  }

  #recordError(
    record: SourceConnection,
    error: { provider?: string; model?: string; message?: string },
  ): void {
    record.failure = { at: this.#now(), sourceId: record.id, ...error, cleared: false };
    this.#recentErrors.unshift(record.failure);
    this.#recentErrors.length = Math.min(this.#recentErrors.length, MAX_RECENT_ERRORS);
  }

  #now(): number {
    try {
      return finiteNonNegative(this.#clock()) ?? 0;
    } catch {
      return 0;
    }
  }

  #publicErrors(): Pick<SourceStatsSnapshot, "recentErrors" | "hiddenActiveWarnings"> {
    const now = this.#now();
    const errors = new Set(this.#recentErrors);
    for (const record of this.#attached.values()) {
      if (record.failure) errors.add(record.failure);
    }
    return selectRecentErrors(
      Array.from(errors, ({ at, ...error }) => ({ ageMs: Math.max(0, now - at), ...error })),
    );
  }

  #observe(record: SourceConnection, operation: (stats: SessionStats) => void): void {
    if (this.#disposed || record.disposed || !record.running) return;
    try {
      operation(record.stats);
    } catch {
      record.partial = true;
    }
    this.#notify();
  }

  #messageEnd(record: SourceConnection, message: SourceStatsMessage): void {
    this.#observe(record, (stats) => {
      const request = stats.requestIdentity;
      stats.messageEnd(message);
      if (message?.stopReason === "error") {
        const provider = label(message.provider, "") || request?.provider;
        const model = label(message.responseModel ?? message.model, "") || request?.model;
        const text = label(message.errorMessage, "", MAX_ERROR_LENGTH);
        this.#recordError(record, {
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
          ...(text ? { message: text } : {}),
        });
      } else if (stats.lastResponseSucceeded) {
        // A later successful response clears this source's warning.
        this.#clear(record);
      }
    });
  }

  #endRun(record: SourceConnection, kind: "success" | "error" | "aborted"): void {
    if (this.#disposed || record.disposed || !record.running) return;
    try {
      if (kind !== "success") record.partial = true;
      // The source can report failure without a corresponding SDK error sample.
      if (kind === "error" && !record.failure)
        this.#recordError(record, { message: "Run failed without a provider error" });
      if (kind === "success") this.#clear(record);
      // The producer's Run outcome is separate from the SDK's activity settlement.
      record.stats.retireActivity();
    } catch {
      record.partial = true;
    }
    record.running = false;
    this.#notify();
  }

  #retire(record: SourceConnection, notify: boolean): void {
    if (record.disposed) return;
    record.disposed = true;
    if (record.running) {
      record.running = false;
      record.partial = true;
      try {
        record.stats.retireActivity();
      } catch {
        // Already partial. Still detach and archive the observations we have.
      }
    }
    this.#attached.delete(record.id);
    // Retired errors are counters and history, not sticky health.
    this.#clear(record);
    try {
      foldSnapshot(this.#archived, record.stats.snapshot(new Map()), record.partial);
    } catch {
      this.#archived.busyPartial =
        this.#archived.toolTrackingPartial =
        this.#archived.partial =
          true;
    }
    if (notify) this.#notify();
  }

  #snapshot(fallback?: SourceTotals): SourceStatsSnapshot {
    const totals = fallback ?? { ...this.#archived };
    const models =
      fallback || !this.#attached.size ? this.#rows.models : copyAggregates(this.#rows.models);
    let activeRequests = 0;
    let activeTools = 0;
    let longestActiveToolMs: number | undefined;
    let unknownToolAge = false;
    let running = 0;

    for (const record of this.#attached.values()) {
      if (!fallback) {
        const snapshot = record.stats.snapshot(models);
        foldSnapshot(totals, snapshot, record.partial);
        activeRequests = addBounded(activeRequests, amount(snapshot.activeRequests));
        activeTools = addBounded(activeTools, amount(snapshot.activeTools));
        const longest = finiteNonNegative(snapshot.longestActiveToolMs);
        if (longest !== undefined)
          longestActiveToolMs = Math.max(longestActiveToolMs ?? 0, longest);
        else if (snapshot.activeTools > 0) unknownToolAge = true;
      }
      if (record.running) running++;
    }

    // Settled rows survive a failed live fold or disconnect. Sum the same rows
    // we display so lost connection timings cannot erase their durations.
    const modelRows = projectModelRows(models);
    const tools = Array.from(this.#rows.tools.values(), (value) => ({ ...value }));
    return {
      connections: this.#connections,
      attached: this.#attached.size,
      activeRuns: running,
      busyMs: totals.busyMs,
      observedActivity: totals.observedActivity,
      ...(totals.busyPartial ? { busyPartial: true } : {}),
      llmMs: modelRows.reduce((sum, row) => addBounded(sum, row.llmMs), 0),
      toolMs: tools.reduce((sum, row) => addBounded(sum, row.totalMs), 0),
      ...(totals.toolTrackingPartial ? { toolTrackingPartial: true } : {}),
      activeRequests,
      activeTools,
      ...(unknownToolAge || longestActiveToolMs === undefined ? {} : { longestActiveToolMs }),
      health: this.health,
      ...observationStatus(totals.partial, activeTools),
      models: modelRows,
      tools,
      ...this.#publicErrors(),
    };
  }

  #markPartial(): void {
    this.#archived.partial = true;
    this.#notify();
  }

  #notify(): void {
    // Stream deltas can be extremely frequent. The dashboard already refreshes
    // numeric metrics on its timer, so request an immediate paint only for the
    // cheap status signal that is visible outside the details view.
    const health = this.health;
    if (health === this.#notifiedHealth) return;
    this.#notifiedHealth = health;
    try {
      this.#changed();
    } catch {
      // A broken display must not interrupt the source.
    }
  }
}
