import {
  createBackdropDismiss,
  createCenteredPanel,
  createPanelCloseControl,
  createPanelTextSelection,
  movingKey,
  onPanelAppearanceChange,
  panelChrome,
  type CenteredResize,
  type ResizeMouse,
} from "../../joinery/controls.ts";
import {
  decodeKittyPrintable,
  getKeybindings,
  Input,
  matchesKey,
  truncateToWidth,
  visibleWidth,
  type OverlayHandle,
} from "@earendil-works/pi-tui";
import type { RunIdentity } from "../../hearth/core/index.ts";
import { USER_STEER_MAX_UNITS, type HearthRunView } from "../../hearth/index.ts";
import { type Theme, type TranscriptFrame, type TranscriptRows } from "./format.ts";
import {
  DETAIL_INSET,
  MIN_VIEWPORT,
  detailBounds,
  detailChromeHits,
  draftHits,
  layoutDetailDock,
  overlayDetailMenu,
  renderDetailFrame,
  type ChromeHit,
  type DetailBands,
  type DetailScroll,
} from "./agent-detail-layout.ts";
import { plainText, wrapPlainText as wrapText } from "./text.ts";
import { detailMenuFits, renderDetailActionsMenu } from "./detail-actions-menu.ts";
import {
  renderComposeFooter,
  renderDetailFooter,
  renderDetailComposeHeading,
  type DetailFooterAction,
  type DetailFooterFrame,
  type EscapeLayer,
} from "./agent-detail-controls.ts";
import {
  renderDetailTitle,
  renderDetailInfo,
  renderRetainedRunResult,
  type DetailEntry,
  type DetailInput,
  type DetailLive,
  type RetainedRunResult,
} from "./agent-detail-fields.ts";

export type { DetailInput, DetailLive };

const CONFIRM_LIFETIME_MS = 10_000;
const STEER_NOTICE_MS = 5_000;
type StopTarget = RunIdentity;
interface PaintDimensions {
  columns: number;
  rows: number;
  width: number;
}
interface StopConfirmation {
  target: StopTarget;
  expiresAt: number;
  dimensions: PaintDimensions;
}
interface PaintEvidence {
  readonly dimensions: PaintDimensions;
  readonly canSubmit: boolean;
  chrome?: ChromeHit[];
  menu?: StopTarget;
  compose?: { target: StopTarget; action?: DetailFooterFrame["messageAction"] };
  stop?: { target: StopTarget; action: DetailFooterAction };
}
type DetailPointerHit = {
  dimensions: PaintDimensions;
  action:
    | ChromeHit
    | {
        kind: "message" | "stop" | "confirm";
        y: number;
        from: number;
        to: number;
        target: StopTarget;
      };
};
type DetailAction = DetailPointerHit["action"];
interface DetailPress {
  event: PaneMouseEvent;
  hit: DetailPointerHit;
  state: "held" | "released" | "cancelled";
}
interface TranscriptRead {
  target: StopTarget;
  source: TranscriptRows;
  width: number;
  anchor: unknown;
}
interface RetainedResultRead {
  target: RunIdentity;
  result: RetainedRunResult | undefined;
  layout?: { width: number; rows: string[] };
}
/** An unsent user message, bound to the Run it was started for. */
export interface DetailDraft {
  target: StopTarget;
  text: string;
}
interface Compose {
  target: StopTarget;
  input: Input;
  empty: boolean;
  paste: string | undefined;
  /** A lost marker (opening or closing) must not hide the draft controls forever. */
  pasteDeadline: number;
  /** A late marker can still complete after a click releases its held keys. */
  pastePrefix: string;
  heldKeys: string[];
}
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
/** Measure silence between chunks, not the duration of a slow paste. */
const PASTE_SETTLE_MS = 500;
const PASTE_BUFFER_UNITS = 4 * 16_384;
/** The opening marker can itself arrive across several input events. */
const pendingPaste = (compose: Compose): boolean =>
  compose.heldKeys.length > 0 || compose.paste !== undefined;
const pasting = (compose: Compose): boolean =>
  pendingPaste(compose) && performance.now() <= compose.pasteDeadline;
const submitKey = (data: string): boolean =>
  matchesKey(data, "enter") || data === "\n" || getKeybindings().matches(data, "tui.input.submit");
/** Trimmed drafts beyond the admitted steer size cannot be sent. */
const overLimit = (compose: Compose): boolean =>
  compose.input.getValue().trim().length > USER_STEER_MAX_UNITS;
/** Match Input's single-line paste behavior, but never retain terminal controls.
 * The shared sanitizer preserves script/emoji joiners, selectors and graphemes. */
const composeText = (text: string): string =>
  plainText(text.replace(/\t/g, "    ")).replace(/\n+/g, " ");
const sameRun = (target: StopTarget, view: StopTarget | undefined): boolean =>
  !!view &&
  view.agent_id === target.agent_id &&
  view.owner_id === target.owner_id &&
  view.generation === target.generation &&
  view.run_id === target.run_id;
const sameAction = (a: DetailAction, b: DetailAction): boolean =>
  a.kind === b.kind &&
  (!("layer" in a) || ("layer" in b && a.layer === b.layer)) &&
  (!("target" in a) || ("target" in b && sameRun(a.target, b.target))) &&
  (!("agent_id" in a) || ("agent_id" in b && a.agent_id === b.agent_id));
const sameCell = (a: PaneMouseEvent, b: PaneMouseEvent): boolean =>
  a.x === b.x && a.y === b.y && a.screenX === b.screenX && a.screenY === b.screenY;
/** Messages only reach live execution: a queued, stopping or settled Run has no
 * open input path, and this control never starts a continuation. */
const steerable = (view: HearthRunView): boolean =>
  view.status === "running" && !view.execution_exited && !view.stop_reason;
const sameStop = (target: StopTarget, view: HearthRunView | undefined, selected: string): boolean =>
  selected === target.agent_id && !!view && sameRun(target, view) && stoppable(view);
/** Unlike a message, Stop can also cancel a queued Run before execution starts. */
const stoppable = (view: HearthRunView): boolean =>
  (view.status === "queued" || view.status === "running") &&
  !view.execution_exited &&
  !view.stop_reason;
const DOCKED_HEIGHT_PCT = 70;
export const FLOATING_PANE_HEIGHT_PCT = 84;
export const FLOATING_PANE_MIN_WIDTH = 40;

export interface PaneTui {
  readonly terminal: { readonly columns: number; readonly rows: number };
  requestRender(): void;
}
/** The pointer event as the pane reads it; a structural subset of pi-tui's. */
export interface PaneMouseEvent extends ResizeMouse {
  wheelDelta?: number;
}
export interface DetailPaneOptions {
  tui: PaneTui;
  theme: Theme;
  /** Presentation snapshot for a frame. It may lag the Owner. */
  snapshot: () => DetailEntry[];
  /** Supply an uncached read for action-time checks if snapshot can be stale. */
  freshSnapshot?: () => DetailEntry[];
  /** Cheap data invalidation hint, independent of animation and elapsed time. */
  revision?: () => unknown;
  visible?: () => boolean;
  invalidate?: () => void;
  /** One Agent's transcript rows, created once per Agent and reused; undefined
   * when its child session has not started and there is nothing to render. */
  transcript: (agent_id: string) => TranscriptRows | undefined;
  /** Non-consuming first-page read for the exact settled Run shown on Info. */
  readRetainedResult?: (target: RunIdentity) => RetainedRunResult | undefined;
  initial: string;
  done: () => void;
  /** The Agent on screen changed. Lets a caller that reopens the pane -- after
   * yielding to a permission dialog -- come back to what was being watched. */
  onSelect?: (agent_id: string) => void;
  /** Request stop through the host's Owner. Bound to the painted Run,
   * not whichever task this Agent might be running when a later callback fires. */
  onStop?: (run_id: string) => void;
  /** Submit one user message to the Run the draft was started for. Returns
   * whether the draft is spent; a refused message stays in the input. */
  onSteer?: (run_id: string, message: string) => boolean;
  /** Match the host's public tools-expand binding. The transcript is a string
   * projection, so this toggles all settled cards, like T, not a hovered card. */
  expandToolsKey?: (data: string) => boolean;
  /** An unsent draft to restore; ignored unless its Run is still the one shown. */
  draft?: DetailDraft;
  /** Text to retain across a dialog, or undefined to clear the host's saved draft. */
  onDraft?: (draft: DetailDraft | undefined) => void;
  /**
   * Draw a border. Set when the pane floats as a centred overlay, where nothing
   * brackets it; docked it sits between the agents widget and Pi's footer, which
   * already bound it, so a frame would cost columns for nothing.
   */
  frame?: boolean;
  /** Only the coordinator's fullscreen centered mount enables resizing. */
  centeredResize?: boolean;
}

