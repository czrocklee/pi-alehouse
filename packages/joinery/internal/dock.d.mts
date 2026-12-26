/** Default inset for hosts without Pi's fullscreen chat layout; not its measured footer height. */
export const DOCK_BOTTOM_ROWS: 1;
export const PANEL_MIN_ROWS: 3;
export interface StackHost {
  readonly terminal: { readonly rows: number; readonly columns?: number };
  requestRender(): void;
}
export interface StackMember {
  /** Rows under this panel: the footer plus every panel opened before it. */
  readonly bottom: number;
  /** Shared preferred column width; the renderer clamps it to terminal columns. */
  readonly width: number;
  /** Register this member's width and, for native overlays, its placement identity. */
  preferWidth(width: () => number, placement?: object): void;
  /** Rows between the terminal top and this panel's bottom edge; zero after leave. */
  available(): number;
  /** Bottom margin and available rows taking already-placed siblings into account. */
  paintBounds(): { bottom: number; room: number };
  /** Reserve the natural height for following layouts, even when this paint must be shorter. */
  measure(height: number): void;
  /** Snapshot the current focus chain to restore focus if this dock reveals later. */
  captureRevealFocus(): (handle: {
    isHidden(): boolean;
    isFocused(): boolean;
    focus(): void;
  }) => void;
  leave(): void;
}
export interface StackedOverlayOptions {
  anchor: "bottom-right";
  readonly width: number;
  minWidth: number;
  readonly margin: { bottom: number };
  readonly maxHeight: number;
  visible(): boolean;
  nonCapturing: boolean;
}
/** Exact placement of a live member of this renderer's dock column. */
export function isDockPlacement(host: StackHost, placement: object | undefined): boolean;
export function bindDockDialog(
  host: StackHost,
  placement: object,
  dialog: () => boolean,
): (() => void) | undefined;
/** Whether any member of the renderer's column had rows in the frame Pi last
 * wrote to the terminal. Undefined on a host that keeps no record of frames. */
export function columnInLastFrame(host: StackHost): boolean | undefined;
/** Rows a member joining now would have above the footer and current members. */
export function dockRoom(host: StackHost): number;
export function joinDock(host: StackHost): StackMember & {
  /** Predecessors have complete reservations in the composed viewport at the current shared width. */
  readonly predecessorsMeasured: boolean;
  /** This member has a nonempty frame not overwritten by a later-painted column sibling. */
  isPainted(): boolean | undefined;
  /** Refresh overlay content only, falling back to a normal repaint on other hosts. */
  requestRender(): void;
};
export function focusedComponent(host: object): unknown;
export function dropOverlayGesture(host: StackHost, component: object): void;
/** Consult newly opened captures before the former focus owner on dialog reveal. */
export function queueDialogFocus(host: StackHost, reveal: () => void, opening?: object): void;
/** Whether the keyboard is on a component Pi shows in the editor's place
 * (a confirmation, a selector, another extension's dialog). A dock steps aside
 * for it. False when the host does not say. */
export function dialogHoldsKeyboard(host: object): boolean;
/** Whether the keyboard is on a dialog a panel must not take it from: one in
 * the editor's place, or a capturing overlay other than `self`. */
export function keyboardOnDialog(host: object, self: unknown): boolean;
/** Whether `component` had rows in the frame Pi last wrote to the terminal.
 * Undefined on a host that keeps no record of its frames. */
export function inLastFrame(host: object, component: object): boolean | undefined;
export function focusOrigin(host: object): unknown[] | undefined;
export function focusRevealed(
  host: object,
  handle: { isHidden(): boolean; isFocused(): boolean; focus(): void },
  origin: unknown[] | undefined,
): void;
export function stackedOverlayOptions(
  member: StackMember,
  layout: {
    width: number | (() => number);
    minWidth?: number;
    /** Re-read during layout so appearance changes preserve reveal tracking. */
    minRows?: number | (() => number);
    /** Use with components which limit their frame to paintBounds().room. */
    fitPainted?: boolean;
    nonCapturing?: boolean;
    /** Deferred room notification. On Pi the same mount must still be shown and have painted rows. */
    onReveal?: () => void;
    /** Presentation-only pointer cleanup; no focus or lifecycle changes. */
    onHide?: () => void;
    /** Retire pointer state when members below move this member vertically. */
    onMove?: () => void;
    /** On each layout while a dialog in the editor's place has the keyboard and
     * this member steps aside. No focus or lifecycle changes. */
    onDialog?: () => void;
  },
): StackedOverlayOptions;
