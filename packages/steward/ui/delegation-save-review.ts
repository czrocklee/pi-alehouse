import {
  isKeyRepeat,
  matchesKey,
  sliceByColumn,
  visibleWidth,
  type Component,
  type Focusable,
  type OverlayHandle,
  type TUI,
  type TuiAltScreen,
} from "@earendil-works/pi-tui";
import { beginDockChild, mountOverlay, watchTerminalFocusLoss } from "../../joinery/controls.ts";
import type { DelegationSave } from "../runtime/delegation-save.ts";

type Review = Pick<DelegationSave, "path" | "lines" | "overridden">;
type Screen = TUI &
  Pick<TuiAltScreen, "getScreenLines" | "getFocusedComponent"> &
  Partial<Pick<TuiAltScreen, "flash">>;
const STYLE_RESET = "\x1b[0m";
const LINK_RESET = "\x1b]8;;\x07";
const UNSEEN =
  "The whole review was not on screen. Enlarge the terminal if needed and press G or W again.";
const IMAGES = "Inline images are on screen. Scroll them out of view, then press G or W again.";
const RETRY = "Refocus Delegation if needed, then press G or W to review again.";
const RESIZED = `The terminal resized. ${RETRY}`;
const INTERRUPTED = `The review was interrupted. ${RETRY}`;
const TITLE = "Save delegation settings";
/** The keys on the bottom edge while Cancel, the default, or Save is chosen. */
const CANCEL_HINT = "Tab choose Save · Enter/Esc cancel";
const SAVE_HINT = "Tab back · Enter save · Esc cancel";

export function hasPanelScreen(tui: TUI): tui is Screen {
  const host: Partial<Screen> = tui;
  return (
    tui.mode === "fullscreen" &&
    typeof host.getScreenLines === "function" &&
    typeof host.getFocusedComponent === "function"
  );
}

/** Render the exact text, including leading/multiple spaces and long paths. A
 * value must never inject cursor movement, styling, or bidirectional controls. */
