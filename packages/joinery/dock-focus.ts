import {
  isKeyRelease,
  type Component,
  type OverlayHandle,
  type OverlayOptions,
  type TUI,
} from "@earendil-works/pi-tui";
import {
  columnInLastFrame,
  dialogHoldsKeyboard,
  focusedComponent,
  focusOrigin,
  inLastFrame,
  isDockPlacement,
} from "./internal/dock.mjs";
import { resolveTuiRenderer } from "./internal/tui-renderer-identity.mjs";

const REGISTRY = Symbol.for("pi-alehouse:joinery:dock-focus:v1");

type Entry = {
  component: Component;
  preFocus: Component | null;
  hidden: boolean;
  bounds?: { height: number };
  options?: OverlayOptions;
};
// Optional Pi 1.10.0 renderer details, not part of Joinery's host API.
type FocusRestore =
  | { status: "inactive" }
  | { status: "eligible"; overlay: Entry }
  | {
      status: "blocked";
      overlay: Entry;
      blockedBy: Component;
      resume: { status: "restore-overlay" | "focus-target" };
    };
export type FocusHost = TUI & {
  overlayStack?: Entry[];
  overlayFocusRestore?: FocusRestore;
  clearOverlayFocusRestoreFor?(entry: Entry): void;
  getTopmostVisibleOverlay?(): Entry | undefined;
  isComponentMounted?(component: Component): boolean;
};
type ReturnFocus = { component: Component | null; entry?: Entry };
type Dock = { handle: OverlayHandle; visible: () => boolean; displaced?: ReturnFocus };
/** One per renderer: the factory docks whose focus it manages, the custom
 * docks in the column (`members`), and the capturing overlays mounted through
 * Joinery (`covers`). Every one of them steps aside for a dialog. */
export type Coordinator = {
  docks: Map<Component, Dock>;
  members: Set<object>;
  covers: Set<Component>;
  unsubscribe: () => void;
};

function registry(): WeakMap<object, Coordinator> {
  const globals = globalThis as typeof globalThis & { [REGISTRY]?: WeakMap<object, Coordinator> };
  return (globals[REGISTRY] ??= new WeakMap());
}

function isVisible(dock: Dock): boolean {
  return !dock.handle.isHidden() && dock.visible();
}

function isComponent(value: unknown): value is Component {
  return (
    !!value &&
    typeof (value as Component).render === "function" &&
    typeof (value as Component).invalidate === "function"
  );
}

function visibleEntry(host: TUI, entry: Entry): boolean | undefined {
  try {
    // A Joinery dock may have natural room but no painted rows during reflow.
    // Apply its input check to return targets as well as the focused panel.
    const dock = registry().get(host)?.docks.get(entry.component);
    if (dock) return isVisible(dock);
    // Pi adds bounds on the first composition, even for an omitted overlay.
    // Explicit open can take focus before that; an empty paint cannot.
    if (isDockPlacement(host, entry.options) && "bounds" in entry && !entry.bounds?.height)
      return false;
    return (
      !entry.hidden && (entry.options?.visible?.(host.terminal.columns, host.terminal.rows) ?? true)
    );
  } catch {
    return undefined; // Unknown geometry is neither a safe target nor proof of a hidden owner.
  }
}

function previousVisibleFocus(
  host: FocusHost,
  dock: Dock | undefined,
  captureBeforeRoot = false,
): Component | null | undefined {
  const entries = host.overlayStack;
  if (!Array.isArray(entries)) return undefined;
  // Explicit focus does not update Pi's preFocus. Prefer the actual displaced
  // recipient only if it survives. Never revive a closed overlay as a root.
  const saved = dock?.displaced;
  if (saved) {
    if (saved.entry) {
      if (entries.includes(saved.entry) && visibleEntry(host, saved.entry)) return saved.component;
    } else if (saved.component === null || host.isComponentMounted?.(saved.component)) {
      return saved.component;
    }
  }
  // Pi retargets the opening chain when an overlay is removed.
  const origin = focusOrigin(host);
  if (
    !origin ||
    !origin.every(isComponent) ||
    !entries.some((entry) => entry.component === origin[0])
  )
    return undefined;
  let root: Component | null = null;
  for (const component of origin.slice(1)) {
    const entry = entries.find((item) => item.component === component);
    if (!entry) {
      root = component; // Pi's own non-overlay focus origin.
      break;
    }
    if (visibleEntry(host, entry)) return component;
  }
  // Only the default root/empty chain yields to Pi's capturing priority. A
  // live explicit displacement (even to the editor or null) already won above.
  if (captureBeforeRoot && typeof host.getTopmostVisibleOverlay === "function") {
    const capture = host.getTopmostVisibleOverlay();
    // Pi already evaluated native visibility. Never select an owned dock here:
    // its native visibility can disagree with whether it actually painted.
    if (
      capture &&
      entries.includes(capture) &&
      !capture.hidden &&
      !capture.options?.nonCapturing &&
      !isDockPlacement(host, capture.options)
    )
      return capture.component;
  }
  return root;
}

