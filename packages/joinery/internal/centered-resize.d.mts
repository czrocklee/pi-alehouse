import type { ChromeTheme } from "./panel-chrome.mjs";
import type { FrameEdges } from "./panel-frame.mjs";

/** Title cells left after reserving maximize and the shared close tail. */
export function centeredPanelTitleWidth(width: number): number;

export interface ResizeMouse {
  type: string;
  button?: string;
  clickCount?: number;
  x?: number;
  y?: number;
  screenX?: number;
  screenY?: number;
  width?: number;
  height?: number;
  alt?: boolean;
  ctrl?: boolean;
  shift?: boolean;
}
export interface ResizeMouseHandled {
  handled: true;
  render: false;
  capture?: never;
  target?: never;
}
export interface ResizeMouseDispatchTarget {
  component: {
    render(width: number): readonly string[];
    invalidate(): void;
    handleMouse(event: ResizeMouse): ResizeMouseHandled;
  };
  originX: number;
  originY: number;
  width: number;
  height: number;
}
export interface ResizeMouseDispatchResult {
  handled: true;
  render: false;
  capture: true;
  target: ResizeMouseDispatchTarget;
}
export type ResizeMouseResult = ResizeMouseHandled | ResizeMouseDispatchResult;
export interface CenteredResize {
  /** Undefined keeps the view's original automatic dimension. */
  readonly width: number | undefined;
  readonly height: number | undefined;
  readonly modal: boolean;
  /** Emphasize only frame-owned strokes, never glyphs in the panel's text. */
  readonly edges: FrameEdges | undefined;
  /** Title cells left after reserving maximize and the shared close tail. */
  titleWidth(width: number): number;
  /** Publish a complete frame (or [] to retire it). Exclude user title cells from resize hits. */
  paint(lines: string[], width: number, titleColumns?: number): string[];
  input(data: string): boolean;
  /** Pass false for cells owned by other border controls; title controls still work. */
  mouse(event: ResizeMouse, allowBorder?: boolean): ResizeMouseResult | undefined;
  /** Retire old painted geometry/gestures on hide, blur, or chrome placement change. */
  reset(): void;
}
export interface CenteredPanelLayout {
  host?: object;
  /** Share this panel's backdrop so resize clicks cannot repeat onto it. */
  backdrop?: ReturnType<typeof import("./centered-dismiss.mjs").createBackdropDismiss>;
  theme: ChromeTheme;
  /** Repaint a grabbed/released edge without changing body geometry. */
  requestRender(): void;
  terminal(): { columns: number; rows: number };
  minWidth: number;
  minHeight: number;
  /** Fixed panel placement; omit to follow the shared panel appearance. */
  borderLabels?: boolean;
  /** Keep an untouched automatic dimension content/terminal-sized instead of freezing it. */
  independentAxes?: boolean;
  /** Retire stale body input targets/selection; request another render (do not call resize.reset here). */
  changed(): void;
}
type ResizeAction = "zoom" | "keep" | "undo";
export interface ResizeHints {
  label(width: number, x: number, y: number, actions: Record<ResizeAction, () => void>): string;
  press(x: number, y: number): boolean;
  click(x: number, y: number, clickCount?: number): (() => void) | undefined;
}
export interface ResizeToolkit {
  resizeKey(
    data: string,
    modal: boolean,
  ): ResizeAction | "f2" | "left" | "right" | "up" | "down" | undefined;
  visibleWidth(text: string): number;
  stripTerminalSequences(text: string): string;
  sliceByColumn(text: string, start: number, length: number): string;
  truncateToWidth(text: string, width: number, ellipsis: string, pad: boolean): string;
  hints: ResizeHints;
}
export function createCenteredResize(
  layout: CenteredPanelLayout,
  toolkit: ResizeToolkit,
  repaintFrame?: () => void,
): CenteredResize;
