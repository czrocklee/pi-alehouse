import { truncateToWidth } from "@earendil-works/pi-tui";
import { panelChrome, type FrameEdges } from "../../joinery/controls.ts";

export type { FrameEdges };

/**
 * Agent Detail supplies its own title and footer. Joinery owns the frame
 * around them, including corner colors and resize glyphs.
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
  return panelChrome.labelRows(theme, width, styledLabel, kind, {
    closable,
    closeHovered,
    flush,
    edges,
  });
}
