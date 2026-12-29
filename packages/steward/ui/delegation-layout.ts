import { sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { formatRange } from "../../joinery/format.ts";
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
  | { readonly kind: "model"; readonly ref: string };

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
const SPLIT_MIN_ROWS = 10;
const SPLIT_LEFT_MIN = 16;
const SPLIT_LEFT_MAX = 24;
const SPLIT_SEP = " │ ";
/** The split list and the picker that replaces it show at most eight entries. */
const MAX_LIST_ROWS = 8;
const PRESETS = "Presets";
/** Rows under the mode bar the panel keeps, whichever stop it shows, so the dock does not jump. */
const GUIDELINE_ROWS = 6;
/** Guideline rows that outrank secondary rows while presets have focus. */
const GUIDELINE_FIRST = 2;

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
/** The selected row and the last note always come first. */
const FIRST = 0;
/** Dividers show only when everything else fits. */
const DIVIDER_RANK = 90;

export type DelegationStartupIssue = "no_roles" | "invalid_settings" | "no_routes";

export function closedDelegation(
  issue?: DelegationStartupIssue,
  command?: string,
): { message: string; level: "info" | "warning" } {
  const inspect = (arg: string) =>
    command
      ? `Run ${command} ${arg}`
      : `If Pi's picker lists Steward's Delegation command, add "${arg}"`;
  const reload = "Start a new session (/new in the TUI) to load YAML edits.";
  if (issue === "no_routes")
    return {
      message: `No role passed the tool check at startup. ${inspect("--status")} to see which tools blocked each role. ${reload}`,
      level: "warning",
    };
  const lines = ["Delegation is not open in this session."];
  if (issue === "no_roles") lines.push("No roles were configured at startup.");
  if (issue === "invalid_settings")
    lines.push("Steward could not read or validate delegation settings at startup.");
  lines.push(`${inspect("settings")} to inspect saved settings and find the configuration guide.`);
  if (issue) lines.push(reload);
  return { message: lines.join(" "), level: issue === "invalid_settings" ? "warning" : "info" };
}

export const cantTurnOff = (unfinished: number): Note => ({
  text: `Cannot turn off: ${unfinished} unfinished. Wait for active work or stop it in Agent Detail (Alt+A). For questions, have the parent answer (agent_answer) or release the Agent (agent_kill).`,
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
    row.add(text.slice(0, slash + 1), MUTED, target);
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
  /** False while the keyboard is elsewhere: the cursor is dim and no list is accented. */
  readonly keyboard: boolean;
  readonly row: number;
  readonly slotRow: number;
  readonly current: string;
  readonly stops: readonly string[];
  readonly preview?: string;
  readonly blocking: number;
  readonly note?: Note;
  readonly filter: string;
  readonly models: readonly { readonly ref: string }[];
  readonly modelCount: number;
  readonly modelRef?: string;
}

/** Edits must match the painted preset and slot, not just the row number. */
export const paintKey = {
  preset: (name: string) => `preset:${name}`,
  slot: (preset: string, slot: DelegationSlot) => `slot:${preset}:${slot}`,
  model: (preset: string, slot: DelegationSlot, ref: string) => `model:${preset}:${slot}:${ref}`,
};

/** Navigation and painting both start at the first match if the selection disappeared. */
export function modelIndex(models: DelegationView["models"], selected?: string): number {
  return Math.max(
    0,
    models.findIndex(({ ref }) => ref === selected),
  );
}

const near = (distance: number): number => (distance === 0 ? FIRST : 10 + distance);

/** Build matching text and target rows. Only the panel can act on a target. */
export function layoutDelegation(view: DelegationView, width: number, maxRows: number) {
  const { routing, focus } = view;
  const lines: Line[] = [];
  const add: Add = (row, rank, more = {}) => {
    if (!(row instanceof Row)) lines.push({ row, rank, ...more });
    else if (row.width > width) {
      // Only a complete slot ID before Joinery's ellipsis survives. Selecting a
      // slot is not permission to edit it.
      const hits = row.hits.filter(({ target, end }) => target?.kind === "slot" && end < width);
      lines.push({ row: row.spans, rank, hits });
    } else lines.push({ row: row.spans, rank, hits: row.hits, ...more });
  };

  const presets = routing.presets;
  let modelRef: string | undefined;
  const preset = presets[view.row];
  const useSplit =
    focus !== "models" &&
    preset !== undefined &&
    width >= SPLIT_MIN_WIDTH &&
    maxRows >= SPLIT_MIN_ROWS;

  const noteRows = modeRows(view, add, width);
  add(DIVIDER, DIVIDER_RANK);
  let stackedHeader = -1;
  if (useSplit) {
    splitRows(view, add, presets, preset, width, maxRows, noteRows);
  } else if (focus === "models" && preset !== undefined) {
    // Besides the models: the mode, this heading and the note.
    modelRef = modelRows(view, add, preset, width, maxRows - 2 - noteRows);
  } else {
    stackedHeader = lines.length;
    add("", focus === "presets" ? 2 : 40); // Filled once we know the visible range.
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

  const { rows, targets, shown } = keep(lines, maxRows);
  const at = shown.indexOf(stackedHeader);
  if (at >= 0) {
    const first = stackedHeader + 1;
    const visible = shown.filter((i) => i >= first && i < first + presets.length);
    const start = (visible[0] ?? first) - first;
    rows[at] = presetHeading(view, width, presets.length, start, start + visible.length).spans;
  }
  const paint: DelegationPaint = { width, mode: view.current, focus, rows: targets };
  return { rows, paint, modelRef };
}

/** The full-width slider, then a callout stripe with the active or previewed
 * stop's guideline, or with the last note in its place until the next key.
 * Preview replaces the text, not the note's height or priority: reflow
 * under the pointer would cancel the drag. */
function modeRows(view: DelegationView, add: Add, width: number): number {
  const { routing, focus, blocking, preview } = view;
  const slider = modeSlider(view, width, blocking > 0);
  add(slider ?? stepper(view, width), focus === "presets" ? 1 : 5, {
    keys: ["mode"],
    ...(slider && { whole: { kind: "slider" } }),
  });

  const stripe = width >= 24;
  const prefixWidth = 2;
  const room = Math.max(1, width - prefixWidth);
  const shown = preview ?? view.current;
  const off = blocking ? cantTurnOff(blocking).text : OFF_TEXT;
  let guidance: string[] = [];
  let longest = 0;
  for (const stop of view.stops) {
    const words = wrap(stop === OFF ? off : routing.guideline(stop), room);
    if (stop === shown) guidance = words;
    longest = Math.max(longest, words.length);
  }
  if (stripe) add("", 75);
  const noteRows = view.note ? wrap(view.note.text, room) : [];
  const note = preview === undefined ? view.note : undefined;
  const text = note ? noteRows : guidance;
  const limit = note ? text.length : GUIDELINE_ROWS;
  const height = Math.max(Math.min(GUIDELINE_ROWS, longest), noteRows.length);
  const blockedPreview = shown === OFF && blocking > 0;
  const tone: Style | undefined = note
    ? { color: note.tone }
    : blockedPreview
      ? WARNING
      : undefined;
  const highlight = shown !== OFF && (view.keyboard || preview !== undefined);
  const barStyle = tone ?? (highlight ? ACCENT : DIM);
  const textStyle: Style = tone ?? MUTED;
  const line = (words: string) =>
    stripe
      ? new Row().add("▎", barStyle).add(" ").add(words, textStyle).spans
      : new Row().pad(prefixWidth).add(words, textStyle).spans;
  const cut = (words: string) => line(continued(words, room));
  for (let index = 0; index < height; index++) {
    const words = index < limit ? text[index] : undefined;
    const rank =
      index < noteRows.length
        ? Math.min(index, 1)
        : focus !== "presets"
          ? 45 + index
          : index < GUIDELINE_FIRST
            ? 2
            : 60 + index;
    if (words === undefined) add("", rank);
    else if (index === limit - 1 && text.length > limit) add(cut(words), rank);
    else add(line(words), rank, index + 1 < text.length ? { cut: cut(words) } : {});
  }
  return noteRows.length;
}

function currentModeStyle(view: DelegationView): Style {
  if (view.current === OFF) return { color: "warning", bold: true };
  return view.keyboard ? KEY : BOLD;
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
      row.add(cells[index]!, currentModeStyle(view));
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
  const control = new Row()
    .add("‹", DIM, { kind: "mode-step", delta: -1 })
    .add(" ")
    .add(modeLabel(view.current), currentModeStyle(view))
    .add(" ")
    .add("›", DIM, { kind: "mode-step", delta: 1 });
  const prefix = new Row().add("Mode ", MUTED);
  // Drop the prefix only if that makes the complete control fit.
  if (control.width <= width && prefix.width + control.width > width) return control;
  return prefix.append(control);
}

/** Presets occupy the contiguous window [start, end) in either layout. */
function presetHeading(
  view: DelegationView,
  width: number,
  total: number,
  start: number,
  end: number,
): Row {
  const title = new Row().add(PRESETS, heading(view, view.focus === "presets"));
  if (end === start || end - start === total) return title;
  return spread(title, new Row().add(formatRange(start + 1, end, total), MUTED), width, 1);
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
  // Reserve the mode, callout and heading. Sacrifice the divider and role
  // notice before a slot, but never count a row a long note would displace.
  const room = Math.max(1, maxRows - 2 - Math.max(GUIDELINE_FIRST, noteRows));
  const preferred = room - (routing.followsDefault ? 1 : 2);
  const total = presets.length;
  const rowCount = Math.min(
    room,
    Math.max(SLOTS.length, Math.min(total, MAX_LIST_ROWS, preferred)),
  );
  const { start, end } = windowSlice(total, view.row, rowCount);

  const longestName = Math.max(0, ...presets.map((name) => visibleWidth(name)));
  const leftWidth = Math.min(
    SPLIT_LEFT_MAX,
    Math.max(
      SPLIT_LEFT_MIN,
      Math.min(width - 42, longestName + 7),
      // The widest range, so that scrolling does not move the column.
      total > rowCount ? PRESETS.length + 1 + visibleWidth(formatRange(total, total, total)) : 0,
    ),
  );
  const rightWidth = width - leftWidth - visibleWidth(SPLIT_SEP);

  const presetsFocused = focus === "presets";
  const slotsFocused = focus === "slots";

  const leftHeader = presetHeading(view, leftWidth, total, start, end);
  const rightHeader = slotsHeader(view, preset, rightWidth, slotsFocused);
  add(new Row().append(leftHeader).pad(leftWidth).add(SPLIT_SEP, DIM).append(rightHeader), 2);

  const slots = slotCells(view, preset, rightWidth);
  const slotStart = slotsFocused ? windowSlice(slots.length, view.slotRow, rowCount).start : 0;
  for (let index = 0; index < rowCount; index++) {
    const presetIndex = start + index;
    const name = presetIndex < end ? presets[presetIndex] : undefined;
    const slot = slots[slotStart + index];
    const keys: string[] = [];
    const row = new Row();

    if (name !== undefined) {
      const here = presetsFocused && presetIndex === view.row;
      row.append(presetCell(view, name, here, leftWidth).row).pad(leftWidth);
      row.cover(0, leftWidth, { kind: "preset", name });
      keys.push(paintKey.preset(name));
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
      (slotsFocused && slotStart + index === view.slotRow)
        ? FIRST
        : 3 + index;
    add(row, rank, { ...(keys.length && { keys }) });
  }
}

/** Of several lists, only the one taking keys has an accent heading. */
const heading = (view: DelegationView, takesKeys: boolean): Style =>
  takesKeys && view.keyboard ? KEY : BOLD;

/** The cursor column of a row. */
const cursor = (view: DelegationView, here: boolean): Row =>
  new Row().add(here ? "▸" : " ", view.keyboard ? ACCENT : DIM).add(" ");

/** A preset's name and marks. `named` is false when no part of the name fits. */
function presetCell(
  view: DelegationView,
  name: string,
  here: boolean,
  width: number,
): { row: Row; named: boolean } {
  const edited = view.routing.edited(name);
  const badge = view.routing.preset === name ? "●" : "";
  const rightSpace = badge ? 2 : 0; // " ●"
  const nameRoom = Math.max(1, width - 2 - (edited ? 1 : 0) - rightSpace);
  const { text, clipped } = clip(name, nameRoom);
  const badgeStyle = view.keyboard && badge ? ACCENT : undefined;
  const nameStyle = here && view.keyboard ? KEY : badgeStyle;
  const left = cursor(view, here).add(text, nameStyle);
  if (clipped) left.ellipsis(nameStyle);
  if (edited) left.add("*", ACCENT);
  const row = badge ? spread(left, new Row().add(badge, badgeStyle), width, 1) : left;
  return { row, named: text !== "" };
}

function slotsHeader(view: DelegationView, preset: string, width: number, editing: boolean): Row {
  const { routing } = view;
  const left = new Row().add("Slots", heading(view, editing)).add(" · ", DIM).add(preset, BOLD);
  const changed = routing.edited(preset) ? new Row().add("changed", ACCENT) : new Row();
  if (preset === routing.savedPreset) {
    const both = new Row().add("settings default", MUTED);
    if (changed.width) both.add(" · ", DIM).append(changed);
    if (left.width + 4 + both.width <= width) return spread(left, both, width, 4);
  }
  return spread(left, changed, width);
}

/** Size and paint both layouts from the same five slot readings. */
function slotCells(view: DelegationView, preset: string, width: number) {
  const editing = view.focus === "slots";
  const available = new Set(view.models.map(({ ref }) => ref));
  const cells = SLOTS.map((slot) => view.routing.slot(preset, slot));
  const anyEffortChanged = cells.some((cell) => cell.changed.effort);
  const effortWidth = Math.max(...cells.map((cell) => cell.effort.length));
  return cells.map((cell, index) => {
    const slot = SLOTS[index]!;
    const here = editing && index === view.slotRow;
    const selected = here && view.keyboard;
    const effort = new Row().pad(effortWidth - cell.effort.length);
    const effortTextStyle: Style | undefined = selected
      ? KEY
      : cell.effort === "inherit"
        ? MUTED
        : undefined;
    if (editing) {
      effort
        .add("‹", selected ? ACCENT : DIM, { kind: "effort", slot, delta: -1 })
        .add(" ")
        .add(cell.effort, effortTextStyle)
        .add(" ")
        .add("›", selected ? ACCENT : DIM, { kind: "effort", slot, delta: 1 });
    } else effort.add(cell.effort, effortTextStyle);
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
    if (editing) row.append(cursor(view, here));
    const slotStart = row.width;
    row.add(slot, selected ? KEY : MUTED).add("  ");
    const modelTarget: Target = { kind: "model-cell", slot };
    const editable = addModelRef(row, cell.model, room, selected ? BOLD : undefined, modelTarget);
    if (room > 0 && cell.changed.model) row.add("*", ACCENT, modelTarget);
    if (tag) row.add("  ").add(tag, WARNING);
    row.pad(width - effort.width).append(effort);
    if (editable) row.cover(0, width, { kind: "slot", slot });
    else {
      // With no model visible, the slot ID alone can still take focus in either layout.
      row.hits.length = 0;
      row.cover(slotStart, slotStart + slot.length, { kind: "slot", slot });
    }
    return { row, key: editable ? paintKey.slot(preset, slot) : undefined };
  });
}

/** Compact single-column preset list for narrow or very short viewports. */
function stackedPresetRows(
  view: DelegationView,
  add: Add,
  presets: readonly string[],
  width: number,
): void {
  const presetsFocused = view.focus === "presets";
  presets.forEach((name, index) => {
    const here = presetsFocused && index === view.row;
    const { row, named } = presetCell(view, name, here, width);
    const distance = Math.abs(index - view.row);
    add(row, presetsFocused ? near(distance) : 50 + distance, {
      ...(named && { keys: [paintKey.preset(name)], whole: { kind: "preset", name } }),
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
  room: number,
): string | undefined {
  const { models, modelCount: total } = view;
  const slot = SLOTS[view.slotRow]!;
  const selected = modelIndex(models, view.modelRef);

  const headerLeft = new Row()
    .add("Model", heading(view, true))
    .add(" · ", DIM)
    .add(`${preset} ${slot}`, BOLD)
    .add("   filter: ", MUTED)
    .add(`${view.filter}▏`);
  const listHeight = Math.max(SLOTS.length, Math.min(view.routing.presets.length, MAX_LIST_ROWS));
  const visibleCount = Math.min(models.length, Math.max(1, Math.min(listHeight, room)));
  const { start, end } = windowSlice(models.length, selected, visibleCount);
  const count =
    visibleCount < models.length
      ? formatRange(start + 1, end, models.length)
      : view.filter
        ? `${models.length} of ${total}`
        : "";
  add(spread(headerLeft, new Row().add(count, MUTED), width, 2), 1);
  if (!models.length) {
    add(new Row().pad(2).add("No matching model with credentials in Pi.", MUTED), FIRST);
    for (let pad = 1; pad < listHeight; pad++) add("", 70 + pad);
    return;
  }

  const currentModel = view.routing.slot(preset, slot).model;
  for (let index = start; index < end; index++) {
    const { ref } = models[index]!;
    const here = index === selected;
    const isCurrent = ref === currentModel;
    const right = new Row();
    if (isCurrent) right.add("●", view.keyboard ? ACCENT : undefined);
    const refRoom = Math.max(1, width - 2 - (isCurrent ? right.width + 2 : 0));
    const left = cursor(view, here);
    const visible = addModelRef(left, ref, refRoom, here && view.keyboard ? KEY : undefined);
    const row = spread(left, right, width, 2);
    const rank = near(Math.abs(index - selected));
    const key = paintKey.model(preset, slot, ref);
    if (!visible) add(row.spans, rank);
    else add(row, rank, { keys: [key], whole: { kind: "model", ref } });
  }
  for (let pad = end - start; pad < listHeight; pad++) add("", 70 + pad);
  return models[selected]?.ref;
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
  return { rows, targets, shown };
}
