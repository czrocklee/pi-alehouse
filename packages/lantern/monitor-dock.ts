import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, Focusable, TUI } from "@earendil-works/pi-tui";
import { isKeyRelease, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  createPanelCloseControl,
  createPanelTextSelection,
  dialogHasKeyboard,
  joinDock,
  mountPassiveDock,
  onPanelAppearanceChange,
  panelChrome,
  type ClickTarget,
  type KeyHint,
  type StackMember,
} from "../joinery/controls.ts";

/** Finish teardown without masking its first failure. */
export function runCleanups(...actions: Array<(() => void) | undefined>): void {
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

/** Stats must retire every observer without surfacing renderer failures. */
export function bestEffort(...actions: Parameters<typeof runCleanups>): void {
  try {
    runCleanups(...actions);
  } catch {
    // All actions have run, even when the host has already shut down.
  }
}

export const panelSize = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

/** Keep the theme live: Pi can change it between paints. */
export function inspectorFrame<T>(
  component: Pick<Component, "invalidate">,
  options: { tui?: object; theme: Pick<Theme, "fg">; snapshot: () => T },
  requestRender: () => void,
  ellipsis: "" | "…",
) {
  const close = createPanelCloseControl({ host: options.tui, requestRender });
  const selection = createPanelTextSelection({ host: options.tui, component });
  const unwatch = onPanelAppearanceChange(() => component.invalidate());
  const fit = (line: string, width: number): string => {
    const text = truncateToWidth(line, width, ellipsis);
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
  };
  return {
    close,
    selection,
    cleanup: [unwatch, () => close.dispose(), () => selection.dispose()],
    resetPointer() {
      close.reset(false);
      selection.reset();
    },
    fit,
    row(content: string, width: number, right?: string): string {
      const side = panelChrome.side(options.theme);
      return `${side} ${fit(content, width - 4)} ${right ?? side}`;
    },
    read(): T | undefined {
      try {
        return options.snapshot();
      } catch {
        // Provider or tool exceptions can contain sensitive text.
        return undefined;
      }
    },
  };
}

export function escapeHint(back: boolean, run: () => void): KeyHint<ClickTarget> {
  const label = back ? "back" : "close";
  return { key: "Esc", label, role: "escape", action: { name: label, leaves: true, run } };
}

/** A captured release can arrive at the old position before the next paint. */
export function dockPlacement(tui: TUI, bottom: number): string {
  return `${bottom}:${tui.terminal.rows}:${tui.terminal.columns}`;
}

type DockHandle = Omit<ReturnType<typeof mountPassiveDock>, "onFocusChange">;

export function createPinnedDockSlot<T>(
  tui: TUI,
  isCurrent: () => boolean,
  slot: {
    mount: (member: ReturnType<typeof joinDock>, state: T) => DockHandle;
    beforeHide?: () => void;
    cleanup: (state: T) => Array<(() => void) | undefined>;
  },
) {
  let active: { member: ReturnType<typeof joinDock>; state: T; handle?: DockHandle } | undefined;
  const hide = () => {
    const current = active;
    active = undefined;
    if (!current) return;
    runCleanups(
      slot.beforeHide,
      () => current.handle?.hide(),
      ...slot.cleanup(current.state),
      () => current.member.leave(),
      () => tui.requestRender(),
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
    mount() {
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
    },
    hide,
  };
}

interface InspectorView extends Component, Focusable {
  onFocusChange?: (focused: boolean) => void;
  preferredWidth(max: number): number;
  resetPointer(): void;
  dispose(): void;
}

/** Context and Stats pin passively from the footer. Only a command requests the keyboard. */
export function createInspectorDock<T extends { view: InspectorView }>(options: {
  ctx: ExtensionContext;
  tui: TUI;
  name: string;
  isCurrent: () => boolean;
  minRows: () => number;
  report: (note: string) => void;
  create: (place: StackMember, close: () => void, isFocused: () => boolean) => T;
  canFocus?: () => boolean;
}) {
  const { ctx, tui, name, isCurrent, minRows, report } = options;
  let pending: ReturnType<StackMember["captureRevealFocus"]> | undefined;
  let unsubscribeInput: (() => void) | undefined;
  const cancelFocus = () => {
    const unsubscribe = unsubscribeInput;
    pending = unsubscribeInput = undefined;
    unsubscribe?.();
  };
  const reveal = (state: T) => {
    const panel = slot.current;
    if (!pending || !panel?.handle || state !== panel.state || !isCurrent()) return;
    if (panel.member.available() < minRows()) return;
    // A reveal is one-shot, even if the renderer fails after taking focus.
    const request = pending;
    try {
      cancelFocus();
      if (panel.handle.getBounds?.()?.height !== 0 && options.canFocus?.() !== false)
        request(panel.handle);
    } catch (error) {
      try {
        ctx.ui.notify(`${name} focus failed: ${String(error)}`, "error");
      } catch {
        // The renderer may already be shutting down.
      }
    }
  };
  const slot = createPinnedDockSlot<T>(tui, isCurrent, {
    mount(place, state) {
      const handle = mountPassiveDock(tui, state.view, place, {
        width: () => state.view.preferredWidth(Math.max(1, tui.terminal.columns - 4)),
        minRows,
        fitPainted: true,
        onReveal: () => reveal(state),
        onHide: () => state.view.resetPointer(),
        onMove: () => state.view.resetPointer(),
        onDialog: cancelFocus,
      });
      state.view.onFocusChange = handle.onFocusChange;
      return handle;
    },
    beforeHide: cancelFocus,
    cleanup: (state) => [() => state.view.dispose()],
  });
  const isFocused = () => slot.current?.handle?.isFocused() === true;
  return {
    get current() {
      return slot.current;
    },
    isFocused,
    cancelFocus,
    hide: slot.hide,
    show(focus: boolean) {
      if (!isCurrent() || tui.mode !== "fullscreen") return;
      const panel = slot.pin((place) => options.create(place, slot.hide, isFocused));
      cancelFocus();
      const request = focus ? panel.member.captureRevealFocus() : undefined;
      slot.mount();
      if (!request) return;
      if (dialogHasKeyboard(tui))
        return report(`${name} is pinned and shows once the open dialog is answered.`);
      const handle = panel.handle;
      const painted = handle?.getBounds?.()?.height;
      const hasRoom =
        painted === undefined ? panel.member.paintBounds().room >= minRows() : painted > 0;
      if (hasRoom) handle?.focus();
      // An already painted dock can be covered during column reflow. It won't
      // receive a reveal, so don't leave a keyboard request behind.
      if (isFocused() || painted) return;

      // A newly stacked panel can have room but still be waiting for the
      // first measurement of its neighbors. Don't report a shortage then.
      pending = request;
      unsubscribeInput = ctx.ui.onTerminalInput?.((data) => {
        if (data && !isKeyRelease(data)) cancelFocus();
        return undefined;
      });
      if (!unsubscribeInput) cancelFocus();
      if (hasRoom) return;
      report(
        `${name} is pinned but needs at least ${minRows()} free rows. Close another panel or enlarge the terminal. Later input cancels delayed keyboard focus. To unpin, choose Lantern's ${name} command in Pi's picker and append "close".`,
      );
    },
  };
}