/**
 * The detail pane: one agent at a time, ←/→ between them, ↑/↓ through the
 * body. Esc unwinds one layer at a time: the menu, an armed Stop, a draft, the
 * Info page, and only then closes the pane. In regular mode it docks through
 * `ui.custom`'s NON-overlay path — Pi's regular-mode renderer composites
 * overlays into the buffer that backs scrollback, so an overlay would bake this
 * pane's rows into terminal history. In fullscreen it floats (`frame`) on the
 * renderer itself; see the panel coordinator.
 */
export class DetailPane {
  private scrollOffset = 0;
  /** Follow the live tail, as the main conversation does, until the reader
   * scrolls away from the end; reaching the end again resumes following. */
  private followTail = true;
  private selected: string;
  private closed = false;
  /** Body height as last painted. Keys scroll what is on screen, so they read
   * this instead of rendering a second copy of a transcript that can run long. */
  private painted = 0;
  /** Width of the last framed paint; the close control's hit area follows it. */
  private paintedWidth = 0;
  private paintedHeight = 0;
  private inlineComposePainted = false;
  /** Visible tab cells remain protected even when the menu retires their actions. */
  private paintedFooterTabs: DetailFooterFrame["tabs"];
  private layout = panelChrome.layout();
  private readonly unwatchBorderLabels: () => void;
  private bands: DetailBands | undefined;
  private readonly wrapped = new Map<string, { width: number; rows: string[] }>();
  private transcriptRead: TranscriptRead | undefined;
  private pendingToolAnchor: TranscriptRead | undefined;
  private info = false;
  private retainedResult: RetainedResultRead | undefined;
  private transcriptPosition: { offset: number; follow: boolean } | undefined;
  private toolsExpanded = false;
  /** Null means the press missed every action; undefined permits click-only hosts. */
  private pointerPress: DetailPress | null | undefined;
  private firstClick: DetailAction | undefined;
  private clickedCell: PaneMouseEvent | undefined;
  private paint: PaintEvidence | undefined;
  private actionsMenu:
    { target: StopTarget; dimensions: PaintDimensions; selected: 0 | 1 } | undefined;
  private menuDismissPress = false;
  /** Admission only: the UI has no delivery acknowledgement to correlate. */
  private recentSteer: { target: StopTarget; expiresAt: number } | undefined;
  private confirmation: StopConfirmation | undefined;
  /** Message mode. Separate from Stop intent: it has no side effect until Enter
   * and survives repaints, scrolling and permission hiding. */
  private compose: Compose | undefined;
  /** A paste whose draft ended before it did. The rest of it is not keys. */
  private strayPaste: { seen: string; deadline: number } | undefined;
  /** A prompt can expire, or a submission finish, before Pi paints what's below it. */
  private shownPrompt: "menu" | "confirmation" | "draft" | undefined;
  private frame = 0;
  private animating = false;
  private renderedRevision: unknown;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly backdrop = createBackdropDismiss();
  private overlay: OverlayHandle | undefined;
  private unwatchBackdrop: (() => void) | undefined;
  private readonly closeHover: ReturnType<typeof createPanelCloseControl>;
  private readonly textSelection: ReturnType<typeof createPanelTextSelection>;
  readonly resize: CenteredResize | undefined;

  constructor(private readonly options: DetailPaneOptions) {
    this.textSelection = createPanelTextSelection({ host: options.tui, component: this });
    this.selected = options.initial;
    this.layout = panelChrome.layout({ framed: !!options.frame });
    const draft = options.draft;
    if (draft) {
      const view = options.snapshot().find((entry) => entry.agent_id === this.selected)?.input.view;
      if (options.onSteer && draft.target.agent_id === this.selected && sameRun(draft.target, view))
        this.beginCompose(draft.target, draft.text);
      else options.onDraft?.(undefined);
    }
    this.closeHover = createPanelCloseControl({
      host: options.tui,
      requestRender: () => options.tui.requestRender(),
    });
    if (options.frame && options.centeredResize) {
      this.resize = createCenteredPanel({
        backdrop: this.backdrop,
        terminal: () => options.tui.terminal,
        host: options.tui,
        theme: options.theme,
        requestRender: () => options.tui.requestRender(),
        minWidth: FLOATING_PANE_MIN_WIDTH,
        independentAxes: true, // Widening a short live transcript must not cap its later growth.
        get minHeight() {
          // Keep the current chrome, three reading rows, and the pinned status;
          // a border-labeled pane needs four fewer rows than an inset one.
          return panelChrome.layout({ framed: true }).rows + MIN_VIEWPORT + 1;
        },
        changed: () => {
          this.resetPointerPaint(false);
          this.resetStopInteraction();
          this.painted = 0;
          this.paintedHeight = 0;
          options.tui.requestRender();
        },
      });
    }
    this.unwatchBorderLabels = onPanelAppearanceChange(() => {
      if (this.closed) return;
      this.layout = panelChrome.layout({ framed: !!options.frame });
      this.resetCloseHover(false);
      this.resetStopInteraction();
      this.painted = 0;
      this.paintedHeight = 0;
      options.tui.requestRender();
    });
    this.timer = setInterval(() => {
      if (this.closed) return;
      if (this.options.visible?.() === false) {
        this.cancelPointerPress();
        this.clearHiddenPaint();
        return;
      }
      const staleStop = this.staleStopPaint();
      const revision = this.options.revision?.();
      if (
        !staleStop &&
        !this.animating &&
        revision !== undefined &&
        revision === this.renderedRevision
      )
        return;
      this.frame++;
      this.options.tui.requestRender();
    }, 120);
  }

  /**
   * If the selected Agent disappears from the roster, adopt the fallback so
   * navigation and the host's selection follow what the body shows.
   */
  private current(): { entries: DetailEntry[]; index: number } {
    const entries = this.options.snapshot();
    const index = entries.findIndex((entry) => entry.agent_id === this.selected);
    if (index === -1 && entries[0]) this.adopt(entries[0].agent_id);
    return { entries, index: index === -1 ? 0 : index };
  }
  /** Move the selection, resetting everything that described the old one. */
  private adopt(agent_id: string): void {
    this.cancelPointerPress();
    this.paint = undefined;
    this.textSelection.reset();
    this.selected = agent_id;
    this.scrollOffset = 0;
    this.followTail = true;
    this.painted = 0;
    this.info = false;
    this.retainedResult = undefined;
    this.replacePrompt();
    this.transcriptPosition = undefined;
    this.recentSteer = undefined;
    this.transcriptRead = undefined;
    this.pendingToolAnchor = undefined;
    this.endCompose();
    this.options.onSelect?.(agent_id);
  }
  private select(entries: { agent_id: string }[], index: number): void {
    const next = entries[(index + entries.length) % entries.length];
    if (!next || next.agent_id === this.selected) return;
    this.adopt(next.agent_id);
  }

  /** Commands and clicks bypass the presentation cache, even in the same frame. */
  private freshEntries(): DetailEntry[] {
    return (this.options.freshSnapshot ?? this.options.snapshot)();
  }

  /** A roster click selects an Agent; clicking the selected row again closes
   * the pane outright. */
  activate(agent_id: string): void {
    if (this.closed) return;
    if (!this.freshEntries().some((entry) => entry.agent_id === agent_id)) return;
    if (agent_id === this.selected) {
      this.closed = true;
      this.resetCloseHover();
      this.resetStopInteraction();
      this.endCompose();
      this.options.done();
      return;
    }
    this.adopt(agent_id);
    this.options.tui.requestRender();
  }

  isOpen(): boolean {
    return !this.closed;
  }

  get focused(): boolean {
    return this.backdrop.focused;
  }
  set focused(value: boolean) {
    if (!value && this.backdrop.focused) {
      this.closeHover.cancel();
      this.cancelPointerPress();
      this.resize?.reset();
    }
    this.backdrop.focused = value;
  }

