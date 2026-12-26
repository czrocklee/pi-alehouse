import {
  borderLabelsEnabled,
  panelInlay,
  panelInlayWidth,
  panelLabelColumn,
  panelLabelWidth,
  panelInsetLabelRows,
} from "./panel-chrome.mjs";
import { createResizeClicks } from "./centered-dismiss.mjs";
import { watchPanelCapture } from "./panel-close-hover.mjs";
import { isInteger } from "./selection-geometry.mjs";
import { requestOverlayRender } from "./overlay-mount.mjs";
import {
  paintedButtonTarget,
  resolveTuiRenderer,
  sameButtonTarget,
} from "./tui-renderer-identity.mjs";
import { frameGlyphs, PANEL_CLOSE_COLUMNS } from "./panel-frame.mjs";

/** @typedef {import("./panel-frame.mjs").FrameEdges} FrameEdges */
const ALL_EDGES = Object.freeze({ top: true, bottom: true, left: true, right: true });
const MAXIMIZE_COLUMNS = 2; // ` □` or ` ▣`, immediately before the close tail.

/** Text budget for an inlaid or inset title in a resizable panel. @param {number} width */
export function centeredPanelTitleWidth(width) {
  return Math.max(0, panelInlayWidth(width, "top", true) - MAXIMIZE_COLUMNS);
}

/**
 * @typedef {object} ResizeMouse
 * @property {string} type
 * @property {string} [button]
 * @property {number} [clickCount]
 * @property {number} [x]
 * @property {number} [y]
 * @property {number} [screenX]
 * @property {number} [screenY]
 * @property {number} [width]
 * @property {number} [height]
 * @property {boolean} [alt]
 * @property {boolean} [ctrl]
 * @property {boolean} [shift]
 */
/** @typedef {{ handled: true, render: false, capture?: never, target?: never }} ResizeMouseHandled */
/**
 * @typedef {object} ResizeMouseDispatchTarget
 * @property {{ render: (width: number) => readonly string[], invalidate: () => void, handleMouse: (event: ResizeMouse) => ResizeMouseHandled }} component
 * @property {number} originX
 * @property {number} originY
 * @property {number} width
 * @property {number} height
 */
/** @typedef {{ handled: true, render: false, capture: true, target: ResizeMouseDispatchTarget }} ResizeMouseDispatchResult */
/** @typedef {ResizeMouseHandled | ResizeMouseDispatchResult} ResizeMouseResult */
/**
 * @typedef {{
 *   readonly width: number | undefined,
 *   readonly height: number | undefined,
 *   readonly modal: boolean,
 *   readonly edges: FrameEdges | undefined,
 *   titleWidth: (width: number) => number,
 *   paint: (lines: string[], width: number, titleColumns?: number) => string[],
 *   input: (data: string) => boolean,
 *   mouse: (event: ResizeMouse, allowBorder?: boolean) => ResizeMouseResult | undefined,
 *   reset: () => void,
 * }} CenteredResize
 */
/** @typedef {{ host?: object, backdrop?: ReturnType<typeof import('./centered-dismiss.mjs').createBackdropDismiss>, theme: import("./panel-chrome.mjs").ChromeTheme, terminal: () => { columns: number, rows: number }, minWidth: number, minHeight: number, borderLabels?: boolean, independentAxes?: boolean, changed: () => void, requestRender: () => void }} CenteredPanelLayout */
/** @typedef {"zoom" | "keep" | "undo"} ResizeAction */
/**
 * @typedef {object} ResizeHints
 * @property {(width: number, x: number, y: number, actions: Record<ResizeAction, () => void>) => string} label
 * @property {(x: number, y: number) => boolean} press
 * @property {(x: number, y: number, clickCount?: number) => (() => void) | undefined} click
 */
/**
 * @typedef {object} ResizeToolkit
 * @property {(data: string, modal: boolean) => ResizeAction | "f2" | "left" | "right" | "up" | "down" | undefined} resizeKey
 * @property {(text: string) => number} visibleWidth
 * @property {(text: string) => string} stripTerminalSequences
 * @property {(text: string, start: number, length: number) => string} sliceByColumn
 * @property {(text: string, width: number, ellipsis: string, pad: boolean) => string} truncateToWidth
 * @property {(theme: CenteredPanelLayout["theme"]) => ResizeHints} hints
 */
