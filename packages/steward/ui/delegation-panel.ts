import { decodeKittyPrintable, matchesKey } from "@earendil-works/pi-tui";
import { movingKey, type MovingKey } from "../../joinery/controls.ts";
import type { PanelHint, PanelPointerEvent, PanelRow } from "../../joinery/index.ts";
import {
  THINKING_LEVELS,
  type DelegationSlot,
  type Effort,
  type ThinkingLevel,
} from "../settings/delegation.ts";
import {
  OFF,
  SLOTS,
  cantTurnOff,
  layoutDelegation,
  modelIndex,
  paintKey,
  type DelegationPaint,
  type Focus,
  type Note,
  type Target,
} from "./delegation-layout.ts";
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

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const HIDDEN: Note = { text: "Enlarge the terminal to change this.", tone: "warning" };
type ListKey = Exclude<MovingKey, "left" | "right">;

const pressed = (data: string, letter: "e" | "g" | "m" | "o" | "r" | "w"): boolean =>
  matchesKey(data, letter) || matchesKey(data, `shift+${letter}`);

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

/** The Delegation panel's rows, keys and pointer. It reads the session
 * routing on every paint and changes it immediately. `G` and `W` can request
 * a separate save review; this panel never confirms a write. */
export class DelegationPanel {
  private focus: Focus = "presets";
  private row: number;
  private slotRow = 0;
  private filter = "";
  private modelRef: string | undefined;
  /** Keys and pointer hits refer to the same paint. */
  private paint?: DelegationPaint;
  /** Models in the painted list. Choosing one checks Pi's list again. */
  private listed = 0;
  /** A drag along the mode bar: the stop a release would choose. */
  private preview: string | undefined;
  /** The target a press landed on; its click acts. */
  private pressed: { row: number; column: number; target: Target } | undefined;
  private note: Note | undefined;

  constructor(
    private readonly source: DelegationPanelSource,
    private readonly requestSave?: (scope: "user" | "workspace") => void,
    private readonly blocked: () => boolean = () => false,
  ) {
    const { preset, presets } = source.routing;
    this.row = preset === undefined ? 0 : Math.max(0, presets.indexOf(preset));
  }

  private get routing(): SessionRouting {
    return this.source.routing;
  }

  /** The mode bar's stops: Off, then every mode in settings order. */
  private stops(): readonly string[] {
    return [OFF, ...this.routing.modes];
  }

  /** The active stop: Off, or the mode while delegation is on. */
  private current(): string {
    return this.routing.enabled ? this.routing.mode : OFF;
  }

  /** The highlighted preset, whose slots show. */
  private shown(): string | undefined {
    return this.routing.presets[this.row];
  }

  private slot(): DelegationSlot {
    return SLOTS[this.slotRow]!;
  }

  private matches(models = this.source.models()): readonly PanelModel[] {
    const filter = this.filter.toLowerCase();
    return models.filter(({ ref }) => ref.toLowerCase().includes(filter));
  }

  private efforts(model: string): readonly Effort[] {
    const found = this.source.models().find(({ ref }) => ref === model);
    const levels = found
      ? THINKING_LEVELS.filter((level) => found.levels.includes(level))
      : THINKING_LEVELS;
    return ["inherit", ...levels];
  }

  /** Joinery may fit only a prefix of the rows we returned. */
  private rowAt(row: number, paintedBodyRows: number) {
    return row >= 0 && row < paintedBodyRows ? this.paint?.rows[row] : undefined;
  }

  private visible(key: string, paintedBodyRows: number): boolean {
    if (!this.paint) return false;
    return this.paint.rows.some(({ keys }, row) => row < paintedBodyRows && keys?.includes(key));
  }

  private requireVisible(key: string, paintedBodyRows: number): boolean {
    if (this.visible(key, paintedBodyRows)) return true;
    this.note = HIDDEN;
    return false;
  }

  /** Count fitted entries, including slots whose ID but not model fits. */
  private pageSize(paintedBodyRows: number): number {
    const kind = { presets: "preset", slots: "slot", models: "model" }[this.focus];
    const rows = this.paint?.rows.slice(0, paintedBodyRows) ?? [];
    return (
      rows.filter(
        ({ whole, hits }) =>
          whole?.kind === kind || hits?.some(({ target }) => target?.kind === kind),
      ).length || 1
    );
  }

