import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent, TUI } from "@earendil-works/pi-tui";
import {
  dialogHasKeyboard,
  onPanelAppearanceChange,
  panelChrome,
  createPanelCloseControl,
  createPanelTextSelection,
  mountOverlay,
  stackedOverlayOptions,
  type StackMember,
} from "../joinery/controls.ts";
import {
  fullscreenOverlayPaints,
  progressCovered,
  type ProgressSpan,
} from "./compaction-animation.ts";
import { ContextView, contextMinRows, contextSummary } from "./context-view.ts";
import type { ContextSnapshot } from "./context-stats.ts";
import type { SessionUsage } from "./session-usage.ts";
import type { UsageThresholds } from "./settings.ts";
import {
  costChromeRows,
  costTable,
  costTitle,
  costWidth,
  createCostFramePainter,
  costSummary,
} from "./cost-view.ts";
import {
  createInspectorDock,
  createPinnedDockSlot,
  dockPlacement,
  runCleanups,
} from "./monitor-dock.ts";

/** How a text that stands in for a panel ends. */
export const SEE_PANEL = "Use fullscreen Pi to see the full panel.";

/** Pinned monitoring panels; lifecycle and accounting stay with the caller. */
export function createMonitorPanels(options: {
  ctx: ExtensionContext;
  tui: TUI;
  theme: Theme;
  thresholds?: UsageThresholds;
  usage: () => SessionUsage;
  contextSnapshot: () => ContextSnapshot;
  compaction: () => string | undefined;
  compactionPainted?: () => void;
  isCurrent: () => boolean;
}) {
  const { ctx, tui, theme, usage, contextSnapshot, thresholds } = options;
  const chromeLayout = () => panelChrome.layout({ framed: true });
  const minContextRows = () => contextMinRows(chromeLayout().rows);
  let disposed = false;
  const isCurrent = () => !disposed && options.isCurrent();

  /** Close-control geometry follows the latest paint, not event bounds. */
  let paintedWidth = 0;
  const placement = (place: StackMember) => dockPlacement(tui, place.paintBounds().bottom);
  // Pi can deliver a captured release before layout hides the pin for a dialog.
  const pointerCurrent = (place: StackMember, painted: string | undefined) =>
    !dialogHasKeyboard(tui) && painted === placement(place);
  let costPlacement: string | undefined;
  let costPressed = false;
  let suppressCostClick = false;
  let costVisible: (() => boolean) | undefined;
  const costPainter = createCostFramePainter();
  const costMinRows = (): number => {
    const place = costSlot.current?.member;
    if (!isCurrent() || !place) return 0;
    const top = chromeLayout().top.rows;
    // Header, one model, divider, total, overflow and bottom rule. When that
    // fits, visibility needs no accounting read or table construction.
    const withTotal = top + 6;
    const room = place.available();
    if (room >= withTotal) return withTotal;
    if (room < top + 2) return top + 2; // Not even the empty table fits.
    const count = usage().rows.length;
    return count > 1 ? withTotal : top + (count ? 3 : 2);
  };
  const costSlot = createPinnedDockSlot<ReturnType<typeof createCost>>(tui, isCurrent, {
    mount(place, view) {
      const layout = stackedOverlayOptions(place, {
        // Size as if Cost had the whole viewport. Siblings may change height
        // with this shared width, so only painting uses the remaining rows.
        width: () =>
          isCurrent() && costSlot.current?.member === place
            ? costWidth(costTable(usage(), tui.terminal.rows - costChromeRows(), thresholds))
            : 1,
        minRows: costMinRows,
        fitPainted: true,
        // The editor keeps the keyboard: this is a lightweight panel, not a dialog.
        nonCapturing: true,
        onHide: view.resetPointer,
        onMove: view.resetPointer,
      });
      costVisible = () => layout.visible();
      return mountOverlay(tui, view, layout);
    },
    beforeHide: () => {
      paintedWidth = 0;
      costVisible = undefined;
    },
    cleanup: (view) => view.cleanup,
  });
  function createCost(place: StackMember) {
    const current = () => isCurrent() && costSlot.current?.member === place;
    const hover = createPanelCloseControl({
      host: tui,
      requestRender: () => tui.requestRender(),
    });
    let selection: ReturnType<typeof createPanelTextSelection> | undefined;
    const resetPointer = () => {
      if (!current()) return;
      hover.reset(false);
      selection?.reset();
      paintedWidth = 0;
      if (costPressed) suppressCostClick = true;
    };
    const component = {
      cleanup: [() => hover.dispose(), () => selection?.dispose(), costPainter.clear],
      resetPointer,
      invalidate() {
        if (!current()) return;
        costPainter.clear();
        resetPointer();
      },
      render: (width: number): string[] => {
        if (!current()) return [];
        const closable = width > 0 && !!panelChrome.closeHit(width);
        const table = costTable(usage(), place.available() - costChromeRows(), thresholds);
        const lines = width > 0 ? costPainter.paint(table, theme, width) : [];
        // The table has no second-sized paint: keep totals, footer and hit
        // geometry together, but reserve the full natural size for reflow.
        place.measure(lines.length <= place.available() ? lines.length : 0);
        if (lines.length > place.paintBounds().room) {
          resetPointer();
          return [];
        }
        hover.paint(width, closable, lines.length);
        if (lines.length && hover.hovered) {
          const title = costTitle(theme, width, true);
          lines.splice(0, title.length, ...title);
        }
        paintedWidth = closable ? width : 0;
        costPlacement = placement(place);
        // Cost has a plain bottom rule and no scrolling viewport to key separately.
        selection?.paint(panelChrome.textRect(width, lines.length, { inset: 2, bottom: 1 }));
        return lines;
      },
      handleMouse(event: TuiMouseEvent) {
        // Native dispatch can still send its captured synthetic click after the
        // release synchronously hid this panel and disposed its close control.
        // Consume it at the closed component boundary, not through a new panel.
        if (!current())
          return event.type === "click" && event.button === "left" ? { handled: true } : undefined;
        const primaryPress = event.type === "press" && event.button === "left";
        if (primaryPress) {
          costPressed = true;
          suppressCostClick = false;
        }
        const stale = !pointerCurrent(place, costPlacement);
        if (stale) resetPointer();
        // Eligibility is a flag, not a gate: the control still observes the event
        // so it can cancel an in-progress gesture the panel would reject.
        const close = hover.mouse(event, !!paintedWidth && !suppressCostClick);
        if (close) {
          if (event.type === "click") costPressed = false;
          if (close.close) costSlot.hide();
          return { handled: true };
        }
        // A stale press must not start Pi's fallback selection on the old frame.
        if (stale && primaryPress) return { handled: true };
        if (event.type !== "click" || event.button !== "left") return undefined;
        costPressed = false;
        if (suppressCostClick) return undefined;
        // Only the close control closes; clicks on the table leave it pinned.
        return { handled: true };
      },
    };
    selection = createPanelTextSelection({ host: tui, component });
    return component;
  }
  const showCost = () => {
    if (!isCurrent() || costSlot.current || tui.mode !== "fullscreen") return;
    costPressed = suppressCostClick = false;
    costSlot.pin(createCost);
    costSlot.mount();
  };
  const reportContext = (note: string) => {
    if (ctx.hasUI) ctx.ui.notify(contextSummary(contextSnapshot(), note, thresholds), "info");
  };
  const contextSlot = createInspectorDock({
    name: "Context",
    ctx,
    tui,
    isCurrent,
    minRows: minContextRows,
    report: reportContext,
    create(place, close, isFocused) {
      let paintedPlacement: string | undefined;
      let progressPaint:
        { span: ProgressSpan; before: ReturnType<typeof fullscreenOverlayPaints> } | undefined;
      const view = new ContextView({
        tui,
        theme,
        snapshot: contextSnapshot,
        thresholds,
        availableRows: () => place.available(),
        paintRows: () => place.paintBounds().room,
        requestRender: () => {
          if (isCurrent()) tui.requestRender();
        },
        close,
        isFocused,
        pointerCurrent: () => pointerCurrent(place, paintedPlacement),
        onRender: (height, progress) => {
          paintedPlacement = placement(place);
          place.measure(height);
          progressPaint = progress && { span: progress, before: fullscreenOverlayPaints(tui) };
          if (progressPaint) options.compactionPainted?.();
        },
        compaction: options.compaction,
      });
      return {
        view,
        showsCompaction: () =>
          !!progressPaint &&
          paintedPlacement === placement(place) &&
          !progressCovered(tui, view, progressPaint.span, progressPaint.before),
      };
    },
  });
  // Stack members and gesture controls remain bound to their joining renderer.
  const retirePins = () => runCleanups(contextSlot.hide, costSlot.hide);
  // Nothing is pinned yet: a failed registration has nothing to retire.
  const offAppearance = onPanelAppearanceChange(() => {
    if (disposed) return;
    costSlot.current?.state.invalidate();
    if (costSlot.current) tui.requestRender();
  });
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    runCleanups(offAppearance, retirePins);
  };

  return {
    inspectContext(focus: boolean) {
      if (!isCurrent()) return;
      if (tui.mode === "fullscreen") contextSlot.show(focus);
      else reportContext(SEE_PANEL);
    },
    closeContext() {
      if (isCurrent()) contextSlot.hide();
    },
    closeCost() {
      if (isCurrent()) costSlot.hide();
    },
    inspectCost() {
      if (!isCurrent() || !ctx.hasUI) return;
      let note = SEE_PANEL;
      if (tui.mode === "fullscreen") {
        showCost(); // Idempotent and non-capturing, including when already pinned.
        if (dialogHasKeyboard(tui))
          note = "The Cost panel is pinned and shows once the open dialog is answered.";
        else if (costVisible?.() === false)
          note =
            "The Cost panel is pinned but needs more free rows. Close another panel or enlarge the terminal.";
        else return;
      }
      ctx.ui.notify(costSummary(usage(), note, thresholds), "info");
    },
    hasMountedContext: () => !!contextSlot.current?.handle,
    showsCompaction() {
      const panel = contextSlot.current;
      const handle = panel?.handle;
      return (
        isCurrent() &&
        tui.mode === "fullscreen" &&
        !!handle &&
        !handle.isHidden?.() &&
        (typeof handle.getBounds !== "function" || (handle.getBounds()?.height ?? 0) > 0) &&
        panel.state.showsCompaction()
      );
    },
    // A footer click is a press: while a dialog has the keyboard it neither
    // pins a panel nor unpins one stepped aside.
    toggleContext() {
      if (dialogHasKeyboard(tui)) return;
      if (contextSlot.current) contextSlot.hide();
      else contextSlot.show(false);
    },
    toggleCost() {
      if (dialogHasKeyboard(tui)) return;
      if (costSlot.current) costSlot.hide();
      else showCost();
    },
    hostChanged: retirePins,
    dispose,
  };
}
