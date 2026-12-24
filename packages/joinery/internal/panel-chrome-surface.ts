import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  borderLabelsEnabled,
  panelChromeCloseHit,
  panelChromeLayout,
  panelInlay,
  panelLabelColumn,
  panelLabelWidth,
  panelInsetLabelRows,
  panelTextRect,
  panelTitleRows,
  type ChromeLayout,
  type ChromeTheme,
  type InlayFlush,
} from "./panel-chrome.mjs";
import {
  frameGlyphs,
  PANEL_CLOSE_COLUMNS,
  panelCloseHit,
  panelCloseTail,
  panelRule,
  panelSide,
  type FrameEdges,
  type FrameTheme,
} from "./panel-frame.mjs";

export type { ChromeLayout, FrameEdges };

const defaultMetrics = {
  clip: (text: string, columns: number) => truncateToWidth(text, columns, "…"),
  width: visibleWidth,
};

export type PanelLabel = string | { readonly left: string; readonly right: string };

export interface PanelTitleOptions {
  /** False paints the edge quietly: another view has the keyboard. */
  readonly focused?: boolean | undefined;
  readonly closable?: boolean | undefined;
  readonly closeHovered?: boolean | undefined;
  readonly edges?: FrameEdges | undefined;
  readonly borderLabels?: boolean | undefined;
}

export interface PanelLabelOptions extends PanelTitleOptions {
  readonly flush?: InlayFlush | undefined;
}

export interface PanelRuleOptions {
  /** False paints the edge quietly: another view has the keyboard. */
  readonly focused?: boolean | undefined;
  readonly edges?: FrameEdges | undefined;
  readonly closable?: boolean | undefined;
  readonly closeHovered?: boolean | undefined;
}

/** An edge without the keyboard keeps its shape, in the color of the sides.
 * Delegates instead of inheriting: a host theme may keep private state. */
function edgeTheme(theme: ChromeTheme, focused = true): ChromeTheme {
  if (focused) return theme;
  return {
    fg: (color, text) => theme.fg(color === "borderAccent" ? "borderMuted" : color, text),
    bold: (text) => theme.bold(text),
  };
}

function splitLabel(
  theme: ChromeTheme,
  width: number,
  left: string,
  right: string,
  kind: "top" | "bottom",
  borderLabels: boolean,
  closable: boolean,
  edges?: FrameEdges,
): { text: string; flush?: InlayFlush } {
  const capacity = panelLabelWidth(width, kind, closable, borderLabels);
  if (!left && !right) return { text: "", flush: { start: true, end: true } };
  const leftWidth = visibleWidth(left);
  const rightWidth = visibleWidth(right);
  const gap = Math.max(0, capacity - leftWidth - rightWidth);
  if (!borderLabels) return { text: right ? left + " ".repeat(gap) + right : left };
  const stroke = kind === "top" ? frameGlyphs(edges).top : frameGlyphs(edges).bottom;
  if (!left) {
    return gap >= 1
      ? {
          text: theme.fg("borderAccent", stroke.repeat(gap - 1)) + " " + right,
          flush: { start: true },
        }
      : { text: right };
  }
  if (!right) return { text: left };
  if (gap >= 3) {
    return {
      text: left + " " + theme.fg("borderAccent", stroke.repeat(gap - 2)) + " " + right,
    };
  }
  return { text: left + " ".repeat(gap) + right };
}

function rule(
  theme: FrameTheme,
  width: number,
  kind: "top" | "bottom" | "divider",
  options?: {
    readonly edges?: FrameEdges | undefined;
    readonly closable?: false | undefined;
    readonly focused?: boolean | undefined;
  },
): string;
function rule(
  theme: ChromeTheme,
  width: number,
  kind: "top" | "bottom" | "divider",
  options: PanelRuleOptions,
): string;
function rule(
  theme: FrameTheme | ChromeTheme,
  width: number,
  kind: "top" | "bottom" | "divider",
  options?: PanelRuleOptions,
): string {
  const columns = Number.isFinite(width) ? Math.max(0, Math.floor(width)) : 0;
  // Only the close control, which needs a whole theme, uses bold.
  theme = edgeTheme(theme as ChromeTheme, options?.focused);
  if (kind === "top" && options?.closable && panelCloseHit(columns)) {
    const { tl, top } = frameGlyphs(options.edges);
    return (
      theme.fg("borderAccent", tl + top.repeat(columns - 1 - PANEL_CLOSE_COLUMNS)) +
      panelCloseTail(theme as ChromeTheme, options.closeHovered, options.edges)
    );
  }
  return panelRule(theme, columns, kind, options?.edges);
}

/** High-level panel frame and chrome helpers bound to Pi's terminal metrics. */
export const panelChrome = Object.freeze({
  /** Pass `{ framed: true }` to measure the frame's label bands; the default is unframed. */
  layout: panelChromeLayout,
  closeHit: panelChromeCloseHit,
  /** `inset` counts each side's frame and padding together. Use 2 for a
   * one-cell gutter; the default 1 excludes only the frame. */
  textRect: panelTextRect,
  /** The column where an edge's label starts, for its click areas. */
  labelColumn: panelLabelColumn,
  /** The columns an edge's label may use. */
  labelWidth: panelLabelWidth,
  titleRows(
    theme: ChromeTheme,
    width: number,
    title: string,
    options?: PanelTitleOptions,
  ): string[] {
    return panelTitleRows(
      edgeTheme(theme, options?.focused),
      width,
      title,
      defaultMetrics,
      options?.closable,
      options?.closeHovered,
      options?.edges,
      options?.borderLabels,
      options?.focused,
    );
  },
  labelRows(
    theme: ChromeTheme,
    width: number,
    label: PanelLabel,
    kind: "top" | "bottom",
    options?: PanelLabelOptions,
  ): string[] {
    const borderLabels = options?.borderLabels ?? borderLabelsEnabled();
    theme = edgeTheme(theme, options?.focused);
    const closable = options?.closable === true;
    const closeHovered = options?.closeHovered === true;
    const edges = options?.edges;
    const resolved =
      typeof label === "string"
        ? { text: label, flush: options?.flush }
        : splitLabel(theme, width, label.left, label.right, kind, borderLabels, closable, edges);
    const flush = { ...resolved.flush, ...options?.flush };
    return borderLabels
      ? [
          panelInlay(
            theme,
            width,
            resolved.text,
            kind,
            defaultMetrics,
            closable,
            closeHovered,
            flush,
            edges,
          ),
        ]
      : panelInsetLabelRows(theme, width, resolved.text, kind, defaultMetrics, {
          closable,
          closeHovered,
          edges,
        });
  },
  rule,
  side: panelSide,
});