  private moveList(key: ListKey, paintedBodyRows: number): void {
    const moved = (at: number, total: number) => {
      if (key === "home") return 0;
      if (key === "end") return Math.max(0, total - 1);
      const step = key === "pageUp" || key === "pageDown" ? this.pageSize(paintedBodyRows) : 1;
      const next = key === "up" || key === "pageUp" ? at - step : at + step;
      return Math.max(0, Math.min(total - 1, next));
    };
    if (this.focus === "presets") this.row = moved(this.row, this.routing.presets.length);
    else if (this.focus === "slots") this.slotRow = moved(this.slotRow, SLOTS.length);
    else {
      const models = this.matches();
      const index = modelIndex(models, this.modelRef);
      this.modelRef = models[moved(index, models.length)]?.ref;
    }
  }

  /** A preview changes the slider glyphs and guideline, not the controls.
   * Track identities even when two clipped labels happen to look identical. */
  pointerRevision(paintedBodyRows: number): string {
    const paint = this.paint;
    return JSON.stringify([paint?.focus, paint?.mode, paint?.rows.slice(0, paintedBodyRows)]);
  }

  render(width: number, maxRows: number, keyboard = true): PanelRow[] {
    const blocking = this.routing.enabled ? this.source.unfinished() : 0;
    const preset = this.shown();
    const picking = this.focus === "models" && preset !== undefined;
    const catalogue = preset === undefined ? [] : this.source.models();
    const models = picking ? this.matches(catalogue) : catalogue;
    const { rows, paint, modelRef } = layoutDelegation(
      {
        routing: this.routing,
        focus: this.focus,
        keyboard,
        row: this.row,
        slotRow: this.slotRow,
        current: this.current(),
        stops: this.stops(),
        preview: this.preview,
        blocking,
        note: this.note,
        filter: this.filter,
        models,
        modelCount: catalogue.length,
        modelRef: this.modelRef,
      },
      width,
      maxRows,
    );
    if (picking) this.modelRef = modelRef;
    this.listed = models.length;
    this.paint = paint;
    return rows;
  }

  /** Actions for the bottom edge, checked again when clicked. */
  hints(): readonly PanelHint[] {
    const { focus } = this;
    const preset = this.shown();
    const action =
      (data: string, stillCurrent?: () => boolean) =>
      (paintedBodyRows: number): void => {
        if (this.blocked() || focus !== this.focus || (stillCurrent && !stillCurrent())) return;
        this.handleInput(data, paintedBodyRows);
      };
    // Joinery compares painted targets. The selection can also change before repaint.
    const selectionKey = (preset: string | undefined) =>
      JSON.stringify({
        preset,
        slot: focus === "presets" ? undefined : this.slot(),
        ref: focus === "models" ? this.modelRef : undefined,
      });
    const target = selectionKey(preset);
    const onSelection = (data: string) => ({
      target,
      action: action(data, () => target === selectionKey(this.shown())),
    });
    const move = (key: string, label: string): PanelHint => ({ key, label, role: "move" });
    const use: PanelHint = {
      key: "Enter",
      label: "use",
      role: "main",
      ...onSelection("\r"),
    };
    if (focus === "models") {
      if (!this.listed) return [];
      return this.listed > 1 ? [move("↑↓", "choose"), use] : [use];
    }
    const save: readonly PanelHint[] =
      this.requestSave && this.routing.unsaved
        ? [
            {
              key: "G",
              label: "save as default",
              role: "main",
              action: action("g"),
              also: { key: "W", action: action("w") },
            },
          ]
        : [];
    if (focus === "slots") {
      const { changed } = this.routing.slot(preset!, this.slot());
      return [
        move("↑↓", "slot"),
        move("←→", "effort"),
        { key: "M", label: "model", role: "main", ...onSelection("m") },
        ...(changed.model || changed.effort
          ? [{ key: "R", label: "reset", ...onSelection("r") }]
          : []),
        { key: "Tab", label: "presets", action: action("\t") },
        ...save,
      ];
    }
    const mode = this.current();
    return [
      move("←→", "mode"),
      ...(this.routing.presets.length > 1 ? [move("↑↓", "preset")] : []),
      ...(this.routing.followsDefault && preset !== this.routing.preset ? [use] : []),
      ...(preset === undefined ? [] : [{ key: "E", label: "edit", ...onSelection("e") }]),
      {
        key: "O",
        label: mode === OFF ? "on" : "off",
        target: mode,
        action: action("o", () => mode === this.current()),
      },
      ...save,
    ];
  }

