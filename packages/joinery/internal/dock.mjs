/**
 * One column of panels in the bottom-right corner, shared by separately
 * bundled extensions. The first panel opened rests on the footer and later
 * ones stack upward without shifting existing panels vertically; when one
 * closes, those above it drop into its place. Every panel uses the same
 * column width: the widest currently open member's preferred width (including
 * its minimum), clamped to the terminal by the renderer. Both edges line up.
 *
 * Lantern and Steward load distinct module instances, so the column
 * lives in a process-wide registry keyed by the renderer both draw into, not
 * the reference each caller happens to use.
 */
import { requestOverlayRender } from "./overlay-mount.mjs";
import { borderLabelsEnabled } from "./panel-chrome.mjs";
import { overlaps } from "./selection-geometry.mjs";
import { resolveTuiRenderer } from "./tui-renderer-identity.mjs";

const REGISTRY_KEY = Symbol.for("pi-alehouse:joinery:dock:v1");
const REVEAL_ENTRY = Symbol.for("pi-alehouse:joinery:reveal-entry:v1");
/** The renderer a dock member joined, for its placement's dialog check. */
const DOCK_HOST = Symbol.for("pi-alehouse:joinery:dock-host:v1");
/** Default bottom inset on hosts without Pi's fullscreen chat layout. */
export const DOCK_BOTTOM_ROWS = 1;
/** Below this the column has no room for even a framed row; the panel waits
 * off screen instead of painting a sliver of border. A panel whose smallest
 * usable layout is taller passes its own `minRows`. */
export const PANEL_MIN_ROWS = 3;

/** @typedef {{ readonly terminal: { readonly rows: number, readonly columns?: number }, requestRender(): void }} StackHost */
/**
 * @typedef {{
 *   readonly bottom: number,
 *   readonly width: number,
 *   preferWidth(width: () => number, placement?: object): void,
 *   available(): number,
 *   paintBounds(): { bottom: number, room: number },
 *   measure(height: number): void,
 *   captureRevealFocus(): (handle: { isHidden(): boolean, isFocused(): boolean, focus(): void }) => void,
 *   leave(): void,
 * }} StackMember
 */
/** @typedef {{ columns: number | undefined, rows: number, inlaid: boolean }} Viewport */
/** @typedef {{ height: number, measuredAt?: Viewport, preferredWidth?: () => number, placement?: object, dialog?: () => boolean }} Slot */
/** @typedef {{ component?: object, options?: object, hidden?: boolean, bounds?: { row: number, height: number } }} PaintEntry */
/** @typedef {{ [REVEAL_ENTRY]?(placement: object): PaintEntry | null | undefined, [DOCK_HOST]?: StackHost }} RevealProbe */
/** @typedef {{ entry: PaintEntry, row: number, col: number, width: number, height: number }} ComposedEntry */
/** @typedef {StackMember & { readonly predecessorsMeasured: boolean, isPainted(): boolean | undefined, requestRender(): void }} MountedStackMember */

/** @param {StackHost} host @returns {ComposedEntry[] | undefined} */
function composedEntries(host) {
  const layouts = /** @type {{ renderedOverlayLayouts?: ComposedEntry[] }} */ (host)
    .renderedOverlayLayouts;
  return Array.isArray(layouts) ? layouts : undefined;
}

/** @param {StackHost} host @returns {StackHost} */
function stackRenderer(host) {
  const candidate = /** @type {Partial<StackHost> | undefined} */ (resolveTuiRenderer(host));
  if (!candidate || candidate === host) return host;
  // A structural host's valueOf may return an object unrelated to the TUI.
  try {
    if (
      typeof candidate.requestRender === "function" &&
      typeof candidate.terminal?.rows === "number"
    )
      return /** @type {StackHost} */ (candidate);
  } catch {
    // An unrelated object need not even expose readable properties.
  }
  return host;
}

/** Whether `component` had rows in the frame Pi last wrote to the terminal,
 * which is what Pi's mouse dispatch hits. Layout queries (including those Pi
 * makes while it dispatches input) do not change it. Undefined on a host that
 * keeps no record of its frames.
 * @param {object} host @param {object} component @returns {boolean | undefined} */
