import {
  decodeKittyPrintable,
  matchesKey,
  sliceByColumn,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { PanelPointerEvent, PanelRow, PanelSpan } from "../../joinery/index.ts";
import {
  DELEGATION_EFFORTS,
  DELEGATION_SLOTS,
  type DelegationSlot,
} from "../settings/delegation.ts";
import type { Effort, ThinkingLevel } from "../runtime/resolve-route.ts";
import type { SessionRouting } from "../runtime/session-routing.ts";

/** A physical model new Agents can be pinned to, and the thinking levels it accepts. */
export interface PanelModel {
  readonly ref: string;
  readonly levels: readonly string[];
}

export interface DelegationPanelSource {
  readonly routing: SessionRouting;
  /** Physical models Pi has credentials for. */
  models(): readonly PanelModel[];
  /** The parent's current thinking level, read when a slot changes. */
  parentThinking(): ThinkingLevel;
  /** Accepted work that Off would strand: running, queued or finishing tasks
   * and questions waiting for an answer. */
  unfinished(): number;
}

type Focus = "presets" | "slots" | "models";
/** A note after a key or click: what changed, or why nothing did. */
type Note = { readonly text: string; readonly tone: "success" | "warning" };
type Style = Omit<PanelSpan, "text">;

/** What a press on a painted cell does. */
type Target =
  /** Anywhere on the mode bar: a press starts a drag across its stops. */
  | { readonly kind: "slider" }
  /** A stop on the mode bar: Off or a mode. */
  | { readonly kind: "mode"; readonly mode: string }
  | { readonly kind: "mode-step"; readonly delta: -1 | 1 }
  | { readonly kind: "preset"; readonly name: string }
  | { readonly kind: "slot"; readonly slot: DelegationSlot }
  | { readonly kind: "model-cell"; readonly slot: DelegationSlot }
  | { readonly kind: "effort"; readonly slot: DelegationSlot; readonly delta: -1 | 1 }
  | { readonly kind: "model"; readonly ref: string }
  | { readonly kind: "key"; readonly data: string };
/** A hit without a target masks a fallback on that cell. */
type Hit = { readonly start: number; readonly end: number; readonly target?: Target };

const MUTED: Style = { color: "muted" };
const DIM: Style = { color: "dim" };
const ACCENT: Style = { color: "accent" };
const KEY: Style = { color: "accent", bold: true };
const WARNING: Style = { color: "warning" };
const BOLD: Style = { bold: true };
const DIVIDER: PanelRow = { divider: true };
const isDivider = (row: PanelRow): boolean => typeof row === "object" && !Array.isArray(row);

/** Fixed thinking levels, lowest first. */
const LEVELS = DELEGATION_EFFORTS.filter((effort) => effort !== "inherit");
const UNAVAILABLE = "unavailable";
/** Slots top-down, strongest first, as the parent rates difficulty 5 to 1. */
const SLOTS: readonly DelegationSlot[] = [...DELEGATION_SLOTS].reverse();
/** The mode bar's first stop, delegation Off. `off` is a reserved mode name, so
 * no mode takes its place. */
const OFF = "off";
const OFF_TEXT =
  "The parent model gets no agent_* tools and no new work is admitted. Results not yet read wait until delegation is on again.";
/** A stop name as the panel shows it: `review-first` is Review-first. */
const modeLabel = (mode: string): string => mode.charAt(0).toUpperCase() + mode.slice(1);
/** Minimum body width and height for the side-by-side Presets | Slots view. */
const SPLIT_MIN_WIDTH = 58;
const SPLIT_MIN_ROWS = 11;
const SPLIT_LEFT_MIN = 16;
const SPLIT_LEFT_MAX = 24;
const SPLIT_SEP = " │ ";
/** Maximum preset rows shown at once in the side-by-side split pane. */
const SPLIT_MAX_ROWS = 8;
/** Maximum model rows shown at once in the model picker when space permits. */
const MODEL_MAX_ROWS = 8;
/** Rows under the mode bar the panel keeps, whichever stop it shows, so the dock does not jump. */
const GUIDELINE_ROWS = 6;
/** Guideline rows that outrank secondary rows while presets have focus. */
const GUIDELINE_FIRST = 2;

/** A key, an optional second key (`G/W`) and what they do. */
type Hint = {
  readonly key: string;
  readonly label: string;
  readonly data?: string;
  readonly alt?: { readonly key: string; readonly data: string };
};
const SAVE_HINT: Hint = { key: "G", data: "g", alt: { key: "W", data: "w" }, label: "save" };
const HINTS: Record<Focus, readonly Hint[]> = {
  presets: [
    { key: "←→", label: "mode" },
    { key: "↑↓", label: "preset" },
    { key: "Enter", label: "use", data: "\r" },
    { key: "E", label: "slots", data: "e" },
  ],
  slots: [
    { key: "↑↓", label: "slot" },
    { key: "←→", label: "effort" },
    { key: "M", label: "model", data: "m" },
    { key: "R", label: "reset", data: "r" },
    { key: "Tab", label: "presets", data: "\t" },
  ],
  models: [
    { key: "", label: "type to filter" },
    { key: "↑↓", label: "choose" },
    { key: "Enter", label: "use", data: "\r" },
    { key: "Tab", label: "slots", data: "\t" },
  ],
};

/** One candidate row. Lower ranks are kept first when rows run short; `keys`
 * names what a key would change on this row, `whole` what a press anywhere
 * else on it does, and `cut` how it reads when the rows after it are dropped. */
type Line = {
  readonly row: PanelRow;
  readonly rank: number;
  readonly keys?: readonly string[];
  readonly hits?: readonly Hit[];
  readonly whole?: Target;
  readonly cut?: PanelRow;
};
type Add = (row: Row | PanelRow, rank: number, more?: Omit<Line, "row" | "rank">) => void;
/** The selected row, the hints and the last note always come first. */
const FIRST = 0;
/** Dividers show only when everything else fits. */
const DIVIDER_RANK = 90;
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const HIDDEN: Note = {
  text: "Enlarge the panel to change this: it is not fully on screen.",
  tone: "warning",
};
const cantTurnOff = (unfinished: number): Note => ({
  text: `Can't turn off: ${unfinished} unfinished. Wait for active work or stop it in Agent Detail (Alt+A). For questions, have the parent answer (agent_answer) or release the Agent (agent_kill).`,
  tone: "warning",
});

/** Spans with the cells each target covers. Specific hits take precedence over
 * fallback cell hits added after them. */
class Row {
  readonly spans: (string | PanelSpan)[] = [];
  readonly hits: Hit[] = [];
  width = 0;

  add(text: string, style?: Style, target?: Target): this {
    if (!text) return this;
    const start = this.width;
    this.spans.push(style ? { text, ...style } : text);
    this.width += visibleWidth(text);
    if (target) this.hits.push({ start, end: this.width, target });
    return this;
  }

  /** An inserted marker, unlike a literal ellipsis, masks even a whole-row action. */
  ellipsis(style?: Style): this {
    this.hits.push({ start: this.width, end: this.width + 1 });
    return this.add("…", style);
  }

  pad(to: number): this {
    return this.add(" ".repeat(Math.max(0, to - this.width)));
  }

  /** Add a fallback hit covering `[start, end)` after any more specific hits. */
  cover(start: number, end: number, target: Target): this {
    if (end > start) this.hits.push({ start, end, target });
    return this;
  }

  append(other: Row): this {
    for (const hit of other.hits)
      this.hits.push({ ...hit, start: hit.start + this.width, end: hit.end + this.width });
    this.spans.push(...other.spans);
    this.width += other.width;
    return this;
  }
}

/** `left`, then `right` flush with the edge, or `left` alone if both do not fit. */
function spread(left: Row, right: Row, width: number, gap = 2): Row {
  if (!right.width || left.width + gap + right.width > width) return left;
  return new Row()
    .append(left)
    .pad(width - right.width)
    .append(right);
}

/** Retain only label text; reserve a separate cell for the truncation marker. */
function clip(text: string, room: number): { text: string; clipped: boolean } {
  if (room < 1) return { text: "", clipped: false };
  if (visibleWidth(text) <= room) return { text, clipped: false };
  return { text: room === 1 ? "" : sliceByColumn(text, 0, room - 1, true), clipped: true };
}

/** Mark an omitted continuation of a wrapped guideline or note. */
function continued(words: string, room: number): string {
  const { text, clipped } = clip(`${words} …`, room);
  return clipped ? `${text}…` : text;
}

/** Soften `provider/` and report whether any of the actual model reference is visible. */
function addModelRef(
  row: Row,
  ref: string,
  room: number,
  emphasis?: Style,
  target?: Target,
): boolean {
  const { text, clipped } = clip(ref, room);
  const slash = text.indexOf("/");
  if (slash <= 0) row.add(text, emphasis, target);
  else {
    row.add(text.slice(0, slash + 1), emphasis?.color === "accent" ? MUTED : DIM, target);
    row.add(text.slice(slash + 1), emphasis, target);
  }
  if (clipped) row.ellipsis(emphasis);
  return visibleWidth(text) > 0;
}

/** Window `[start, end)` of size `count` keeping `selected` in view. */
function windowSlice(
  total: number,
  selected: number,
  count: number,
): { start: number; end: number } {
  if (total <= count) return { start: 0, end: total };
  const half = Math.floor(count / 2);
  const start = Math.max(0, Math.min(total - count, selected - half));
  return { start, end: start + count };
}

/** Filter text from a key or a paste: printable text only, never a control. */
function typed(data: string): string | undefined {
  const pasted =
    data.startsWith(PASTE_START) && data.endsWith(PASTE_END)
      ? data.slice(PASTE_START.length, -PASTE_END.length).replace(/[\p{Cc}\p{Cf}]/gu, "")
      : undefined;
  if (pasted !== undefined) return pasted;
  const key = decodeKittyPrintable(data) ?? data;
  return key && !/[\p{Cc}\p{Cf}]/u.test(key) ? key : undefined;
}

function step<T>(values: readonly T[], current: T, delta: number): T {
  const index = values.indexOf(current);
  return values[(index + delta + values.length) % values.length]!;
}

/** Word-wrapped rows of at most `width` columns; a longer word is split. */
function wrap(text: string, width: number): string[] {
  const rows: string[] = [];
  let row = "";
  for (let word of text.split(/\s+/).filter(Boolean)) {
    if (row && visibleWidth(row) + 1 + visibleWidth(word) <= width) {
      row += ` ${word}`;
      continue;
    }
    if (row) rows.push(row);
    while (visibleWidth(word) > width) {
      const head = sliceByColumn(word, 0, width, true);
      if (!head) break;
      rows.push(head);
      word = word.slice(head.length);
    }
    row = word;
  }
  if (row) rows.push(row);
  return rows;
}

/** The Delegation panel's rows, keys and pointer. It reads the session
 * routing on every paint and changes it immediately. `G` and `W` can request
 * a separate save review; this panel never confirms a write. */
export class DelegationPanel {
  private focus: Focus = "presets";
  private row: number;
  private slotRow = 0;
  private filter = "";
  private modelRef: string | undefined;
  /** Joinery may fit only a prefix of these rows. Keep keys and hit ranges
   * together so both paths consult the same paint. */
  private paint?: {
    readonly width: number;
    readonly mode: string;
    readonly focus: Focus;
    readonly rows: readonly Pick<Line, "keys" | "hits" | "whole">[];
  };
  /** A drag along the mode bar: the stop a release would choose. */
  private preview: string | undefined;
  /** The target a press landed on; its click acts. */
  private pressed: { row: number; column: number; target: Target } | undefined;
  private note: Note | undefined;

  constructor(
    private readonly source: DelegationPanelSource,
    private readonly requestSave?: (scope: "user" | "workspace") => void,
  ) {
    const { preset, presets } = source.routing;
    this.row = preset === undefined ? 0 : Math.max(0, presets.indexOf(preset));
  }

  private get routing(): SessionRouting {
    return this.source.routing;
  }

  private rows(): readonly string[] {
    return this.routing.presets;
  }

  /** The mode bar's stops: Off, then every mode in settings order. */
  private stops(): readonly string[] {
    return [OFF, ...this.routing.modes];
  }

  /** The active stop: Off, or the mode while delegation is on. */
  private current(): string {
    return this.routing.enabled ? this.routing.mode : OFF;
  }

  /** Work that keeps delegation from turning off now. */
  private blocking(): number {
    return this.routing.enabled ? this.source.unfinished() : 0;
  }

  /** The highlighted preset, whose slots show. */
  private shown(): string | undefined {
    return this.rows()[this.row];
  }

  private slot(): DelegationSlot {
    return SLOTS[this.slotRow]!;
  }

  private matches(): readonly PanelModel[] {
    const filter = this.filter.toLowerCase();
    return this.source.models().filter(({ ref }) => ref.toLowerCase().includes(filter));
  }

  private efforts(model: string): readonly Effort[] {
    const found = this.source.models().find(({ ref }) => ref === model);
    const levels = found ? LEVELS.filter((level) => found.levels.includes(level)) : LEVELS;
    return ["inherit", ...levels];
  }

  /** Whether the row to be changed was on screen in the latest paint. */
  private visible(key: string | number, paintedBodyRows: number): boolean {
    const rows = this.paint?.rows;
    if (!rows) return false;
    if (typeof key === "number") return key >= 0 && key < rows.length && key < paintedBodyRows;
    return rows.some(
      ({ keys, hits }, row) =>
        row < paintedBodyRows &&
        (keys?.includes(key) ||
          hits?.some(({ target }) => target?.kind === "key" && target.data === key)),
    );
  }

  /** A preview changes the slider glyphs and guideline, not the controls.
   * Track identities even when two clipped labels happen to look identical. */
  pointerRevision(paintedBodyRows: number): string {
    const paint = this.paint;
    return JSON.stringify([paint?.focus, paint?.mode, paint?.rows.slice(0, paintedBodyRows)]);
  }

  render(width: number, maxRows: number): PanelRow[] {
    const { routing, focus } = this;
    const lines: Line[] = [];
    const add: Add = (row, rank, more = {}) => {
      if (!(row instanceof Row)) lines.push({ row, rank, ...more });
      else if (row.width > width) {
        // Only complete, independent key hints and slot IDs before Joinery's
        // ellipsis survive. Selecting a slot is not permission to edit it.
        const hits = row.hits.filter(
          ({ target, end }) => (target?.kind === "key" || target?.kind === "slot") && end < width,
        );
        lines.push({ row: row.spans, rank, hits });
      } else lines.push({ row: row.spans, rank, hits: row.hits, ...more });
    };
    const near = (distance: number): number => (distance === 0 ? FIRST : 10 + distance);
    const presets = this.rows();
    const preset = this.shown();
    const noteLines = this.note ? wrap(this.note.text, width) : [];
    const useSplit =
      focus !== "models" &&
      preset !== undefined &&
      width >= SPLIT_MIN_WIDTH &&
      maxRows >= SPLIT_MIN_ROWS;

    this.modeRows(add, width);
    add(DIVIDER, DIVIDER_RANK);

    if (useSplit) {
      this.splitRows(add, presets, preset, width, maxRows, noteLines.length);
    } else if (focus === "models" && preset !== undefined) {
      this.modelRows(add, near, preset, width, maxRows);
    } else {
      this.stackedPresetRows(add, near, presets, width);
      if (preset !== undefined) {
        add(DIVIDER, DIVIDER_RANK);
        this.stackedSlotRows(add, near, preset, width);
      }
    }

    if (!routing.followsDefault && focus !== "models") {
      add(
        new Row().add("Each role uses its own role preset; the default changes no route.", MUTED),
        30,
      );
    }

    add(DIVIDER, DIVIDER_RANK);
    if (this.note) {
      const style: Style = { color: this.note.tone };
      noteLines.forEach((words, index) => {
        // Keep the first line and the hints ahead of a long note's continuation.
        add(new Row().add(words, style), index === 0 ? FIRST : 1, {
          ...(index + 1 < noteLines.length && {
            cut: [{ text: continued(words, width), ...style }],
          }),
        });
      });
    }
    add(this.hints(width), FIRST);
    return this.keep(lines, maxRows, width);
  }

  /** The full-width slider, then the active or previewed stop's guideline
   * inside a subtle callout stripe. Height stays constant across stops so the
   * dock does not jump. */
  private modeRows(add: Add, width: number): void {
    const { routing, focus } = this;
    const blocking = this.blocking();
    const slider = this.slider(width, blocking > 0);
    add(slider ?? this.stepper(width), focus === "presets" ? 1 : 5, {
      keys: ["mode"],
      ...(slider && { whole: { kind: "slider" } }),
    });

    const stripe = width >= 24;
    const prefixWidth = 2;
    const room = Math.max(1, width - prefixWidth);
    const meaning = (stop: string): string =>
      stop !== OFF ? routing.guideline(stop) : blocking ? cantTurnOff(blocking).text : OFF_TEXT;
    const height = Math.min(
      GUIDELINE_ROWS,
      Math.max(...this.stops().map((stop) => wrap(meaning(stop), room).length)),
    );
    // A quiet breath row between the slider and guideline when everything fits.
    if (stripe) add("", 75);
    const shown = this.preview ?? this.current();
    const text = wrap(meaning(shown), room);
    const blockedPreview = shown === OFF && blocking > 0;
    const barStyle: Style = blockedPreview ? WARNING : shown === OFF ? DIM : ACCENT;
    const textStyle: Style = blockedPreview ? WARNING : MUTED;
    const line = (words: string) =>
      stripe
        ? new Row().add("▎", barStyle).add(" ").add(words, textStyle).spans
        : new Row().pad(prefixWidth).add(words, textStyle).spans;
    const cut = (words: string) => line(continued(words, room));
    for (let index = 0; index < height; index++) {
      const words = text[index];
      const rank = focus !== "presets" ? 45 + index : index < GUIDELINE_FIRST ? 2 : 60 + index;
      if (words === undefined) add("", rank);
      else if (index === height - 1 && text.length > height) add(cut(words), rank);
      else add(line(words), rank, index + 1 < text.length ? { cut: cut(words) } : {});
    }
  }

  /** Off and every mode across one edge-to-edge track: the current stop filled
   * (`●`) and, during a drag, the stop a release would choose ringed (`◉`).
   * Off's track is dashed because past it the `agent_*` tools exist, while
   * steps between modes change only guidance. Undefined when the track between
   * neighbours would vanish. */
  private slider(width: number, blocked: boolean): Row | undefined {
    const stops = this.stops();
    if (stops.length < 2) return undefined;
    const current = this.current();
    const preview = this.preview;
    const enabled = this.routing.enabled;
    const glyph = (stop: string) => (stop === current ? "●" : stop === preview ? "◉" : "○");
    const cells = stops.map((stop) => `${glyph(stop)} ${modeLabel(stop)}`);
    const room = width - cells.reduce((sum, cell) => sum + visibleWidth(cell), 0);
    const gaps = cells.length - 1;
    const baseGap = Math.floor(room / gaps);
    if (baseGap < 3) return undefined;
    const extra = room % gaps;

    const row = new Row();
    stops.forEach((stop, index) => {
      if (index) {
        const gap = baseGap + (index <= extra ? 1 : 0);
        // Off's track is dashed: past it the tools exist, and the modes change only guidance.
        row.add(` ${(index === 1 ? "╌" : "─").repeat(gap - 2)} `, DIM);
      }
      const start = row.width;
      if (stop === current) {
        const style: Style = stop === OFF ? { color: "warning", bold: true } : KEY;
        row.add(cells[index]!, style);
      } else if (stop === preview) {
        const style: Style = stop === OFF && blocked ? WARNING : ACCENT;
        row.add(cells[index]!, style);
      } else {
        const labelStyle: Style = stop === OFF ? (blocked ? DIM : MUTED) : enabled ? MUTED : DIM;
        row.add("○", DIM).add(` ${modeLabel(stop)}`, labelStyle);
      }
      row.cover(start, row.width, { kind: "mode", mode: stop });
    });
    return row;
  }

  /** Compact stepper when the panel is too narrow for the full slider track. */
  private stepper(width: number): Row {
    const current = this.current();
    const labelStyle: Style = current === OFF ? { color: "warning", bold: true } : KEY;
    const control = new Row()
      .add("‹", DIM, { kind: "mode-step", delta: -1 })
      .add(" ")
      .add(modeLabel(current), labelStyle)
      .add(" ")
      .add("›", DIM, { kind: "mode-step", delta: 1 });
    const prefix = new Row().add("Mode ", MUTED);
    // Drop the prefix only if that makes the complete control fit.
    if (control.width <= width && prefix.width + control.width > width) return control;
    return prefix.append(control);
  }

  /** Master-detail split: Presets on the left, highlighted preset's Slots on the right. */
  private splitRows(
    add: Add,
    presets: readonly string[],
    preset: string,
    width: number,
    maxRows: number,
    noteRows: number,
  ): void {
    const { routing, focus } = this;
    const longestName = Math.max(0, ...presets.map((name) => visibleWidth(name)));
    const leftWidth = Math.min(
      SPLIT_LEFT_MAX,
      Math.max(SPLIT_LEFT_MIN, Math.min(width - 42, longestName + 7)),
    );
    const rightWidth = width - leftWidth - visibleWidth(SPLIT_SEP);

    // Reserve room for mode bar, minimal guideline, dividers, header, note & hints.
    const overhead = 1 + GUIDELINE_FIRST + 2 + 1 + (routing.followsDefault ? 0 : 1) + noteRows + 1;
    const listCap = Math.max(SLOTS.length, Math.min(SPLIT_MAX_ROWS, maxRows - overhead));
    const rowCount = Math.max(SLOTS.length, Math.min(presets.length, listCap));
    const { start, end } = windowSlice(presets.length, this.row, rowCount);
    const visiblePresets = presets.slice(start, end);

    const presetsFocused = focus === "presets";
    const slotsFocused = focus === "slots";

    // Header row: PRESETS [n/m]  │  SLOTS · <preset>    [tags]
    const leftHeader = spread(
      new Row().add("PRESETS", presetsFocused ? KEY : MUTED),
      presets.length > rowCount
        ? new Row().add(`${this.row + 1}/${presets.length}`, DIM)
        : new Row(),
      leftWidth,
      1,
    );
    const rightHeader = this.slotsHeader(preset, rightWidth, slotsFocused);
    add(new Row().append(leftHeader).pad(leftWidth).add(SPLIT_SEP, DIM).append(rightHeader), 2);

    const available = new Set(this.source.models().map(({ ref }) => ref));
    const anyEffortChanged = SLOTS.some((slot) => routing.slot(preset, slot).changed.effort);
    const effortPad = this.effortColumnWidth(preset, slotsFocused, anyEffortChanged);

    for (let index = 0; index < rowCount; index++) {
      const presetIndex = start + index;
      const name = presetIndex < end ? visiblePresets[index] : undefined;
      const slot = SLOTS[index];
      const keys: string[] = [];
      const row = new Row();

      if (name !== undefined) {
        const here = presetIndex === this.row;
        const active = routing.preset === name;
        const edited = routing.edited(name);
        const cell = this.presetCell(name, here, presetsFocused, active, edited, leftWidth);
        row.append(cell).pad(leftWidth);
        row.cover(0, leftWidth, { kind: "preset", name });
        keys.push(`preset:${name}`);
      } else {
        row.pad(leftWidth);
      }

      row.add(SPLIT_SEP, DIM);

      if (slot !== undefined) {
        const here = slotsFocused && index === this.slotRow;
        const { row: slotRow, editable } = this.slotCell(
          preset,
          slot,
          here,
          slotsFocused,
          available,
          rightWidth,
          effortPad,
          anyEffortChanged,
        );
        row.append(slotRow);
        if (editable) keys.push(`slot:${preset}:${slot}`);
      }

      const rank =
        (presetsFocused && name !== undefined && presetIndex === this.row) ||
        (slotsFocused && slot !== undefined && index === this.slotRow)
          ? FIRST
          : 3 + index;
      add(row, rank, { ...(keys.length && { keys }) });
    }
  }

  private presetCell(
    name: string,
    here: boolean,
    focused: boolean,
    active: boolean,
    edited: boolean,
    width: number,
  ): Row {
    const cursor = here ? (focused ? "▸" : "·") : " ";
    const cursorStyle = here ? (focused ? ACCENT : MUTED) : DIM;
    const badge = active ? "●" : "";
    const rightSpace = badge ? 2 : 0; // " ●"
    const nameRoom = Math.max(1, width - 2 - (edited ? 1 : 0) - rightSpace);
    const { text, clipped } = clip(name, nameRoom);
    const nameStyle: Style | undefined =
      active && here && focused
        ? KEY
        : active
          ? ACCENT
          : here && focused
            ? BOLD
            : here
              ? undefined
              : MUTED;
    const left = new Row().add(cursor, cursorStyle).add(" ").add(text, nameStyle);
    if (clipped) left.ellipsis(nameStyle);
    if (edited) left.add("*", ACCENT);
    if (!badge) return left;
    return spread(left, new Row().add(badge, ACCENT), width, 1);
  }

  private slotsHeader(preset: string, width: number, editing: boolean): Row {
    const { routing } = this;
    const tags = [
      preset === routing.savedPreset ? { text: "settings default", style: MUTED } : undefined,
      routing.edited(preset) ? { text: "changed", style: ACCENT } : undefined,
      editing ? { text: "editing", style: ACCENT } : undefined,
    ].filter((tag): tag is { text: string; style: Style } => tag !== undefined);
    const left = new Row()
      .add("SLOTS", editing ? KEY : MUTED)
      .add(" · ", DIM)
      .add(preset, editing ? BOLD : undefined);
    const right = new Row();
    tags.forEach((tag, index) => {
      if (index) right.add(" · ", DIM);
      right.add(tag.text, tag.style);
    });
    if (left.width + 4 + right.width <= width) return spread(left, right, width, 4);
    // Drop verbose "settings default" tag first if the header gets tight.
    const compact = tags.filter((tag) => tag.text !== "settings default");
    const shortRight = new Row();
    compact.forEach((tag, index) => {
      if (index) shortRight.add(" · ", DIM);
      shortRight.add(tag.text, tag.style);
    });
    if (shortRight.width && left.width + 2 + shortRight.width <= width)
      return spread(left, shortRight, width, 2);
    return left;
  }

  /** Width of the right-aligned effort column for a preset's 5 slots. */
  private effortColumnWidth(preset: string, editing: boolean, anyChanged: boolean): number {
    const widest = Math.max(...SLOTS.map((slot) => this.routing.slot(preset, slot).effort.length));
    return (editing ? widest + 4 : widest) + (anyChanged ? 1 : 0);
  }

  private slotCell(
    preset: string,
    slot: DelegationSlot,
    here: boolean,
    editing: boolean,
    available: ReadonlySet<string>,
    width: number,
    effortColWidth: number,
    anyEffortChanged: boolean,
  ): { row: Row; editable: boolean } {
    const cell = this.routing.slot(preset, slot);
    const effortInner = effortColWidth - (anyEffortChanged ? 1 : 0);
    const effort = new Row();
    const effortTextStyle: Style | undefined = here ? KEY : cell.effort === "inherit" ? DIM : MUTED;
    if (editing) {
      const innerWidth = cell.effort.length + 4;
      effort
        .pad(effortInner - innerWidth)
        .add("‹", here ? ACCENT : DIM, { kind: "effort", slot, delta: -1 })
        .add(" ")
        .add(cell.effort, effortTextStyle)
        .add(" ")
        .add("›", here ? ACCENT : DIM, { kind: "effort", slot, delta: 1 });
    } else {
      effort.pad(effortInner - cell.effort.length).add(cell.effort, effortTextStyle);
    }
    if (anyEffortChanged) effort.add(cell.changed.effort ? "*" : " ", ACCENT);

    // Prefix: `▸ d5  ` when editing (6 cols), `d5  ` when browsing (4 cols).
    const prefixCols = editing ? 6 : 4;
    const changeCols = cell.changed.model ? 1 : 0;
    const rest = width - prefixCols - changeCols - 2 - effort.width;
    const tag = available.has(cell.model)
      ? ""
      : rest - UNAVAILABLE.length - 2 >= Math.min(visibleWidth(cell.model), 10)
        ? UNAVAILABLE
        : "!";
    const room = rest - (tag ? tag.length + 2 : 0);
    const row = new Row();
    if (editing) row.add(here ? "▸" : " ", ACCENT).add(" ");
    const slotStart = row.width;
    row.add(slot, here ? KEY : DIM).add("  ");
    const modelTarget: Target = { kind: "model-cell", slot };
    const editable = addModelRef(row, cell.model, room, here ? BOLD : undefined, modelTarget);
    if (room > 0 && cell.changed.model) row.add("*", ACCENT, modelTarget);
    if (tag) row.add("  ").add(tag, WARNING);
    row.pad(width - effort.width).append(effort);
    if (editable) row.cover(0, width, { kind: "slot", slot });
    else {
      // With no model visible, the slot ID alone can still take focus in either layout.
      row.hits.length = 0;
      row.cover(slotStart, slotStart + slot.length, { kind: "slot", slot });
    }
    return { row, editable };
  }

  /** Compact single-column preset list for narrow or very short viewports. */
  private stackedPresetRows(
    add: Add,
    near: (distance: number) => number,
    presets: readonly string[],
    width: number,
  ): void {
    const { routing, focus } = this;
    const presetsFocused = focus === "presets";
    add(new Row().add("PRESETS", presetsFocused ? KEY : MUTED), presetsFocused ? 2 : 40);
    presets.forEach((name, index) => {
      const here = index === this.row;
      const active = routing.preset === name;
      const edited = routing.edited(name);
      const tags = [
        active ? "●" : "",
        name === routing.savedPreset ? "settings default" : "",
        edited ? "changed" : "",
      ].filter(Boolean);
      const left = new Row()
        .add(here ? (presetsFocused ? "▸" : "·") : " ", here && presetsFocused ? ACCENT : DIM)
        .add(" ")
        .add(
          name,
          active && here && presetsFocused
            ? KEY
            : active
              ? ACCENT
              : here && presetsFocused
                ? BOLD
                : MUTED,
        )
        .add(edited ? "*" : "", ACCENT);
      const right = new Row();
      tags.forEach((tag, tagIndex) => {
        if (tagIndex) right.add(" · ", DIM);
        right.add(tag, tag === "●" || tag === "changed" ? ACCENT : MUTED);
      });
      const distance = Math.abs(index - this.row);
      add(spread(left, right, width, 2), presetsFocused ? near(distance) : 50 + distance, {
        keys: [`preset:${name}`],
        whole: { kind: "preset", name },
      });
    });
  }

  /** Compact single-column slot list for narrow or very short viewports. */
  private stackedSlotRows(
    add: Add,
    near: (distance: number) => number,
    preset: string,
    width: number,
  ): void {
    const editing = this.focus === "slots";
    add(this.slotsHeader(preset, width, editing), editing ? 2 : 3);
    const available = new Set(this.source.models().map(({ ref }) => ref));
    const anyEffortChanged = SLOTS.some((slot) => this.routing.slot(preset, slot).changed.effort);
    const effortPad = this.effortColumnWidth(preset, editing, anyEffortChanged);
    SLOTS.forEach((slot, index) => {
      const here = editing && index === this.slotRow;
      const { row, editable } = this.slotCell(
        preset,
        slot,
        here,
        editing,
        available,
        width,
        effortPad,
        anyEffortChanged,
      );
      const rank = editing ? near(Math.abs(index - this.slotRow)) : 4 + index;
      add(row, rank, editable ? { keys: [`slot:${preset}:${slot}`] } : {});
    });
  }

  private modelRows(
    add: Add,
    near: (distance: number) => number,
    preset: string,
    width: number,
    maxRows: number,
  ): void {
    const models = this.matches();
    const total = this.source.models().length;
    const selected = Math.max(
      0,
      models.findIndex(({ ref }) => ref === this.modelRef),
    );
    this.modelRef = models[selected]?.ref;

    const headerLeft = new Row()
      .add("MODEL", KEY)
      .add(" · ", DIM)
      .add(`${preset} ${this.slot()}`, BOLD)
      .add("   filter: ", MUTED)
      .add(`${this.filter}▏`);
    const countLabel = this.filter ? `${models.length}/${total}` : `${total}`;
    add(spread(headerLeft, new Row().add(countLabel, DIM), width, 2), 1);

    const listHeight = Math.max(
      SLOTS.length,
      Math.min(Math.max(this.rows().length, SLOTS.length), MODEL_MAX_ROWS),
    );
    if (!models.length) {
      add(new Row().pad(2).add("No matching model with credentials in Pi.", MUTED), FIRST);
      for (let pad = 1; pad < listHeight; pad++) add("", 70 + pad);
      return;
    }

    const currentModel = this.routing.slot(preset, this.slot()).model;
    const visibleCount = Math.min(models.length, Math.max(1, Math.min(listHeight, maxRows)));
    const { start, end } = windowSlice(models.length, selected, visibleCount);
    for (let index = start; index < end; index++) {
      const { ref } = models[index]!;
      const here = index === selected;
      const isCurrent = ref === currentModel;
      const right = isCurrent ? new Row().add("current", MUTED) : new Row();
      const room = Math.max(1, width - 2 - (isCurrent ? right.width + 2 : 0));
      const left = new Row().add(here ? "▸" : " ", ACCENT).add(" ");
      const visible = addModelRef(left, ref, room, here ? KEY : undefined);
      const row = spread(left, right, width, 2);
      const rank = near(Math.abs(index - selected));
      const key = `model:${preset}:${this.slot()}:${ref}`;
      if (!visible) add(row.spans, rank);
      else add(row, rank, { keys: [key], whole: { kind: "model", ref } });
    }
    for (let pad = end - start; pad < listHeight; pad++) add("", 70 + pad);
  }

  /** The keys for this focus; the ones that act alone can be clicked. */
  private hints(width: number): Row {
    const save = this.requestSave && this.focus !== "models" ? [SAVE_HINT] : [];
    const hints: readonly Hint[] =
      this.focus === "presets"
        ? [
            ...HINTS.presets,
            { key: "O", label: this.routing.enabled ? "off" : "on", data: "o" },
            ...save,
          ]
        : [...HINTS[this.focus], ...save];
    const build = (labels: boolean) => {
      const row = new Row();
      hints.forEach(({ key, label, data, alt }, index) => {
        if (index) row.add(labels ? " · " : " ", DIM);
        const target: Target | undefined = data === undefined ? undefined : { kind: "key", data };
        if (key) row.add(key, KEY, target);
        if (alt) row.add("/", DIM).add(alt.key, KEY, { kind: "key", data: alt.data });
        if (labels || !key) row.add(key ? ` ${label}` : label, MUTED, alt ? undefined : target);
      });
      return row;
    };
    const full = build(true);
    return full.width <= width ? full : build(false);
  }

  /** Keep the most important rows that fit, in screen order, and record what
   * each painted row does. */
  private keep(lines: readonly Line[], maxRows: number, width: number): PanelRow[] {
    const order = lines
      .map((line, index) => ({ rank: line.rank, index }))
      .sort((a, b) => a.rank - b.rank || a.index - b.index)
      .slice(0, Math.max(0, maxRows))
      .map(({ index }) => index)
      .sort((a, b) => a - b);
    // No divider first, last or next to another one.
    const shown = order.filter(
      (index, at) =>
        !isDivider(lines[index]!.row) ||
        (at > 0 && at < order.length - 1 && !isDivider(lines[order[at - 1]!]!.row)),
    );
    const rows: PanelRow[] = [];
    const targets = shown.map((index, at) => {
      const { row, cut, keys, hits, whole } = lines[index]!;
      // A guideline or note whose continuation was dropped ends in an ellipsis.
      rows.push(cut && shown[at + 1] !== index + 1 ? cut : row);
      return { keys, hits, whole };
    });
    this.paint = { width, mode: this.current(), focus: this.focus, rows: targets };
    return rows;
  }

  /** End without choosing. A discarded preview needs a repaint. */
  cancelGesture(): boolean {
    const hadPreview = this.preview !== undefined;
    this.preview = undefined;
    this.pressed = undefined;
    return hadPreview;
  }

  handleInput(data: string, paintedBodyRows = this.paint?.rows.length ?? 0): void {
    this.cancelGesture();
    if (this.focus !== "models" && this.requestSave) {
      for (const key of ["g", "w"] as const) {
        if (!matchesKey(data, key) && !matchesKey(data, `shift+${key}`)) continue;
        if (!this.visible(key, paintedBodyRows)) this.note = HIDDEN;
        else this.requestSave(key === "g" ? "user" : "workspace");
        return;
      }
    }
    if (this.focus === "models") this.modelInput(data, paintedBodyRows);
    else if (this.focus === "slots") this.slotInput(data, paintedBodyRows);
    else this.presetInput(data, paintedBodyRows);
  }

  /** Joinery's body pointer. A press claims what it can act on: the mode bar
   * starts a drag that a release ends on the nearest stop; anything else acts
   * on its click. The wheel moves the list under it. */
  handlePointer(event: PanelPointerEvent, paintedBodyRows = this.paint?.rows.length ?? 0): boolean {
    if (event.type === "cancel") {
      this.cancelGesture();
      return true;
    }
    const { type, row, column } = event;
    if (type === "wheel") {
      const target = this.targetAt(row, column, paintedBodyRows);
      return this.wheel(target, Math.sign(event.wheelDelta ?? 0));
    }
    if (type === "press") {
      this.cancelGesture();
      if (event.button !== "left") return false;
      const target = this.targetAt(row, column, paintedBodyRows);
      if (!target) return false;
      if (target.kind === "slider" || target.kind === "mode") {
        this.preview = target.kind === "mode" ? target.mode : this.nearest(column);
        return this.preview !== undefined;
      }
      this.pressed = { row, column, target };
      return true;
    }
    if (type === "drag") {
      if (this.preview !== undefined) this.preview = this.nearest(column) ?? this.preview;
      return true;
    }
    if (type === "release") {
      const preview = this.preview;
      this.preview = undefined;
      if (preview !== undefined && this.modeVisible(paintedBodyRows)) this.choose(preview);
      if (this.pressed && !this.visible(this.pressed.row, paintedBodyRows))
        this.pressed = undefined;
      return true;
    }
    // A click cannot transfer the press to a different control.
    const press = this.pressed;
    this.pressed = undefined;
    if (press && row === press.row && column === press.column && this.visible(row, paintedBodyRows))
      this.act(press.target, paintedBodyRows);
    return true;
  }

  private targetAt(row: number, column: number, paintedBodyRows: number): Target | undefined {
    const paint = this.paint;
    if (!paint || column < 0 || column >= paint.width || !this.visible(row, paintedBodyRows))
      return undefined;
    const painted = paint.rows[row];
    const hit = painted?.hits?.find(({ start, end }) => column >= start && column < end);
    return hit ? hit.target : painted?.whole;
  }

  /** The mode stop nearest a column. */
  private nearest(column: number): string | undefined {
    let best: { mode: string; distance: number } | undefined;
    const slider = this.paint?.rows.find((row) => row.whole?.kind === "slider");
    for (const { target, start, end } of slider?.hits ?? []) {
      if (target?.kind !== "mode") continue;
      const { mode } = target;
      const distance = column < start ? start - column : column >= end ? column - end + 1 : 0;
      if (!best || distance < best.distance) best = { mode, distance };
    }
    return best?.mode;
  }

  private wheel(target: Target | undefined, delta: number): boolean {
    if (!delta || !target) return false;
    this.note = undefined;
    if (target.kind === "preset") {
      this.focus = "presets";
      this.row = Math.max(0, Math.min(this.rows().length - 1, this.row + delta));
    } else if (target.kind === "slot" || target.kind === "model-cell" || target.kind === "effort") {
      this.focus = "slots";
      this.slotRow = Math.max(0, Math.min(SLOTS.length - 1, this.slotRow + delta));
    } else if (target.kind === "model") {
      const models = this.matches();
      const index = Math.max(
        0,
        models.findIndex(({ ref }) => ref === this.modelRef),
      );
      this.modelRef = models[Math.max(0, Math.min(models.length - 1, index + delta))]?.ref;
    } else return false;
    return true;
  }

  private modeVisible(paintedBodyRows: number): boolean {
    return this.paint?.mode === this.current() && this.visible("mode", paintedBodyRows);
  }

  private act(target: Target, paintedBodyRows: number): void {
    switch (target.kind) {
      case "mode-step":
        if (!this.modeVisible(paintedBodyRows)) return;
        return this.choose(this.stepped(target.delta));
      case "preset":
        if (!this.visible(`preset:${target.name}`, paintedBodyRows)) return;
        this.focus = "presets";
        this.row = Math.max(0, this.rows().indexOf(target.name));
        return this.apply(target.name);
      case "slot":
      case "model-cell":
      case "effort": {
        const preset = this.shown();
        if (preset === undefined) return;
        // A key may have moved the preset highlight since these slots were painted.
        if (
          target.kind !== "slot" &&
          !this.visible(`slot:${preset}:${target.slot}`, paintedBodyRows)
        ) {
          this.note = HIDDEN;
          return;
        }
        this.focus = "slots";
        this.slotRow = SLOTS.indexOf(target.slot);
        this.note = undefined;
        if (target.kind === "model-cell") this.openModels(preset);
        else if (target.kind === "effort") this.stepEffort(preset, target.delta);
        return;
      }
      case "model":
        this.modelRef = target.ref;
        return this.chooseModel(paintedBodyRows);
      case "key":
        if (this.paint?.focus !== this.focus) return;
        if (target.data === "o" && this.paint.mode !== this.current()) return;
        return this.handleInput(target.data, paintedBodyRows);
      case "slider":
      case "mode":
        return; // A press there starts a drag; its release chooses.
    }
  }

  private presetInput(data: string, paintedBodyRows: number): void {
    const rows = this.rows();
    if (matchesKey(data, "up")) this.row = Math.max(0, this.row - 1);
    else if (matchesKey(data, "down")) this.row = Math.min(rows.length - 1, this.row + 1);
    else if (matchesKey(data, "enter")) {
      const name = rows[this.row];
      if (name === undefined) return;
      if (this.visible(`preset:${name}`, paintedBodyRows)) this.apply(name);
      else this.note = HIDDEN;
    } else if (
      matchesKey(data, "o") ||
      matchesKey(data, "shift+o") ||
      matchesKey(data, "left") ||
      matchesKey(data, "right")
    ) {
      if (!this.visible("mode", paintedBodyRows)) this.note = HIDDEN;
      else if (matchesKey(data, "left")) this.choose(this.stepped(-1));
      else if (matchesKey(data, "right")) this.choose(this.stepped(1));
      else this.toggle();
    } else if (matchesKey(data, "tab") || matchesKey(data, "e") || matchesKey(data, "shift+e")) {
      if (this.shown() === undefined) return;
      this.focus = "slots";
      this.note = undefined;
    }
  }

  private apply(name: string): void {
    const { routing } = this;
    const choice = routing.usePreset(name);
    this.note =
      choice === "unchanged"
        ? {
            text: "Every role in this session uses its own role preset; the default changes no route.",
            tone: "warning",
          }
        : routing.enabled
          ? {
              text: `New Agents in roles without a role preset use ${name}.`,
              tone: "success",
            }
          : {
              text: `New Agents in roles without a role preset use ${name} once delegation is on.`,
              tone: "success",
            };
  }

  /** The stop `delta` steps along the mode bar, held at its ends so that Off is
   * never one wrap away. */
  private stepped(delta: -1 | 1): string {
    const stops = this.stops();
    const index = stops.indexOf(this.current()) + delta;
    return stops[Math.max(0, Math.min(stops.length - 1, index))]!;
  }

  /** Move to `stop`: Off, or a mode, which turns delegation on. */
  private choose(stop: string): void {
    if (stop === this.current()) return;
    if (stop === OFF) return this.turnOff();
    this.routing.setMode(stop);
    if (this.routing.enabled) this.note = undefined;
    else this.turnOn();
  }

  /** `O`: Off, or on again in the mode it had. */
  private toggle(): void {
    if (this.routing.enabled) this.turnOff();
    else this.turnOn();
  }

  private turnOn(): void {
    this.routing.setEnabled(true);
    this.note = { text: "On: new Agents can start in this session.", tone: "success" };
  }

  private turnOff(): void {
    const unfinished = this.source.unfinished();
    if (unfinished) {
      this.note = cantTurnOff(unfinished);
      return;
    }
    this.routing.setEnabled(false);
    this.note = {
      text: "Off: the agent_* tools are hidden until you choose a mode or press O.",
      tone: "success",
    };
  }

  private slotInput(data: string, paintedBodyRows: number): void {
    const { routing } = this;
    const preset = this.shown();
    if (preset === undefined) {
      this.focus = "presets";
      return;
    }
    const digit = /^[1-5]$/.test(data) ? Number(data) : undefined;
    const edits =
      matchesKey(data, "left") ||
      matchesKey(data, "right") ||
      matchesKey(data, "m") ||
      matchesKey(data, "shift+m") ||
      matchesKey(data, "r") ||
      matchesKey(data, "shift+r");
    if (edits && !this.visible(`slot:${preset}:${this.slot()}`, paintedBodyRows)) {
      this.note = HIDDEN;
      return;
    }
    if (digit !== undefined) this.slotRow = SLOTS.indexOf(`d${digit}` as DelegationSlot);
    else if (matchesKey(data, "up")) this.slotRow = Math.max(0, this.slotRow - 1);
    else if (matchesKey(data, "down")) this.slotRow = Math.min(SLOTS.length - 1, this.slotRow + 1);
    else if (matchesKey(data, "left") || matchesKey(data, "right")) {
      this.stepEffort(preset, matchesKey(data, "left") ? -1 : 1);
    } else if (matchesKey(data, "m") || matchesKey(data, "shift+m")) this.openModels(preset);
    else if (matchesKey(data, "r") || matchesKey(data, "shift+r")) {
      routing.resetSlot(preset, this.slot());
      const warning = this.inheritanceWarning(preset);
      this.note = warning
        ? { ...warning, text: `Reset to settings. ${warning.text}` }
        : { text: `${preset} ${this.slot()} is back to its settings.`, tone: "success" };
    } else if (matchesKey(data, "tab")) {
      this.focus = "presets";
      this.note = undefined;
    }
  }

  private stepEffort(preset: string, delta: -1 | 1): void {
    const { routing } = this;
    const cell = routing.slot(preset, this.slot());
    routing.setEffort(preset, this.slot(), step(this.efforts(cell.model), cell.effort, delta));
    this.note = this.inheritanceWarning(preset);
  }

  private inheritanceWarning(
    preset: string,
    choice?: PanelModel,
    previous?: Effort,
  ): Note | undefined {
    const slot = this.slot();
    const cell = this.routing.slot(preset, slot);
    if (cell.effort !== "inherit") return;
    const model = choice ?? this.source.models().find(({ ref }) => ref === cell.model);
    if (!model) return;
    const parent = this.source.parentThinking();
    if (this.routing.canInherit(parent, model.levels)) return;
    const fix = model.levels.includes("off")
      ? "Set effort to off or choose another model."
      : LEVELS.some((level) => model.levels.includes(level))
        ? "Choose a fixed effort or another model."
        : "Choose another model.";
    const change = previous ? ` Changed ${previous} to inherit.` : "";
    return {
      text: `${preset} ${slot}: new Agents cannot start.${change} ${model.ref} cannot inherit parent thinking (${parent}). ${fix}`,
      tone: "warning",
    };
  }

  private openModels(preset: string): void {
    this.filter = "";
    this.modelRef = this.routing.slot(preset, this.slot()).model;
    this.focus = "models";
    this.note = undefined;
  }

  private modelInput(data: string, paintedBodyRows: number): void {
    const preset = this.shown();
    if (preset === undefined || matchesKey(data, "tab")) {
      this.focus = "slots";
      return;
    }
    if (matchesKey(data, "up") || matchesKey(data, "down")) {
      const models = this.matches();
      const index = Math.max(
        0,
        models.findIndex(({ ref }) => ref === this.modelRef),
      );
      const delta = matchesKey(data, "up") ? -1 : 1;
      this.modelRef = models[Math.max(0, Math.min(models.length - 1, index + delta))]?.ref;
    } else if (matchesKey(data, "backspace")) {
      this.filter = [...this.filter].slice(0, -1).join("");
      this.modelRef = undefined;
    } else if (matchesKey(data, "enter")) this.chooseModel(paintedBodyRows);
    else {
      const text = typed(data);
      if (text === undefined) return;
      this.filter += text;
      this.modelRef = undefined;
    }
  }

  /** Use the selected model: only one on a painted row, and only while Pi still lists it. */
  private chooseModel(paintedBodyRows: number): void {
    const { routing } = this;
    const preset = this.shown();
    const ref = this.modelRef;
    if (preset === undefined || ref === undefined) return;
    if (!this.visible(`model:${preset}:${this.slot()}:${ref}`, paintedBodyRows)) {
      this.note = HIDDEN;
      return;
    }
    const choice = this.matches().find((model) => model.ref === ref);
    if (!choice) {
      this.note = { text: "The selected model is no longer available in Pi.", tone: "warning" };
      return;
    }
    const slot = this.slot();
    routing.setModel(preset, slot, choice.ref);
    const { effort } = routing.slot(preset, slot);
    if (effort !== "inherit" && !choice.levels.includes(effort)) {
      routing.setEffort(preset, slot, "inherit");
      this.note = this.inheritanceWarning(preset, choice, effort) ?? {
        text: `${choice.ref} does not accept ${effort}; ${slot} now inherits the parent's thinking.`,
        tone: "warning",
      };
    } else {
      this.note = this.inheritanceWarning(preset, choice) ?? {
        text: `${preset} ${slot} uses ${choice.ref} for new Agents.`,
        tone: "success",
      };
    }
    this.focus = "slots";
  }
}
