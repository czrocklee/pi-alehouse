import { resolve } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  resolveDelegationSettings,
  selectFreshPreset,
  selectRolePresets,
} from "../settings/delegation.ts";
import { parseSettingsLayers, type SettingsLayers } from "../../../src/settings/layers.ts";
import {
  resolveBeerMugs,
  resolvePanelAppearance,
  resolveUsageThresholds,
  type PanelAppearanceSettings,
  type UsageThresholds,
} from "../../../src/settings/ui.ts";
import { resolveRoleSettings } from "../settings/roles.ts";
import { readSettingsFiles } from "../../../src/shared/settings-files.mjs";
import { packagedModes } from "./packaged-modes.ts";

/** Only the workspace layer requires Pi project trust. */
export function settingsLocation(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">) {
  return { agentDir: resolve(getAgentDir()), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted() };
}

/** Status and Owner startup validate delegation alike, each on its own snapshot. */
export function readDelegationSettings(location: Parameters<typeof readSettingsFiles>[0]) {
  return delegationFromLayers(parseSettingsLayers(readSettingsFiles(location)));
}

/** Check `layers` as a fresh Owner opening on them would. */
export function delegationFromLayers(layers: SettingsLayers) {
  const roles = resolveRoleSettings(layers);
  const settings = resolveDelegationSettings(layers, packagedModes());
  const preset = selectFreshPreset(settings.models);
  // Validate only: a role without its own preset or a default is invalid.
  const names = Object.keys(roles);
  selectRolePresets(settings.models, names);
  const state = names.length ? "configured" : "no_roles";
  return { state, roles, preset, settings } as const;
}

/** Invalid flags leave the current appearance alone. Invalid usage settings
 * fall back to their own defaults, independently of delegation. */
export type StewardPresentation = {
  thresholds: UsageThresholds;
  warnings: string[];
  appearance?: PanelAppearanceSettings;
  beerMugs?: boolean;
};

export function stewardUiWarning(reason: string): string {
  return `${reason}; using defaults for ui.contextUsage and ui.cacheHitRate`;
}

function presentationFromLayers(layers: SettingsLayers): StewardPresentation {
  const { thresholds, warnings, uiError } = resolveUsageThresholds(layers);
  if (uiError) return { thresholds, warnings: [stewardUiWarning(uiError)] };
  const presentation: StewardPresentation = { thresholds, warnings };
  try {
    presentation.appearance = resolvePanelAppearance(layers);
  } catch {
    // Leave the current appearance alone; beer mugs are independent.
  }
  try {
    presentation.beerMugs = resolveBeerMugs(layers);
  } catch {
    // Display only: never block delegation or echo input.
  }
  return presentation;
}

/** One settings snapshot for this parent's Owner: Hearth session options (the
 * saved roles, user-only capacity and child skills; the caller adds the
 * router), the delegation settings routing starts from, including whether
 * delegation starts on, and the presentation a supervision UI applies. */
export function readStewardSessionOptions(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">) {
  const layers = parseSettingsLayers(readSettingsFiles(settingsLocation(ctx)));
  const { state, roles, settings } = delegationFromLayers(layers);
  if (state !== "configured") return { state } as const;
  return {
    state,
    options: {
      roles,
      capacity: settings.capacity,
      childSkills: settings.childSkills,
    },
    settings,
    /** Read from the same snapshot only when a UI applies it. */
    presentation: () => presentationFromLayers(layers),
  } as const;
}
