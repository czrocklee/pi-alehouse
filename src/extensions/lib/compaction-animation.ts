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
