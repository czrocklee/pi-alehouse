import { movingKey, type FrameEdges } from "../../joinery/controls.ts";
import {
  decodeKittyPrintable,
  getKeybindings,
  Input,
  matchesKey,
  truncateToWidth,
} from "@earendil-works/pi-tui";
import type { RunIdentity } from "../../hearth/core/index.ts";
import { USER_STEER_MAX_UNITS, type HearthRunView } from "../../hearth/index.ts";
import { type Theme, type TranscriptFrame, type TranscriptRows } from "./format.ts";
import {
  geometryChanged,
  type PaintDimensions,
  type AgentsPanelContent,
  type AgentsPanelViewport,
} from "./agents-panel-layout.ts";
import {
  detailBounds,
  detailChromeHits,
  draftHits,
  layoutDetailDock,
  overlayDetailMenu,
  type ChromeHit,
  type DetailBands,
} from "./agent-detail-layout.ts";
import { queueWait, sameRun } from "./run-presentation.ts";
import { plainText, wrapPlainText as wrapText } from "./text.ts";
import {
  detailMenuActions,
  detailMenuFits,
  renderDetailActionsMenu,
} from "./agent-detail-actions-menu.ts";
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
  type RetainedRunResult,
} from "./agent-detail-fields.ts";

const CONFIRM_LIFETIME_MS = 10_000;
const STEER_NOTICE_MS = 5_000;
interface StopConfirmation {
  target: RunIdentity;
  expiresAt: number;
  dimensions: PaintDimensions;
}
interface PaintEvidence {
  readonly dimensions: PaintDimensions;
  readonly canSubmit: boolean;
  chrome?: ChromeHit[];
  menu?: RunIdentity;
  compose?: { target: RunIdentity; action?: DetailFooterFrame["messageAction"] };
  stop?: { target: RunIdentity; action: DetailFooterAction };
}
export type DetailAction =
  | ChromeHit
  | (ChromeHit & { kind: "runs"; target: RunIdentity })
  | {
      kind: "message" | "stop" | "confirm";
      y: number;
      from: number;
      to: number;
      target: RunIdentity;
    };
