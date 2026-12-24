import type {
  OverlayHandle,
  OverlayOptions,
  TUI,
  TuiMouseEvent,
  TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  centeredPanelOptions,
  createBackdropDismiss,
  createCenteredPanel,
  createClickTargets,
  createPanelCloseControl,
  createPanelTextSelection,
  dialogHasKeyboard,
  fitKeyHints,
  fitPanelEdge,
  fitTabs,
  movingKey,
  onPanelAppearanceChange,
  panelAppearance,
  panelChrome,
  scrollThumb,
  type ClickTarget,
  type FrameEdges,
  type KeyHint,
} from "../joinery/controls.ts";
import {
  statsHaveGaps,
  statsNotes,
  statsRows,
  statsStatus,
  type StatsDashboardSnapshot,
  type StatsTheme,
  type Tab,
} from "./stats-rows.ts";

export { statsSummary, type StatsDashboardSnapshot } from "./stats-rows.ts";

export interface StatsViewOptions {
  tui: TUI;
  theme: StatsTheme;
  /** Enabled only by the owner of the centered fullscreen overlay. */
  centeredResize?: boolean;
  /** Read at paint time. The owner, rather than this component, owns refresh. */
  snapshot: () => StatsDashboardSnapshot;
  close: () => void;
}

const TABS = [
  ["Overview", "Ovr", "O"],
  ["Models", "Mod", "M"],
  ["Tools", "Tool", "T"],
] as const;
const VIEWS: readonly Tab[] = [0, 1, 2];
const TITLE = "Stats";
const MAIN_TITLE = `${TITLE} · main session`;
const SOURCE_TITLE = `${MAIN_TITLE} + sources`;

export function statsTitle(snapshot: StatsDashboardSnapshot | undefined): string {
  return snapshot ? (snapshot.sources ? SOURCE_TITLE : MAIN_TITLE) : TITLE;
}

/** Tab row and divider, in addition to the shared top and bottom bands. */
const TAB_ROWS = 2;
const STATUS_GAP = 2;
const MIN_WIDTH = 40;
// Pi can clamp below minWidth. Allow seven cells each for a name and age,
// their two-cell gap and the four cells of frame and padding.
const MIN_TABLE_WIDTH = 20;
const AUTO_HEIGHT_PERCENT = 75;
const TOO_SMALL = "Enlarge the terminal to see Stats.";
const BODY_X = 2;
const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

/** A separate, keyboard-owning view for main session and source observations. */
export class StatsView {
  private tab: Tab = 0;
  /** Per-tab positions survive refreshes and a trip through another tab. */
  private readonly offsets: [number, number, number] = [0, 0, 0];
  /** The notes page of this tab covers its tables. */
  private showingNotes = false;
  private notesOffset = 0;
  /** Only a painted view has figures to explain. */
  private hasNotes = false;
  private disposed = false;
  private readonly backdrop = createBackdropDismiss();
  private readonly closeHover: ReturnType<typeof createPanelCloseControl>;
  private readonly resize?: ReturnType<typeof createCenteredPanel>;
  private readonly selection: ReturnType<typeof createPanelTextSelection>;
  private readonly unwatchBorderLabels: () => void;
  private paintedViewport = 0;
  private paintedMaxScroll = 0;
  private readonly targets = createClickTargets();
  /** Widest content seen while open; see `preferredWidth`. */
  private wanted = 0;
  private frameSnapshot?: {
    value: StatsDashboardSnapshot | undefined;
    phase: "pre-render" | "post-render";
  };

  constructor(private readonly options: StatsViewOptions) {
    this.closeHover = createPanelCloseControl({
      host: options.tui,
      requestRender: () => options.tui.requestRender(),
    });
    this.selection = createPanelTextSelection({ host: options.tui, component: this });
    if (options.centeredResize) {
      this.resize = createCenteredPanel({
        backdrop: this.backdrop,
        terminal: () => ({
          columns: options.tui.terminal.columns ?? 0,
          rows: options.tui.terminal.rows,
        }),
        host: options.tui,
        theme: options.theme,
        requestRender: () => options.tui.requestRender(),
        minWidth: MIN_WIDTH,
        get minHeight() {
          return panelChrome.layout({ framed: true }).rows + TAB_ROWS + 1;
        },
        changed: () => this.retirePaintedGeometry(),
      });
    }
    this.unwatchBorderLabels = onPanelAppearanceChange(() => {
      this.resize?.reset();
      this.retirePaintedGeometry();
    });
  }

