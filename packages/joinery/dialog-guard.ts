import type {
  Component,
  Focusable,
  OverlayHandle,
  OverlayOptions,
  TUI,
} from "@earendil-works/pi-tui";
import {
  coordinate,
  createDockFocus,
  newestOverlayFor,
  openingSlot,
  overlayFor,
  releaseCover,
  repairFocusReturn,
  retireIfUnused,
  takeChildOpening,
  type FocusHost,
  type FocusSlot,
} from "./dock-focus.ts";
import {
  bindDockDialog,
  focusedComponent,
  isDockPlacement,
  queueDialogFocus,
  type StackHost,
} from "./internal/dock.mjs";
import {
  canReturnToPanel,
  dialogHoldsKeyboard,
  dropOverlayGesture,
  joinColumn,
  stackedOverlayOptions,
} from "./internal/pi-keyboard.ts";
import { mountOverlay as mountNativeOverlay } from "./internal/overlay-mount.mjs";
import { resolveTuiRenderer } from "./internal/tui-renderer-identity.mjs";

type Renderer = FocusHost & {
  getFocusedComponent?(): Component | null;
};

/** Structural hosts may have no keys to hold back. If Pi does, never leave
 * a panel covering a dialog without its guard. */
function guardKeyboard(host: FocusHost, rollback: () => void) {
  if (typeof host.addInputListener !== "function") return;
  try {
    return coordinate(host);
  } catch (error) {
    rollback();
    throw error;
  }
}

/**
 * Dialog priority for one capturing overlay that Joinery mounts.
 *
 * Pi gives a dialog in the editor's place the keyboard before it paints it,
 * and an overlay paints over that place. While such a dialog has the keyboard,
 * the overlay steps aside (its placement reports it not visible), so the next
 * frame shows the dialog; until then the renderer's Joinery listener drops
 * keys. When the overlay comes back, it takes the keyboard again if the dialog
 * took it from it, or if it opened while the dialog had it.
 */
