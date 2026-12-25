import type { TUI, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import { matchesKey, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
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
  type KeyHint,
  type StackMember,
} from "../joinery/controls.ts";
import { dockPlacement } from "./monitor-dock.ts";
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
  place: StackMember;
  isFocused: () => boolean;
  canInteract?: () => boolean;
  snapshot: () => StatsDashboardSnapshot;
  close: () => void;
}

const TABS = [
  ["Overview", "Ovr", "O"],
  ["Models", "Mod", "M"],
  ["Tools", "Tool", "T"],
] as const;
const VIEWS: readonly Tab[] = [0, 1, 2];
const TAB_SEPARATOR = " · ";
const FULL_TAB_SPACE = TAB_SEPARATOR.length + TABS.map(([label]) => label).join("  ").length;
const MIN_TAB_SPACE = TAB_SEPARATOR.length + TABS.map((labels) => labels.at(-1)).join(" ").length;
const TITLE = "Stats";
const MAIN_TITLE = `${TITLE} · main session`;
const SOURCE_TITLE = `${MAIN_TITLE} + sources`;

export function statsTitle(snapshot: StatsDashboardSnapshot | undefined): string {
  return snapshot ? (snapshot.sources ? SOURCE_TITLE : MAIN_TITLE) : TITLE;
}

function dockTitle(snapshot: StatsDashboardSnapshot | undefined, room: number): string {
  if (!snapshot) return TITLE;
  const full = statsTitle(snapshot);
  if (visibleWidth(full) + FULL_TAB_SPACE <= room) return full;
  const short = snapshot.sources
    ? ["Stats · main + sources", "Stats · main+sources"]
    : ["Stats · main"];
  return short.find((title) => visibleWidth(title) + MIN_TAB_SPACE <= room) ?? TITLE;
}

// At least a header and a figure must fit below the title tabs.
export function statsMinRows(chromeRows = panelChrome.layout({ framed: true }).rows): number {
  return chromeRows + 2;
}

const MAX_BODY_ROWS = 16;
// Seven cells each for a name and age, their gap, frame and padding.
const MIN_TABLE_WIDTH = 20;
const size = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

export class StatsView {
  private tab: Tab = 0;
  /** Per-tab positions survive refreshes and a trip through another tab. */
  private readonly offsets: [number, number, number] = [0, 0, 0];
  private showingNotes = false;
  private notesOffset = 0;
  private hasNotes = false;
  private disposed = false;
  private readonly closeHover: ReturnType<typeof createPanelCloseControl>;
  private readonly selection: ReturnType<typeof createPanelTextSelection>;
  private readonly unwatchBorderLabels: () => void;
  private readonly targets = createClickTargets();
  private paintedViewport = 0;
  private paintedMaxScroll = 0;
  private paintedPlacement?: string;
  private paintedWidth = 0;
  private paintedHeight = 0;
  private hasKeyboard = false;
  onFocusChange?: (focused: boolean) => void;

  constructor(private readonly options: StatsViewOptions) {
    this.closeHover = createPanelCloseControl({
      host: options.tui,
      requestRender: () => options.tui.requestRender(),
    });
    this.selection = createPanelTextSelection({ host: options.tui, component: this });
    this.unwatchBorderLabels = onPanelAppearanceChange(() => this.invalidate());
  }

  /** Match Context on wide screens. Pi clamps the preferred minimum on narrow ones. */
  preferredWidth(max: number): number {
    return Math.min(96, Math.max(40, size(max)));
  }

  get focused(): boolean {
    return this.hasKeyboard;
  }
  set focused(value: boolean) {
    if (this.hasKeyboard !== value) this.onFocusChange?.(value);
    if (this.hasKeyboard && !value) {
      this.closeHover.cancel();
      this.targets.cancel();
    }
    this.hasKeyboard = value;
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    this.targets.cancel();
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
    const { tui, place } = this.options;
    const bounds = place.paintBounds();
    const blocked =
      dialogHasKeyboard(tui) ||
      this.paintedPlacement !== dockPlacement(tui, bounds.bottom) ||
      event.width !== this.paintedWidth ||
      this.paintedHeight > bounds.room;
    if (blocked) this.resetPointer();
    const active = !blocked && !this.disposed && this.options.canInteract?.() !== false;
    const { clicked } = this.targets.mouse(event, () => active);
    const close = this.closeHover.mouse(event, active);
    if (close) {
      if (close.close) this.finish();
      return { handled: true };
    }
    if (!active)
      return event.type === "press" || event.type === "wheel" ? { handled: true } : undefined;
    if (event.type === "wheel") {
      const delta = event.wheelDelta;
      if (typeof delta === "number" && Number.isFinite(delta)) this.scrollBy(Math.trunc(delta));
      return { handled: true };
    }
    if (clicked) clicked.run();
    else if (event.type !== "click" || event.button !== "left") return undefined;
    return { handled: true };
  }

