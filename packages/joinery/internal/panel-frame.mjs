/** Pure framing primitives shared by separately bundled Pi extensions.
 * No SDK import or mutable runtime state: consumers provide their own theme. */
export const PANEL_FRAME = Object.freeze({
  tl: "╭",
  tr: "╮",
  bl: "╰",
  br: "╯",
  v: "│",
  h: "─",
  ml: "├",
  mr: "┤",
  close: "✕",
});

/** Every panel closes from the right end of its top edge: `╭─ Title ─ ✕ ─╮`.
 * These are the layout columns of the ` ✕ ─╮` tail; only the glyph is a hit. */
export const PANEL_CLOSE_COLUMNS = 5;
/** Narrower than this, an inlaid edge (`╭─ … ✕ ─╮`) has no room left for the
 * control; the panel then paints none, rather than a fragment that cannot be
 * hit. Titles and inlays share the bound so hit tests need not know which. */
const MIN_CLOSABLE_WIDTH = 9;

/** @typedef {Readonly<{ top: boolean, bottom: boolean, left: boolean, right: boolean }>} FrameEdges */
/** @typedef {{ fg(color: "borderAccent" | "borderMuted", text: string): string }} FrameTheme */
/** @typedef {{ fg(color: "borderAccent" | "borderMuted" | "muted" | "accent", text: string): string, bold?(text: string): string }} CloseTheme */

/** @param {boolean | undefined} emphasized */
const sideGlyph = (emphasized) => (emphasized ? "║" : PANEL_FRAME.v);

/** Select only the glyphs owned by the frame. Corners match both adjacent
 * edges; dividers join the sides but keep their own horizontal rule thin.
 * @param {FrameEdges} [edges]
 */
export function frameGlyphs(edges) {
  const { top, bottom, left, right } = edges ?? {};
  return {
    tl: top ? (left ? "╔" : "╒") : left ? "╓" : PANEL_FRAME.tl,
    tr: top ? (right ? "╗" : "╕") : right ? "╖" : PANEL_FRAME.tr,
    bl: bottom ? (left ? "╚" : "╘") : left ? "╙" : PANEL_FRAME.bl,
    br: bottom ? (right ? "╝" : "╛") : right ? "╜" : PANEL_FRAME.br,
    top: top ? "═" : PANEL_FRAME.h,
    bottom: bottom ? "═" : PANEL_FRAME.h,
    left: sideGlyph(left),
    right: sideGlyph(right),
    ml: left ? "╟" : PANEL_FRAME.ml,
    mr: right ? "╢" : PANEL_FRAME.mr,
  };
}