export function inLastFrame(host, component) {
  // Reads only Pi's record of the frame.
  const layouts = composedEntries(/** @type {StackHost} */ (host));
  if (!layouts) return undefined;
  return layouts.some(
    (layout) => layout.entry?.component === component && layout.height > 0 && layout.width > 0,
  );
}

/** Pi 1.10.0's chat viewport is a primary transcript followed by a vertical
 * input dock. Its last child is the footer slot, even when a plugin owns it.
 * Other layout roots have no such contract.
 * @typedef {{ layoutType?: string, primary?: boolean, children?: ChatComponent[] }} ChatComponent
 * @typedef {{ component: ChatComponent, children: LayoutBox[], clip: {y: number, height: number} }} LayoutBox
 * @typedef {{ root: LayoutBox, height: number, width: number }} LayoutFrame
 * @typedef {(this: FrameHost, screen: string[], layout: LayoutFrame, width: number) => string[]} Indicator
 * @typedef {StackHost & { layoutRoot?: ChatComponent, currentLayout?: LayoutFrame, compositeScrollToEndIndicator?: Indicator }} FrameHost
 * @typedef {{ reveal: () => void, priority: number }} DialogFocus
 * @typedef {{ width: number, height: number }} FrameSize
 * @typedef {{ previous?: WeakRef<LayoutFrame>, next: WeakRef<LayoutFrame>,
 *   previousOverlays?: WeakRef<ComposedEntry[]>, previousSize?: FrameSize, nextSize: FrameSize }} Paint
 * @typedef {Slot[] & { dialogFocus?: DialogFocus[], hook?: ReturnType<typeof observeFrames>, paint?: Paint }} Column
 */

/** Pi can clear currentLayout without clearing the displayed overlays. Their
 * array changes only after all overlays have rendered, not at the base pass.
 * @param {Column} slots @param {ComposedEntry[] | undefined} layouts */
function overlayViewport(slots, layouts) {
  const paint = slots.paint;
  if (!layouts || !paint?.previousOverlays) return;
  return paint.previousOverlays.deref() === layouts ? paint.previousSize : paint.nextSize;
}

/** Pi publishes currentLayout *after* compositing overlays. Observe the final
 * base layout passed immediately before composition. A foreign wrapper might
 * retain this function after close; it holds neither the renderer nor a frame.
 * @param {Indicator} original @returns {Indicator} */
function frameObserver(original) {
  return function wrapped(screen, layout, width) {
    if (this.compositeScrollToEndIndicator === wrapped) {
      const slots = column(this);
      if (slots.length) {
        const layouts = composedEntries(this);
        slots.paint = {
          previous: this.currentLayout && new WeakRef(this.currentLayout),
          next: new WeakRef(layout),
          previousOverlays: layouts && new WeakRef(layouts),
          previousSize: overlayViewport(slots, layouts),
          nextSize: { width, height: layout.height },
        };
      }
    }
    return original.call(this, screen, layout, width);
  };
}

/** @param {FrameHost} host */
function observeFrames(host) {
  const key = "compositeScrollToEndIndicator";
  const original = host[key];
  if (typeof original !== "function" || !("currentLayout" in host)) return;
  const own = Object.getOwnPropertyDescriptor(host, key);
  if (own && !own.writable) return;
  const wrapped = frameObserver(original);
  const descriptor = own
    ? { ...own, value: wrapped }
    : { value: wrapped, configurable: true, writable: true };
  if (!Reflect.defineProperty(host, key, descriptor)) return;
  return {
    original,
    wrapped,
    restore() {
      if (Object.getOwnPropertyDescriptor(host, key)?.value !== wrapped) return false;
      return own ? Reflect.defineProperty(host, key, own) : Reflect.deleteProperty(host, key);
    },
  };
}

/** Pi publishes the new layout only after rendering overlays. During that
 * pass the observed base frame already supersedes the previous viewport.
 * @param {FrameHost} host @param {Column} slots */