  render(width: number): string[] {
    if (this.disposed) return [];
    const { tui, place, theme } = this.options;
    const columns = size(width);
    const focused = this.options.isFocused();
    const { borderLabels } = panelAppearance();
    const layout = panelChrome.layout({ framed: true }, borderLabels);
    const tiny = columns < 5; // Even an unpadded frame would cut into Esc.
    const minimum = tiny ? 1 : statsMinRows(layout.rows);
    const rows = size(tui.terminal.rows);
    const budget = Math.min(place.available(), Math.max(minimum, Math.floor(rows * 0.75)));
    this.forgetPage();
    this.hasNotes = false;
    if (!columns || budget < minimum) {
      place.measure(0);
      this.resetPointer();
      return [];
    }

    const inner = columns - 4;
    const compact = columns < MIN_TABLE_WIDTH;
    const snapshot = compact ? undefined : this.readSnapshot();
    const table = (tab: Tab) => statsRows(this.options, snapshot, tab, inner);
    const current = compact || this.showingNotes ? undefined : table(this.tab);
    // Notes scroll within the same reservation as the tables. Once a table fills
    // it, no other tab can change the height, even if a sibling clips this paint.
    const limit = Math.min(MAX_BODY_ROWS, budget - layout.rows);
    let longest = Math.max(2, current?.length ?? 0);
    if (snapshot) {
      for (const tab of VIEWS) {
        if (longest >= limit) break;
        if (current && tab === this.tab) continue;
        longest = Math.max(longest, table(tab).length);
      }
    }
    const natural = tiny ? 1 : layout.rows + Math.min(limit, longest);
    place.measure(natural);
    const bounds = place.paintBounds();
    const height = Math.min(natural, bounds.room);
    if (height < minimum) {
      this.resetPointer();
      return [];
    }
    const placement = dockPlacement(tui, bounds.bottom);
    if (
      placement !== this.paintedPlacement ||
      columns !== this.paintedWidth ||
      height !== this.paintedHeight
    )
      this.resetPointer();
    this.paintedPlacement = placement;
    this.paintedWidth = columns;
    this.paintedHeight = height;
    this.hasNotes = !!snapshot;
    this.closeHover.paint(columns, !tiny && !!panelChrome.closeHit(columns, borderLabels), height);
    if (tiny) {
      this.selection.paint(undefined);
      const hint = fitKeyHints(theme, columns, this.hints(undefined, false, focused));
      this.targets.add(0, 0, hint.areas);
      return [this.fit(hint.text || theme.fg("muted", "…"), columns)];
    }
    const lines = this.topRows(
      columns,
      layout.top.labelY,
      borderLabels,
      focused,
      snapshot,
      !compact,
    );
    const viewport = height - layout.rows;
    if (compact) {
      this.selection.paint(undefined);
      lines.push(this.row(theme.fg("muted", "Enlarge"), columns));
      // Very narrow edges cannot fit even the three cells of Esc.
      if (focused && panelChrome.labelWidth(columns, "bottom", false, borderLabels) < 3) {
        const hint = fitKeyHints(theme, columns - 2, this.hints(undefined, false, true));
        this.targets.add(1, lines.length, hint.areas);
        const side = panelChrome.side(theme);
        lines.push(side + this.fit(hint.text, columns - 2) + side);
      } else lines.push(this.row(theme.fg("muted", "terminal."), columns));
    } else {
      const content = current ?? statsNotes(this.options, snapshot, this.tab, inner);
      const maxScroll = Math.max(0, content.length - viewport);
      const offset = Math.min(this.offset, maxScroll);
      this.offset = offset;
      this.paintedViewport = viewport;
      this.paintedMaxScroll = maxScroll;
      const thumb = scrollThumb(
        theme,
        { offset, height: viewport, total: content.length },
        focused,
      );
      for (let index = 0; index < viewport; index++)
        lines.push(this.row(content[offset + index] ?? "", columns, thumb(index)));
      this.selection.paint(
        panelChrome.textRect(columns, height, { inset: 2 }, borderLabels),
        `${this.tab}:${this.showingNotes}:${offset}`,
      );
    }
    const { label, areas } = fitPanelEdge(
      theme,
      panelChrome.labelWidth(columns, "bottom", false, borderLabels),
      this.hints(snapshot, this.paintedMaxScroll > 0, focused),
    );
    this.targets.add(
      panelChrome.labelColumn(borderLabels),
      height - layout.footerFromBottom,
      areas,
    );
    lines.push(
      ...panelChrome.labelRows(theme, columns, label, "bottom", { focused, borderLabels }),
    );
    return lines.map((line) => this.fit(line, columns));
  }