function guardOverlay(
  host: Renderer,
  component: Component,
  placement?: OverlayOptions,
  slot?: FocusSlot,
  opening?: ReturnType<typeof takeChildOpening>,
) {
  const dock = isDockPlacement(host, placement) ? placement : undefined;
  let handle: OverlayHandle | undefined;
  let aside = false;
  /** A capturing overlay opened behind a dialog still has its initial focus request. */
  let wantsFocus = false;
  let queued = false;
  let released = false;
  let covers: Set<Component> | undefined;
  const onDialog = (): boolean => {
    try {
      if (!dialogHoldsKeyboard(host, component)) return false;
      // Pi removes an overlay before it asks the others where focus can go.
      // The outgoing focus is still a Joinery overlay, not an inline dialog.
      const focused = host.getFocusedComponent?.();
      return !focused || !covers?.has(focused);
    } catch {
      return false; // Unknown host state is no dialog.
    }
  };
  /** Back in view: take the keyboard back if it was ours. Runs after layout. */
  const reveal = () => {
    queued = false;
    const current = handle;
    if (!current || released) return;
    if (current.isFocused()) {
      wantsFocus = false;
      return;
    }
    if (current.isHidden() || onDialog()) return;
    const focused = focusedComponent(host);
    // Another overlay has the keyboard now: it is not ours to take.
    if (!canReturnToPanel(host, focused)) {
      wantsFocus = false;
      return;
    }
    // Pi records the overlay a dialog took the keyboard from; it returns it
    // only on the next key. Return it now, with the frame that shows it.
    const restore = host.overlayFocusRestore;
    const blocked =
      restore?.status === "blocked" &&
      restore.resume.status === "restore-overlay" &&
      restore.overlay.component === component &&
      restore.blockedBy !== focused;
    if (wantsFocus || blocked) current.focus();
    wantsFocus = false;
  };
  const checkDialog = () => {
    const now = onDialog();
    if (now && !aside && !dock) dropOverlayGesture(host, component);
    // A dock restores an interrupted owner only after its geometry settles.
    // The guard still owns an opening request made during the dialog.
    if (aside && !now && !queued && (!dock || wantsFocus)) {
      queued = true;
      queueDialogFocus(host, reveal, wantsFocus ? component : undefined);
    }
    aside = now;
    return now;
  };
  const target = placement ?? {};
  const visible = (columns: number, rows: number): boolean => {
    // Only Pi's first check of the inserted entry can witness a handoff.
    // Consume it before callbacks, then verify the parent still has focus.
    const inserted = opening && !handle ? overlayFor(host, component) : undefined;
    const initial = inserted?.options === guarded ? opening : undefined;
    if (initial) opening = undefined;
    if (checkDialog()) return false;
    const shown = target.visible ? target.visible(columns, rows) : true;
    if (initial && shown && focusedComponent(host) === initial.parent) initial.entry = inserted;
    // Pi falls back to preFocus on input without calling the handle. Leave
    // its choice of visible overlays and its later focus restore intact.
    if (!shown && slot && handle?.isFocused()) {
      const entry = overlayFor(host, component);
      if (entry?.options === guarded) repairFocusReturn(host, entry, slot);
    }
    return shown;
  };
  // Proxying the caller's object directly cannot override a frozen visible property.
  const guarded =
    dock ??
    new Proxy<OverlayOptions>(
      {},
      {
        get: (_, key) => (key === "visible" ? visible : (Reflect.get(target, key) as unknown)),
      },
    );
  return {
    placement: guarded,
    /** The handle Pi returned; its `hide` also ends the guard. */
    mount(mounted: OverlayHandle): OverlayHandle {
      // Pi focuses a capturing overlay only if it is visible when shown.
      handle = mounted;
      wantsFocus = dock ? checkDialog() : aside;
      const coordinator = guardKeyboard(host, () => mounted.hide());
      if (!coordinator) return mounted;
      covers = coordinator.covers;
      covers.add(component);
      const entry = newestOverlayFor(host, component);
      const cover = { entry, slot, interrupted: false };
      (coordinator.coverMounts ??= new WeakMap()).set(component, cover);
      const unbind = dock && bindDockDialog(host, dock, checkDialog);
      const release = () => {
        if (released) return;
        released = true;
        unbind?.();
        releaseCover(host, coordinator, component, cover);
      };
      return {
        ...mounted,
        focus() {
          // Pi ignores this for a closed or hidden overlay, even one that still
          // has the keyboard. Only a return it accepts makes Enter the view's again.
          const order = entry?.focusOrder;
          mounted.focus();
          if (entry?.focusOrder !== order && mounted.isFocused()) cover.interrupted = false;
        },
        hide() {
          try {
            mounted.hide();
          } finally {
            release();
          }
        },
      };
    },
  };
}

/** Pi never updates preFocus when a dialog or custom editor replaces the opening root. */
function withRootReturn(
  host: Renderer,
  view: Component,
  placement: OverlayOptions | undefined,
  mounted: OverlayHandle,
  slot: FocusSlot,
): OverlayHandle {
  const entries = host.overlayStack;
  if (!Array.isArray(entries)) return mounted;
  const matches = entries.filter(
    (entry) => entry.component === view && entry.options === placement,
  );
  const entry = matches.length === 1 ? matches[0] : undefined;
  if (!entry) return mounted;
  const repair = () => {
    if (host.overlayStack?.includes(entry)) repairFocusReturn(host, entry, slot);
  };
  return {
    ...mounted,
    setHidden(hidden) {
      if (hidden && mounted.isFocused()) repair();
      mounted.setHidden(hidden);
    },
    unfocus(options) {
      if (!options && mounted.isFocused()) repair();
      mounted.unfocus(options);
    },
    hide() {
      try {
        repair();
      } finally {
        mounted.hide();
      }
    },
  };
}

/**
 * `tui.showOverlay(view, placement)` with Joinery's dialog priority for a
 * capturing overlay: while a dialog in the editor's place has the keyboard,
 * the overlay steps aside, and it takes the keyboard back when it returns if
 * the dialog took it. If Pi throws after inserting the overlay, before it
 * returns a handle, removes that entry and returns only the focus it took,
 * then rethrows. Never removes another overlay.
 */
