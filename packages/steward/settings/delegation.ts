import type { Scope, SettingsEnvelope } from "../../../src/settings/document.ts";
import { closed, FORBIDDEN_KEYS, invalid, mapping } from "../../../src/settings/fields.ts";
import type { SettingsLayers } from "../../../src/settings/layers.ts";

// The reader's closed vocabulary. The editor schema must agree (see the
// settings schema parity test).
export const DELEGATION_SLOTS = ["d1", "d2", "d3", "d4", "d5"] as const;
/** Fixed levels in the order used for inheritance and the slot picker. */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export const DELEGATION_EFFORTS = [...THINKING_LEVELS, "inherit"] as const;
export const DELEGATION_FIELDS = [
  "enabled",
  "mode",
  "modes",
  "childSkills",
  "models",
  "capacity",
  "roles",
] as const;
export const DELEGATION_MODE_FIELDS = ["guideline"] as const;
export const MAX_MODES = 16;
export const MAX_MODE_GUIDELINE = 1024;
export const DELEGATION_MODEL_FIELDS = ["defaultPreset", "presets", "rolePresets"] as const;
export const DELEGATION_PRESET_FIELDS = ["version", "slots"] as const;
export const DELEGATION_SLOT_FIELDS = ["model", "effort"] as const;
const CAPACITY_LIMITS = ["concurrencyPerProvider", "maxResidentAgents", "maxQueuedRuns"] as const;
export const DELEGATION_CAPACITY_FIELDS = [...CAPACITY_LIMITS, "byProvider"] as const;

export type DelegationSlot = (typeof DELEGATION_SLOTS)[number];
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
export type Effort = (typeof DELEGATION_EFFORTS)[number];
type DelegationPresetSlot = { model: string; effort?: Effort };
type DelegationPreset = {
  version: string;
  slots: Record<DelegationSlot, DelegationPresetSlot>;
};
export type DelegationModels = {
  /** The preset for roles without a role preset; required while any role lacks one. */
  defaultPreset?: string;
  presets: Record<string, DelegationPreset>;
  /** User-only role choices, each a preset name. Other roles use defaultPreset. */
  rolePresets: Record<string, string>;
};
export type DelegationCapacity = {
  concurrencyPerProvider: number;
  /** Exact provider IDs are own keys; do not treat inherited properties as overrides. */
  byProvider: Record<string, number>;
  maxResidentAgents: number;
  maxQueuedRuns: number;
};
/** Each mode's work guidance for the parent model, in settings order. */
export type DelegationModes = Record<string, { guideline: string }>;
export type DelegationBehavior = {
  /** Whether a new session starts with delegation on. */
  enabled: boolean;
  /** The starting mode, one of `modes`. */
  mode: string;
  modes: DelegationModes;
  childSkills: boolean;
  models: DelegationModels;
};
export type DelegationSettings = DelegationBehavior & { capacity: DelegationCapacity };

type Layer = Partial<Omit<DelegationBehavior, "models">> & {
  models?: Partial<DelegationModels>;
};

function own<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

function choice<T extends string>(value: unknown, options: readonly T[], scope: Scope, at: string) {
  const match = options.find((option) => option === value);
  if (match === undefined) invalid(scope, at, "unsupported value");
  return match;
}

export const ROLE_NAME = /^[a-z][a-z0-9-]{0,23}$/;

/** Mode names follow role names, but `on` and `off` name the switch. */
const RESERVED_MODE_NAMES = new Set(["on", "off"]);

export function isDelegationModeName(value: unknown): value is string {
  return isDelegationRoleName(value) && !RESERVED_MODE_NAMES.has(value);
}

function modeName(value: unknown, scope: Scope, at: string): string {
  if (!isDelegationModeName(value)) invalid(scope, at, "invalid or reserved mode name");
  return value;
}

function readModes(delegation: Record<string, unknown>, scope: Scope) {
  if (!Object.hasOwn(delegation, "modes")) return undefined;
  // Mode guidance is model-facing text, so like roles it is user-only.
  const at = "delegation.modes";
  if (scope === "workspace") invalid(scope, at, "field is user-only");
  const entries = Object.entries(mapping(scope, at, delegation.modes));
  if (!entries.length || entries.length > MAX_MODES)
    invalid(scope, at, `expected 1 to ${MAX_MODES} modes`);
  const modes = Object.create(null) as DelegationModes;
  for (const [name, definition] of entries) {
    modeName(name, scope, at);
    const entry = closed(scope, `${at}.*`, definition, DELEGATION_MODE_FIELDS);
    const { guideline } = entry;
    // One paragraph: Pi lists each tool guideline as a single rule.
    if (
      typeof guideline !== "string" ||
      !guideline.trim() ||
      guideline.length > MAX_MODE_GUIDELINE ||
      /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(guideline)
    ) {
      invalid(
        scope,
        `${at}.*.guideline`,
        `expected one nonblank printable line of up to ${MAX_MODE_GUIDELINE} UTF-16 units`,
      );
    }
    modes[name] = { guideline };
  }
  return modes;
}