  attachBackdrop(handle: OverlayHandle): void {
    if (this.closed || !this.options.frame || this.unwatchBackdrop) return;
    this.overlay = handle;
    this.unwatchBackdrop = this.backdrop.attach(this.options.tui, handle, () => this.dismiss());
  }

  detachBackdrop(): void {
    this.cancelPointerPress();
    this.overlay = undefined;
    const unwatch = this.unwatchBackdrop;
    this.unwatchBackdrop = undefined;
    unwatch?.();
  }

  /** Close glyph and backdrop both dismiss the whole pane, discarding any draft. */
  private dismiss(): void {
    if (this.closed || this.options.visible?.() === false) return;
    this.closed = true;
    this.resetStopInteraction();
    this.endCompose();
    this.resetCloseHover();
    this.options.done();
  }

  /** Retire intent without consuming a prompt that may still be on screen. */
  resetStopInteraction(): void {
    if (this.paint) {
      this.paint.stop = undefined;
      this.paint.compose = undefined;
    }
    this.confirmation = undefined;
  }

  /** Retiring menu actions on scroll or resize leaves the painted prompt for Esc. */
  private retireMenu(): void {
    this.actionsMenu = undefined;
    if (this.paint) {
      this.paint.menu = undefined;
      this.paint.chrome = undefined;
    }
  }

  /** Opening another layer gives it Esc immediately, even before its first paint. */
  private replacePrompt(): void {
    this.shownPrompt = undefined;
    this.retireMenu();
    this.resetStopInteraction();
  }

  private clearHiddenPaint(): void {
    this.paint = undefined;
    this.replacePrompt();
  }

  /** Permission yield can hide the mounted pane without disposing it. */
  resetCloseHover(render = true): void {
    this.resize?.reset();
    this.resetPointerPaint(render);
  }

  private resetPointerPaint(render: boolean): void {
    this.cancelPointerPress();
    this.paint = this.paint?.stop
      ? { dimensions: this.paint.dimensions, canSubmit: false, stop: this.paint.stop }
      : undefined;
    this.textSelection.reset();
    this.actionsMenu = undefined;
    this.menuDismissPress = false;
    this.paintedWidth = 0;
    this.inlineComposePainted = false;
    this.paintedFooterTabs = undefined;
    this.closeHover.reset(render);
  }

  /** Timers request repaint without consuming the still-visible confirmation:
   * its first Esc must cancel, even if the render request has not been serviced. */
  private staleStopPaint(width?: number): boolean {
    const painted =
      (this.paint?.stop || this.paint?.compose || this.paint?.chrome
        ? this.paint.dimensions
        : undefined) ?? this.confirmation?.dimensions;
    return !!(
      (this.confirmation && performance.now() >= this.confirmation.expiresAt) ||
      (painted && this.geometryChanged(painted, width))
    );
  }

  /** Actions and rendering retire expired intent/stale geometry immediately.
   * A delayed repaint cannot extend the confirmation's ten-second lifetime. */
  private retireStopPaint(width?: number): void {
    const stale = this.staleStopPaint(width);
    if (this.paint?.chrome && this.geometryChanged(this.paint.dimensions, width))
      this.paint.chrome = undefined;
    if (this.actionsMenu && this.geometryChanged(this.actionsMenu.dimensions, width))
      this.retireMenu();
    if (!stale) return;
    this.resetStopInteraction();
    this.options.tui.requestRender();
  }

  private geometryChanged(paint: PaintDimensions, width?: number): boolean {
    const terminal = this.options.tui.terminal;
    return (
      paint.columns !== terminal.columns ||
      paint.rows !== terminal.rows ||
      (width !== undefined && paint.width !== width)
    );
  }

  /** Actions get fresh authority; rendering reuses its one captured snapshot. */
  private validStop(paint: PaintEvidence, stop: NonNullable<PaintEvidence["stop"]>): boolean {
    const entry = this.freshEntries().find((entry) => entry.agent_id === stop.target.agent_id);
    // The fresh host read can itself hide, resize or repaint this pane.
    return (
      sameStop(stop.target, entry?.input.view, this.selected) &&
      this.options.visible?.() !== false &&
      !this.geometryChanged(paint.dimensions) &&
      this.paint === paint &&
      paint.stop === stop &&
      !this.closed
    );
  }

  private requestStop(): void {
    const paint = this.paint,
      stop = paint?.stop;
    if (
      !paint ||
      !stop ||
      stop.action.kind !== "stop" ||
      !this.options.onStop ||
      !this.validStop(paint, stop)
    ) {
      this.resetStopInteraction();
      return;
    }
    this.replacePrompt();
    this.confirmation = {
      target: stop.target,
      dimensions: paint.dimensions,
      expiresAt: performance.now() + CONFIRM_LIFETIME_MS,
    };
    this.options.tui.requestRender();
  }

  private confirmStop(): void {
    const confirmation = this.confirmation,
      paint = this.paint,
      stop = paint?.stop;
    if (
      !confirmation ||
      !paint ||
      !stop ||
      stop.action.kind !== "confirm" ||
      stop.target !== confirmation.target ||
      !this.options.onStop
    )
      return;
    const valid = this.validStop(paint, stop) && performance.now() < confirmation.expiresAt;
    if (this.confirmation !== confirmation) return;
    // Consume intent even if the host throws, but Esc still says cancel until repaint.
    this.resetStopInteraction();
    if (valid) this.options.onStop(confirmation.target.run_id);
    this.options.tui.requestRender();
  }

  private beginCompose(target: StopTarget, text = ""): void {
    this.replacePrompt();
    this.recentSteer = undefined;
    const input = new Input({
      prompt: this.options.theme.fg("dim", "› "),
      placeholder: "message this Agent",
      placeholderStyle: (text) => this.options.theme.fg("dim", text),
    });
    // The pane holds focus, so its input owns the hardware cursor (and the IME).
    input.focused = true;
    const safe = composeText(text);
    // Restored drafts must be ready to append to, regardless of keybindings.
    if (safe) input.handleInput(PASTE_START + safe + PASTE_END);
    input.onSubmit = () => this.submitCompose();
    input.onEscape = () => this.escape();
    this.compose = {
      target,
      input,
      empty: false,
      paste: undefined,
      pasteDeadline: 0,
      pastePrefix: "",
      heldKeys: [],
    };
    if (safe !== text) this.options.onDraft?.(safe ? { target, text: safe } : undefined);
  }

  /** The user discarded or spent the draft. Disposal alone keeps it with the host. */
  private endCompose(): void {
    const compose = this.compose;
    if (!compose) return;
    const { paste, pastePrefix } = compose;
    if (paste !== undefined)
      this.strayPaste = { seen: PASTE_START + paste, deadline: compose.pasteDeadline };
    else if (pastePrefix)
      this.strayPaste = { seen: pastePrefix, deadline: performance.now() + PASTE_SETTLE_MS };
    this.compose = undefined;
    this.options.onDraft?.(undefined);
  }

  /** Drop what still arrives of a stray paste. Returns the input after its end. */
  private afterStrayPaste(data: string): string {
    const stray = this.strayPaste;
    if (!stray) return data;
    this.strayPaste = undefined;
    const seen = stray.seen + data;
    const started = seen.startsWith(PASTE_START);
    const end = started ? seen.indexOf(PASTE_END) : -1;
    if (end >= 0) return seen.slice(end + PASTE_END.length);
    const now = performance.now();
    if (now > stray.deadline || (!started && !PASTE_START.startsWith(seen))) return data;
    this.strayPaste = {
      deadline: now + PASTE_SETTLE_MS,
      seen: started ? PASTE_START + seen.slice(PASTE_START.length).slice(-PASTE_END.length) : seen,
    };
    return "";
  }

  /** A click on `Enter send`: never a message that is still arriving. */
  private clickSend(): void {
    const compose = this.compose;
    if (!compose || pasting(compose)) return;
    if (pendingPaste(compose)) this.flushPaste(compose);
    if (this.compose === compose) this.submitCompose();
  }

  /** Fresh authority, as for Stop: the draft only ever reaches its original Run. */
  private canSteerDraft(): boolean {
    const compose = this.compose;
    if (!compose || this.selected !== compose.target.agent_id) return false;
    const entry = this.freshEntries().find((entry) => entry.agent_id === compose.target.agent_id);
    const view = entry?.input.view;
    return !!view && sameRun(compose.target, view) && steerable(view);
  }

