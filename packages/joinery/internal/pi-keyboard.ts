import { Box, Container, MouseRegion } from "@earendil-works/pi-tui";
import {
  chatInput,
  focusedComponent,
  focusOrigin,
  isDockPlacement,
  joinDock,
  stackedOverlayOptions as placement,
  type StackHost,
  type StackMember,
  type StackedOverlayOptions,
} from "./dock.mjs";
import { resolveTuiRenderer } from "./tui-renderer-identity.mjs";

interface Overlay {
  component: unknown;
  hidden?: boolean;
  focusOrder?: number;
  options?: { nonCapturing?: boolean };
}
interface Renderer {
  layoutRoot?: unknown;
  overlayStack?: Overlay[];
  focusOrderCounter?: number;
  overlayFocusRestore?: {
    status: string;
    overlay?: Overlay;
    blockedBy?: unknown;
    resume?: { status: string };
  };
  isOverlayVisible?(entry: Overlay): boolean;
  isComponentMounted?(component: unknown): boolean;
  mouseCapture?: { component: unknown };
  mousePressTarget?: { component: unknown };
  clearComponentMouseGesture?(): void;
}

// Pi 1.10.0's containsComponent stops at a Box or MouseRegion. Only follow
// the SDK's known child edges, never arbitrary fields on extension views.
function contains(root: unknown, target: unknown): boolean {
  const pending = [root];
  const seen = new Set<unknown>();
  while (pending.length) {
    const current = pending.pop();
    if (current === target) return true;
    if (seen.has(current)) continue;
    seen.add(current);
    if (current instanceof Container || current instanceof Box) {
      for (const child of current.children) pending.push(child);
    } else if (current instanceof MouseRegion) pending.push(Reflect.get(current, "child"));
  }
  return false;
}

function isEditor(value: unknown) {
  const editor = value as { getText?: unknown; setText?: unknown } | undefined;
  return typeof editor?.getText === "function" && typeof editor.setText === "function";
}

function editorSlot(host: Renderer) {
  const chat = chatInput(host.layoutRoot);
  return chat?.dock.children[chat.editor];
}

/** Also called inside Pi's overlay visibility pass. Never consult another
 * visibility predicate here. The slot beats a hidden popup's child history. */
export function dialogHoldsKeyboard(renderer: object, self?: unknown): boolean {
  const host = renderer as Renderer;
  const owner = focusedComponent(host);
  if (!owner || isEditor(owner) || !Array.isArray(host.overlayStack)) return false;
  if (self && contains(self, owner)) return false;
  if (!host.overlayStack.some((entry) => contains(entry.component, owner))) return true;
  const slot = editorSlot(host);
  return slot ? contains(slot, owner) : host.isComponentMounted?.(owner) === true;
}

/** The dialog in Pi's editor slot, if any. Docks step aside for it even while
 * another view has the keyboard. */
function slotDialog(host: Renderer) {
  const slot = editorSlot(host);
  const child = slot instanceof Container && slot.children.length === 1 && slot.children[0];
  return child && !isEditor(child) ? child : undefined;
}

export function inSlotDialog(renderer: object, component: unknown): boolean {
  const dialog = slotDialog(renderer);
  return !!dialog && contains(dialog, component);
}

type Keyboard = {
  kind: "popup" | "editor" | "other" | "inline" | "unknown";
  owner: unknown;
};

function matches(host: Renderer, owner: unknown) {
  return (host.overlayStack ?? [])
    .filter((entry) => contains(entry.component, owner))
    .map((entry) => ({
      entry,
      order: entry.focusOrder ?? 0,
      hidden: entry.hidden,
      passive: entry.options?.nonCapturing,
    }));
}

// Showing a passive mirror raises its paint order without moving focus.
// Pi's restore must point to this entry and agree with the current recipient.
function passiveHandoff(entry: Overlay, owner: unknown, restore: Renderer["overlayFocusRestore"]) {
  if (restore?.overlay !== entry) return false;
  if (entry.component === owner) return restore.status === "eligible";
  return (
    restore.status === "blocked" &&
    restore.blockedBy === owner &&
    restore.resume?.status === "restore-overlay"
  );
}

const probing = new WeakSet<object>();

/** Only interaction boundaries may probe matching overlays. A visibility
 * callback can even raise an earlier match without changing the owner. */
