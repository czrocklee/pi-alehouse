import type {
  ExtensionAPI,
  ExtensionContext,
  ResolvedCommand,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { contextSummary } from "./context-view.ts";
import { createMonitorPanels, SEE_PANEL } from "./monitor-panels.ts";
import { createSessionReader, type FrameFields } from "./session-monitor.ts";
import { costSummary } from "./cost-view.ts";
import type { UsageThresholds } from "./settings.ts";

const HOST_WIDGET = "lantern-monitor-host";

/** A session owns its journal reader. The zero-row widget supplies Pi's TUI for
 * the two pinned panels; neither the commands nor the reader own a footer. */
function monitorSession(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  reason: SessionStartEvent["reason"],
  thresholds?: UsageThresholds,
  interactionRevision?: () => number,
) {
  let active = true;
  let panels: ReturnType<typeof createMonitorPanels> | undefined;
  let refresh: (() => void) | undefined;
  let contextFooter: { render: () => void; visible: () => boolean } | undefined;
  const reader = createSessionReader(
    pi,
    ctx,
    (target) => {
      if (target === "animation") {
        if (panels?.showsCompaction()) return refresh;
        if (contextFooter?.visible()) return contextFooter.render;
        return undefined;
      }
      if (target === "context" && !panels?.hasMountedContext()) return contextFooter?.render;
      return refresh ?? contextFooter?.render;
    },
    reason,
  );
  const compactionPainted = () => reader.compactionPainted(ctx);
  const detach = () => {
    const previous = panels;
    panels = refresh = undefined;
    previous?.dispose();
  };
  return {
    mount() {
      if (ctx.mode !== "tui" || !ctx.hasUI) return;
      ctx.ui.setWidget(HOST_WIDGET, (tui, theme) => {
        if (!active) return { render: () => [], invalidate() {} };
        detach();
        const attached = createMonitorPanels({
          ctx,
          tui,
          theme,
          thresholds,
          usage: () => reader.usage(ctx),
          contextSnapshot: () => reader.contextSnapshot(ctx),
          compaction: () => reader.progress()?.text,
          compactionPainted,
          interactionRevision,
          isCurrent: () => active && panels === attached,
        });
        panels = attached;
        refresh = () => tui.requestRender();
        // Pi reuses the widget when it changes concrete renderer. A dock or
        // selection belonging to the old screen cannot be remounted on the new one.
        let renderer = tui.valueOf();
        return {
          render: () => [],
          invalidate() {
            if (panels !== attached) return;
            const next = tui.valueOf();
            if (next === renderer) return;
            renderer = next;
            attached.hostChanged();
          },
          dispose() {
            if (panels !== attached) return;
            // The host can displace this widget independently of the session.
            detach();
          },
        };
      });
    },
    frame: (fields: FrameFields) => reader.frame(ctx, fields),
    attachContextFooter(footer: NonNullable<typeof contextFooter>) {
      contextFooter = footer;
      return () => {
        if (contextFooter === footer) contextFooter = undefined;
      };
    },
    compactionPainted,
    interrupt: () => panels?.interrupt(),
    toggleContext: () => panels?.toggleContext(),
    toggleCost: () => panels?.toggleCost(),
    closeContext: () => panels?.closeContext(),
    closeCost: () => panels?.closeCost(),
    inspectContext() {
      if (!active || !ctx.hasUI) return;
      reader.reconcileIdleCompaction(ctx);
      if (ctx.mode === "tui" && panels) panels.inspectContext(true);
      else
        ctx.ui.notify(
          contextSummary(
            reader.contextSnapshot(ctx),
            ctx.mode === "tui" ? "The full panel is unavailable on this host." : SEE_PANEL,
            thresholds,
          ),
          "info",
        );
    },
    inspectCost() {
      if (!active || !ctx.hasUI) return;
      if (ctx.mode === "tui" && panels) panels.inspectCost();
      else ctx.ui.notify(costSummary(reader.usage(ctx), SEE_PANEL, thresholds), "info");
    },
    dispose() {
      if (!active) return;
      active = false;
      try {
        reader.dispose();
      } finally {
        try {
          if (panels) ctx.ui.setWidget(HOST_WIDGET, undefined);
        } finally {
          detach();
        }
      }
    },
  };
}

/** Installed once by the Lantern plugin. */
export function registerMonitoring(
  pi: ExtensionAPI,
  commands: Pick<ExtensionAPI, "registerCommand"> = pi,
  settings?: () => { thresholds?: UsageThresholds } | undefined,
  interactionRevision?: () => number,
) {
  let current: ReturnType<typeof monitorSession> | undefined;
  const retire = () => {
    const previous = current;
    current = undefined;
    previous?.dispose();
  };
  const off: (() => void)[] = [];
  let live = true;
  const shutdown = () => {
    live = false;
    try {
      retire();
    } finally {
      for (const unsubscribe of off.splice(0)) unsubscribe?.();
    }
  };
  try {
    off.push(pi.on("session_shutdown", shutdown));
    off.push(
      pi.on("session_start", (event, ctx) => {
        if (!live) return;
        retire();
        const next = monitorSession(
          pi,
          ctx,
          event.reason,
          settings?.()?.thresholds,
          interactionRevision,
        );
        current = next;
        try {
          next.mount();
        } catch (error) {
          if (current === next) retire();
          throw error;
        }
      }),
    );
    commands.registerCommand("alehouse-context", {
      description: 'Lantern: inspect estimated context composition; add "close" to unpin',
      async handler(this: ResolvedCommand | undefined, args, ctx) {
        const action = args.trim();
        if (!action) current?.inspectContext();
        else if (action === "close") current?.closeContext();
        else
          ctx.ui.notify(
            `Usage: /${this?.invocationName ?? "alehouse-context"} [close]\nInspect current context composition. Add "close" to unpin the panel.`,
            "info",
          );
      },
    });
    commands.registerCommand("alehouse-cost", {
      description: 'Lantern: inspect Pi-accounted cost and tokens by model; add "close" to unpin',
      async handler(this: ResolvedCommand | undefined, args, ctx) {
        const action = args.trim();
        if (!action) current?.inspectCost();
        else if (action === "close") current?.closeCost();
        else
          ctx.ui.notify(
            `Usage: /${this?.invocationName ?? "alehouse-cost"} [close]\nInspect Pi-accounted cost and tokens by model for this session. In fullscreen, this pins the panel without taking focus. Add "close" to unpin it.`,
            "info",
          );
      },
    });
  } catch (error) {
    shutdown();
    throw error;
  }
  return () => current;
}
