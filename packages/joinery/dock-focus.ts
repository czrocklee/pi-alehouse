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
  getMountedRoots?(): readonly Component[];
};
type Slot = Component & { readonly children?: readonly Component[] };
type ReturnFocus = { component: Component | null; entry?: Entry };
type Dock = {
  handle: OverlayHandle;
  visible: (entry?: Entry) => boolean;
  displaced?: ReturnFocus;
  receivingReturn?: boolean;
  entry?: Entry;
  slot?: Slot;
};
/** One per renderer: the docks whose focus it manages, the custom
 * docks in the column (`members`), and the capturing overlays mounted through
 * Joinery (`covers`). Every one of them steps aside for a dialog. */
export type Coordinator = {
  docks: Map<Component, Dock>;
  takingFocus?: Component;
  members: Set<object>;
  covers: Set<Component>;
  unsubscribe: () => void;
};

function registry(): WeakMap<object, Coordinator> {
  const globals = globalThis as typeof globalThis & { [REGISTRY]?: WeakMap<object, Coordinator> };
  return (globals[REGISTRY] ??= new WeakMap());
}

function isVisible(dock: Dock): boolean {
  return !dock.handle.isHidden() && dock.visible(dock.entry);
}

function isComponent(value: unknown): value is Component {
  return (
    !!value &&
    typeof (value as Component).render === "function" &&
    typeof (value as Component).invalidate === "function"
  );
}

/** Pi replaces the sole child of the editor slot for dialogs and custom editors.
 * Keep the slot, not a detached editor. An ambiguous layout has no safe substitute. */
export function focusSlot(host: FocusHost, component: Component): Slot | undefined {
  try {
    if (!host.isComponentMounted?.(component)) return;
    const pending: Slot[] = [...(host.getMountedRoots?.() ?? [])];
    const seen = new Set<Slot>();
    let slot: Slot | undefined;
    while (pending.length) {
      const parent = pending.pop()!;
      if (seen.has(parent)) continue;
      seen.add(parent);
      const children = parent.children;
      if (!children?.length) continue;
      if (children.includes(component)) {
        if (slot || children.length !== 1) return;
        slot = parent;
      } else pending.push(...children);
    }
    return slot;
  } catch {
    return undefined;
  }
}

export function slotTarget(host: FocusHost, slot?: Slot): Component | null {
  if (slot?.children?.length !== 1 || !host.isComponentMounted?.(slot)) return null;
  const child = slot.children[0];
  return child?.handleInput && host.isComponentMounted(child) ? child : null;
}

function openingSlot(host: FocusHost) {
  // The root may already be detached. A dock below us saw its slot
  // before the editor was replaced and may be hidden when we close.
  const chain = focusOrigin(host) ?? [];
  const docks = registry().get(host)?.docks;
  for (const item of chain) {
    if (!isComponent(item)) continue;
    const slot = docks?.get(item)?.slot;
    if (slot) return slot;
  }
  const root = chain.at(-1);
  return isComponent(root) ? focusSlot(host, root) : undefined;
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
  // Pi retargets removed overlays, but not a replaced root component.
  if (root && host.isComponentMounted?.(root) === false) return slotTarget(host, dock?.slot);
  return root;
}