  overlayOptions(): OverlayOptions {
    const width = () =>
      this.measureWidth(Math.floor((this.options.tui.terminal.columns ?? 0) * 0.85), true);
    return centeredPanelOptions(() => this.resize, {
      get width() {
        return width();
      },
      minWidth: MIN_WIDTH,
      maxHeight: `${AUTO_HEIGHT_PERCENT}%`,
    });
  }

  private frameSize(columns: number) {
    const { borderLabels } = panelAppearance();
    const layout = panelChrome.layout({ framed: true }, borderLabels);
    const exactHeight = this.resize?.height;
    const rows = Math.max(0, Math.floor(finite(this.options.tui.terminal.rows) ?? 0));
    const chrome = layout.rows + TAB_ROWS;
    const budget = exactHeight ?? Math.floor((rows * AUTO_HEIGHT_PERCENT) / 100);
    return {
      borderLabels,
      layout,
      exactHeight,
      chrome,
      budget,
      compact: columns < MIN_TABLE_WIDTH || budget <= chrome,
    };
  }

  /** Hug the widest tab seen while open, up to the terminal's limit. */
  preferredWidth(max: number): number {
    return this.measureWidth(max, false);
  }

  private measureWidth(max: number, shareFrameSnapshot: boolean): number {
    const limit = Math.max(1, Math.floor(finite(max) ?? 1));
    if (this.disposed) return limit;
    // Pi asks for width even when there is no room for a table.
    if (this.frameSize(limit).compact) return Math.min(limit, Math.max(MIN_WIDTH, this.wanted));
    const snapshot = shareFrameSnapshot ? this.takeFrameSnapshot(false) : this.readSnapshot();
    const figures = VIEWS.flatMap((tab) => statsRows(this.options, snapshot, tab, limit - 4));
    const tabs = this.fitTabs(Infinity).width;
    this.wanted = Math.max(
      this.wanted,
      4 + figures.reduce((widest, line) => Math.max(widest, visibleWidth(line)), 0),
      4 +
        tabs +
        (snapshot
          ? STATUS_GAP + visibleWidth(statsStatus(this.options.theme, snapshot, "measure"))
          : 0),
      // `╭─`, the padded title, one rule column and the five-cell ` ✕ ─╮` close tail.
      2 + visibleWidth(statsTitle(snapshot)) + 2 + 1 + 5,
    );
    return Math.min(limit, this.wanted);
  }

  get focused(): boolean {
    return this.backdrop.focused;
  }
  set focused(value: boolean) {
    const wasFocused = this.backdrop.focused;
    this.backdrop.focused = value;
    if (wasFocused && !value) {
      this.closeHover.cancel();
      this.targets.cancel();
      this.resize?.reset();
    }
  }
  attachBackdrop(handle: OverlayHandle): () => void {
    return this.backdrop.attach(this.options.tui, handle, this.options.close);
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    this.targets.cancel();
    if (this.resize?.input(data)) return;
    if (matchesKey(data, "escape")) return this.back();
    for (const tab of VIEWS) if (matchesKey(data, `${tab + 1}` as "1")) return this.select(tab);
    const move = movingKey(data);
    if (matchesKey(data, "tab") || move === "right") return this.cycle(1);
    if (matchesKey(data, "shift+tab") || move === "left") return this.cycle(-1);
    if (matchesKey(data, "n") || matchesKey(data, "shift+n")) return this.openNotes();
    if (this.paintedViewport === 0) return;

    if (move === "home") return this.scrollTo(0);
    if (move === "end") return this.scrollTo(this.paintedMaxScroll);
    if (move === "up") return this.scrollBy(-1);
    if (move === "down") return this.scrollBy(1);
    if (move === "pageUp") return this.scrollBy(-this.paintedViewport);
    if (move === "pageDown") return this.scrollBy(this.paintedViewport);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const blocked = dialogHasKeyboard(this.options.tui);
    const { clicked } = this.targets.mouse(event, () => !blocked && !this.disposed);
    if (blocked) {
      this.targets.cancel();
      return event.type === "press" || event.type === "wheel" ? { handled: true } : undefined;
    }
    const resize = this.resize?.mouse(event);
    if (resize) return resize;
    // Eligibility is a flag, not a gate: the control still observes the event
    // so it can cancel an in-progress gesture the view would reject.
    const close = this.closeHover.mouse(event, !this.disposed);
    if (close) {
      if (close.close) this.finish();
      return { handled: true };
    }
    if (this.disposed) return undefined;
    if (event.type === "wheel") {
      const delta = finite(event.wheelDelta);
      if (delta !== undefined && delta !== 0) this.scrollBy(Math.trunc(delta));
      // Keep a wheel over this modal view out of the transcript behind it.
      return { handled: true };
    }
    if (clicked) clicked.run();
    else if (event.type !== "click" || event.button !== "left") return undefined;
    return { handled: true };
  }