  private submitCompose(): void {
    const compose = this.compose;
    if (!compose || !this.options.onSteer) return;
    const message = compose.input.getValue().trim();
    if (!message) {
      compose.empty = true;
      this.options.tui.requestRender();
      return;
    }
    // The footer already says so while typing; Enter never sends a draft that
    // core would reject, and the text stays for the user to shorten.
    if (message.length > USER_STEER_MAX_UNITS) {
      this.options.tui.requestRender();
      return;
    }
    const paint = this.paint;
    if (
      !paint?.canSubmit ||
      !this.bounds(this.painted).fits ||
      !this.canSteerDraft() ||
      this.options.visible?.() === false ||
      this.geometryChanged(paint.dimensions) ||
      this.paint !== paint ||
      this.closed ||
      this.confirmation ||
      this.compose !== compose ||
      pendingPaste(compose) ||
      compose.input.getValue().trim() !== message
    ) {
      this.options.tui.requestRender();
      return;
    }
    this.recentSteer = undefined;
    if (this.options.onSteer(compose.target.run_id, message) && this.compose === compose) {
      this.recentSteer = {
        target: compose.target,
        expiresAt: performance.now() + STEER_NOTICE_MS,
      };
      this.endCompose();
      this.followTail = true;
    }
    this.options.tui.requestRender();
  }

  private requestCompose(expected?: StopTarget): void {
    const paint = this.paint,
      compose = paint?.compose;
    if (
      !paint ||
      !compose ||
      !this.options.onSteer ||
      this.confirmation ||
      (expected && !sameRun(expected, compose.target))
    )
      return;
    const { target } = compose;
    const entry = this.freshEntries().find((entry) => entry.agent_id === target.agent_id);
    const view = entry?.input.view;
    // A host read can synchronously repaint, hide, or replace this pane. Never
    // open a draft using evidence that the read itself retired or superseded.
    if (
      this.options.visible?.() === false ||
      this.geometryChanged(paint.dimensions) ||
      this.closed ||
      this.paint !== paint ||
      paint.compose !== compose
    )
      return;
    if (this.selected !== target.agent_id || !view || !sameRun(target, view) || !steerable(view)) {
      this.resetStopInteraction();
      return;
    }
    this.beginCompose(target);
    this.options.tui.requestRender();
  }

  /** Paste is sanitized before SDK insertion. Keyboard edits (including Kitty
   * printable decoding, undo and yank) are sanitized before preview/host storage. */
  private editCompose(compose: Compose, data: string, paste = false): void {
    const before = compose.input.getValue();
    compose.input.handleInput(paste ? PASTE_START + composeText(data) + PASTE_END : data);
    const raw = compose.input.getValue(),
      text = composeText(raw);
    if (raw !== text) compose.input.setValue(text);
    if (this.compose === compose && text !== before) {
      compose.empty = false;
      this.options.onDraft?.(text ? { target: compose.target, text } : undefined);
    }
    this.options.tui.requestRender();
  }

  /** A lost end leaves pasted text; a lost start leaves individual keys. */
  private flushPaste(compose: Compose, requirePaint = true): void {
    const before = compose.input.getValue();
    const { paste, heldKeys } = compose;
    compose.paste = undefined;
    compose.heldKeys = [];
    if (paste) this.editCompose(compose, paste, true);
    for (const key of heldKeys) {
      if (this.compose !== compose) return;
      this.editCompose(compose, key);
    }
    // A Send that reveals buffered text cannot also accept it.
    if (requirePaint && this.paint && (paste !== undefined || before !== compose.input.getValue()))
      this.paint = { ...this.paint, canSubmit: false };
  }

  /** Message mode owns the keyboard except for body scrolling. */
  private composeInput(data: string): boolean {
    const compose = this.compose;
    if (!compose) return false;
    // Esc, Enter and navigation keys in a paste are data, even if the paste
    // is too large to hold for a single edit.
    if (compose.paste !== undefined) {
      const buffered = compose.paste + data;
      const end = buffered.indexOf(PASTE_END);
      if (end < 0) {
        // A terminal or multiplexer that drops the terminator must not keep
        // the keyboard: a late chunk is ordinary input again, after what was
        // buffered is inserted as the paste it began as.
        const now = performance.now();
        if (now > compose.pasteDeadline) {
          this.flushPaste(compose);
          if (this.compose === compose) this.handleInput(data);
          return true;
        }
        compose.pasteDeadline = now + PASTE_SETTLE_MS;
        if (buffered.length > PASTE_BUFFER_UNITS) {
          // Flush text, not paste mode. Keep a possible split end marker out
          // of the draft; even an empty suffix still owns the next chunk.
          const esc = buffered.lastIndexOf("\x1b");
          const split =
            esc >= 0 && PASTE_END.startsWith(buffered.slice(esc)) ? esc : buffered.length;
          compose.paste = buffered.slice(split);
          this.editCompose(compose, buffered.slice(0, split), true);
          return true;
        }
        compose.paste = buffered;
        return true;
      }
      compose.paste = undefined;
      this.editCompose(compose, buffered.slice(0, end), true);
      const remaining = buffered.slice(end + PASTE_END.length);
      if (remaining) this.handleInput(remaining);
      return true;
    }
    const start = data.indexOf(PASTE_START);
    if (start >= 0) {
      if (start) this.composeInput(data.slice(0, start));
      if (this.compose !== compose) return true;
      compose.paste = "";
      compose.pasteDeadline = performance.now() + PASTE_SETTLE_MS;
      return this.composeInput(data.slice(start + PASTE_START.length));
    }
    // The host frames standalone Escape as cancel, not a partial paste marker.
    // Longer start-marker prefixes can safely span input calls.
    for (let length = PASTE_START.length - 1; length >= 2; length--) {
      if (!data.endsWith(PASTE_START.slice(0, length))) continue;
      const before = data.slice(0, -length);
      if (before) this.composeInput(before);
      if (this.compose === compose) {
        compose.pastePrefix = data.slice(-length);
        compose.heldKeys = [compose.pastePrefix];
        compose.pasteDeadline = performance.now() + PASTE_SETTLE_MS;
      }
      return true;
    }
    if (matchesKey(data, "escape")) {
      this.escape();
      return true;
    }
    if (
      (["up", "down", "pageUp", "pageDown"] as const).some((key) => matchesKey(data, key)) &&
      this.painted !== 0
    )
      return false;
    const printable = decodeKittyPrintable(data);
    if (printable !== undefined && composeText(printable) !== printable)
      this.editCompose(compose, printable, true);
    else if (!/\p{Cc}/u.test(data) && composeText(data) !== data)
      this.editCompose(compose, data, true);
    else this.editCompose(compose, data);
    return true;
  }