function baseFrame(host, slots) {
  const frame = host.currentLayout;
  return slots.paint && slots.paint.previous?.deref() === frame ? slots.paint.next.deref() : frame;
}

/** @param {FrameHost} host @param {Column} slots */
function footerRows(host, slots) {
  const root = host.layoutRoot;
  const dock = root?.children?.[1];
  if (
    root?.layoutType !== "vstack" ||
    root.children?.length !== 2 ||
    root.children[0]?.primary !== true ||
    dock?.layoutType !== "vstack"
  )
    return DOCK_BOTTOM_ROWS;
  const { rows, columns } = host.terminal;
  // A covering hook might not delegate on this pass. Never trust the old
  // frame in that case, not even to predict room for the next member.
  const hook = slots.hook;
  if (!hook || host.compositeScrollToEndIndicator !== hook.wrapped) {
    if (slots.length || (hook && host.compositeScrollToEndIndicator !== hook.original)) return rows;
  }
  const frame = baseFrame(host, slots);
  // Until a matching base frame exists there is no known room to paint or
  // acquire focus. In particular, never estimate a new width from old rows.
  if (frame?.root.component !== root || frame.width !== columns || frame.height !== rows)
    return rows;
  const box = frame.root.children[1]?.children.at(-1);
  if (!box || box.component !== dock.children?.at(-1)) return rows;
  return box.clip.height ? rows - box.clip.y : 0;
}

/** @param {StackHost} host @returns {Column} */
function column(host) {
  const globals = /** @type {Record<symbol, unknown>} */ (/** @type {unknown} */ (globalThis));
  let registry = globals[REGISTRY_KEY];
  if (!(registry instanceof WeakMap)) {
    registry = new WeakMap();
    globals[REGISTRY_KEY] = registry;
  }
  const stacks = /** @type {WeakMap<StackHost, Column>} */ (registry);
  let slots = stacks.get(host);
  if (!slots) {
    slots = [];
    stacks.set(host, slots);
  }
  return slots;
}

/** @param {StackHost} host @returns {Viewport} */
function viewportOf(host) {
  const { columns, rows } = host.terminal;
  return { columns, rows, inlaid: borderLabelsEnabled() };
}

/** @param {Viewport} a @param {Viewport} b */
function sameViewport(a, b) {
  return a.columns === b.columns && a.rows === b.rows && a.inlaid === b.inlaid;
}

/** Drop stale heights together before Pi filters the returning overlays.
 * @param {StackHost} host */
function discardStaleReservations(host) {
  const current = viewportOf(host);
  for (const slot of column(host)) {
    if (slot.measuredAt && !sameViewport(slot.measuredAt, current)) {
      slot.height = 0;
      delete slot.measuredAt;
    }
  }
}

/** @param {StackHost} host @param {object | undefined} placement */
function dockSlot(host, placement) {
  return placement && column(host).find((slot) => slot.placement === placement);
}

/** Exact placement of a live member of this renderer's dock column.
 * @param {StackHost} host @param {object | undefined} placement */
export function isDockPlacement(host, placement) {
  return !!dockSlot(host, placement);
}

/** Use the capture's dialog check without wrapping its identity-sensitive placement.
 * @param {StackHost} host @param {object} placement @param {() => boolean} dialog */
export function bindDockDialog(host, placement, dialog) {
  const slot = dockSlot(host, placement);
  if (!slot) return;
  slot.dialog = dialog;
  return () => {
    if (slot.dialog === dialog) delete slot.dialog;
  };
}

/**
 * Whether any member of the renderer's column had rows in the frame Pi last
 * wrote to the terminal. Undefined on a host that keeps no record of frames.
 * @param {StackHost} host
 * @returns {boolean | undefined}
 */
export function columnInLastFrame(host) {
  const renderer = stackRenderer(host);
  const layouts = composedEntries(renderer);
  if (!layouts) return undefined;
  return layouts.some(
    (layout) =>
      layout.height > 0 && layout.width > 0 && isDockPlacement(renderer, layout.entry?.options),
  );
}

/**
 * Rows a panel joining the column now would have above the footer and
 * every member already in it, as last painted.
 * @param {StackHost} host
 * @returns {number}
 */