function reviewRows(review: Review, width: number, maxRows: number): string[] | undefined {
  const inner = width - 4;
  const edge = inner - 2;
  if (
    [TITLE, CANCEL_HINT, SAVE_HINT].some((text) => visibleWidth(text) > edge) ||
    maxRows < review.lines.length + 2
  )
    return;
  const rows = [review.path, ""];
  for (const { label, from, to } of review.lines) rows.push(`${label}: ${from} → ${to}`);
  if (review.overridden.length)
    rows.push("", `Workspace settings still decide: ${review.overridden.join(", ")}.`);
  const result: string[] = [];
  for (const line of rows) {
    let rest = line.replace(
      /[\p{Cc}\p{Cf}\u2028\u2029]/gu,
      (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`,
    );
    while (visibleWidth(rest) > inner) {
      const part = sliceByColumn(rest, 0, inner, true);
      if (!part || !rest.startsWith(part) || result.length >= maxRows) return;
      result.push(part);
      rest = rest.slice(part.length);
    }
    if (result.length >= maxRows) return;
    result.push(rest);
  }
  return result;
}

/** One review, one write. Arm only after the fullscreen renderer has written
 * the entire review, not when our component offers lines to its compositor. */
export function openDelegationSaveReview(
  tui: TUI,
  review: Review,
  onAccept: () => void,
  onCancel: (reason?: string) => void,
  blocked: () => boolean,
  parent: Component,
): ((reason?: "interrupted") => void) | undefined {
  if (!hasPanelScreen(tui) || blocked()) {
    onCancel(INTERRUPTED);
    return;
  }
  const noFocusObserver = `Terminal focus cannot be observed. Edit ${review.path} directly.`;
  const screenHost = tui;
  const { columns, rows: height } = tui.terminal;
  const width = Math.min(columns - 2, 110);
  const body = reviewRows(review, width, height - 3);
  if (!body) {
    onCancel(UNSEEN);
    return;
  }
  const labeled = (text: string) => `─ ${text} ${"─".repeat(width - 5 - visibleWidth(text))}`;
  const frame = (hint: string) => [
    `╭${labeled(TITLE)}╮`,
    ...body.map((line) => `│ ${line}${" ".repeat(width - 4 - visibleWidth(line))} │`),
    `╰${labeled(hint)}╯`,
  ];
  const choices = {
    cancel: frame(CANCEL_HINT),
    save: frame(SAVE_HINT),
  };
  const row = Math.floor((height - choices.cancel.length) / 2);
  const col = Math.floor((columns - width) / 2);
  let expected = choices.cancel;
  let handle: OverlayHandle | undefined;
  let handoff: ReturnType<typeof beginDockChild>;
  let focused = false;
  let closed = false;
  let revoked: string | undefined;
  let painted: readonly string[] | undefined;
  let pending: readonly string[] | undefined;
  const resized = () => finish(false, revoked ?? RESIZED);
  /** Abort before releasing focus so a stale Enter (or a reentrant close) has no effect. */
  const finish = (accepted: boolean, reason?: string): void => {
    if (closed) return;
    closed = true;
    process.stdout.off("resize", resized);
    terminalFocus?.dispose();
    try {
      if (!handoff?.close(handle) && accepted) {
        accepted = false;
        reason = INTERRUPTED;
      }
    } catch {
      // If the renderer cannot close the review, there is no write.
      accepted = false;
      reason = INTERRUPTED;
    }
    handle = undefined;
    if (accepted) onAccept();
    else onCancel(reason);
  };
  const sized = () => tui.terminal.columns === columns && tui.terminal.rows === height;
  const interruption = () => {
    if (revoked) return revoked;
    if (!sized()) return RESIZED;
    if (blocked()) return INTERRUPTED;
    if (!terminalFocus?.current()) return noFocusObserver;
  };
  const revokeAfterLayout = (reason: string) => {
    if (revoked) return;
    revoked = reason;
    queueMicrotask(() => finish(false, reason));
  };
  const paintFailure = (lines: readonly string[], duringLayout = false): string | undefined => {
    try {
      const reason = interruption();
      if (reason) return reason;
      if (!handle?.isFocused() || screenHost.getFocusedComponent() !== view) return INTERRUPTED;
      // Pi has already cleared overlay bounds when calling render() for the
      // next frame. In that call we can still check the previous screen at
      // the fixed placement given to this overlay.
      if (!duringLayout) {
        const bounds = handle.getBounds();
        if (
          !bounds ||
          bounds.row !== row ||
          bounds.col !== col ||
          bounds.width !== width ||
          bounds.height !== lines.length
        )
          return UNSEEN;
      }
      const screen = screenHost.getScreenLines();
      // Image placements can live above terminal text cells, even when the
      // compositor has preserved every text cell in the review rectangle.
      if (screen.some((line) => line.includes("\x1b_G") || line.includes("\x1b]1337;File=")))
        return IMAGES;
      const whole = lines.every((line, i) => {
        const screenRow = screen[row + i];
        // Remove only the compositor's segment resets. Matching text with
        // different styling (including conceal) is not our review.
        return (
          screenRow !== undefined &&
          sliceByColumn(screenRow, col, width, true)
            .replaceAll(STYLE_RESET, "")
            .replaceAll(LINK_RESET, "") === line
        );
      });
      if (!whole) return UNSEEN;
    } catch {
      // No proof from this host, so the review cannot authorize a write.
      return UNSEEN;
    }
  };
  const view: Component & Focusable = {
    get focused() {
      return focused;
    },
    set focused(value) {
      handoff?.focusChanged(value);
      const lost = focused && !value;
      focused = value;
      if (lost && !closed) {
        // Pi sets focus while updating its stack. Retire our overlay after it
        // finishes; a synchronous focus return cannot re-arm this review.
        revokeAfterLayout(INTERRUPTED);
      }
    },
    invalidate() {},
    render(currentWidth) {
      if (closed) return [];
      const reason =
        interruption() ??
        (currentWidth !== width ? UNSEEN : pending && paintFailure(pending, true));
      if (reason) {
        // A second synchronous frame must not overwrite evidence of a covered
        // frame before its microtask gets to check it.
        revokeAfterLayout(reason);
        return [];
      }
      if (!pending) {
        // Pi writes synchronously after render(). Check the committed frame,
        // not these component rows. Also recheck at the confirming key.
        queueMicrotask(() => {
          const submitted = pending;
          pending = undefined;
          if (closed || !submitted) return;
          const reason = paintFailure(submitted);
          if (reason) finish(false, reason);
          else painted = submitted;
        });
      }
      pending = expected;
      return expected;
    },
    handleInput(data) {
      if (closed) return;
      const interrupted = interruption();
      if (interrupted) return finish(false, interrupted);
      if (isKeyRepeat(data)) return;
      if (matchesKey(data, "tab") || matchesKey(data, "enter")) {
        // Check the committed screen for a specific refusal, but never accept
        // a new frame until its post-paint proof has run.
        const reason = paintFailure(expected);
        if (reason || pending || painted !== expected) return finish(false, reason ?? UNSEEN);
        if (matchesKey(data, "tab")) {
          expected = expected === choices.cancel ? choices.save : choices.cancel;
          painted = undefined;
          tui.requestRender();
        } else finish(expected === choices.save);
      } else finish(false);
    },
  };
  const terminalFocus = watchTerminalFocusLoss(tui, () => revokeAfterLayout(INTERRUPTED));
  if (!terminalFocus?.current()) {
    finish(false, noFocusObserver);
    return;
  }
  try {
    if (tui.getFocusedComponent() === parent) handoff = beginDockChild(tui, view);
    if (!handoff) {
      finish(false, INTERRUPTED);
      return;
    }
    handle = mountOverlay(tui, view, { row, col, width });
  } catch (error) {
    closed = true; // Ignore any focus loss queued by mount rollback.
    handoff?.close();
    try {
      terminalFocus.dispose();
    } catch {
      // Preserve the mount failure.
    }
    throw error;
  }
  // Pi's ProcessTerminal uses this event too. Revoke even if two resizes
  // coalesce before the renderer draws at the intermediate size.
  process.stdout.on("resize", resized);
  return (reason) => finish(false, reason === "interrupted" ? (revoked ?? INTERRUPTED) : undefined);
}