  handleInput(data: string): void {
    if (this.closed) return;
    data = this.afterStrayPaste(data);
    if (!data) return;
    this.cancelPointerPress();
    this.textSelection.reset();
    if (this.options.visible?.() === false) {
      this.clearHiddenPaint();
      return;
    }
    const compose = this.compose;
    // Even after the hints return, recognize a late marker. A key that rules
    // the marker out belongs to the pane: Esc may be answering a Stop click.
    if (compose?.pastePrefix) {
      const joined = compose.pastePrefix + data;
      if (PASTE_START.startsWith(joined) && joined !== PASTE_START) {
        this.resetStopInteraction();
        compose.pastePrefix = joined;
        compose.heldKeys.push(data);
        compose.pasteDeadline = performance.now() + PASTE_SETTLE_MS;
        return;
      }
      if (joined.startsWith(PASTE_START)) {
        compose.pastePrefix = "";
        compose.heldKeys = [];
        data = joined;
      } else {
        // Like a click, Send or Esc may interrupt a delayed paste. Keep the
        // marker for its tail, but never replay the same edits twice.
        const action = submitKey(data) || matchesKey(data, "escape");
        if (!action) compose.pastePrefix = "";
        if (compose.heldKeys.length) this.flushPaste(compose, action || !pasting(compose));
        if (this.compose !== compose) return;
      }
    }
    const pasteInFlight = compose && pendingPaste(compose);
    // Resize mode owns new input, but a function-key sequence inside an
    // in-flight paste is still draft data, not a request to resize.
    if (!pasteInFlight && this.resize?.input(data)) return;
    if (
      compose &&
      (pasteInFlight ||
        data.includes(PASTE_START) ||
        (data.length >= 2 && PASTE_START.startsWith(data)))
    ) {
      // A pointer can arm Stop between chunks of an unfinished paste. Retire
      // that intent before buffering any more bytes: pasted Ctrl+S/Esc/Enter
      // remain private data, never confirmation or a pane command.
      this.resetStopInteraction();
      this.composeInput(data);
      return;
    }
    if (matchesKey(data, "escape")) return this.escape();
    // Stop confirmation remains deliberate even with a draft open. Ordinary
    // typing cancels the armed intent, never interpreting S or Enter as Stop.
    // A prompt that ended by itself is still what the user answers.
    if (this.compose && (this.confirmation || this.shownPrompt === "confirmation")) {
      this.retireStopPaint();
      if (matchesKey(data, "ctrl+s")) {
        this.confirmStop();
        return;
      }
      // Editing disarms Stop, but Esc still says cancel until the next paint.
      this.resetStopInteraction();
      // Enter cancels Stop intent only. In a short viewport confirmation may
      // temporarily occupy the draft's footer, so never submit unseen text.
      if (submitKey(data)) {
        this.options.tui.requestRender();
        return;
      }
    }
    if (this.composeInput(data)) return;
    this.retireStopPaint();
    const move = movingKey(data);
    if (this.actionsMenu) {
      if (move === "up" || move === "down" || matchesKey(data, "tab")) {
        this.actionsMenu.selected = this.actionsMenu.selected === 0 ? 1 : 0;
        if (this.paint) this.paint.chrome = undefined;
        this.options.tui.requestRender();
        return;
      }
      if (matchesKey(data, "enter")) {
        const kind =
          this.actionsMenu.selected === 0 ? (this.info ? "transcript" : "info") : "tools";
        const hit = this.paint?.chrome?.find((item) => item.kind === kind);
        if (hit) this.activateChrome(hit);
        return;
      }
    }
    if (!this.compose && matchesKey(data, ".")) {
      this.toggleMenu();
      return;
    }
    if (matchesKey(data, "i") || matchesKey(data, "shift+i")) {
      this.toggleInfo();
      return;
    }
    if (
      matchesKey(data, "t") ||
      matchesKey(data, "shift+t") ||
      this.options.expandToolsKey?.(data)
    ) {
      this.toggleTools();
      return;
    }
    if (!this.compose && (matchesKey(data, "m") || matchesKey(data, "shift+m"))) {
      this.requestCompose();
      return;
    }
    if (matchesKey(data, "ctrl+s")) {
      this.confirmStop();
      return;
    }
    if (matchesKey(data, "s") || matchesKey(data, "shift+s")) {
      if (!this.confirmation) this.requestStop();
      return;
    }
    // Pi's focused-input dispatcher requests an immediate render on return.
    // The 120 ms timer animates live activity; it does not gate keyboard paints.
    const { entries, index } = this.current();
    if (move === "left") return this.select(entries, index - 1);
    if (move === "right" || matchesKey(data, "tab")) return this.select(entries, index + 1);

    // Nothing has been laid out yet, so there is no geometry to scroll against.
    // Acting on `painted === 0` would read maxScroll as 0 and mistake every key
    // for "already at the end", silently turning the follow back on.
    if (this.painted === 0) return;
    const { viewportHeight, maxScroll } = this.bounds(this.painted);
    // Deliberate reading/navigation ends a pending stop decision;
    // background transcript growth does not. Home/End explicitly set follow.
    if (move === "home") {
      this.scrollOffset = 0;
      this.followTail = false;
    } else if (move === "end") {
      this.scrollOffset = maxScroll;
      this.followTail = true;
    } else {
      // A minimal title/status/footer paint has no body to scroll. Preserve
      // both a held position and tail-following until there are visible rows.
      if (viewportHeight === 0) return;
      if (move === "up") this.scrollOffset = Math.max(0, this.scrollOffset - 1);
      else if (move === "down") this.scrollOffset = Math.min(maxScroll, this.scrollOffset + 1);
      else if (move === "pageUp")
        this.scrollOffset = Math.max(0, this.scrollOffset - viewportHeight);
      else if (move === "pageDown")
        this.scrollOffset = Math.min(maxScroll, this.scrollOffset + viewportHeight);
      else return;
      this.followTail = this.scrollOffset >= maxScroll;
    }
    // All body-scroll aliases share the same dismissal; unmodified Up/Down
    // were consumed above when the menu owns selection.
    if (this.actionsMenu) this.retireMenu();
    this.resetStopInteraction();
    this.options.tui.requestRender();
  }

  /** What Esc leaves next. Its label, the key and a click all ask here. */
  private escapeLayer(armed = !!this.confirmation): EscapeLayer {
    if (this.actionsMenu) return "menu";
    if (armed) return "confirmation";
    if (this.compose) return "draft";
    // The Info page is a layer over the transcript.
    return this.info ? "info" : "pane";
  }

  /** Esc leaves the layer that the screen names, or one opened since. If that layer
   * ended by itself, Esc is spent on it: what lies below was not what the user left. */
  private escape(): void {
    const layer = this.escapeLayer();
    const prompt = this.shownPrompt;
    this.shownPrompt = undefined;
    if (prompt && prompt !== layer) {
      this.options.tui.requestRender();
      return;
    }
    if (layer === "menu") return this.dismissMenu();
    if (layer === "confirmation" || layer === "draft") {
      if (layer === "draft") this.endCompose();
      this.resetStopInteraction();
      this.options.tui.requestRender();
      return;
    }
    this.retireStopPaint();
    if (layer === "info") return this.toggleInfo();
    this.closed = true;
    this.resetStopInteraction();
    this.resetCloseHover();
    this.options.done();
  }

  /**
   * Wheel over the pane. The alternate-screen renderer offers every wheel event
   * to the overlay under the pointer before it reaches the conversation, and a
   * handled result stops it there, so the page behind never scrolls along.
   * Pi's alternate-screen renderer already applies the wheel step and Alt
   * multiplier to `wheelDelta`; use the resulting logical lines as given.
   */
  handleMouse(event: PaneMouseEvent): { handled: boolean; capture?: boolean } | undefined {
    const visible = this.options.visible?.() !== false;
    if (event.type === "press") {
      this.pointerPress = null;
      this.menuDismissPress = false;
    } else if (event.type === "drag" || event.type === "wheel") {
      this.cancelPointerPress();
    }
    if (this.resize) {
      if (this.closed || !visible) this.resize.reset();
      const sized = this.resize.mouse(event, !this.footerExcludesResize(event));
      if (sized) return sized;
    }
    const close = this.closeHover.mouse(
      event,
      !this.closed && !!this.options.frame && this.paintedWidth > 0 && visible,
    );
    if (close?.handled) {
      if (close.close) this.dismiss();
      return { handled: true };
    }
    if (this.closed) return undefined;
    if (!visible) {
      if (event.type === "click") this.pointerPress = undefined;
      else this.cancelPointerPress();
      this.clearHiddenPaint();
      return undefined;
    }
    this.retireStopPaint();
    if (event.type === "click" && this.menuDismissPress) {
      this.menuDismissPress = false;
      this.pointerPress = undefined;
      return { handled: true };
    }
    if (event.type === "release" || event.type === "press" || event.type === "click")
      return this.handlePointerAction(event);
    if (this.actionsMenu && event.type === "wheel") this.dismissMenu();
    if (event.type !== "wheel" || !event.wheelDelta || this.painted === 0) return undefined;
    this.textSelection.reset();
    this.resetStopInteraction();
    const { viewportHeight, maxScroll } = this.bounds(this.painted);
    if (viewportHeight === 0) return { handled: true };
    this.scrollOffset = Math.max(0, Math.min(maxScroll, this.scrollOffset + event.wheelDelta));
    // Same rule as the keys: reaching the end resumes following the live tail.
    this.followTail = this.scrollOffset >= maxScroll;
    this.options.tui.requestRender();
    return { handled: true };
  }

  private emptyFrame(width: number): string[] {
    this.resetCloseHover(false);
    this.clearHiddenPaint();
    this.painted = 0;
    this.paintedHeight = 0;
    return this.resize?.paint([], width) ?? [];
  }

