import {
  getKeybindings,
  isKeyRelease,
  matchesKey,
  type Component,
  type Keybinding,
  type OverlayHandle,
  type OverlayOptions,
  type TUI,
} from "@earendil-works/pi-tui";
import {
  columnInLastFrame,
  coversEditor,
  entryInLastFrame,
  focusedComponent,
  focusOrigin,
  inLastFrame,
  isDockPlacement,
} from "./internal/dock.mjs";
import { resolveTuiRenderer } from "./internal/tui-renderer-identity.mjs";
import { dialogHoldsKeyboard, inSlotDialog } from "./internal/pi-keyboard.ts";

const REGISTRY = Symbol.for("pi-alehouse:joinery:dock-focus:v1");

type Entry = {
  component: Component;
  preFocus: Component | null;
  hidden: boolean;
  focusOrder?: number;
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
  /** The last frame Pi wrote. A failed paint leaves the old one, as on screen. */
  currentLayout?: object;
  overlayStack?: Entry[];
  overlayFocusRestore?: FocusRestore;
  clearOverlayFocusRestoreFor?(entry: Entry): void;
  getTopmostVisibleOverlay?(): Entry | undefined;
  isComponentMounted?(component: Component): boolean;
  getMountedRoots?(): readonly Component[];
};
export type FocusSlot = Component & { readonly children?: readonly Component[] };
type ReturnFocus = { component: Component | null; entry?: Entry };
type Dock = {
  handle: OverlayHandle;
  visible: (entry?: Entry) => boolean;
  cancelHint?: () => void;
  displaced?: ReturnFocus;
  receivingReturn?: boolean;
  /** Only opt-in docks revoke input on blur. Each loss invalidates earlier returns. */
  losses?: number;
  interrupted?: boolean;
  lent?: { token: symbol; occupant: Component | undefined };
  borrowed?: symbol;
  entry?: Entry;
  slot?: FocusSlot;
};
/** One per renderer: the docks whose focus it manages, the custom
 * docks in the column (`members`), and the capturing overlays mounted through
 * Joinery (`covers`). Every one of them steps aside for a dialog. */
export type CoverMount = { entry?: Entry; slot?: FocusSlot; interrupted?: boolean };
export type Coordinator = {
  docks: Map<Component, Dock>;
  takingFocus?: Component;
  members: Set<object>;
  covers: Set<Component>;
  /** The newest mount of each cover. Only that mount may change or remove it. */
  coverMounts?: WeakMap<Component, CoverMount>;
  /** Mounts closed after an interruption, but still on screen, with the frame then shown. */
  closingCovers?: Map<Entry, WeakRef<object> | undefined>;
  childOpenings?: WeakMap<Component, ChildOpening>;
  unsubscribe: () => void;
};

function registry(): WeakMap<object, Coordinator> {
  const globals = globalThis as typeof globalThis & { [REGISTRY]?: WeakMap<object, Coordinator> };
  return (globals[REGISTRY] ??= new WeakMap());
}

/** The entry Pi means by a component: it takes the first, even if the same
 * component is mounted again. */
export function overlayFor(host: FocusHost, component: unknown): Entry | undefined {
  return host.overlayStack?.find((entry) => entry.component === component);
}

/** The entry of the mount just made, as Pi appends each one. An older one can
 * still be there while its view, losing focus, is mounted again. */
export function newestOverlayFor(host: FocusHost, component: Component): Entry | undefined {
  return host.overlayStack?.findLast((entry) => entry.component === component);
}

/** Cancel just this view's native restore at the start of blur. Pi hasn't
 * installed the next recipient yet, so unfocus() here would recurse. */
