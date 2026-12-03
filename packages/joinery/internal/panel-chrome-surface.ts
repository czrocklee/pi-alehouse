import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  borderLabelsEnabled,
  panelChromeCloseHit,
  panelChromeLayout,
  panelInlay,
  panelInlayWidth,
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
  width: (text: string) => visibleWidth(text),
};

export type PanelLabel = string | { readonly left: string; readonly right: string };

export interface PanelTitleOptions {
  readonly closable?: boolean | undefined;
  readonly closeHovered?: boolean | undefined;
  readonly edges?: FrameEdges | undefined;
  readonly borderLabels?: boolean | undefined;
}

export interface PanelLabelOptions extends PanelTitleOptions {
  readonly flush?: InlayFlush | undefined;
  readonly ellipsis?: string | undefined;
}

export interface PanelRuleOptions {
  readonly edges?: FrameEdges | undefined;
  readonly closable?: boolean | undefined;
  readonly closeHovered?: boolean | undefined;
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
  const capacity = panelInlayWidth(width, kind, closable);
  if (!left && !right) return { text: "" };
  const leftWidth = visibleWidth(left);
  const rightWidth = visibleWidth(right);
  const gap = Math.max(0, capacity - leftWidth - rightWidth);
  if (!borderLabels) {
    if (!left) return { text: " ".repeat(gap) + right };
    if (!right) return { text: left };
    return { text: left + " ".repeat(gap) + right };
  }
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
  options?: { readonly edges?: FrameEdges | undefined; readonly closable?: false | undefined },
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
  layout(options?: { framed?: boolean }, borderLabels?: boolean): ChromeLayout {
    return panelChromeLayout(options, borderLabels);
  },
  closeHit(
    width: number,
    borderLabels?: boolean,
  ): { x: number; y: number; width: number } | undefined {
    return panelChromeCloseHit(width, borderLabels);
  },
  textRect(
    width: number,
    height: number,
    options?: { inset?: number; top?: number; bottom?: number },
    borderLabels?: boolean,
  ): { x: number; y: number; width: number; height: number } | undefined {
    return panelTextRect(width, height, options, borderLabels);
  },
  labelWidth(width: number, kind: "top" | "bottom", closable = false): number {
    return panelInlayWidth(width, kind, closable);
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
    const closable = options?.closable === true;
    const closeHovered = options?.closeHovered === true;
    const edges = options?.edges;
    const metrics =
      options?.ellipsis === undefined
        ? defaultMetrics
        : {
            clip: (text: string, columns: number) =>
              truncateToWidth(text, columns, options.ellipsis),
            width: (text: string) => visibleWidth(text),
          };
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
            metrics,
            closable,
            closeHovered,
            flush,
            edges,
          ),
        ]
      : panelInsetLabelRows(theme, width, resolved.text, kind, metrics, {
          closable,
          closeHovered,
          edges,
        });
  },
  rule,
  side(theme: FrameTheme, edges?: FrameEdges, side: "left" | "right" = "left"): string {
    return panelSide(theme, edges, side);
  },
});
