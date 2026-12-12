import { isViewportTUI, type TUI } from "@earendil-works/pi-tui";

// A covered wrapper can still be held by a foreign method. Leave a flag on
// that renderer so even a separate Lantern copy won't wrap it again. No mount
// state is stored in the flag.
const hasBottomHook = Symbol.for("pi-alehouse:lantern:bottom-footer:v1");
type Frame = { row?: string };
type Hook = { renderer?: TUI; frame?: Frame };

/** Pi 1.10.0's stable TUI reference forwards Object.valueOf() with the live
 * renderer as `this`. Private hooks must modify that renderer, not the proxy. */
function resolveTuiRenderer(host: object | undefined): TUI | undefined {
  if (typeof host !== "object" || host === null) return undefined;
  try {
    const valueOf: unknown = Reflect.get(host, "valueOf");
    const renderer: unknown =
      typeof valueOf === "function" ? Reflect.apply(valueOf, host, []) : undefined;
    return (typeof renderer === "object" && renderer !== null ? renderer : host) as TUI;
  } catch {
    return undefined;
  }
}

function wrapRender(original: TUI["render"], hook: Hook): TUI["render"] {
  return function renderWithBottomFooter(this: TUI, width) {
    if (hook.renderer !== this || this.render !== renderWithBottomFooter || this.mode !== "regular")
      return original.call(this, width);
    const previous = hook.frame;
    const frame: Frame = {};
    hook.frame = frame;
    let lines: readonly string[];
    try {
      lines = original.call(this, width);
    } finally {
      hook.frame = hook.renderer === this ? previous : undefined;
    }
    if (
      hook.renderer !== this ||
      this.render !== renderWithBottomFooter ||
      this.mode !== "regular" ||
      frame.row === undefined ||
      lines.at(-1) !== frame.row
    )
      return lines;
    const padding = Math.max(0, this.terminal.rows - lines.length);
    if (padding === 0) return lines;

    // Materialize only a short viewport; Pi owns the original cached rows.
    const padded = lines.slice();
    const last = lines.length - 1;
    padded.length += padding;
    padded.fill(" ".repeat(width), last, last + padding);
    padded[last + padding] = frame.row;
    return padded;
  };
}

function attach(renderer: TUI) {
  // Native fullscreen already docks the footer. Structural hosts can change
  // mode in place; the wrapper only pads while they report regular mode.
  if (isViewportTUI(renderer) || Object.hasOwn(renderer, hasBottomHook)) return;
  const own = Object.getOwnPropertyDescriptor(renderer, "render");
  if (own && !own.writable) return;
  const original = Reflect.get(renderer, "render") as TUI["render"] | undefined;
  if (typeof original !== "function") return;
  const hook: Hook = { renderer };
  const wrapped = wrapRender(original, hook);
  if (!Reflect.defineProperty(renderer, hasBottomHook, { value: true, configurable: true })) return;
  const descriptor = own
    ? { ...own, value: wrapped }
    : { value: wrapped, writable: true, configurable: true, enumerable: true };
  if (!Reflect.defineProperty(renderer, "render", descriptor)) {
    Reflect.deleteProperty(renderer, hasBottomHook);
    return;
  }
  return {
    hook,
    detach() {
      // Deactivate even if a foreign method prevents restoration, without
      // retaining this attachment, its renderer or the mounting component.
      hook.renderer = undefined;
      hook.frame = undefined;
      if (Object.getOwnPropertyDescriptor(renderer, "render")?.value !== wrapped) return;
      const restored = own
        ? Reflect.defineProperty(renderer, "render", own)
        : Reflect.deleteProperty(renderer, "render");
      if (restored) Reflect.deleteProperty(renderer, hasBottomHook);
    },
  };
}

/** Bind one mounted footer. Refresh on component invalidation and report its
 * final row from render(); dispose when it is displaced or the session ends. */
export function bindBottomFooter(reference: TUI) {
  let tui: TUI | undefined = reference;
  let renderer: TUI | undefined;
  let attachment: ReturnType<typeof attach>;
  const invalidate = () => {
    const next = resolveTuiRenderer(tui);
    if (next === renderer) return;
    attachment?.detach();
    renderer = next;
    attachment = next && attach(next);
  };
  invalidate();
  return {
    invalidate,
    painted(row: string) {
      const frame = attachment?.hook.frame;
      if (frame) frame.row = row;
    },
    dispose() {
      tui = undefined;
      invalidate();
    },
  };
}
