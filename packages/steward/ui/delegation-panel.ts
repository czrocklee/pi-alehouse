import {
  decodeKittyPrintable,
  matchesKey,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { PanelPointerEvent, PanelRow, PanelSpan } from "../../joinery/index.ts";
import {
  DELEGATION_EFFORTS,
  DELEGATION_SLOTS,
  type DelegationSlot,
} from "../settings/delegation.ts";
import type { Effort } from "../runtime/resolve-route.ts";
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
  /** Anywhere on the mode row: a press starts a drag along the slider. */
  | { readonly kind: "slider" }
  /** A stop on the slider: Off or a mode. */
  | { readonly kind: "mode"; readonly mode: string }
  | { readonly kind: "mode-step"; readonly delta: -1 | 1 }
  | { readonly kind: "preset"; readonly name: string }
  | { readonly kind: "slot"; readonly slot: DelegationSlot }
  | { readonly kind: "model-cell"; readonly slot: DelegationSlot }
  | { readonly kind: "effort"; readonly slot: DelegationSlot; readonly delta: -1 | 1 }
  | { readonly kind: "model"; readonly ref: string }
  | { readonly kind: "key"; readonly data: string };
type Hit = { readonly start: number; readonly end: number; readonly target: Target };

const MUTED: Style = { color: "muted" };
const DIM: Style = { color: "dim" };
const ACCENT: Style = { color: "accent" };
const KEY: Style = { color: "accent", bold: true };
const DIVIDER: PanelRow = { divider: true };
const isDivider = (row: PanelRow): boolean => typeof row === "object" && !Array.isArray(row);

/** Fixed thinking levels, lowest first. */
const LEVELS = DELEGATION_EFFORTS.filter((effort) => effort !== "inherit");
/** The widest effort name. */
const EFFORT = Math.max(...DELEGATION_EFFORTS.map((effort) => effort.length));
const UNAVAILABLE = "unavailable";
/** Slots top-down, strongest first, as the parent rates difficulty 5 to 1. */
const SLOTS: readonly DelegationSlot[] = [...DELEGATION_SLOTS].reverse();
/** The slider's first stop, delegation Off. `off` is a reserved mode name, so
 * no mode takes its place. */
const OFF = "off";
const OFF_TEXT =
  "The parent model gets no agent_* tools and no new work is admitted. Results not yet read wait until delegation is on again.";
/** A stop name as the panel shows it: `review-first` is Review-first. */
const modeLabel = (mode: string): string => mode.charAt(0).toUpperCase() + mode.slice(1);
/** The column of section labels (Mode, Preset, Slots, Model), when it fits. */
const LABEL = 8;
const LABEL_MIN_WIDTH = 36;
/** Rows under the slider the panel keeps, whichever stop it shows, so the dock does not jump. */
const GUIDELINE_ROWS = 6;
/** Guideline rows that outrank the other presets while the presets have focus. */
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

/** One candidate row. Lower ranks are kept first when rows run short; `key`
 * names what a key would change on this row, `whole` what a press anywhere
 * else on it does, and `cut` how it reads when the rows after it are dropped. */
type Line = {
  readonly row: PanelRow;
  readonly rank: number;
  readonly key?: string;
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
  text: `Can't turn off: ${unfinished} unfinished (running, queued or waiting for an answer). Stop them in Agent Detail (Alt+A) or wait.`,
  tone: "warning",
});

