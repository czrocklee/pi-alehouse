/** Joinery's public surface. Importing it never registers a Pi extension. */
import {
  matchesKey,
  ProcessTerminal,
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
import {
  createFactoryPanelTextSelection,
  type PanelTextSelectionRect,
} from "./internal/panel-text-selection.mjs";
import { rollbackUnreturnedOverlay } from "./internal/overlay-mount.mjs";
import {
  paintedButtonTarget,
  resolveTuiRenderer,
  sameButtonTarget,
  type ButtonTarget,
} from "./internal/tui-renderer-identity.mjs";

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
   * zero without a current body paint. Filler is not a body row. Esc and centered resize
   * controls stay with Joinery. Without a handler, keys do not pass through. */
  handleInput?(data: string, paintedBodyRows: number): void;
  /** Receives mouse presses and wheel events over painted body cells. Return true to
   * claim one. A claimed press receives the rest of its gesture: drags and the release
   * wherever the pointer goes, then a click if it did not move. It starts no text
   * selection, and a dock takes the keyboard. Unclaimed presses select text. The
   * row count is the same as for keys, or zero for cancellation. */
  handlePointer?(event: PanelPointerEvent, paintedBodyRows: number): boolean;
  /** By default, replacing visible body text cancels a press. A drag preview
   * can instead identify its targets by a synchronous revision, changed whenever
   * the fitted hit map changes. This never preserves a press across reflow.
   * A broken revision disables pointer callbacks for the rest of the mount. */
  pointerRevision?(paintedBodyRows: number): string | number;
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

/** Only fitted caller rows participate in input and selection. A centered
 * frame can be taller than its content; a dock can be shorter than requested. */
interface BodyFrame {
  readonly viewport: string;
  readonly columns: number;
  readonly height: number;
  readonly rect: Readonly<PanelTextSelectionRect>;
  readonly textRevision: string;
  readonly pointerRevision: string | number | undefined;
}

const BODY_INSET = 2;

function insideBody({ x, y }: TuiMouseEvent, { rect }: BodyFrame): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

function sameTargets(press: BodyFrame, current: BodyFrame | undefined): boolean {
  return (
    !!current &&
    press.viewport === current.viewport &&
    press.columns === current.columns &&
    press.height === current.height &&
    press.rect.x === current.rect.x &&
    press.rect.y === current.rect.y &&
    press.rect.width === current.rect.width &&
    press.rect.height === current.rect.height &&
    press.pointerRevision === current.pointerRevision
  );
}

/** ProcessTerminal requests a render on stdout resize, but two such requests
 * can coalesce before paint. Other terminal implementations own their signals. */
const processPanels = new Set<() => void>();
function resized() {
  for (const invalidate of [...processPanels]) invalidate();
}
function watchResize(invalidate: () => void) {
  if (!processPanels.size) process.stdout.on("resize", resized);
  processPanels.add(invalidate);
  return () => {
    processPanels.delete(invalidate);
    if (!processPanels.size) process.stdout.off("resize", resized);
  };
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
    return { rows: top.rows + bottomRows, titleY: top.labelY };
  }
  const cleanup: (() => void)[] = [];
  let closed = false;
  const repaint = () => {
    if (!closed) tui.requestRender();
  };
  function retire() {
    closed = true;
    frame = undefined;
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
  let pointerFailed = false;
  let frame: BodyFrame | undefined;
  let paintGeneration = 0;
  /** A press the caller claimed, until its release, then until its click. */
  type Gesture = {
    phase: "pressed" | "released";
    moved: boolean;
    /** Pi reports the rest of the gesture from the original frame, so a
     * change in terminal size or body geometry ends it. */
    readonly frame: BodyFrame;
    readonly owner: ButtonTarget;
    readonly origin: Pick<TuiMouseEvent, "x" | "y" | "screenX" | "screenY">;
    watch?: ReturnType<typeof watchPanelCapture>;
  };
  let gesture: Gesture | undefined;
  function deliver(event: PanelPointerEvent, rows: number): boolean {
    try {
      const claimed: unknown = spec.handlePointer?.(event, rows);
      if (typeof claimed !== "boolean") observeRejection(claimed, report);
      return claimed === true;
    } catch (error) {
      report(error);
      return false;
    }
  }
  function deliverHit(event: TuiMouseEvent, type: PanelPointerHit["type"], { rect }: BodyFrame) {
    return deliver(
      {
        type,
        button: event.button,
        row: event.y - rect.y,
        column: event.x - rect.x,
        shift: event.shift,
        alt: event.alt,
        ctrl: event.ctrl,
        ...(event.wheelDelta !== undefined && { wheelDelta: event.wheelDelta }),
      },
      rect.height,
    );
  }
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
      deliver({ type: "cancel" }, 0);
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
        return Array.from(lines.slice(0, budget), (line: unknown) =>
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
    const host = (resolveTuiRenderer(tui) ?? tui) as TUI & {
      mouseCapture?: { component?: unknown };
      mousePressTarget?: { component?: unknown };
    };
    /** Pi dropped the claimed press, as it does when the terminal loses focus. */
    const captureLost = () =>
      gesture?.phase === "pressed" &&
      (gesture.watch
        ? !gesture.watch.held()
        : "mouseCapture" in host &&
          host.mouseCapture?.component !== view &&
          host.mousePressTarget?.component !== view);
    // Pi retargets even an obscured release to the original press. Check the
    // pressed cell and any destination in the body; dragging outside is fine.
    const uncovered = ({ owner, origin, frame }: Gesture, event: TuiMouseEvent) => {
      if (!sameButtonTarget(owner, paintedButtonTarget(tui, { ...origin, type: "release" })))
        return false;
      return !insideBody(event, frame) || sameButtonTarget(owner, paintedButtonTarget(tui, event));
    };
    // A host may wrap the panel in a focused Pi Container.
    const dialogActive = () => !mount.handle?.isFocused() && keyboardOnDialog(host, view);
    const openingViewport = stack && viewport();
    // Undefined means layout has not yet tried to paint this dock. A null or
    // obsolete viewport is not eligible for the before-first-paint shortcut.
    let dockPaintedAt: string | null | undefined;
    const resetBody = () => {
      paintGeneration++;
      frame = undefined;
      control.reset(false);
      selection.reset();
      cancelGesture();
    };
    const resetBodyAndTitle = () => {
      dockTitleY = undefined;
      resetBody();
    };
    const currentFrame = () => {
      // Pi still dispatches against the last overlay between resize and paint.
      if (frame && frame.viewport !== viewport()) resetBodyAndTitle();
      return frame;
    };
    const canContinue = (body: BodyFrame) => sameTargets(body, currentFrame()) && !dialogActive();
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
    function pointerRevision(rows: number, fallback: string): string | number | undefined {
      if (pointerFailed) return undefined;
      try {
        if (!spec.handlePointer) return undefined;
        if (!spec.pointerRevision) return fallback;
        const value: unknown = spec.pointerRevision(rows);
        if (typeof value === "string" || (typeof value === "number" && Number.isFinite(value)))
          return value;
        observeRejection(value, ignoreRejection);
        throw new TypeError("pointerRevision must return a string or finite number synchronously");
      } catch (error) {
        pointerFailed = true;
        report(error);
        return undefined;
      }
    }
    function fitFrame(
      viewport: string,
      columns: number,
      height: number,
      top: number,
      rows: readonly (string | null)[],
    ): BodyFrame | undefined {
      if (bodyFailed || !rows.length) return undefined;
      const rect = panelChrome.textRect(columns, height, {
        inset: BODY_INSET,
        top,
        bottom: height - top - rows.length,
      });
      if (!rect) return undefined;
      const textRevision = JSON.stringify(rows);
      return Object.freeze({
        viewport,
        columns,
        height,
        rect: Object.freeze(rect),
        textRevision,
        pointerRevision: pointerRevision(rows.length, textRevision),
      });
    }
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
        frame = undefined;
        if (closed) return [];
        const paintedViewport = viewport();
        const maxHeight =
          stack?.available() ?? Math.min(resize?.height ?? centeredMax(), centeredMax());
        const bodyWidth = Math.max(0, columns - 2 * BODY_INSET);
        const budget = maxHeight - chromeLayout().rows;
        const body = columns >= 9 && budget > 0 ? bodyRows(bodyWidth, budget) : undefined;
        if (closed) return []; // User code may have closed its own panel while rendering.
        // renderBody can change label placement. Fit this paint to the new chrome
        // without invoking the caller again, even if only a compact title now fits.
        const chrome = chromeLayout();
        const room = maxHeight - chrome.rows;
        if (!body || room < 1) {
          resetBody();
          if (closed) return [];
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
        const generation = ++paintGeneration;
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
            resetBodyAndTitle();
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
        const fitted = body.length > height ? body.slice(0, height) : body;
        const lines = [
          ...titleRows,
          ...Array.from({ length: height }, (_, i) =>
            fitted[i] === null
              ? panelChrome.rule(theme, columns, "divider", { edges })
              : left + " " + (fitted[i] ?? " ".repeat(bodyWidth)) + " " + right,
          ),
          ...(footer
            ? panelChrome.labelRows(theme, columns, theme.fg("muted", footer), "bottom", {
                edges,
              })
            : [panelChrome.rule(theme, columns, "bottom", { edges })]),
        ];
        dockTitleY = chrome.titleY;
        const painted = resize?.paint(lines, columns, visibleWidth(head)) ?? lines;
        const next = fitFrame(paintedViewport, columns, painted.length, titleRows.length, fitted);
        if (closed) return [];
        // A theme or revision callback may have invalidated this layout.
        if (generation !== paintGeneration || paintedViewport !== viewport()) resetBodyAndTitle();
        else {
          frame = next;
          selection.paint(next?.rect, next?.textRevision);
          if (gesture && (!canContinue(gesture.frame) || captureLost())) cancelGesture();
        }
        return closed ? [] : painted;
      },
      handleInput(data) {
        if (closed || resize?.input(data)) return;
        if (matchesKey(data, "escape")) close();
        else {
          try {
            // Resize cancellation can close the panel or open a dialog, even without a key handler.
            const rows = currentFrame()?.rect.height ?? 0;
            if (closed || !("handleInput" in spec) || dialogActive()) return;
            observeRejection(spec.handleInput?.(data, rows), report);
          } catch (error) {
            report(error);
          }
          repaint();
        }
      },
      handleMouse(event) {
        // Do not arm chrome or start a fallback selection through a dialog.
        const { type } = event;
        const starts = type === "press" || type === "wheel";
        if (starts && dialogActive()) {
          cancelGesture();
          return { handled: true };
        }
        // Without a capture observer a new press may be the first sign of a lost one.
        const active = gesture;
        if (active && starts) {
          cancelGesture();
          if (closed || dialogActive()) return { handled: true };
        } else if (active && !closed) {
          active.moved ||= event.x !== active.origin.x || event.y !== active.origin.y;
          if (
            (type === "click" && active.moved) ||
            !canContinue(active.frame) ||
            captureLost() ||
            !uncovered(active, event)
          ) {
            cancelGesture();
            return { handled: true };
          }
          if (type === "click") {
            // A host that clicks without a release still ends the press first.
            if (active.phase === "pressed") {
              active.phase = "released";
              deliverHit(event, "release", active.frame);
            }
            if (gesture !== active) return { handled: true };
            endGesture();
            if (!closed && canContinue(active.frame)) deliverHit(event, "click", active.frame);
            repaint();
            return { handled: true };
          }
          if ((type === "drag" || type === "release") && active.phase === "pressed") {
            if (type === "release") {
              // Pi never clicks after movement, even if the pointer came back.
              if (active.moved) endGesture();
              else active.phase = "released";
            }
            deliverHit(event, type, active.frame);
            repaint();
            return { handled: true, render: true };
          }
        }
        const resizeResult = !closed && resize?.mouse(event);
        if (resizeResult) return resizeResult;
        const hit = control.mouse(event, !closed);
        if (hit) {
          if (hit.close) close();
          return { handled: true };
        }
        // Compact chrome claims only a starting press, even with modifiers:
        // a selection begun elsewhere still gets native drag and release.
        if (!closed && type === "press" && event.button === "left") {
          if (dockFocus && event.y === dockTitleY && !event.alt && !event.ctrl && !event.shift) {
            dockFocus.focus();
            return { handled: true };
          }
          if (event.height === 1 && event.y === 0) return { handled: true };
        }
        const body = !closed && !resize?.modal ? currentFrame() : undefined;
        if (
          starts &&
          body?.pointerRevision !== undefined &&
          event.width === body.columns &&
          event.height === body.height &&
          insideBody(event, body)
        ) {
          const owner = paintedButtonTarget(tui, event);
          if (!owner || !deliverHit(event, type, body)) return undefined;
          repaint();
          if (type === "wheel" || closed) return { handled: true };
          // Focus can repaint synchronously, before Pi installs the capture we return.
          if (dockFocus && canContinue(body)) dockFocus.focus();
          if (closed) return { handled: true };
          if (!canContinue(body)) {
            deliver({ type: "cancel" }, 0);
            return { handled: true };
          }
          const { x, y, screenX, screenY } = event;
          const origin = { x, y, screenX, screenY };
          gesture = { phase: "pressed", moved: false, frame: body, owner, origin };
          gesture.watch = watchPanelCapture(tui, view, cancelGesture);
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
    if (host.terminal instanceof ProcessTerminal)
      cleanup.push(
        watchResize(() => {
          if (closed || resolveTuiRenderer(tui) !== host) return;
          try {
            resetBodyAndTitle();
          } catch (error) {
            report(error); // One host failure must not block the other resize listeners.
          }
        }),
      );
    cleanup.push(
      onPanelAppearanceChange(() => {
        resize?.reset();
        resetBodyAndTitle();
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
            resetBodyAndTitle();
          },
          onMove: resetBodyAndTitle,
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