export function interruptPanelFocus(tui: TUI, view: Component): void {
  const host = (resolveTuiRenderer(tui) ?? tui) as FocusHost;
  const cover = registry().get(host)?.coverMounts?.get(view);
  if (cover) cover.interrupted = true;
  const restore = host.overlayFocusRestore;
  if (
    !restore ||
    restore.status === "inactive" ||
    restore.overlay.component !== view ||
    !host.overlayStack?.includes(restore.overlay) ||
    focusedComponent(host) !== view ||
    (restore.status === "blocked" && restore.resume.status !== "restore-overlay")
  )
    return;
  host.clearOverlayFocusRestoreFor?.(restore.overlay);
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
function focusSlot(host: FocusHost, component: Component): FocusSlot | undefined {
  try {
    if (!host.isComponentMounted?.(component)) return;
    const pending: FocusSlot[] = [...(host.getMountedRoots?.() ?? [])];
    const seen = new Set<FocusSlot>();
    let slot: FocusSlot | undefined;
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

function slotTarget(host: FocusHost, slot?: FocusSlot): Component | null {
  if (slot?.children?.length !== 1 || !host.isComponentMounted?.(slot)) return null;
  const child = slot.children[0];
  return child?.handleInput && host.isComponentMounted(child) ? child : null;
}

/** Even with a target, Pi 1.10.0's unfocus() probes every capturing overlay
 * for a fallback. A visible() callback could take the keyboard between the
 * last check and the return. A paired handoff needs no fallback. */
function directReturn(host: FocusHost, outgoing: Entry, target: Component) {
  host.clearOverlayFocusRestoreFor?.(outgoing);
  host.setFocus(target);
  host.requestRender();
}

type ChildOpening = { parent: Component; entry?: Entry };

/** Only the next mount of this child can witness a direct transfer. */
export function takeChildOpening(host: FocusHost, child: Component) {
  const openings = registry().get(host)?.childOpenings;
  const opening = openings?.get(child);
  openings?.delete(child);
  return opening;
}

/** Prepare a one-shot return before mounting a focusable child of the current
 * strict dock. Forward the child's focus setter, then close through this guard
 * (without a handle if mounting threw). A native return alone is not consent. */
export function beginDockChild(tui: TUI, child: Component) {
  const renderer = () => (resolveTuiRenderer(tui) ?? tui) as FocusHost;
  const host = renderer();
  const parent = focusedComponent(host);
  if (!isComponent(parent)) return;
  const coordinator = registry().get(host);
  if (!coordinator) return;
  const dock = coordinator.docks.get(parent);
  if (dock?.losses === undefined || !dock.entry || dock.interrupted || !dock.handle.isFocused())
    return;
  const opening: ChildOpening = { parent };
  (coordinator.childOpenings ??= new WeakMap()).set(child, opening);
  const expected = dock.losses + 1;
  const slot = dock.slot?.children?.[0];
  const { displaced, borrowed } = dock;
  const current = () =>
    renderer() === host &&
    registry().get(host)?.docks.get(parent) === dock &&
    overlayFor(host, parent) === dock.entry &&
    dock.losses === expected &&
    dock.slot?.children?.[0] === slot &&
    (!dock.slot || host.isComponentMounted?.(dock.slot) !== false);
  let entry: Entry | undefined;
  let state: "opening" | "active" | "returning" | "returned" | "rollback" | "invalid" = "opening";
  return {
    focusChanged(focused: boolean) {
      if (focused && state === "opening" && current() && focusedComponent(host) === child) {
        if (opening.entry && overlayFor(host, child) === opening.entry) {
          entry = opening.entry;
          state = "active";
          return;
        }
      }
      // Pi's rollback removes the exact entry before blurring the child.
      if (!focused && state === "returning") state = "returned";
      else if (!focused && state === "active" && entry && !host.overlayStack?.includes(entry))
        state = "rollback";
      else state = "invalid";
    },
    close(handle?: OverlayHandle): boolean {
      // Returning focus can mount this child again. Only this mount is closing.
      const cover = coordinator.coverMounts?.get(child);
      let direct = false;
      try {
        if (
          entry &&
          handle?.isFocused() &&
          renderer() === host &&
          overlayFor(host, child) === entry
        ) {
          // hide() alone prefers any visible capture over the actual parent.
          direct = isVisible(dock) && state === "active" && current();
          const target = direct ? parent : inputTarget(host, dock);
          if (target && handle.isFocused()) {
            if (direct) state = "returning";
            directReturn(host, entry, target);
          }
        }
      } finally {
        // The next key is for the editor, which this child can still cover.
        if (!direct && cover) cover.interrupted = true;
        handle?.hide();
      }
      const returned = state === (handle ? "returned" : "rollback");
      state = "invalid";
      if (
        !returned ||
        !current() ||
        !dock.handle.isFocused() ||
        !entry ||
        host.overlayStack?.includes(entry)
      )
        return false;
      dock.interrupted = false;
      dock.displaced = displaced;
      dock.borrowed = borrowed;
      return true;
    },
  };
}

/** Pi retargets a child to its parent's preFocus when the parent closes first.
 * Remember the slot even when another overlay currently owns the keyboard. */
export function openingSlot(host: FocusHost): FocusSlot | undefined {
  try {
    const chain = focusOrigin(host) ?? [];
    const coordinator = registry().get(host);
    // The root itself can already be gone, e.g. a dialog the parent opened over.
    for (const item of chain) {
      if (!isComponent(item)) continue;
      const slot = coordinator?.docks.get(item)?.slot ?? coordinator?.coverMounts?.get(item)?.slot;
      if (slot) return slot;
    }
    const root = chain.at(-1);
    return isComponent(root) ? focusSlot(host, root) : undefined;
  } catch {
    return undefined;
  }
}

/** Resolve an inherited root at close, never handing a temporary dialog
 * down the chain as the replacement for a detached editor. */
export function repairFocusReturn(host: FocusHost, entry: Entry, slot?: FocusSlot): void {
  const root = entry.preFocus;
  if (!root || overlayFor(host, root) || host.isComponentMounted?.(root) !== false) return;
  if (!dialogHoldsKeyboard(host)) entry.preFocus = slotTarget(host, slot);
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
  if (root && host.isComponentMounted?.(root) === false) {
    const slot =
      dock?.slot ?? (origin[0] && registry().get(host)?.coverMounts?.get(origin[0])?.slot);
    return slotTarget(host, slot);
  }
  return root;
}

function releaseFocus(host: FocusHost, owner: Dock) {
  const target = previousVisibleFocus(host, owner, true);
  if (!owner.handle.isFocused()) return;
  if (target === undefined) return owner.handle.unfocus();
  // Pi calls the recipient's setter before removing the outgoing dock. Its
  // presence in the stack cannot tell a return from an unrelated handoff.
  const recipient = target && registry().get(host)?.docks.get(target);
  const paired =
    recipient?.losses !== undefined &&
    owner.borrowed &&
    recipient.lent?.token === owner.borrowed &&
    !owner.interrupted;
  if (recipient && (recipient.losses === undefined || paired)) recipient.receivingReturn = true;
  try {
    if (target && owner.entry && paired) directReturn(host, owner.entry, target);
    else owner.handle.unfocus({ target });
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

function inputTarget(host: FocusHost, dock: Dock): Component | null {
  if (dock.slot) return slotTarget(host, dock.slot);
  // Custom layouts can mount the editor itself instead of an editor slot.
  const root = focusOrigin(host)?.at(-1);
  return isComponent(root) && root.handleInput && host.getMountedRoots?.().includes(root)
    ? root
    : null;
}

/** Hiding an unrelated overlay can return to its stale preFocus even after
 * Pi's restore was cancelled. Only repair an interrupted dock of our own,
 * before dispatching the original input or at the end of this focus change. */
function returnToSlot(host: FocusHost, dock: Dock) {
  if (
    !dock.interrupted ||
    !dock.entry ||
    !dock.handle.isFocused() ||
    !host.overlayStack?.includes(dock.entry)
  )
    return false;
  const target = inputTarget(host, dock);
  if (!target) return false;
  directReturn(host, dock.entry, target);
  return true;
}

/** A passive dock can have a hint pressed while another view receives a key
 * or loses focus to a dialog that closes before the next paint. */
function cancelDockHints(docks: Map<Component, Dock>) {
  for (const dock of docks.values()) dock.cancelHint?.();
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
    !!coordinator.closingCovers?.size ||
    columnInLastFrame(host) === true ||
    [...covers].some((component) => inLastFrame(host, component) === true);
  const drop = () => {
    host.requestRender();
    return { consume: true };
  };
  /** Who gets this key. If the focused overlay stopped showing, Pi moves the
   * keyboard only after this listener. */
  function recipientOf(focused: unknown) {
    const entry = overlayFor(host, focused);
    if (!entry || visibleEntry(host, entry) !== false) return focused;
    return host.getTopmostVisibleOverlay?.()?.component ?? entry.preFocus;
  }
  // Native search can open and close in a single input batch, and a resize can
  // hide a popup, while a panel that asks for Enter is still on screen.
  function coveredSubmit(data: string, focused: unknown) {
    const { coverMounts, closingCovers } = coordinator;
    if (!closingCovers?.size && (!covers.size || !coverMounts)) return false;
    // Pi adds follow-up to the TUI bindings. Its editor can also submit on
    // plain Enter after a backslash when submit is bound to Shift+Enter.
    const keys = getKeybindings();
    if (
      !matchesKey(data, "enter") &&
      !keys.matches(data, "tui.input.submit") &&
      !keys.matches(data, "app.message.followUp" as Keybinding)
    )
      return false;
    // Until a closed view leaves the screen, Enter answers it. Don't look for
    // the recipient here: a popup's visible() can change before Pi asks again.
    if (closingCovers?.size) return true;
    const recipient = recipientOf(focused);
    for (const view of covers) {
      const mount = coverMounts?.get(view);
      const slot = mount?.slot;
      if (!slot || (recipient !== view && recipient !== slot.children?.[0])) continue;
      // A view about to lose this key can't act on its own "Enter" hint.
      // Any other only matters where it hides the draft.
      if (
        focused === view && recipient !== view
          ? inLastFrame(host, view)
          : mount?.interrupted && coversEditor(host, view, slot)
      )
        return true;
    }
    return false;
  }
  let releaseHandoff: ReturnType<typeof retirePendingRestore>;
  function listener(data: string) {
    try {
      retireClosed(host, coordinator);
      if (!isKeyRelease(data)) cancelDockHints(docks);
      // Pi focuses a dialog before painting it. Drop keys only while our
      // panels still cover it, then leave the dialog's input to Pi.
      const focused = focusedComponent(host);
      if (coveredSubmit(data, focused)) return drop();
      if (dialogHoldsKeyboard(host)) return covered() ? drop() : undefined;
      const afterHandoff = () => {
        // On shrink Pi can return to a visible but interrupted predecessor.
        // Its queued repair would run after Pi dispatched this key.
        const recipient = focusedComponent(host);
        const dock = isComponent(recipient) && docks.get(recipient);
        if (dock) returnToSlot(host, dock);
        // That repair can itself expose a dialog, so guard the final recipient too.
        if (coveredSubmit(data, focusedComponent(host)) || (dialogHoldsKeyboard(host) && covered()))
          return drop();
      };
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
        return afterHandoff();
      }
      const own =
        focused === undefined
          ? [...docks.values()].find((dock) => dock.handle.isFocused())
          : isComponent(focused) && docks.get(focused);
      if (own) {
        if (returnToSlot(host, own)) return afterHandoff();
        if (isVisible(own)) return;
        // Hiding a dock cancels a claimed press. Its callback can open a
        // dialog synchronously; this key belongs to neither recipient.
        if (!own.handle.isFocused()) return { consume: true };
        releaseFocus(host, own);
        return afterHandoff();
      }
      if (focused === undefined) return;
      const entry = overlayFor(host, focused);
      if (!entry) {
        releaseHandoff = retirePendingRestore(host, focused, data);
        if (releaseHandoff) queueMicrotask(() => (releaseHandoff = undefined));
        return;
      }
      if (isDockPlacement(host, entry.options) && visibleEntry(host, entry) === false) {
        const target = previousVisibleFocus(host, undefined, true);
        host.clearOverlayFocusRestoreFor?.(entry);
        if (target !== undefined) host.setFocus(target);
        return afterHandoff();
      }
      // Pi's hidden-overlay fallback first tries a visible capturing overlay,
      // then dispatches to preFocus without checking it. Intervene only if
      // that second branch would route this key into an invisible or
      // interrupted dock. A microtask would run after Pi had sent the key.
      const next = entry.preFocus && docks.get(entry.preFocus);
      if (
        next &&
        (next.interrupted || !isVisible(next)) &&
        visibleEntry(host, entry) === false &&
        typeof host.getTopmostVisibleOverlay === "function" &&
        !host.getTopmostVisibleOverlay()
      ) {
        const target =
          (next.interrupted && inputTarget(host, next)) || previousVisibleFocus(host, next);
        if (target !== undefined && focusedComponent(host) === entry.component) {
          host.setFocus(target);
          return afterHandoff();
        }
      }
      // None of our handoffs applied, so Pi routes this key. A hidden popup can
      // pass it to a dialog not painted yet. Only drop it for one in the editor's
      // slot: docks step aside for that, so the next frame ends this. For any
      // other, the popup would keep the focus and every later key would be lost.
      if (covered() && inSlotDialog(host, recipientOf(focused))) return drop();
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
  const coordinator: Coordinator = { docks, members, covers, unsubscribe };
  all.set(host, coordinator);
  return coordinator;
}

/** Forget a closed mount, but not a newer one of the same view. If it was
 * interrupted, remember its entry until its last frame has left the screen:
 * until then Enter answers what the user sees. */
export function releaseCover(
  host: FocusHost,
  coordinator: Coordinator,
  view: Component,
  cover: CoverMount,
): void {
  const { entry, slot, interrupted } = cover;
  if (entry && slot && interrupted && entryInLastFrame(host, entry)) {
    const frame = host.currentLayout;
    (coordinator.closingCovers ??= new Map()).set(entry, frame && new WeakRef(frame));
  }
  if (coordinator.coverMounts?.get(view) === cover) {
    coordinator.coverMounts.delete(view);
    coordinator.covers.delete(view);
  }
  retireClosed(host, coordinator);
}

/** Forget the closed mounts that Pi has since written a frame without. */
function retireClosed(host: FocusHost, coordinator: Coordinator): void {
  const closing = coordinator.closingCovers;
  const frame = host.currentLayout;
  for (const [entry, last] of closing ?? []) {
    // Pi lists the new overlays before it writes them, and a forced redraw
    // clears its layout first. Neither changes the screen.
    const unwritten = "currentLayout" in host && (!frame || last?.deref() === frame);
    if (!unwritten && !entryInLastFrame(host, entry)) closing?.delete(entry);
  }
  retireIfUnused(host, coordinator);
}

/** Drop the renderer's coordinator and its listener once nothing uses it. */
export function retireIfUnused(host: FocusHost, coordinator: Coordinator): void {
  if (
    coordinator.docks.size ||
    coordinator.members.size ||
    coordinator.covers.size ||
    coordinator.closingCovers?.size
  )
    return;
  if (registry().get(host) === coordinator) registry().delete(host);
  coordinator.unsubscribe();
}

/** Factory docks focus on visible mount; passive docks wait for a request.
 * A reveal alone never requests focus.
 * Dispose before hiding so the native preFocus chain is still available. */
export function createDockFocus(tui: TUI, component: Component, cancelHint?: () => void) {
  const renderer = () => (resolveTuiRenderer(tui) ?? tui) as FocusHost;
  let mounted: { host: FocusHost; coordinator: Coordinator; dock: Dock } | undefined;
  let disposed = false;
  let suspended: "dialog" | "dock" | Entry | undefined;
  const opener = focusedComponent(renderer());
  function focus(explicit: boolean) {
    if (!mounted || mounted.host !== renderer()) return;
    const { host, coordinator, dock } = mounted;
    if (dock.handle.isFocused() && !dock.interrupted) return;
    const recipient = explicit ? focusedComponent(host) : opener;
    if (!isVisible(dock)) return;
    // Measuring runs other panels' callbacks. If one opened a popup, it keeps the keyboard.
    if (focusedComponent(host) !== recipient) return;
    if (dock.handle.isFocused()) {
      if (explicit && dock.interrupted) {
        dock.interrupted = false;
        delete dock.lent;
        delete dock.borrowed;
      }
      return;
    }
    // The mount already has Pi's opening chain. Only an explicit handoff can
    // displace a different recipient, and only a successful one is recorded.
    const previous = explicit ? focusedComponent(host) : undefined;
    const entry = previous ? overlayFor(host, previous) : undefined;
    delete dock.borrowed;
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
    mount(
      handle: OverlayHandle,
      visible: Dock["visible"],
      options: { passive?: boolean; restoreAfterInterruption?: boolean } = {},
    ) {
      if (disposed || mounted) return;
      // The public stable reference can forward to a different renderer later.
      // Both listener registration and teardown belong to the mounted renderer.
      const host = renderer();
      const dock: Dock = {
        handle,
        visible,
        cancelHint,
        losses: options.restoreAfterInterruption === false ? 0 : undefined,
        entry: newestOverlayFor(host, component),
        slot: openingSlot(host),
      };
      const coordinator = coordinate(host);
      mounted = { host, coordinator, dock };
      coordinator.docks.set(component, dock);
      if (!options.passive) focus(false);
    },
    focus: () => focus(true),
    acceptsInput: () => !mounted?.dock.interrupted,
    focusChanged(this: void, focused: boolean) {
      if (!mounted) return;
      const { host, coordinator, dock } = mounted;
      if (dock.losses !== undefined) {
        if (!focused) {
          interruptPanelFocus(host, component);
          dock.losses++;
          const sibling = coordinator.takingFocus && coordinator.docks.get(coordinator.takingFocus);
          // Only this particular borrower can return the keyboard on close.
          // A later focus request or a blur of the borrower breaks the pair.
          delete dock.lent;
          if (!dock.interrupted && sibling && sibling !== dock) {
            dock.lent = { token: Symbol(), occupant: dock.slot?.children?.[0] };
            sibling.borrowed = dock.lent.token;
          } else {
            delete dock.borrowed;
            delete dock.displaced;
          }
          dock.interrupted = true;
          cancelDockHints(coordinator.docks);
          return;
        }
        const direct =
          dock.receivingReturn && dock.lent && dock.lent.occupant === dock.slot?.children?.[0];
        delete dock.receivingReturn;
        delete dock.lent;
        if (coordinator.takingFocus === component || direct) {
          if (!direct) delete coordinator.takingFocus;
          dock.interrupted = false;
          return;
        }
        // A same-turn blur and gain can include an entire editor interaction.
        // Leave any unrequested return inert, even if Pi reuses the same view.
        dock.interrupted = true;
        queueMicrotask(() => {
          try {
            if (mounted?.host === host && host === renderer()) returnToSlot(host, dock);
          } catch {
            // Leave the dock inactive if Pi can't complete the handoff.
          }
        });
        return;
      }
      if (!focused) {
        delete dock.borrowed;
        cancelDockHints(coordinator.docks);
      }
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
        if (dock.entry) repairFocusReturn(host, dock.entry, dock.slot);
        if (host === renderer() && dock.handle.isFocused()) releaseFocus(host, dock);
      } finally {
        if (coordinator.docks.get(component) === dock) coordinator.docks.delete(component);
        retireIfUnused(host, coordinator);
      }
    },
  };
}
