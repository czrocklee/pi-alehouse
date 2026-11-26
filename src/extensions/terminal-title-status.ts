import { basename } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  COMPACTION_FRAME_MS,
  compactionFrame,
  nextCompactionFrameDelay,
} from "./lib/compaction-animation.ts";
import { hostReportsIdle } from "./lib/compaction-host-idle.ts";

const TITLE_WIDGET_KEY = "terminal-title-controller";
const WORK_INTERVAL_MS = 33;
const WORK_PAUSE_MS = 1_980;

type AnimatedState = "working" | "compacting";

const SINGLE_UNDERLINE = "\u0332";
const DOUBLE_UNDERLINE = "\u0333";
const SINGLE_OVERLINE = "\u0305";
const DOUBLE_OVERLINE = "\u033f";

function requestIdFrom(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || !("requestId" in value)) {
    return undefined;
  }
  const requestId = value.requestId;
  return typeof requestId === "string" && requestId ? requestId : undefined;
}

function sanitizeTitle(value: string): string {
  const clean = Array.from(value)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint >= 0x20 && codePoint !== 0x7f;
    })
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  return clean || "pi";
}

function highlightCharacter(character: string, double: boolean, overline: boolean): string {
  if (/\s/.test(character)) return character;
  const singleMark = overline ? SINGLE_OVERLINE : SINGLE_UNDERLINE;
  const doubleMark = overline ? DOUBLE_OVERLINE : DOUBLE_UNDERLINE;
  return `${character}${double ? doubleMark : singleMark}`;
}

function spotlightTitle(title: string, frameIndex: number): string {
  const characters = Array.from(title);
  // Bottom cells run left-to-right, then top cells return right-to-left.
  // Circular distance lets the highlight straddle both edges at each corner.
  const perimeter = characters.length * 2;
  const motionFrames = perimeter * 2;
  const pauseFrames = Math.round(WORK_PAUSE_MS / WORK_INTERVAL_MS);
  const cycleFrame = frameIndex % (motionFrames + pauseFrames);

  // Preserve the quiet pause, but only after completing the entire circuit.
  if (cycleFrame >= motionFrames) return title;

  // Half-cell frames contract the three-cell highlight to two cells,
  // creating a simple temporal cross-fade without changing glyph widths.
  const center = cycleFrame / 2;
  const radius = Number.isInteger(center) ? 1 : 0.5;
  const distanceFromCenter = (position: number) => {
    const distance = Math.abs(position - center);
    return Math.min(distance, perimeter - distance);
  };
  return characters
    .map((character, index) => {
      const bottomDistance = distanceFromCenter(index);
      const topDistance = distanceFromCenter(perimeter - index - 1);
      const bottom =
        bottomDistance <= radius
          ? highlightCharacter(character, bottomDistance === 0, false)
          : character;
      return topDistance <= radius ? highlightCharacter(bottom, topDistance === 0, true) : bottom;
    })
    .join("");
}

