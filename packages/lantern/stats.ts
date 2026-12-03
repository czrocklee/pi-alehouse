/** Performance observations for the main session and its attached sources. Presentation only: never a health
 * probe, permission decision, lifecycle authority or provider request of its own. */
import { types } from "node:util";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  Theme,
} from "@earendil-works/pi-coding-agent";
import type { OverlayHandle, TUI } from "@earendil-works/pi-tui";
import {
  FOOTER_INDICATOR_CLICK_EVENT,
  HEALTH_INDICATOR,
  type FooterIndicatorClick,
} from "../../src/shared/overlay-protocol.mjs";
import { STATS_SOURCE_ATTACH } from "../../src/shared/stats-protocol.mjs";
import { alehouseCommands } from "../../src/commands/entry.ts";
import { approvalLedger, observeSdkPrompts } from "../../src/shared/ui-prompt-observer.mjs";
import { dialogHasKeyboard, mountOverlay } from "../joinery/controls.ts";
import {
  bindStatsEvents,
  SessionStats,
  type SessionHealth,
  type SuccessfulRequestSample,
} from "./session-stats.ts";
import { StatsView, statsSummary, statsTitle, type StatsDashboardSnapshot } from "./stats-view.ts";
import { SourceStats } from "./source-stats.ts";
import { compactionModelKey, sharedCompactionHistory } from "./compaction-progress.ts";

const WIDGET_KEY = "stats-host";

/** One dot whose color is the activity/attention state, not an invented green
 * health score or latency threshold. The Stats view spells the state out. */
