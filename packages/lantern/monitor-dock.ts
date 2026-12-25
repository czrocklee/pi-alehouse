import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, OverlayHandle, TUI } from "@earendil-works/pi-tui";
import { isKeyRelease } from "@earendil-works/pi-tui";
import {
  dialogHasKeyboard,
  joinDock,
  mountOverlay,
  stackedOverlayOptions,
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

/** A captured release can arrive at the old position before the next paint. */
export function dockPlacement(tui: TUI, bottom: number): string {
  return `${bottom}:${tui.terminal.rows}:${tui.terminal.columns}`;
}

export function createPinnedDockSlot<T>(
  tui: TUI,
  isCurrent: () => boolean,
  slot: {
    mount: (member: StackMember, state: T) => OverlayHandle;
    beforeHide?: () => void;
    cleanup: (state: T) => Array<(() => void) | undefined>;
  },
) {
  let active: { member: ReturnType<typeof joinDock>; state: T; handle?: OverlayHandle } | undefined;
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

interface InspectorView extends Component {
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
  let pending: ((handle: OverlayHandle) => void) | undefined;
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
    if (panel.handle.getBounds?.()?.height !== 0 && options.canFocus?.() !== false)
      pending(panel.handle);
    // A different focus owner wins permanently, not merely until resize.
    cancelFocus();
  };
  const slot = createPinnedDockSlot<T>(tui, isCurrent, {
    mount: (place, state) =>
      mountOverlay(
        tui,
        state.view,
        stackedOverlayOptions(place, {
          width: () => state.view.preferredWidth(Math.max(1, tui.terminal.columns - 4)),
          minRows,
          fitPainted: true,
          nonCapturing: true,
          onReveal: () => reveal(state),
          onHide: () => state.view.resetPointer(),
          onMove: () => state.view.resetPointer(),
          onDialog: cancelFocus,
        }),
      ),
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
      if (focus) pending = panel.member.captureRevealFocus();
      slot.mount();
      if (!focus) return;
      if (dialogHasKeyboard(tui)) {
        cancelFocus();
        return report(`${name} is pinned and shows once the open dialog is answered.`);
      }
      const handle = panel.handle;
      const painted = handle?.getBounds?.()?.height;
      const canFocus =
        painted === undefined ? panel.member.paintBounds().room >= minRows() : painted > 0;
      if (canFocus) handle?.focus();
      if (isFocused()) return cancelFocus();

      // Only an explicit off-screen request needs to watch for intervening input.
      unsubscribeInput = ctx.ui.onTerminalInput?.((data) => {
        if (data && !isKeyRelease(data)) cancelFocus();
        return undefined;
      });
      if (!unsubscribeInput) cancelFocus();
      report(
        `${name} is pinned but needs at least ${minRows()} free rows. Close another panel or enlarge the terminal. Later input cancels delayed keyboard focus. To unpin, choose Lantern's ${name} command in Pi's picker and append "close".`,
      );
    },
  };
}
