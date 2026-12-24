import type { FrameEdges } from "./panel-frame.mjs";

export type BorderLabelPlacement = "border" | "inside" | "plain";

/** Theme roles the shared chrome paints with. `bold` is required. */
export interface ChromeTheme {
  fg(color: "borderAccent" | "borderMuted" | "muted" | "accent", text: string): string;
  bold(text: string): string;
}

/** Injected terminal metrics; keeps this leaf free of an SDK dependency. */
export interface ChromeMetrics {
  clip(text: string, columns: number): string;
  width(text: string): number;
}

export interface ChromeBand {
  placement: BorderLabelPlacement;
  rows: number;
  labelY: number;
}

export interface ChromeLayout {
  top: ChromeBand;
  bottom: ChromeBand;
  rows: number;
  bodyY: number;
  footerFromBottom: number;
}

export interface InlayFlush {
  start?: boolean;
  end?: boolean;
}

/** The process-wide appearance every Joinery panel follows. */
export interface PanelAppearance {
  /** Labels inlaid on the border (true, the default) or inset inside it. */
  readonly borderLabels: boolean;
}
/** A frozen snapshot of the shared appearance. Joinery reads no settings. */
export function panelAppearance(): PanelAppearance;
/** Validates every given field first; an omitted field keeps its value. Only an actual change notifies. */
export function applyPanelAppearance(appearance: Partial<PanelAppearance>): void;
/** Each call has an independent, idempotent disposer; observer failures are isolated. */
export function onPanelAppearanceChange(listener: () => void): () => void;
/** Joinery's own geometry reads this; consumers use `panelAppearance()`. */
export function borderLabelsEnabled(): boolean;

/** Columns `panelInlay` leaves for its inlay at this width. */
export function panelInlayWidth(width: number, kind: "top" | "bottom", closable?: boolean): number;

/** Inlaid edge with injected terminal metrics. */
export function panelInlay(
  theme: ChromeTheme,
  width: number,
  inlay: string,
  kind: "top" | "bottom",
  metrics: ChromeMetrics,
  closable?: boolean,
  closeHovered?: boolean,
  flush?: InlayFlush,
  edges?: FrameEdges,
): string;

/** Where a label starts in the chosen placement. */
export function panelLabelColumn(borderLabels?: boolean): number;

/** Columns a label may use in the chosen placement. */
export function panelLabelWidth(
  width: number,
  kind: "top" | "bottom",
  closable?: boolean,
  borderLabels?: boolean,
): number;

/** Three-row inset band used when the label is off the border. */
export function panelInsetLabelRows(
  theme: ChromeTheme,
  width: number,
  label: string,
  kind: "top" | "bottom",
  metrics: ChromeMetrics,
  options?: { closable?: boolean; closeHovered?: boolean; edges?: FrameEdges },
): [string, string, string];

/** Title rows: the title primitive (one row) or shared inset band. */
export function panelTitleRows(
  theme: ChromeTheme,
  width: number,
  title: string,
  metrics: ChromeMetrics,
  closable?: boolean,
  hovered?: boolean,
  edges?: FrameEdges,
  borderLabels?: boolean,
  focused?: boolean,
): string[];

/** Shared close hit with the row for the chosen placement. */
export function panelChromeCloseHit(
  width: number,
  borderLabels?: boolean,
): { x: number; y: number; width: number } | undefined;

/** Pass `borderLabels` to measure a specific placement; omit it to follow the shared appearance. */
export function panelChromeLayout(
  options?: { framed?: boolean },
  borderLabels?: boolean,
): ChromeLayout;

/** Painted text cells inside the frame. `inset` counts cells on each side,
 * including the frame (default 1); use 2 for a one-cell gutter as well.
 * Invalid/empty geometry has no selection region. */
export function panelTextRect(
  width: number,
  height: number,
  options?: { inset?: number; top?: number; bottom?: number },
  borderLabels?: boolean,
): { x: number; y: number; width: number; height: number } | undefined;
