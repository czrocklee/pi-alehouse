import type { Scope } from "./document.ts";
import { closed, invalid } from "./fields.ts";
import type { SettingsLayers } from "./layers.ts";

/** The `ui` section's closed fields; the editor schema must agree. */
export const UI_FIELDS = [
  "beerMugs",
  "borderLabels",
  "footer",
  "contextUsage",
  "cacheHitRate",
] as const;

export function uiFields(value: unknown, scope: Scope) {
  return value === undefined ? {} : closed(scope, "ui", value, UI_FIELDS);
}

export const USAGE_COLOR_ROLES = [
  "success",
  "text",
  "dim",
  "muted",
  "accent",
  "warning",
  "error",
] as const;
export const BASE16_ALIASES = {
  black: 0x00,
  white: 0x07,
  red: 0x08,
  orange: 0x09,
  yellow: 0x0a,
  green: 0x0b,
  cyan: 0x0c,
  blue: 0x0d,
  purple: 0x0e,
  magenta: 0x0e,
  brown: 0x0f,
} as const;
// Extended Base16 terminal layout, base00 through base0F. Indices 16–21
// keep the extra hues and neutral shades separate from bright ANSI colors.
const BASE16_INDEX = [0, 18, 19, 8, 20, 7, 21, 15, 1, 16, 3, 2, 6, 4, 5, 17] as const;
export type UsageColor =
  | (typeof USAGE_COLOR_ROLES)[number]
  | {
      readonly label: string;
      readonly fg:
        | { readonly kind: "indexed"; readonly index: number }
        | { readonly kind: "rgb"; readonly r: number; readonly g: number; readonly b: number };
    };

/** Compile concrete colors once. Only a validated theme name can reach theme.fg. */
function readColor(value: unknown, field: string): UsageColor {
  if (typeof value === "string") {
    const role = USAGE_COLOR_ROLES.find((name) => name === value);
    if (role) return role;
    const slot = Object.hasOwn(BASE16_ALIASES, value)
      ? BASE16_ALIASES[value as keyof typeof BASE16_ALIASES]
      : /^base0[0-9A-Fa-f]$/.test(value)
        ? Number.parseInt(value[5]!, 16)
        : undefined;
    if (slot !== undefined)
      return { label: value, fg: { kind: "indexed", index: BASE16_INDEX[slot]! } };
    if (/^#(?:[0-9A-Fa-f]{3}|[0-9A-Fa-f]{6})$/.test(value)) {
      const hex = value.slice(1);
      const rgb = Number.parseInt(hex.length === 3 ? hex.replace(/./g, "$&$&") : hex, 16);
      return { label: value, fg: { kind: "rgb", r: rgb >> 16, g: (rgb >> 8) & 255, b: rgb & 255 } };
    }
  }
  invalid("user", field, "expected a Pi usage color, a Base16 slot or alias, or #RGB/#RRGGBB");
}

const DEFAULT_COLORS = Object.freeze({ normal: "success", warning: "warning", critical: "error" });
type UsageColors = Readonly<Record<keyof typeof DEFAULT_COLORS, UsageColor>>;

function readColors(value: unknown, path: string): UsageColors {
  if (value === undefined) return DEFAULT_COLORS;
  const fields = closed("user", path, value, Object.keys(DEFAULT_COLORS));
  const color = (level: keyof UsageColors) =>
    fields[level] === undefined
      ? DEFAULT_COLORS[level]
      : readColor(fields[level], `${path}.${level}`);
  return { normal: color("normal"), warning: color("warning"), critical: color("critical") };
}

export type UsageThresholds = {
  readonly contextUsage: {
    readonly warningAt: number;
    readonly criticalAt: number;
    readonly colors: UsageColors;
  };
  readonly cacheHitRate: {
    readonly warningBelow: number;
    readonly criticalBelow: number;
    readonly colors: UsageColors;
  };
};

export const DEFAULT_USAGE_THRESHOLDS: UsageThresholds = Object.freeze({
  contextUsage: Object.freeze({ warningAt: 70, criticalAt: 90, colors: DEFAULT_COLORS }),
  cacheHitRate: Object.freeze({ warningBelow: 95, criticalBelow: 90, colors: DEFAULT_COLORS }),
});

