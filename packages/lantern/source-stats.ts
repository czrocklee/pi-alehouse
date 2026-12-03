import type { SourceStatsMessage, SourceStatsSink } from "../../src/shared/stats-protocol.mjs";
import {
  label,
  MAX_ERROR_LENGTH,
  MAX_RECENT_ERRORS,
  SessionStats,
  type SessionErrorStats,
  type SessionHealth,
  type SessionStatsSnapshot,
} from "./session-stats.ts";
import {
  addBounded,
  finiteNonNegative,
  MAX_NUMBER,
  modelAggregate,
  projectModelRows,
  toolAggregate,
  type ModelAggregate,
  type SessionModelStats,
  type SessionToolStats,
} from "./stats-model-projection.ts";

export interface SourceStatsSnapshot {
  /** Connections opened during this window, including ones that have since closed. */
  connections: number;
  /** Connections still supplying observations, including idle ones. */
  attached: number;
  /** Connections with a reported beginRun and no corresponding endRun yet. */
  activeRuns: number;
  /** Sum of observed busy intervals, even when two sources are busy at the same time. */
  busyMs: number;
  /** At least one source reported an SDK activity start in this window. */
  observedActivity: boolean;
  /** At least one busy interval is incomplete; the sum is only a lower bound. */
  busyPartial?: true;
  llmMs: number;
  /** Sum of reported tool execution times; running calls are not included. */
  toolMs: number;
  /** At least one tool start or timing snapshot is missing from the rows. */
  toolTrackingPartial?: true;
  activeRequests: number;
  activeTools: number;
  /** Age of the longest-running tool call across sources, permission gate included. Absent when none runs. */
  longestActiveToolMs?: number;
  health: SessionHealth;
  partial: boolean;
  models: SessionModelStats[];
  tools: SessionToolStats[];
  /** Newest first, including observations from closed connections. */
  recentErrors: SourceErrorStats[];
}

export interface SourceErrorStats extends SessionErrorStats {
  sourceId: string;
}

interface SourceConnection {
  readonly id: string;
  readonly stats: SessionStats;
  readonly sink: SourceStatsSink;
  running: boolean;
  failed: boolean;
  partial: boolean;
  disposed: boolean;
}

interface SourceTotals {
  busyMs: number;
  observedActivity: boolean;
  busyPartial: boolean;
  llmMs: number;
  toolMs: number;
  toolTrackingPartial: boolean;
  partial: boolean;
  models: Map<string, ModelAggregate>;
  tools: Map<string, SessionToolStats>;
}

const MAX_ATTACHED = 32;
const MAX_ID_LENGTH = 512;

const amount = (value: unknown): number => finiteNonNegative(value) ?? 0;
const multiplyBounded = (left: number, right: number): number => Math.min(MAX_NUMBER, left * right);

function validSourceId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_ID_LENGTH;
}

function mergeModel(values: Map<string, ModelAggregate>, source: SessionModelStats): boolean {
  const { value, overflow } = modelAggregate(values, source.provider, source.model);
  value.requests = addBounded(value.requests, amount(source.requests));
  value.errors = addBounded(value.errors, amount(source.errors));
  value.llmMs = addBounded(value.llmMs, amount(source.llmMs));
  value.ttftSamples = addBounded(value.ttftSamples, amount(source.ttftSamples));
  if (source.ttftMs !== undefined && source.ttftSamples > 0) {
    value.ttftTotalMs = addBounded(
      value.ttftTotalMs,
      multiplyBounded(amount(source.ttftMs), amount(source.ttftSamples)),
    );
  } else if (source.ttftSamples > 0) {
    value.partial = true;
  }
  value.tpsTokens = addBounded(value.tpsTokens, amount(source.timedOutputTokens));
  value.tpsMs = addBounded(value.tpsMs, amount(source.timedOutputMs));
  if (source.outputTokens !== undefined) {
    value.outputTokens = addBounded(value.outputTokens ?? 0, amount(source.outputTokens));
  }
  if (source.cost !== undefined) value.cost = addBounded(value.cost ?? 0, amount(source.cost));
  value.partial ||= source.partial || overflow;
  return overflow;
}