export default function (pi: ExtensionAPI) {
  let context: ExtensionContext | undefined;
  let running = false;
  let settled = false;
  let compactionStartedAt: number | undefined;
  let animatedState: AnimatedState | undefined;
  let frameIndex = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastTitle: string | undefined;
  let cachedLabel: string | undefined;
  let labelCwd: string | undefined;
  const pendingPermissionRequests = new Set<string>();

  function reconcileIdleCompaction(): void {
    if (compactionStartedAt !== undefined && context && hostReportsIdle(context)) {
      compactionStartedAt = undefined;
    }
  }

  function rawLabel(): string {
    return pi.getSessionName()?.trim() || basename(context?.cwd ?? process.cwd());
  }

  function label(): string {
    // Animation does not change the label. Session-name lookup can walk the whole
    // journal; rename/start hooks invalidate it, and cwd changes refresh the
    // unnamed-session fallback without reading history on every frame.
    if (cachedLabel === undefined || labelCwd !== context?.cwd) {
      cachedLabel = sanitizeTitle(rawLabel());
      labelCwd = context?.cwd;
    }
    return cachedLabel;
  }

  function currentState(): AnimatedState | "approval" | "settled" | "idle" {
    if (pendingPermissionRequests.size > 0) return "approval";
    if (compactionStartedAt !== undefined) return "compacting";
    if (running) return "working";
    return settled ? "settled" : "idle";
  }

  function currentTitle(): string {
    const state = currentState();
    if (state === "approval") return `! - ${label()}`;
    if (compactionStartedAt !== undefined) {
      return `${compactionFrame(performance.now() - compactionStartedAt)} - ${label()}`;
    }
    if (state === "settled") return `✓ - ${label()}`;
    const title = `π - ${label()}`;
    return state === "working" ? spotlightTitle(title, frameIndex) : title;
  }

  function setTitle(): void {
    if (!context || context.mode !== "tui") return;

    const title = currentTitle();
    if (title === lastTitle) return;
    // The managed setter may record a newer elapsed frame on this write.
    lastTitle = title;
    context.ui.setTitle(title);
  }

  function stopAnimation(): void {
    if (timer !== undefined) {
      if (animatedState === "compacting") clearTimeout(timer);
      else clearInterval(timer);
    }
    timer = undefined;
    animatedState = undefined;
    frameIndex = 0;
  }

  function syncTitle(previousElapsed?: number): void {
    if (!context || context.mode !== "tui") {
      stopAnimation();
      return;
    }

    const state = currentState();
    const nextAnimatedState = state === "working" || state === "compacting" ? state : undefined;

    if (nextAnimatedState !== animatedState) {
      stopAnimation();
      animatedState = nextAnimatedState;
      if (nextAnimatedState === "working") {
        timer = setInterval(() => {
          frameIndex += 1;
          setTitle();
        }, WORK_INTERVAL_MS);
      }
    }
    if (
      nextAnimatedState === "compacting" &&
      timer === undefined &&
      compactionStartedAt !== undefined
    ) {
      // Recompute from the original start. An early wakeup can retry near the
      // boundary, but a stalled clock must not keep retrying every millisecond.
      const elapsed = performance.now() - compactionStartedAt;
      const delay =
        elapsed === previousElapsed ? COMPACTION_FRAME_MS : nextCompactionFrameDelay(elapsed);
      const wakeup = setTimeout(() => {
        if (timer !== wakeup) return;
        timer = undefined;
        reconcileIdleCompaction();
        syncTitle(elapsed);
      }, delay);
      timer = wakeup;
    }

    setTitle();
  }

  const unsubscribePermissionPrompt = pi.events.on("permissions:ui_prompt", (value) => {
    const requestId = requestIdFrom(value);
    if (!requestId) return;
    pendingPermissionRequests.add(requestId);
    syncTitle();
  });

  // A failed/expired dialog may never receive a decision with its original ID:
  // upstream's fail-closed boundary mints a new one. Observe UI settlement too,
  // without inventing a verdict or clearing other (possibly worker) asks.
  const unsubscribePermissionEnds = [
    "permissions:decision",
    "managed-permissions:ui_prompt_end:v1",
  ].map((channel) =>
    pi.events.on(channel, (value) => {
      const requestId = requestIdFrom(value);
      if (!requestId || !pendingPermissionRequests.delete(requestId)) return;
      // A masked animation owns no timer. Don't briefly resurrect a lost end.
      if (pendingPermissionRequests.size === 0) reconcileIdleCompaction();
      syncTitle();
    }),
  );

  pi.on("session_start", (_event, ctx) => {
    stopAnimation();
    context = ctx;
    running = false;
    settled = false;
    compactionStartedAt = undefined;
    lastTitle = undefined;
    cachedLabel = undefined;
    pendingPermissionRequests.clear();
    if (ctx.mode === "tui") {
      // Core rewrites the title after session_start (and before rename hooks).
      // Own the terminal setter for this session so those writes use the same
      // prefix/animation instead of racing a deferred startup title update.
      ctx.ui.setWidget(TITLE_WIDGET_KEY, (tui) => {
        const terminal = tui.terminal;
        const originalSetTitle = terminal.setTitle;
        const setManagedTitle = (_title: string) => {
          const title = currentTitle();
          originalSetTitle.call(terminal, title);
          lastTitle = title;
        };
        terminal.setTitle = setManagedTitle;
        return {
          render: () => [],
          invalidate() {},
          dispose() {
            if (terminal.setTitle === setManagedTitle) terminal.setTitle = originalSetTitle;
          },
        };
      });
    }
    syncTitle();
  });

  pi.on("session_info_changed", (_event, ctx) => {
    context = ctx;
    cachedLabel = undefined;
    setTitle();
  });

  pi.on("input", () => {
    // Prompt preflight can still see idle before the next run starts; the
    // animation tick may miss that boundary. Don't change the input result.
    if (compactionStartedAt === undefined) return;
    reconcileIdleCompaction();
    if (compactionStartedAt === undefined) syncTitle();
  });

  pi.on("agent_start", (_event, ctx) => {
    context = ctx;
    running = true;
    settled = false;
    syncTitle();
  });

  pi.on("agent_settled", (event, ctx) => {
    context = ctx;
    // Settlement means the run ended, not that the task succeeded. An aborted
    // run was stopped by someone already here, so it does not ask for a look.
    settled = !event.aborted && (settled || running);
    running = false;
    reconcileIdleCompaction();
    syncTitle();
  });

  pi.on("session_before_compact", (_event, ctx) => {
    context = ctx;
    // Each compaction starts a fresh cycle. Approval can hide it without
    // changing its elapsed time.
    compactionStartedAt = performance.now();
    if (animatedState === "compacting") stopAnimation();
    syncTitle();
  });

  const finishCompaction = () => {
    if (compactionStartedAt === undefined) return;
    compactionStartedAt = undefined;
    syncTitle();
  };
  pi.on("session_compact", finishCompaction);
  pi.on("session_compact_failed", finishCompaction);

  pi.on("session_shutdown", (_event, ctx) => {
    stopAnimation();
    compactionStartedAt = undefined;
    pendingPermissionRequests.clear();
    running = false;
    settled = false;
    if (ctx.mode === "tui") {
      ctx.ui.setTitle(`π - ${label()}`);
      ctx.ui.setWidget(TITLE_WIDGET_KEY, undefined);
    }
    lastTitle = undefined;
    cachedLabel = undefined;
    labelCwd = undefined;
    context = undefined;
    unsubscribePermissionPrompt();
    for (const unsubscribe of unsubscribePermissionEnds) unsubscribe();
  });
}