// eslint-disable-next-line no-control-regex -- allow SGR styling, not cursor movement
const SGR = /\x1b\[[\d;:]*m/gu;

/** Pi's live theme proxies property reads, not `in` checks. A host's palette
 * says nothing about which roles its `fg` accepts.
 * @param {FrameTheme & { bold?(text: string): unknown, style?(text: string, options: { fg: "border" }): unknown }} theme
 * @param {boolean} focused
 * @param {string} text */
function paintCorner(theme, focused, text) {
  let corner = text;
  try {
    const painted = focused ? theme.bold?.(text) : theme.style?.(text, { fg: "border" });
    if (typeof painted === "string" && painted.replace(SGR, "") === text) {
      if (!focused) return painted;
      corner = painted;
    }
    // A foreground-only adapter can have an unrelated async method.
    if (painted !== null && (typeof painted === "object" || typeof painted === "function"))
      void Promise.resolve(painted).catch(() => {});
  } catch {
    // Neither optional method is part of the minimum frame theme.
  }
  return theme.fg(focused ? "borderAccent" : "borderMuted", corner);
}

/** Each corner takes one adjacent horizontal cell. On a three-column edge
 * the two corners share that cell.
 * @param {FrameTheme} theme
 * @param {boolean} focused
 * @param {string} left
 * @param {string} line
 * @param {string} right
 */
export function panelStroke(theme, focused, left, line, right) {
  if (left && line) {
    left += line[0];
    line = line.slice(1);
  }
  if (right && line) {
    right = line.slice(-1) + right;
    line = line.slice(0, -1);
  }
  return (
    (left ? paintCorner(theme, focused, left) : "") +
    (line ? theme.fg("borderMuted", line) : "") +
    (right ? paintCorner(theme, focused, right) : "")
  );
}

/**
 * @param {FrameTheme} theme
 * @param {number} width
 * @param {"top" | "bottom" | "divider"} kind
 * @param {FrameEdges} [edges]
 * @param {boolean} [focused]
 */
export function panelRule(theme, width, kind, edges, focused = true) {
  if (width <= 0) return "";
  const { tl, tr, bl, br, top, bottom, ml, mr } = frameGlyphs(edges);
  if (kind === "divider")
    return theme.fg(
      "borderMuted",
      width === 1 ? PANEL_FRAME.h : ml + PANEL_FRAME.h.repeat(width - 2) + mr,
    );
  const stroke = kind === "top" ? top : bottom;
  if (width === 1) return panelStroke(theme, focused, "", stroke, "");
  return panelStroke(
    theme,
    focused,
    kind === "top" ? tl : bl,
    stroke.repeat(width - 2),
    kind === "top" ? tr : br,
  );
}

/**
 * @param {FrameTheme} theme
 * @param {FrameEdges} [edges]
 * @param {"left" | "right"} [side]
 */
export function panelSide(theme, edges, side = "left") {
  return theme.fg("borderMuted", sideGlyph(edges?.[side]));
}

/**
 * The close glyph's single cell on row 0 of a panel painted `width` columns
 * wide, or undefined when it is too narrow to carry one. Painting and hit
 * testing both ask this, so they cannot disagree about where the control is.
 * @param {number} width
 * @returns {{ x: number, width: number } | undefined}
 */
export function panelCloseHit(width) {
  return width >= MIN_CLOSABLE_WIDTH ? { x: width - PANEL_CLOSE_COLUMNS + 1, width: 1 } : undefined;
}

/** The top edge's closing tail, ` ✕ ─╮`, exactly PANEL_CLOSE_COLUMNS wide.
 * Hover changes only the glyph's emphasis, never the border or hit geometry.
 * @param {CloseTheme} theme
 * @param {boolean} [hovered]
 * @param {FrameEdges} [edges]
 * @param {boolean} [focused]
 */
export function panelCloseTail(theme, hovered = false, edges, focused = true) {
  const { top, tr } = frameGlyphs(edges);
  const glyph = hovered
    ? (theme.bold?.(PANEL_FRAME.close) ?? PANEL_FRAME.close)
    : PANEL_FRAME.close;
  return (
    " " +
    theme.fg(hovered ? "accent" : "muted", glyph) +
    " " +
    panelStroke(theme, focused, "", top, tr)
  );
}

/** Pi inserts resets around a clipped ellipsis. Keep it in the name's style
 * without stripping styles from an already painted label.
 * @param {string} text
 * @param {number} columns
 * @param {{clip: (text: string, columns: number) => string}} metrics */
export function clipTitle(text, columns, metrics) {
  const clipped = metrics.clip(text, columns);
  return clipped === text || text.includes("\x1b") ? clipped : clipped.replace(SGR, "");
}

/** Pi measures through ANSI boundaries but slices each run separately. Keep
 * any cells a modifier borrows from a neighboring space inside its own run.
 * @param {string} text
 * @param {{width: (text: string) => number}} metrics */
export function titleRun(text, metrics) {
  const width = metrics.width(text);
  const left = Math.max(0, width + 1 - metrics.width(" " + text));
  const right = Math.max(0, width + 1 - metrics.width(text + " "));
  return " ".repeat(left) + text + " ".repeat(right);
}

/** @param {{ fg(color: "accent", text: string): string, bold(text: string): string }} theme
 * @param {string} name */
export function panelName(theme, name) {
  return name ? theme.fg("accent", theme.bold(name)) : "";
}

/** Shared simple title edge, without inlaid actions or additional hit targets.
 * Consumers supply terminal metrics so this leaf has no SDK dependency.
 * Always exactly `width` columns (empty at 0 or less): below room for a
 * one-column label it degrades to a bare edge instead of overflowing.
 * @param {CloseTheme & {bold: (text: string) => string}} theme
 * @param {number} width
 * @param {string} title
 * @param {{clip: (text: string, columns: number) => string, width: (text: string) => number}} metrics
 * @param {boolean} [closable]
 * @param {boolean} [closeHovered]
 * @param {FrameEdges} [edges]
 * @param {boolean} [focused]
 */
export function panelTitleRow(
  theme,
  width,
  title,
  metrics,
  closable = false,
  closeHovered = false,
  edges,
  focused = true,
) {
  if (width <= 0) return "";
  const { tl, tr, top } = frameGlyphs(edges);
  const close = closable && !!panelCloseHit(width);
  const tailWidth = close ? PANEL_CLOSE_COLUMNS : 1;
  if (width < tailWidth + 3) return panelRule(theme, width, "top", edges, focused);
  const room = width - 1 - tailWidth;
  const label = clipTitle(` ${title} `, Math.max(1, room - 1), metrics);
  const fill = top.repeat(Math.max(0, room - metrics.width(label) - 1));
  return (
    panelStroke(theme, focused, tl, top, "") +
    panelName(theme, label) +
    panelStroke(theme, focused, "", fill, close ? "" : tr) +
    (close ? panelCloseTail(theme, closeHovered, edges, focused) : "")
  );
}
