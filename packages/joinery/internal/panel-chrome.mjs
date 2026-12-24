/** Pure panel chrome shared by separately bundled Pi extensions.
 *
 * Labels sit on the border or in a three-row inset band below it. Consumers
 * can supply a per-panel placement where supported, without changing the
 * shared cross-bundle panel appearance. The border itself never disappears. No SDK
 * import: consumers inject terminal metrics and their own theme.
 */
import {
  PANEL_FRAME,
  PANEL_CLOSE_COLUMNS,
  frameGlyphs,
  panelCloseHit,
  panelCloseTail,
  panelRule,
  panelSide,
  panelTitleRow,
} from "./panel-frame.mjs";

const REGISTRY_KEY = Symbol.for("pi-alehouse:joinery:panel-appearance:v1");
// A blank inset band must reserve no label cells for click targets.
const MIN_INSET_LABEL_WIDTH = 7;

/** @typedef {"border" | "inside" | "plain"} BorderLabelPlacement */
/** @typedef {{ fg: (color: "borderAccent" | "borderMuted" | "muted" | "accent", text: string) => string, bold: (text: string) => string }} ChromeTheme */
/** @typedef {{ clip: (text: string, columns: number) => string, width: (text: string) => number }} ChromeMetrics */
/** @typedef {{ placement: BorderLabelPlacement, rows: number, labelY: number }} ChromeBand */
/** @typedef {{ top: ChromeBand, bottom: ChromeBand, rows: number, bodyY: number, footerFromBottom: number }} ChromeLayout */
/** @typedef {{ borderLabels: boolean, listeners: Set<() => void> }} AppearanceState */
/** @typedef {{ start?: boolean, end?: boolean }} InlayFlush */
/** @typedef {import("./panel-frame.mjs").FrameEdges} FrameEdges */
/** @typedef {{ closable?: boolean, closeHovered?: boolean, edges?: FrameEdges }} InsetOptions */

/** @returns {AppearanceState} */
function appearanceState() {
  const globals = /** @type {Record<symbol, unknown>} */ (/** @type {unknown} */ (globalThis));
  const existing = globals[REGISTRY_KEY];
  if (existing && typeof existing === "object") {
    const state = /** @type {AppearanceState} */ (existing);
    if (typeof state.borderLabels === "boolean" && state.listeners instanceof Set) return state;
  }
  /** @type {AppearanceState} */
  const state = { borderLabels: true, listeners: new Set() };
  globals[REGISTRY_KEY] = state;
  return state;
}

/** Whether labels currently sit on the border (the default). Joinery's own
 * geometry reads this; consumers use `panelAppearance()`. */
export function borderLabelsEnabled() {
  return appearanceState().borderLabels;
}

/** @typedef {{ readonly borderLabels: boolean }} PanelAppearance */

/**
 * The process-wide appearance every Joinery panel follows, shared by all
 * bundled copies. Joinery reads no settings: a product applies the user's choice.
 * @returns {PanelAppearance}
 */
export function panelAppearance() {
  return Object.freeze({ borderLabels: borderLabelsEnabled() });
}

/**
 * Apply a resolved appearance. Every given field is validated before any is
 * applied, and an omitted field keeps its value. Only an actual change
 * notifies; observers are isolated so one broken subscriber cannot block the
 * others or the change.
 * @param {Partial<PanelAppearance>} appearance
 */
export function applyPanelAppearance(appearance) {
  if (!appearance || typeof appearance !== "object")
    throw new TypeError("panel appearance must be an object");
  const { borderLabels } = appearance;
  if (borderLabels !== undefined && typeof borderLabels !== "boolean")
    throw new TypeError("border labels must be a boolean");
  const state = appearanceState();
  if (borderLabels === undefined || state.borderLabels === borderLabels) return;
  state.borderLabels = borderLabels;
  for (const listener of [...state.listeners]) {
    try {
      listener();
    } catch {
      // A broken observer must not stop the others or the change.
    }
  }
}

/**
 * Each subscription is independent, even when two panels share a callback.
 * Call the idempotent disposer when its panel is torn down.
 * @param {() => void} listener
 * @returns {() => void}
 */
