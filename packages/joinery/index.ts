/** Joinery's public surface. Importing it never registers a Pi extension. */
import {
  matchesKey,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
  type Component,
  type Focusable,
  type OverlayHandle,
  type TUI,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import {
  centeredPanelOptions,
  createCenteredPanel,
  createBackdropDismiss,
  onPanelAppearanceChange,
  panelChrome,
  createPanelCloseControl,
  stackedOverlayOptions,
} from "./controls.ts";
import { mountOverlay } from "./dialog-guard.ts";
import { createDockFocus } from "./dock-focus.ts";
// A factory dock's focus coordination registers it with the renderer on mount.
import { joinDock, keyboardOnDialog } from "./internal/dock.mjs";
import { watchPanelCapture } from "./internal/panel-close-hover.mjs";
import { createFactoryPanelTextSelection } from "./internal/panel-text-selection.mjs";
import { rollbackUnreturnedOverlay } from "./internal/overlay-mount.mjs";
import { resolveTuiRenderer } from "./internal/tui-renderer-identity.mjs";

/** Foreground colors a body span may name. The host theme paints them. */
export type PanelTextColor = "accent" | "muted" | "dim" | "success" | "warning" | "error";
/** Text in one style. Joinery removes terminal sequences and control
 * characters from `text`, as it does for a plain row. */
export interface PanelSpan {
  readonly text: string;
  readonly color?: PanelTextColor;
  readonly bold?: boolean;
}
/** A divider joined to both sides of the frame, between sections of the body. */
export interface PanelDivider {
  readonly divider: true;
}
/** One body row: plain text, plain strings and spans painted in order, or a divider. */
export type PanelRow = string | readonly (string | PanelSpan)[] | PanelDivider;
/** A mouse event over a painted body cell. `row` counts the body rows of the latest paint
 * from 0 and `column` the body's cells from its left edge. The rest of a claimed press's
 * gesture follows the pointer, so its cell can lie outside the body. */
export interface PanelPointerHit {
  readonly type: "press" | "drag" | "release" | "click" | "wheel";
  readonly button: "left" | "middle" | "right" | "none";
  readonly row: number;
  readonly column: number;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly ctrl: boolean;
  /** Logical lines for a wheel event; negative scrolls up. */
  readonly wheelDelta?: number;
}
/** A claimed press's gesture ended without its release, for example because the
 * panel moved, lost the keyboard or reflowed under a new appearance. */
export interface PanelPointerCancel {
  readonly type: "cancel";
}
export type PanelPointerEvent = PanelPointerHit | PanelPointerCancel;

export interface PanelTheme {
  fg(role: "borderAccent" | "borderMuted" | PanelTextColor, text: string): string;
  bold(text: string): string;
}
export interface PanelOptions {
  /** A blank title displays as "Panel", including in the title-only layout. */
  title: string;
  /** Defaults to "Esc close". A blank footer leaves only the bottom edge. */
  footer?: string;
  /** Preferred columns, clamped by Pi. Default 56. */
  width?: number;
  /** Synchronous rows of plain text or styled spans. Budget excludes the chrome. */
  renderBody(width: number, maxRows: number): readonly PanelRow[];
  /** Receives keys Pi delivers to the panel and the number of body rows in its latest paint:
   * zero for a title-only paint or after `renderBody` failed. Esc and centered resize
   * controls stay with Joinery. Without a handler, keys do not pass through. */
  handleInput?(data: string, paintedBodyRows: number): void;
  /** Receives mouse presses and wheel events over painted body cells. Return true to
   * claim one. A claimed press receives the rest of its gesture: drags and the release
   * wherever the pointer goes, then a click if it did not move. It starts no text
   * selection, and a dock takes the keyboard. Unclaimed presses select text. */
  handlePointer?(event: PanelPointerEvent): boolean;
  /** Called once after teardown; a returned promise is observed, not awaited. */
  onClose?(): void;
  /** Reports render failures and throws/rejections from input and close. Reporter failures are ignored. */
  onError?(error: unknown): void;
}
export interface PanelHandle {
  /** Idempotent. Also invoked by Escape, the close control, or a centered backdrop click. */
  close(): void;
  /** Explicitly bring this panel to the keyboard, only if it is currently visible. */
  focus(): void;
}

const clipTitle = (text: string, width: number) => truncateToWidth(text, width, "…");
const plain = (text: string) =>
  stripTerminalSequences(text)
    .replace(/\p{Bidi_Control}/gu, "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ");
function label(text: string): string {
  const clean = plain(text);
  return clean.trim() ? clean : "";
}
const textColors: ReadonlySet<unknown> = new Set<PanelTextColor>([
  "accent",
  "muted",
  "dim",
  "success",
  "warning",
  "error",
]);
const isDivider = (row: unknown): boolean =>
  !!row && typeof row === "object" && !Array.isArray(row) && (row as PanelDivider).divider === true;
const graphemes = new Intl.Segmenter("en", { granularity: "grapheme" });
/** A leading modifier can join the left gutter. Reserve its cells inside
 * the body before styling: Pi slices each ANSI run separately for copy. */
function bodyText(text: string, leading: boolean): string {
  const clean = plain(text);
  const [first] = clean;
  if (!leading || !first) return clean;
  const width = visibleWidth(first);
  // A combining mark can join the gutter without changing its width. Give
  // it a body cell instead, so selecting from column zero includes it.
  if (width === 0 && graphemes.segment(" " + first).containing(1)?.index === 0) return " " + clean;
  const missing = width + 1 - visibleWidth(" " + first);
  return missing > 0 ? " ".repeat(missing) + clean : clean;
}

/** Clean a row's text and paint its spans with the host theme. A malformed
 * row from a JS caller throws, so it is reported rather than drawn. */
function paintRow(theme: PanelTheme, row: unknown): string {
  if (typeof row === "string") return bodyText(row, true);
  if (!Array.isArray(row))
    throw new TypeError("A panel row must be a string, an array of spans or a divider");
  let painted = "";
  for (const span of row as unknown[]) {
    if (typeof span === "string") {
      painted += bodyText(span, !painted);
      continue;
    }
    const { text, color, bold } = (span ?? {}) as Partial<Record<keyof PanelSpan, unknown>>;
    if (typeof text !== "string") throw new TypeError("A panel span needs string text");
    if (color !== undefined && !textColors.has(color))
      throw new TypeError("A panel span color must be a PanelTextColor");
    if (bold !== undefined && typeof bold !== "boolean")
      throw new TypeError("A panel span's bold must be a boolean");
    let styled = bodyText(text, !painted);
    if (!styled) continue;
    if (color !== undefined) styled = theme.fg(color as PanelTextColor, styled);
    if (bold) styled = theme.bold(styled);
    painted += styled;
  }
  return painted;
}

// A void callback may still return a promise in JavaScript or TypeScript.
// Observe failure without delaying input or close, and leave sync callbacks sync.
function observeRejection(value: unknown, reject: (error: unknown) => void): void {
  if (value !== null && (typeof value === "object" || typeof value === "function")) {
    void Promise.resolve(value).catch(reject);
  }
}
const ignoreRejection = () => {};

/** Open on the caller's fullscreen Pi renderer. The caller owns session-shutdown cleanup. */
export function openCenteredPanel(tui: TUI, theme: PanelTheme, options: PanelOptions): PanelHandle {
  return openPanel(tui, theme, options, false);
}
/** Open in the shared bottom-right column. Take keyboard focus on open only
 * when the dock has known room. Later paints do not request focus. */
export function openDockedPanel(tui: TUI, theme: PanelTheme, options: PanelOptions): PanelHandle {
  return openPanel(tui, theme, options, true);
}

function openPanel(tui: TUI, theme: PanelTheme, spec: PanelOptions, docked: boolean): PanelHandle {
  if (tui.mode !== "fullscreen") throw new Error("Joinery panels require a fullscreen Pi TUI");
  const width = spec.width ?? 56;
  if (!Number.isSafeInteger(width) || width < 1) throw new RangeError("Expected a positive width");
  const title = label(spec.title) || "Panel";
  const footer = label(spec.footer ?? "Esc close");
  function chromeLayout() {
    const { top, bottom } = panelChrome.layout({ framed: true });
    const bottomRows = footer ? bottom.rows : 1;
    return { rows: top.rows + bottomRows, titleY: top.labelY, bottomRows };
  }
  const cleanup: (() => void)[] = [];
  let closed = false;
  const repaint = () => {
    if (!closed) tui.requestRender();
  };
  function retire() {
    closed = true;
    endGesture();
    const failures: unknown[] = [];
    for (const release of cleanup.splice(0).reverse()) {
      try {
        release();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Could not fully retire Joinery panel");
  }
  const report = (error: unknown) => {
    try {
      observeRejection(spec.onError?.(error), ignoreRejection);
    } catch {
      /* Never interrupt Pi's focus or pointer cleanup. */
    }
  };
  function close() {
    if (closed) return;
    try {
      retire();
    } catch (error) {
      report(error);
    }
    try {
      observeRejection(spec.onClose?.(), report);
    } catch (error) {
      report(error);
    }
  }
  let bodyFailed = false;
  let paintedBodyRows = 0;
  /** Body geometry of the latest complete paint: rows below the title band, from column 2. */
  let pointerBody:
    | {
        viewport: string;
        top: number;
        rows: number;
        width: number;
        columns: number;
        height: number;
      }
    | undefined;
  /** A press the caller claimed, until its release, then until its click. */
  type Gesture = {
    phase: "pressed" | "released";
    /** Pi reports the rest of the gesture from the original frame, so a
     * change in terminal size or body geometry ends it. */
    frame: string | undefined;
    watch?: ReturnType<typeof watchPanelCapture>;
  };
  let gesture: Gesture | undefined;
  const deliver = (event: PanelPointerEvent): boolean => {
    try {
      const claimed: unknown = spec.handlePointer?.(event);
      if (typeof claimed !== "boolean") observeRejection(claimed, report);
      return claimed === true;
    } catch (error) {
      report(error);
      return false;
    }
  };
  function endGesture() {
    const watch = gesture?.watch;
    gesture = undefined;
    watch?.dispose();
  }
  /** End a claimed press that can no longer finish; its later events are ignored. */
  const cancelGesture = (redraw = true) => {
    const pressed = gesture?.phase === "pressed";
    endGesture();
    if (pressed && !closed) {
      deliver({ type: "cancel" });
      if (redraw) repaint();
    }
  };
  /** Body rows, or null for a divider. */
  function bodyRows(width: number, budget: number): (string | null)[] {
    if (!bodyFailed) {
      try {
        const lines = spec.renderBody(width, budget);
        if (!Array.isArray(lines)) {
          // A JS plugin can return a promise. Reject the shape now, without leaking a late rejection.
          observeRejection(lines, ignoreRejection);
          throw new TypeError("renderBody must return an array of rows synchronously");
        }
        return lines
          .slice(0, budget)
          .map((line: unknown) =>
            isDivider(line) ? null : truncateToWidth(paintRow(theme, line), width, "…", true),
          );
      } catch (error) {
        bodyFailed = true; // Don't repeatedly invoke a broken renderer on every host paint.
        report(error);
      }
    }
    return [truncateToWidth("Panel content unavailable", width, "…", true)];
  }

  try {
    const backdrop = createBackdropDismiss();
    const stack = docked ? joinDock(tui) : undefined;
    if (stack) cleanup.push(() => stack.leave());
    const control = createPanelCloseControl({
      host: tui,
      requestRender: repaint,
    });
    cleanup.push(() => control.dispose());
    let dockTitleY: number | undefined;
    const viewport = () => `${tui.terminal.columns}:${tui.terminal.rows}`;
    const frame = () =>
      pointerBody &&
      `${viewport()}:${pointerBody.top}:${pointerBody.rows}:${pointerBody.height}:${pointerBody.columns}`;
    const host = (resolveTuiRenderer(tui) ?? tui) as TUI & {
      mouseCapture?: { component?: unknown };
      mousePressTarget?: { component?: unknown };
    };
    /** Pi dropped the claimed press, as it does when the terminal loses focus. */
    const captureLost = () =>
      gesture?.phase === "pressed" &&
      "mouseCapture" in host &&
      host.mouseCapture?.component !== view &&
      host.mousePressTarget?.component !== view;
    const openingViewport = stack && viewport();
    // Undefined means layout has not yet tried to paint this dock. A null or
    // obsolete viewport is not eligible for the before-first-paint shortcut.
    let dockPaintedAt: string | null | undefined;
    const resetBody = () => {
      control.reset(false);
      selection.reset();
      cancelGesture();
    };
    const resetDockPaint = () => {
      dockTitleY = undefined;
      resetBody();
    };
    const resize = docked
      ? undefined
      : createCenteredPanel({
          host: tui,
          theme,
          terminal: () => tui.terminal,
          minWidth: 30,
          get minHeight() {
            return chromeLayout().rows + 1;
          },
          independentAxes: true,
          requestRender: repaint,
          changed() {
            resetBody();
            repaint();
          },
        });
    if (resize) cleanup.push(() => resize.reset());
    const centeredMax = () => Math.max(1, tui.terminal.rows - 2);
    const hitAt = (
      event: TuiMouseEvent,
      type: PanelPointerHit["type"],
      body = pointerBody,
    ): PanelPointerHit => ({
      type,
      button: event.button,
      row: event.y - (body?.top ?? 0),
      column: event.x - 2,
      shift: event.shift,
      alt: event.alt,
      ctrl: event.ctrl,
      ...(event.wheelDelta !== undefined && { wheelDelta: event.wheelDelta }),
    });
    /** A press or wheel over a body cell of the latest paint, if the caller takes pointers. */
    const bodyCell = (event: TuiMouseEvent): PanelPointerHit | undefined => {
      const body = pointerBody;
      if (!spec.handlePointer || !body || (event.type !== "press" && event.type !== "wheel"))
        return undefined;
      // Pi dispatches against the last painted overlay, even between a
      // terminal resize and the frame that moves it to its new position.
      if (
        viewport() !== body.viewport ||
        event.width !== body.columns ||
        event.height !== body.height
      )
        return undefined;
      const hit = hitAt(event, event.type, body);
      return hit.row >= 0 && hit.row < body.rows && hit.column >= 0 && hit.column < body.width
        ? hit
        : undefined;
    };
    const view: Component & Focusable = {
      get focused() {
        return backdrop.focused;
      },
      set focused(value) {
        const lost = backdrop.focused && !value;
        backdrop.focused = value;
        if (lost && !closed) {
          dockFocus?.blur();
          resize?.reset();
          resetBody();
        }
      },
      invalidate() {
        /* Uncached: theme and contents are read on each paint. */
      },
      render(columns) {
        paintedBodyRows = 0;
        pointerBody = undefined;
        if (closed) return [];
        const paintedViewport = viewport();
        const maxHeight =
          stack?.available() ?? Math.min(resize?.height ?? centeredMax(), centeredMax());
        const bodyWidth = Math.max(0, columns - 4);
        const budget = maxHeight - chromeLayout().rows;
        const body = columns >= 9 && budget > 0 ? bodyRows(bodyWidth, budget) : undefined;
        if (closed) return []; // User code may have closed its own panel while rendering.
        // renderBody can change label placement. Fit this paint to the new chrome
        // without invoking the caller again, even if only a compact title now fits.
        const chrome = chromeLayout();
        const room = maxHeight - chrome.rows;
        if (!body || room < 1) {
          resetBody();
          resize?.paint([], columns);
          // Pi selected visible entries before rendering the lower docks. A dock
          // that no longer fits must paint nothing, not even its compact title.
          const wantsTitle = columns > 0 && maxHeight > 0 && (!stack || room > 0);
          const showTitle = wantsTitle && (!stack || stack.paintBounds().room > 0);
          const lines = showTitle ? [clipTitle(title, columns)] : [];
          dockTitleY = showTitle ? 0 : undefined;
          if (stack) dockPaintedAt = showTitle ? paintedViewport : null;
          stack?.measure(wantsTitle ? 1 : 0);
          return lines;
        }
        const edges = resize?.edges;
        const left = panelChrome.side(theme, edges),
          right = panelChrome.side(theme, edges, "right");
        const naturalHeight =
          resize?.height === undefined ? Math.min(room, Math.max(1, body.length)) : room;
        let height = naturalHeight;
        if (stack) {
          // Reserve the full size for the next layout, but frame only rows that
          // do not overlap docks Pi has already laid out this pass.
          height = Math.min(naturalHeight, stack.paintBounds().room - chrome.rows);
          stack.measure(chrome.rows + naturalHeight);
          dockPaintedAt = height >= 1 ? paintedViewport : null;
          if (height < 1) {
            resetDockPaint();
            return [];
          }
        }
        control.paint(columns, !resize?.modal, chrome.rows + height);
        const head = resize && columns >= 30 ? clipTitle(title, resize.titleWidth(columns)) : title;
        const titleRows = panelChrome.titleRows(theme, columns, head, {
          closable: true,
          closeHovered: control.hovered,
          edges,
        });
        const lines = [
          ...titleRows,
          ...Array.from({ length: height }, (_, i) =>
            i < body.length && body[i] === null
              ? panelChrome.rule(theme, columns, "divider", { edges })
              : left + " " + (body[i] ?? " ".repeat(bodyWidth)) + " " + right,
          ),
          ...(footer
            ? panelChrome.labelRows(theme, columns, theme.fg("muted", footer), "bottom", {
                edges,
              })
            : [panelChrome.rule(theme, columns, "bottom", { edges })]),
        ];
        dockTitleY = chrome.titleY;
        selection.paint(
          panelChrome.textRect(columns, lines.length, { inset: 2, bottom: chrome.bottomRows }),
          JSON.stringify(body.length > height ? body.slice(0, height) : body),
        );
        const painted = resize?.paint(lines, columns, visibleWidth(head)) ?? lines;
        if (!bodyFailed) {
          paintedBodyRows = height;
          const top = titleRows.length;
          pointerBody = {
            viewport: paintedViewport,
            top,
            rows: height,
            width: bodyWidth,
            columns,
            height: painted.length,
          };
        }
        if (gesture && gesture.frame !== frame()) cancelGesture();
        return painted;
      },
      handleInput(data) {
        if (closed || resize?.input(data)) return;
        if (matchesKey(data, "escape")) close();
        else {
          try {
            if (!("handleInput" in spec)) return;
            observeRejection(spec.handleInput?.(data, paintedBodyRows), report);
          } catch (error) {
            report(error);
          }
          repaint();
        }
      },
      handleMouse(event) {
        // The rest of a claimed press goes to the caller, wherever the pointer is,
        // until the panel moves or resizes under it or Pi drops the press.
        if (gesture && !closed) {
          const type = event.type;
          // Capture observation is optional. Even without it, an abandoned
          // gesture must not consume the first event of the next one.
          if (type === "press" || type === "wheel") cancelGesture();
          else if (gesture.frame !== frame() || captureLost()) {
            cancelGesture();
            return { handled: true };
          } else if (type === "click") {
            // A host that clicks without a release still ends the press first.
            if (gesture.phase === "pressed") deliver(hitAt(event, "release"));
            endGesture();
            deliver(hitAt(event, "click"));
            repaint();
            return { handled: true };
          } else if ((type === "drag" || type === "release") && gesture.phase === "pressed") {
            if (type === "release") gesture.phase = "released";
            deliver(hitAt(event, type));
            repaint();
            return { handled: true, render: true };
          }
        }
        const resized = !closed && resize?.mouse(event);
        if (resized) return resized;
        const hit = control.mouse(event, !closed);
        if (hit) {
          if (hit.close) close();
          return { handled: true };
        }
        // A dialog keeps the keyboard: a press here neither takes it nor acts.
        if (event.type === "press" && keyboardOnDialog(host, view)) return undefined;
        // Compact chrome claims only a starting press, even with modifiers:
        // a selection begun elsewhere still gets native drag and release.
        if (!closed && event.type === "press" && event.button === "left") {
          if (dockFocus && event.y === dockTitleY && !event.alt && !event.ctrl && !event.shift) {
            dockFocus.focus();
            return { handled: true };
          }
          if (event.height === 1 && event.y === 0) return { handled: true };
        }
        const cell = !closed && !resize?.modal ? bodyCell(event) : undefined;
        if (cell && (event.type === "press" || event.type === "wheel")) {
          if (!deliver(cell)) return undefined;
          repaint();
          if (event.type === "wheel" || closed) return { handled: true };
          gesture = { phase: "pressed", frame: frame() };
          // Pi can drop capture without a release, or end a drag without a click.
          gesture.watch = watchPanelCapture(tui, view, cancelGesture);
          if (dockFocus) dockFocus.focus();
          return {
            handled: true,
            capture: true,
            ...(!dockFocus && !view.focused && { focus: true }),
          };
        }
        return undefined;
      },
    };
    const selection = createFactoryPanelTextSelection({ host: tui, component: view });
    cleanup.push(() => selection.dispose());
    cleanup.push(
      onPanelAppearanceChange(() => {
        resize?.reset();
        resetDockPaint();
        repaint();
      }),
    );
    const dockFocus = stack ? createDockFocus(tui, view) : undefined;
    const dockPlacement = stack
      ? stackedOverlayOptions(stack, {
          width,
          fitPainted: true,
          nonCapturing: true,
          minRows: () => chromeLayout().rows + 1,
          onHide() {
            dockPaintedAt = null;
            resetDockPaint();
          },
          onMove: resetDockPaint,
        })
      : undefined;
    const placement =
      dockPlacement ??
      centeredPanelOptions(() => resize, {
        width,
        margin: 1,
        get maxHeight() {
          return centeredMax();
        },
      });
    // Take the rollback target before invoking the caller's API. A Pi stable
    // reference can forward to a different renderer by the time it throws.
    const renderer = resolveTuiRenderer(tui);
    const mount: { handle?: OverlayHandle } = {};
    cleanup.push(() => {
      if (mount.handle) mount.handle.hide();
      else if (renderer) rollbackUnreturnedOverlay(renderer, view, placement);
    });
    // A centered panel steps aside for a dialog like any overlay Joinery mounts.
    const mounted = stack ? tui.showOverlay(view, placement) : mountOverlay(tui, view, placement);
    mount.handle = mounted;
    if (stack && dockFocus && dockPlacement) {
      cleanup.push(() => dockFocus.dispose());
      dockFocus.mount(mounted, () => {
        if (!dockPlacement.visible()) return false;
        const current = viewport();
        if (dockPaintedAt === undefined)
          return current === openingViewport && stack.predecessorsMeasured;
        return dockPaintedAt === current && stack.isPainted() !== false;
      });
    } else cleanup.push(backdrop.attach(tui, mounted, close));
    return {
      close,
      focus: () => {
        if (!closed) {
          if (dockFocus) dockFocus.focus();
          else if (!mounted.isFocused()) mounted.focus();
        }
      },
    };
  } catch (error) {
    try {
      retire();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Could not mount Joinery panel", {
        cause: cleanupError,
      });
    }
    throw error;
  }
}