function mergeTool(values: Map<string, SessionToolStats>, source: SessionToolStats): boolean {
  const { value, overflow } = toolAggregate(values, source.tool);
  value.calls = addBounded(value.calls, amount(source.calls));
  value.errors = addBounded(value.errors, amount(source.errors));
  value.timedCalls = addBounded(value.timedCalls, amount(source.timedCalls));
  value.totalMs = addBounded(value.totalMs, amount(source.totalMs));
  value.maxMs = Math.max(value.maxMs, amount(source.maxMs));
  value.partial ||= source.partial || overflow;
  return overflow;
}

function foldSnapshot(
  target: SourceTotals,
  snapshot: SessionStatsSnapshot,
  recordPartial: boolean,
): void {
  target.busyMs = addBounded(target.busyMs, amount(snapshot.busyMs));
  target.observedActivity ||= snapshot.observedActivity;
  target.busyPartial ||= snapshot.busyPartial === true;
  target.llmMs = addBounded(target.llmMs, amount(snapshot.llmMs));
  target.toolMs = addBounded(target.toolMs, amount(snapshot.toolMs));
  target.toolTrackingPartial ||= snapshot.toolTrackingPartial === true;
  target.partial ||= recordPartial || snapshot.partial;
  for (const model of snapshot.models) if (mergeModel(target.models, model)) target.partial = true;
  for (const tool of snapshot.tools) if (mergeTool(target.tools, tool)) target.partial = true;
}

/**
 * Each open connection gets a SessionStats collector. On disconnect, fold its
 * totals into bounded aggregates; no list of previously connected IDs is needed.
 */
