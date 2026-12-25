import type { Theme } from "@earendil-works/pi-coding-agent";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import { matchesKey, mixColors, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  onPanelAppearanceChange,
  panelAppearance,
  panelChrome,
  createClickTargets,
  createPanelCloseControl,
  createPanelTextSelection,
  fitKeyHints,
  fitPanelEdge,
  fitTabs,
  joinGroups,
  listCursor,
  movingKey,
  scrollThumb,
  type ClickTarget,
  type KeyHint,
} from "../joinery/controls.ts";
import type { ProgressSpan } from "./compaction-animation.ts";
import type { ContextCategory, ContextItem, ContextSnapshot } from "./context-stats.ts";
import { sanitizeSingleLine as safe } from "./stats-model-projection.ts";
import {
  CATEGORIES,
  contextAmount,
  contextBar,
  contextColumns,
  contextCoverage,
  contextDetailLines,
  contextTable,
  contextUsage,
  hasContextData,
  orderedContextItems,
  type ContextCoverage,
  type ContextMetrics,
} from "./context-rows.ts";
import { paintFigure } from "../../src/shared/usage-figures.mjs";
import type { UsageThresholds } from "./settings.ts";

export { contextSummary } from "./context-rows.ts";

export interface ContextViewOptions {
  thresholds?: UsageThresholds;
  tui?: object;
  theme: Theme;
  snapshot: () => ContextSnapshot;
  availableRows: () => number;
  /** Temporary space after siblings laid out this frame, independent of the reservation. */
  paintRows?: () => number;
  requestRender: () => void;
  close: () => void;
  onRender?: (height: number, progress?: ProgressSpan) => void;
  compaction?: () => string | undefined;
  isFocused?: () => boolean;
  /** Reject the old frame after a move, resize or dialog focus change. */
  pointerCurrent?: () => boolean;
}

type Tone = Parameters<Theme["fg"]>[0];
type Tab = Exclude<ContextCategory, "other">;
// Keep Summary distinct from System even at one cell.
const TAB_LABELS: Record<Tab, readonly [string, ...string[]]> = {
  system: ["System", "Sys", "S"],
  summary: ["Summary", "Sum", "Σ"],
  messages: ["Messages", "Msg", "M"],
  tools: ["Tools", "Tools", "T"],
};
const TITLE = "Context";
const TABS_X = visibleWidth(`${TITLE} · `);
// Identity-based, never renumbered when an empty category disappears.
const SEGMENTS: Record<ContextCategory, { alpha: number; tone: Tone; fallback: Tone }> = {
  system: { alpha: 1, tone: "accent", fallback: "accent" },
  summary: { alpha: 0.86, tone: "mdHeading", fallback: "text" },
  messages: { alpha: 0.72, tone: "mdLink", fallback: "muted" },
  tools: { alpha: 0.58, tone: "toolTitle", fallback: "accent" },
  other: { alpha: 0.44, tone: "syntaxVariable", fallback: "muted" },
};
const FIXED_BODY_ROWS = 2; // Usage bar and table header or detail title.
const BODY_HEIGHT = FIXED_BODY_ROWS + 5;
const MIN_WIDTH = 28;

/** Keep a two-row viewport below the fixed body rows and live chrome. */
export function contextMinRows(chromeRows = panelChrome.layout({ framed: true }).rows): number {
  return chromeRows + FIXED_BODY_ROWS + 2;
}

const size = (value: number): number =>
  Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
const clamp = (value: number, max: number): number => Math.max(0, Math.min(value, max));

/** Presentation only: reads detached metadata, owns no SDK session, timers or focus. */
export class ContextView {
  private disposed = false;
  private readonly closeHover: ReturnType<typeof createPanelCloseControl>;
  private readonly selection: ReturnType<typeof createPanelTextSelection>;
  private readonly unwatchBorderLabels: () => void;
  private selected: Tab | undefined;
  private textPage: ContextItem | "notes" | undefined;
  private offset = 0;
  private detailOffset = 0;
  private cursor = 0;
  private order: string[] = [];
  private readonly targets = createClickTargets();
  private paintedWidth = 0;
  private paintedHeight = 0;
  // Navigation can accumulate against the last painted layout. Activation may
  // only use targets committed by a paint of the current epoch.
  private navigationReady = false;
  private pointerReady = false;
  private epoch = 0;
  private paintedEpoch = -1;
  private paintedSnapshot: ContextSnapshot | undefined;
  private cachedSnapshot: ContextSnapshot | undefined;
  private metrics: ContextMetrics | undefined;
  private coverage: ContextCoverage | undefined;
  private viewport = 0;
  private rows: ContextItem[] = [];
  private detailLineCount = 0;
  private tabs: Tab[] = [];
  private hasKeyboard = false;
  onFocusChange?: (focused: boolean) => void;

