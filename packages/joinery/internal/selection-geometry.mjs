/** Selection math in terminal cells. Only the bridge reads the renderer or tags native points. */

/** @typedef {{ x: number, y: number, width: number, height: number }} Rect */
/** @typedef {{ row: number, col: number }} Point */
/** @typedef {Point & { width: number, height: number }} Layout */
/** @typedef {{ columns: number, rows: number }} Size */
/** @typedef {{ body: Layout, press: Point, empty: boolean }} Geometry */

/** @param {unknown} value @returns {value is number} */
export function isInteger(value) {
  return typeof value === "number" && Number.isInteger(value);
}

/** Native overlays can be clipped or empty. Selection separately requires a
 * nonnegative origin and a fully visible body.
 * @param {Partial<Record<keyof Layout, unknown>> | undefined} box @returns {box is Layout} */
export function validBounds(box) {
  return (
    !!box &&
    isInteger(box.row) &&
    isInteger(box.col) &&
    isInteger(box.width) &&
    box.width >= 0 &&
    isInteger(box.height) &&
    box.height >= 0
  );
}

/** @param {Rect | undefined} rect @returns {rect is Rect} */
export function validRect(rect) {
  return (
    typeof rect === "object" &&
    rect !== null &&
    Number.isInteger(rect.x) &&
    Number.isInteger(rect.y) &&
    Number.isInteger(rect.width) &&
    Number.isInteger(rect.height) &&
    rect.x >= 0 &&
    rect.y >= 0 &&
    rect.width > 0 &&
    rect.height > 0
  );
}

/** @param {Rect | undefined} left @param {Rect | undefined} right */
export function sameRect(left, right) {
  return (
    left === right ||
    (!!left &&
      !!right &&
      left.x === right.x &&
      left.y === right.y &&
      left.width === right.width &&
      left.height === right.height)
  );
}

/** Convert the painted local rectangle once, at press time. Reject a body
 * that extends past its overlay rather than admitting a partial selection.
 * @param {Layout} layout @param {Rect} rect @returns {Layout | undefined} */
export function screenBody(layout, rect) {
  const fits = rect.x + rect.width <= layout.width && rect.y + rect.height <= layout.height;
  if (!fits) return undefined;
  return {
    row: layout.row + rect.y,
    col: layout.col + rect.x,
    width: rect.width,
    height: rect.height,
  };
}

/** Clipped chrome is fine, but the entire body must be on screen.
 * @param {Layout} body @param {Size | undefined} viewport */
export function bodyVisible(body, viewport) {
  return (
    !viewport ||
    (body.col >= 0 &&
      body.row >= 0 &&
      body.col + body.width <= viewport.columns &&
      body.row + body.height <= viewport.rows)
  );
}

/** @param {Layout} layout @param {number} x @param {number} y */
export function containsCell(layout, x, y) {
  return (
    x >= layout.col &&
    x < layout.col + layout.width &&
    y >= layout.row &&
    y < layout.row + layout.height
  );
}

/** Chrome owns just the pressed cell, not the body behind it.
 * @param {Geometry} domain @returns {Layout} */
export function coverageRect(domain) {
  return domain.empty ? { ...domain.press, width: 1, height: 1 } : domain.body;
}

/** @param {Layout} left @param {Layout} right */
export function overlaps(left, right) {
  const { col, row, width, height } = right;
  return (
    left.width > 0 &&
    left.height > 0 &&
    width > 0 &&
    height > 0 &&
    left.col < col + width &&
    col < left.col + left.width &&
    left.row < row + height &&
    row < left.row + left.height
  );
}

/** @param {Geometry} domain @param {{ x?: unknown, y?: unknown }} event @returns {Point} */
export function selectionPoint(domain, event) {
  const { body, press, empty } = domain;
  if (empty) return { ...press };
  const x =
    typeof event.x === "number" && Number.isFinite(event.x) ? Math.trunc(event.x) : body.col;
  const y =
    typeof event.y === "number" && Number.isFinite(event.y) ? Math.trunc(event.y) : body.row;
  const col = Math.max(body.col, Math.min(body.col + body.width - 1, x));
  const row = Math.max(body.row, Math.min(body.row + body.height - 1, y));
  return { row, col };
}

/** Intersect Pi's grapheme-aware half-open range, preserving unsupported native results.
 * @param {Layout} body @param {unknown} columns */
export function clipColumns(body, columns) {
  if (typeof columns !== "object" || columns === null) return columns;
  const range = /** @type {{ start?: unknown, end?: unknown }} */ (columns);
  if (typeof range.start !== "number" || typeof range.end !== "number") return columns;
  const start = Math.max(range.start, body.col);
  const end = Math.min(range.end, body.col + body.width);
  return { start, end: Math.max(start, end) };
}