  resetPointer(): void {
    this.paintedPlacement = undefined;
    this.closeHover.reset(false);
    this.selection.reset();
    this.targets.clear();
    this.targets.cancel();
  }

  invalidate(): void {
    if (this.disposed) return;
    this.resetPointer();
    this.forgetPage();
    this.options.tui.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const retire of [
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

  /** Until the next paint nothing can be clicked, and how far to scroll is unknown. */
  private forgetPage(): void {
    this.targets.clear();
    this.paintedViewport = this.paintedMaxScroll = 0;
  }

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

  private readSnapshot(): StatsDashboardSnapshot | undefined {
    try {
      return this.options.snapshot();
    } catch {
      // A provider/tool may have put sensitive text in the exception.
      return undefined;
    }
  }

  private hints(
    snapshot: StatsDashboardSnapshot | undefined,
    scrolls: boolean,
    focused: boolean,
  ): KeyHint<ClickTarget>[] {
    const hints: KeyHint<ClickTarget>[] = [];
    if (snapshot && focused) {
      if (scrolls) hints.push({ key: "↑↓", label: "scroll", role: "move" });
      hints.push({ key: "Tab", label: "view", action: { name: "view", run: () => this.cycle(1) } });
    }
    if (snapshot && !this.showingNotes) {
      const attention =
        this.tab === 1 ? statsHaveGaps(snapshot) : snapshot.partial || snapshot.sources?.partial;
      if (focused || attention)
        hints.push({
          key: focused ? "N" : undefined,
          label: "notes",
          attention,
          action: { name: "notes", run: () => this.openNotes() },
        });
    }
    if (focused) {
      const label = this.showingNotes ? "back" : "close";
      hints.push({
        key: "Esc",
        label,
        role: "escape",
        action: { name: label, leaves: true, run: () => this.back() },
      });
    }
    return hints;
  }

  private topRows(
    width: number,
    y: number,
    borderLabels: boolean,
    focused: boolean,
    snapshot: StatsDashboardSnapshot | undefined,
    showTabs: boolean,
  ): string[] {
    const { theme } = this.options;
    const room = panelChrome.labelWidth(width, "top", true, borderLabels);
    const title = dockTitle(snapshot, room);
    const name = theme.bold(title);
    let prefix = focused ? theme.fg("accent", name) : name;
    if (showTabs)
      prefix += visibleWidth(title) + MIN_TAB_SPACE <= room ? theme.fg("dim", TAB_SEPARATOR) : "  ";
    const tabX = visibleWidth(prefix);
    const tabs = fitTabs(
      theme,
      room - tabX,
      showTabs
        ? VIEWS.map((tab) => ({
            labels: TABS[tab],
            selected: tab === this.tab,
            action: { name: `tab ${tab}`, run: () => this.select(tab) },
          }))
        : [],
      focused,
    );
    this.targets.add(panelChrome.labelColumn(borderLabels) + tabX, y, tabs.areas);
    const left = prefix + tabs.text;
    let right = "";
    if (snapshot) {
      const remaining = room - visibleWidth(left) - 3;
      for (const elapsed of ["show", "hide"] as const) {
        const status = statsStatus(theme, snapshot, elapsed);
        if (visibleWidth(status) <= remaining) {
          right = status;
          break;
        }
      }
    }
    return panelChrome.labelRows(theme, width, { left, right }, "top", {
      closable: true,
      closeHovered: this.closeHover.hovered,
      focused,
      borderLabels,
    });
  }

  private row(content: string, width: number, right?: string): string {
    const side = panelChrome.side(this.options.theme);
    return `${side} ${this.fit(content, width - 4)} ${right ?? side}`;
  }

  private fit(line: string, width: number): string {
    const clipped = truncateToWidth(line, width, "…");
    return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
  }
}
