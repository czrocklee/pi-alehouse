import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { PartArea } from "./panel-parts.ts";

/** What a click on painted cells does. */
export interface ClickTarget {
  /** Which target this is, wherever another paint puts it: `Esc close` is not
   * `Esc back`, and one row of a list is not the next. */
  readonly name: string;
  readonly run: () => void;
  /** Leaves a layer. The second click of a double click does not leave another. */
  readonly leaves?: boolean | undefined;
}

type Pointer = Pick<TuiMouseEvent, "x" | "y"> & { readonly clickCount?: number | undefined };

export interface ClickTargets<Target extends ClickTarget> {
  /** Forget the painted targets: at the start of a paint, and once they are out of
   * date. A press goes on and is compared with the next paint. */
  clear(): void;
  /** Publish the areas of a part painted in row `y` from column `x`. */
  add(x: number, y: number, areas: readonly PartArea<Target>[]): void;
  /** Observe each Pi event before routing it. Claim a press without acting;
   * only a click can run. A disabled target counts as a miss. */
  mouse(
    event: TuiMouseEvent,
    enabled?: (target: Target) => boolean,
  ): {
    pressed?: Target | undefined;
    clicked?: Target | undefined;
  };
  /** For manual dispatch instead of `mouse`: record every left press, including misses. */
  press(event: Pointer): Target | undefined;
  /** A left click. Pass Pi's `clickCount` to guard repeats. Returns the original
   * pressed target if the latest paint still has its name in that cell. For hosts
   * reporting a click without a press, looks up the current target instead. */
  click(event: Pointer): Target | undefined;
  /** End a press, on anything that changes what the pointer is over: a key, the
   * wheel, a resize or a dialog. Pi can still count its click in a sequence. */
  cancel(): void;
}

/**
 * The cells of a panel that can be clicked. A panel can repaint while a button
 * is held, and put another target under the pointer. Both ends of a click must
 * be on one target. Pi counts double and triple clicks by component and screen
 * cell, so a repeat must still name the first action even after a repaint.
 */
export function createClickTargets<
  Target extends ClickTarget = ClickTarget,
>(): ClickTargets<Target> {
  let targets: { x: number; end: number; y: number; target: Target }[] = [];
  let pressed:
    { x: number; y: number; target: Target | undefined; cancelled?: boolean } | undefined;
  // A missed first click (null) rules out every target. A host may also start
  // reporting mid-sequence, in which case we have no first click to compare.
  let firstName: string | null | undefined;
  type Enabled = (target: Target) => boolean;
  function at({ x, y }: Pointer, enabled?: Enabled): Target | undefined {
    const hit = targets.find((area) => area.y === y && x >= area.x && x < area.end)?.target;
    return hit && enabled && !enabled(hit) ? undefined : hit;
  }
  function press(event: Pointer, enabled?: Enabled) {
    const target = at(event, enabled);
    pressed = { x: event.x, y: event.y, target };
    return target;
  }
  function click(event: Pointer, enabled?: Enabled) {
    const start = pressed;
    pressed = undefined;
    const target = at(event, enabled);
    // Even a cancelled first press names the action, not its replacement.
    if ((event.clickCount ?? 1) <= 1) firstName = (start ? start.target : target)?.name ?? null;
    else if (target?.leaves || (firstName !== undefined && target?.name !== firstName))
      return undefined;
    if (!target || start?.cancelled) return undefined;
    if (!start) return target;
    const same = start.target?.name === target.name && start.x === event.x && start.y === event.y;
    return same ? start.target : undefined;
  }
  function cancel() {
    if (pressed) pressed.cancelled = true;
  }
  return {
    clear() {
      targets = [];
    },
    add(x, y, areas) {
      for (const { start, end, action } of areas)
        targets.push({ x: x + start, end: x + end, y, target: action });
    },
    press,
    click,
    cancel,
    mouse(event, enabled) {
      if (event.type === "wheel") cancel();
      // Pi counts a claimed click with any button. Only a left press can act.
      if (event.type === "press")
        return { pressed: press(event, event.button === "left" ? enabled : () => false) };
      if (event.type === "click") {
        const primary = event.button === "left" || (event.button === "none" && pressed);
        return { clicked: click(event, primary ? enabled : () => false) };
      }
      return {};
    },
  };
}