export function dockRoom(host) {
  const renderer = stackRenderer(host);
  const slots = column(renderer);
  const below = slots.reduce((rows, slot) => rows + slot.height, footerRows(renderer, slots));
  return Math.max(0, renderer.terminal.rows - below);
}

/**
 * Take the next place up the column. Keep the member for as long as the
 * panel is logically open -- including while it briefly steps aside -- so
 * its place is held; `leave` gives the place up.
 * @param {StackHost} host
 * @returns {MountedStackMember}
 */
export function joinDock(host) {
  // A mounted member keeps using the renderer it joined, even if a stable
  // reference later forwards to a different renderer.
  const renderer = /** @type {FrameHost} */ (stackRenderer(host));
  const slots = column(renderer);
  /** @type {Slot} */
  const slot = { height: 0 };
  // A covered wrapper may still be retained by its successor. Reuse the
  // marker on later opens instead of wrapping that successor again.
  if (
    !slots.length &&
    (!slots.hook || renderer.compositeScrollToEndIndicator === slots.hook.original)
  )
    slots.hook = observeFrames(renderer);
  slots.push(slot);
  let joined = true;
  const below = () => {
    let rows = footerRows(renderer, slots);
    for (const other of slots) {
      if (other === slot) break;
      rows += other.height;
    }
    return rows;
  };
  const available = () => (joined ? Math.max(0, renderer.terminal.rows - below()) : 0);
  // Register preferred widths before layout, not while painting: even the first
  // member rendered must already know the width wanted by the last one.
  const width = () => Math.max(1, ...slots.map((other) => other.preferredWidth?.() ?? 1));
  /** @type {MountedStackMember & RevealProbe} */
  const member = {
    [DOCK_HOST]: renderer,
    [REVEAL_ENTRY](placement) {
      if (!joined || slot.placement !== placement) return null;
      const entries = /** @type {{overlayStack?: PaintEntry[]}} */ (renderer).overlayStack;
      if (!Array.isArray(entries) || !composedEntries(renderer)) return undefined; // Structural host.
      return entries.find((entry) => entry.options === placement) ?? null;
    },
    get bottom() {
      return below();
    },
    get width() {
      return width();
    },
    get predecessorsMeasured() {
      if (!joined) return false;
      if (slots[0] === slot) return true;
      const current = viewportOf(renderer);
      const { columns, rows } = current;
      const layouts = composedEntries(renderer);
      if (columns === undefined || !layouts) return false;
      const actualWidth = Math.min(columns, width());
      let bottom = footerRows(renderer, slots);
      for (const other of slots) {
        if (other === slot) return true;
        if (!other.measuredAt || !sameViewport(other.measuredAt, current)) return false;
        const layout = layouts.find(({ entry }) => entry.options === other.placement);
        if (
          !layout ||
          layout.width !== actualWidth ||
          layout.height !== other.height ||
          layout.row + layout.height + bottom !== rows
        )
          return false;
        bottom += other.height;
      }
      return false;
    },
    requestRender() {
      if (joined) requestOverlayRender(host, renderer, () => renderer.requestRender());
    },
    isPainted() {
      const layouts = composedEntries(renderer);
      if (!layouts) return undefined; // Structural host has no native composition record.
      if (!joined || !slot.placement) return false;
      const frame = renderer.currentLayout ?? overlayViewport(slots, layouts);
      const { columns, rows } = renderer.terminal;
      if (frame && (frame.width !== columns || frame.height !== rows)) return false;
      const index = layouts.findIndex((layout) => layout.entry.options === slot.placement);
      const own = layouts[index];
      if (!own || own.height <= 0 || own.width <= 0) return false;
      // Other dialogs retain Pi's normal explicit focus/raise behavior. Only
      // docks that share our column can invalidate this dock's painted frame.
      for (let i = index + 1; i < layouts.length; i++) {
        const other = layouts[i];
        if (
          other &&
          overlaps(own, other) &&
          slots.some((sibling) => sibling !== slot && sibling.placement === other.entry.options)
        )
          return false;
      }
      return true;
    },
    preferWidth(preferredWidth, placement) {
      if (!joined) return;
      const before = width();
      slot.preferredWidth = preferredWidth;
      if (placement && slot.placement !== placement) {
        slot.placement = placement;
        delete slot.dialog;
      }
      if (width() !== before) renderer.requestRender();
    },
    available,
    // Pi 1.10.0 clears bounds before each pass, then places overlays in focus
    // order, not column order. Siblings already placed bound both ends of our
    // interval: a middle dock can still be at its old row after a lower shrink.
    paintBounds() {
      const naturalBottom = below();
      const rows = renderer.terminal.rows;
      let bottom = naturalBottom;
      let top = 0;
      try {
        const entries = /** @type {{ overlayStack?: PaintEntry[] }} */ (renderer).overlayStack;
        if (slots.length > 1 && Array.isArray(entries)) {
          let above = false;
          for (const sibling of slots) {
            if (sibling === slot) {
              above = true;
              continue;
            }
            if (!sibling.placement) continue;
            const box = entries.find((entry) => entry?.options === sibling.placement)?.bounds;
            if (
              !box ||
              !Number.isInteger(box.row) ||
              !Number.isInteger(box.height) ||
              box.height <= 0
            )
              continue;
            if (above) top = Math.max(top, box.row + box.height);
            else bottom = Math.max(bottom, rows - box.row);
          }
        }
      } catch {
        return { bottom: naturalBottom, room: Math.max(0, rows - naturalBottom) }; // Structural host.
      }
      return { bottom, room: Math.max(0, rows - bottom - top) };
    },
    /** Reserve the natural height even if a sibling already painted above us
     * forced a shorter frame. Only panels above use this for placement; if Pi
     * already placed them, a change asks for one more layout to settle. */
    measure(height) {
      if (!joined) return;
      const next = Math.max(0, Math.min(height, available()));
      // Keep a reservation for layout convergence, but a hidden member's
      // zero reservation is not evidence of room for the next opening dock.
      slot.measuredAt = next > 0 ? viewportOf(renderer) : undefined;
      if (next === slot.height) return;
      slot.height = next;
      if (slots.indexOf(slot) < slots.length - 1) renderer.requestRender();
    },
    captureRevealFocus() {
      const origin = focusOrigin(host);
      return (handle) => focusRevealed(host, handle, origin);
    },
    leave() {
      const index = slots.indexOf(slot);
      if (index < 0) return;
      slots.splice(index, 1);
      joined = false;
      // A top/hidden member can still be the widest. Repaint the survivors
      // without asking a retiring view (or any sibling) to compute its width.
      if (slots.length) renderer.requestRender();
      else {
        delete slots.paint;
        if (slots.hook?.restore()) delete slots.hook;
      }
    },
  };
  return member;
}

