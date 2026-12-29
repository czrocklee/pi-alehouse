import {
  DELEGATION_EFFORTS,
  isDelegationSlot,
  selectFreshPreset,
  selectRolePreset,
  slotEffort,
  workGuideline,
  type DelegationBehavior,
  type DelegationModels,
  type DelegationSlot,
  type Effort,
  type ThinkingLevel,
} from "../settings/delegation.ts";
import { inheritedThinking } from "./resolve-route.ts";

/** What choosing a default preset did: `routed` when roles that follow the
 * default now route new Agents through it; `unchanged` when every offered role
 * has its own preset, so the default changes no route. */
export type PresetChoice = "unchanged" | "routed";

/** One slot as this session routes it, and which parts the session changed. */
export interface SessionSlot {
  readonly model: string;
  readonly effort: Effort;
  readonly changed: { readonly model: boolean; readonly effort: boolean };
}

type SlotChange = { model?: string; effort?: Effort };

/** An exact `provider/model`. */
const MODEL_REF = /^[^/\s]+\/\S+$/;

/** What this session changed from its settings, as plain data: delegation On
 * or Off, the mode, the default preset and each changed slot, by preset. */
export interface SessionChoices {
  readonly enabled?: boolean;
  readonly mode?: string;
  readonly preset?: string;
  readonly slots: Readonly<Record<string, Readonly<Record<string, Readonly<SlotChange>>>>>;
}

/** The choices a save made the settings here: the mode, the default preset
 * and the presets it wrote, where no workspace value still decides them. */
export interface SettledChoices {
  readonly mode: boolean;
  readonly defaultPreset: boolean;
  readonly presets: readonly string[];
}

/** Live routing for one Owner: its settings snapshot plus this session's
 * choices. The plugin applies a session preset or an explicit handoff on open. */
export class SessionRouting {
  private modeValue: string;
  private presetValue: string | undefined;
  private enabledValue: boolean;
  private revision = 0;
  private offered: readonly string[];
  private readonly changes = new Map<string, Map<DelegationSlot, SlotChange>>();
  private readonly listeners = new Set<() => void>();

  /** `roles`: the roles this Owner offers. */
  constructor(
    private saved: Pick<DelegationBehavior, "enabled" | "mode" | "modes" | "models">,
    roles: readonly string[],
  ) {
    this.enabledValue = saved.enabled;
    this.modeValue = saved.mode;
    this.presetValue = selectFreshPreset(saved.models);
    this.offered = [...roles];
  }

  get mode(): string {
    return this.modeValue;
  }
  /** The settings' modes, in settings order. */
  get modes(): readonly string[] {
    return Object.keys(this.saved.modes);
  }
  /** The default preset for new Agents of roles without a role preset, if set. */
  get preset(): string | undefined {
    return this.presetValue;
  }
  /** Off hides the parent tools and admits no new work. */
  get enabled(): boolean {
    return this.enabledValue;
  }
  /** The settings' default preset, which a new Owner starts with. */
  get savedPreset(): string | undefined {
    return this.saved.models.defaultPreset;
  }
  /** Named presets, in settings order. */
  get presets(): readonly string[] {
    return Object.keys(this.saved.models.presets);
  }
  /** Whether any offered role follows the default preset. Otherwise choosing a
   * default changes no route. */
  get followsDefault(): boolean {
    return this.offered.some((role) => !Object.hasOwn(this.saved.models.rolePresets, role));
  }

  /** Hearth's startup offer stays fixed, but the session's default can change. */
  offeredPreset(role: string) {
    if (!this.offered.includes(role)) return;
    const { models } = this.saved;
    return {
      preset: selectRolePreset({ ...models, defaultPreset: this.presetValue }, role),
      explicit: Object.hasOwn(models.rolePresets, role),
    };
  }