  render(width: number): string[] {
    this.retireStopPaint(width);
    this.clickedCell = undefined;
    this.paint = undefined;
    this.paintedHeight = 0;
    this.inlineComposePainted = false;
    this.paintedFooterTabs = undefined;
    this.bands = undefined;
    this.animating = false;
    const inner = this.options.frame ? width - 2 : width;
    const chrome = this.options.frame ? panelChrome.labelWidth(width, "bottom") : inner;
    const budget = this.heightBudget();
    if (
      this.closed ||
      this.options.visible?.() === false ||
      !Number.isFinite(width) ||
      width < 12 ||
      inner < 10 ||
      chrome < 8 ||
      (Number.isFinite(this.options.tui.terminal.rows) && budget < this.layout.rows + 1)
    )
      return this.emptyFrame(width);
    const contentX = this.options.frame ? DETAIL_INSET : 0;
    const contentWidth = width - contentX * 2;
    // Reserve the maximize cells before fitting the description, so they
    // never cut the trailing Run cue. Leave the docked title at full width.
    const titleWidth = this.resize
      ? this.resize.titleWidth(width)
      : this.options.frame
        ? panelChrome.labelWidth(width, "top", true)
        : chrome;
    this.paintedWidth = this.options.frame ? width : 0;
    const { entries, index } = this.current();
    const entry = entries[index];
    this.renderedRevision = this.options.revision?.();
    const { columns, rows: terminalRows } = this.options.tui.terminal;
    const dimensions = { columns, rows: terminalRows, width };
    /** Every cell of the panel is on screen, so a pointer event names one of them. */
    const reachable = Number.isFinite(columns) && width <= columns;
    if (!entry) {
      this.retainedResult = undefined;
      this.resetStopInteraction();
      this.painted = 0; // No visible body for keys/wheel to scroll against.
      const body = [
        truncateToWidth(this.options.theme.fg("muted", "No Agents to show."), contentWidth, "…"),
      ];
      if (this.resize?.height !== undefined)
        while (body.length + this.layout.rows < budget) body.push("");
      this.paintedHeight = this.layout.rows + body.length;
      const footer = this.footer(chrome, []);
      this.shownPrompt = undefined;
      const hits = draftHits(
        { escape: footer.escape },
        this.paintedHeight - this.layout.footerFromBottom,
        this.escapeLayer(),
      );
      if (reachable) this.paint = { dimensions, canSubmit: false, chrome: hits };
      return this.dress(
        this.options.theme.fg("accent", this.options.theme.bold("Agents")),
        body,
        footer,
        width,
      );
    }
    const view = entry.input.view;
    this.animating =
      view.status === "queued" || view.status === "running" || view.status === "stopping";
    if (this.confirmation && !sameStop(this.confirmation.target, view, this.selected))
      this.resetStopInteraction();
    const { owner_id, generation, agent_id, run_id } = view;
    const target = this.confirmation?.target ?? { owner_id, generation, agent_id, run_id };
    // A single bottom metrics row stays separate from the scroll coordinates.
    // Diagnostics may add bounded rows, but routine activity stays in the
    // transcript/Info rather than duplicating a preview beside the reader.
    const th = this.options.theme;
    const recent = this.recentSteer;
    if (
      recent &&
      (!sameRun(recent.target, view) || !steerable(view) || performance.now() >= recent.expiresAt)
    )
      this.recentSteer = undefined;
    const { back, fixed, ruleAt, bands, trayRows, hiddenNotes, overflowNotes } = layoutDetailDock(
      entry.input,
      th,
      {
        width: contentWidth,
        bodyRows: budget - this.layout.rows,
        info: this.info,
        recentSteer: !!this.recentSteer,
        allowTray: !!this.options.onSteer && (steerable(view) || !!this.compose),
        spinnerFrame: this.frame,
      },
    );
    this.bands = bands;
    const source = this.info ? undefined : this.options.transcript(entry.agent_id);
    source?.setToolsExpanded?.(this.toolsExpanded);
    const info = this.info
      ? renderDetailInfo(entry.input, th, contentWidth, (text, width) => this.wrapInfo(text, width))
      : undefined;
    if (info) {
      const retained = this.retainedResultRows(view, contentWidth);
      if (this.closed) return [];
      // A nested paint owns its own bands and hits, even for the same Run.
      // It painted before the read finished, so refresh it with the result.
      if (this.bands !== bands && this.options.visible?.() !== false) {
        if (retained) this.options.tui.requestRender();
        return [];
      }
      if (!retained) return this.emptyFrame(width);
      if (retained.length) info.push("", ...retained);
    }
    const rows: TranscriptFrame | undefined = info
      ? { lineCount: info.length, slice: (start, count) => info.slice(start, start + count) }
      : source?.frame(contentWidth);
    const total = Math.max(1, rows?.lineCount ?? 0);
    this.painted = total;
    // Transcript and retained-result reads can synchronously cancel the draft.
    const composeRows = this.compose ? trayRows : 0;
    if (composeRows) this.bands = { ...bands, composeRows };
    if (!this.info && this.pendingToolAnchor) {
      const pending = this.pendingToolAnchor;
      if (
        source === pending.source &&
        contentWidth === pending.width &&
        sameRun(pending.target, view)
      ) {
        const restored = rows?.resolveAnchor?.(pending.anchor);
        if (restored !== undefined) this.scrollOffset = restored;
      }
      this.pendingToolAnchor = undefined;
    }
    const { viewportHeight, maxScroll, fits } = this.bounds(total);
    // A live transcript grows under the reader; only follow when they are at the end.
    // Clamped, not merely read: a body that SHRANK -- compaction, a resize, an
    // Agent with a shorter transcript -- would otherwise leave the offset above
    // the new maximum, and the next key up would still be `>= maxScroll` and so
    // re-engage following instead of scrolling.
    this.scrollOffset = Math.min(this.scrollOffset, maxScroll);
    if (this.followTail) this.scrollOffset = maxScroll;
    const inputAvailable = fits && reachable;
    const canCompose =
      !this.compose &&
      !this.confirmation &&
      !!this.options.onSteer &&
      steerable(view) &&
      inputAvailable;
    const start = this.scrollOffset;
    if (!this.info) {
      const anchor = !this.followTail ? rows?.anchorAt?.(start) : undefined;
      this.transcriptRead =
        source && anchor !== undefined
          ? {
              source,
              width: contentWidth,
              target: { owner_id, generation, agent_id, run_id },
              anchor,
            }
          : undefined;
    }
    // Settle the menu first: every hint below says what is true with or without it.
    const menuState = this.actionsMenu;
    const menu =
      menuState && sameRun(menuState.target, view) && inputAvailable
        ? renderDetailActionsMenu({
            width: contentWidth,
            height: viewportHeight,
            info: this.info,
            toolsExpanded: this.toolsExpanded,
            hiddenNotes: overflowNotes,
            selected: menuState.selected,
            theme: th,
          })
        : undefined;
    if (!menu) this.dismissMenu();
    const compose = this.compose;
    if (compose && this.resize) compose.input.focused = this.focused && !this.resize.modal;
    const waitingForPaste = !!compose && pasting(compose);
    const inFooter = compose !== undefined && composeRows === 0 && !this.confirmation;
    this.inlineComposePainted = inFooter;
    const footer: DetailFooterFrame = inFooter
      ? renderComposeFooter({
          width: chrome,
          x: this.options.frame ? panelChrome.labelColumn() : 0,
          input: (room) => compose.input.render(room)[0] ?? "",
          sendable: sameRun(compose.target, view) && steerable(view),
          empty: compose.empty,
          tooLong: overLimit(compose),
          hiddenNotes,
          unavailable: inputAvailable ? undefined : "geometry",
          quiet: this.resize?.modal || waitingForPaste,
          theme: this.options.theme,
        })
      : this.footer(chrome, entries, {
          view,
          below: Math.max(0, total - (start + viewportHeight)),
          available: inputAvailable && !!this.options.onStop && stoppable(view),
          messaging: canCompose,
          menu:
            inputAvailable &&
            !this.compose &&
            !this.confirmation &&
            detailMenuFits(contentWidth, viewportHeight),
          hiddenNotes,
        });
    // Even a settled Run needs a repaint when a lost marker releases the hints.
    this.animating ||= waitingForPaste;
    this.paintedHeight = bands.fixedHeight + viewportHeight + composeRows + this.layout.rows;
    this.paintedFooterTabs = footer.tabs;
    const runTarget: StopTarget = { owner_id, generation, agent_id, run_id };
    if (!footer.action) this.resetStopInteraction();
    // Geometry is published once per paint; formatting never admits input.
    const paint: PaintEvidence = {
      dimensions,
      // Even after Esc, Enter cannot send through a still-painted Stop prompt.
      canSubmit: inputAvailable && !this.confirmation,
      ...(canCompose ? { compose: { target: runTarget, action: footer.messageAction } } : {}),
      ...(footer.action ? { stop: { target, action: footer.action } } : {}),
    };
    const layer = this.escapeLayer();
    this.shownPrompt = layer === "pane" || layer === "info" ? undefined : layer;
    if (reachable) {
      const edge = this.paintedHeight - this.layout.footerFromBottom;
      // Too small to act on an Agent, the panel can still be left.
      const hits = fits
        ? detailChromeHits(footer, edge, contentX, this.layout.bodyY, back.length > 0, layer)
        : draftHits({ escape: footer.escape }, edge, layer);
      if (hits.length) paint.chrome = hits;
      if (fits && footer.menu && !this.compose && !this.confirmation) paint.menu = runTarget;
    }
    this.paint = paint;
    let window = this.window(rows, contentWidth, start, viewportHeight);
    if (menu) {
      const overlay = overlayDetailMenu(
        window,
        menu,
        paint.chrome ?? [],
        contentWidth,
        contentX,
        this.layout.bodyY + back.length,
      );
      window = overlay.rows;
      paint.chrome = overlay.chrome;
    }
    const body = [...back, ...window, ...fixed];
    if (compose && composeRows) {
      const heading = renderDetailComposeHeading({
        width: contentWidth,
        x: contentX,
        name: sameRun(compose.target, view) ? view.name || "Agent" : "original task",
        task: sameRun(compose.target, view) ? view.task : undefined,
        sendable: sameRun(compose.target, view) && steerable(view),
        empty: compose.empty,
        tooLong: overLimit(compose),
        quiet: this.resize?.modal || !!this.confirmation || waitingForPaste,
        theme: th,
      });
      const hits = draftHits(heading, this.layout.bodyY + body.length, "draft");
      if (inputAvailable && hits.length) paint.chrome = [...(paint.chrome ?? []), ...hits];
      body.push(heading.text, compose.input.render(contentWidth)[0] ?? "");
    }
    return this.dress(
      renderDetailTitle(entry.input, this.options.theme, titleWidth),
      body,
      footer,
      width,
      {
        from: back.length,
        height: viewportHeight,
        offset: start,
        total,
        divider: ruleAt === undefined ? undefined : back.length + window.length + ruleAt,
        key: JSON.stringify([
          owner_id,
          generation,
          agent_id,
          run_id,
          this.info,
          this.toolsExpanded,
          start,
        ]),
      },
    );
  }