/** `on`, `off` and `settings` name command actions, not presets. */
const RESERVED_PRESET_NAMES = new Set(["on", "off", "settings"]);

export function isDelegationPresetName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value) &&
    !FORBIDDEN_KEYS.has(value) &&
    !RESERVED_PRESET_NAMES.has(value)
  );
}

/** Role IDs are short lowercase keys shared by delegation.roles and rolePresets. */
export function isDelegationRoleName(value: unknown): value is string {
  return typeof value === "string" && ROLE_NAME.test(value) && !FORBIDDEN_KEYS.has(value);
}

export function isDelegationSlot(value: unknown): value is DelegationSlot {
  return DELEGATION_SLOTS.some((slot) => slot === value);
}

function presetName(value: unknown, scope: Scope, at: string): string {
  if (!isDelegationPresetName(value)) invalid(scope, at, "invalid or reserved preset name");
  return value;
}

function presetSlot(value: unknown, scope: Scope, at: string): DelegationPresetSlot {
  const entry = closed(scope, at, value, DELEGATION_SLOT_FIELDS);
  const model = own(entry, "model");
  // Exact provider/model spelling; physical registration is a consumer check.
  if (
    typeof model !== "string" ||
    model.length > 256 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*\/[^\s\p{C}*?]+$/u.test(model)
  ) {
    invalid(scope, `${at}.model`, "expected an exact provider/model ID of up to 256 UTF-16 units");
  }
  const slot: DelegationPresetSlot = { model };
  if (Object.hasOwn(entry, "effort")) {
    slot.effort = choice(entry.effort, DELEGATION_EFFORTS, scope, `${at}.effort`);
  }
  return slot;
}

function preset(value: unknown, scope: Scope, at: string): DelegationPreset {
  const entry = closed(scope, at, value, DELEGATION_PRESET_FIELDS);
  const version = own(entry, "version");
  if (typeof version === "number") {
    invalid(
      scope,
      `${at}.version`,
      "expected a string; quote the preset version, e.g. version: '1'",
    );
  }
  if (typeof version !== "string" || !version) {
    invalid(scope, `${at}.version`, "a non-empty string is required");
  }
  if (version.length > 64 || /\p{C}/u.test(version)) {
    invalid(scope, `${at}.version`, "expected 1-64 UTF-16 units without Unicode category C");
  }
  const slots = closed(scope, `${at}.slots`, own(entry, "slots"), DELEGATION_SLOTS);
  return {
    version,
    slots: Object.fromEntries(
      DELEGATION_SLOTS.map((slot) => [
        slot,
        presetSlot(own(slots, slot), scope, `${at}.slots.${slot}`),
      ]),
    ) as DelegationPreset["slots"],
  };
}

function readModels(delegation: Record<string, unknown>, scope: Scope) {
  if (!Object.hasOwn(delegation, "models")) return undefined;
  const at = "delegation.models";
  const entry = closed(scope, at, delegation.models, DELEGATION_MODEL_FIELDS);
  const result: Partial<DelegationModels> = {};
  if (Object.hasOwn(entry, "defaultPreset")) {
    result.defaultPreset = presetName(entry.defaultPreset, scope, `${at}.defaultPreset`);
  }
  if (Object.hasOwn(entry, "presets")) {
    const path = `${at}.presets`;
    result.presets = Object.fromEntries(
      Object.entries(mapping(scope, path, entry.presets)).map(([name, definition]) => [
        presetName(name, scope, path),
        preset(definition, scope, `${path}.*`),
      ]),
    );
  }
  if (Object.hasOwn(entry, "rolePresets")) {
    // Roles are user-only, so the choices made for them are too.
    const path = `${at}.rolePresets`;
    if (scope === "workspace") invalid(scope, path, "field is user-only");
    const choices = Object.entries(mapping(scope, path, entry.rolePresets));
    if (choices.length > 16) invalid(scope, path, "expected at most 16 roles");
    result.rolePresets = Object.fromEntries(
      choices.map(([role, name]) => {
        if (!isDelegationRoleName(role)) invalid(scope, path, "invalid or reserved role name");
        return [role, presetName(name, scope, `${path}.*`)];
      }),
    );
  }
  return result;
}