  render(width: number): string[] {
    if (this.disposed) return [];
    const columns = Math.max(0, Math.floor(finite(width) ?? 0));
    const { borderLabels, layout, exactHeight, chrome, budget, compact } = this.frameSize(columns);
    this.forgetPage();
    this.hasNotes = false;
    if (columns === 0 || budget === 0) {
      this.frameSnapshot = undefined;
      this.closeHover.paint(columns, false, 0);
      this.selection.paint(undefined);
      this.resize?.paint([], columns);
      return [];
    }
    if (compact) {
      this.frameSnapshot = undefined;
      this.resize?.paint([], columns);
      const height = exactHeight ?? Math.min(budget, chrome);
      return this.compact(columns, height, exactHeight !== undefined, borderLabels);
    }
    const snapshot = this.takeFrameSnapshot(true);
    this.hasNotes = !!snapshot;
    const inner = columns - 4;
    const body = (tab: Tab): string[] => statsRows(this.options, snapshot, tab, inner);
    // An untouched box hugs its longest tab, and its notes scroll within that. A
    // user-sized box instead fills its requested height even when every tab
    // could fit in fewer rows.
    const bodies = exactHeight === undefined ? VIEWS.map(body) : undefined;
    const content = this.showingNotes
      ? statsNotes(this.options, snapshot, this.tab, inner)
      : (bodies?.[this.tab] ?? body(this.tab));
    const viewport = bodies
      ? Math.max(1, Math.min(budget - chrome, Math.max(...bodies.map((lines) => lines.length))))
      : budget - chrome;
    const maxScroll = Math.max(0, content.length - viewport);
    const offset = Math.min(this.offset, maxScroll);
    this.offset = offset;
    this.paintedViewport = viewport;
    this.paintedMaxScroll = maxScroll;
    this.closeHover.paint(columns, true, viewport + chrome);

    const edges = this.resize?.edges;
    // Leave a space and one rule cell before maximize so the border still
    // offers a top-edge resize handle after the title.
    const titleBudget = this.resize
      ? this.resize.titleWidth(columns) - 2
      : panelChrome.labelWidth(columns, "top", true, borderLabels);
    const title =
      [statsTitle(snapshot), snapshot?.sources ? "Stats · main + sources" : "Stats · main"].find(
        (label) => visibleWidth(label) <= titleBudget,
      ) ?? TITLE;
    const lines = this.top(columns, title, borderLabels, edges);
    const tabRow = lines.length;
    lines.push(this.tabs(columns, snapshot, tabRow, edges));
    lines.push(panelChrome.rule(this.options.theme, columns, "divider", { edges }));
    const thumb = scrollThumb(this.options.theme, {
      offset,
      height: viewport,
      total: content.length,
    });
    for (let index = 0; index < viewport; index++)
      lines.push(this.row(content[offset + index] ?? "", columns, edges, thumb(index)));
    const hintsY = lines.length + layout.bottom.labelY;
    lines.push(...this.bottomRows(columns, hintsY, borderLabels, edges, snapshot, maxScroll > 0));
    const fitted = lines.map((line) => this.fit(line, columns));
    const frame = this.resize?.paint(fitted, columns, visibleWidth(title)) ?? fitted;
    this.selection.paint(
      this.resize?.modal
        ? undefined
        : panelChrome.textRect(
            columns,
            lines.length,
            { inset: BODY_X, top: tabRow + TAB_ROWS },
            borderLabels,
          ),
      `${this.tab}:${this.showingNotes}:${offset}`,
    );
    return frame;
  }

  /** A theme change retires the selection but not the painted controls. */
  invalidate(): void {
    this.frameSnapshot = undefined;
    this.closeHover.reset(false);
    this.selection.reset();
    if (!this.disposed) this.options.tui.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.frameSnapshot = undefined;
    for (const retire of [
      () => this.resize?.reset(),
      () => this.unwatchBorderLabels(),
      () => this.closeHover.dispose(),
      () => this.selection.dispose(),
    ]) {
      try {
        retire();
      } catch {
        // A retiring renderer may reject redraw. Still detach every observer.
      }
    }
    this.forgetPage();
  }

