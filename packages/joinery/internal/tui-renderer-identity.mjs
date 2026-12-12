/** Pi 1.10.0's stable TUI reference forwards Object.valueOf() with the live
 * renderer as `this`. Private hooks must modify that renderer, not the proxy's
 * unused target. Raw and structural hosts need no proxy support.
 * @param {object} [host] @returns {object | undefined}
 */
export function resolveTuiRenderer(host) {
  if (typeof host !== "object" || host === null) return undefined;
  try {
    const valueOf = Reflect.get(host, "valueOf");
    const renderer = typeof valueOf === "function" ? Reflect.apply(valueOf, host, []) : undefined;
    return typeof renderer === "object" && renderer !== null ? renderer : host;
  } catch {
    return undefined; // Optional native integration: an unavailable reference is inert.
  }
}

/** @typedef {{entry: object, row: number, col: number} | "local"} ButtonTarget */

/** Identity beneath a panel button, not the keyboard focus or captured component.
 * Pi 1.10.0 dispatches a fresh press to the last painted layout covering its screen
 * cell, then uses the press-time transform even if that entry moves or is covered.
 * A container can forward a press in child-local coordinates. Keep the overlay
 * entry and its screen origin; let the child button check its own local hit.
 * @param {object | undefined} host
 * @param {{type: string, screenX?: number, screenY?: number}} event
 * @returns {ButtonTarget | undefined} `local` for structural dispatch; undefined for a stale/unknown native hit.
 */
export function paintedButtonTarget(host, event) {
  const { screenX, screenY } = event;
  if (!host || (screenX === undefined && screenY === undefined)) return "local";
  try {
    const renderer = resolveTuiRenderer(host);
    if (!renderer) return;
    if (!("mousePressTarget" in renderer)) return "local";
    // A chord delivered to an old capture is not a fresh native hit test.
    if (
      event.type === "press" &&
      (renderer.mousePressTarget || Reflect.get(renderer, "mouseCapture"))
    )
      return;
    const layouts = Reflect.get(renderer, "renderedOverlayLayouts");
    if (
      !Array.isArray(layouts) ||
      typeof screenX !== "number" ||
      typeof screenY !== "number" ||
      !Number.isInteger(screenX) ||
      !Number.isInteger(screenY)
    )
      return;
    for (let i = layouts.length - 1; i >= 0; i--) {
      const { row, col, width, height, entry } = layouts[i];
      if (![row, col, width, height].every(Number.isInteger) || width < 0 || height < 0) return;
      if (screenX < col || screenX >= col + width || screenY < row || screenY >= row + height)
        continue;
      if (entry && typeof entry === "object") return { entry, row, col };
      return; // Never look through the frontmost hit.
    }
  } catch {
    // Unavailable native geometry cannot authorize a captured button.
  }
}

/** @param {ReturnType<typeof paintedButtonTarget>} press @param {ReturnType<typeof paintedButtonTarget>} release */
export function sameButtonTarget(press, release) {
  if (!press || !release) return false;
  if (press === "local" || release === "local") return press === release;
  return press.entry === release.entry && press.row === release.row && press.col === release.col;
}
