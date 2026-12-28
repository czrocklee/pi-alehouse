import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  panelChrome,
  scrollThumb,
  type ChromeLayout,
  type FrameEdges,
  type PanelScroll,
} from "../../joinery/controls.ts";
import type { Theme } from "./format.ts";

export const MIN_VIEWPORT = 3;
/** One side cell and one gutter cell on each side of a framed panel. */
export const AGENTS_PANEL_INSET = 2;

export interface PaintDimensions {
  columns: number;
  rows: number;
  width: number;
}

export function geometryChanged(
  terminal: { columns: number; rows: number },
  paint: PaintDimensions,
  width?: number,
): boolean {
  return (
    paint.columns !== terminal.columns ||
    paint.rows !== terminal.rows ||
    (width !== undefined && paint.width !== width)
  );
}

export function agentsPanelLayout(
  framed: boolean,
): ChromeLayout & Pick<AgentsPanelViewport, "edgeX" | "edgeY"> {
  const layout = panelChrome.layout({ framed });
  const { bottom, bodyY } = layout;
  return {
    ...layout,
    edgeX: framed ? panelChrome.labelColumn(bottom.placement === "border") : 0,
    edgeY: (bodyRows: number) => bodyY + bodyRows + bottom.labelY,
  };
}

/** The footer follows the actual body, which can be shorter than the height budget. */
export interface AgentsPanelViewport {
  width: number;
  height: number;
  titleWidth: number;
  edgeWidth: number;
  x: number;
  y: number;
  edgeX: number;
  edgeY(bodyRows: number): number;
}

export interface AgentsPanelScroll extends PanelScroll {
  /** The body row the reading area starts at. */
  from: number;
}

export interface AgentsPanelEdge {
  text: string | { left: string; right: string };
  flush?: { start?: boolean; end?: boolean };
}

export interface AgentsPanelContent {
  title: string;
  body: string[];
  footer: AgentsPanelEdge;
  scroll?: AgentsPanelScroll & { key: string; divider: number | undefined };
  animating: boolean;
}

/** Framed panels have a one-cell gutter on each side of the reading area. */
export function renderAgentsPanelFrame(
  theme: Theme,
  options: {
    width: number;
    title: string;
    body: readonly string[];
    footer: AgentsPanelEdge;
    insetFooter: boolean;
    hovered: boolean;
    edges?: FrameEdges;
    scroll?: AgentsPanelScroll;
    /** The body row to draw as a divider joined to both sides. */
    divider?: number;
  },
): string[] {
  const { width, title, body, footer, insetFooter, hovered, edges, scroll, divider } = options;
  const left = panelChrome.side(theme, edges);
  const right = panelChrome.side(theme, edges, "right");
  const top = panelChrome.labelRows(theme, width, title, "top", {
    closable: true,
    closeHovered: hovered,
    edges,
  });
  // Reserve the bottom band even when no label fits, so changing the footer
  // cannot shift the viewport or the hit targets of painted controls.
  const bottom =
    footer.text || insetFooter
      ? panelChrome.labelRows(theme, width, footer.text, "bottom", { flush: footer.flush, edges })
      : [panelChrome.rule(theme, width, "bottom", { edges })];
  const columns = width - AGENTS_PANEL_INSET * 2;
  const thumb = scroll ? scrollThumb(theme, scroll) : undefined;
  return [
    ...top,
    ...body.map((row, i) => {
      if (i === divider) return panelChrome.rule(theme, width, "divider", { edges });
      const edge = thumb?.(i - scroll!.from) ?? right;
      const line = truncateToWidth(row, columns, "…");
      return left + " " + line + " ".repeat(Math.max(0, columns - visibleWidth(line))) + " " + edge;
    }),
    ...bottom,
  ];
}