function keyboard(tui: object): Keyboard & { entry?: Overlay } {
  const host = resolveTuiRenderer(tui) as Renderer | undefined;
  const owner = host && focusedComponent(host);
  const unknown = { kind: "unknown" as const, owner };
  if (!host || probing.has(host)) return unknown;
  // `null` is nobody. `undefined` is a structural host that can't report focus:
  // calling that unknown would keep every panel from opening there.
  if (!owner) return { kind: "other", owner };
  probing.add(host);
  try {
    const slot = editorSlot(host);
    const occupant = slot instanceof Container ? slot.children[0] : undefined;
    const candidates = matches(host, owner);
    const restore = host.overlayFocusRestore;
    let front: (typeof candidates)[number] | undefined;
    let capturing = false;
    for (const match of candidates) {
      if (match.hidden) continue;
      const visible = host.isOverlayVisible?.(match.entry);
      if (focusedComponent(host) !== owner || resolveTuiRenderer(tui) !== host) return unknown;
      if (visible === false) continue;
      if (!match.passive) capturing = true;
      if (!front || match.order >= front.order) front = match;
    }
    if (candidates.length) {
      const current = matches(host, owner);
      if (
        current.length !== candidates.length ||
        host.overlayFocusRestore !== restore ||
        editorSlot(host) !== slot ||
        (slot instanceof Container && slot.children[0] !== occupant) ||
        current.some((item, i) => {
          const before = candidates[i]!;
          return (
            item.entry !== before.entry ||
            item.hidden !== before.hidden ||
            item.order !== before.order ||
            item.passive !== before.passive
          );
        })
      )
        return unknown;
    }
    if (front && !front.passive) return { kind: "popup", owner, entry: front.entry };
    const editor = isEditor(owner);
    const inSlot =
      slot === owner ||
      (slot instanceof Container && slot.children.length === 1 && occupant === owner);
    if (front) {
      if (capturing) return unknown;
      if (!editor && slot && contains(slot, owner)) return { kind: "inline", owner };
      const { entry } = front;
      if (passiveHandoff(entry, owner, restore)) return { kind: "other", owner, entry };
      if (editor && inSlot && (!restore || restore.status === "inactive"))
        return { kind: "editor", owner, entry };
      return unknown;
    }
    if (!editor) {
      // A resize can leave Pi focused on a dock whose placement is waiting
      // for another frame. An idempotent open isn't a new inline dialog.
      const dock = candidates.find(
        ({ entry, passive, hidden }) =>
          passive &&
          !hidden &&
          entry.component === owner &&
          isDockPlacement(host as StackHost, entry.options),
      );
      return dock ? { kind: "other", owner, entry: dock.entry } : { kind: "inline", owner };
    }
    const mounted = slot ? inSlot : host.isComponentMounted?.(owner);
    return mounted === false ? unknown : { kind: "editor", owner };
  } finally {
    probing.delete(host);
  }
}

export function readPanelKeyboard(tui: object): Keyboard {
  const { kind, owner } = keyboard(tui);
  return { kind, owner };
}

export function keyboardOnDialog(host: object, self: unknown): boolean {
  try {
    const { owner, kind } = readPanelKeyboard(host);
    return kind === "unknown" || (owner !== self && (kind === "popup" || kind === "inline"));
  } catch {
    return true;
  }
}

export function canReturnToPanel(host: object, focused: unknown) {
  const { kind, owner } = readPanelKeyboard(host);
  return owner === focused && (kind === "editor" || (kind === "other" && !owner));
}

export function dropOverlayGesture(renderer: object, component: object) {
  const host = renderer as Renderer;
  try {
    const ours = (target: unknown) => target !== undefined && contains(component, target);
    if (ours(host.mouseCapture?.component) || ours(host.mousePressTarget?.component))
      host.clearComponentMouseGesture?.();
  } catch {
    // Pi can still retire its own pointer capture without these private fields.
  }
}

/** The old overlay can remain in the stack after its keyboard went back to
 * the editor. Object equality alone doesn't tell whether that editor is now
 * a control in a newly raised popup. */
function captureRevealFocus(
  tui: StackHost,
  renderer: StackHost,
): ReturnType<StackMember["captureRevealFocus"]> {
  const host = renderer as Renderer;
  const origin = focusOrigin(host)?.map((owner) => ({
    owner,
    entry: host.overlayStack?.find((item) => item.component === owner),
  }));
  const before = host.focusOrderCounter;
  /** Pi numbers every overlay it shows. A number that's gone is one that came
   * and went, such as a search closed before any paint. It might have been
   * passive, but the user can ask again; a stolen key can't be taken back. */
  const uninterrupted = () =>
    before === undefined ||
    host.focusOrderCounter ===
      before +
        (host.overlayStack ?? []).filter(
          ({ focusOrder = 0, options }) =>
            focusOrder > before && (options?.nonCapturing || isDockPlacement(renderer, options)),
        ).length;
  return (handle) => {
    if (
      !origin ||
      !uninterrupted() ||
      handle.isHidden() ||
      handle.isFocused() ||
      resolveTuiRenderer(tui) !== renderer
    )
      return;
    const current = keyboard(tui);
    if (current.kind !== "editor" && current.kind !== "other") return;
    for (const { owner, entry } of origin) {
      if (current.owner === owner) {
        if (current.entry === entry) handle.focus();
        return;
      }
      if (!entry || host.overlayStack?.includes(entry)) return;
    }
  };
}

export function joinColumn(host: StackHost) {
  return joinDock(host, captureRevealFocus);
}

export function stackedOverlayOptions(
  member: StackMember,
  layout: Parameters<typeof placement>[1],
): StackedOverlayOptions {
  return placement(member, layout, {
    dialogHoldsKeyboard(host) {
      if (dialogHoldsKeyboard(host)) return true;
      // A popup can briefly take the keyboard without removing the inline
      // picker. Keep the dock out of the way until the picker actually leaves.
      return !!slotDialog(host);
    },
    canReturnToPanel,
    dropOverlayGesture,
  });
}
