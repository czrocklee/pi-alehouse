import { resolve } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SettingsLayers } from "../../../src/settings/layers.ts";
import {
  leaf,
  projectTrust,
  quoted,
  readSettingsReport,
  reportStart,
  safeValidatorError,
  sourceOf,
  usageThresholdReport,
  type SettingsReport,
} from "../../../src/settings/report.ts";
import { resolveBeerMugs } from "../../../src/settings/ui.ts";
import { readSettingsFiles } from "../../../src/shared/settings-files.mjs";
import {
  resolveCapacitySettings,
  resolveDelegationBehavior,
  selectFreshPreset,
  selectRolePresets,
  type DelegationBehavior,
  type DelegationCapacity,
} from "../settings/delegation.ts";
import { resolveRoleSettings } from "../settings/roles.ts";
import {
  readDelegationSettings,
  settingsLocation,
  stewardUiWarning,
} from "./delegation-settings.ts";
import { packagedModes } from "./packaged-modes.ts";

const MAX_LISTED_PRESETS = 32;
const MAX_LISTED_PROVIDERS = 16;

function userOrDefault(layers: SettingsLayers, path: readonly string[]): "user" | "default" {
  return leaf(layers.user, path) !== undefined ? "user" : "default";
}

function presetScope(layers: SettingsLayers, name: string): string {
  const inWorkspace =
    leaf(layers.workspace, ["delegation", "models", "presets", name]) !== undefined;
  const inUser = leaf(layers.user, ["delegation", "models", "presets", name]) !== undefined;
  if (inWorkspace && inUser) return "workspace, overrides user";
  return inWorkspace ? "workspace" : "user";
}

export type DelegationStatusJson =
  | {
      state: "configured" | "no_roles";
      enabled: boolean;
      roles: string[];
      preset?: string;
      rolePresets?: Record<string, string>;
    }
  | { state: "invalid_settings" };

/** Machine-readable saved delegation status for scripts and deployment checks. */
export function delegationStatusJson(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
): DelegationStatusJson {
  try {
    const { state, roles, preset, settings } = readDelegationSettings(settingsLocation(ctx));
    // Only explicit role choices; every other role uses the default preset.
    const chosen = Object.keys(settings.models.rolePresets).sort();
    return {
      state,
      enabled: settings.enabled,
      roles: Object.keys(roles).sort(),
      ...(preset !== undefined && { preset }),
      ...(chosen.length && {
        rolePresets: Object.fromEntries(
          chosen.map((role) => [role, settings.models.rolePresets[role]!]),
        ),
      }),
    };
  } catch {
    // A failed read is not an empty catalogue. Do not echo input or partial settings.
    return { state: "invalid_settings" };
  }
}

function formatPresets(layers: SettingsLayers, behavior: DelegationBehavior): string {
  const names = Object.keys(behavior.models.presets).sort();
  if (!names.length) return "presets: none";
  const shown = names
    .slice(0, MAX_LISTED_PRESETS)
    .map((name) => `${quoted(name)} (${presetScope(layers, name)})`);
  if (names.length > MAX_LISTED_PRESETS) shown.push(`+${names.length - MAX_LISTED_PRESETS} more`);
  return `presets: ${shown.join(", ")}`;
}

function formatCapacity(layers: SettingsLayers, capacity: DelegationCapacity): string[] {
  const providers = Object.keys(capacity.byProvider).sort();
  const byProviderShown = providers
    .slice(0, MAX_LISTED_PROVIDERS)
    .map((id) => `${quoted(id)}=${capacity.byProvider[id]}`);
  if (providers.length > MAX_LISTED_PROVIDERS) {
    byProviderShown.push(`+${providers.length - MAX_LISTED_PROVIDERS} more`);
  }
  return [
    "capacity (user-only):",
    `  concurrencyPerProvider: ${capacity.concurrencyPerProvider} (${userOrDefault(layers, ["delegation", "capacity", "concurrencyPerProvider"])})`,
    `  byProvider: ${byProviderShown.length ? byProviderShown.join(", ") : "none"} (${userOrDefault(layers, ["delegation", "capacity", "byProvider"])})`,
    `  maxResidentAgents: ${capacity.maxResidentAgents} (${userOrDefault(layers, ["delegation", "capacity", "maxResidentAgents"])})`,
    `  maxQueuedRuns: ${capacity.maxQueuedRuns} (${userOrDefault(layers, ["delegation", "capacity", "maxQueuedRuns"])})`,
  ];
}