  invalidate(): void {
    this.resetCloseHover();
    this.resetStopInteraction();
    this.wrapped.clear();
    if (this.retainedResult) this.retainedResult.layout = undefined;
    this.transcriptRead = undefined;
    this.pendingToolAnchor = undefined;
    this.options.invalidate?.();
  }
  dispose(): void {
    this.closed = true;
    this.resize?.reset();
    this.unwatchBorderLabels();
    this.closeHover.dispose();
    this.textSelection.dispose();
    this.paint = undefined;
    this.resetStopInteraction();
    clearInterval(this.timer);
    this.wrapped.clear();
    this.retainedResult = undefined;
    this.transcriptRead = undefined;
    this.pendingToolAnchor = undefined;
    this.detachBackdrop();
  }

  // ---- Private ----

  private wrapInfo(text: string, width: number): string[] {
    const cached = this.wrapped.get(text);
    this.wrapped.delete(text);
    const rows = cached?.width === width ? cached.rows : wrapText(text, width);
    if (text.length <= 16_384) {
      this.wrapped.set(text, { width, rows });
      if (this.wrapped.size > 64) this.wrapped.delete(this.wrapped.keys().next().value!);
    }
    return rows;
  }

  /** Empty for no result, undefined if the whole Info frame was invalidated. */
  private retainedResultRows(view: HearthRunView, width: number): string[] | undefined {
    const read = this.options.readRetainedResult;
    if (!read || view.phase !== "settled" || !view.result_ref) {
      this.retainedResult = undefined;
      return [];
    }
    let cached = this.retainedResult;
    if (!cached || !sameRun(cached.target, view)) {
      if (this.closed || this.options.visible?.() === false) return undefined;
      const { owner_id, generation, agent_id, run_id } = view;
      const target = { owner_id, generation, agent_id, run_id };
      cached = this.retainedResult = { target, result: undefined };
      try {
        cached.result = read(target);
        cached.layout = undefined;
      } catch {
        // A stale/refusing reader is an unavailable preview, not a broken
        // pane or a reason to display host diagnostics. Cache refusals too.
      }
    }
    if (this.retainedResult !== cached || this.closed || this.options.visible?.() === false)
      return undefined;
    if (cached.layout?.width !== width)
      cached.layout = {
        width,
        rows: renderRetainedRunResult(cached.result, this.options.theme, width),
      };
    return cached.layout.rows;
  }

  /** An inlaid draft or tab nickname can contain a rule glyph. Their painted
   * cells are not resize handles; the two corners remain part of the frame. */
  private footerExcludesResize(event: PaneMouseEvent): boolean {
    const { x, y } = event;
    if (
      event.type !== "press" ||
      this.layout.bottom.placement !== "border" ||
      y !== this.paintedHeight - this.layout.footerFromBottom ||
      x === undefined ||
      x <= 0 ||
      x >= this.paintedWidth - 1
    )
      return false;
    if (this.inlineComposePainted) return true;
    return this.paintedFooterTabs?.some((tab) => x >= tab.from && x < tab.to) === true;
  }

  private cancelPointerPress(): void {
    if (this.pointerPress) this.pointerPress.state = "cancelled";
  }

  private pointerHit(event: PaneMouseEvent, native: boolean): DetailPointerHit | undefined {
    const { x, y, width, screenX, screenY } = event;
    if (x === undefined || y === undefined) return;
    // Pi retargets captured events using the press-time origin. A centered
    // overlay may have moved since then even if the terminal did not resize.
    if (native && this.overlay) {
      if (typeof this.overlay.getBounds !== "function") return;
      const bounds = this.overlay.getBounds();
      if (!bounds || bounds.col + x !== screenX || bounds.row + y !== screenY) return;
    }
    const paint = this.paint;
    if (!paint || this.geometryChanged(paint.dimensions, width)) return;
    const { dimensions } = paint;
    const matches = (item: { from: number; to: number }) => x >= item.from && x < item.to;
    const hit = paint.chrome?.find((item) => item.y === y && matches(item));
    if (hit) return { dimensions, action: hit };
    if (y !== this.paintedHeight - this.layout.footerFromBottom) return;
    if (paint.compose?.action && matches(paint.compose.action))
      return { dimensions, action: { ...paint.compose.action, y, target: paint.compose.target } };
    if (paint.stop && matches(paint.stop.action))
      return { dimensions, action: { ...paint.stop.action, y, target: paint.stop.target } };
  }