function percentage(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100)
    invalid("user", field, "expected an integer from 0 to 100");
  return value;
}

export function resolveUsageThresholds(layers: SettingsLayers): {
  thresholds: UsageThresholds;
  warnings: string[];
  /** The same outer mapping can fail several projections. Report it once. */
  uiError?: string;
} {
  let user: Record<string, unknown>, workspace: Record<string, unknown>;
  try {
    user = uiFields(layers.user?.ui, "user");
    workspace = uiFields(layers.workspace?.ui, "workspace");
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { thresholds: DEFAULT_USAGE_THRESHOLDS, warnings: [], uiError: error.message };
  }

  const warnings: string[] = [];
  function group<K extends keyof UsageThresholds>(
    key: K,
    resolve: (
      fields: Record<string, unknown>,
      defaults: UsageThresholds[K],
      colors: UsageColors,
    ) => UsageThresholds[K],
  ): UsageThresholds[K] {
    const defaults = DEFAULT_USAGE_THRESHOLDS[key];
    const path = `ui.${key}`;
    try {
      if (Object.hasOwn(workspace, key)) invalid("workspace", path, "field is user-only");
      if (!Object.hasOwn(user, key)) return defaults;
      const fields = closed("user", path, user[key], Object.keys(defaults));
      return resolve(fields, defaults, readColors(fields.colors, `${path}.colors`));
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      warnings.push(`${error.message}; using defaults for ${path}`);
      return defaults;
    }
  }

  const contextUsage = group("contextUsage", (fields, defaults, colors) => {
    const warningAt = percentage(fields.warningAt, defaults.warningAt, "ui.contextUsage.warningAt");
    const criticalAt = percentage(
      fields.criticalAt,
      defaults.criticalAt,
      "ui.contextUsage.criticalAt",
    );
    if (warningAt >= criticalAt)
      invalid("user", "ui.contextUsage", "warningAt must be less than criticalAt");
    return { warningAt, criticalAt, colors };
  });
  const cacheHitRate = group("cacheHitRate", (fields, defaults, colors) => {
    const warningBelow = percentage(
      fields.warningBelow,
      defaults.warningBelow,
      "ui.cacheHitRate.warningBelow",
    );
    const criticalBelow = percentage(
      fields.criticalBelow,
      defaults.criticalBelow,
      "ui.cacheHitRate.criticalBelow",
    );
    if (warningBelow <= criticalBelow)
      invalid("user", "ui.cacheHitRate", "warningBelow must be greater than criticalBelow");
    return { warningBelow, criticalBelow, colors };
  });
  return { thresholds: { contextUsage, cacheHitRate }, warnings };
}

const APPEARANCE_DEFAULTS = { beerMugs: false, borderLabels: true };
type AppearanceFlag = keyof typeof APPEARANCE_DEFAULTS;

function appearanceFlag(ui: Record<string, unknown>, scope: Scope, key: AppearanceFlag) {
  const setting = ui[key];
  if (setting !== undefined && typeof setting !== "boolean")
    invalid(scope, `ui.${key}`, "expected a boolean");
  return setting;
}

function resolveAppearanceFlag({ user, workspace }: SettingsLayers, key: AppearanceFlag): boolean {
  const u = appearanceFlag(uiFields(user?.ui, "user"), "user", key);
  const w = appearanceFlag(uiFields(workspace?.ui, "workspace"), "workspace", key);
  return w ?? u ?? APPEARANCE_DEFAULTS[key];
}

/** Resolve the widget choice independently of panel label validation. */
export function resolveBeerMugs(layers: SettingsLayers): boolean {
  return resolveAppearanceFlag(layers, "beerMugs");
}

export function resolveBorderLabels(layers: SettingsLayers): boolean {
  return resolveAppearanceFlag(layers, "borderLabels");
}

/** The appearance every Joinery panel shares, as plain data. Each product that
 * shows panels applies it to Joinery; this module never imports Joinery. Beer
 * mugs are Steward's widget choice, not panel appearance. */
export type PanelAppearanceSettings = { readonly borderLabels: boolean };

export function resolvePanelAppearance(layers: SettingsLayers): PanelAppearanceSettings {
  return { borderLabels: resolveBorderLabels(layers) };
}
