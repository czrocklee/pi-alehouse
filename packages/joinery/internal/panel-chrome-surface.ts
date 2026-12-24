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
  panelStroke,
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

function labelFrame(options?: PanelTitleOptions) {
  return {
    borderLabels: options?.borderLabels ?? borderLabelsEnabled(),
    focused: options?.focused ?? true,
    closable: options?.closable === true,
    closeHovered: options?.closeHovered === true,
    edges: options?.edges,
  };
}

function splitLabel(
  theme: ChromeTheme,
  width: number,
  { left, right }: Exclude<PanelLabel, string>,
  kind: "top" | "bottom",
  { borderLabels, closable, focused, edges }: ReturnType<typeof labelFrame>,
): { text: string; flush?: InlayFlush } {
  const capacity = panelLabelWidth(width, kind, closable, borderLabels);
  if (!left && !right) return { text: "", flush: { start: true, end: true } };
  const leftWidth = visibleWidth(left);
  const rightWidth = visibleWidth(right);
  const gap = Math.max(0, capacity - leftWidth - rightWidth);
  if (!borderLabels) return { text: right ? left + " ".repeat(gap) + right : left };
  const stroke = frameGlyphs(edges)[kind];
  const fill = (length: number) => panelStroke(theme, focused, "", stroke.repeat(length), "");
  if (!left) {
    return gap >= 1
      ? {
          text: fill(gap - 1) + " " + right,
          flush: { start: true },
        }
      : { text: right };
  }
  if (!right) return { text: left };
  if (gap >= 3) {
    return {
      text: left + " " + fill(gap - 2) + " " + right,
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
  const focused = options?.focused ?? true;
  if (kind === "top" && options?.closable && panelCloseHit(columns)) {
    const { tl, top } = frameGlyphs(options.edges);
    return (
      panelStroke(theme, focused, tl, top.repeat(columns - 1 - PANEL_CLOSE_COLUMNS), "") +
      panelCloseTail(theme, options.closeHovered, options.edges, focused)
    );
  }
  return panelRule(theme, columns, kind, options?.edges, focused);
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
      theme,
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
    const frame = labelFrame(options);
    const resolved =
      typeof label === "string" ? { text: label } : splitLabel(theme, width, label, kind, frame);
    if (!frame.borderLabels)
      return panelInsetLabelRows(theme, width, resolved.text, kind, defaultMetrics, frame);
    const flush = { ...resolved.flush, ...options?.flush };
    return [panelInlay(theme, width, resolved.text, kind, defaultMetrics, { ...frame, flush })];
  },
  rule,
  side: panelSide,
});
