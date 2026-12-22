import { decodeKittyPrintable, matchesKey } from "@earendil-works/pi-tui";
import type { PanelPointerEvent, PanelRow } from "../../joinery/index.ts";
import { DELEGATION_EFFORTS, type DelegationSlot } from "../settings/delegation.ts";
import {
  OFF,
  SLOTS,
  cantTurnOff,
  layoutDelegation,
  type DelegationPaint,
  type Focus,
  type Note,
  type Target,
} from "./delegation-layout.ts";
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

/** Fixed thinking levels, lowest first. */
const LEVELS = DELEGATION_EFFORTS.filter((effort) => effort !== "inherit");

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const HIDDEN: Note = {
  text: "Enlarge the panel to change this: it is not fully on screen.",
  tone: "warning",
};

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

  private matches(models = this.source.models()): readonly PanelModel[] {
    const filter = this.filter.toLowerCase();
    return models.filter(({ ref }) => ref.toLowerCase().includes(filter));
  }

  private efforts(model: string): readonly Effort[] {
    const found = this.source.models().find(({ ref }) => ref === model);
    const levels = found ? LEVELS.filter((level) => found.levels.includes(level)) : LEVELS;
    return ["inherit", ...levels];
  }

  /** Joinery may fit only a prefix of the rows we returned. */
  private rowAt(row: number, paintedBodyRows: number) {
    return row >= 0 && row < paintedBodyRows ? this.paint?.rows[row] : undefined;
  }

  private visible(key: string, paintedBodyRows: number): boolean {
    if (!this.paint) return false;
    return this.paint.rows.some(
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
    const blocking = this.blocking();
    const preset = this.shown();
    const picking = this.focus === "models" && preset !== undefined;
    const catalogue = preset === undefined ? [] : this.source.models();
    const { rows, paint, modelRef } = layoutDelegation(
      {
        routing: this.routing,
        focus: this.focus,
        row: this.row,
        slotRow: this.slotRow,
        current: this.current(),
        stops: this.stops(),
        preview: this.preview,
        blocking,
        note: this.note,
        save: !!this.requestSave,
        filter: this.filter,
        models: picking ? this.matches(catalogue) : catalogue,
        modelCount: catalogue.length,
        modelRef: this.modelRef,
      },
      width,
      maxRows,
    );
    if (picking) this.modelRef = modelRef;
    this.paint = paint;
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
      case "key": {
        if (this.paint?.focus !== this.focus) return;
        if (target.data === "o" && this.paint.mode !== this.current()) return;
        // A key may move the highlight before repaint. A click still belongs
        // to the selection the hint was painted for, even across a held press.
        const { selection } = target;
        if (
          selection &&
          (selection.preset !== this.shown() ||
            (this.focus !== "presets" && selection.slot !== this.slot()) ||
            (this.focus === "models" && selection.ref !== this.modelRef))
        )
          return;
        return this.handleInput(target.data, paintedBodyRows);
      }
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