interface TranscriptRead {
  target: RunIdentity;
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
  target: RunIdentity;
  text: string;
}
interface Compose {
  target: RunIdentity;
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
/** A queued Run can be stopped, but only a running one can take a message. */
const steerable = (view: HearthRunView): boolean =>
  view.status === "running" && !view.execution_exited && !view.stop_reason;
export const canResumeDraft = (draft: DetailDraft, view: HearthRunView | undefined): boolean =>
  !!view && sameRun(draft.target, view) && steerable(view);
const stoppable = (view: HearthRunView): boolean =>
  (view.status === "queued" || view.status === "running") &&
  !view.execution_exited &&
  !view.stop_reason;
const sameStop = (
  target: RunIdentity,
  view: HearthRunView | undefined,
  selectedAgentId: string,
): boolean =>
  selectedAgentId === target.agent_id && !!view && sameRun(target, view) && stoppable(view);

export interface AgentDetailOptions {
  tui: {
    readonly terminal: { readonly columns: number; readonly rows: number };
    requestRender(): void;
  };
  theme: Theme;
  /** Presentation snapshot for a frame. It may lag the Owner. */
  snapshot: () => DetailEntry[];
  /** Supply an uncached read for action-time checks if snapshot can be stale. */
  freshSnapshot?: () => DetailEntry[];
  visible?: () => boolean;
  /** One Agent's transcript rows, created once per Agent and reused; undefined
   * when its child session has not started and there is nothing to render. */
  transcript: (agent_id: string) => TranscriptRows | undefined;
  retainTranscripts?: (ids: ReadonlySet<string>) => void;
  /** Non-consuming first-page read for the exact settled Run shown on Info. */
  readRetainedResult?: (target: RunIdentity) => RetainedRunResult | undefined;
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
  frame?: boolean;
}

interface DetailHost {
  isActive(): boolean;
  dismiss(): void;
  openRuns?(agentId: string, target?: RunIdentity): void;
  cancelPress(): void;
  resetSelection(): void;
  dispatchInput(data: string): void;
  resizeInput(data: string): boolean;
  bodyHeight(): { height: number; explicit: boolean };
}
interface DetailViewport extends AgentsPanelViewport {
  isCurrent(): boolean;
  dimensions: PaintDimensions;
  explicit: boolean;
  borderLabels: boolean;
  focused?: boolean;
  resizing: boolean;
  edges?: FrameEdges;
  frame: number;
}

/** Agent-specific navigation, painted action evidence and the only input path
 * for messages and Stop. Leaving this view retires its actionable paint. */
export class AgentDetailView {
  private scrollOffset = 0;
  /** Follow the live tail, as the main conversation does, until the reader
   * scrolls away from the end; reaching the end again resumes following. */
  private followTail = true;
  /** Body height as last painted. Keys scroll what is on screen, so they read
   * this instead of rendering a second copy of a transcript that can run long. */
  private painted = 0;
  private inlineComposePainted = false;
  /** Visible tab cells remain protected even when the menu retires their actions. */
  private paintedFooterTabs: DetailFooterFrame["tabs"];
  private bands: DetailBands | undefined;
  private readonly wrapped = new Map<string, { width: number; rows: string[] }>();
  private transcriptRead: TranscriptRead | undefined;
  private pendingToolAnchor: TranscriptRead | undefined;
  private info = false;
  private retainedResult: RetainedResultRead | undefined;
  private transcriptPosition: { offset: number; follow: boolean } | undefined;
  private toolsExpanded = false;
  /** R can still follow the displayed Run after invalidation retires every action. */
  private displayedRun?: RunIdentity;
  private paint: PaintEvidence | undefined;
  private actionsMenu:
    { target: RunIdentity; dimensions: PaintDimensions; selected: number } | undefined;
  /** Admission only: the UI has no delivery acknowledgement to correlate. */
  private recentSteer: { target: RunIdentity; expiresAt: number } | undefined;
  private confirmation: StopConfirmation | undefined;
  /** Message mode. Separate from Stop intent: it has no side effect until Enter
   * and survives repaints, scrolling and permission hiding. */
  private compose: Compose | undefined;
  /** A paste whose draft ended before it did. The rest of it is not keys. */
  private strayPaste: { seen: string; deadline: number } | undefined;
  /** A prompt can expire, or a submission finish, before Pi paints what's below it. */
  private shownPrompt: "menu" | "confirmation" | "draft" | undefined;

  constructor(
    private readonly options: AgentDetailOptions,
    private readonly host: DetailHost,
    private selectedAgentId: string,
  ) {
    const draft = options.draft;
    if (draft) {
      const view = options.snapshot().find((entry) => entry.agent_id === this.selectedAgentId)
        ?.input.view;
      if (
        options.onSteer &&
        draft.target.agent_id === this.selectedAgentId &&
        sameRun(draft.target, view)
      )
        this.beginCompose(draft.target, draft.text);
      else options.onDraft?.(undefined);
    }
  }

  /**
   * If the selected Agent disappears from the roster, adopt the fallback so
   * navigation and the host's selection follow what the body shows.
   */
  private currentIndex(entries: readonly DetailEntry[]): number {
    const index = entries.findIndex((entry) => entry.agent_id === this.selectedAgentId);
    if (index >= 0) return index;
    if (entries[0]) this.adopt(entries[0].agent_id);
    return 0;
  }
  /** Move the selection, resetting everything that described the old one. */
  private adopt(agent_id: string): void {
    this.host.cancelPress();
    this.paint = undefined;
    this.displayedRun = undefined;
    this.host.resetSelection();
    this.selectedAgentId = agent_id;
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
    if (!next || next.agent_id === this.selectedAgentId) return;
    this.adopt(next.agent_id);
  }

  /** Commands and clicks bypass the presentation cache, even in the same frame. */
  private freshEntry(agent_id: string): DetailEntry | undefined {
    return (this.options.freshSnapshot ?? this.options.snapshot)().find(
      (entry) => entry.agent_id === agent_id,
    );
  }

