export const PANEL_FRAME: Readonly<{
  tl: "╭";
  tr: "╮";
  bl: "╰";
  br: "╯";
  v: "│";
  h: "─";
  ml: "├";
  mr: "┤";
  close: "✕";
}>;
export const PANEL_CLOSE_COLUMNS: 5;

/** Which outer edges are emphasized in a frame paint. */
export type FrameEdges = {
  readonly top: boolean;
  readonly bottom: boolean;
  readonly left: boolean;
  readonly right: boolean;
};
export function frameGlyphs(edges?: FrameEdges): {
  tl: string;
  tr: string;
  bl: string;
  br: string;
  top: string;
  bottom: string;
  left: string;
  right: string;
  ml: string;
  mr: string;
};

export interface FrameTheme {
  fg(color: "borderAccent" | "borderMuted", text: string): string;
}
export function panelStroke(
  theme: FrameTheme,
  focused: boolean,
  left: string,
  line: string,
  right: string,
): string;
export function panelRule(
  theme: FrameTheme,
  width: number,
  kind: "top" | "bottom" | "divider",
  edges?: FrameEdges,
  focused?: boolean,
): string;
export function panelSide(theme: FrameTheme, edges?: FrameEdges, side?: "left" | "right"): string;
export interface CloseTheme {
  fg(color: "borderAccent" | "borderMuted" | "muted" | "accent", text: string): string;
  bold?(text: string): string;
}
export function panelCloseHit(width: number): { x: number; width: number } | undefined;
export function panelCloseTail(
  theme: CloseTheme,
  hovered?: boolean,
  edges?: FrameEdges,
  focused?: boolean,
): string;
export function clipTitle(
  text: string,
  columns: number,
  metrics: { clip(text: string, columns: number): string },
): string;
export function titleRun(text: string, metrics: { width(text: string): number }): string;
export function panelName(
  theme: { fg(color: "accent", text: string): string; bold(text: string): string },
  name: string,
): string;
export function panelTitleRow(
  theme: CloseTheme & { bold(text: string): string },
  width: number,
  title: string,
  metrics: { clip(text: string, columns: number): string; width(text: string): number },
  closable?: boolean,
  closeHovered?: boolean,
  edges?: FrameEdges,
  focused?: boolean,
): string;
