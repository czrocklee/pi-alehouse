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
  type PanelAppearanceSettings,
} from "../../../src/settings/ui.ts";
import { resolveRoleSettings } from "../settings/roles.ts";
import { readSettingsFiles } from "../../../src/shared/settings-files.mjs";
import { packagedModes } from "./packaged-modes.ts";

/** Pi's agent directory and this parent's cwd, read only with Pi's trust. */
export function settingsLocation(ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">) {
  return { agentDir: resolve(getAgentDir()), cwd: ctx.cwd, projectTrusted: ctx.isProjectTrusted() };
}

/** One read of each eligible file; the status command and the host admit the same snapshot. */
export function readDelegationSettings(location: Parameters<typeof readSettingsFiles>[0]) {
  return delegationFromLayers(parseSettingsLayers(readSettingsFiles(location)));
}

/** Check `layers` as a fresh Owner opening on them would. */
export function delegationFromLayers(layers: SettingsLayers) {
  const roles = resolveRoleSettings(layers);
  const settings = resolveDelegationSettings(layers, packagedModes());
  const preset = selectFreshPreset(settings.models);
  // Validate only: a role without its own preset or a default is invalid.
  selectRolePresets(settings.models, Object.keys(roles));
  const state = Object.keys(roles).length ? "configured" : "no_roles";
  return { state, roles, preset, settings } as const;
}

/** Steward's display choices from the same snapshot. Each is independent of
 * delegation and of the other; an invalid one is left out, so its current
 * value stays. /alehouse-delegation settings shows why. */
export type StewardPresentation = {
  appearance?: PanelAppearanceSettings;
  beerMugs?: boolean;
};

function presentationFromLayers(layers: SettingsLayers): StewardPresentation {
  const presentation: StewardPresentation = {};
  try {
    presentation.appearance = resolvePanelAppearance(layers);
  } catch {
    // Display only: never block delegation or echo input.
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
