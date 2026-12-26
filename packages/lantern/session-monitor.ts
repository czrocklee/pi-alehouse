import type {
  ContextUsage,
  ExtensionAPI,
  ExtensionContext,
  ExtensionEvent,
  ExtensionHandler,
  SessionBeforeCompactEvent,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { COMPACTION_FRAME_MS } from "./compaction-animation.ts";
import { hostReportsIdle } from "./compaction-host-idle.ts";
import {
  CompactionProgress,
  compactionModelKey,
  previousSummaryTokens,
  sharedCompactionHistory,
  type CompactionProgressSnapshot,
} from "./compaction-progress.ts";
import { COMPACTION_PROGRESS, readProgress, savedOutputTokens } from "./compaction-protocol.ts";
import {
  collectContextSnapshot,
  type ContextModelIdentity,
  type ContextSnapshot,
} from "./context-stats.ts";
import {
  presentationMemo,
  sessionSource,
  usageReader,
  type ContextSource,
  type SessionSource,
  type SessionUsage,
  type UsageSum,
} from "./session-usage.ts";

// Pi assigns this API id to virtual catalog entries. It is not a package export;
// any other API is a physical model, and a missing API is not treated as virtual.
const VIRTUAL_MODEL_API = "pi-virtual";
// A settled assistant turn. error/aborted are failures, pending/deferred are not
// a completed route, and a virtual API means routing itself failed.
const SETTLED_ROUTE_STOPS = new Set(["stop", "length", "toolUse"]);

type PhysicalRoute = { id: string; thinkingLevel?: string };

export interface FrameFields {
  cost: boolean;
  context: boolean;
  model: boolean;
}

export interface SessionFrame {
  totals: UsageSum | undefined;
  context: ContextUsage | undefined;
  route: PhysicalRoute | undefined;
  progress: CompactionProgressSnapshot | undefined;
  summaryModel?: string;
}

export interface SessionReader {
  dispose(): void;
  contextSnapshot(ctx: ExtensionContext): ContextSnapshot;
  reconcileIdleCompaction(ctx: ExtensionContext): boolean;
  usage(ctx: ExtensionContext): SessionUsage;
  frame(ctx: ExtensionContext, fields: FrameFields): SessionFrame;
  compactionPainted(ctx: ExtensionContext): void;
  progress(): CompactionProgressSnapshot | undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function activeBranch(ctx: ExtensionContext): readonly SessionEntry[] | undefined {
  const getBranch = ctx.sessionManager?.getBranch;
  if (typeof getBranch !== "function") return undefined;
  try {
    const branch = getBranch.call(ctx.sessionManager);
    return Array.isArray(branch) ? branch : undefined;
  } catch {
    return undefined;
  }
}

interface CompactionCycle {
  signal: AbortSignal;
  beforeLeaf: string | null | undefined;
  previousOutputTokens: number | undefined;
  hookSeen: boolean;
  seen: Set<string>;
  nativeModel: ExtensionContext["model"];
  attempt?: { id: string; target: ContextModelIdentity & { thinkingLevel: string } };
}

function summaryLabel(target: ContextModelIdentity, selected: ExtensionContext["model"]) {
  if (target.id !== selected?.id) return target.id;
  if (target.provider !== selected.provider) return `${target.provider}/${target.id}`;
}

/** The latest context edit on this branch wins. Null drops the target from the live route. */
function branchOmits(branch: readonly SessionEntry[], id: string): boolean {
  let omitted = false;
  for (const entry of branch) {
    if (entry.type === "context_edit" && entry.targetId === id)
      omitted = entry.replacement === null;
  }
  return omitted;
}

/** Only a settled physical response after this virtual selection, on the active
 * branch, is the current route. Failed/omitted calls never revive older routes. */
function physicalRoute(ctx: ExtensionContext): PhysicalRoute | undefined {
  const selected = ctx.model;
  if (!selected || selected.api !== VIRTUAL_MODEL_API) return undefined;
  const branch = activeBranch(ctx);
  if (!branch) return undefined;

  let boundary = -1;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index];
    if (!entry || entry.type !== "model_change") continue;
    if (entry.provider === selected.provider && entry.modelId === selected.id) boundary = index;
    break;
  }
  if (boundary < 0) return undefined;

  for (let index = branch.length - 1; index > boundary; index -= 1) {
    const entry = branch[index];
    if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
    const message = entry.message;
    if (branchOmits(branch, entry.id)) return undefined;
    if (
      message.api === VIRTUAL_MODEL_API ||
      !SETTLED_ROUTE_STOPS.has(message.stopReason) ||
      !message.model
    ) {
      return undefined;
    }
    return {
      id: message.model,
      ...(message.thinkingLevel ? { thinkingLevel: message.thinkingLevel } : {}),
    };
  }
  return undefined;
}