  /** Retires painted hit geometry without touching retained tab/scroll state. */
  private retirePaintedGeometry(): void {
    this.targets.cancel();
    this.forgetPage();
    this.invalidate();
  }

  /** Until the next paint nothing can be clicked, and how far to scroll is unknown. */
  private forgetPage(): void {
    this.targets.clear();
    this.paintedViewport = this.paintedMaxScroll = 0;
  }

  /** The screen still shows the page before this one. */
  private turned(): void {
    this.forgetPage();
    this.options.tui.requestRender();
  }

  private finish(): void {
    if (this.disposed) return;
    this.dispose();
    this.options.close();
  }

  /** Close one layer: the notes return to the same rows of their view. */
  private back(): void {
    if (!this.showingNotes) return this.finish();
    this.showingNotes = false;
    this.turned();
  }

  private openNotes(): void {
    if (this.disposed || this.showingNotes || !this.hasNotes) return;
    this.showingNotes = true;
    this.notesOffset = 0;
    this.turned();
  }

  private cycle(step: 1 | -1): void {
    this.select(((this.tab + step + VIEWS.length) % VIEWS.length) as Tab);
  }

  /** Another view has its own notes, so a switch leaves them. */
  private select(next: Tab): void {
    if (this.disposed || (next === this.tab && !this.showingNotes)) return;
    this.tab = next;
    this.showingNotes = false;
    this.turned();
  }

  private get offset(): number {
    return this.showingNotes ? this.notesOffset : this.offsets[this.tab];
  }
  private set offset(value: number) {
    if (this.showingNotes) this.notesOffset = value;
    else this.offsets[this.tab] = value;
  }

  private scrollBy(delta: number): void {
    this.scrollTo(this.offset + delta);
  }

  private scrollTo(next: number): void {
    if (this.disposed || this.paintedViewport === 0) return;
    const offset = Math.max(0, Math.min(this.paintedMaxScroll, Math.floor(next)));
    if (offset === this.offset) return;
    this.offset = offset;
    this.options.tui.requestRender();
  }

  private takeFrameSnapshot(forRender: boolean): StatsDashboardSnapshot | undefined {
    const current = this.frameSnapshot;
    if (current?.phase === "pre-render") {
      if (forRender) current.phase = "post-render";
      return current.value;
    }
    if (!forRender && current?.phase === "post-render") {
      this.frameSnapshot = undefined;
      return current.value;
    }
    const value = this.readSnapshot();
    this.frameSnapshot = { value, phase: forRender ? "post-render" : "pre-render" };
    const frame = this.frameSnapshot;
    queueMicrotask(() => {
      if (this.frameSnapshot === frame) this.frameSnapshot = undefined;
    });
    return value;
  }

  private readSnapshot(): StatsDashboardSnapshot | undefined {
    try {
      return this.options.snapshot();
    } catch {
      // The view deliberately reports no exception text: a provider/tool may
      // have placed sensitive text in it, and statistics are not an error log.
      return undefined;
    }
  }

  private compact(width: number, budget: number, exactHeight: boolean, labels: boolean): string[] {
    this.selection.paint(undefined);
    const { theme } = this.options;
    const layout = panelChrome.layout({ framed: true }, labels);
    const full = budget >= layout.rows && !!panelChrome.closeHit(width, labels);
    this.closeHover.paint(width, full, budget);
    const lines: string[] = [];
    if (full) {
      const title = labels && budget === layout.rows ? "Stats · Enlarge terminal" : TITLE;
      lines.push(...this.top(width, title, labels));
      // At exactly six inset rows, use the adjacent dividers' first row for the message.
      if (!labels && budget === layout.rows) lines.pop();
      const bottom = this.bottomRows(width, budget - layout.footerFromBottom, labels);
      if (lines.length + bottom.length < budget)
        lines.push(this.row(theme.fg("muted", TOO_SMALL), width));
      while (lines.length + bottom.length < budget) lines.push(this.row("", width));
      lines.push(...bottom);
    } else {
      // No room for both bands. The visible Esc stays live on the message row.
      const framed = budget >= 3 && width >= 7;
      const inset = framed ? BODY_X : 0;
      const room = width - 2 * inset;
      const hint = fitKeyHints(theme, room, this.hints(undefined, false));
      this.targets.add(inset, framed ? 1 : 0, hint.areas);
      const remaining = room - hint.width - 2;
      const text = remaining >= TOO_SMALL.length ? TOO_SMALL : "Enlarge terminal.";
      const message = hint.text + (remaining > 0 ? "  " + theme.fg("muted", text) : "");
      if (framed) lines.push(panelChrome.rule(theme, width, "top"));
      lines.push(framed ? this.row(message, width) : truncateToWidth(message, width, "…"));
      while (exactHeight && lines.length < budget - Number(framed)) lines.push(this.row("", width));
      if (framed) lines.push(panelChrome.rule(theme, width, "bottom"));
    }
    return lines.map((line) => this.fit(line, width));
  }