export function onPanelAppearanceChange(listener) {
  if (typeof listener !== "function")
    throw new TypeError("panel appearance listener must be a function");
  const state = appearanceState();
  const notify = () => listener();
  state.listeners.add(notify);
  return () => {
    state.listeners.delete(notify);
  };
}

/** @param {ChromeTheme} theme @param {string} text */
const outer = (theme, text) => theme.fg("borderAccent", text);

/**
 * Normalize caller geometry: floor finite widths, collapse everything else.
 * @param {number} width @returns {number}
 */
function normalizeWidth(width) {
  return Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
}

/** @param {ChromeMetrics} metrics @param {string} text @returns {number} */
function measuredWidth(metrics, text) {
  try {
    const value = metrics.width(text);
    return Number.isFinite(value) && value >= 0 ? value : 0;
  } catch {
    return 0;
  }
}

/** @param {ChromeMetrics} metrics @param {string} text @param {number} columns @returns {string} */
function clipped(metrics, text, columns) {
  if (columns <= 0) return "";
  try {
    const value = metrics.clip(text, columns);
    return typeof value === "string" ? value : "";
  } catch {
    return "";
  }
}

/** A leading modifier can join the chrome's last grapheme and occupy fewer
 * cells than it would alone. Fit and pad the measured label in that context.
 * @param {ChromeMetrics} metrics @param {string} prefix @param {string} label @param {number} capacity
 */
function fitLabel(metrics, prefix, label, capacity) {
  const text = clipped(metrics, typeof label === "string" ? label : "", capacity);
  const used = Math.max(0, measuredWidth(metrics, prefix + text) - measuredWidth(metrics, prefix));
  return used <= capacity
    ? { text, remaining: capacity - used }
    : { text: "", remaining: capacity };
}

/** @param {number} width @param {"top" | "bottom"} kind @param {boolean} closable */
const inlayClosable = (width, kind, closable) =>
  kind === "top" && closable && !!panelCloseHit(width);

/**
 * Columns `panelInlay` leaves for its inlay at this width, shared so every
 * panel budgets the same label capacity. Nonfinite, negative and fractional widths normalize to a finite
 * floor.
 * @param {number} width
 * @param {"top" | "bottom"} kind
 * @param {boolean} [closable]
 * @returns {number}
 */
export function panelInlayWidth(width, kind, closable = false) {
  return panelLabelWidth(width, kind, closable, true);
}

/**
 * Where a label starts: past the corner, a rule cell and a space on the edge, or
 * level with the body text inside the frame.
 * @param {boolean} [borderLabels] Omit to follow the shared panel appearance.
 * @returns {number}
 */
export function panelLabelColumn(borderLabels = borderLabelsEnabled()) {
  return borderLabels ? 3 : 2;
}

/** @param {number} columns @param {boolean} close @param {boolean} borderLabels */
function labelCapacity(columns, close, borderLabels) {
  const start = panelLabelColumn(borderLabels);
  const tail = close ? PANEL_CLOSE_COLUMNS : start;
  return Math.max(0, columns - (start + tail));
}

/**
 * Columns a label may use in the chosen placement. An inset label reaches as far
 * as the body text, or up to the close control.
 * @param {number} width
 * @param {"top" | "bottom"} kind
 * @param {boolean} [closable]
 * @param {boolean} [borderLabels] Omit to follow the shared panel appearance.
 * @returns {number}
 */
export function panelLabelWidth(
  width,
  kind,
  closable = false,
  borderLabels = borderLabelsEnabled(),
) {
  const columns = normalizeWidth(width);
  if (!borderLabels && columns < MIN_INSET_LABEL_WIDTH) return 0;
  return labelCapacity(columns, inlayClosable(columns, kind, closable), borderLabels);
}

/**
 * Top or bottom edge with chrome inlaid between the corners. Unused columns
 * are rule, so the box cannot trail off into the conversation behind it. A
 * closable top edge ends in the close control instead of `─╮`. An inlay that
 * begins (`flush.start`) or ends (`flush.end`) in rule of its own has that
 * pad column drawn as rule too, so the edge meets the corner unbroken while
 * every inlay column stays put. Metrics are injected so this leaf has no SDK
 * dependency.
 * Below six columns the edge degrades to a bare `panelRule` instead of
 * overflowing the corner chrome.
 * @param {ChromeTheme} theme
 * @param {number} width
 * @param {string} inlay
 * @param {"top" | "bottom"} kind
 * @param {ChromeMetrics} metrics
 * @param {boolean} [closable]
 * @param {boolean} [closeHovered]
 * @param {InlayFlush} [flush]
 * @param {FrameEdges} [edges]
 * @returns {string}
 */