/**
 * The component holding the keyboard. Pi's renderers all have the method, but
 * its public `TUI` interface does not promise it; without it, `undefined`.
 * @param {object} host
 * @returns {unknown}
 */
export function focusedComponent(host) {
  const read = /** @type {{ getFocusedComponent?: () => unknown }} */ (host).getFocusedComponent;
  return typeof read === "function" ? read.call(host) : undefined;
}

/** Pi still delivers captured input to a hidden overlay. End just that overlay's
 * gesture when it steps aside, as Pi would on terminal focus loss.
 * @param {StackHost} host
 * @param {object} component */
export function dropOverlayGesture(host, component) {
  const renderer =
    /** @type {{ mouseCapture?: {component?: unknown}, mousePressTarget?: {component?: unknown},
     *   containsComponent?(root: object, target: unknown): boolean,
     *   clearComponentMouseGesture?(): void }} */ (host);
  try {
    /** @param {unknown} target */
    const ours = (target) =>
      target !== undefined &&
      (target === component || renderer.containsComponent?.(component, target) === true);
    if (ours(renderer.mouseCapture?.component) || ours(renderer.mousePressTarget?.component))
      renderer.clearComponentMouseGesture?.();
  } catch {
    // Unknown pointer internals: Pi's own gesture rules apply.
  }
}

