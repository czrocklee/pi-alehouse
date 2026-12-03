/** Remove an overlay Pi inserted but never returned a handle for. */
export function rollbackUnreturnedOverlay(
  renderer: object,
  view: object,
  placement: object | undefined,
): void;
/** `tui.showOverlay(view, placement)`, rolling back Pi's insertion if it
 * throws before returning the handle. */
export function mountOverlay<H>(
  tui: { showOverlay(view: object, placement?: object): H },
  view: object,
  placement?: object,
): H;