  get focused(): boolean {
    return this.hasKeyboard;
  }
  set focused(value: boolean) {
    if (this.hasKeyboard !== value) this.onFocusChange?.(value);
    this.hasKeyboard = value;
  }

  constructor(private readonly options: ContextViewOptions) {
    this.closeHover = createPanelCloseControl({
      host: options.tui,
      requestRender: options.requestRender,
    });
    this.selection = createPanelTextSelection({ host: options.tui, component: this });
    this.unwatchBorderLabels = onPanelAppearanceChange(() => this.invalidate());
  }

  private usage(snapshot: ContextSnapshot): string {
    return contextUsage(
      snapshot,
      (color, text) => paintFigure(this.options.theme, color, text),
      this.options.thresholds,
    );
  }

  preferredWidth(max: number): number {
    return Math.min(96, Math.max(1, size(max)));
  }

  render(width: number): string[] {
    this.clearGeometry(false);
    if (this.disposed) return [];
    const columns = size(width);
    this.focused = this.options.isFocused?.() === true;
    const { borderLabels } = panelAppearance();
    const layout = panelChrome.layout({ framed: true }, borderLabels);
    const minimum = contextMinRows(layout.rows);
    const naturalHeight = Math.min(BODY_HEIGHT + layout.rows, size(this.options.availableRows()));
    const paintRows = this.options.paintRows;
    if (!columns || !naturalHeight || (paintRows && naturalHeight < minimum))
      return this.skipPaint(columns, 0);
    const height = paintRows ? Math.min(naturalHeight, size(paintRows())) : naturalHeight;
    const snapshot = this.read();
    if (!snapshot || columns < MIN_WIDTH || naturalHeight < minimum) {
      const compactHeight = naturalHeight >= 3 && columns >= 4 ? 3 : 1;
      if (height < compactHeight) return this.skipPaint(columns, compactHeight);
      return this.compactRows(columns, compactHeight, snapshot);
    }
    // Keep the natural reservation even if a sibling prevents this paint.
    if (height < minimum) return this.skipPaint(columns, naturalHeight);

    if (this.cachedSnapshot !== snapshot) this.refresh(snapshot);
    this.viewport = height - layout.rows - FIXED_BODY_ROWS;
    this.positionCursor(this.cursor);
    this.navigationReady = true;
    this.paintedSnapshot = snapshot;
    const inner = columns - 4;
    const { theme } = this.options;
    const figures = this.usage(snapshot);
    const compact = safe(this.options.compaction?.());
    const progress =
      compact && visibleWidth(figures) + visibleWidth(compact) + 10 <= inner
        ? truncateToWidth(compact, 20, "…")
        : "";
    const lines = [
      ...this.topRows(columns, height, layout.top.labelY, borderLabels),
      this.row(
        contextBar(snapshot, inner, joinGroups(theme, [figures, progress]), (text, id) =>
          id ? this.segment(id, text) : this.fg("dim", text),
        ),
        columns,
      ),
    ];
    if (this.textPage) lines.push(...this.textRows(snapshot, columns));
    else lines.push(...this.listRows(snapshot, columns, lines.length));
    while (lines.length < height - layout.bottom.rows) lines.push(this.row("", columns));
    const pagerY = height - layout.footerFromBottom;
    lines.push(...this.bottomRows(columns, pagerY, borderLabels));
    // Select the header and viewport, not the usage bar or frame.
    this.selection.paint(
      panelChrome.textRect(columns, height, { inset: 2, top: layout.bodyY + 1 }, borderLabels),
      this.epoch,
    );
    const progressWidth = visibleWidth(progress);
    return this.finishPaint(
      lines,
      columns,
      naturalHeight,
      progressWidth
        ? { row: layout.bodyY, col: columns - 2 - progressWidth, width: progressWidth }
        : undefined,
    );
  }