function releaseFocus(host: FocusHost, owner: Dock) {
  const target = previousVisibleFocus(host, owner, true);
  if (target === undefined) return owner.handle.unfocus();
  // Pi calls the recipient's setter before removing the outgoing dock. Its
  // presence in the stack cannot tell a return from an unrelated handoff.
  const recipient = target && registry().get(host)?.docks.get(target);
  if (recipient) recipient.receivingReturn = true;
  try {
    owner.handle.unfocus({ target });
  } finally {
    if (recipient) delete recipient.receivingReturn;
  }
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
  if (!host.overlayStack?.includes(overlay) || !isDockPlacement(host, overlay.options)) return;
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
  let releaseHandoff: ReturnType<typeof retirePendingRestore>;
  function listener(data: string) {
    try {
      // Pi focuses a dialog before painting it. Drop keys only while our
      // panels still cover it, then leave the dialog's input to Pi.
      if (dialogHoldsKeyboard(host)) {
        if (!covered()) return;
        host.requestRender();
        return { consume: true };
      }
      // Repair only our focus before Pi dispatches the original key.
      const focused = focusedComponent(host);
      if (
        releaseHandoff &&
        focused === releaseHandoff.overlay.component &&
        host.overlayStack?.includes(releaseHandoff.overlay) &&
        host.isComponentMounted?.(releaseHandoff.editor) !== false &&
        inLastFrame(host, focused) === false
      ) {
        if (isKeyRelease(data)) return;
        host.clearOverlayFocusRestoreFor?.(releaseHandoff.overlay);
        host.setFocus(releaseHandoff.editor);
        releaseHandoff = undefined;
        return;
      }
      const own =
        focused === undefined
          ? [...docks.values()].find((dock) => dock.handle.isFocused())
          : isComponent(focused) && docks.get(focused);
      if (own) {
        if (!isVisible(own)) releaseFocus(host, own);
        return;
      }
      if (focused === undefined) return;
      const entry = host.overlayStack?.find((item) => item.component === focused);
      if (!entry) {
        releaseHandoff = retirePendingRestore(host, focused, data);
        if (releaseHandoff) queueMicrotask(() => (releaseHandoff = undefined));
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

/** Factory docks focus on visible mount; passive docks wait for a request.
 * A reveal alone never requests focus.
 * Dispose before hiding so the native preFocus chain is still available. */
export function createDockFocus(tui: TUI, component: Component) {
  const renderer = () => (resolveTuiRenderer(tui) ?? tui) as FocusHost;
  let mounted: { host: FocusHost; coordinator: Coordinator; dock: Dock } | undefined;
  let disposed = false;
  let suspended: "dialog" | "dock" | Entry | undefined;
  function focus(explicit: boolean) {
    if (!mounted || mounted.host !== renderer()) return;
    const { host, coordinator, dock } = mounted;
    if (dock.handle.isFocused() || !isVisible(dock)) return;
    // The mount already has Pi's opening chain. Only an explicit handoff can
    // displace a different recipient, and only a successful one is recorded.
    const previous = explicit ? focusedComponent(host) : undefined;
    const entry = previous
      ? host.overlayStack?.find((item) => item.component === previous)
      : undefined;
    coordinator.takingFocus = component;
    try {
      dock.handle.focus();
    } finally {
      delete coordinator.takingFocus;
      // Pi can throw scheduling a repaint after it has moved the keyboard.
      if ((isComponent(previous) || previous === null) && dock.handle.isFocused()) {
        dock.displaced = { component: previous, entry };
        // A native child inherits our preFocus when we close underneath it.
        // Only rewrite a root: linking back to an overlay could form a cycle.
        if (
          !entry &&
          dock.entry &&
          dock.entry.preFocus !== previous &&
          (previous === null || host.isComponentMounted?.(previous))
        ) {
          dock.entry.preFocus = previous;
          dock.slot = previous ? focusSlot(host, previous) : undefined;
        }
      }
    }
  }
  return {
    mount(handle: OverlayHandle, visible: Dock["visible"], { passive = false } = {}) {
      if (disposed || mounted) return;
      // The public stable reference can forward to a different renderer later.
      // Both listener registration and teardown belong to the mounted renderer.
      const host = renderer();
      const dock: Dock = {
        handle,
        visible,
        entry: host.overlayStack?.find((item) => item.component === component),
        slot: openingSlot(host),
      };
      const coordinator = coordinate(host);
      mounted = { host, coordinator, dock };
      coordinator.docks.set(component, dock);
      if (!passive) focus(false);
    },
    focus: () => focus(true),
    focusChanged(this: void, focused: boolean) {
      if (!mounted) return;
      const { host, coordinator, dock } = mounted;
      const saved = dock.displaced;
      if (!saved) return;
      const restore = host.overlayFocusRestore;
      const dialog =
        restore?.status === "blocked" &&
        restore.overlay.component === component &&
        restore.resume.status === "restore-overlay";
      if (focused) {
        // Pi calls the setter before replacing its restore record. A cancelled
        // dialog return must not survive into an unrelated focus interval.
        const cancelled =
          suspended === "dialog"
            ? !dialog
            : suspended === "dock"
              ? !dock.receivingReturn
              : suspended && host.overlayStack?.includes(suspended) && !suspended.hidden;
        if (cancelled) delete dock.displaced;
        suspended = undefined;
        return;
      }
      if (dialog) {
        suspended = "dialog";
        return;
      }
      if (coordinator.takingFocus && coordinator.takingFocus !== saved.component) {
        suspended = "dock";
        return;
      }
      // showOverlay inserts a capturing child before it blurs the parent.
      // A passive pin with the same preFocus is not a keyboard handoff.
      const child = host.overlayStack?.at(-1);
      if (child?.preFocus === component && !child.options?.nonCapturing && child !== saved.entry)
        suspended = child;
      else delete dock.displaced;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      if (!mounted) return;
      const { host, coordinator, dock } = mounted;
      mounted = undefined;
      try {
        const { entry } = dock;
        const root = entry?.preFocus;
        if (
          entry &&
          root &&
          !host.overlayStack?.some((item) => item.component === root) &&
          host.isComponentMounted?.(root) === false
        ) {
          entry.preFocus = slotTarget(host, dock.slot);
        }
        if (host === renderer() && dock.handle.isFocused()) releaseFocus(host, dock);
      } finally {
        coordinator.docks.delete(component);
        retireIfUnused(host, coordinator);
      }
    },
  };
}