export function healthStatus(theme: Pick<Theme, "fg">, health: SessionHealth): string {
  switch (health) {
    case "busy":
      return theme.fg("accent", "●");
    case "waiting":
      return theme.fg("warning", "●");
    case "error":
      return theme.fg("error", "●");
    // Nothing running: idle, or nothing observed yet.
    default:
      return theme.fg("dim", "●");
  }
}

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
): void {
  let ctx: ExtensionContext | undefined;
  let stats: SessionStats | undefined;
  let sources: SourceStats | undefined;
  let tui: TUI | undefined;
  let open: { view: StatsView; handle: OverlayHandle; unwatchBackdrop?: () => void } | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  let unbind: (() => void) | undefined;
  let off: (() => void)[] = [];
  // Pi's dialogs, and approval dialogs from load on: one open before a session
  // binds still refuses an open and counts toward its approval wait.
  const promptWatch = observeSdkPrompts(pi);
  const openApprovals = approvalLedger(pi.events);
  const lifetime = [promptWatch.dispose, openApprovals.dispose];
  let live = true;
  let lastStatus: string | undefined;
  let statusTouched = false;
  let unmountWidget: (() => void) | undefined;

  const close = (): void => {
    const previous = open;
    open = undefined;
    if (!previous) return;
    runCleanups([
      () => previous.handle.hide(),
      () => previous.view.dispose(),
      previous.unwatchBackdrop,
    ]);
  };
  const snapshot = (main: SessionStats, group: SourceStats | undefined): StatsDashboardSnapshot => {
    const session = main.snapshot();
    const attached = group?.snapshot();
    return {
      ...session,
      health: combinedHealth(session.health, attached?.health),
      partial: session.partial || attached?.partial === true,
      ...(attached ? { sources: attached } : {}),
    };
  };
  const paint = (): void => {
    if (!ctx?.hasUI || !stats) return;
    try {
      // Footer paints never materialize the details tables, even on refresh or
      // theme invalidation. Only the separate view/summary needs full snapshots.
      const status = healthStatus(ctx.ui.theme, combinedHealth(stats.health, sources?.health));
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
      close,
      unbind,
      ...off,
      () => retiredSources?.dispose(),
      statusTouched ? () => context?.ui.setStatus(HEALTH_INDICATOR, undefined) : undefined,
      unmountWidget,
    ];
    timer = undefined;
    sources = undefined;
    ctx = undefined;
    stats = undefined;
    tui = undefined;
    lastStatus = undefined;
    statusTouched = false;
    unmountWidget = undefined;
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
    const s = snapshot(observed, sources);
    context.ui.notify(
      [
        `${statsTitle(s)}, since opening`,
        "",
        ...statsSummary(s),
        "",
        note,
        "Compaction, cache warming and historical timing are not observed.",
      ].join("\n"),
      "info",
    );
  };
  /** `requested`: the user ran /stats, so a refusal says why. A footer click
   * while a dialog owns the UI stays quiet and leaves an open view stepped
   * aside (Joinery). */
  const toggle = (requested = false): void => {
    if (!ctx || !stats || !ctx.hasUI) return;
    // Native inline dialogs take focus before the SDK prompt notification.
    const dialogFocused = tui && dialogHasKeyboard(tui);
    if (open && !dialogFocused) return close();
    if (dialogFocused || promptWatch.held || stats.health === "waiting") {
      if (requested)
        summary(
          ctx,
          stats,
          "LLM/tool sums overlap and are not wall time. The Stats view is unavailable while another dialog owns the UI.",
        );
      return;
    }
    if (ctx.mode !== "tui" || !tui || tui.mode !== "fullscreen") {
      // Regular-mode overlays get baked into terminal scrollback. A non-modal
      // summary is safer than occupying the shared approval prompt queue.
      summary(
        ctx,
        stats,
        "LLM/tool sums overlap and are not wall time. Models and tools are in the fullscreen Stats view.",
      );
      return;
    }
    const context = ctx;
    const observed = stats;
    const host = tui;
    const view = new StatsView({
      tui: host,
      centeredResize: true,
      get theme() {
        return context.ui.theme;
      },
      snapshot: () => snapshot(observed, stats === observed ? sources : undefined),
      close: () => {
        if (open?.view === view) close();
      },
    });
    try {
      // A separate, centered details surface, not a member of the small
      // bottom-right panel column. Pi reads its geometry on every layout.
      // Joinery steps it aside while a dialog has the keyboard.
      const handle = mountOverlay(host, view, view.overlayOptions());
      open = { view, handle };
      open.unwatchBackdrop = view.attachBackdrop(handle);
      host.requestRender();
    } catch (error) {
      if (open?.view === view) close();
      else view.dispose();
      throw error;
    }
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
    unbind = bindStatsEvents(pi, () => (current() ? observed : undefined), paint, {
      sessionId: () =>
        current() && context.sessionManager.getSessionId() === sessionId ? sessionId : undefined,
      // Clearing an idle source warning is a display change, not a delivery receipt.
      onSuccessfulSettlement: () => sources?.clearSettledFailures(),
    });
    for (const requestId of openApprovals.open(sessionId)) observed.approvalStart(requestId);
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
      let ownsWidget = true;
      unmountWidget = () => {
        if (ownsWidget) context.ui.setWidget(WIDGET_KEY, undefined);
      };
      context.ui.setWidget(WIDGET_KEY, (host) => {
        if (current()) tui = host;
        return {
          render: () => [],
          invalidate: () => {
            if (ownsWidget && current()) paint();
          },
          dispose: () => {
            ownsWidget = false;
            if (!current()) return;
            tui = undefined;
            close();
          },
        };
      });
      timer = setInterval(() => {
        if (!current()) return;
        paint();
        try {
          if (open) tui?.requestRender();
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
        "Observed session performance: elapsed time, request latency, throughput and tools" +
        (showFooterHelp ? "; /stats footer for footer setup" : ""),
      handler: async (args, context) => {
        if (args.trim() === "--help") {
          context.ui.notify(
            `Usage: /stats${showFooterHelp ? " [footer]" : ""}\nInspect performance in this session.`,
            "info",
          );
          return;
        }
        if (showFooterHelp && args.trim() === "footer") {
          if (live && context.hasUI) showFooterHelp(context);
          return;
        }
        toggleSafely(true);
      },
    });
  } catch (error) {
    dispose();
    throw error;
  }
}
