import { truncateToWidth } from "@earendil-works/pi-tui";
import { panelChrome, type FrameEdges } from "../../joinery/controls.ts";

export type { FrameEdges };

/**
 * Rounded by default, with optional emphasis on selected outer edges. Top and
 * bottom edges are `borderAccent`; sides and dividers are `borderMuted`. A title
 * is `accent` and bold. The floating detail pane inlays its own title/footer
 * into the same outer edge rather than spending extra rows on bare rules.
 *
 * This module adapts Joinery's `panelChrome` helpers to Steward's detail pane
 * conventions. Other products use Joinery directly, never this Steward UI module.
 */

export type PanelFrameTheme = {
  fg(color: string, text: string): string;
  bold(text: string): string;
};

export function panelTitleRows(
  theme: PanelFrameTheme,
  width: number,
  title: string,
  closable = false,
  closeHovered = false,
  edges?: FrameEdges,
): string[] {
  return panelChrome.titleRows(theme, width, title, { closable, closeHovered, edges });
}

export function panelBottom(theme: PanelFrameTheme, width: number, edges?: FrameEdges): string {
  return panelChrome.rule(theme, width, "bottom", { edges });
}

export function panelDivider(theme: PanelFrameTheme, width: number, edges?: FrameEdges): string {
  return panelChrome.rule(theme, width, "divider", { edges });
}

export function panelSide(
  theme: PanelFrameTheme,
  edges?: FrameEdges,
  side: "left" | "right" = "left",
): string {
  return panelChrome.side(theme, edges, side);
}

export function panelRow(
  theme: PanelFrameTheme,
  content: string,
  innerWidth: number,
  edges?: FrameEdges,
): string {
  const left = panelChrome.side(theme, edges);
  const right = edges?.left === edges?.right ? left : panelChrome.side(theme, edges, "right");
  return left + truncateToWidth(content, Math.max(0, innerWidth), "…", true) + right;
}

/**
 * Labeled edge chrome under the shared border-label switch: the inlaid edge row
 * when labels are on, or a separator, an inner label row and a bare edge when
 * labels are off. `styledLabel` arrives pre-styled; only its columns matter.
 */
export function panelLabelRows(
  theme: PanelFrameTheme,
  width: number,
  styledLabel: string,
  kind: "top" | "bottom",
  closable = false,
  closeHovered = false,
  flush: { start?: boolean; end?: boolean } = {},
  edges?: FrameEdges,
): string[] {
  // Inlays use the SDK's default three-cell ellipsis; titles use the single-cell variant above.
  return panelChrome.labelRows(theme, width, styledLabel, kind, {
    closable,
    closeHovered,
    flush,
    edges,
    ellipsis: "...",
  });
}