function releaseFocus(host: FocusHost, owner: Dock) {
  const target = previousVisibleFocus(host, owner, true);
  if (target === undefined) owner.handle.unfocus();
  else owner.handle.unfocus({ target });
}

/** Pi can restore an overlay on the key that follows a dialog in the same
 * input batch. A blocked dock has not yet regained focus in a stable frame;
 * an eligible one may have stepped aside while the editor had focus. */
function retirePendingRestore(host: FocusHost, focused: unknown, data: string) {
  const restore = host.overlayFocusRestore;
  if (!restore || restore.status === "inactive") return;
  if (
    restore.status === "blocked" &&
    (restore.blockedBy === focused || restore.resume.status !== "restore-overlay")
  )
    return;
  const { overlay } = restore;
  if (
    !host.overlayStack?.includes(overlay) ||
    !isDockPlacement(host, overlay.options) ||
    dialogHoldsKeyboard(host)
  )
    return;
  const dock = registry().get(host)?.docks.get(overlay.component);
  if (
    restore.status === "eligible" &&
    inLastFrame(host, overlay.component) !== false &&
    (!dock || isVisible(dock))
  )
    return;
  // Pi can restore the dock before filtering a Kitty release. Keep the
  // actual editor for this batch, not the dock's possibly stale preFocus.
  if (
    isKeyRelease(data) &&
    isComponent(focused) &&
    !focused.wantsKeyRelease &&
    !overlay.component.wantsKeyRelease
  )
    return { overlay, editor: focused };
  // Custom docks have no factory handle. Clear only this native restore.
  if (host.clearOverlayFocusRestoreFor) host.clearOverlayFocusRestoreFor(overlay);
  else dock?.handle.unfocus();
}

