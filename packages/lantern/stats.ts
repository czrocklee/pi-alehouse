/** Present observations from the main session and attached sources without probing either. */
import { types } from "node:util";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import {
  FOOTER_INDICATOR_CLICK_EVENT,
  HEALTH_INDICATOR,
  type FooterIndicatorClick,
} from "../../src/shared/overlay-protocol.mjs";
import { STATS_SOURCE_ATTACH } from "../../src/shared/stats-protocol.mjs";
import { alehouseCommands } from "../../src/commands/entry.ts";
import { approvalLedger, observeSdkPrompts } from "../../src/shared/ui-prompt-observer.mjs";
import { dialogHasKeyboard } from "../joinery/controls.ts";
import { createInspectorDock } from "./monitor-dock.ts";
import {
  bindStatsEvents,
  SessionStats,
  type SessionHealth,
  type SuccessfulRequestSample,
} from "./session-stats.ts";
import {
  StatsView,
  statsMinRows,
  statsSummary,
  statsTitle,
  type StatsDashboardSnapshot,
} from "./stats-view.ts";
import { healthLabel } from "./stats-rows.ts";
import { SourceStats } from "./source-stats.ts";
import { compactionModelKey, sharedCompactionHistory } from "./compaction-progress.ts";

const WIDGET_KEY = "stats-host";

function combinedHealth(main: SessionHealth, sources?: SessionHealth): SessionHealth {
  // Only the foreground session observes approval UI, including dialogs it serves for others.
  if (main === "waiting") return "waiting";
  if (main === "error" || sources === "error") return "error";
  if (main === "busy" || sources === "busy") return "busy";
  return main === "idle" || sources === "idle" ? "idle" : "unknown";
}

function runCleanups(cleanups: readonly ((() => void) | undefined)[]): void {
  for (const cleanup of cleanups) {
    try {
      cleanup?.();
    } catch {
      /* Reach every cleanup even if the UI is gone. */
    }
  }
}

function recordThroughput(sample: SuccessfulRequestSample): void {
  const key = compactionModelKey(
    { provider: sample.provider, id: sample.model, api: sample.api },
    sample.thinkingLevel,
  );
  if (key) sharedCompactionHistory().recordResponse(key, sample.outputTokens, sample.elapsedMs);
}

