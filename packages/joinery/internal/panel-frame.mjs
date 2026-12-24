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
/** @typedef {{ fg: (color: "borderAccent" | "borderMuted", text: string) => string }} FrameTheme */
/** @typedef {{ fg: (color: "borderAccent" | "muted" | "accent", text: string) => string, bold?: (text: string) => string }} CloseTheme */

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

/**
 * @param {FrameTheme} theme
 * @param {number} width
 * @param {"top" | "bottom" | "divider"} kind
 * @param {FrameEdges} [edges]
 */
export function panelRule(theme, width, kind, edges) {
  if (width <= 0) return "";
  const { tl, tr, bl, br, top, bottom, ml, mr } = frameGlyphs(edges);
  /** @type {[string, string, string, "borderAccent" | "borderMuted"]} */
  const [left, rule, right, color] =
    kind === "top"
      ? [tl, top, tr, "borderAccent"]
      : kind === "bottom"
        ? [bl, bottom, br, "borderAccent"]
        : [ml, PANEL_FRAME.h, mr, "borderMuted"];
  if (width === 1) return theme.fg(color, rule);
  return theme.fg(color, left + rule.repeat(Math.max(0, width - 2)) + right);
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
 */
export function panelCloseTail(theme, hovered = false, edges) {
  const { top, tr } = frameGlyphs(edges);
  const glyph = hovered
    ? (theme.bold?.(PANEL_FRAME.close) ?? PANEL_FRAME.close)
    : PANEL_FRAME.close;
  return (
    " " + theme.fg(hovered ? "accent" : "muted", glyph) + " " + theme.fg("borderAccent", top + tr)
  );
}

/** Shared simple title edge, without inlaid actions or additional hit targets.
 * Consumers supply terminal metrics so this leaf has no SDK dependency.
 * Always exactly `width` columns (empty at 0 or less): below room for a
 * one-column label it degrades to a bare edge instead of overflowing.
 * @param {{fg: (color: "borderAccent" | "muted" | "accent", text: string) => string, bold: (text: string) => string}} theme
 * @param {number} width
 * @param {string} title
 * @param {{clip: (text: string, columns: number) => string, width: (text: string) => number}} metrics
 * @param {boolean} [closable]
 * @param {boolean} [closeHovered]
 * @param {FrameEdges} [edges]
 * @param {boolean} [focused] False leaves the title in plain bold.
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
  if (width < tailWidth + 3) {
    if (width === 1) return theme.fg("borderAccent", top);
    return theme.fg("borderAccent", tl + top.repeat(width - 2) + tr);
  }
  const room = width - 1 - tailWidth;
  const label = metrics.clip(` ${title} `, Math.max(1, room - 1));
  return (
    theme.fg("borderAccent", tl + top) +
    (focused ? theme.fg("accent", theme.bold(label)) : theme.bold(label)) +
    theme.fg("borderAccent", top.repeat(Math.max(0, room - metrics.width(label) - 1))) +
    (close ? panelCloseTail(theme, closeHovered, edges) : theme.fg("borderAccent", tr))
  );
}