export function coordinate(host: FocusHost): Coordinator {
  const all = registry();
  const existing = all.get(host);
  if (existing) return existing;
  const docks = new Map<Component, Dock>();
  const members = new Set<object>();
  const covers = new Set<Component>();
  /** A Joinery panel is on screen, where the dialog will paint or over it. */
  const covered = () =>
    columnInLastFrame(host) === true ||
    [...covers].some((component) => inLastFrame(host, component) === true);
  let provisional: ReturnType<typeof retirePendingRestore>;
  function listener(data: string) {
    // Pi moves the keyboard to a dialog in the editor's place before it
    // paints it. Until the next frame takes Joinery's panels away, a key was
    // meant for what the screen still shows: drop it, and repaint. (Pi's
    // fullscreen viewport takes mouse and focus input before this listener.)
    try {
      if (dialogHoldsKeyboard(host) && covered()) {
        host.requestRender();
        return { consume: true };
      }
    } catch {
      // Unsupported host geometry must not fail or consume native input.
    }
    // Otherwise never consume or replay input. Fix only focus we own
    // before Pi dispatches the original key. Its own viewport listeners still run.
    try {
      const focused = focusedComponent(host);
      if (
        provisional &&
        focused === provisional.overlay.component &&
        host.overlayStack?.includes(provisional.overlay) &&
        host.isComponentMounted?.(provisional.editor) !== false &&
        inLastFrame(host, focused) === false
      ) {
        if (isKeyRelease(data)) return;
        host.clearOverlayFocusRestoreFor?.(provisional.overlay);
        host.setFocus(provisional.editor);
        provisional = undefined;
        return;
      }
      const own = isComponent(focused)
        ? docks.get(focused)
        : focused === undefined
          ? [...docks.values()].find((dock) => dock.handle.isFocused())
          : undefined;
      if (own) {
        if (!isVisible(own)) releaseFocus(host, own);
        return;
      }
      if (focused === undefined) return;
      const entry = host.overlayStack?.find((item) => item.component === focused);
      if (!entry) {
        provisional = retirePendingRestore(host, focused, data);
        if (provisional) queueMicrotask(() => (provisional = undefined));
        return;
      }
      if (isDockPlacement(host, entry.options) && visibleEntry(host, entry) === false) {
        const target = previousVisibleFocus(host, undefined, true);
        host.clearOverlayFocusRestoreFor?.(entry);
        if (target !== undefined) host.setFocus(target);
        return;
      }
      // Pi's hidden-overlay fallback first tries a visible capturing overlay,
      // then dispatches to preFocus without checking it. Intervene only if
      // that second branch would route this key into our invisible panel.
      const next = entry.preFocus && docks.get(entry.preFocus);
      if (
        next &&
        !isVisible(next) &&
        visibleEntry(host, entry) === false &&
        typeof host.getTopmostVisibleOverlay === "function" &&
        !host.getTopmostVisibleOverlay()
      ) {
        const target = previousVisibleFocus(host, next);
        if (target !== undefined) host.setFocus(target);
      }
    } catch {
      // Unsupported host geometry must not fail or consume native input.
    }
    return undefined;
  }
  let unsubscribe: () => void;
  try {
    unsubscribe = host.addInputListener(listener);
  } catch (error) {
    // Registration may have reached the renderer but not returned its disposer.
    // The public API can remove this exact listener without touching its peers.
    try {
      host.removeInputListener(listener);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Could not register Joinery dock focus", {
        cause: cleanupError,
      });
    }
    throw error;
  }
  const next = { docks, members, covers, unsubscribe };
  all.set(host, next);
  return next;
}

/** Drop the renderer's coordinator and its listener once nothing uses it. */
export function retireIfUnused(host: FocusHost, coordinator: Coordinator): void {
  if (coordinator.docks.size || coordinator.members.size || coordinator.covers.size) return;
  if (registry().get(host) === coordinator) registry().delete(host);
  coordinator.unsubscribe();
}

/** Mount a non-capturing native overlay, then explicitly focus it if visible.
 * Later reveals are passive; a visible panel can be focused on explicit request.
 * Dispose before hiding so the native preFocus chain is still available. */
export function createDockFocus(tui: TUI, component: Component) {
  const renderer = () => (resolveTuiRenderer(tui) ?? tui) as FocusHost;
  let mounted: { host: FocusHost; coordinator: Coordinator; dock: Dock } | undefined;
  let disposed = false;
  function focus(explicit: boolean) {
    if (!mounted || mounted.host !== renderer()) return;
    const { host, dock } = mounted;
    if (dock.handle.isFocused() || !isVisible(dock)) return;
    // The mount already has Pi's opening chain. Only an explicit handoff can
    // displace a different recipient, and only a successful one is recorded.
    const previous = explicit ? focusedComponent(host) : undefined;
    const entry = previous
      ? host.overlayStack?.find((item) => item.component === previous)
      : undefined;
    dock.handle.focus();
    if ((isComponent(previous) || previous === null) && dock.handle.isFocused()) {
      dock.displaced = entry ? { component: previous, entry } : { component: previous };
    }
  }
  return {
    mount(handle: OverlayHandle, visible: () => boolean) {
      if (disposed || mounted) return;
      // The public stable reference can forward to a different renderer later.
      // Both listener registration and teardown belong to the mounted renderer.
      const host = renderer();
      const coordinator = coordinate(host);
      const dock: Dock = { handle, visible };
      mounted = { host, coordinator, dock };
      coordinator.docks.set(component, dock);
      focus(false);
    },
    focus: () => focus(true),
    blur() {
      // The return target belongs only to the explicit handoff that displaced it.
      // A later native unfocus can give us the keyboard without a focus request.
      if (mounted) delete mounted.dock.displaced;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (!mounted) return;
      const { host, coordinator, dock } = mounted;
      mounted = undefined;
      try {
        if (host === renderer() && dock.handle.isFocused()) releaseFocus(host, dock);
      } finally {
        coordinator.docks.delete(component);
        retireIfUnused(host, coordinator);
      }
    },
  };
}
