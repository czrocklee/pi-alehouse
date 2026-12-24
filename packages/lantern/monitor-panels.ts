import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { OverlayHandle, TuiMouseEvent, TUI } from "@earendil-works/pi-tui";
import { isKeyRelease } from "@earendil-works/pi-tui";
import {
  dialogHasKeyboard,
  onPanelAppearanceChange,
  panelChrome,
  createPanelCloseControl,
  createPanelTextSelection,
  joinDock,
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

/** Finish teardown without masking its first failure. */
function runCleanups(...actions: Array<(() => void) | undefined>): void {
  let failure: { error: unknown } | undefined;
  for (const action of actions) {
    try {
      action?.();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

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
  // Only fullscreen Pi reports mouse events and keeps overlays out of
  // scrollback. Joinery steps both docks aside while a dialog owns the keyboard.
  function createPinnedDockSlot<T>(slot: {
    mount: (member: StackMember, state: T) => OverlayHandle;
    beforeHide?: () => void;
    cleanup?: (state: T) => Array<(() => void) | undefined>;
  }) {
    let active: { member: StackMember; state: T; handle?: OverlayHandle } | undefined;
    const mount = () => {
      if (!isCurrent() || !active || active.handle || tui.mode !== "fullscreen") return;
      const panel = active;
      try {
        panel.handle = slot.mount(panel.member, panel.state);
        tui.requestRender();
      } catch (error) {
        // Joinery rolls back an unreturned overlay; we still own the pin,
        // dock membership and view subscriptions. A later command can retry.
        try {
          if (active === panel) hide();
        } catch {
          // Report the mount failure even if the host still cannot render.
        }
        throw error;
      }
    };
    const hide = () => {
      const current = active;
      active = undefined;
      runCleanups(
        slot.beforeHide,
        () => current?.handle?.hide(),
        ...(current ? (slot.cleanup?.(current.state) ?? []) : []),
        () => current?.member.leave(),
        current ? () => tui.requestRender() : undefined,
      );
    };
    return {
      get current() {
        return active;
      },
      pin(create: (member: StackMember) => T) {
        if (!active) {
          const member = joinDock(tui);
          try {
            active = { member, state: create(member) };
          } catch (error) {
            member.leave();
            throw error;
          }
        }
        return active;
      },
      mount,
      hide,
    };
  }
  /** Close-control geometry follows the latest paint, not event bounds. */
  let paintedWidth = 0;
  const placement = (place: StackMember) =>
    `${place.paintBounds().bottom}:${tui.terminal.rows}:${tui.terminal.columns}`;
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
  const costSlot = createPinnedDockSlot<ReturnType<typeof createCost>>({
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
  type ContextState = {
    view: ContextView;
    showsCompaction: () => boolean;
  };
  let pendingContextFocus:
    { view: ContextView; restore: (handle: OverlayHandle) => void } | undefined;
  let unsubscribeContextInput: (() => void) | undefined;
  const cancelPendingContextFocus = () => {
    const unsubscribe = unsubscribeContextInput;
    pendingContextFocus = unsubscribeContextInput = undefined;
    unsubscribe?.();
  };
  const revealContext = () => {
    const pending = pendingContextFocus,
      panel = contextSlot.current;
    if (!pending || !panel?.handle || pending.view !== panel.state.view || !isCurrent()) return;
    if (panel.member.available() < minContextRows()) return;
    const bounds = panel.handle.getBounds?.();
    if (bounds?.height !== 0) pending.restore(panel.handle);
    // A different focus owner wins permanently, not merely until resize.
    cancelPendingContextFocus();
  };
  const contextSlot = createPinnedDockSlot<ContextState>({
    mount: (place, state) =>
      mountOverlay(
        tui,
        state.view,
        stackedOverlayOptions(place, {
          width: () => state.view.preferredWidth(Math.max(1, tui.terminal.columns - 4)),
          minRows: minContextRows,
          fitPainted: true,
          nonCapturing: true,
          onReveal: () => {
            if (contextSlot.current?.state === state) revealContext();
          },
          onHide: () => state.view.resetPointer(),
          onMove: () => state.view.resetPointer(),
          // A dialog took the keyboard: a delayed focus request is over.
          onDialog: cancelPendingContextFocus,
        }),
      ),
    beforeHide: cancelPendingContextFocus,
    cleanup: (state) => [() => state.view.dispose()],
  });
  const reportContext = (note: string) => {
    if (ctx.hasUI) ctx.ui.notify(contextSummary(contextSnapshot(), note, thresholds), "info");
  };
  const showContext = (focus: boolean) => {
    if (!isCurrent() || tui.mode !== "fullscreen") return;
    const panel = contextSlot.pin((place) => {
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
        close: contextSlot.hide,
        isFocused: () => contextSlot.current?.handle?.isFocused() === true,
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
    });
    if (focus) {
      cancelPendingContextFocus();
      pendingContextFocus = {
        view: panel.state.view,
        restore: panel.member.captureRevealFocus(),
      };
    }
    contextSlot.mount();
    if (!focus) return;
    if (dialogHasKeyboard(tui)) {
      cancelPendingContextFocus();
      return reportContext("Context is pinned and shows once the open dialog is answered.");
    }
    const handle = panel.handle;
    const painted = handle?.getBounds?.()?.height;
    const canFocus =
      painted === undefined ? panel.member.paintBounds().room >= minContextRows() : painted > 0;
    if (canFocus) handle?.focus();
    if (handle?.isFocused()) return cancelPendingContextFocus();

    // Only an explicit off-screen request needs to watch for intervening input.
    unsubscribeContextInput = ctx.ui.onTerminalInput?.((data) => {
      if (data && !isKeyRelease(data)) cancelPendingContextFocus();
      return undefined;
    });
    if (!unsubscribeContextInput) cancelPendingContextFocus();
    if (ctx.hasUI)
      ctx.ui.notify(
        contextSummary(
          contextSnapshot(),
          `Context is pinned but needs at least ${minContextRows()} free rows. Close another panel or enlarge the terminal; later input cancels delayed keyboard focus.`,
          thresholds,
        ),
        "info",
      );
  };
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
      if (tui.mode === "fullscreen") showContext(focus);
      else reportContext(SEE_PANEL);
    },
    closeCost() {
      if (isCurrent() && costSlot.current) costSlot.hide();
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
      else showContext(false);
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