function positiveInteger(value: unknown, maximum: number, scope: Scope, at: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > maximum) {
    invalid(scope, at, `expected an integer from 1 to ${maximum}`);
  }
  return value;
}

function userCapacity(delegation: Record<string, unknown>): DelegationCapacity {
  const result: DelegationCapacity = {
    concurrencyPerProvider: 4,
    byProvider: {},
    maxResidentAgents: 16,
    maxQueuedRuns: 16,
  };
  if (!Object.hasOwn(delegation, "capacity")) return result;
  const at = "delegation.capacity";
  const entry = closed("user", at, delegation.capacity, DELEGATION_CAPACITY_FIELDS);
  for (const field of CAPACITY_LIMITS) {
    if (Object.hasOwn(entry, field)) {
      const maximum = field === "maxResidentAgents" ? 16 : Number.MAX_SAFE_INTEGER;
      result[field] = positiveInteger(entry[field], maximum, "user", `${at}.${field}`);
    }
  }
  if (Object.hasOwn(entry, "byProvider")) {
    const path = `${at}.byProvider`;
    result.byProvider = Object.fromEntries(
      Object.entries(mapping("user", path, entry.byProvider)).map(([key, limit]) => {
        if (!key || FORBIDDEN_KEYS.has(key)) invalid("user", path, "invalid provider ID");
        return [key, positiveInteger(limit, Number.MAX_SAFE_INTEGER, "user", `${path}.*`)];
      }),
    );
  }
  return result;
}

export function delegationFields(value: unknown, scope: Scope): Record<string, unknown> {
  if (value === undefined) return {};
  return closed(scope, "delegation", value, DELEGATION_FIELDS);
}

function workspaceDelegationWithCapacityPolicy(value: unknown): Record<string, unknown> {
  const entry = delegationFields(value, "workspace");
  if (Object.hasOwn(entry, "capacity")) {
    invalid("workspace", "delegation.capacity", "field is user-only");
  }
  return entry;
}

function readLayer(entry: Record<string, unknown>, scope: Scope): Layer {
  const at = "delegation";
  const layer: Layer = {};
  if (Object.hasOwn(entry, "enabled")) {
    if (typeof entry.enabled !== "boolean") invalid(scope, `${at}.enabled`, "expected a boolean");
    layer.enabled = entry.enabled;
  }
  if (Object.hasOwn(entry, "mode")) layer.mode = modeName(entry.mode, scope, `${at}.mode`);
  const modes = readModes(entry, scope);
  if (modes !== undefined) layer.modes = modes;
  if (Object.hasOwn(entry, "childSkills")) {
    if (typeof entry.childSkills !== "boolean")
      invalid(scope, `${at}.childSkills`, "expected a boolean");
    layer.childSkills = entry.childSkills;
  }
  const catalogue = readModels(entry, scope);
  if (catalogue !== undefined) layer.models = catalogue;
  return layer;
}

function mergeModels(
  user: Partial<DelegationModels> | undefined,
  workspace: Partial<DelegationModels> | undefined,
): DelegationModels {
  const defaultPreset = workspace?.defaultPreset ?? user?.defaultPreset;
  return {
    ...(defaultPreset !== undefined && { defaultPreset }),
    presets: { ...user?.presets, ...workspace?.presets },
    rolePresets: { ...user?.rolePresets },
  };
}

/** Steward's packaged modes (its `defaults.yaml`): the modes a user's
 * `delegation.modes` replaces, and the mode a session starts in when no layer
 * sets one. */
export type PackagedModes = Readonly<{
  mode: string;
  modes: Readonly<Record<string, Readonly<{ guideline: string }>>>;
}>;

/** Check packaged defaults by the rules for a user's file. They hold only
 * `delegation.mode` and `delegation.modes`, and the mode must be one of them. */
export function readPackagedModes(envelope: SettingsEnvelope): PackagedModes {
  const entry = closed("packaged", "delegation", envelope.delegation, ["mode", "modes"]);
  const { mode, modes } = readLayer(entry, "packaged");
  if (mode === undefined || modes === undefined)
    invalid("packaged", "delegation", "expected mode and modes");
  if (!Object.hasOwn(modes, mode)) invalid("packaged", "delegation.mode", "not a packaged mode");
  return Object.freeze({
    mode,
    modes: Object.freeze(
      Object.fromEntries(
        Object.entries(modes).map(([name, { guideline }]) => [name, Object.freeze({ guideline })]),
      ),
    ),
  });
}