  invalidate(): void {
    if (this.disposed) return;
    this.clearGeometry();
    this.options.requestRender();
  }

  /** Stack movement retires pointer targets, not the last valid keyboard layout. */
  resetPointer(): void {
    this.closeHover.reset(false);
    this.selection.reset();
    this.pointerReady = false;
    this.targets.clear();
    this.targets.cancel();
  }

  handleMouse(event: TuiMouseEvent): { handled: boolean } | undefined {
    const primaryPress = event.type === "press" && event.button === "left";
    const stale = this.options.pointerCurrent?.() === false;
    if (stale) this.resetPointer();
    const inside =
      !this.disposed &&
      this.pointerReady &&
      event.width === this.paintedWidth &&
      size(this.options.availableRows()) >= this.paintedHeight &&
      event.x >= 0 &&
      event.x < this.paintedWidth &&
      event.y >= 0 &&
      event.y < this.paintedHeight;
    const current = inside && this.read() === this.paintedSnapshot;
    const active = current && this.paintedEpoch === this.epoch;
    const { clicked } = this.targets.mouse(event, () => active);
    const close = this.closeHover.mouse(event, active);
    if (close) {
      if (close.close) this.close();
      return { handled: true };
    }
    // A stale press must not start Pi's fallback selection on the old frame.
    if (stale && primaryPress) return { handled: true };
    if (!inside) return undefined;
    if (event.type === "wheel") {
      const delta = event.wheelDelta;
      if (current && this.navigationReady && typeof delta === "number" && Number.isFinite(delta))
        this.move(Math.trunc(delta));
      // A pending paint retires row activation, not the panel's wheel shield.
      return { handled: true };
    }
    if (!clicked) return undefined;
    clicked.run();
    return { handled: true };
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    this.targets.cancel();
    if (matchesKey(data, "escape")) return this.back();
    if (!this.ready()) return;
    if (matchesKey(data, "tab")) return this.cycle(1);
    if (matchesKey(data, "shift+tab")) return this.cycle(-1);
    switch (movingKey(data)) {
      case "right":
        return this.cycle(1);
      case "left":
        return this.cycle(-1);
      case "up":
        return this.move(-1);
      case "down":
        return this.move(1);
      case "pageUp":
        return this.page(-1);
      case "pageDown":
        return this.page(1);
      case "home":
        return this.move(-Infinity);
      case "end":
        return this.move(Infinity);
    }
    if (this.paintedEpoch !== this.epoch) return;
    if (matchesKey(data, "n") || matchesKey(data, "shift+n")) this.showText("notes");
    else if (matchesKey(data, "enter") && !this.textPage) this.openCursor();
  }

  /** Close one layer: a text page returns to the same row of the list. */
  private back(): void {
    if (!this.textPage) return this.close();
    this.textPage = undefined;
    this.changed();
  }

  private openCursor(): void {
    const item = this.rows[this.cursor];
    if (item && this.cursor >= this.offset && this.cursor < this.offset + this.viewport)
      this.showText(item);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearGeometry();
    this.unwatchBorderLabels();
    this.closeHover.dispose();
    this.selection.dispose();
  }

  private read(): ContextSnapshot | undefined {
    try {
      return this.options.snapshot();
    } catch {
      return undefined;
    }
  }

  private present(snapshot: ContextSnapshot, id: ContextCategory): boolean {
    return snapshot.categories.some((entry) => entry.id === id && hasContextData(entry));
  }

  private refresh(snapshot: ContextSnapshot): void {
    this.tabs = CATEGORIES.filter((id): id is Tab => id !== "other" && this.present(snapshot, id));
    if (this.selected && !this.tabs.includes(this.selected)) this.reset(undefined);
    this.coverage = contextCoverage(snapshot);
    this.rows = orderedContextItems(snapshot, this.selected, this.order);
    // Keep the same top row and cursor when earlier sources disappear.
    const order = this.rows.map((row) => row.id);
    const restore = (index: number) => {
      const id = this.order[index];
      const next = id === undefined ? -1 : order.indexOf(id);
      return next < 0 ? index : next;
    };
    this.offset = restore(this.offset);
    this.cursor = restore(this.cursor);
    this.order = order;
    const detail = this.detail;
    if (detail) this.textPage = this.rows.find((row) => row.id === detail.id);
    this.metrics = undefined;
    this.cachedSnapshot = snapshot;
  }