/**
 * Whether the keyboard is on a component Pi shows in the editor's place, such
 * as a confirmation, a selector or another extension's dialog: one in the
 * layout, not an overlay, that is not an editor. Pi moves the keyboard there
 * before it paints the dialog and before it tells extensions, so a dock checks
 * this itself and steps aside. False when the host does not say.
 * @param {object} host
 */
export function dialogHoldsKeyboard(host) {
  const focused = focusedComponent(host);
  const entries = overlayEntries(host);
  if (!focused || typeof focused !== "object" || !entries) return false;
  if (entries.some((entry) => entry.component === focused)) return false;
  const editor = /** @type {{ getText?: unknown, setText?: unknown }} */ (focused);
  return !(typeof editor.getText === "function" && typeof editor.setText === "function");
}

/**
 * Whether the keyboard is on a dialog a panel must not take it from: one in
 * the editor's place, or a capturing overlay other than `self`. Non-capturing
 * docks never count. False when the host does not say.
 * @param {object} host @param {unknown} self
 */
export function keyboardOnDialog(host, self) {
  const focused = focusedComponent(host);
  if (!focused || focused === self) return false;
  const entries = overlayEntries(host);
  const entry = entries?.find((item) => item.component === focused);
  if (!entry) return dialogHoldsKeyboard(host);
  return !(/** @type {{ options?: { nonCapturing?: boolean } }} */ (entry).options?.nonCapturing);
}

/** @param {object} host @returns {{ component: unknown, preFocus?: unknown, focusOrder?: number }[] | undefined} */
function overlayEntries(host) {
  // Pi's renderers keep their overlays here; the field is not public API, so
  // without it only the first link of a focus origin is ever used.
  const stack = /** @type {{ overlayStack?: unknown }} */ (host).overlayStack;
  return Array.isArray(stack) ? stack : undefined;
}

/** Pi queries visibility before sorting overlays for paint. Let captures
 * opened during a dialog ask for focus front to back, before restoring the
 * former owner. Each callback still checks live visibility and focus.
 * @param {StackHost} host @param {() => void} reveal @param {object} [opening]
 */
export function queueDialogFocus(host, reveal, opening) {
  const slots = column(host);
  if (!slots.dialogFocus) {
    /** @type {DialogFocus[]} */
    const pending = [];
    slots.dialogFocus = pending;
    queueMicrotask(() => {
      delete slots.dialogFocus;
      pending.sort((a, b) => b.priority - a.priority);
      for (const request of pending) {
        try {
          request.reveal();
        } catch {
          // One failed host focus operation must not strand the other panels.
        }
      }
    });
  }
  const order =
    opening && overlayEntries(host)?.find((entry) => entry.component === opening)?.focusOrder;
  slots.dialogFocus.push({ reveal, priority: order ?? 0 });
}

/**
 * Where the keyboard is when a panel opens, and where it goes back to as
 * the overlays holding it close: the focused component, then each overlay's
 * own previous focus. Take it before showing the panel.
 * @param {object} host
 * @returns {unknown[] | undefined}
 */
export function focusOrigin(host) {
  const first = focusedComponent(host);
  if (first === undefined) return undefined;
  const chain = [first];
  const entries = overlayEntries(host) ?? [];
  for (;;) {
    const next = entries.find((entry) => entry.component === chain.at(-1))?.preFocus;
    if (next === undefined || next === null || chain.includes(next)) break;
    chain.push(next);
  }
  return chain;
}

/**
 * Give a panel that was just revealed the keyboard it would have had if it
 * had opened on screen. Focus must still be at its origin: overlays that held
 * the keyboard then and have closed since are skipped, since Pi handed their
 * focus back; one still open, or anything that took the keyboard meanwhile,
 * keeps it. When focus cannot be read, it is left alone.
 * @param {object} host
 * @param {{ isHidden(): boolean, isFocused(): boolean, focus(): void }} handle
 * @param {unknown[] | undefined} origin `focusOrigin(host)` when the panel opened
 */