export function panelInlay(
  theme,
  width,
  inlay,
  kind,
  metrics,
  closable = false,
  closeHovered = false,
  flush = {},
  edges,
) {
  const columns = normalizeWidth(width);
  // Below six columns even the corner/rule chrome cannot fit around a label;
  // degrade to the bare edge instead of overflowing the corners.
  if (columns < 6) return panelRule(theme, columns, kind, edges);
  const { top, bottom, tl, tr, bl, br } = frameGlyphs(edges);
  const rule = kind === "top" ? top : bottom;
  const close = inlayClosable(columns, kind, closable);
  const capacity = labelCapacity(columns, close, true);
  const options = flush ?? {};
  const prefix =
    outer(theme, (kind === "top" ? tl : bl) + rule) + (options.start ? outer(theme, rule) : " ");
  const { text, remaining } = fitLabel(metrics, prefix, inlay, capacity);
  const left = prefix + text;
  if (close) {
    // The close tail already starts with a space. Separate a short title from
    // the rule, but don't add another pad when the inlay fills its whole width.
    const fill =
      remaining >= 2
        ? " " + outer(theme, rule.repeat(remaining - 1))
        : outer(theme, rule.repeat(remaining));
    return left + fill + panelCloseTail(theme, closeHovered, edges);
  }
  return (
    left +
    (options.end ? "" : " ") +
    outer(theme, rule.repeat(remaining + (options.end ? 1 : 0)) + rule + (kind === "top" ? tr : br))
  );
}

/**
 * The three-row inside band for a label that cannot sit on the border: a bare
 * outer rule, the label row, and a separator. The bottom band reverses the
 * order. The label lines up with the body text and has the capacity of
 * `panelLabelWidth`; a closable top row keeps the close glyph at its shared
 * `width - 4` column, with the tail's remaining cells as padding rather than
 * rule. Tiny widths degrade to rules and a blank body, never an
 * overflow.
 * @param {ChromeTheme} theme
 * @param {number} width
 * @param {string} label
 * @param {"top" | "bottom"} kind
 * @param {ChromeMetrics} metrics
 * @param {InsetOptions} [options]
 * @returns {[string, string, string]}
 */
export function panelInsetLabelRows(theme, width, label, kind, metrics, options = {}) {
  const columns = normalizeWidth(width);
  const top = kind !== "bottom";
  const edges = options?.edges;
  const edge = panelRule(theme, columns, top ? "top" : "bottom", edges);
  const divider = panelRule(theme, columns, "divider", edges);
  const body = insetBodyRow(theme, columns, label, top, metrics, options ?? {});
  /** @type {[string, string, string]} */
  const rows = top ? [edge, body, divider] : [divider, body, edge];
  return rows;
}

/**
 * @param {ChromeTheme} theme
 * @param {number} width
 * @param {string} label
 * @param {boolean} top
 * @param {ChromeMetrics} metrics
 * @param {InsetOptions} options
 * @returns {string}
 */
function insetBodyRow(theme, width, label, top, metrics, options) {
  if (width <= 0) return "";
  const { edges } = options;
  const left = panelSide(theme, edges);
  if (width === 1) return left;
  const right = edges?.left === edges?.right ? left : panelSide(theme, edges, "right");
  if (width < MIN_INSET_LABEL_WIDTH) return left + " ".repeat(width - 2) + right;
  const closable = top && options.closable === true && !!panelCloseHit(width);
  const capacity = labelCapacity(width, closable, false);
  const prefix = left + " ";
  const { text, remaining } = fitLabel(metrics, prefix, label, capacity);
  const padded = prefix + text + " ".repeat(remaining);
  if (closable) {
    const hovered = options.closeHovered === true;
    const glyph = hovered ? theme.bold(PANEL_FRAME.close) : PANEL_FRAME.close;
    const close = theme.fg(hovered ? "accent" : "muted", glyph);
    return padded + " " + close + "  " + right;
  }
  return padded + " " + right;
}