  /** On a resize or move, shift the viewport only enough to keep Enter's row visible. */
  private positionCursor(index: number): void {
    this.cursor = clamp(index, this.rows.length - 1);
    this.offset = clamp(this.offset, this.rows.length - this.viewport);
    if (this.cursor < this.offset) this.offset = this.cursor;
    else if (this.cursor >= this.offset + this.viewport)
      this.offset = this.cursor - this.viewport + 1;
  }

  private textRows(snapshot: ContextSnapshot, width: number): string[] {
    const { theme } = this.options;
    const item = this.detail;
    const lines = contextDetailLines(snapshot, width - 4, item, this.coverage);
    this.detailLineCount = lines.length;
    this.detailOffset = clamp(this.detailOffset, lines.length - this.viewport);
    const thumb = scrollThumb(
      theme,
      { offset: this.detailOffset, height: this.viewport, total: lines.length },
      this.focused,
    );
    const visible = lines.slice(this.detailOffset, this.detailOffset + this.viewport);
    return [
      this.row(theme.bold(item ? safe(item.label) : "Notes"), width),
      ...visible.map((line, index) => this.row(line, width, thumb(index))),
    ];
  }

  private listRows(snapshot: ContextSnapshot, width: number, y: number): string[] {
    const { theme } = this.options;
    // A snapshot read can refresh the view. Resolve the basis before taking rows and metrics.
    const basis = contextColumns(snapshot);
    const blank = listCursor(theme, false);
    const table = contextTable(basis, this.rows, width - 4 - visibleWidth(blank), this.metrics);
    this.metrics = table.metrics;
    const lines = [this.row(blank + this.fg("muted", theme.bold(table.header)), width)];
    if (!this.rows.length) lines.push(this.row(blank + this.fg("muted", "No sources yet."), width));
    const end = Math.min(this.rows.length, this.offset + this.viewport);
    for (let index = this.offset; index < end; index++) {
      const item = this.rows[index]!;
      const { name, rest } = table.cell(item);
      const selected = index === this.cursor;
      const cell =
        selected && this.focused
          ? this.fg("accent", theme.bold(name)) + this.fg("text", rest)
          : this.fg("text", name + rest);
      this.targets.add(0, y + lines.length, [
        {
          start: 1,
          end: width - 1,
          action: { name: `row ${item.id}`, run: () => this.open(item.id) },
        },
      ]);
      lines.push(this.row(listCursor(theme, selected, this.focused) + cell, width));
    }
    return lines;
  }

  private segment(id: ContextCategory, text: string): string {
    const theme = this.options.theme;
    const selected = this.selected === id;
    const { alpha, tone, fallback } = SEGMENTS[id];
    try {
      const colors = theme.colors;
      if (colors?.accent && colors.userMessageBg && typeof theme.style === "function") {
        // Mixing even one indexed color substitutes Pi's xterm approximation
        // for the terminal's palette. Keep the theme roles and dim peers instead.
        if (colors.accent.kind === "indexed" || colors.userMessageBg.kind === "indexed") {
          return theme.style(text, {
            fg: selected ? "accent" : colors[tone] ? tone : fallback,
            bold: selected,
            dim: this.selected !== undefined && !selected,
          });
        }
        const amount = selected ? 1 : this.selected ? Math.max(0.44, alpha * 0.75) : alpha;
        return theme.style(text, {
          fg: mixColors(colors.userMessageBg, colors.accent, amount, "srgb"),
          bold: selected,
        });
      }
    } catch {
      /* Older/minimal test themes still have semantic foregrounds. */
    }
    const result = this.fg(selected ? "accent" : this.selected ? "muted" : fallback, text);
    return selected || (!this.selected && id === "system") ? theme.bold(result) : result;
  }