export function focusRevealed(host, handle, origin) {
  if (!origin || handle.isHidden() || handle.isFocused()) return;
  const focused = focusedComponent(host);
  const entries = overlayEntries(host);
  for (const component of origin) {
    if (component === focused) {
      handle.focus();
      return;
    }
    // Still open (shown or stepped aside) but not focused: not ours to take.
    if (!entries || entries.some((entry) => entry.component === component)) return;
  }
}

/**
 * Overlay options for a stacked panel. Pi reads these on every layout, so
 * the getters follow the panels below it, terminal resizes and the shared
 * column width, all without remounting. A temporary hide keeps both its place
 * and preferred width until the member leaves.
 *
 * A panel waits off screen until `minRows` fit, so it never paints with its
 * controls or bottom edge cut off. Pi focuses a capturing overlay only when it
 * is shown visible; `onReveal` runs outside the layout pass if the member
 * remains shown and has not left. Custom views own callback errors and any
 * asynchronous work the callback starts.
 * `onHide` and `onMove` synchronously retire presentation-only pointer state
 * when a member disappears or its bottom offset changes. A member steps aside,
 * as if out of room, while a dialog in the editor's place has the keyboard;
 * `onDialog` runs on each layout meanwhile. None of them may change focus,
 * stack membership or lifecycle. When the member comes back, it has the
 * keyboard again only if that dialog took it from it.
 * @param {StackMember} member
 * @param {{ width: number | (() => number), minWidth?: number, minRows?: number | (() => number),
 *   fitPainted?: boolean, nonCapturing?: boolean, onReveal?: () => void, onHide?: () => void,
 *   onDialog?: () => void,
 *   onMove?: () => void }} layout
 */