  /** The model picker covers the slots: leaving it returns to the same slot. */
  back() {
    if (this.focus !== "models") return undefined;
    return {
      name: `models:${this.shown()}:${this.slot()}`,
      run: () => {
        this.cancelGesture();
        this.focus = "slots";
      },
    };
  }

  /** End a press without choosing. */
  cancelGesture(): void {
    this.preview = undefined;
    this.pressed = undefined;
  }

  handleInput(data: string, paintedBodyRows = this.paint?.rows.length ?? 0): void {
    this.cancelGesture();
    this.note = undefined;
    if (this.focus !== "models" && this.requestSave) {
      if (pressed(data, "g")) return this.requestSave("user");
      if (pressed(data, "w")) return this.requestSave("workspace");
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
      return this.wheel(target, event.wheelDelta ?? 0, paintedBodyRows);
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
      if (this.pressed && !this.rowAt(this.pressed.row, paintedBodyRows)) this.pressed = undefined;
      return true;
    }
    // A click cannot transfer the press to a different control.
    const press = this.pressed;
    this.pressed = undefined;
    if (press && row === press.row && column === press.column && this.rowAt(row, paintedBodyRows))
      this.act(press.target, paintedBodyRows);
    return true;
  }

  private targetAt(row: number, column: number, paintedBodyRows: number): Target | undefined {
    if (!this.paint || column < 0 || column >= this.paint.width) return undefined;
    const painted = this.rowAt(row, paintedBodyRows);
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

  private wheel(target: Target | undefined, delta: number, paintedBodyRows: number): boolean {
    if (!delta || !target) return false;
    if (target.kind === "preset") this.focus = "presets";
    else if (target.kind === "slot" || target.kind === "model-cell" || target.kind === "effort")
      this.focus = "slots";
    else if (target.kind !== "model" || this.focus !== "models") return false;
    this.note = undefined;
    this.moveList(delta < 0 ? "up" : "down", paintedBodyRows);
    return true;
  }

  private modeVisible(paintedBodyRows: number): boolean {
    return this.paint?.mode === this.current() && this.visible("mode", paintedBodyRows);
  }

  private act(target: Target, paintedBodyRows: number): void {
    this.note = undefined;
    switch (target.kind) {
      case "mode-step":
        if (!this.modeVisible(paintedBodyRows)) return;
        return this.choose(this.stepped(target.delta));
      case "preset":
        if (!this.visible(paintKey.preset(target.name), paintedBodyRows)) return;
        this.focus = "presets";
        this.row = Math.max(0, this.routing.presets.indexOf(target.name));
        return this.apply(target.name);
      case "slot":
      case "model-cell":
      case "effort": {
        const preset = this.shown();
        if (preset === undefined) return;
        // A key may have moved the preset highlight since these slots were painted.
        if (
          target.kind !== "slot" &&
          !this.requireVisible(paintKey.slot(preset, target.slot), paintedBodyRows)
        )
          return;
        this.focus = "slots";
        this.slotRow = SLOTS.indexOf(target.slot);
        if (target.kind === "model-cell") this.openModels(preset);
        else if (target.kind === "effort") this.stepEffort(preset, target.delta);
        return;
      }
      case "model":
        this.modelRef = target.ref;
        return this.chooseModel(paintedBodyRows);
      case "slider":
      case "mode":
        return; // A press there starts a drag; its release chooses.
    }
  }

  private presetInput(data: string, paintedBodyRows: number): void {
    const move = movingKey(data);
    const sideways = move === "left" || move === "right";
    if (move && !sideways) this.moveList(move, paintedBodyRows);
    else if (matchesKey(data, "enter")) {
      const name = this.shown();
      if (name !== undefined && this.requireVisible(paintKey.preset(name), paintedBodyRows))
        this.apply(name);
    } else if (sideways || pressed(data, "o")) {
      if (!this.requireVisible("mode", paintedBodyRows)) return;
      if (sideways) this.choose(this.stepped(move === "left" ? -1 : 1));
      else this.toggle();
    } else if (matchesKey(data, "tab") || pressed(data, "e")) {
      if (this.shown() !== undefined) this.focus = "slots";
    }
  }

  private apply(name: string): void {
    const { routing } = this;
    if (routing.usePreset(name) === "unchanged") {
      this.note = {
        text: "Every role in this session uses its own role preset; the default changes no route.",
        tone: "warning",
      };
      return;
    }
    const when = routing.enabled ? "" : " once delegation is on";
    this.note = {
      text: `New Agents in roles without a role preset use ${name}${when}.`,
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
    this.note = undefined;
    if (stop === this.current()) return;
    if (stop === OFF) return this.turnOff();
    this.routing.setMode(stop);
    if (!this.blocked()) this.routing.setEnabled(true);
  }

  /** `O`: Off, or on again in the mode it had. */
  private toggle(): void {
    if (this.routing.enabled) this.turnOff();
    else this.routing.setEnabled(true);
  }

  private turnOff(): void {
    const unfinished = this.source.unfinished();
    if (this.blocked()) return;
    if (unfinished) {
      this.note = cantTurnOff(unfinished);
      return;
    }
    this.routing.setEnabled(false);
  }

  private slotInput(data: string, paintedBodyRows: number): void {
    const { routing } = this;
    const preset = this.shown();
    if (preset === undefined) {
      this.focus = "presets";
      return;
    }
    const digit = /^[1-5]$/.test(data) ? Number(data) : undefined;
    const move = movingKey(data);
    const sideways = move === "left" || move === "right";
    const edits = sideways || pressed(data, "m") || pressed(data, "r");
    if (edits && !this.requireVisible(paintKey.slot(preset, this.slot()), paintedBodyRows)) return;
    if (digit !== undefined) this.slotRow = SLOTS.indexOf(`d${digit}` as DelegationSlot);
    else if (sideways) this.stepEffort(preset, move === "left" ? -1 : 1);
    else if (move) this.moveList(move, paintedBodyRows);
    else if (pressed(data, "m")) this.openModels(preset);
    else if (pressed(data, "r")) {
      routing.resetSlot(preset, this.slot());
      const warning = this.inheritanceWarning(preset);
      this.note = warning
        ? { ...warning, text: `Reset to settings. ${warning.text}` }
        : { text: `${preset} ${this.slot()} is back to its settings.`, tone: "success" };
    } else if (matchesKey(data, "tab")) this.focus = "presets";
  }

  private stepEffort(preset: string, delta: -1 | 1): void {
    const { routing } = this;
    const slot = this.slot();
    const cell = routing.slot(preset, slot);
    const effort = step(this.efforts(cell.model), cell.effort, delta);
    if (this.blocked() || preset !== this.shown() || slot !== this.slot()) return;
    routing.setEffort(preset, slot, effort);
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
      : THINKING_LEVELS.some((level) => model.levels.includes(level))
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
  }

  private modelInput(data: string, paintedBodyRows: number): void {
    if (this.shown() === undefined || matchesKey(data, "tab")) {
      this.focus = "slots";
    } else if (matchesKey(data, "backspace")) {
      this.filter = [...this.filter].slice(0, -1).join("");
      this.modelRef = undefined;
    } else if (matchesKey(data, "enter")) this.chooseModel(paintedBodyRows);
    else {
      // H/J/K/L are filter text here, not movement.
      const text = typed(data);
      if (text !== undefined) {
        this.filter += text;
        this.modelRef = undefined;
        return;
      }
      const move = movingKey(data);
      if (move === "up" || move === "down" || move === "pageUp" || move === "pageDown")
        this.moveList(move, paintedBodyRows);
    }
  }

  /** Use the selected model: only one on a painted row, and only while Pi still lists it. */
  private chooseModel(paintedBodyRows: number): void {
    const { routing } = this;
    const preset = this.shown();
    const ref = this.modelRef;
    if (preset === undefined || ref === undefined) return;
    if (!this.requireVisible(paintKey.model(preset, this.slot(), ref), paintedBodyRows)) return;
    const slot = this.slot();
    const choice = this.matches().find((model) => model.ref === ref);
    if (this.blocked() || preset !== this.shown() || slot !== this.slot() || ref !== this.modelRef)
      return;
    if (!choice) {
      this.note = { text: "The selected model is no longer available in Pi.", tone: "warning" };
      return;
    }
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