  private topRows(width: number, height: number, y: number, borderLabels: boolean): string[] {
    const { theme } = this.options;
    this.closeHover.paint(width, true, height);
    const name = theme.bold(TITLE);
    const tabs = fitTabs(
      theme,
      panelChrome.labelWidth(width, "top", true, borderLabels) - TABS_X,
      // A passive text page has no Esc hint. Keep All as its mouse route back.
      this.tabs.length || (!this.focused && this.textPage)
        ? [
            this.tab(["All", "All", "A"], undefined),
            ...this.tabs.map((id) => this.tab(TAB_LABELS[id], id)),
          ]
        : [],
      this.focused,
    );
    this.targets.add(panelChrome.labelColumn(borderLabels) + TABS_X, y, tabs.areas);
    const label = joinGroups(theme, [this.focused ? this.fg("accent", name) : name, tabs.text]);
    return panelChrome.labelRows(theme, width, label, "top", {
      closable: true,
      closeHovered: this.closeHover.hovered,
      borderLabels,
      focused: this.focused,
    });
  }

  private tab(labels: readonly [string, ...string[]], id: Tab | undefined) {
    const selected = this.selected === id;
    const name = `tab ${id ?? "all"}`;
    // A source can disappear during a press. Its back target must not become a tab reset.
    const action =
      selected && this.textPage
        ? { name: `back ${name}`, leaves: true, run: () => this.back() }
        : { name, run: () => this.select(id) };
    return { labels, selected, action };
  }

  private bottomRows(width: number, y: number, borderLabels: boolean): string[] {
    const { theme } = this.options;
    const total = this.textPage ? this.detailLineCount : this.rows.length;
    const last = Math.min(total, this.offset + this.viewport);
    const { label, areas } = fitPanelEdge(
      theme,
      panelChrome.labelWidth(width, "bottom", false, borderLabels),
      this.hints(total > this.viewport),
      this.textPage
        ? undefined
        : {
            first: this.offset + 1,
            last,
            total,
            previous: this.offset > 0 ? this.turn(-1) : undefined,
            next: last < total ? this.turn(1) : undefined,
          },
    );
    this.targets.add(panelChrome.labelColumn(borderLabels), y, areas);
    return panelChrome.labelRows(theme, width, label, "bottom", {
      borderLabels,
      focused: this.focused,
    });
  }

  private hints(scrolls: boolean): KeyHint<ClickTarget>[] {
    const hints: KeyHint<ClickTarget>[] = [];
    const does = (label: string, run: () => void) => ({ label, action: { name: label, run } });
    if (this.focused && !this.textPage) {
      const item = this.rows[this.cursor];
      if (this.rows.length > 1) hints.push({ key: "↑↓", label: "choose", role: "move" });
      if (item)
        hints.push({ key: "Enter", role: "main", ...does("open", () => this.open(item.id)) });
      if (this.tabs.length) hints.push({ key: "Tab", ...does("view", () => this.cycle(1)) });
    } else if (this.focused && scrolls) {
      hints.push({ key: "↑↓", label: "scroll", role: "move" });
    }
    const partial = this.coverage?.partial;
    if (!this.showingNote && (this.focused || partial)) {
      hints.push({
        key: this.focused ? "N" : undefined,
        attention: partial,
        ...does("notes", () => this.showText("notes")),
      });
    }
    if (this.focused) hints.push(this.escapeHint());
    return hints;
  }

  private escapeHint(): KeyHint<ClickTarget> {
    const label = this.textPage ? "back" : "close";
    const action = { name: label, leaves: true, run: () => this.back() };
    return { key: "Esc", label, role: "escape", action };
  }

  private turn(direction: 1 | -1): ClickTarget {
    return { name: `page ${direction}`, run: () => this.page(direction) };
  }

  private compactRows(width: number, height: 1 | 3, snapshot?: ContextSnapshot): string[] {
    const { theme } = this.options;
    const { focused } = this;
    const lines =
      height === 3
        ? [
            panelChrome.rule(theme, width, "top", { focused }),
            this.row(this.compactLine(width - 4, snapshot, 2, 1), width),
            panelChrome.rule(theme, width, "bottom", { focused }),
          ]
        : [this.compactLine(width, snapshot, 0, 0)];
    this.paintedSnapshot = snapshot;
    this.closeHover.paint(width, false, height);
    this.selection.paint(undefined);
    return this.finishPaint(lines, width);
  }