export function stackedOverlayOptions(member, layout) {
  // Only a component that fits its own complete frame to paintBounds().room
  // opts into this margin. Other shared panels keep their natural placement.
  const bottomMargin = () => (layout.fitPainted ? member.paintBounds().bottom : member.bottom);
  const host = /** @type {StackMember & RevealProbe} */ (member)[DOCK_HOST];
  const hasRoom = (dialog = !!host && dialogHoldsKeyboard(host)) => {
    if (dialog) return false;
    // Even with a fixed footer inset, the old bounds cannot establish room
    // between a resize and the next paint.
    if (host) {
      const slots = column(host);
      const frame =
        slots.hook && (baseFrame(host, slots) ?? overlayViewport(slots, composedEntries(host)));
      if (frame && (frame.width !== host.terminal.columns || frame.height !== host.terminal.rows))
        return false;
    }
    const available = member.available();
    if (available < PANEL_MIN_ROWS) return false; // Also covers a member that has left.
    const requestedRows = typeof layout.minRows === "function" ? layout.minRows() : layout.minRows;
    return available >= (requestedRows ?? PANEL_MIN_ROWS);
  };
  let shown = true;
  let needsDialogRestore = false;
  let returnQueued = false;
  /** Pi can defer restoring a hidden overlay until the next key. Return focus
   * with the first stable frame that actually shows the dock instead.
   * @param {number} previousBottom */
  const returnKeyboard = (previousBottom) => {
    returnQueued = false;
    if (!host) return;
    const renderer =
      /** @type {{ overlayStack?: PaintEntry[], setFocus?: (component: object) => void,
       *   requestRender?: () => void, overlayFocusRestore?: { status?: string,
       *   resume?: { status?: string }, overlay: PaintEntry, blockedBy?: unknown } }} */ (host);
    const restore = renderer.overlayFocusRestore;
    if (restore?.status !== "blocked" || restore.resume?.status !== "restore-overlay") return;
    const { overlay, blockedBy } = restore;
    const focused = focusedComponent(host);
    if (
      overlay?.options !== placement ||
      !overlay.component ||
      typeof overlay.component !== "object" ||
      overlay.hidden ||
      blockedBy === focused ||
      !renderer.overlayStack?.includes(overlay) ||
      renderer.overlayStack.some((entry) => entry.component === focused) ||
      typeof renderer.setFocus !== "function"
    )
      return;
    // A lower dock can shrink after Pi filters the overlays. Even a painted
    // dock can then be sitting in a gap a sibling will fill next pass. Wait
    // for that pass and recheck Pi's restore, not just the available rows.
    if (
      !hasRoom() ||
      member.bottom !== previousBottom ||
      inLastFrame(host, overlay.component) === false
    ) {
      needsDialogRestore = true;
      return;
    }
    renderer.setFocus(overlay.component);
    renderer.requestRender?.();
  };
  /** @type {{entry?: PaintEntry, reveal: () => void, queued: boolean} | undefined} */
  let pending;
  const nativeEntry = () =>
    /** @type {StackMember & RevealProbe} */ (member)[REVEAL_ENTRY]?.(placement);
  /** @type {number | undefined} */
  let bottom;
  /** @param {number} next */
  const rememberBottom = (next) => {
    const moved = bottom !== undefined && bottom !== next;
    bottom = next;
    return moved;
  };
  const placement = {
    anchor: /** @type {const} */ ("bottom-right"),
    get width() {
      return member.width;
    },
    minWidth: layout.minWidth ?? 1,
    get margin() {
      // Visibility is filtered for all overlays before any are rendered. A
      // lower member can grow during that same pass, so check again here,
      // before Pi renders this member at its newly translated position.
      const currentBottom = bottomMargin();
      if (rememberBottom(currentBottom) && shown) layout.onMove?.();
      return { bottom: currentBottom };
    },
    get maxHeight() {
      return Math.max(1, member.available());
    },
    visible() {
      const guard = host && !layout.nonCapturing && dockSlot(host, placement)?.dialog;
      const dialog = guard ? guard() : !!host && dialogHoldsKeyboard(host);
      if (dialog && host) {
        if (!needsDialogRestore && !layout.nonCapturing) {
          const component = nativeEntry()?.component;
          if (component) dropOverlayGesture(host, component);
        }
        layout.onDialog?.();
      }
      if (host && needsDialogRestore && !dialog && !returnQueued) {
        discardStaleReservations(host);
        returnQueued = true;
        const previousBottom = member.bottom;
        queueDialogFocus(host, () => returnKeyboard(previousBottom));
      }
      needsDialogRestore = dialog;
      const room = hasRoom(dialog);
      if (!room) {
        // Keep reservations across a dialog: Pi may paint the top dock first.
        if (!dialog) member.measure(0);
        pending = undefined;
      } else if (!shown && layout.onReveal) {
        const entry = nativeEntry();
        if (entry !== null) pending = { entry, reveal: layout.onReveal, queued: false };
      }
      // Pi calls visible() mid-layout and mid-input; focus must change after it.
      const notice = pending;
      if (notice && !notice.queued) {
        notice.queued = true;
        void Promise.resolve().then(() => {
          if (pending !== notice) return;
          const { entry } = notice;
          if (nativeEntry() !== entry || entry?.hidden) {
            pending = undefined;
            return;
          }
          if (!hasRoom() || (entry && !entry.bounds?.height)) {
            // A query can precede paint, or a lower member can grow during
            // that paint. Retry on the next layout, not another microtask.
            notice.queued = false;
            return;
          }
          pending = undefined;
          return notice.reveal.call(layout);
        });
      }
      const hidden = !room && shown;
      // For fitted docks this is only a visibility prepass: Pi has cleared
      // sibling bounds, so the natural margin need not be the one it paints.
      const moved = !layout.fitPainted && rememberBottom(member.bottom);
      shown = room;
      if (hidden) layout.onHide?.();
      else if (room && moved) layout.onMove?.();
      return room;
    },
    nonCapturing: layout.nonCapturing === true,
  };
  member.preferWidth(
    () =>
      Math.max(
        layout.minWidth ?? 1,
        typeof layout.width === "function" ? layout.width() : layout.width,
      ),
    placement,
  );
  // A new width can invalidate earlier reservations. For a passive dock
  // waiting behind them, even its first paint can be the reveal.
  if (layout.onReveal && layout.nonCapturing && host && composedEntries(host))
    shown = /** @type {MountedStackMember} */ (member).predecessorsMeasured;
  return placement;
}