/**
 * The title rows for the chosen placement: the title primitive's
 * single border row, or the shared inset band with the same accent/bold title
 * styling. Titles keep their existing border geometry when labels are on.
 * @param {ChromeTheme} theme
 * @param {number} width
 * @param {string} title
 * @param {ChromeMetrics} metrics
 * @param {boolean} [closable]
 * @param {boolean} [hovered]
 * @param {FrameEdges} [edges]
 * @param {boolean} [borderLabels] Omit to follow the shared panel appearance.
 * @param {boolean} [focused] False leaves the title in plain bold.
 * @returns {string[]}
 */
export function panelTitleRows(
  theme,
  width,
  title,
  metrics,
  closable = false,
  hovered = false,
  edges,
  borderLabels = borderLabelsEnabled(),
  focused = true,
) {
  const columns = normalizeWidth(width);
  if (borderLabels)
    return [panelTitleRow(theme, columns, title, metrics, closable, hovered, edges, focused)];
  const label = focused ? theme.fg("accent", theme.bold(title)) : theme.bold(title);
  return panelInsetLabelRows(theme, columns, label, "top", metrics, {
    closable,
    closeHovered: hovered,
    edges,
  });
}

/**
 * The shared close hit for the current placement. The glyph stays at the same
 * column; only its row moves into the inset band when the label is off the
 * border. Nonfinite or too-narrow widths return undefined. Consumers pass `y`
 * through their generic close control.
 * @param {number} width
 * @param {boolean} [borderLabels] Omit to follow the shared panel appearance.
 * @returns {{ x: number, y: number, width: number } | undefined}
 */
export function panelChromeCloseHit(width, borderLabels = borderLabelsEnabled()) {
  const hit = panelCloseHit(normalizeWidth(width));
  return hit ? { ...hit, y: borderLabels ? 0 : 1 } : undefined;
}

/** @param {BorderLabelPlacement} placement @returns {ChromeBand} */
function band(placement) {
  return placement === "inside"
    ? { placement, rows: 3, labelY: 1 }
    : { placement, rows: 1, labelY: 0 };
}

/**
 * Chrome rows for a framed panel. A single placement applies to both edges.
 * Pass `borderLabels` to measure a specific placement; omit it to follow the
 * shared panel appearance.
 * @param {{ framed?: boolean }} [options]
 * @param {boolean} [borderLabels]
 * @returns {ChromeLayout}
 */
export function panelChromeLayout(options = {}, borderLabels) {
  const { framed = false } = options ?? {};
  const placement = framed
    ? (borderLabels ?? borderLabelsEnabled())
      ? "border"
      : "inside"
    : "plain";
  const topBand = band(placement);
  const bottomBand = band(placement);
  return {
    top: topBand,
    bottom: bottomBand,
    rows: topBand.rows + bottomBand.rows,
    bodyY: topBand.rows,
    footerFromBottom: bottomBand.rows - bottomBand.labelY,
  };
}

/** The text rectangle inside a framed panel, excluding its chrome and gutters.
 * Callers can reserve extra body rows, or a plain one-row bottom edge, without
 * duplicating the shared border-label geometry. Invalid/empty paints publish no
 * selection region. Coordinates and dimensions are terminal cells.
 * @param {number} width
 * @param {number} height
 * @param {{ inset?: number, top?: number, bottom?: number }} [options]
 * @param {boolean} [borderLabels] a specific placement; omit to follow the shared appearance
 * @returns {{ x: number, y: number, width: number, height: number } | undefined}
 */
export function panelTextRect(width, height, options = {}, borderLabels) {
  const layout = panelChromeLayout({ framed: true }, borderLabels);
  const { inset = 1, top = layout.top.rows, bottom = layout.bottom.rows } = options;
  if (
    ![width, height, inset, top, bottom].every((value) => Number.isInteger(value) && value >= 0) ||
    inset < 1 ||
    top < 1 ||
    bottom < 1 ||
    width <= inset * 2 ||
    height <= top + bottom
  )
    return undefined;
  return { x: inset, y: top, width: width - inset * 2, height: height - top - bottom };
}