  /** Keep figures whole and reserve room for Esc when focused. */
  private compactLine(
    width: number,
    snapshot: ContextSnapshot | undefined,
    x: number,
    y: number,
  ): string {
    const { theme } = this.options;
    const figures = snapshot ? [this.usage(snapshot), contextAmount(snapshot)] : [];
    const texts = snapshot
      ? [...figures.map((figure) => joinGroups(theme, [TITLE, figure])), ...figures, TITLE]
      : ["Context is unavailable.", TITLE];
    for (const text of [...texts, ""]) {
      const used = visibleWidth(text);
      if (used > width) continue;
      if (!this.focused) return text;
      const room = width - used - (text ? 2 : 0);
      const esc = fitKeyHints(theme, room, [this.escapeHint()]);
      if (!esc.width) continue;
      const at = width - esc.width;
      this.targets.add(x + at, y, esc.areas);
      return text + " ".repeat(at - used) + esc.text;
    }
    return "";
  }

  private get showingNote(): boolean {
    return this.textPage === "notes";
  }

  private get detail(): ContextItem | undefined {
    return this.textPage === "notes" ? undefined : this.textPage;
  }

  private open(id: string): void {
    const index = this.order.indexOf(id);
    if (index < 0) return;
    this.cursor = index;
    this.showText(this.rows[index]!);
  }

  private showText(page: ContextItem | "notes"): void {
    this.textPage = page;
    this.detailOffset = 0;
    this.changed();
  }

  private select(id: Tab | undefined): void {
    const snapshot = this.read();
    if (!snapshot || (id && !this.present(snapshot, id))) return;
    this.reset(id);
    this.changed();
  }

  private cycle(direction: number): void {
    const choices: (Tab | undefined)[] = [undefined, ...this.tabs];
    const at = choices.indexOf(this.selected);
    this.reset(choices[(at + direction + choices.length) % choices.length]);
    this.changed();
  }

  private reset(id: Tab | undefined): void {
    this.selected = id;
    this.textPage = undefined;
    this.cachedSnapshot = undefined;
    this.order = [];
    this.offset = this.detailOffset = this.cursor = 0;
  }

  private page(direction: number): void {
    const total = this.textPage ? this.detailLineCount : this.rows.length;
    const offset = this.textPage ? this.detailOffset : this.offset;
    const next = clamp(offset + direction * this.viewport, total - this.viewport);
    if (next === offset) return;
    if (this.textPage) this.detailOffset = next;
    else {
      this.offset = next;
      this.cursor = next;
    }
    this.changed(true);
  }

  private move(delta: number): void {
    if (this.textPage) {
      const next = clamp(this.detailOffset + delta, this.detailLineCount - this.viewport);
      if (next === this.detailOffset) return;
      this.detailOffset = next;
    } else {
      const before = this.cursor;
      this.positionCursor(before + delta);
      if (this.cursor === before) return;
    }
    this.changed(true);
  }

  private ready(): boolean {
    return (
      this.navigationReady &&
      size(this.options.availableRows()) >= this.paintedHeight &&
      this.read() === this.paintedSnapshot
    );
  }

  private changed(keepNavigation = false): void {
    this.epoch++;
    this.targets.clear();
    if (!keepNavigation) this.navigationReady = false;
    this.options.requestRender();
  }

  private close(): void {
    if (this.disposed) return;
    this.dispose();
    this.options.close();
  }

  private clearGeometry(resetHover = true): void {
    if (resetHover) this.resetPointer();
    else {
      this.targets.clear();
      this.pointerReady = false;
    }
    this.navigationReady = false;
    this.paintedEpoch = -1;
    this.paintedSnapshot = undefined;
    this.paintedWidth = this.paintedHeight = 0;
  }

  private fg(tone: Tone, text: string): string {
    return this.options.theme.fg(tone, text);
  }

  private fit(line: string, width: number): string {
    const text = truncateToWidth(line, width, "");
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
  }

  private row(content: string, width: number, right?: string): string {
    const side = panelChrome.side(this.options.theme);
    return `${side} ${this.fit(content, width - 4)} ${right ?? side}`;
  }

  private skipPaint(width: number, reservation: number): string[] {
    this.resetPointer();
    return this.finishPaint([], width, reservation);
  }

  private finishPaint(
    lines: string[],
    width: number,
    reservation = lines.length,
    progress?: ProgressSpan,
  ): string[] {
    this.paintedWidth = width;
    this.paintedHeight = lines.length;
    this.paintedEpoch = this.epoch;
    this.pointerReady = lines.length > 0;
    this.options.onRender?.(reservation, progress);
    return lines.map((line) => this.fit(line, width));
  }
}