export function registerStats(
  pi: ExtensionAPI,
  showFooterHelp?: (context: ExtensionCommandContext) => void,
  commands?: Pick<ExtensionAPI, "registerCommand">,
): () => number | undefined {
  let ctx: ExtensionContext | undefined;
  let stats: SessionStats | undefined;
  let sources: SourceStats | undefined;
  let tui: TUI | undefined;
  let dock: ReturnType<typeof createInspectorDock> | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let unbind: (() => void) | undefined;
  let off: (() => void)[] = [];
  // Pi's dialogs, and approval dialogs from load on: one open before a session
  // binds still refuses an open and counts toward its approval wait.
  const promptWatch = observeSdkPrompts(pi);
  const canInteract = (session: SessionStats) => !promptWatch.held && session.health !== "waiting";
  let healthRevision = 0;
  const openApprovals = approvalLedger(pi.events);
  const lifetime = [promptWatch.dispose, openApprovals.dispose];
  let live = true;
  let lastStatus: string | undefined;
  let statusTouched = false;

  const snapshot = (main: SessionStats, group: SourceStats | undefined): StatsDashboardSnapshot => {
    const session = main.snapshot();
    const attached = group?.snapshot();
    return {
      ...session,
      health: combinedHealth(session.health, attached?.health),
      ...(attached ? { sources: attached } : {}),
    };
  };
  const paint = (): void => {
    if (!ctx?.hasUI || !stats) return;
    try {
      // Footer refreshes need no snapshot or detail tables.
      const status = healthLabel(
        ctx.ui.theme,
        combinedHealth(stats.health, sources?.health),
        false,
      );
      if (status !== lastStatus) {
        statusTouched = true;
        ctx.ui.setStatus(HEALTH_INDICATOR, status);
        lastStatus = status;
      }
    } catch {
      /* Observations must not affect the work they describe. */
    }
  };
  const cleanup = (): void => {
    const interval = timer;
    const context = ctx;
    const retiredSources = sources;
    const cleanups = [
      () => {
        if (interval !== undefined) clearInterval(interval);
      },
      dock?.hide,
      unbind,
      ...off,
      () => retiredSources?.dispose(),
      statusTouched ? () => context?.ui.setStatus(HEALTH_INDICATOR, undefined) : undefined,
      dock ? () => context?.ui.setWidget(WIDGET_KEY, undefined) : undefined,
    ];
    timer = undefined;
    sources = undefined;
    ctx = undefined;
    stats = undefined;
    tui = undefined;
    dock = undefined;
    lastStatus = undefined;
    statusTouched = false;
    unbind = undefined;
    off = [];
    runCleanups(cleanups);
  };
  const dispose = (): void => {
    live = false;
    runCleanups(lifetime.splice(0));
    cleanup();
  };
  const summary = (context: ExtensionContext, observed: SessionStats, note: string): void => {
    const data = snapshot(observed, sources);
    context.ui.notify([statsTitle(data), "", ...statsSummary(data), "", note].join("\n"), "info");
  };
  /** `requested`: the user ran /stats, so a refusal says why. A footer click
   * while a dialog owns the UI stays quiet and leaves an open view stepped
   * aside (Joinery). */
  const toggle = (requested = false): void => {
    if (!ctx || !stats || !ctx.hasUI) return;
    // Native inline dialogs take focus before the SDK prompt notification.
    const dialogFocused = tui && dialogHasKeyboard(tui);
    const held = !canInteract(stats);
    if (!requested && held) return;
    if (dock?.current && !dialogFocused && (!requested || dock.isFocused())) return dock.hide();
    if (stats.approvalTrackingLost) {
      if (requested)
        summary(
          ctx,
          stats,
          "Too many simultaneous approvals to track. Full panel unavailable until a new session.",
        );
      return;
    }
    if (dialogFocused || held) {
      if (requested) summary(ctx, stats, "Answer the open dialog to see the full panel.");
      return;
    }
    if (ctx.mode !== "tui" || tui?.mode !== "fullscreen" || !dock) {
      // Regular-mode overlays get baked into terminal scrollback. A non-modal
      // summary is safer than occupying the shared approval prompt queue.
      summary(ctx, stats, "Use fullscreen Pi to see the full panel.");
      return;
    }
    dock.show(requested);
  };
  const toggleSafely = (requested = false): void => {
    try {
      toggle(requested);
    } catch (error) {
      try {
        ctx?.ui.notify(`Stats view could not open: ${String(error)}`, "error");
      } catch {
        /* best effort */
      }
    }
  };

  const start = (context: ExtensionContext): void => {
    ctx = context;
    const observed = new SessionStats(undefined, recordThroughput);
    stats = observed;
    const sessionId = context.sessionManager.getSessionId();
    const current = (): boolean => stats === observed;
    // A dialog can open and close between paints, before Joinery sees it.
    const dialogOpened = () => {
      healthRevision++;
      const panel = dock?.current;
      runCleanups([
        dock?.cancelFocus,
        () => panel?.state.view.resetPointer(),
        () => panel?.member.requestRender(),
      ]);
    };
    off.push(
      promptWatch.subscribe((held) => {
        if (held) dialogOpened();
      }),
    );
    const healthChanged = () => {
      if (observed.health === "waiting") dialogOpened();
      paint();
    };
    unbind = bindStatsEvents(pi, () => (current() ? observed : undefined), healthChanged, {
      sessionId: () =>
        current() && context.sessionManager.getSessionId() === sessionId ? sessionId : undefined,
      // Clearing an idle source warning is a display change, not a delivery receipt.
      onSuccessfulSettlement: () => sources?.clearSettledFailures(),
    });
    observed.restoreApprovals(openApprovals.snapshot(sessionId));
    // Retain each disposer as it arrives, including if a later subscription throws.
    off.push(
      pi.events.on(STATS_SOURCE_ATTACH, (raw) => {
        // Only observations addressed to this Pi session belong in its window.
        try {
          if (!current() || typeof raw !== "object" || raw === null || types.isProxy(raw)) return;
          const prototype: unknown = Object.getPrototypeOf(raw);
          if (prototype !== Object.prototype && prototype !== null) return;
          // No producer code may run between checking the current window and
          // committing the handoff. Read own data; never invoke getters or a setter.
          if (Object.getOwnPropertyDescriptor(raw, "sessionId")?.value !== sessionId) return;
          const sourceId: unknown = Object.getOwnPropertyDescriptor(raw, "sourceId")?.value;
          if (typeof sourceId !== "string") return;
          const slot = Object.getOwnPropertyDescriptor(raw, "sink");
          if (
            slot
              ? slot.writable !== true || slot.value !== undefined
              : "sink" in raw || !Object.isExtensible(raw)
          )
            return;
          const group = sources ?? new SourceStats(undefined, paint);
          group.attach(sourceId, (sink) => {
            const installed = Reflect.defineProperty(
              raw,
              "sink",
              slot
                ? { value: sink }
                : { value: sink, writable: true, enumerable: true, configurable: true },
            );
            // The group must be visible before attach notifies a reentrant UI.
            if (installed) sources = group;
            return installed;
          });
        } catch {
          /* A broken handoff must not interrupt the source. */
        }
      }),
    );
    off.push(
      pi.events.on(FOOTER_INDICATOR_CLICK_EVENT, (raw) => {
        const click = raw as FooterIndicatorClick | undefined;
        if (!current() || click?.key !== HEALTH_INDICATOR || click.sessionId !== sessionId) return;
        click.handled = true;
        toggleSafely();
      }),
    );
    if (context.mode === "tui" && context.hasUI) {
      context.ui.setWidget(WIDGET_KEY, (host) => {
        if (!current()) return { render: () => [], invalidate() {} };
        runCleanups([dock?.hide]);
        tui = host;
        let renderer = host.valueOf();
        const attached = createInspectorDock({
          name: "Stats",
          ctx: context,
          tui: host,
          isCurrent: (): boolean => current() && dock === attached,
          minRows: statsMinRows,
          canFocus: () => !observed.approvalTrackingLost && canInteract(observed),
          report: (note) => summary(context, observed, note),
          create: (place, close, isFocused) => ({
            view: new StatsView({
              tui: host,
              place,
              close,
              isFocused,
              canInteract: () => canInteract(observed),
              get theme() {
                return context.ui.theme;
              },
              snapshot: () => snapshot(observed, current() ? sources : undefined),
            }),
          }),
        });
        dock = attached;
        return {
          render: () => [],
          invalidate: () => {
            if (dock !== attached) return;
            const next = host.valueOf();
            if (renderer !== next) {
              renderer = next;
              runCleanups([attached.hide]);
            }
            paint();
          },
          dispose: () => {
            if (dock !== attached) return;
            tui = undefined;
            dock = undefined;
            runCleanups([attached.hide]);
          },
        };
      });
      timer = setInterval(() => {
        if (!current()) return;
        paint();
        try {
          const member = dock?.current?.member;
          if (member?.isPainted()) member.requestRender();
        } catch {
          /* TUI may be shutting down. */
        }
      }, 1000);
      timer.unref?.();
    }
    paint();
  };

  try {
    lifetime.push(
      pi.on("session_start", (_event, context) => {
        if (!live) return;
        cleanup();
        try {
          start(context);
        } catch (error) {
          cleanup();
          throw error;
        }
      }),
    );
    lifetime.push(pi.on("session_shutdown", dispose));
    // Pi has no command unregistration. Register it last so a subscription
    // failure can't leave a command installed by this factory.
    (commands ?? alehouseCommands(pi)).registerCommand("stats", {
      description:
        "Inspect session performance; /stats close unpins the panel" +
        (showFooterHelp ? "; /stats footer shows saved settings" : ""),
      handler: async (args, context) => {
        const action = args.trim();
        if (!action) toggleSafely(true);
        else if (action === "close") dock?.hide();
        else if (action === "footer" && showFooterHelp) {
          if (live && context.hasUI) showFooterHelp(context);
        } else
          context.ui.notify(
            `Usage: /stats [${showFooterHelp ? "close|footer" : "close"}]\nInspect elapsed time, request latency, throughput and tools. /stats close unpins the panel.`,
            "info",
          );
      },
    });
  } catch (error) {
    dispose();
    throw error;
  }
  // A footer press must start and end in the same uninterrupted interval.
  return () =>
    stats && canInteract(stats) && !(tui && dialogHasKeyboard(tui)) ? healthRevision : undefined;
}
