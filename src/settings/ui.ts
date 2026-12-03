import type { Scope } from "./document.ts";
import { closed, invalid } from "./fields.ts";
import type { SettingsLayers } from "./layers.ts";

/** The `ui` section's closed fields; the editor schema must agree. */
export const UI_FIELDS = ["beerMugs", "borderLabels", "footer"] as const;

export function uiFields(value: unknown, scope: Scope) {
  return value === undefined ? {} : closed(scope, "ui", value, UI_FIELDS);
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