export function mountOverlay(tui: TUI, view: Component, placement?: OverlayOptions): OverlayHandle {
  const host = (resolveTuiRenderer(tui) ?? tui) as Renderer;
  const slot = openingSlot(host);
  const opening = takeChildOpening(host, view);
  const guard = placement?.nonCapturing
    ? undefined
    : guardOverlay(host, view, placement, slot, opening);
  const shown = guard?.placement ?? placement;
  const native = mountNativeOverlay(tui, view, shown);
  if (opening) delete opening.entry; // A later focus setter is not part of this mount.
  const mounted = slot ? withRootReturn(host, view, shown, native, slot) : native;
  return guard ? guard.mount(mounted) : mounted;
}

/** Mount a non-capturing dock that can take the keyboard later. Forward
 * the view's focused changes to onFocusChange; immediate and deferred requests
 * must use this handle's focus so hide can return the keyboard first. */
export function mountPassiveDock(
  tui: TUI,
  view: Component & Focusable,
  member: ReturnType<typeof joinDock>,
  layout: Omit<Parameters<typeof stackedOverlayOptions>[1], "nonCapturing"> & {
    restoreAfterInterruption?: boolean;
  },
): Pick<OverlayHandle, "hide" | "focus" | "isFocused" | "isHidden" | "getBounds"> & {
  onFocusChange: (focused: boolean) => void;
} {
  const placement = stackedOverlayOptions(member, { ...layout, nonCapturing: true });
  const host = (resolveTuiRenderer(tui) ?? tui) as FocusHost;
  const handle = mountOverlay(tui, view, placement);
  const keyboard = createDockFocus(tui, view);
  const managed = typeof host.addInputListener === "function";
  try {
    if ((resolveTuiRenderer(tui) ?? tui) !== host)
      throw new Error("Renderer changed while mounting the dock");
    if (managed) {
      keyboard.mount(
        handle,
        (entry) => {
          if (!placement.visible()) return false;
          if (!entry) return true;
          return "bounds" in entry ? member.isPainted() !== false : member.predecessorsMeasured;
        },
        { passive: true, restoreAfterInterruption: layout.restoreAfterInterruption },
      );
    }
  } catch (error) {
    handle.hide();
    throw error;
  }
  return {
    getBounds: handle.getBounds?.bind(handle),
    isHidden: () => handle.isHidden?.() ?? false,
    isFocused: () => handle.isFocused() && keyboard.acceptsInput(),
    focus: managed ? keyboard.focus : () => handle.focus(),
    onFocusChange: keyboard.focusChanged,
    hide() {
      try {
        keyboard.dispose();
      } finally {
        handle.hide();
      }
    },
  };
}

/**
 * Take the next place up the dock column, as `joinDock` from the internal
 * column does, and hold back keys for a dialog while the dock is on screen:
 * Joinery's listener for the renderer stays while any member remains. Keep the
 * member while the panel is logically open; `leave` gives the place up.
 */
export function joinDock(host: StackHost): ReturnType<typeof joinColumn> {
  const member = joinColumn(host);
  const renderer = (resolveTuiRenderer(host) ?? host) as FocusHost;
  const coordinator = guardKeyboard(renderer, () => member.leave());
  if (!coordinator) return member;
  const token = {};
  coordinator.members.add(token);
  const leave = member.leave.bind(member);
  member.leave = () => {
    if (!coordinator.members.delete(token)) return;
    try {
      retireIfUnused(renderer, coordinator);
    } finally {
      leave();
    }
  };
  return member;
}

/**
 * Whether a dialog in the editor's place has the keyboard now, such as Pi's
 * confirm or another extension's selector. Joinery's panels step aside
 * meanwhile; a consumer can say so instead of reporting a lack of room.
 */
export function dialogHasKeyboard(tui: TUI): boolean {
  try {
    return dialogHoldsKeyboard(resolveTuiRenderer(tui) ?? tui);
  } catch {
    return false;
  }
}