  private handlePointerAction(event: PaneMouseEvent): { handled: true } | undefined {
    const press = this.pointerPress;
    // Pi's stable reference forwards the gesture capability to the renderer.
    // Structural dispatch may carry full coordinates or call a Pi component locally.
    const native =
      "mousePressTarget" in this.options.tui &&
      (event.screenX !== undefined || event.screenY !== undefined);
    const hit = this.pointerHit(event, native);
    // A spent control is still on screen until repaint. Leaving its next press
    // to Pi's text selection would start a separate click count mid-gesture.
    if (
      !hit &&
      event.type === "press" &&
      event.button === "left" &&
      this.clickedCell &&
      sameCell(this.clickedCell, event)
    )
      return { handled: true };
    const matchesPress = () => {
      if (!press || press.state === "cancelled" || !hit) return false;
      if (this.geometryChanged(press.hit.dimensions, hit.dimensions.width)) return false;
      const before = press.hit.action,
        now = hit.action;
      return (
        sameCell(press.event, event) &&
        before.from === now.from &&
        before.to === now.to &&
        sameAction(before, now)
      );
    };
    if (event.type === "release") {
      if (press && (event.button === "left" || event.button === "none") && matchesPress())
        press.state = "released";
      else this.cancelPointerPress();
      return;
    }
    if (event.type === "click") {
      this.pointerPress = undefined;
      // Pi counts even a cancelled press. A retry can still select that Agent,
      // never a different one that moved into the same cell.
      if ((event.clickCount ?? 1) === 1)
        this.firstClick = !native && press === undefined ? hit?.action : press?.hit.action;
      // A selection press can yield a native click on a newly painted control
      // without a release here. Only click-only hosts may skip the press.
      if (press === null || (press && !matchesPress()) || (native && press?.state !== "released"))
        return;
    }
    const action = event.button === "left" ? hit?.action : undefined;
    if (
      this.actionsMenu &&
      (!action || !["menu", "info", "transcript", "tools"].includes(action.kind))
    ) {
      // This gesture dismisses the menu only, not a newly revealed control.
      this.firstClick = undefined;
      this.clickedCell = event;
      this.menuDismissPress = event.type === "press";
      this.escape();
      return { handled: true };
    }
    if (!hit || !action) return;
    if (event.type === "press") {
      // Claim the press so Pi tracks component clicks instead of starting
      // text selection. A release or an ordinary repaint never activates it.
      this.pointerPress = { event: { ...event }, hit, state: "held" };
      return { handled: true };
    }
    if (
      (event.clickCount ?? 1) !== 1 &&
      ("target" in action ||
        action.kind === "escape" ||
        action.kind === "send" ||
        !this.firstClick ||
        !sameAction(this.firstClick, action))
    )
      return { handled: true };
    this.clickedCell = event;
    if ("target" in action) {
      if (action.kind === "message") this.requestCompose(action.target);
      else if (action.kind === "confirm") this.confirmStop();
      else this.requestStop();
    } else this.activateChrome(action);
    return { handled: true };
  }

  /** A chrome click: the same transitions as the keys that the chrome names. */
  private activateChrome(hit: ChromeHit): void {
    if (hit.kind === "menu") return this.toggleMenu();
    if (hit.kind === "send") return this.clickSend();
    if (hit.kind === "escape") {
      // What it promised to leave may have ended before the next paint. The
      // click must not go on to the layer below, nor cut off a paste.
      const busy = hit.layer === "draft" && this.compose && pasting(this.compose);
      if (hit.layer === this.escapeLayer() && !busy) return this.escape();
      this.options.tui.requestRender();
      return;
    }
    if (hit.kind === "agent") {
      if (
        hit.agent_id !== this.selected &&
        this.freshEntries().some((entry) => entry.agent_id === hit.agent_id)
      )
        this.adopt(hit.agent_id);
      this.options.tui.requestRender();
      return;
    }
    if (hit.kind === "tools") return this.toggleTools();
    if (hit.kind === "transcript" || hit.kind === "info") {
      if ((hit.kind === "info") !== this.info) this.toggleInfo();
      return;
    }
    // `↓ N more` is End: back to the tail, following it again.
    if (this.painted === 0) return;
    this.scrollOffset = this.bounds(this.painted).maxScroll;
    this.followTail = true;
    this.resetStopInteraction();
    this.options.tui.requestRender();
  }

  private toggleTools(): void {
    this.replacePrompt();
    const following = this.info ? (this.transcriptPosition?.follow ?? true) : this.followTail;
    this.pendingToolAnchor = following ? undefined : this.transcriptRead;
    this.toolsExpanded = !this.toolsExpanded;
    this.painted = 0;
    this.options.tui.requestRender();
  }

  private toggleInfo(): void {
    this.replacePrompt();
    if (!this.info) {
      this.transcriptPosition = { offset: this.scrollOffset, follow: this.followTail };
      this.scrollOffset = 0;
      this.followTail = false;
    } else {
      this.scrollOffset = this.transcriptPosition?.offset ?? 0;
      this.followTail = this.transcriptPosition?.follow ?? true;
      this.transcriptPosition = undefined;
    }
    this.info = !this.info;
    this.retainedResult = undefined;
    this.painted = 0;
    this.options.tui.requestRender();
  }

  private dismissMenu(): void {
    if (!this.actionsMenu) return;
    this.textSelection.reset();
    this.retireMenu();
    this.resetStopInteraction();
    this.options.tui.requestRender();
  }

  private toggleMenu(): void {
    if (this.actionsMenu) return this.escape();
    const paint = this.paint,
      target = paint?.menu;
    if (!paint || !target || this.compose || this.confirmation) return;
    const view = this.freshEntries().find((entry) => entry.agent_id === this.selected)?.input.view;
    if (
      this.paint !== paint ||
      paint.menu !== target ||
      this.geometryChanged(paint.dimensions) ||
      !sameRun(target, view)
    )
      return;
    this.replacePrompt();
    this.textSelection.reset();
    this.actionsMenu = { target, dimensions: paint.dimensions, selected: 0 };
    this.options.tui.requestRender();
  }

  /** Only the active page scrolls; pinned observations are separate rows. */
  private window(
    rows: TranscriptFrame | undefined,
    width: number,
    start: number,
    height: number,
  ): string[] {
    const out = (
      rows?.slice(start, height) ?? [
        this.options.theme.fg("muted", "The transcript is unavailable."),
      ]
    )
      .slice(0, height)
      .map((row) => truncateToWidth(row, width, "…"));
    while (out.length < height) out.push("");
    return out;
  }

  /** Chrome around the body. Bands share one layout for their row budget and
   * hit coordinates; inset labels keep the outer frame and scrollbar. */
  private dress(
    title: string,
    body: string[],
    footer: Pick<DetailFooterFrame, "text" | "flush">,
    width: number,
    scroll?: DetailScroll & { key: string; divider: number | undefined },
  ): string[] {
    this.textSelection.paint(
      this.options.frame && !this.actionsMenu && !this.resize?.modal
        ? panelChrome.textRect(width, body.length + this.layout.rows, {
            inset: DETAIL_INSET,
            ...(scroll
              ? {
                  top: this.layout.bodyY + scroll.from,
                  bottom: this.layout.bottom.rows + body.length - scroll.from - scroll.height,
                }
              : {}),
          })
        : undefined,
      scroll?.key,
    );
    this.closeHover.paint(
      width,
      !!this.options.frame && this.options.visible?.() !== false,
      body.length + this.layout.rows,
    );
    if (!this.options.frame)
      return [title, ...body, footer.text].map((line) => truncateToWidth(line, width, "…"));
    const lines = renderDetailFrame(this.options.theme, {
      width,
      title,
      body,
      footer,
      insetFooter: this.layout.bottom.placement === "inside",
      hovered: this.closeHover.hovered,
      edges: this.resize?.edges,
      scroll,
      divider: scroll?.divider,
    });
    return this.resize?.paint(lines, width, visibleWidth(title)) ?? lines;
  }

  private bounds(total: number) {
    return detailBounds(
      total,
      this.heightBudget() - this.layout.rows,
      this.resize?.height !== undefined,
      this.bands,
    );
  }

  private heightBudget(): number {
    const explicit = this.resize?.height;
    if (explicit !== undefined) return explicit;
    const rows = this.options.tui.terminal.rows;
    const pct = this.options.frame ? FLOATING_PANE_HEIGHT_PCT : DOCKED_HEIGHT_PCT;
    return Number.isFinite(rows) ? Math.max(0, Math.floor((rows * pct) / 100)) : 0;
  }

  /** Pure chrome layout. Only render publishes its optional painted action. */
  private footer(
    width: number,
    entries: readonly DetailEntry[],
    state?: {
      view: HearthRunView;
      below: number;
      available: boolean;
      messaging: boolean;
      menu: boolean;
      hiddenNotes: number;
    },
  ): DetailFooterFrame {
    return renderDetailFooter({
      width,
      entries,
      selected: this.selected,
      ...(state ?? { view: undefined, below: 0, available: false }),
      // Only a live Run's transcript keeps growing under the reader.
      live: !this.info && this.animating,
      confirming: !!this.confirmation,
      composing: !!this.compose,
      layer: this.escapeLayer(false),
      resizing: this.resize?.modal,
      spinnerFrame: this.frame,
      theme: this.options.theme,
      framed: !!this.options.frame,
      borderLabels: this.layout.bottom.placement === "border",
      edges: this.resize?.edges,
    });
  }
}