  /** Limit `followsDefault` to the roles the open Owner actually offers. */
  offer(roles: readonly string[]): void {
    this.offered = [...roles];
    this.changed();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  setMode(mode: string): void {
    if (!Object.hasOwn(this.saved.modes, mode)) throw new Error(`Unknown mode: ${mode}`);
    if (mode === this.modeValue) return;
    this.modeValue = mode;
    this.changed();
  }

  /** Make `name` the default preset for new Agents of roles without a role
   * preset. It does not turn delegation on. */
  usePreset(name: string): PresetChoice {
    if (!Object.hasOwn(this.saved.models.presets, name)) throw new Error(`Unknown preset: ${name}`);
    if (!this.followsDefault) return "unchanged";
    if (name !== this.presetValue) {
      this.presetValue = name;
      this.changed();
    }
    return "routed";
  }

  /** Turn delegation on or off for this session. Before Off, the caller checks
   * that no accepted work is unfinished. */
  setEnabled(enabled: boolean): void {
    if (enabled === this.enabledValue) return;
    this.enabledValue = enabled;
    this.revision++;
    this.changed();
  }

  slot(preset: string, slot: DelegationSlot): SessionSlot {
    const definition = this.definition(preset);
    const change = this.changes.get(preset)?.get(slot);
    return {
      model: change?.model ?? definition.slots[slot].model,
      effort: change?.effort ?? slotEffort(this.saved.models, preset, slot),
      changed: { model: change?.model !== undefined, effort: change?.effort !== undefined },
    };
  }

  /** Whether this session changed any slot of `preset`. */
  edited(preset: string): boolean {
    return this.changes.has(preset);
  }

  /** Whether the mode, default preset or a slot differs from the settings, so that
   * saving it as a default can change something. On and Off are never saved. */
  get unsaved(): boolean {
    return (
      this.modeValue !== this.saved.mode ||
      this.presetValue !== this.savedPreset ||
      this.changes.size > 0
    );
  }

  /** Preview only. The router checks the actual parent again on spawn. */
  canInherit(parent: ThinkingLevel, levels: readonly string[]): boolean {
    return inheritedThinking(parent, levels) !== undefined;
  }

  /** Route this slot to an exact `provider/model` for the rest of the session. */
  setModel(preset: string, slot: DelegationSlot, model: string): void {
    if (!MODEL_REF.test(model)) throw new Error("A model is provider/model");
    this.change(preset, slot, { model });
  }

  setEffort(preset: string, slot: DelegationSlot, effort: Effort): void {
    this.change(preset, slot, { effort });
  }

  /** After a save: the settings here now give this session's mode, default
   * preset and definitions of `presets`, as `settled` lists, so they are no
   * longer session changes. No route changes. */
  adoptSaved(settled: SettledChoices): void {
    const current = this.models();
    const models = { ...this.saved.models, presets: { ...this.saved.models.presets } };
    if (settled.defaultPreset && this.presetValue !== undefined)
      models.defaultPreset = this.presetValue;
    for (const name of settled.presets) {
      if (!Object.hasOwn(models.presets, name)) continue;
      models.presets[name] = current.presets[name]!;
      this.changes.delete(name);
    }
    this.saved = { ...this.saved, ...(settled.mode && { mode: this.modeValue }), models };
    this.changed();
  }

  /** Return the slot to its settings. */
  resetSlot(preset: string, slot: DelegationSlot): void {
    this.definition(preset);
    const slots = this.changes.get(preset);
    if (!slots?.delete(slot)) return;
    if (!slots.size) this.changes.delete(preset);
    this.changed();
  }

  /** The catalogue new Agents route through: the settings with this session's
   * default preset and slot changes. */
  models(): DelegationModels {
    const { models } = this.saved;
    const presets = { ...models.presets };
    for (const [name, slots] of this.changes) {
      const definition = models.presets[name]!;
      const next = { ...definition.slots };
      for (const [slot, change] of slots) next[slot] = { ...next[slot], ...change };
      presets[name] = { ...definition, slots: next };
    }
    return {
      ...models,
      ...(this.presetValue !== undefined && { defaultPreset: this.presetValue }),
      presets,
    };
  }

  /** What this session changed from its settings, for a new session to keep. */
  choices(): SessionChoices {
    const preset = this.presetValue;
    return structuredClone({
      ...(this.enabledValue !== this.saved.enabled && { enabled: this.enabledValue }),
      ...(this.modeValue !== this.saved.mode && { mode: this.modeValue }),
      ...(preset !== undefined && preset !== this.savedPreset && { preset }),
      slots: Object.fromEntries(
        [...this.changes].map(([name, slots]) => [name, Object.fromEntries(slots)]),
      ),
    });
  }

  /** Apply carried choices after Hearth reports the offered roles, before
   * the first Agent. Return the choices this session cannot use. */
  restore(choices: SessionChoices): string[] {
    const dropped: string[] = [];
    if (typeof choices.enabled === "boolean") this.setEnabled(choices.enabled);
    const { mode, preset } = choices;
    if (typeof mode === "string") {
      if (Object.hasOwn(this.saved.modes, mode)) this.setMode(mode);
      else dropped.push(`mode ${mode}`);
    }
    if (typeof preset === "string" && preset !== this.savedPreset) {
      if (!Object.hasOwn(this.saved.models.presets, preset))
        dropped.push(`default preset ${preset}`);
      else if (this.usePreset(preset) === "unchanged")
        dropped.push(`default preset ${preset} (no offered role follows the default)`);
    }
    for (const [name, slots] of Object.entries(choices.slots ?? {})) {
      if (!Object.hasOwn(this.saved.models.presets, name)) {
        dropped.push(`${name}'s slot changes`);
        continue;
      }
      for (const [slot, change] of Object.entries(slots)) {
        const { model, effort } = change;
        const valid =
          isDelegationSlot(slot) &&
          (model === undefined || (typeof model === "string" && MODEL_REF.test(model))) &&
          (effort === undefined || DELEGATION_EFFORTS.includes(effort));
        if (valid) this.change(name, slot, { ...(model && { model }), ...(effort && { effort }) });
        else dropped.push(`${name} ${slot}`);
      }
    }
    return dropped;
  }

  /** Hearth's admission reader: Off admits no new work. */
  admission(): { enabled: boolean; revision: number } {
    return { enabled: this.enabledValue, revision: this.revision };
  }

  /** The current mode's guideline, or another mode's for a preview. */
  guideline(mode = this.modeValue): string {
    return workGuideline(this.saved.modes, mode);
  }

  /** Footer status: `lead/vibe-pro`, `supervisor/gpt-high*`, `lead*` or
   * `off`. The default preset shows while an offered role follows it; `*` marks
   * a slot this session changed in a preset new Agents use. */
  status(): string {
    if (!this.enabledValue) return "off";
    const mode = this.modeValue;
    const edited = this.offered.some((role) => {
      const preset = this.offeredPreset(role)?.preset;
      return preset !== undefined && this.edited(preset);
    });
    const label = this.followsDefault ? `${mode}/${this.presetValue}` : mode;
    return edited ? `${label}*` : label;
  }

  private definition(preset: string) {
    const definition = Object.hasOwn(this.saved.models.presets, preset)
      ? this.saved.models.presets[preset]
      : undefined;
    if (!definition) throw new Error(`Unknown preset: ${preset}`);
    return definition;
  }

  /** Keep only what differs from the settings, so `*` means a real change. */
  private change(preset: string, slot: DelegationSlot, change: SlotChange): void {
    const definition = this.definition(preset);
    if (!isDelegationSlot(slot)) throw new Error(`Unknown slot: ${String(slot)}`);
    const slots = this.changes.get(preset) ?? new Map<DelegationSlot, SlotChange>();
    const next: SlotChange = { ...slots.get(slot), ...change };
    const saved = definition.slots[slot];
    if (next.model === saved.model) delete next.model;
    if (next.effort === (saved.effort ?? "inherit")) delete next.effort;
    if (next.model === undefined && next.effort === undefined) slots.delete(slot);
    else slots.set(slot, next);
    if (slots.size) this.changes.set(preset, slots);
    else this.changes.delete(preset);
    this.changed();
  }

  private changed(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // A failed view or tool update cannot undo the choice.
      }
    }
  }
}