function contextUsage(ctx: ExtensionContext): ContextUsage {
  try {
    const usage = ctx.getContextUsage();
    if (usage) return { ...usage };
  } catch {
    /* A presentation failure must not affect the session. */
  }
  return { tokens: null, contextWindow: 0, percent: null };
}

/** Observe one host session. The host supplies repaint targets for general
 * changes, mounted Context surfaces, and visible compaction frames. */
export function createSessionReader(
  pi: ExtensionAPI,
  host: ExtensionContext,
  getRender: (target: "session" | "context" | "animation") => (() => void) | undefined,
): SessionReader {
  let disposed = false;
  const off: (() => void)[] = [];
  // Pi exposes one overload per event. This reader only observes events and never returns results.
  const subscribe = pi.on.bind(pi) as <K extends ExtensionEvent["type"]>(
    name: K,
    handler: ExtensionHandler<Extract<ExtensionEvent, { type: K }>>,
  ) => () => void;
  const on = <K extends ExtensionEvent["type"]>(
    name: K,
    observe: (event: Extract<ExtensionEvent, { type: K }>, ctx: ExtensionContext) => void,
  ): void => {
    const unsubscribe = subscribe(name, (event, ctx) => {
      if (!disposed) observe(event, ctx);
    });
    if (typeof unsubscribe === "function") off.push(unsubscribe);
  };

  const compaction = new CompactionProgress(undefined, sharedCompactionHistory());
  let compactionTimer: ReturnType<typeof setTimeout> | undefined;
  let compactionUsage: ContextUsage | undefined;
  let cycle: CompactionCycle | undefined;
  const retired = new WeakSet<AbortSignal>();
  let frozenContext: ContextSnapshot | undefined;
  let effectivePrompt: string | undefined;
  // Foreground assistant events observe a request; they never predict a route.
  let observedReplayModel: ContextModelIdentity | undefined;
  let replaySource: "active-request" | "last-observed-request" = "last-observed-request";
  let contextRevision = 0;
  const usageMemo = presentationMemo<ContextUsage>();
  const routeMemo = presentationMemo<PhysicalRoute | undefined>();
  const snapshotMemo = presentationMemo<ContextSnapshot>();
  // A single full-journal ledger, shared by both usage consumers and read only on demand.
  let usageLedger: ReturnType<typeof usageReader> | undefined;
  const readUsage = (source: SessionSource) => (usageLedger ??= usageReader())(source);

  // Capture once per synchronous frame. Independently painted panels capture
  // their own current source, never a stale previous frame.
  const captureSource = (ctx: ExtensionContext): ContextSource => {
    const source = sessionSource(ctx),
      model = ctx.model;
    return {
      ...source,
      key:
        source.stamp &&
        JSON.stringify([
          source.stamp,
          contextRevision,
          model?.provider,
          model?.id,
          model?.api,
          model?.contextWindow,
          ctx.thinkingLevel,
          observedReplayModel,
          replaySource,
        ]),
    };
  };
  const currentUsage = (ctx: ExtensionContext, source: ContextSource): ContextUsage =>
    usageMemo.read(source, () => contextUsage(ctx));
  const clearContext = () => {
    contextRevision++;
    usageMemo.clear();
    routeMemo.clear();
    snapshotMemo.clear();
  };
  const stopCompactionTimer = () => {
    if (compactionTimer !== undefined) clearTimeout(compactionTimer);
    compactionTimer = undefined;
  };
  const startCompactionTimer = (ctx: ExtensionContext) => {
    if (disposed || compactionTimer !== undefined || ctx.mode !== "tui") return;
    const timing = compaction.frameTiming();
    if (!timing) return;

    const schedule = (elapsedMs: number, delay: number) => {
      const timer = setTimeout(() => {
        // Never tick a canceled/replaced timer or a different session.
        if (disposed || compactionTimer !== timer) return;
        compactionTimer = undefined;
        if (ctx.mode !== "tui") return;
        // A pin can yield or shrink out of view, and Pi can replace the footer.
        const render = getRender("animation");
        if (!render || reconcileIdleCompaction(ctx)) return;
        const next = compaction.frameTiming(elapsedMs);
        if (!next) return;
        schedule(next.elapsedMs, next.delay);
        // Refresh on a stalled/invalid sample too: an unreliable clock can
        // retire the estimate without advancing the elapsed frame.
        if (
          next.stalled ||
          Math.floor(next.elapsedMs / COMPACTION_FRAME_MS) >
            Math.floor(elapsedMs / COMPACTION_FRAME_MS)
        )
          render();
      }, delay);
      compactionTimer = timer;
      timer.unref?.();
    };
    schedule(timing.elapsedMs, timing.delay);
  };
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    finishCompaction();
    effectivePrompt = undefined;
    observedReplayModel = undefined;
    usageLedger = undefined;
    clearContext();
    for (const unsubscribe of off.splice(0).reverse()) {
      try {
        unsubscribe();
      } catch {
        /* Reach every cleanup; retained hooks are already inert. */
      }
    }
  };
  const rememberPrompt = (ctx: ExtensionContext) => {
    try {
      effectivePrompt = ctx.getSystemPrompt();
    } catch {
      /* A failed new-run capture remains unknown. */
    }
    clearContext();
  };
  const readContext = (ctx: ExtensionContext, source: ContextSource): ContextSnapshot => {
    if (frozenContext) return frozenContext;
    const total = compactionUsage ?? currentUsage(ctx, source);
    const key =
      source.key && JSON.stringify([source.key, total.tokens, total.contextWindow, total.percent]);
    return snapshotMemo.read(
      source,
      () =>
        collectContextSnapshot(ctx, {
          usage: total,
          effectiveSystemPrompt: effectivePrompt,
          replayModel:
            observedReplayModel ?? (ctx.model?.api === VIRTUAL_MODEL_API ? null : undefined),
          replaySource,
        }),
      key,
    );
  };
  const invalidateContext = () => {
    clearContext();
    getRender("session")?.();
  };
  const observeReplay = (value: unknown, completed: boolean) => {
    const message = asRecord(value);
    if (message?.role !== "assistant") return;
    observedReplayModel =
      typeof message.provider === "string" &&
      typeof message.api === "string" &&
      typeof message.model === "string" &&
      message.api !== VIRTUAL_MODEL_API &&
      (!completed || SETTLED_ROUTE_STOPS.has(String(message.stopReason)))
        ? { provider: message.provider, api: message.api, id: message.model }
        : undefined;
    replaySource = completed ? "last-observed-request" : "active-request";
  };

  const resetContextSource = () => {
    effectivePrompt = undefined;
    observedReplayModel = undefined;
    invalidateContext();
  };
  const aborted = () => {
    try {
      finishCompaction();
    } catch {
      // Pi dispatches abort outside the hook runner. Never let a failed repaint escape.
    }
  };
  function retireCycle() {
    if (!cycle) return;
    retired.add(cycle.signal);
    cycle.signal.removeEventListener("abort", aborted);
    cycle = undefined;
  }
  function finishCompaction(outputTokens?: number) {
    retireCycle();
    compaction.finish(outputTokens !== undefined, outputTokens);
    stopCompactionTimer();
    compactionUsage = undefined;
    frozenContext = undefined;
    observedReplayModel = undefined;
    if (!disposed) invalidateContext();
  }
  // The first observation freezes the branch. A later dispatch or handoff
  // changes the clock and its model, never the pre-compaction composition.
  function freeze(signal: AbortSignal, hook?: SessionBeforeCompactEvent): CompactionCycle {
    retireCycle();
    clearContext();
    const source = captureSource(host);
    compactionUsage = currentUsage(host, source);
    frozenContext = undefined;
    frozenContext = readContext(host, source);
    const branch = hook?.branchEntries ?? activeBranch(host) ?? [];
    const previous = hook
      ? hook.preparation.previousSummary
      : branch.findLast((entry) => entry.type === "compaction")?.summary;
    cycle = {
      signal,
      beforeLeaf: source.stamp?.leaf,
      previousOutputTokens: previousSummaryTokens(previous, branch),
      hookSeen: false,
      seen: new Set(),
      nativeModel: host.model,
    };
    signal.addEventListener("abort", aborted, { once: true });
    return cycle;
  }
  function startClock(current: CompactionCycle) {
    // Pi 1.10.0 captures the native model before the hooks and reads the thinking level afterward.
    const { nativeModel, attempt, previousOutputTokens } = current;
    const target = attempt?.target;
    const thinkingLevel =
      target?.thinkingLevel ?? (nativeModel?.reasoning === false ? "off" : host.thinkingLevel);
    compaction.start({
      modelKey: compactionModelKey(target ?? nativeModel, thinkingLevel),
      previousOutputTokens,
    });
    stopCompactionTimer();
    if (getRender("animation")) startCompactionTimer(host);
    getRender("context")?.();
  }
  function announce(raw: unknown, sessionId: string) {
    const message = readProgress(raw, sessionId);
    if (!message || retired.has(message.signal) || (cycle && cycle.signal !== message.signal))
      return;
    const { signal, attemptId } = message;
    if (message.kind === "fallback") {
      if (cycle?.attempt?.id !== attemptId) return;
      cycle.attempt = undefined;
      startClock(cycle);
      return;
    }
    if (!cycle && hostReportsIdle(host)) return;
    const current = cycle ?? freeze(signal);
    if (current.seen.has(attemptId)) return;
    current.seen.add(attemptId);
    current.attempt = { id: attemptId, target: message.target };
    startClock(current);
  }
  function reconcileIdleCompaction(ctx: ExtensionContext): boolean {
    if (!compactionUsage || !hostReportsIdle(ctx)) return false;
    // Overlapping manual compacts in Pi 1.10.0 can lose a terminal hook.
    // Idle thaws the display; it cannot supply a successful timing sample.
    finishCompaction();
    return true;
  }

  try {
    on("before_agent_start", (_event, ctx) => {
      effectivePrompt = undefined;
      observedReplayModel = undefined;
      rememberPrompt(ctx);
    });
    on("turn_start", () => {
      observedReplayModel = undefined;
      invalidateContext();
    });
    on("turn_end", invalidateContext);
    // Virtual routing can change the limits model before an assistant is stored.
    // Observe the public request boundary, never resolve model credentials.
    on("before_provider_request", invalidateContext);
    on("context_with_system", (_event, ctx) => {
      rememberPrompt(ctx);
    });
    on("message_start", (event) => {
      observeReplay(event.message, false);
      invalidateContext();
    });
    on("message_end", (event) => {
      observeReplay(event.message, true);
      invalidateContext();
    });
    on("tool_execution_end", invalidateContext);
    on("agent_settled", (_event, ctx) => {
      if (reconcileIdleCompaction(ctx)) return;
      if (replaySource === "active-request") observedReplayModel = undefined;
      invalidateContext();
    });
    on("session_tree", resetContextSource);
    on("model_select", resetContextSource);
    on("thinking_level_select", () => {
      // The hooks don't tell us whether native dispatch preceded this change.
      if (cycle && !cycle.attempt) compaction.discardAttribution();
    });
    if (host.hasUI) {
      const sessionId = host.sessionManager.getSessionId();
      off.push(
        pi.events.on(COMPACTION_PROGRESS, (raw) => {
          try {
            if (!disposed) announce(raw, sessionId);
          } catch {
            // A malformed announcement or retired host must not interrupt the producer.
          }
        }),
      );
    }
    on("session_before_compact", (event, ctx) => {
      if (!ctx.hasUI || event.signal.aborted || retired.has(event.signal)) return;
      const announced = cycle?.signal === event.signal ? cycle : undefined;
      const current = announced ?? freeze(event.signal, event);
      current.hookSeen = true;
      // If another hook wrote entries before our first observation, verify that
      // the observed model still matches the one Pi prepared the request for.
      const preparedLeaf = event.branchEntries?.at(-1)?.id;
      if (preparedLeaf && preparedLeaf !== current.beforeLeaf) {
        const prior = event.branchEntries.findLast((entry) => entry.type === "model_change");
        const model = current.nativeModel;
        if (!prior || prior.modelId !== model?.id || prior.provider !== model.provider) {
          current.nativeModel = undefined;
          if (!current.attempt) compaction.discardAttribution();
        }
      }
      if (!announced) startClock(current);
    });
    on("input", (_event, ctx) => {
      // Before the next run becomes busy, check even if no frame has ticked yet.
      reconcileIdleCompaction(ctx);
    });
    on("session_compact", (event, ctx) => {
      const output =
        cycle?.hookSeen && !cycle.signal.aborted
          ? savedOutputTokens(
              activeBranch(ctx),
              cycle.beforeLeaf,
              event.fromExtension,
              cycle.attempt?.id,
            )
          : undefined;
      finishCompaction(output);
    });
    on("session_compact_failed", () => finishCompaction());
  } catch (error) {
    dispose();
    throw error;
  }

  return {
    dispose,
    contextSnapshot: (ctx) => readContext(ctx, captureSource(ctx)),
    reconcileIdleCompaction,
    usage: (ctx) => readUsage(sessionSource(ctx)),
    compactionPainted: startCompactionTimer,
    frame(ctx, fields) {
      // Only configured parts read the session. Share the same stamp when multiple
      // parts need it; a statuses-only row never opens the accounting ledger.
      const source = fields.context || fields.model ? captureSource(ctx) : undefined;
      const totals = fields.cost ? readUsage(source ?? sessionSource(ctx)).total : undefined;
      const context =
        fields.context && source ? (compactionUsage ?? currentUsage(ctx, source)) : undefined;
      const route =
        fields.model && source ? routeMemo.read(source, () => physicalRoute(ctx)) : undefined;
      return {
        totals,
        context,
        route,
        progress: fields.context ? compaction.snapshot() : undefined,
        summaryModel:
          fields.context && cycle?.attempt
            ? summaryLabel(cycle.attempt.target, ctx.model)
            : undefined,
      };
    },
    progress: () => compaction.snapshot(),
  };
}
