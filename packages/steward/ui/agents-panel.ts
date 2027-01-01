import { truncateToWidth, visibleWidth, type OverlayHandle } from "@earendil-works/pi-tui";
import {
  createBackdropDismiss,
  createCenteredPanel,
  createPanelCloseControl,
  createPanelTextSelection,
  onPanelAppearanceChange,
  panelChrome,
  type CenteredResize,
  type ResizeMouse,
} from "../../joinery/controls.ts";
import { AgentDetailView, type AgentDetailOptions, type DetailAction } from "./agent-detail.ts";
import {
  AGENTS_PANEL_INSET,
  MIN_VIEWPORT,
  agentsPanelLayout,
  geometryChanged,
  renderAgentsPanelFrame,
  type AgentsPanelContent,
  type AgentsPanelViewport,
  type PaintDimensions,
} from "./agents-panel-layout.ts";
import { sameRun } from "./run-presentation.ts";
import { RunsView, type RunsSource } from "./runs.ts";
import type { RunsHit } from "./runs-layout.ts";

export { canResumeDraft } from "./agent-detail.ts";

const DOCKED_HEIGHT_PCT = 70;
export const FLOATING_PANEL_HEIGHT_PCT = 84;
export const FLOATING_PANEL_MIN_WIDTH = 40;

export interface AgentsPanelOptions extends AgentDetailOptions {
  initialAgentId: string;
  runsSource?: RunsSource;
  resumeRunsView?: RunsView;
  /** Roster availability for the return hint, not authority for a click or Esc. */
  hasAgents?: () => boolean;
  /** Revoke this mount's actions before retiring its gestures. */
  onBlur?: () => void;
  /** A popup may own the keyboard while this panel stays on screen. */
  pointerBlocked?: () => boolean;
  /** Cheap data invalidation hint, independent of animation and elapsed time. */
  revision?: () => unknown;
  invalidate?: () => void;
  done(): void;
  /** Only the coordinator's fullscreen centered mount enables resizing. */
  centeredResize?: boolean;
}

interface PanelMouseEvent extends ResizeMouse {
  wheelDelta?: number;
}
type PanelAction = DetailAction | RunsHit;
interface AgentsPanelHit {
  dimensions: PaintDimensions;
  action: PanelAction;
}
interface AgentsPanelPress {
  event: PanelMouseEvent;
  hit: AgentsPanelHit;
  state: "held" | "released" | "cancelled";
}
const sameAction = (a: PanelAction, b: PanelAction): boolean =>
  a.kind === b.kind &&
  (a.kind !== "runs-action" || (b.kind === "runs-action" && a.op === b.op)) &&
  (!("layer" in a) || ("layer" in b && a.layer === b.layer)) &&
  (!("target" in a) || ("target" in b && sameRun(a.target, b.target))) &&
  (!("agent_id" in a) || ("agent_id" in b && a.agent_id === b.agent_id));
function canRepeat(first: PanelAction | undefined, action: PanelAction): boolean {
  if (!first) return false;
  // Each press still has to match its exact Run on release. Across clicks an
  // arrow keeps its direction but can point to the next Run after repaint.
  if (action.kind === "runs-action") {
    const { op } = action;
    return (
      first.kind === "runs-action" &&
      first.op === op &&
      (op === "up" || op === "down" || op === "left" || op === "right")
    );
  }
  return (
    !("target" in action) &&
    action.kind !== "escape" &&
    action.kind !== "send" &&
    sameAction(first, action)
  );
}
const sameCell = (a: PanelMouseEvent, b: PanelMouseEvent): boolean =>
  a.x === b.x && a.y === b.y && a.screenX === b.screenX && a.screenY === b.screenY;

/** One Alt+A surface. Regular Pi docks it through ui.custom so an overlay
 * can't get baked into scrollback. Fullscreen Pi mounts it on the renderer. */
