import type { OverlayBounds, TUI } from "@earendil-works/pi-tui";

export const COMPACTION_FRAME_MS = 250;

const FRAMES = ["⣿", "⣶", "⣤", "⣀"] as const;

/** Milliseconds until the next elapsed frame boundary, rounded up for timers. */
export function nextCompactionFrameDelay(elapsedMs: number): number {
  if (!Number.isFinite(elapsedMs)) return COMPACTION_FRAME_MS;
  const phase = Math.max(0, elapsedMs) % COMPACTION_FRAME_MS;
  return Math.max(1, Math.ceil(COMPACTION_FRAME_MS - phase));
}

/** Squeeze downward, then refill directly to the full cell. */
export function compactionFrame(elapsedMs: number): string {
  return FRAMES[Math.floor(elapsedMs / COMPACTION_FRAME_MS) % FRAMES.length] ?? FRAMES[0];
}

export type ProgressSpan = Pick<OverlayBounds, "row" | "col" | "width">;
type OverlayPaint = OverlayBounds & { entry?: { component?: object } };

/** Pi 1.10.0 replaces this array after each fullscreen overlay layout, ordered
 * back to front. No paint record on structural hosts: keep animating there. */
export function fullscreenOverlayPaints(tui: TUI): readonly OverlayPaint[] | undefined {
  if (tui.mode !== "fullscreen") return;
  const paints: unknown = Reflect.get(tui, "renderedOverlayLayouts");
  // Each record is read defensively by covers(); only the array is checked here.
  if (Array.isArray(paints)) return paints as readonly OverlayPaint[];
}

function covers(paint: OverlayPaint, row: number, col: number, width: number, height: number) {
  return (
    !!paint &&
    [paint.row, paint.col, paint.width, paint.height].every(Number.isSafeInteger) &&
    paint.row <= row &&
    paint.col <= col &&
    paint.row + paint.height >= row + height &&
    paint.col + paint.width >= col + width
  );
}

export function progressCovered(
  tui: TUI,
  component: object,
  span: ProgressSpan,
  before: ReturnType<typeof fullscreenOverlayPaints>,
): boolean {
  const paints = fullscreenOverlayPaints(tui);
  if (!paints || paints === before) return false;
  const index = paints.findIndex((paint) => paint?.entry?.component === component);
  const own = paints[index];
  if (!own || span.row >= own.height || span.col + span.width > own.width) return false;
  // Only a single higher rectangle that covers every progress cell is proof.
  for (let i = index + 1; i < paints.length; i++) {
    if (covers(paints[i]!, own.row + span.row, own.col + span.col, span.width, 1)) return true;
  }
  return false;
}

/** Don't guess the footer's screen row: only a whole-viewport overlay suffices. */
export function fullscreenViewportCovered(tui: TUI): boolean {
  const { columns, rows } = tui.terminal;
  if (columns < 1 || rows < 1) return false;
  return fullscreenOverlayPaints(tui)?.some((paint) => covers(paint, 0, 0, columns, rows)) === true;
}
