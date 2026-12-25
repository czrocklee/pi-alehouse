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
  focusSlot,
  retireIfUnused,
  slotTarget,
  type FocusHost,
} from "./dock-focus.ts";
import {
  dialogHoldsKeyboard,
  focusedComponent,
  joinDock as joinColumn,
  queueDialogFocus,
  stackedOverlayOptions,
  type StackHost,
} from "./internal/dock.mjs";
import { mountOverlay as mountNativeOverlay } from "./internal/overlay-mount.mjs";
import { resolveTuiRenderer } from "./internal/tui-renderer-identity.mjs";

type Renderer = FocusHost & {
  getFocusedComponent?(): Component | null;
  mouseCapture?: { component?: unknown };
  mousePressTarget?: { component?: unknown };
  clearComponentMouseGesture?(): void;
  containsComponent?(root: Component, component: unknown): boolean;
};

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
function guardOverlay(host: Renderer, component: Component) {
  let handle: OverlayHandle | undefined;
  let aside = false;
  /** It opened, or Pi focused it, while a dialog had the keyboard. */
  let wantsFocus = false;
  let queued = false;
  let released = false;
  let covers: Set<Component> | undefined;
  const onDialog = (): boolean => {
    try {
      if (!dialogHoldsKeyboard(host)) return false;
      // Pi removes an overlay before it asks the others where focus can go.
      // The outgoing focus is still a Joinery overlay, not an inline dialog.
      const focused = host.getFocusedComponent?.();
      return !focused || !covers?.has(focused);
    } catch {
      return false; // Unknown host state is no dialog.
    }
  };
  /** A press or drag Pi holds for the overlay ends as it steps aside, as Pi
   * ends one when the terminal loses focus: none of it reaches a hidden view. */
  const dropGesture = () => {
    try {
      const ours = (target: unknown) =>
        target !== undefined &&
        (target === component || host.containsComponent?.(component, target) === true);
      if (
        (ours(host.mouseCapture?.component) || ours(host.mousePressTarget?.component)) &&
        typeof host.clearComponentMouseGesture === "function"
      )
        host.clearComponentMouseGesture();
    } catch {
      // Unknown pointer internals: Pi's own gesture rules apply.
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
    if (host.overlayStack?.some((entry) => entry.component === focused)) {
      wantsFocus = false;
      return;
    }
    // Pi records the overlay a dialog took the keyboard from; it returns it
    // only on the next key. Return it now, with the frame that shows it.
    const restore = host.overlayFocusRestore;
    const blocked =
      restore?.status === "blocked" &&
      restore.overlay.component === component &&
      restore.blockedBy !== focused;
    if (wantsFocus || blocked) current.focus();
    wantsFocus = false;
  };
  return {
    /** `placement` with the dialog check in front of its own `visible`. */
    placement(placement: OverlayOptions | undefined): OverlayOptions {
      const target = placement ?? {};
      const visible = (columns: number, rows: number): boolean => {
        const now = onDialog();
        if (now && !aside) dropGesture();
        if (aside && !now && !queued) {
          queued = true;
          queueDialogFocus(host, reveal, wantsFocus ? component : undefined);
        }
        aside = now;
        if (now) return false;
        return target.visible ? target.visible(columns, rows) : true;
      };
      return new Proxy(target, {
        get: (object, key) => (key === "visible" ? visible : (Reflect.get(object, key) as unknown)),
      });
    },
    /** The handle Pi returned; its `hide` also ends the guard. */
    mount(mounted: OverlayHandle): OverlayHandle {
      // Pi focuses a capturing overlay only if it is visible when shown.
      if (aside) wantsFocus = true;
      // A host without input listeners has no keys to hold back.
      if (typeof host.addInputListener !== "function") {
        handle = mounted;
        return mounted;
      }
      let coordinator: ReturnType<typeof coordinate>;
      try {
        coordinator = coordinate(host);
      } catch (error) {
        // Without the listener it would cover a dialog unguarded.
        mounted.hide();
        throw error;
      }
      handle = mounted;
      covers = coordinator.covers;
      covers.add(component);
      const release = () => {
        if (released) return;
        released = true;
        coordinator.covers.delete(component);
        retireIfUnused(host, coordinator);
      };
      return {
        ...mounted,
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

function openingDialog(host: Renderer) {
  try {
    const dialog = host.getFocusedComponent?.();
    if (!dialog || !dialogHoldsKeyboard(host)) return;
    const slot = focusSlot(host, dialog);
    if (slot) return { dialog, slot };
  } catch {
    // Unknown renderer internals: keep Pi's own behavior.
  }
}

/** Pi seeds preFocus from the opening dialog and never updates it on focus(). */
function withDialogReturn(
  host: Renderer,
  view: Component,
  placement: OverlayOptions | undefined,
  mounted: OverlayHandle,
  { dialog, slot }: NonNullable<ReturnType<typeof openingDialog>>,
): OverlayHandle {
  const entries = host.overlayStack;
  if (!Array.isArray(entries)) return mounted;
  const matches = entries.filter(
    (entry) => entry.component === view && entry.options === placement,
  );
  const entry = matches.length === 1 ? matches[0] : undefined;
  if (!entry || entry.preFocus !== dialog) return mounted;
  return {
    ...mounted,
    hide() {
      try {
        if (
          host.overlayStack?.includes(entry) &&
          entry.preFocus === dialog &&
          host.isComponentMounted?.(dialog) === false
        ) {
          // Repair only our entry. Pi still decides whether to restore focus.
          entry.preFocus = slotTarget(host, slot);
        }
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
  const dialog = openingDialog(host);
  const guard = placement?.nonCapturing ? undefined : guardOverlay(host, view);
  const shown = guard ? guard.placement(placement) : placement;
  const native = mountNativeOverlay(tui, view, shown);
  const mounted = dialog ? withDialogReturn(host, view, shown, native, dialog) : native;
  return guard ? guard.mount(mounted) : mounted;
}

/** Mount a non-capturing dock that can take the keyboard later. Forward
 * the view's focused changes to onFocusChange; immediate and deferred requests
 * must use this handle's focus so hide can return the keyboard first. */
export function mountPassiveDock(
  tui: TUI,
  view: Component & Focusable,
  member: ReturnType<typeof joinDock>,
  layout: Omit<Parameters<typeof stackedOverlayOptions>[1], "nonCapturing">,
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
        { passive: true },
      );
    }
  } catch (error) {
    handle.hide();
    throw error;
  }
  return {
    getBounds: handle.getBounds?.bind(handle),
    isHidden: () => handle.isHidden?.() ?? false,
    isFocused: () => handle.isFocused(),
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
  // A host without input listeners has no keys to hold back.
  if (typeof renderer.addInputListener !== "function") return member;
  let coordinator: ReturnType<typeof coordinate>;
  try {
    coordinator = coordinate(renderer);
  } catch (error) {
    member.leave();
    throw error;
  }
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