  private bottomRows(
    width: number,
    y: number,
    borderLabels: boolean,
    edges?: FrameEdges,
    snapshot?: StatsDashboardSnapshot,
    scrolls = false,
  ): string[] {
    const theme = this.options.theme;
    const { label, areas } = fitPanelEdge(
      theme,
      panelChrome.labelWidth(width, "bottom", false, borderLabels),
      this.hints(snapshot, scrolls),
    );
    this.targets.add(panelChrome.labelColumn(borderLabels), y, areas);
    return panelChrome.labelRows(theme, width, label, "bottom", { edges, borderLabels });
  }

  /** Only what works now: the compact form has no view to switch or explain, and
   * resize mode names its own keys in the title. */
  private hints(
    snapshot: StatsDashboardSnapshot | undefined,
    scrolls: boolean,
  ): KeyHint<ClickTarget>[] {
    if (this.resize?.modal) return [];
    const label = this.showingNotes ? "back" : "close";
    const escape: KeyHint<ClickTarget> = {
      key: "Esc",
      label,
      role: "escape",
      action: { name: label, leaves: true, run: () => this.back() },
    };
    if (!snapshot) return [escape];
    return [
      ...(scrolls ? [{ key: "↑↓", label: "scroll", role: "move" } as const] : []),
      { key: "Tab", label: "view", action: { name: "view", run: () => this.cycle(1) } },
      ...(this.showingNotes
        ? []
        : [
            {
              key: "N",
              label: "notes",
              attention:
                this.tab === 1
                  ? statsHaveGaps(snapshot)
                  : snapshot.partial || snapshot.sources?.partial,
              action: { name: "notes", run: () => this.openNotes() },
            },
          ]),
      escape,
    ];
  }

  private top(width: number, title: string, borderLabels: boolean, edges?: FrameEdges): string[] {
    return panelChrome.titleRows(this.options.theme, width, title, {
      closable: true,
      closeHovered: this.closeHover.hovered,
      edges,
      borderLabels,
    });
  }

  private fitTabs(width: number) {
    return fitTabs(
      this.options.theme,
      width,
      VIEWS.map((tab) => ({
        labels: TABS[tab],
        selected: tab === this.tab,
        action: { name: `tab ${tab}`, run: () => this.select(tab) },
      })),
    );
  }

  /** Tabs on the left; on the right, what the footer's mark said, and for how long. */
  private tabs(
    width: number,
    snapshot: StatsDashboardSnapshot | undefined,
    y: number,
    edges?: FrameEdges,
  ): string {
    const inner = Math.max(0, width - 4);
    const tabs = this.fitTabs(inner);
    this.targets.add(BODY_X, y, tabs.areas);
    const room = inner - tabs.width - STATUS_GAP;
    let status = "";
    for (const elapsed of ["show", "hide"] as const) {
      if (!snapshot || status) break;
      const text = statsStatus(this.options.theme, snapshot, elapsed);
      if (visibleWidth(text) <= room)
        status = " ".repeat(inner - tabs.width - visibleWidth(text)) + text;
    }
    return this.row(tabs.text + status, width, edges);
  }

  private row(content: string, width: number, edges?: FrameEdges, right?: string): string {
    if (width < 4) return this.fit(content, width);
    const inner = width - 4;
    const clipped = truncateToWidth(content, inner, "…");
    const padded = clipped + " ".repeat(Math.max(0, inner - visibleWidth(clipped)));
    const theme = this.options.theme;
    return `${panelChrome.side(theme, edges, "left")} ${padded} ${right ?? panelChrome.side(theme, edges, "right")}`;
  }

  private fit(line: string, width: number): string {
    const clipped = truncateToWidth(line, width, "");
    return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
  }
}