export class AgentsPanel {
  private closed = false;
  // Direct Runs has no Agent Detail to return to, even after a new admission.
  private agentDetailView?: AgentDetailView;
  private activeRunsView?: RunsView;
  private runsEntryHeight = 0;
  private runsPaint?: { dimensions: PaintDimensions; hits: RunsHit[] };
  private renderEpoch = 0;
  private paintedWidth = 0;
  private paintedBodyRows = 0;
  private layout: ReturnType<typeof agentsPanelLayout>;
  private readonly unwatchBorderLabels: () => void;
  /** Null means the press missed every action; undefined permits click-only hosts. */
  private pointerPress: AgentsPanelPress | null | undefined;
  private firstClick?: PanelAction;
  private clickedCell?: PanelMouseEvent;
  private menuDismissPress = false;
  private frame = 0;
  private animating = false;
  private renderedRevision: unknown;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly backdrop = createBackdropDismiss();
  private overlay?: OverlayHandle;
  private unwatchBackdrop?: () => void;
  private readonly closeHover: ReturnType<typeof createPanelCloseControl>;
  private readonly textSelection: ReturnType<typeof createPanelTextSelection>;
  readonly resize?: CenteredResize;

  constructor(private readonly options: AgentsPanelOptions) {
    this.textSelection = createPanelTextSelection({ host: options.tui, component: this });
    this.layout = agentsPanelLayout(!!options.frame);
    this.activeRunsView =
      options.resumeRunsView ??
      (!options.initialAgentId && options.runsSource
        ? new RunsView(options.runsSource, "")
        : undefined);
    if (!this.activeRunsView || options.initialAgentId)
      this.agentDetailView = this.createAgentDetail(options.initialAgentId);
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
        minWidth: FLOATING_PANEL_MIN_WIDTH,
        independentAxes: true, // Widening a short transcript shouldn't cap its later growth.
        get minHeight() {
          return panelChrome.layout({ framed: true }).rows + MIN_VIEWPORT + 1;
        },
        changed: () => this.resetGeometry(),
      });
    }
    this.unwatchBorderLabels = onPanelAppearanceChange(() => {
      if (this.closed) return;
      this.layout = agentsPanelLayout(!!options.frame);
      this.resize?.reset();
      this.resetGeometry();
    });
    this.timer = setInterval(() => {
      if (this.closed) return;
      if (options.visible?.() === false) {
        this.cancelPointerPress();
        this.clearHiddenPaint();
        return;
      }
      const revision = options.revision?.();
      if (
        !this.agentDetailView?.staleStopPaint() &&
        !this.animating &&
        revision !== undefined &&
        revision === this.renderedRevision
      )
        return;
      this.frame++;
      options.tui.requestRender();
    }, 120);
  }

  private createAgentDetail(agentId: string) {
    const { runsSource } = this.options;
    return new AgentDetailView(
      this.options,
      {
        isActive: () => !this.closed && !this.activeRunsView,
        dismiss: () => this.dismiss(),
        openRuns: runsSource
          ? (selectedAgentId, target) => {
              this.activeRunsView = new RunsView(runsSource, selectedAgentId, target);
              this.runsEntryHeight = this.paintedBodyRows + this.layout.rows;
              this.resetPointerPaint(false);
              this.options.tui.requestRender();
            }
          : undefined,
        cancelPress: () => this.cancelPointerPress(),
        resetSelection: () => this.textSelection.reset(),
        dispatchInput: (data) => this.handleInput(data),
        resizeInput: (data) => this.resize?.input(data) ?? false,
        bodyHeight: () => ({
          height: this.heightBudget() - this.layout.rows,
          explicit: this.resize?.height !== undefined,
        }),
      },
      agentId,
    );
  }

  get runsView(): RunsView | undefined {
    return this.activeRunsView;
  }

  /** Runs can stay open long after the last Agent Detail paint. */
  retainTranscripts(ids: ReadonlySet<string>): void {
    this.agentDetailView?.retainTranscripts(ids);
  }

  /** An explicit roster click can enter Agent Detail even from direct Runs. */
  activate(agentId: string): void {
    if (this.closed) return;
    const entries = (this.options.freshSnapshot ?? this.options.snapshot)();
    if (!entries.some((entry) => entry.agent_id === agentId)) return;
    if (this.activeRunsView) return this.leaveRuns(agentId);
    if (!this.agentDetailView?.selectAgent(agentId)) return this.dismiss();
    this.options.tui.requestRender();
  }

  private leaveRuns(agentId?: string): void {
    if (
      !agentId &&
      (!this.agentDetailView || !(this.options.freshSnapshot ?? this.options.snapshot)().length)
    )
      return this.dismiss();
    this.activeRunsView = undefined;
    this.resetPointerPaint(false);
    if (this.agentDetailView) {
      this.agentDetailView.resetViewport();
      if (agentId) this.agentDetailView.selectAgent(agentId);
    } else if (agentId) {
      this.agentDetailView = this.createAgentDetail(agentId);
      this.options.onSelect?.(agentId);
    }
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
      if (!this.closed) this.options.onBlur?.();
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

  /** A deliberate close discards the draft. A permission yield only disposes the panel. */
  private dismiss(): void {
    if (this.closed || this.options.visible?.() === false) return;
    this.closed = true;
    this.resetStopInteraction();
    this.agentDetailView?.discardDraft();
    this.resetCloseHover();
    this.options.done();
  }

  resetStopInteraction(): void {
    this.agentDetailView?.resetStopInteraction();
  }

  resetCloseHover(render = true): void {
    this.resize?.reset();
    this.resetPointerPaint(render);
  }

  private resetGeometry(): void {
    this.resetPointerPaint(false);
    this.agentDetailView?.resetViewport();
    this.paintedBodyRows = 0;
    this.options.tui.requestRender();
  }

  private resetPointerPaint(render: boolean): void {
    this.renderEpoch++;
    this.cancelPointerPress();
    this.runsPaint = undefined;
    this.agentDetailView?.resetPointerPaint();
    this.textSelection.reset();
    this.menuDismissPress = false;
    this.paintedWidth = 0;
    this.closeHover.reset(render);
  }

  private clearHiddenPaint(): void {
    this.runsPaint = undefined;
    this.agentDetailView?.clearHiddenPaint();
  }

  handleInput(data: string): void {
    if (this.closed || this.overlay?.isFocused?.() === false) return;
    // A paste can outlive its draft. Its tail isn't input to either view.
    data = this.agentDetailView?.afterStrayPaste(data) ?? data;
    if (!data) return;
    this.cancelPointerPress();
    this.textSelection.reset();
    if (this.options.visible?.() === false) return this.clearHiddenPaint();
    if (!this.activeRunsView) return this.agentDetailView?.input(data);
    if (this.resize?.input(data)) return;
    this.runsPaint = undefined;
    if (this.activeRunsView.input(data) === "exit") return this.leaveRuns();
    this.options.tui.requestRender();
  }

  handleMouse(event: PanelMouseEvent): { handled: boolean; capture?: boolean } | undefined {
    if (this.options.pointerBlocked?.()) {
      this.cancelPointerPress();
      this.closeHover.cancel();
      this.resize?.reset();
      return { handled: true };
    }
    const visible = this.options.visible?.() !== false;
    if (event.type === "press") {
      this.pointerPress = null;
      this.menuDismissPress = false;
    } else if (event.type === "drag" || event.type === "wheel") this.cancelPointerPress();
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
    if (this.closed) return;
    if (!visible) {
      if (event.type === "click") this.pointerPress = undefined;
      else this.cancelPointerPress();
      this.clearHiddenPaint();
      return;
    }
    if (!this.activeRunsView) this.agentDetailView?.retireStopPaint();
    if (event.type === "click" && this.menuDismissPress) {
      this.menuDismissPress = false;
      this.pointerPress = undefined;
      return { handled: true };
    }
    if (event.type === "release" || event.type === "press" || event.type === "click")
      return this.handlePointerAction(event);
    if (event.type !== "wheel") return;
    // Pi has already applied the wheel step and Alt multiplier.
    const delta = event.wheelDelta ?? 0;
    if (!this.activeRunsView)
      return this.agentDetailView?.scroll(delta) ? { handled: true } : undefined;
    this.textSelection.reset();
    this.runsPaint = undefined;
    this.activeRunsView.scroll(delta);
    this.options.tui.requestRender();
    return { handled: true };
  }

  private emptyFrame(width: number): string[] {
    this.resetCloseHover(false);
    this.clearHiddenPaint();
    this.agentDetailView?.resetViewport();
    this.paintedBodyRows = 0;
    return this.resize?.paint([], width) ?? [];
  }

  render(width: number): string[] {
    const epoch = ++this.renderEpoch;
    this.clickedCell = undefined;
    this.runsPaint = undefined;
    this.paintedBodyRows = 0;
    this.animating = false;
    const { tui, frame, theme } = this.options;
    const inner = frame ? width - 2 : width;
    const chrome = frame ? panelChrome.labelWidth(width, "bottom") : inner;
    const budget = this.heightBudget();
    if (
      this.closed ||
      this.options.visible?.() === false ||
      !Number.isFinite(width) ||
      width < 12 ||
      inner < 10 ||
      chrome < 8 ||
      (Number.isFinite(tui.terminal.rows) && budget < this.layout.rows + 1)
    )
      return this.emptyFrame(width);
    this.paintedWidth = frame ? width : 0;
    this.renderedRevision = this.options.revision?.();
    const { columns, rows } = tui.terminal;
    const dimensions = { columns, rows, width };
    const x = frame ? AGENTS_PANEL_INSET : 0;
    const size: AgentsPanelViewport = {
      width: width - x * 2,
      height: budget - this.layout.rows,
      titleWidth: this.resize
        ? this.resize.titleWidth(width)
        : frame
          ? panelChrome.labelWidth(width, "top", true)
          : chrome,
      edgeWidth: chrome,
      x,
      y: this.layout.bodyY,
      edgeX: this.layout.edgeX,
      edgeY: this.layout.edgeY,
    };
    const explicit = this.resize?.height !== undefined;
    const runsView = this.activeRunsView;
    let content: AgentsPanelContent | undefined;
    if (runsView) {
      // A nested repaint can still need the same result read, even in a newer epoch.
      const isActive = () =>
        !this.closed && this.activeRunsView === runsView && this.options.visible?.() !== false;
      const minHeight = explicit
        ? size.height
        : Math.max(7, this.runsEntryHeight - this.layout.rows);
      const result = runsView.render(
        { ...size, minHeight, isActive, isCurrent: () => epoch === this.renderEpoch },
        theme,
        this.frame,
        !!this.agentDetailView &&
          (this.options.hasAgents?.() ?? this.options.snapshot().length > 0),
      );
      if (this.activeRunsView !== runsView || this.closed) return [];
      if (epoch !== this.renderEpoch) {
        // A nested render can miss a page while the outer read owns the cursor.
        if (!this.runsPaint && isActive()) tui.requestRender();
        return [];
      }
      if (!result || this.options.visible?.() === false) return this.emptyFrame(width);
      if (Number.isFinite(columns) && width <= columns && !this.resize?.modal)
        this.runsPaint = { dimensions, hits: result.hits };
      content = { ...result, footer: { text: this.resize?.modal ? "" : result.footer } };
    } else {
      const { backdrop, resize } = this;
      const isCurrent = () => epoch === this.renderEpoch && !this.closed && !this.activeRunsView;
      content = this.agentDetailView?.render({
        ...size,
        dimensions,
        explicit,
        isCurrent,
        borderLabels: this.layout.bottom.placement === "border",
        get focused() {
          return resize ? backdrop.focused : undefined;
        },
        get resizing() {
          return !!resize?.modal;
        },
        get edges() {
          return resize?.edges;
        },
        frame: this.frame,
      });
      if (!isCurrent()) return [];
      if (!content) return this.emptyFrame(width);
    }
    this.paintedBodyRows = content.body.length;
    this.animating = content.animating;
    return this.dress(content, width);
  }

  invalidate(): void {
    this.resetCloseHover();
    this.resetStopInteraction();
    this.agentDetailView?.invalidate();
    this.options.invalidate?.();
  }
  dispose(): void {
    this.closed = true;
    this.resize?.reset();
    this.unwatchBorderLabels();
    this.closeHover.dispose();
    this.textSelection.dispose();
    clearInterval(this.timer);
    this.agentDetailView?.dispose();
    this.agentDetailView = undefined;
    this.activeRunsView = undefined;
    this.runsPaint = undefined;
    this.detachBackdrop();
  }

  private footerExcludesResize(event: PanelMouseEvent): boolean {
    const { x, y } = event;
    if (
      event.type !== "press" ||
      this.layout.bottom.placement !== "border" ||
      y !== this.layout.edgeY(this.paintedBodyRows) ||
      x === undefined ||
      x <= 0 ||
      x >= this.paintedWidth - 1
    )
      return false;
    return this.activeRunsView
      ? !!this.runsPaint?.hits.some((hit) => hit.y === y && x >= hit.from && x < hit.to)
      : !!this.agentDetailView?.protectsFooter(x);
  }

  private cancelPointerPress(): void {
    if (this.pointerPress) this.pointerPress.state = "cancelled";
    if (this.firstClick?.kind === "runs-action") this.firstClick = undefined;
  }

  private pointerHit(event: PanelMouseEvent, native: boolean): AgentsPanelHit | undefined {
    const { x, y, width, screenX, screenY } = event;
    if (x === undefined || y === undefined) return;
    // Pi retargets captured events using the press-time origin. A centered
    // overlay may have moved since then even if the terminal did not resize.
    if (native && this.overlay) {
      if (typeof this.overlay.getBounds !== "function") return;
      const bounds = this.overlay.getBounds();
      if (!bounds || bounds.col + x !== screenX || bounds.row + y !== screenY) return;
    }
    let hit: AgentsPanelHit | undefined;
    if (this.activeRunsView) {
      const paint = this.runsPaint;
      const action = paint?.hits.find((item) => item.y === y && x >= item.from && x < item.to);
      if (paint && action) hit = { dimensions: paint.dimensions, action };
    } else hit = this.agentDetailView?.hitAt(x, y, this.layout.edgeY(this.paintedBodyRows));
    if (hit && !geometryChanged(this.options.tui.terminal, hit.dimensions, width)) return hit;
  }

  private handlePointerAction(event: PanelMouseEvent): { handled: true } | undefined {
    const press = this.pointerPress;
    const native =
      "mousePressTarget" in this.options.tui &&
      (event.screenX !== undefined || event.screenY !== undefined);
    const hit = this.pointerHit(event, native);
    // A spent control may still be visible. Don't let its next press start a
    // separate text selection click count before the frame is repainted.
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
      if (geometryChanged(this.options.tui.terminal, press.hit.dimensions, hit.dimensions.width))
        return false;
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
      // A selection press can yield a native click on a newly painted control
      // without a release here. Only click-only hosts may skip the press.
      const stale =
        press === null || (press && !matchesPress()) || (native && press?.state !== "released");
      if ((event.clickCount ?? 1) === 1) {
        const first = !native && press === undefined ? hit?.action : press?.hit.action;
        // An Agent tab can retry the original Agent; a relative arrow cannot
        // advance from a cancelled press that never moved the selection.
        this.firstClick = stale && first?.kind === "runs-action" ? undefined : first;
      }
      if (stale) return;
    }
    const action = event.button === "left" ? hit?.action : undefined;
    if (
      !this.activeRunsView &&
      action?.kind !== "runs-action" &&
      this.agentDetailView?.dismissOutsideMenu(action)
    ) {
      this.firstClick = undefined;
      this.clickedCell = event;
      this.menuDismissPress = event.type === "press";
      return { handled: true };
    }
    if (!hit || !action) return;
    if (event.type === "press") {
      this.pointerPress = { event: { ...event }, hit, state: "held" };
      return { handled: true };
    }
    if ((event.clickCount ?? 1) !== 1 && !canRepeat(this.firstClick, action))
      return { handled: true };
    this.clickedCell = event;
    if (action.kind === "runs-action") {
      this.textSelection.reset();
      this.runsPaint = undefined;
      if (this.activeRunsView?.click(action) === "exit") this.leaveRuns();
      else this.options.tui.requestRender();
    } else if (!this.activeRunsView) this.agentDetailView?.click(action);
    return { handled: true };
  }

  private dress({ title, body, footer, scroll }: AgentsPanelContent, width: number): string[] {
    const height = body.length + this.layout.rows;
    this.textSelection.paint(
      this.options.frame && !this.agentDetailView?.menuOpen && !this.resize?.modal
        ? panelChrome.textRect(width, height, {
            inset: AGENTS_PANEL_INSET,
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
      height,
    );
    if (!this.options.frame) {
      const edge = footer.text;
      const text =
        typeof edge === "string"
          ? edge
          : edge.left +
            " ".repeat(Math.max(0, width - visibleWidth(edge.left) - visibleWidth(edge.right))) +
            edge.right;
      return [title, ...body, text].map((line) => truncateToWidth(line, width, "…"));
    }
    const lines = renderAgentsPanelFrame(this.options.theme, {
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

  private heightBudget(): number {
    const explicit = this.resize?.height;
    if (explicit !== undefined) return explicit;
    const rows = this.options.tui.terminal.rows;
    const pct = this.options.frame ? FLOATING_PANEL_HEIGHT_PCT : DOCKED_HEIGHT_PCT;
    return Number.isFinite(rows) ? Math.max(0, Math.floor((rows * pct) / 100)) : 0;
  }
}
