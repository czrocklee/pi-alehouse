import { sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import type { PanelRow, PanelSpan } from "../../joinery/index.ts";
import { DELEGATION_SLOTS, type DelegationSlot } from "../settings/delegation.ts";
import type { SessionRouting } from "../runtime/session-routing.ts";

export type Focus = "presets" | "slots" | "models";
/** A note after a key or click: what changed, or why nothing did. */
export type Note = { readonly text: string; readonly tone: "success" | "warning" };
type Style = Omit<PanelSpan, "text">;

/** What a press on a painted cell does. */
export type Target =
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
  | { readonly kind: "key"; readonly data: string; readonly selection?: HintSelection };

type HintSelection = {
  readonly preset?: string;
  readonly slot?: DelegationSlot;
  readonly ref?: string;
};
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

const UNAVAILABLE = "unavailable";
/** Slots top-down, strongest first, as the parent rates difficulty 5 to 1. */
export const SLOTS: readonly DelegationSlot[] = [...DELEGATION_SLOTS].reverse();
/** The mode bar's first stop, delegation Off. `off` is a reserved mode name, so
 * no mode takes its place. */
export const OFF = "off";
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
  readonly usesSelection?: boolean;
  readonly alt?: { readonly key: string; readonly data: string };
};
const SAVE_HINT: Hint = { key: "G", data: "g", alt: { key: "W", data: "w" }, label: "save" };
const HINTS: Record<Focus, readonly Hint[]> = {
  presets: [
    { key: "←→", label: "mode" },
    { key: "↑↓", label: "preset" },
    { key: "Enter", label: "use", data: "\r", usesSelection: true },
    { key: "E", label: "slots", data: "e", usesSelection: true },
  ],
  slots: [
    { key: "↑↓", label: "slot" },
    { key: "←→", label: "effort" },
    { key: "M", label: "model", data: "m", usesSelection: true },
    { key: "R", label: "reset", data: "r", usesSelection: true },
    { key: "Tab", label: "presets", data: "\t" },
  ],
  models: [
    { key: "", label: "type to filter" },
    { key: "↑↓", label: "choose" },
    { key: "Enter", label: "use", data: "\r", usesSelection: true },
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

export const cantTurnOff = (unfinished: number): Note => ({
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

export interface DelegationPaint {
  readonly width: number;
  readonly mode: string;
  readonly focus: Focus;
  readonly rows: readonly Pick<Line, "keys" | "hits" | "whole">[];
}

interface DelegationView {
  readonly routing: Pick<
    SessionRouting,
    "presets" | "preset" | "savedPreset" | "followsDefault" | "slot" | "edited" | "guideline"
  >;
  readonly focus: Focus;
  readonly row: number;
  readonly slotRow: number;
  readonly current: string;
  readonly stops: readonly string[];
  readonly preview?: string;
  readonly blocking: number;
  readonly note?: Note;
  readonly save: boolean;
  readonly filter: string;
  readonly models: readonly { readonly ref: string }[];
  readonly modelCount: number;
  readonly modelRef?: string;
}

const near = (distance: number): number => (distance === 0 ? FIRST : 10 + distance);

/** Build matching text and target rows. Only the panel can act on a target. */
export function layoutDelegation(view: DelegationView, width: number, maxRows: number) {
  const { routing, focus } = view;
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

  const presets = routing.presets;
  let modelRef: string | undefined;
  const preset = presets[view.row];
  const noteLines = view.note ? wrap(view.note.text, width) : [];
  const useSplit =
    focus !== "models" &&
    preset !== undefined &&
    width >= SPLIT_MIN_WIDTH &&
    maxRows >= SPLIT_MIN_ROWS;

  modeRows(view, add, width);
  add(DIVIDER, DIVIDER_RANK);

  if (useSplit) {
    splitRows(view, add, presets, preset, width, maxRows, noteLines.length);
  } else if (focus === "models" && preset !== undefined) {
    modelRef = modelRows(view, add, preset, width, maxRows);
  } else {
    stackedPresetRows(view, add, presets, width);
    if (preset !== undefined) {
      add(DIVIDER, DIVIDER_RANK);
      stackedSlotRows(view, add, preset, width);
    }
  }

  if (!routing.followsDefault && focus !== "models") {
    add(
      new Row().add("Each role uses its own role preset; the default changes no route.", MUTED),
      30,
    );
  }

  add(DIVIDER, DIVIDER_RANK);
  if (view.note) {
    const style: Style = { color: view.note.tone };
    noteLines.forEach((words, index) => {
      // Keep the first line and the hints ahead of a long note's continuation.
      add(new Row().add(words, style), index === 0 ? FIRST : 1, {
        ...(index + 1 < noteLines.length && {
          cut: [{ text: continued(words, width), ...style }],
        }),
      });
    });
  }
  add(
    hints(view, width, {
      preset,
      slot: focus === "presets" ? undefined : SLOTS[view.slotRow],
      ref: modelRef,
    }),
    FIRST,
  );
  const { rows, targets } = keep(lines, maxRows);
  const paint: DelegationPaint = { width, mode: view.current, focus, rows: targets };
  return { rows, paint, modelRef };
}

/** The full-width slider, then the active or previewed stop's guideline
 * inside a subtle callout stripe. Height stays constant across stops so the
 * dock does not jump. */
function modeRows(view: DelegationView, add: Add, width: number): void {
  const { routing, focus } = view;
  const blocking = view.blocking;
  const slider = modeSlider(view, width, blocking > 0);
  add(slider ?? stepper(view, width), focus === "presets" ? 1 : 5, {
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
    Math.max(...view.stops.map((stop) => wrap(meaning(stop), room).length)),
  );
  // A quiet breath row between the slider and guideline when everything fits.
  if (stripe) add("", 75);
  const shown = view.preview ?? view.current;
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
function modeSlider(view: DelegationView, width: number, blocked: boolean): Row | undefined {
  const stops = view.stops;
  if (stops.length < 2) return undefined;
  const current = view.current;
  const preview = view.preview;
  const enabled = current !== OFF;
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
function stepper(view: DelegationView, width: number): Row {
  const current = view.current;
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
function splitRows(
  view: DelegationView,
  add: Add,
  presets: readonly string[],
  preset: string,
  width: number,
  maxRows: number,
  noteRows: number,
): void {
  const { routing, focus } = view;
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
  const { start, end } = windowSlice(presets.length, view.row, rowCount);

  const presetsFocused = focus === "presets";
  const slotsFocused = focus === "slots";

  // Header row: PRESETS [n/m]  │  SLOTS · <preset>    [tags]
  const leftHeader = spread(
    new Row().add("PRESETS", presetsFocused ? KEY : MUTED),
    presets.length > rowCount ? new Row().add(`${view.row + 1}/${presets.length}`, DIM) : new Row(),
    leftWidth,
    1,
  );
  const rightHeader = slotsHeader(view, preset, rightWidth, slotsFocused);
  add(new Row().append(leftHeader).pad(leftWidth).add(SPLIT_SEP, DIM).append(rightHeader), 2);

  const slots = slotCells(view, preset, rightWidth);

  for (let index = 0; index < rowCount; index++) {
    const presetIndex = start + index;
    const name = presetIndex < end ? presets[presetIndex] : undefined;
    const slot = slots[index];
    const keys: string[] = [];
    const row = new Row();

    if (name !== undefined) {
      const here = presetIndex === view.row;
      const active = routing.preset === name;
      const edited = routing.edited(name);
      const cell = presetCell(name, here, presetsFocused, active, edited, leftWidth);
      row.append(cell).pad(leftWidth);
      row.cover(0, leftWidth, { kind: "preset", name });
      keys.push(`preset:${name}`);
    } else {
      row.pad(leftWidth);
    }

    row.add(SPLIT_SEP, DIM);

    if (slot) {
      row.append(slot.row);
      if (slot.key) keys.push(slot.key);
    }

    const rank =
      (presetsFocused && name !== undefined && presetIndex === view.row) ||
      (slotsFocused && slot !== undefined && index === view.slotRow)
        ? FIRST
        : 3 + index;
    add(row, rank, { ...(keys.length && { keys }) });
  }
}

function presetCell(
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

function slotsHeader(view: DelegationView, preset: string, width: number, editing: boolean): Row {
  const { routing } = view;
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

/** Size and paint both layouts from the same five slot readings. */
function slotCells(view: DelegationView, preset: string, width: number) {
  const editing = view.focus === "slots";
  const available = new Set(view.models.map(({ ref }) => ref));
  const cells = SLOTS.map((slot) => view.routing.slot(preset, slot));
  const anyEffortChanged = cells.some((cell) => cell.changed.effort);
  const effortInner = Math.max(...cells.map((cell) => cell.effort.length)) + (editing ? 4 : 0);
  return cells.map((cell, index) => {
    const slot = SLOTS[index]!;
    const here = editing && index === view.slotRow;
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
    return { row, key: editable ? `slot:${preset}:${slot}` : undefined };
  });
}

/** Compact single-column preset list for narrow or very short viewports. */
function stackedPresetRows(
  view: DelegationView,
  add: Add,
  presets: readonly string[],
  width: number,
): void {
  const { routing, focus } = view;
  const presetsFocused = focus === "presets";
  add(new Row().add("PRESETS", presetsFocused ? KEY : MUTED), presetsFocused ? 2 : 40);
  presets.forEach((name, index) => {
    const here = index === view.row;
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
    const distance = Math.abs(index - view.row);
    add(spread(left, right, width, 2), presetsFocused ? near(distance) : 50 + distance, {
      keys: [`preset:${name}`],
      whole: { kind: "preset", name },
    });
  });
}

/** Compact single-column slot list for narrow or very short viewports. */
function stackedSlotRows(view: DelegationView, add: Add, preset: string, width: number): void {
  const editing = view.focus === "slots";
  add(slotsHeader(view, preset, width, editing), editing ? 2 : 3);
  slotCells(view, preset, width).forEach(({ row, key }, index) => {
    const rank = editing ? near(Math.abs(index - view.slotRow)) : 4 + index;
    add(row, rank, key ? { keys: [key] } : {});
  });
}

function modelRows(
  view: DelegationView,
  add: Add,
  preset: string,
  width: number,
  maxRows: number,
): string | undefined {
  const { models, modelCount: total } = view;
  const slot = SLOTS[view.slotRow]!;
  const selected = Math.max(
    0,
    models.findIndex(({ ref }) => ref === view.modelRef),
  );

  const headerLeft = new Row()
    .add("MODEL", KEY)
    .add(" · ", DIM)
    .add(`${preset} ${slot}`, BOLD)
    .add("   filter: ", MUTED)
    .add(`${view.filter}▏`);
  const countLabel = view.filter ? `${models.length}/${total}` : `${total}`;
  add(spread(headerLeft, new Row().add(countLabel, DIM), width, 2), 1);

  const listHeight = Math.max(
    SLOTS.length,
    Math.min(Math.max(view.routing.presets.length, SLOTS.length), MODEL_MAX_ROWS),
  );
  if (!models.length) {
    add(new Row().pad(2).add("No matching model with credentials in Pi.", MUTED), FIRST);
    for (let pad = 1; pad < listHeight; pad++) add("", 70 + pad);
    return;
  }

  const currentModel = view.routing.slot(preset, slot).model;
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
    const key = `model:${preset}:${slot}:${ref}`;
    if (!visible) add(row.spans, rank);
    else add(row, rank, { keys: [key], whole: { kind: "model", ref } });
  }
  for (let pad = end - start; pad < listHeight; pad++) add("", 70 + pad);
  return models[selected]?.ref;
}

/** The keys for this focus; the ones that act alone can be clicked. */
function hints(view: DelegationView, width: number, selection: HintSelection): Row {
  const save = view.save && view.focus !== "models" ? [SAVE_HINT] : [];
  const items: readonly Hint[] =
    view.focus === "presets"
      ? [
          ...HINTS.presets,
          { key: "O", label: view.current !== OFF ? "off" : "on", data: "o" },
          ...save,
        ]
      : [...HINTS[view.focus], ...save];
  const build = (labels: boolean) => {
    const row = new Row();
    items.forEach(({ key, label, data, alt, usesSelection }, index) => {
      if (index) row.add(labels ? " · " : " ", DIM);
      const target: Target | undefined =
        data === undefined
          ? undefined
          : { kind: "key", data, selection: usesSelection ? selection : undefined };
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
function keep(lines: readonly Line[], maxRows: number) {
  const order = [...lines.keys()]
    .sort((a, b) => lines[a]!.rank - lines[b]!.rank)
    .slice(0, Math.max(0, maxRows))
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
  return { rows, targets };
}