/** Format parsed YAML layers into a read-only ASCII settings report. */
function formatDelegationSettingsReport(
  layers: SettingsLayers,
  projectTrusted: boolean,
  userPath: string,
): SettingsReport {
  const { admitted, lines } = reportStart("Delegation settings", layers, projectTrusted);
  let hasError = false;

  let behavior: DelegationBehavior | undefined;
  try {
    behavior = resolveDelegationBehavior(admitted, packagedModes());
    lines.push(
      `enabled: ${behavior.enabled} (${sourceOf(admitted, ["delegation", "enabled"])})`,
      `mode: ${behavior.mode} (${sourceOf(admitted, ["delegation", "mode"])})`,
      `modes: ${Object.keys(behavior.modes).join(", ")} (${userOrDefault(admitted, ["delegation", "modes"])})`,
      `childSkills: ${behavior.childSkills} (${sourceOf(admitted, ["delegation", "childSkills"])})`,
    );
  } catch (error) {
    hasError = true;
    lines.push(
      `delegation: invalid (${safeValidatorError(error, "check delegation in alehouse.yaml")})`,
    );
  }

  let roleNames: string[] | undefined;
  try {
    roleNames = Object.keys(resolveRoleSettings(admitted)).sort();
    lines.push(`roles: ${roleNames.length ? roleNames.join(", ") : "none"} (user-only)`);
  } catch (error) {
    hasError = true;
    lines.push(
      `roles: invalid (${safeValidatorError(error, "check delegation.roles in alehouse.yaml")})`,
    );
  }

  if (behavior) {
    const defaultName = behavior.models.defaultPreset;
    lines.push(
      `defaultPreset: ${defaultName !== undefined ? quoted(defaultName) : "not set"} (${sourceOf(admitted, ["delegation", "models", "defaultPreset"])})`,
    );
    const chosen = Object.keys(behavior.models.rolePresets).sort();
    lines.push(
      chosen.length
        ? `rolePresets: ${chosen.map((role) => `${role}=${quoted(behavior.models.rolePresets[role]!)}`).join(", ")} (user-only)`
        : "rolePresets: none (user-only)",
    );
    lines.push(formatPresets(admitted, behavior));
    try {
      selectFreshPreset(behavior.models);
      if (roleNames) selectRolePresets(behavior.models, roleNames);
    } catch (error) {
      hasError = true;
      lines.push(
        `routing: invalid (${safeValidatorError(error, "check delegation.models in alehouse.yaml")})`,
      );
    }
  }

  try {
    const capacity = resolveCapacitySettings(admitted);
    lines.push(...formatCapacity(admitted, capacity));
  } catch (error) {
    hasError = true;
    lines.push(
      `capacity: invalid (${safeValidatorError(error, "check delegation.capacity in alehouse.yaml")})`,
    );
  }

  const usage = usageThresholdReport(admitted);
  try {
    const mugs = resolveBeerMugs(admitted);
    lines.push(
      `ui.beerMugs: ${mugs} (${sourceOf(admitted, ["ui", "beerMugs"])}; ${mugs ? "mugs" : "arrows"})`,
    );
  } catch (error) {
    hasError = true;
    const reason = safeValidatorError(error, "check ui.beerMugs in alehouse.yaml");
    if (reason !== usage.uiError) lines.push(`ui.beerMugs: invalid (${reason})`);
  }

  if (usage.uiError) lines.push(`Invalid: ${stewardUiWarning(usage.uiError)}`);
  hasError ||= usage.hasError;
  lines.push(
    ...usage.lines,
    "Steward snapshots alehouse.yaml when it opens each session's Owner; edits apply to the next session.",
    `Edit ${quoted(userPath, 512)} to change saved user settings; this report does not write it.`,
  );
  return { message: lines.join("\n"), level: hasError ? "error" : "info" };
}

/** Read alehouse.yaml on demand and return a safe text settings report. */
export function readDelegationSettingsReport(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
): SettingsReport {
  const agentDir = resolve(getAgentDir());
  return readSettingsReport({
    projectTrusted: projectTrust(ctx),
    userPath: resolve(agentDir, "alehouse.yaml"),
    read: (projectTrusted) => readSettingsFiles({ agentDir, cwd: ctx.cwd, projectTrusted }),
    format: formatDelegationSettingsReport,
    unreadable:
      "Cannot inspect delegation in alehouse.yaml. Check the file, its location and the delegation settings.",
  });
}