  /** A repeat roster click toggles the panel only when this view is already visible. */
  selectAgent(agentId: string): boolean {
    if (agentId === this.selectedAgentId) return false;
    this.adopt(agentId);
    return true;
  }

  private openRuns(): void {
    if (!this.host.openRuns || this.compose) return;
    const target = this.displayedRun;
    this.clearHiddenPaint();
    this.host.openRuns(this.selectedAgentId, target);
  }

  discardDraft(): void {
    this.endCompose();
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

  clearHiddenPaint(): void {
    this.displayedRun = undefined;
    this.paint = undefined;
    this.replacePrompt();
  }
  resetPointerPaint(): void {
    this.paint = this.paint?.stop
      ? { dimensions: this.paint.dimensions, canSubmit: false, stop: this.paint.stop }
      : undefined;
    this.actionsMenu = undefined;
    this.inlineComposePainted = false;
    this.paintedFooterTabs = undefined;
  }
  resetViewport(): void {
    this.resetStopInteraction();
    this.painted = 0;
  }

  /** Timers request repaint without consuming the still-visible confirmation:
   * its first Esc must cancel, even if the render request has not been serviced. */
  staleStopPaint(width?: number): boolean {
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
  retireStopPaint(width?: number): void {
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
    return geometryChanged(this.options.tui.terminal, paint, width);
  }

  /** Actions get fresh authority; rendering reuses its one captured snapshot. */
  private validStop(paint: PaintEvidence, stop: NonNullable<PaintEvidence["stop"]>): boolean {
    const entry = this.freshEntry(stop.target.agent_id);
    // The fresh host read can itself hide, resize or repaint this pane.
    return (
      sameStop(stop.target, entry?.input.view, this.selectedAgentId) &&
      this.options.visible?.() !== false &&
      !this.geometryChanged(paint.dimensions) &&
      this.paint === paint &&
      paint.stop === stop &&
      this.host.isActive()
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

  private beginCompose(target: RunIdentity, text = ""): void {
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
  afterStrayPaste(data: string): string {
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
    if (!compose || this.selectedAgentId !== compose.target.agent_id) return false;
    const view = this.freshEntry(compose.target.agent_id)?.input.view;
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
      !this.host.isActive() ||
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

  private requestCompose(expected?: RunIdentity): void {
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
    const view = this.freshEntry(target.agent_id)?.input.view;
    // A host read can synchronously repaint, hide, or replace this pane. Never
    // open a draft using evidence that the read itself retired or superseded.
    if (
      this.options.visible?.() === false ||
      this.geometryChanged(paint.dimensions) ||
      !this.host.isActive() ||
      this.paint !== paint ||
      paint.compose !== compose
    )
      return;
    if (
      this.selectedAgentId !== target.agent_id ||
      !view ||
      !sameRun(target, view) ||
      !steerable(view)
    ) {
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
          if (this.compose === compose) this.host.dispatchInput(data);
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
      if (remaining) this.host.dispatchInput(remaining);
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

  input(data: string): void {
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
    if (!pasteInFlight && this.host.resizeInput(data)) return;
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
      const actions = detailMenuActions(this.info, !!this.host.openRuns);
      if (move === "up" || move === "down" || matchesKey(data, "tab")) {
        const count = actions.length;
        this.actionsMenu.selected =
          (this.actionsMenu.selected + (move === "up" ? -1 : 1) + count) % count;
        if (this.paint) this.paint.chrome = undefined;
        this.options.tui.requestRender();
        return;
      }
      if (matchesKey(data, "enter")) {
        const kind = actions[this.actionsMenu.selected];
        const hit = this.paint?.chrome?.find((item) => item.kind === kind);
        if (hit) this.activateChrome(hit);
        return;
      }
    }
    if (matchesKey(data, "r") || matchesKey(data, "shift+r")) return this.openRuns();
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
    // Pi may deliver several keys before repaint. Only Agent navigation can
    // replace the displayed target of a later R in that batch.
    if (move === "left" || move === "right" || matchesKey(data, "tab")) {
      const entries = this.options.snapshot();
      const index = this.currentIndex(entries);
      return this.select(entries, index + (move === "left" ? -1 : 1));
    }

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
    this.host.dismiss();
  }

  scroll(delta: number): boolean {
    if (this.actionsMenu) this.dismissMenu();
    if (!delta || this.painted === 0) return false;
    this.host.resetSelection();
    this.resetStopInteraction();
    const { viewportHeight, maxScroll } = this.bounds(this.painted);
    if (viewportHeight === 0) return true;
    this.scrollOffset = Math.max(0, Math.min(maxScroll, this.scrollOffset + delta));
    this.followTail = this.scrollOffset >= maxScroll;
    this.options.tui.requestRender();
    return true;
  }

  render(size: DetailViewport): AgentsPanelContent | undefined {
    const { width: contentWidth, x: contentX, edgeWidth: chrome, titleWidth, dimensions } = size;
    const reachable = Number.isFinite(dimensions.columns) && dimensions.width <= dimensions.columns;
    this.retireStopPaint(dimensions.width);
    if (!size.isCurrent()) return;
    this.paint = undefined;
    this.inlineComposePainted = false;
    this.paintedFooterTabs = undefined;
    const entries = this.options.snapshot();
    if (this.options.visible?.() === false || !size.isCurrent()) return;
    const entry = entries[this.currentIndex(entries)];
    if (!size.isCurrent()) return;
    if (!entry) {
      this.displayedRun = undefined;
      this.retainedResult = undefined;
      this.resetStopInteraction();
      this.painted = 0; // No visible body for keys/wheel to scroll against.
      const body = [
        truncateToWidth(this.options.theme.fg("muted", "No Agents to show."), contentWidth, "…"),
      ];
      if (size.explicit) while (body.length < size.height) body.push("");
      const footer = this.footer(size, []);
      this.shownPrompt = undefined;
      const hits = draftHits(
        { escape: footer.escape },
        size.edgeY(body.length),
        this.escapeLayer(),
      );
      if (reachable) this.paint = { dimensions, canSubmit: false, chrome: hits };
      return {
        title: this.options.theme.fg("accent", this.options.theme.bold("Agents")),
        body,
        footer,
        animating: false,
      };
    }
    const view = entry.input.view;
    let animating =
      view.status === "queued" || view.status === "running" || view.status === "stopping";
    if (this.confirmation && !sameStop(this.confirmation.target, view, this.selectedAgentId))
      this.resetStopInteraction();
    const { owner_id, generation, agent_id, run_id } = view;
    const runTarget = { owner_id, generation, agent_id, run_id };
    // Confirmation requires the original target object, not just equal fields.
    const stopTarget = this.confirmation?.target ?? runTarget;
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
        bodyRows: size.height,
        info: this.info,
        recentSteer: !!this.recentSteer,
        allowTray: !!this.options.onSteer && (steerable(view) || !!this.compose),
        spinnerFrame: size.frame,
      },
    );
    const source = this.info ? undefined : this.options.transcript(entry.agent_id);
    source?.setToolsExpanded?.(this.toolsExpanded);
    const info = this.info
      ? renderDetailInfo(entry.input, th, contentWidth, (text, width) => this.wrap(text, width))
      : undefined;
    if (info) {
      const retained = this.retainedResultRows(view, contentWidth);
      if (!retained) return;
      // A nested Info paint may have missed the result while the read was in progress.
      if (!size.isCurrent()) {
        this.options.tui.requestRender();
        return;
      }
      if (retained.length) info.push("", ...retained);
    }
    const rows: TranscriptFrame | undefined = info
      ? { lineCount: info.length, slice: (start, count) => info.slice(start, start + count) }
      : source?.frame(contentWidth);
    const current = () =>
      size.isCurrent() && this.selectedAgentId === entry.agent_id && this.info === !!info;
    if (!current()) return;
    // Transcript and retained-result reads can synchronously cancel the draft.
    const composeRows = this.compose ? trayRows : 0;
    const nextBands = composeRows ? { ...bands, composeRows } : bands;
    // A wait can grow the panel, but never becomes scrollable transcript history.
    const room = size.height - bands.fixedHeight - composeRows;
    let waitLines: string[] | undefined;
    if (!info && !rows?.lineCount && room > 0) {
      const wait = queueWait(view, view.dependencyLabels, { width: contentWidth, height: room });
      if (wait) waitLines = room === 1 ? [wait] : this.wrap(wait, contentWidth);
    }
    const total = waitLines ? Math.min(room, waitLines.length) : Math.max(1, rows?.lineCount ?? 0);
    let offset = this.scrollOffset;
    if (!info && this.pendingToolAnchor) {
      const pending = this.pendingToolAnchor;
      if (
        source === pending.source &&
        contentWidth === pending.width &&
        sameRun(pending.target, view)
      )
        offset = rows?.resolveAnchor?.(pending.anchor) ?? offset;
    }
    const { viewportHeight, maxScroll, fits } = detailBounds(
      total,
      size.height,
      size.explicit,
      nextBands,
    );
    // A live transcript grows under the reader; only follow when they are at the end.
    // Clamped, not merely read: a body that SHRANK -- compaction, a resize, an
    // Agent with a shorter transcript -- would otherwise leave the offset above
    // the new maximum, and the next key up would still be `>= maxScroll` and so
    // re-engage following instead of scrolling.
    const start = this.followTail ? maxScroll : Math.min(offset, maxScroll);
    const anchor = !info && !this.followTail ? rows?.anchorAt?.(start) : undefined;
    const window = this.window(rows, contentWidth, start, viewportHeight, waitLines);
    if (!current()) return;
    const inputAvailable = fits && reachable;
    const canCompose =
      !this.compose &&
      !this.confirmation &&
      !!this.options.onSteer &&
      steerable(view) &&
      inputAvailable;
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
            showRunsEntry: !!this.host.openRuns,
            theme: th,
          })
        : undefined;
    if (!menu && this.actionsMenu) {
      this.dismissMenu();
      if (!current()) return;
    }
    const compose = this.compose;
    if (compose && size.focused !== undefined)
      compose.input.focused = size.focused && !size.resizing;
    const waitingForPaste = !!compose && pasting(compose);
    const sameTask = !!compose && sameRun(compose.target, view);
    const inFooter = compose !== undefined && composeRows === 0 && !this.confirmation;
    const footer: DetailFooterFrame = inFooter
      ? renderComposeFooter({
          width: chrome,
          x: size.edgeX,
          input: (room) => compose.input.render(room)[0] ?? "",
          sendable: sameTask && steerable(view),
          empty: compose.empty,
          tooLong: overLimit(compose),
          hiddenNotes,
          unavailable: inputAvailable ? undefined : "geometry",
          quiet: size.resizing || waitingForPaste,
          theme: this.options.theme,
        })
      : this.footer(size, entries, {
          live: !this.info && animating,
          view,
          below: Math.max(0, total - (start + viewportHeight)),
          available: inputAvailable && !!this.options.onStop && stoppable(view),
          messaging: canCompose,
          menu:
            inputAvailable &&
            !this.compose &&
            !this.confirmation &&
            detailMenuFits(contentWidth, viewportHeight, !!this.host.openRuns),
          hiddenNotes,
        });
    // Even a settled Run needs a repaint when a lost marker releases the hints.
    animating ||= waitingForPaste;
    if (!footer.action) this.resetStopInteraction();
    const paint: PaintEvidence = {
      dimensions,
      // Even after Esc, Enter cannot send through a still-painted Stop prompt.
      canSubmit: inputAvailable && !this.confirmation,
      ...(canCompose ? { compose: { target: runTarget, action: footer.messageAction } } : {}),
      ...(footer.action ? { stop: { target: stopTarget, action: footer.action } } : {}),
    };
    const layer = this.escapeLayer();
    const body = [...back, ...window, ...fixed];
    if (compose && composeRows) {
      const heading = renderDetailComposeHeading({
        width: contentWidth,
        x: contentX,
        name: sameTask ? view.name || "Agent" : "original task",
        task: sameTask ? view.task : undefined,
        sendable: sameTask && steerable(view),
        empty: compose.empty,
        tooLong: overLimit(compose),
        quiet: size.resizing || !!this.confirmation || waitingForPaste,
        theme: th,
      });
      const hits = draftHits(heading, size.y + body.length, "draft");
      if (inputAvailable && hits.length) paint.chrome = hits;
      body.push(heading.text, compose.input.render(contentWidth)[0] ?? "");
    }
    if (reachable) {
      // A transcript slice can cancel the draft after its rows were reserved.
      const edge = size.edgeY(body.length);
      // Too small to act on an Agent, the panel can still be left.
      const hits = fits
        ? detailChromeHits(footer, edge, contentX, size.y, back.length > 0, layer)
        : draftHits({ escape: footer.escape }, edge, layer);
      if (hits.length) paint.chrome = paint.chrome ? hits.concat(paint.chrome) : hits;
      if (fits && footer.menu && !this.compose && !this.confirmation) paint.menu = runTarget;
    }
    if (menu) {
      const overlay = overlayDetailMenu(
        window,
        menu,
        paint.chrome ?? [],
        contentWidth,
        contentX,
        size.y + back.length,
      );
      body.splice(back.length, window.length, ...overlay.rows);
      paint.chrome = overlay.chrome;
    }
    const title = renderDetailTitle(entry.input, this.options.theme, titleWidth);
    // A transcript read can synchronously paint another Run. Commit the scroll
    // state, reading target and actionable geometry only for the surviving frame.
    if (this.options.visible?.() === false || !current()) return;
    this.bands = nextBands;
    this.painted = total;
    this.scrollOffset = start;
    if (!info) {
      this.pendingToolAnchor = undefined;
      this.transcriptRead =
        source && anchor !== undefined
          ? { source, width: contentWidth, target: runTarget, anchor }
          : undefined;
    }
    this.inlineComposePainted = inFooter;
    this.paintedFooterTabs = footer.tabs;
    this.shownPrompt = layer === "pane" || layer === "info" ? undefined : layer;
    this.displayedRun = runTarget;
    this.paint = paint;
    return {
      title,
      body,
      footer,
      animating,
      scroll: {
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
    };
  }

  retainTranscripts(ids: ReadonlySet<string>): void {
    // A read anchor holds the transcript source even after its mount is gone.
    if (!ids.has(this.selectedAgentId)) this.invalidate();
    this.options.retainTranscripts?.(ids);
  }

  invalidate(): void {
    this.wrapped.clear();
    if (this.retainedResult) this.retainedResult.layout = undefined;
    this.transcriptRead = undefined;
    this.pendingToolAnchor = undefined;
  }

  dispose(): void {
    this.clearHiddenPaint();
    this.invalidate();
    this.retainedResult = undefined;
  }

  private wrap(text: string, width: number): string[] {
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
      if (!this.host.isActive() || this.options.visible?.() === false) return undefined;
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
    if (
      this.retainedResult !== cached ||
      !this.host.isActive() ||
      this.options.visible?.() === false
    )
      return undefined;
    if (cached.layout?.width !== width)
      cached.layout = {
        width,
        rows: renderRetainedRunResult(cached.result, this.options.theme, width),
      };
    return cached.layout.rows;
  }

  protectsFooter(x: number): boolean {
    return (
      this.inlineComposePainted ||
      this.paintedFooterTabs?.some((tab) => x >= tab.from && x < tab.to) === true
    );
  }

  hitAt(
    x: number,
    y: number,
    edge: number,
  ): { dimensions: PaintDimensions; action: DetailAction } | undefined {
    const paint = this.paint;
    if (!paint) return;
    const { dimensions } = paint;
    const matches = (item: { from: number; to: number }) => x >= item.from && x < item.to;
    const hit = paint.chrome?.find((item) => item.y === y && matches(item));
    if (hit?.kind === "runs") {
      if (!this.displayedRun) return;
      return { dimensions, action: { ...hit, kind: "runs", target: this.displayedRun } };
    }
    if (hit) return { dimensions, action: hit };
    if (y !== edge) return;
    if (paint.compose?.action && matches(paint.compose.action))
      return { dimensions, action: { ...paint.compose.action, y, target: paint.compose.target } };
    if (paint.stop && matches(paint.stop.action))
      return { dimensions, action: { ...paint.stop.action, y, target: paint.stop.target } };
  }

  get menuOpen(): boolean {
    return !!this.actionsMenu;
  }

  dismissOutsideMenu(action?: DetailAction): boolean {
    if (
      !this.actionsMenu ||
      (action &&
        ["menu", ...detailMenuActions(this.info, !!this.host.openRuns)].includes(action.kind))
    )
      return false;
    this.escape();
    return true;
  }

  click(action: DetailAction): void {
    if (action.kind === "runs" || !("target" in action)) this.activateChrome(action);
    else if (action.kind === "message") this.requestCompose(action.target);
    else if (action.kind === "confirm") this.confirmStop();
    else if (action.kind === "stop") this.requestStop();
  }

  /** A chrome click: the same transitions as the keys that the chrome names. */
  private activateChrome(hit: ChromeHit): void {
    if (hit.kind === "menu") return this.toggleMenu();
    if (hit.kind === "runs") return this.openRuns();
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
      if (hit.agent_id !== this.selectedAgentId && this.freshEntry(hit.agent_id))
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
    this.host.resetSelection();
    this.retireMenu();
    this.resetStopInteraction();
    this.options.tui.requestRender();
  }

  private toggleMenu(): void {
    if (this.actionsMenu) return this.escape();
    const paint = this.paint,
      target = paint?.menu;
    if (!paint || !target || this.compose || this.confirmation) return;
    const view = this.freshEntry(this.selectedAgentId)?.input.view;
    if (
      this.paint !== paint ||
      paint.menu !== target ||
      this.geometryChanged(paint.dimensions) ||
      !sameRun(target, view)
    )
      return;
    this.replacePrompt();
    this.host.resetSelection();
    this.actionsMenu = { target, dimensions: paint.dimensions, selected: 0 };
    this.options.tui.requestRender();
  }

  /** Only the active page scrolls; pinned observations are separate rows. */
  private window(
    rows: TranscriptFrame | undefined,
    width: number,
    start: number,
    height: number,
    wait?: readonly string[],
  ): string[] {
    const lines = (wait ?? rows?.slice(start, height) ?? ["The transcript is unavailable."]).slice(
      0,
      height,
    );
    if (wait && height && wait.length > height)
      lines[height - 1] = wait.slice(height - 1).join(" ");
    const out = lines.map((row) => {
      const line = truncateToWidth(row, width, "…");
      return wait || !rows ? this.options.theme.fg("muted", line) : line;
    });
    while (out.length < height) out.push("");
    return out;
  }

  private bounds(total: number) {
    const { height, explicit } = this.host.bodyHeight();
    return detailBounds(total, height, explicit, this.bands);
  }

  /** Pure chrome layout. Only render publishes its optional painted action. */
  private footer(
    size: DetailViewport,
    entries: readonly DetailEntry[],
    state?: {
      live: boolean;
      view: HearthRunView;
      below: number;
      available: boolean;
      messaging: boolean;
      menu: boolean;
      hiddenNotes: number;
    },
  ): DetailFooterFrame {
    return renderDetailFooter({
      width: size.edgeWidth,
      x: size.edgeX,
      entries,
      selected: this.selectedAgentId,
      ...(state ?? { view: undefined, below: 0, available: false }),
      showRunsEntry: !!this.host.openRuns && !!state,
      confirming: !!this.confirmation,
      composing: !!this.compose,
      layer: this.escapeLayer(false),
      resizing: size.resizing,
      spinnerFrame: size.frame,
      theme: this.options.theme,
      framed: !!this.options.frame,
      borderLabels: size.borderLabels,
      edges: size.edges,
    });
  }
}