/** Spans with the cells each target covers. */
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

  pad(to: number): this {
    return this.add(" ".repeat(Math.max(0, to - this.width)));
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
function spread(left: Row, right: Row, width: number): Row {
  if (!right.width || left.width + 2 + right.width > width) return left;
  return new Row()
    .append(left)
    .pad(width - right.width)
    .append(right);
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
  /** Body row of each changeable row in the latest paint, by key. Undefined
   * until the first paint. */
  private painted: Map<string, number> | undefined;
  /** What each body row of the latest paint does under the pointer. */
  private targets = new Map<number, { readonly hits: readonly Hit[]; readonly whole?: Target }>();
  /** The slider's stop cells in the latest paint. */
  private nodes: readonly { mode: string; start: number; end: number }[] = [];
  /** A drag along the slider: the stop a release would choose. */
  private drag: { preview: string } | undefined;
  /** The target a press landed on; its click acts. */
  private pressed: Target | undefined;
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

  /** The slider's stops: Off, then every mode in settings order. */
  private stops(): readonly string[] {
    return [OFF, ...this.routing.modes];
  }

  /** The filled stop: Off, or the mode while delegation is on. */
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

  /** Whether the row a key changes was on screen in the latest paint. A caller
   * that passes no paint count before any render acts directly. */
  private visible(key: string, paintedBodyRows: number): boolean {
    if (!this.painted) return paintedBodyRows === Infinity;
    const row = this.painted.get(key);
    return row !== undefined && row < paintedBodyRows;
  }

  render(width: number, maxRows: number): PanelRow[] {
    const { routing, focus } = this;
    const lines: Line[] = [];
    const add: Add = (row, rank, more = {}) => {
      if (row instanceof Row) lines.push({ row: row.spans, rank, hits: row.hits, ...more });
      else lines.push({ row, rank, ...more });
    };
    const near = (distance: number): number => (distance === 0 ? FIRST : 10 + distance);
    const label = width >= LABEL_MIN_WIDTH ? LABEL : 0;
    const indent = label || 2;
    const section = (name: string) => new Row().add(label ? name.padEnd(label) : "", MUTED);

    this.modeRows(add, width, label);
    add(DIVIDER, DIVIDER_RANK);

    this.rows().forEach((name, index) => {
      const here = focus === "presets" && index === this.row;
      const current = routing.preset === name;
      const tags = [
        name === routing.savedPreset ? "settings default" : "",
        routing.edited(name) ? "changed" : "",
      ].filter(Boolean);
      const left = section(index === 0 ? "Preset" : "")
        .add(here ? "›" : " ", ACCENT)
        .add(" ")
        .add(current ? "●" : "○", current ? ACCENT : DIM)
        .add(" ")
        .add(name, { ...(current && ACCENT), ...(here && { bold: true }) });
      const distance = Math.abs(index - this.row);
      add(
        spread(left, new Row().add(tags.join(" · "), MUTED), width),
        focus === "presets" ? near(distance) : 50 + distance,
        { key: `preset:${name}`, whole: { kind: "preset", name } },
      );
    });
    if (!routing.followsDefault)
      add(
        new Row()
          .pad(indent)
          .add("Each role uses its own role preset; the default changes no route.", MUTED),
        30,
      );

    const preset = this.shown();
    if (preset !== undefined) {
      add(DIVIDER, DIVIDER_RANK);
      if (focus === "models") this.modelRows(add, near, section, indent, preset, maxRows);
      else this.slotRows(add, near, section, indent, preset, width);
    }

    add(DIVIDER, DIVIDER_RANK);
    if (this.note) {
      const style: Style = { color: this.note.tone };
      for (const words of wrap(this.note.text, width)) add(new Row().add(words, style), FIRST);
    }
    add(this.hints(width), FIRST);
    return this.keep(lines, maxRows);
  }

  /** The slider, then what its shown stop means: what Off does (or what keeps
   * it from turning off), or the mode's guideline as the parent model gets it
   * with agent_spawn. That text keeps as many rows as the longest one needs. */
  private modeRows(add: Add, width: number, label: number): void {
    const { routing, focus } = this;
    const blocking = this.blocking();
    const slider = this.slider(width, label, blocking > 0);
    add(slider ?? this.stepper(label), focus === "presets" ? 1 : 5, {
      key: "mode",
      ...(slider && { whole: { kind: "slider" } }),
    });
    const indent = label || 2;
    const room = Math.max(1, width - indent);
    const meaning = (stop: string): string =>
      stop !== OFF ? routing.guideline(stop) : blocking ? cantTurnOff(blocking).text : OFF_TEXT;
    const height = Math.min(
      GUIDELINE_ROWS,
      Math.max(...this.stops().map((stop) => wrap(meaning(stop), room).length)),
    );
    const shown = this.drag?.preview ?? this.current();
    const text = wrap(meaning(shown), room);
    const style: Style = shown === OFF && blocking ? { color: "warning" } : MUTED;
    const line = (words: string) => new Row().pad(indent).add(words, style).spans;
    const cut = (words: string) => line(truncateToWidth(`${words} …`, room, "…"));
    for (let index = 0; index < height; index++) {
      const words = text[index];
      const rank = focus !== "presets" ? 45 + index : index < GUIDELINE_FIRST ? 2 : 60 + index;
      if (words === undefined) add("", rank);
      else if (index === height - 1 && text.length > height) add(cut(words), rank);
      else add(line(words), rank, index + 1 < text.length ? { cut: cut(words) } : {});
    }
  }

  /** Off and every mode on one track: the current stop filled and, during a
   * drag, the one a release would choose ringed. Off is dimmed while work
   * keeps it from turning off. Undefined when the track between neighbours
   * would vanish. */
  private slider(width: number, label: number, blocked: boolean): Row | undefined {
    this.nodes = [];
    if (!label) return undefined;
    const stops = this.stops();
    const current = this.current();
    const preview = this.drag?.preview;
    const glyph = (stop: string) => (stop === current ? "●" : stop === preview ? "◉" : "○");
    const cells = stops.map((stop) => `${glyph(stop)} ${modeLabel(stop)}`);
    const room = width - label - cells.reduce((sum, cell) => sum + visibleWidth(cell), 0);
    const gap = Math.floor(room / (cells.length - 1));
    if (gap < 3) return undefined;
    const row = new Row().add("Mode".padEnd(label), MUTED);
    const nodes: { mode: string; start: number; end: number }[] = [];
    stops.forEach((stop, index) => {
      // Off's track is dashed: past it the tools exist, and the modes change only guidance.
      if (index) row.add(` ${(index === 1 ? "╌" : "─").repeat(gap - 2)} `, DIM);
      const style: Style =
        stop === current ? KEY : stop === OFF && blocked ? DIM : stop === preview ? ACCENT : MUTED;
      const start = row.width;
      row.add(cells[index]!, style, { kind: "mode", mode: stop });
      nodes.push({ mode: stop, start, end: row.width });
    });
    this.nodes = nodes;
    return row;
  }

  /** The current stop between arrows, for a panel too narrow for the slider. */
  private stepper(label: number): Row {
    return new Row()
      .add(label ? "Mode".padEnd(label) : "Mode ", MUTED)
      .add("‹", DIM, { kind: "mode-step", delta: -1 })
      .add(" ")
      .add(modeLabel(this.current()), KEY)
      .add(" ")
      .add("›", DIM, { kind: "mode-step", delta: 1 });
  }

  /** The highlighted preset's slots: model, then effort in a right-hand column. */
  private slotRows(
    add: Add,
    near: (distance: number) => number,
    section: (name: string) => Row,
    indent: number,
    preset: string,
    width: number,
  ): void {
    const { routing, focus } = this;
    const editing = focus === "slots";
    add(section("Slots").add(preset, { bold: true }), editing ? 2 : 3);
    const available = new Set(this.source.models().map(({ ref }) => ref));
    SLOTS.forEach((slot, index) => {
      const cell = routing.slot(preset, slot);
      const here = editing && index === this.slotRow;
      // A right-hand column: the effort (between arrows while editing) and its change mark.
      const effort = new Row().pad(EFFORT - cell.effort.length);
      const value: Style | undefined = here ? KEY : undefined;
      if (editing)
        effort
          .add("‹", here ? ACCENT : DIM, { kind: "effort", slot, delta: -1 })
          .add(" ")
          .add(cell.effort, value)
          .add(" ")
          .add("›", here ? ACCENT : DIM, { kind: "effort", slot, delta: 1 });
      else effort.add("  ").add(cell.effort, value).add("  ");
      effort.add(cell.changed.effort ? "*" : " ", ACCENT);
      // Cursor, slot and gap; the model, its change mark and any tag; a gap; the effort.
      const rest = width - (indent + 4) - 1 - 2 - effort.width;
      // A model Pi lacks is tagged; the tag shrinks to `!` before the model drops under 10 cells.
      const tag = available.has(cell.model)
        ? ""
        : rest - UNAVAILABLE.length - 2 >= Math.min(visibleWidth(cell.model), 10)
          ? UNAVAILABLE
          : "!";
      const room = rest - (tag ? tag.length + 2 : 0);
      const model =
        room < 1
          ? ""
          : visibleWidth(cell.model) <= room
            ? cell.model
            : `${sliceByColumn(cell.model, 0, room - 1, true)}…`;
      const row = new Row()
        .pad(indent - 2)
        .add(here ? "›" : " ", ACCENT)
        .add(" ")
        .add(slot, MUTED)
        .add("  ")
        .add(model, here ? { bold: true } : undefined, { kind: "model-cell", slot })
        .add(cell.changed.model ? "*" : "", ACCENT);
      if (tag) row.add("  ").add(tag, { color: "warning" });
      add(
        row.pad(width - effort.width).append(effort),
        editing ? near(Math.abs(index - this.slotRow)) : 4 + index,
        {
          // Too narrow for even one model column: its effort would be cut off.
          ...(room >= 1 && { key: `slot:${preset}:${slot}` }),
          whole: { kind: "slot", slot },
        },
      );
    });
  }

  private modelRows(
    add: Add,
    near: (distance: number) => number,
    section: (name: string) => Row,
    indent: number,
    preset: string,
    maxRows: number,
  ): void {
    add(
      section("Model")
        .add(`${preset} ${this.slot()}`, { bold: true })
        .add("   filter: ", MUTED)
        .add(`${this.filter}▏`),
      1,
    );
    const models = this.matches();
    const selected = Math.max(
      0,
      models.findIndex(({ ref }) => ref === this.modelRef),
    );
    this.modelRef = models[selected]?.ref;
    if (!models.length)
      add(new Row().pad(indent).add("No matching model with credentials in Pi.", MUTED), FIRST);
    // Only rows within one screen of the selection could show.
    const last = Math.min(models.length, selected + Math.max(0, maxRows) + 1);
    for (let index = Math.max(0, selected - Math.max(0, maxRows)); index < last; index++) {
      const { ref } = models[index]!;
      const here = index === selected;
      add(
        new Row()
          .pad(indent - 2)
          .add(here ? "›" : " ", ACCENT)
          .add(" ")
          .add(ref, here ? KEY : undefined),
        near(Math.abs(index - selected)),
        { key: `model:${ref}`, whole: { kind: "model", ref } },
      );
    }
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
        if (index) row.add(labels ? "   " : " ");
        const target: Target | undefined = data === undefined ? undefined : { kind: "key", data };
        if (key) row.add(key, KEY, target);
        if (alt) row.add("/", MUTED).add(alt.key, KEY, { kind: "key", data: alt.data });
        if (labels || !key) row.add(key ? ` ${label}` : label, MUTED, alt ? undefined : target);
      });
      return row;
    };
    const full = build(true);
    return full.width <= width ? full : build(false);
  }

  /** Keep the most important rows that fit, in screen order, and record what
   * each painted row does. */
  private keep(lines: readonly Line[], maxRows: number): PanelRow[] {
    const kept = new Set(
      lines
        .map((line, index) => ({ rank: line.rank, index }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .slice(0, Math.max(0, maxRows))
        .map(({ index }) => index),
    );
    const order = [...kept].sort((a, b) => a - b);
    // No divider first, last or next to another one.
    const shown = order.filter(
      (index, at) =>
        !isDivider(lines[index]!.row) ||
        (at > 0 && at < order.length - 1 && !isDivider(lines[order[at - 1]!]!.row)),
    );
    const rows: PanelRow[] = [];
    const painted = new Map<string, number>();
    const targets = new Map<number, { hits: readonly Hit[]; whole?: Target }>();
    shown.forEach((index, at) => {
      const line = lines[index]!;
      if (line.key !== undefined) painted.set(line.key, rows.length);
      if (line.hits?.length || line.whole)
        targets.set(rows.length, {
          hits: line.hits ?? [],
          ...(line.whole && { whole: line.whole }),
        });
      // A guideline row whose continuation was dropped ends in an ellipsis.
      rows.push(line.cut && shown[at + 1] !== index + 1 ? line.cut : line.row);
    });
    this.painted = painted;
    this.targets = targets;
    return rows;
  }

  handleInput(data: string, paintedBodyRows = Infinity): void {
    // A key ends a drag or press without choosing anything.
    this.drag = undefined;
    this.pressed = undefined;
    if (this.focus !== "models" && this.requestSave) {
      if (matchesKey(data, "g") || matchesKey(data, "shift+g")) return this.requestSave("user");
      if (matchesKey(data, "w") || matchesKey(data, "shift+w"))
        return this.requestSave("workspace");
    }
    if (this.focus === "models") this.modelInput(data, paintedBodyRows);
    else if (this.focus === "slots") this.slotInput(data, paintedBodyRows);
    else this.presetInput(data, paintedBodyRows);
  }

  /** Joinery's body pointer. A press claims what it can act on: the slider
   * starts a drag that a release ends on the nearest stop; anything else acts
   * on its click. The wheel moves the list under it. */
  handlePointer(event: PanelPointerEvent): boolean {
    if (event.type === "cancel") {
      this.drag = undefined;
      this.pressed = undefined;
      return true;
    }
    if (event.type === "wheel") return this.wheel(event.row, Math.sign(event.wheelDelta ?? 0));
    if (event.type === "press") {
      this.drag = undefined;
      this.pressed = undefined;
      if (event.button !== "left") return false;
      const target = this.targetAt(event.row, event.column);
      if (!target) return false;
      if (target.kind === "slider" || target.kind === "mode") {
        const preview = target.kind === "mode" ? target.mode : this.nearest(event.column);
        if (preview === undefined) return false;
        this.drag = { preview };
      } else this.pressed = target;
      return true;
    }
    if (event.type === "drag") {
      if (this.drag) this.drag.preview = this.nearest(event.column) ?? this.drag.preview;
      return true;
    }
    if (event.type === "release") {
      const drag = this.drag;
      this.drag = undefined;
      if (drag) this.choose(drag.preview);
      return true;
    }
    // A click: its press did not move.
    const target = this.pressed;
    this.pressed = undefined;
    if (target) this.act(target);
    return true;
  }

  private targetAt(row: number, column: number): Target | undefined {
    const painted = this.targets.get(row);
    return (
      painted?.hits.find(({ start, end }) => column >= start && column < end)?.target ??
      painted?.whole
    );
  }

  /** The slider stop nearest a column. */
  private nearest(column: number): string | undefined {
    let best: { mode: string; distance: number } | undefined;
    for (const { mode, start, end } of this.nodes) {
      const distance = column < start ? start - column : column >= end ? column - end + 1 : 0;
      if (!best || distance < best.distance) best = { mode, distance };
    }
    return best?.mode;
  }

  private wheel(row: number, delta: number): boolean {
    const whole = this.targets.get(row)?.whole;
    if (!delta || !whole) return false;
    this.note = undefined;
    if (whole.kind === "preset") {
      this.focus = "presets";
      this.row = Math.max(0, Math.min(this.rows().length - 1, this.row + delta));
    } else if (whole.kind === "slot") {
      this.focus = "slots";
      this.slotRow = Math.max(0, Math.min(SLOTS.length - 1, this.slotRow + delta));
    } else if (whole.kind === "model") {
      const models = this.matches();
      const index = Math.max(
        0,
        models.findIndex(({ ref }) => ref === this.modelRef),
      );
      this.modelRef = models[Math.max(0, Math.min(models.length - 1, index + delta))]?.ref;
    } else return false;
    return true;
  }

  private act(target: Target): void {
    switch (target.kind) {
      case "mode-step":
        return this.choose(this.stepped(target.delta));
      case "preset":
        this.focus = "presets";
        this.row = Math.max(0, this.rows().indexOf(target.name));
        return this.apply(target.name);
      case "slot":
      case "model-cell":
      case "effort": {
        const preset = this.shown();
        if (preset === undefined) return;
        this.focus = "slots";
        this.slotRow = SLOTS.indexOf(target.slot);
        this.note = undefined;
        if (target.kind === "model-cell") this.openModels(preset);
        else if (target.kind === "effort") this.stepEffort(preset, target.delta);
        return;
      }
      case "model":
        this.modelRef = target.ref;
        return this.chooseModel(Infinity);
      case "key":
        return this.handleInput(target.data);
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

  /** The stop `delta` steps along the slider, held at its ends so that Off is
   * never one wrap away. */
  private stepped(delta: -1 | 1): string {
    const stops = this.stops();
    const index = stops.indexOf(this.current()) + delta;
    return stops[Math.max(0, Math.min(stops.length - 1, index))]!;
  }

  /** Move the slider to `stop`: Off, or a mode, which turns delegation on. */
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
      this.note = undefined;
    } else if (matchesKey(data, "m") || matchesKey(data, "shift+m")) this.openModels(preset);
    else if (matchesKey(data, "r") || matchesKey(data, "shift+r")) {
      routing.resetSlot(preset, this.slot());
      this.note = { text: `${preset} ${this.slot()} is back to its settings.`, tone: "success" };
    } else if (matchesKey(data, "tab")) {
      this.focus = "presets";
      this.note = undefined;
    }
  }

  private stepEffort(preset: string, delta: -1 | 1): void {
    const { routing } = this;
    const cell = routing.slot(preset, this.slot());
    routing.setEffort(preset, this.slot(), step(this.efforts(cell.model), cell.effort, delta));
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
    if (!this.visible(`model:${ref}`, paintedBodyRows)) {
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
      this.note = {
        text: `${choice.ref} does not accept ${effort}; ${slot} now inherits the parent's thinking.`,
        tone: "warning",
      };
    } else
      this.note = {
        text: `${preset} ${slot} uses ${choice.ref} for new Agents.`,
        tone: "success",
      };
    this.focus = "slots";
  }
}