function mergeBehavior(user: Layer, workspace: Layer, packaged: PackagedModes): DelegationBehavior {
  // A user's modes replace the packaged ones whole; they never merge.
  const modes = user.modes ?? packaged.modes;
  const mode = workspace.mode ?? user.mode ?? packaged.mode;
  if (!Object.hasOwn(modes, mode))
    throw new Error(
      "effective: delegation.mode: does not name a defined mode; choose one, or define it under delegation.modes",
    );
  return {
    enabled: workspace.enabled ?? user.enabled ?? false,
    mode,
    modes: Object.fromEntries(
      Object.entries(modes).map(([name, { guideline }]) => [name, { guideline }]),
    ),
    childSkills: workspace.childSkills ?? user.childSkills ?? true,
    models: mergeModels(user.models, workspace.models),
  };
}

/** The parent's work guidance for `mode`: work organization only. Tool
 * availability and authority are owned by the host. */
export function workGuideline(modes: DelegationModes, mode: string): string {
  const definition = own(modes, mode);
  if (!definition) throw new Error(`Unknown mode: ${mode}`);
  return definition.guideline;
}

/** Admit delegation behavior (the switch, modes, child skills and model
 * routes) without interpreting Owner capacity. */
export function resolveDelegationBehavior(
  { user, workspace }: SettingsLayers,
  packaged: PackagedModes,
): DelegationBehavior {
  const u = readLayer(delegationFields(user?.delegation, "user"), "user");
  const w = readLayer(delegationFields(workspace?.delegation, "workspace"), "workspace");
  return mergeBehavior(u, w, packaged);
}

/** Validate and resolve Owner capacity without interpreting delegation behavior. */
export function resolveCapacitySettings({ user, workspace }: SettingsLayers): DelegationCapacity {
  const capacity = userCapacity(delegationFields(user?.delegation, "user"));
  workspaceDelegationWithCapacityPolicy(workspace?.delegation);
  return capacity;
}

/** A user save compares against the user's own values, even when only the
 * workspace selects a defined mode. Validate the winning mode, not both. */
export function resolveDelegationLayers(
  { user, workspace }: SettingsLayers,
  packaged: PackagedModes,
) {
  const userFields = delegationFields(user?.delegation, "user");
  const u = readLayer(userFields, "user");
  const capacity = userCapacity(userFields);
  const w = readLayer(workspaceDelegationWithCapacityPolicy(workspace?.delegation), "workspace");
  return { user: u, effective: { ...mergeBehavior(u, w, packaged), capacity } };
}

/**
 * Validate delegation behavior and capacity, then merge detached data.
 * This projection alone does not check preset references. Startup and status
 * also resolve roles, then validate the default and each role's preset.
 */
export function resolveDelegationSettings(
  layers: SettingsLayers,
  packaged: PackagedModes,
): DelegationSettings {
  return resolveDelegationLayers(layers, packaged).effective;
}

/** Resolve the effective default preset, if one is set. */
export function selectFreshPreset(models: DelegationModels): string | undefined {
  const name = models.defaultPreset;
  if (name !== undefined && !Object.hasOwn(models.presets, name)) {
    throw new Error("effective: delegation.models.defaultPreset: does not name a defined preset");
  }
  return name;
}

/** Resolve one role's fresh startup preset: its own choice, else the default.
 * Each must name a defined preset, and a role needs one of them. */
export function selectRolePreset(models: DelegationModels, role: string): string {
  const fallback = selectFreshPreset(models);
  const name = own(models.rolePresets, role);
  if (name === undefined) {
    if (fallback === undefined) {
      throw new Error(
        `effective: delegation.models.defaultPreset: required for role ${role}, which has no role preset`,
      );
    }
    return fallback;
  }
  if (!Object.hasOwn(models.presets, name)) {
    throw new Error("effective: delegation.models.rolePresets: does not name a defined preset");
  }
  return name;
}

/** Every role choice must name a defined role and resolve. Returns each
 * defined role's effective preset, in role order. */
export function selectRolePresets(
  models: DelegationModels,
  roles: readonly string[],
): Record<string, string> {
  for (const role of Object.keys(models.rolePresets)) {
    if (!roles.includes(role)) {
      throw new Error("effective: delegation.models.rolePresets: names an undefined role");
    }
  }
  return Object.fromEntries(roles.map((role) => [role, selectRolePreset(models, role)]));
}

/** A slot's effort as its preset defines it, not the parent's live thinking level. */
export function slotEffort(models: DelegationModels, name: string, slot: DelegationSlot): Effort {
  const definition = own(models.presets, name);
  if (!definition) throw new Error("effective: delegation.models.presets: preset is not defined");
  return definition.slots[slot].effort ?? "inherit";
}
