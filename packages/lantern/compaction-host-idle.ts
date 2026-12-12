import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

/** Pi 1.10.0 binds ctx.isIdle to AgentSession.isIdle: no active run and no
 * manual/auto compaction or branch-summary controller. This is evidence to
 * retire a display, never proof of a summary, provider exit or cancellation. */
export function hostReportsIdle(ctx: ExtensionContext): boolean {
  try {
    return ctx.isIdle?.() === true;
  } catch {
    // Unavailable evidence: keep observing the normal terminal hooks.
    return false;
  }
}
