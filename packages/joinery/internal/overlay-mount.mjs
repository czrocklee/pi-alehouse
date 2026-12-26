import { resolveTuiRenderer } from "./tui-renderer-identity.mjs";

/** Fullscreen Pi always recomposes overlays, even when it reuses transcript
 * rows. Never send an old mount's request through a redirected TUI reference.
 * @param {object | undefined} host @param {object | undefined} renderer
 * @param {() => void} fallback
 */
export function requestOverlayRender(host, renderer, fallback) {
  if (renderer && renderer !== host && resolveTuiRenderer(host) !== renderer) return;
  const viewOnly = renderer && Reflect.get(renderer, "requestViewRender");
  if (typeof viewOnly === "function") Reflect.apply(viewOnly, renderer, []);
  else fallback();
}

/** Pi 1.10.0 inserts before it focuses, hides the cursor and schedules paint.
 * There is no public by-entry removal until it returns a handle. Do not use
 * hideOverlay(): a host callback may have inserted a foreign overlay above us.
 * @param {object} renderer @param {object} view @param {object | undefined} placement
 */
export function rollbackUnreturnedOverlay(renderer, view, placement) {
  const native = /** @type {any} */ (renderer);
  const { overlayStack: stack, renderedOverlayLayouts: layouts } = native;
  if (
    !Array.isArray(stack) ||
    !Array.isArray(layouts) ||
    typeof native.clearOverlayFocusRestoreFor !== "function" ||
    typeof native.retargetOverlayPreFocus !== "function" ||
    typeof native.getFocusedComponent !== "function" ||
    typeof native.setFocus !== "function" ||
    typeof native.requestRender !== "function"
  )
    return; // Unrecognized internals: never guess which entry to remove.
  const matches = stack.filter((entry) => entry?.component === view && entry.options === placement);
  const [entry] = matches;
  if (!entry || matches.length !== 1) return; // Absent or ambiguous ownership.
  if (entry.preFocus !== null && typeof entry.preFocus?.render !== "function") return;
  native.clearOverlayFocusRestoreFor(entry);
  native.retargetOverlayPreFocus(entry);
  const index = stack.indexOf(entry);
  if (native.overlayStack !== stack || index < 0) return;
  stack.splice(index, 1);
  // A synchronous host render can have cached a mouse hit before throwing.
  if (native.renderedOverlayLayouts === layouts) {
    for (let index = layouts.length - 1; index >= 0; index--) {
      if (layouts[index]?.entry === entry) layouts.splice(index, 1);
    }
  }
  // Return only the focus we displaced, leaving any newer recipient alone.
  if (native.getFocusedComponent() === view) native.setFocus(entry.preFocus);
  native.requestRender();
}

/** `tui.showOverlay(view, placement)`. If Pi throws after inserting the
 * overlay, before it returns a handle, removes that entry and returns only the
 * focus it took, then rethrows. Never removes another overlay.
 * @template H
 * @param {{ showOverlay(view: object, placement?: object): H }} tui
 * @param {object} view
 * @param {object} [placement]
 * @returns {H}
 */
export function mountOverlay(tui, view, placement) {
  // Take the rollback target before invoking the caller's API. A Pi stable
  // reference can forward to a different renderer by the time it throws.
  const renderer = resolveTuiRenderer(tui);
  try {
    return tui.showOverlay(view, placement);
  } catch (error) {
    try {
      if (renderer) rollbackUnreturnedOverlay(renderer, view, placement);
    } catch {
      // The mount failure is the error to report.
    }
    throw error;
  }
}