export class SourceStats {
  readonly #clock: () => number;
  readonly #changed: () => void;
  readonly #attached = new Map<string, SourceConnection>();
  readonly #archived: SourceTotals = {
    busyMs: 0,
    observedActivity: false,
    busyPartial: false,
    llmMs: 0,
    toolMs: 0,
    toolTrackingPartial: false,
    partial: false,
    models: new Map(),
    tools: new Map(),
  };
  #connections = 0;
  #disposed = false;
  #notifiedHealth: SessionHealth = "unknown";
  /** After disconnect, retain recent failures only as cleared observations. */
  readonly #recentErrors: {
    at: number;
    sourceId: string;
    provider?: string;
    model?: string;
    message?: string;
    cleared: boolean;
  }[] = [];

  constructor(now: () => number = () => performance.now(), changed: () => void = () => {}) {
    this.#clock = now;
    this.#changed = changed;
  }

  /** Scan open connections only; never collect model/tool snapshots for this signal. */
  get health(): SessionHealth {
    let running = false;
    for (const record of this.#attached.values()) {
      if (record.failed) return "error";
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
    if (!validSourceId(sourceId)) {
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
        toolEnd: (id, isError, durationMs) => this.#toolEnd(record, id, isError, durationMs),
        endRun: (kind) => this.#endRun(record, kind),
        dispose: () => this.#retire(record, true),
      };
      record = {
        id: sourceId,
        stats: new SessionStats(this.#clock),
        sink,
        running: false,
        failed: false,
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
      return {
        connections: this.#connections,
        attached: this.#attached.size,
        activeRuns: [...this.#attached.values()].filter((record) => record.running).length,
        busyMs: this.#archived.busyMs,
        observedActivity: this.#archived.observedActivity,
        busyPartial: true,
        llmMs: this.#archived.llmMs,
        toolMs: this.#archived.toolMs,
        toolTrackingPartial: true,
        activeRequests: 0,
        activeTools: 0,
        health: this.health,
        partial: true,
        models: projectModelRows(this.#archived.models),
        tools: Array.from(this.#archived.tools.values(), (value) => ({ ...value })),
        recentErrors: this.#publicErrors(),
      };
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
    record.failed = false;
    for (const error of this.#recentErrors) if (error.sourceId === record.id) error.cleared = true;
  }

  #recordError(
    record: SourceConnection,
    error: { provider?: string; model?: string; message?: string },
  ): void {
    record.failed = true;
    this.#recentErrors.unshift({ at: this.#now(), sourceId: record.id, ...error, cleared: false });
    this.#recentErrors.length = Math.min(this.#recentErrors.length, MAX_RECENT_ERRORS);
  }

  #now(): number {
    try {
      return finiteNonNegative(this.#clock()) ?? 0;
    } catch {
      return 0;
    }
  }

  #publicErrors(): SourceErrorStats[] {
    const now = this.#now();
    return this.#recentErrors.map(({ at, ...error }) => ({
      ageMs: Math.max(0, now - at),
      ...error,
    }));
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
    if (this.#disposed || record.disposed || !record.running) return;
    try {
      record.stats.messageEnd(message);
      if (message?.stopReason === "error") {
        const provider = label(message.provider, "");
        const model = label(message.responseModel ?? message.model, "");
        const text = label(message.errorMessage, "", MAX_ERROR_LENGTH);
        this.#recordError(record, {
          ...(provider ? { provider } : {}),
          ...(model ? { model } : {}),
          ...(text ? { message: text } : {}),
        });
      } else if (record.stats.lastResponseSucceeded) {
        // A later successful response clears this source's warning.
        this.#clear(record);
      }
    } catch {
      record.partial = true;
    }
    this.#notify();
  }

  #toolEnd(record: SourceConnection, id: string, isError: boolean, durationMs?: number): void {
    if (this.#disposed || record.disposed || !record.running) return;
    try {
      // Recoverable tool errors belong in counters, not a sticky Run failure.
      record.stats.toolEnd(id, isError, durationMs);
    } catch {
      record.partial = true;
    }
    this.#notify();
  }

  #endRun(record: SourceConnection, kind: "success" | "error" | "aborted"): void {
    if (this.#disposed || record.disposed || !record.running) return;
    try {
      if (kind !== "success") record.partial = true;
      // The source can report failure without a corresponding SDK error sample.
      if (kind === "error" && !record.failed)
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
        record.partial = true;
      }
    }
    this.#attached.delete(record.id);
    // Retired errors are counters and history, not sticky health.
    this.#clear(record);
    try {
      foldSnapshot(this.#archived, record.stats.snapshot(), record.partial);
    } catch {
      this.#archived.busyPartial =
        this.#archived.toolTrackingPartial =
        this.#archived.partial =
          true;
    }
    if (notify) this.#notify();
  }

  #snapshot(): SourceStatsSnapshot {
    const idle = this.#attached.size === 0;
    const totals: SourceTotals = idle
      ? this.#archived
      : {
          ...this.#archived,
          models: new Map(Array.from(this.#archived.models, ([key, value]) => [key, { ...value }])),
          tools: new Map(Array.from(this.#archived.tools, ([key, value]) => [key, { ...value }])),
        };
    let activeRequests = 0;
    let activeTools = 0;
    let longestActiveToolMs: number | undefined;
    let running = 0;

    for (const record of this.#attached.values()) {
      const snapshot = record.stats.snapshot();
      foldSnapshot(totals, snapshot, record.partial);
      activeRequests = addBounded(activeRequests, amount(snapshot.activeRequests));
      activeTools = addBounded(activeTools, amount(snapshot.activeTools));
      const longest = finiteNonNegative(snapshot.longestActiveToolMs);
      if (longest !== undefined) longestActiveToolMs = Math.max(longestActiveToolMs ?? 0, longest);
      if (record.running) running++;
    }

    return {
      connections: this.#connections,
      attached: this.#attached.size,
      activeRuns: running,
      busyMs: totals.busyMs,
      observedActivity: totals.observedActivity,
      ...(totals.busyPartial ? { busyPartial: true } : {}),
      llmMs: totals.llmMs,
      toolMs: totals.toolMs,
      ...(totals.toolTrackingPartial ? { toolTrackingPartial: true } : {}),
      activeRequests,
      activeTools,
      ...(longestActiveToolMs === undefined ? {} : { longestActiveToolMs }),
      health: this.health,
      partial: totals.partial,
      models: projectModelRows(totals.models),
      tools: idle
        ? Array.from(totals.tools.values(), (value) => ({ ...value }))
        : Array.from(totals.tools.values()),
      recentErrors: this.#publicErrors(),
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
