import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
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
  clipTitle,
  frameGlyphs,
  PANEL_CLOSE_COLUMNS,
  panelCloseHit,
  panelCloseTail,
  panelName,
  panelRule,
  panelSide,
  panelStroke,
  titleRun,
  type FrameEdges,
  type FrameTheme,
} from "./panel-frame.mjs";
import type { PartTheme } from "./panel-parts.ts";

export type { ChromeLayout, FrameEdges };

const defaultMetrics = {
  clip: (text: string, columns: number) => truncateToWidth(text, columns, "…"),
  width: visibleWidth,
};

export type PanelLabel = string | { readonly left: string; readonly right: string };

export interface PanelRuleOptions {
  /** False paints the edge quietly: another view has the keyboard. */
  readonly focused?: boolean | undefined;
  readonly edges?: FrameEdges | undefined;
  readonly closable?: boolean | undefined;
  readonly closeHovered?: boolean | undefined;
}

export interface PanelTitleOptions extends PanelRuleOptions {
  readonly borderLabels?: boolean | undefined;
}

export interface PanelLabelOptions extends PanelTitleOptions {
  readonly flush?: InlayFlush | undefined;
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
  if (!left)
    return gap >= 1
      ? { text: fill(gap - 1) + " " + right, flush: { start: true } }
      : { text: right };
  if (!right) return { text: left };
  const middle = gap >= 3 ? " " + fill(gap - 2) + " " : " ".repeat(gap);
  return { text: left + middle + right };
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

function scopedTitle(theme: PartTheme, name: string, scope: string, columns: number): string {
  if (!visibleWidth(scope.trim())) return "";
  const suffix = ` · ${scope}`;
  if (visibleWidth(name) + visibleWidth(suffix) > columns) return "";
  return (
    panelName(theme, titleRun(name, defaultMetrics)) +
    theme.fg("dim", titleRun(suffix, defaultMetrics))
  );
}

/** A factory's plain title has its own padding budget. Only a complete
 * two-tone title uses the custom label band. */
export function factoryTitle(
  theme: ChromeTheme & PartTheme,
  width: number,
  title: string,
  scope: string,
  options: PanelTitleOptions,
  limit?: number,
) {
  const { borderLabels, closable } = labelFrame(options);
  const room = panelLabelWidth(width, "top", closable, borderLabels);
  const scoped = scope && scopedTitle(theme, title, scope, limit ?? room);
  if (scoped) {
    const columns = visibleWidth(scoped);
    // A simple title keeps the last spare cell blank rather than touching a stroke.
    const pad = borderLabels && closable && columns + 1 === room ? " " : "";
    return { rows: panelChrome.labelRows(theme, width, scoped + pad, "top", options), columns };
  }
  const head = limit === undefined ? title : clipTitle(title, limit, defaultMetrics);
  return { rows: panelChrome.titleRows(theme, width, head, options), columns: visibleWidth(head) };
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
  /** Paint a plain name and optional scope, dropping the scope before clipping the name. */
  title(theme: PartTheme, name: string, scope = "", columns = Infinity): string {
    const plain = stripTerminalSequences(name);
    if (!(columns >= 1) || !visibleWidth(plain.trim())) return "";
    const scoped = scopedTitle(theme, plain, stripTerminalSequences(scope), columns);
    if (scoped) return scoped;
    const text = clipTitle(plain, columns, defaultMetrics);
    return panelName(theme, titleRun(text, defaultMetrics));
  },
  columnHeader(theme: PartTheme, text: string): string {
    return theme.fg("dim", theme.bold(text));
  },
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