/** @typedef {{ width?: number, height?: number }} RequestedSize */
/** @typedef {{ normal: RequestedSize, maximized: boolean }} SizeSnapshot */
/** @typedef {{ w: number, h: number, rows: number, columns: number, titleY: number, titleEnd: number, lines: string[], glyphs: ReturnType<typeof frameGlyphs> }} PaintedBox */
/** @typedef {{ side: -1 | 0 | 1, edge: -1 | 0 | 1 }} ResizeAxes */
/**
 * @typedef {{ kind: "button", owner: import('./tui-renderer-identity.mjs').ButtonTarget } |
 *   { kind: "hint", owner: import('./tui-renderer-identity.mjs').ButtonTarget } |
 *   ({ kind: "drag", box: PaintedBox, edges: FrameEdges, screenX: number, screenY: number } & ResizeAxes & SizeSnapshot)} ResizeGesture
 */

/** Per-open sizing for a centered overlay. The host still owns placement,
 * capture and key decoding. Never infer a drag delta from local coordinates:
 * Pi retargets captured input against the bounds of the original press.
 * @param {CenteredPanelLayout} options
 * @param {ResizeToolkit} toolkit
 * @returns {CenteredResize}
 */
export function createCenteredResize(options, toolkit) {
  const { host } = options;
  const renderer = resolveTuiRenderer(host);
  const repaintFrame = () => requestOverlayRender(host, renderer, () => options.requestRender());
  const { resizeKey, truncateToWidth, sliceByColumn, stripTerminalSequences, visibleWidth } =
    toolkit;
  const hints = toolkit.hints(options.theme);
  /** @type {RequestedSize} */
  let normal = {};
  let maximized = false;
  const resizeClicks = options.backdrop?.resizeClicks ?? createResizeClicks();
  /** @type {SizeSnapshot | undefined} */
  let beforeEdit;
  /** @type {PaintedBox | undefined} */
  let painted;
  /** Last normal frame with the requests it satisfies. Keep its visible size
   * (including host clipping) separate from the saved restore size.
   * @type {(Pick<PaintedBox, "w" | "h" | "rows" | "columns" | "titleY"> & { normal: RequestedSize }) | undefined} */
  let lastNormal;
  /** @type {ResizeGesture | undefined} */
  let gesture;
  /** @type {ReturnType<typeof watchPanelCapture>} */
  let watch;
  let deliveringPress = false;
  const metrics = {
    width: visibleWidth,
    /** @param {string} text @param {number} columns */
    clip: (text, columns) => truncateToWidth(text, columns, "", false),
  };
  let fresh = false;
  /** @type {ResizeMouseHandled} */
  const handled = { handled: true, render: false }; // changed()/requestRender() own the repaint.
  /** @param {number} value */
  const extent = (value) => Math.max(1, Math.floor(value) - 2);
  /** @param {number} size @param {number} delta @param {number} min @param {number} available */
  function resized(size, delta, min, available) {
    const max = Math.max(size, extent(available));
    return Math.min(max, Math.max(Math.min(size, min), size + 2 * delta));
  }
  const width = () => dimension(normal.width, options.terminal().columns);
  const height = () => dimension(normal.height, options.terminal().rows, options.minHeight);
  const inlaid = () => options.borderLabels ?? borderLabelsEnabled();
  /** @param {number | undefined} value @param {number} available @param {number} min */
  function dimension(value, available, min = 1) {
    if (!Number.isFinite(available) || available < 1) return undefined;
    const max = extent(available);
    // An automatic frame can already reach a terminal edge on a narrow screen.
    // Preserve that still-fitting width/height when adjusting only the other axis.
    if (maximized || (value !== undefined && value > available)) return max;
    // Inset labels need more rows. Apply their live floor without overwriting
    // the saved border-label height, or turning automatic sizing into manual.
    return value === undefined ? undefined : Math.max(value, Math.min(min, max));
  }
  function changed() {
    fresh = false; // No new pointer targets until Pi paints the new geometry/controls.
    options.changed();
  }
  function toggleMaximized() {
    maximized = !maximized; // Automatic sizing is a valid restore target too.
    changed();
  }
  /** @param {boolean} undo */
  function leave(undo) {
    if (undo && beforeEdit) ({ normal, maximized } = beforeEdit);
    beforeEdit = undefined;
    changed();
  }
  const actions = { zoom: toggleMaximized, keep: () => leave(false), undo: () => leave(true) };
  /** @template {Pick<PaintedBox, "rows" | "columns" | "titleY">} Box
   * @param {Box | undefined} box @returns {box is Box} */
  function current(box) {
    const { rows, columns } = options.terminal();
    return (
      box !== undefined &&
      box.rows === rows &&
      box.columns === columns &&
      box.titleY === (inlaid() ? 0 : 1)
    );
  }
  /**
   * @param {number} w @param {number} h @param {number} dx @param {number} dy
   * @param {SizeSnapshot} [start]
   */
  function adjust(w, h, dx, dy, start = { normal, maximized }) {
    const { columns, rows } = options.terminal();
    const nextWidth = dx ? resized(w, dx, options.minWidth, columns) : w;
    const nextHeight = dy ? resized(h, dy, options.minHeight, rows) : h;
    if (nextWidth === w && nextHeight === h) {
      // Reaching a limit isn't a resize. Returning to the press restores the
      // original sizing modes, even if a corner overshoots a clamped edge.
      if (normal === start.normal && maximized === start.maximized) return;
      ({ normal, maximized } = start);
      changed();
      return;
    }
    // Preserve a requested dimension even if the terminal currently clips it.
    // A live content pane can leave an untouched axis automatic; other views
    // freeze the visible box to avoid reflow on an axis the user didn't drag.
    const keepAuto = options.independentAxes;
    /** @param {number} size @param {number} next @param {number} [requested] */
    const request = (size, next, requested) =>
      next !== size || start.maximized ? next : (requested ?? (keepAuto ? undefined : size));
    const next = {
      width: request(w, nextWidth, start.normal.width),
      height: request(h, nextHeight, start.normal.height),
    };
    if (!maximized && next.width === normal.width && next.height === normal.height) return;
    normal = next;
    maximized = false;
    changed();
  }
  /** After unzoom, step from the last visible (possibly clipped) size.
   * For repeated keys before paint, use the new size of each changed axis.
   * @param {"left" | "right" | "up" | "down"} key */
  function step(key) {
    const base = current(lastNormal) ? lastNormal : undefined;
    const w =
      !maximized && base && base.normal.width === normal.width ? base.w : (width() ?? base?.w);
    const h =
      !maximized && base && base.normal.height === normal.height ? base.h : (height() ?? base?.h);
    if (w === undefined || h === undefined) return;
    const dx = key === "right" ? 1 : key === "left" ? -1 : 0;
    const dy = key === "down" ? 1 : key === "up" ? -1 : 0;
    adjust(w, h, dx, dy);
  }
  function edges() {
    if (beforeEdit) {
      const { rows, columns } = options.terminal();
      return extent(columns) >= 30 && extent(rows) >= options.minHeight ? ALL_EDGES : undefined;
    }
    // Stop/resume may drop native capture outside input dispatch, without a
    // component blur. A repaint must not resurrect the old press or its strokes.
    if (watch && !deliveringPress && !watch.held()) cancelGesture(false);
    return gesture?.kind === "drag" && current(gesture.box) ? gesture.edges : undefined;
  }
  function cancelGesture(render = true) {
    const redraw = render && gesture?.kind === "drag" && (!watch || watch.current());
    gesture = undefined;
    watch?.dispose();
    watch = undefined;
    if (redraw) repaintFrame(); // Appearance only: don't retire valid body hits.
  }
  function reset() {
    resizeClicks.clear();
    cancelGesture();
    painted = undefined;
    fresh = false;
    if (beforeEdit) leave(true);
  }
  /** @param {PaintedBox | undefined} a @param {PaintedBox} b */
  const sameBox = (a, b) =>
    a &&
    a.w === b.w &&
    a.h === b.h &&
    a.rows === b.rows &&
    a.columns === b.columns &&
    a.titleY === b.titleY;
  /** @param {ResizeMouse} event */
  function pointerBox(event) {
    const box = painted;
    if (
      !fresh ||
      !current(box) ||
      (event.width !== undefined && event.width !== box.w) ||
      (event.height !== undefined && event.height !== box.h)
    )
      return;
    return box;
  }
  /** @param {number | undefined} x @param {number | undefined} y @param {PaintedBox} box */
  function hitsMaximize(x, y, { w, titleY }) {
    return !beforeEdit && y === titleY && x === w - PANEL_CLOSE_COLUMNS - 1;
  }
  /** Test the frame the user actually sees, not an entire rectangular band:
   * agents can have clickable footer labels, an input, or a scroll thumb. Do
   * not claim their cells, even when they occupy the outermost row/column.
   * @param {number} x @param {number} y @param {PaintedBox} box @returns {ResizeAxes | undefined}
   */
  function border(x, y, { w, h, lines, glyphs: g, titleEnd }) {
    if (x < 0 || x >= w || y < 0 || y >= h) return;
    const side = x === 0 ? -1 : x === w - 1 ? 1 : 0;
    const edge = y === 0 ? -1 : y === h - 1 ? 1 : 0;
    const line = lines[y];
    if ((!side && !edge) || line === undefined || (y === 0 && x >= 3 && x < titleEnd)) return;
    const cell = stripTerminalSequences(sliceByColumn(line, x, 1));
    const glyph =
      edge === 0
        ? side < 0
          ? g.left
          : g.right
        : (edge < 0 ? [g.tl, g.top, g.tr] : [g.bl, g.bottom, g.br])[side + 1];
    if (cell === glyph) return { side, edge };
  }
  /** Give Pi a distinct target for this press, just as it does when routing to
   * a child component. Only events actually delivered to *that capture* can
   * resize. Terminal focus-out drops the native target without blurring the
   * panel; an unmatched release delivered to the panel itself is harmless.
   * Pass no gesture for a repeat or a blank cell in resize mode. Even if Pi
   * never sends a click, no later selection's release goes to this target.
   * @param {ResizeMouse} event @param {ResizeGesture} [start]
   * @returns {ResizeMouseDispatchResult}
   */
  function capture(event, start) {
    const { x = 0, y = 0, screenX = x, screenY = y } = event;
    gesture = start;
    /** @type {ResizeMouseDispatchTarget["component"]} */
    const component = {
      render: () => [],
      invalidate() {},
      handleMouse(next) {
        if (!start || gesture !== start) return handled;
        if (watch && !watch.current()) {
          cancelGesture(false); // Old capture behind a replaced stable TUI reference.
          return handled;
        }
        if (
          next.ctrl ||
          next.alt ||
          next.shift ||
          (next.button !== "left" && !(next.type === "release" && next.button === "none"))
        ) {
          cancelGesture();
          return handled;
        }
        if (start.kind === "hint") {
          const same =
            next.x === x &&
            next.y === y &&
            pointerBox(next) &&
            sameButtonTarget(start.owner, paintedButtonTarget(options.host, next));
          if (same && next.type === "release") return handled; // Wait for Pi's click.
          cancelGesture();
          const run = same && next.type === "click" && hints.click(x, y, next.clickCount);
          if (run) {
            resizeClicks.record(next);
            run();
          }
          return handled;
        }
        if (next.type === "release") cancelGesture();
        if (start.kind === "button") {
          const box = pointerBox(next);
          if (!box || !hitsMaximize(next.x, next.y, box) || next.type === "press") cancelGesture();
          else if (
            next.type === "release" &&
            sameButtonTarget(start.owner, paintedButtonTarget(options.host, next))
          ) {
            resizeClicks.record(next);
            toggleMaximized();
          }
        } else if (next.type === "drag" || next.type === "release") {
          if (!current(start.box) || !isInteger(next.screenX) || !isInteger(next.screenY))
            cancelGesture();
          else {
            const dx = (next.screenX - start.screenX) * start.side,
              dy = (next.screenY - start.screenY) * start.edge;
            adjust(start.box.w, start.box.h, dx, dy, start);
          }
        } else cancelGesture();
        return handled;
      },
    };
    if (start?.kind === "drag") {
      watch = watchPanelCapture(options.host, component, cancelGesture);
      deliveringPress = true; // Pi sets native capture after our press handler returns.
      try {
        repaintFrame(); // Show the grabbed edge even at a size limit.
      } finally {
        deliveringPress = false;
      }
    }
    return {
      ...handled,
      capture: true,
      target: {
        component,
        originX: screenX - x,
        originY: screenY - y,
        width: event.width ?? painted?.w ?? 1,
        height: event.height ?? painted?.h ?? 1,
      },
    };
  }
  return {
    get width() {
      return width();
    },
    get height() {
      return height();
    },
    get modal() {
      return beforeEdit !== undefined;
    },
    get edges() {
      return edges();
    },
    titleWidth: centeredPanelTitleWidth,
    reset,
    paint(lines, w, titleColumns = 0) {
      const { rows, columns } = options.terminal();
      const h = lines.length,
        borderLabels = inlaid(),
        titleY = borderLabels ? 0 : 1;
      const originalTitle = lines[titleY];
      // Only a complete frame can advertise a target. Narrow/short fallback
      // notices, dry layouts and hidden components must not gain controls.
      if (
        !Number.isInteger(w) ||
        w < 30 ||
        extent(columns) < 30 ||
        !Number.isInteger(columns) ||
        w > columns ||
        !Number.isInteger(rows) ||
        extent(rows) < options.minHeight ||
        h > rows ||
        h < titleY + 2 ||
        originalTitle === undefined
      ) {
        reset();
        return lines;
      }
      const out = [...lines];
      if (gesture?.kind === "drag" && !current(gesture.box)) cancelGesture();
      const active = edges();
      // Both inlaid title forms start at column 3. Even a literal rule in a
      // task/model name is text, not a resize handle. Leave the actual tail free.
      const titleEnd = titleY === 0 ? 3 + Math.min(titleColumns, centeredPanelTitleWidth(w)) : 0;
      const box = {
        w,
        h,
        rows,
        columns,
        titleY,
        titleEnd,
        lines: out,
        glyphs: frameGlyphs(active),
      };
      if (gesture && gesture.kind !== "drag" && !sameBox(painted, box)) cancelGesture();
      // A live, still-automatic frame can reflow while the mouse is held. Base
      // the first delta on the latest paint so the untouched axis doesn't jump.
      if (gesture?.kind === "drag" && normal === gesture.normal && maximized === gesture.maximized)
        gesture.box = box;
      painted = box;
      if (!maximized) lastNormal = { w, h, rows, columns, titleY, normal };
      fresh = true;
      if (beforeEdit) {
        const { theme } = options;
        const label = hints.label(
          panelLabelWidth(w, "top", false, borderLabels),
          panelLabelColumn(borderLabels),
          titleY,
          actions,
        );
        out[titleY] = borderLabels
          ? panelInlay(theme, w, label, "top", metrics, { edges: active })
          : panelInsetLabelRows(theme, w, label, "top", metrics, { edges: active })[titleY];
      } else {
        // Reserve only the two cells for maximize; leave the existing close tail intact.
        const tail = w - PANEL_CLOSE_COLUMNS;
        out[titleY] =
          truncateToWidth(originalTitle, tail - MAXIMIZE_COLUMNS, "", true) +
          (maximized ? " ▣" : " □") +
          sliceByColumn(originalTitle, tail, PANEL_CLOSE_COLUMNS);
      }
      return out;
    },
    input(data) {
      resizeClicks.clear();
      const key = resizeKey(data, !!beforeEdit);
      if (!beforeEdit) {
        if (key !== "f2" || !current(painted)) return false;
        cancelGesture();
        beforeEdit = { normal, maximized };
        changed();
        return true;
      }
      cancelGesture();
      if (key === "undo" || key === "f2") actions.undo();
      else if (key === "keep") actions.keep();
      else if (key && current(painted)) {
        if (key === "zoom") actions.zoom();
        else step(key);
      }
      return true;
    },
    mouse(event, allowBorder = true) {
      const { type, button, x, y, screenX, screenY } = event;
      if (type !== "press") {
        if (!beforeEdit || type === "release" || type === "drag") return;
        if (type === "wheel") cancelGesture();
        return handled;
      }
      cancelGesture();
      if (resizeClicks.repeats(event)) return capture(event);
      const box = pointerBox(event);
      if (
        !box ||
        button !== "left" ||
        event.ctrl ||
        event.alt ||
        event.shift ||
        !isInteger(x) ||
        !isInteger(y)
      )
        return beforeEdit ? capture(event) : undefined;
      if (beforeEdit) {
        const owner = hints.press(x, y) && paintedButtonTarget(options.host, event);
        return capture(event, owner ? { kind: "hint", owner } : undefined);
      }
      if (!isInteger(screenX) || !isInteger(screenY)) return;
      if (hitsMaximize(x, y, box)) {
        const owner = paintedButtonTarget(options.host, event);
        return owner ? capture(event, { kind: "button", owner }) : handled;
      }
      const axes = allowBorder && border(x, y, box);
      if (!axes) return;
      const edges = {
        left: axes.side < 0,
        right: axes.side > 0,
        top: axes.edge < 0,
        bottom: axes.edge > 0,
      };
      return capture(event, {
        kind: "drag",
        box,
        screenX,
        screenY,
        ...axes,
        normal,
        maximized,
        edges,
      });
    },
  };
}
