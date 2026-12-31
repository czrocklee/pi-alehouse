import { resolve } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { settingsLeaf, type SettingsLayers } from "../../../src/settings/layers.ts";
import {
  quoted,
  readSettingsReport,
  safeValidatorError,
  sourceOf,
  usageThresholdReport,
  type ReportInput,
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
  return settingsLeaf(layers.user, path) !== undefined ? "user" : "default";
}

function presetScope(layers: SettingsLayers, name: string): string {
  const path = ["delegation", "models", "presets", name];
  if (settingsLeaf(layers.workspace, path) === undefined) return "user";
  return settingsLeaf(layers.user, path) === undefined ? "workspace" : "workspace, overrides user";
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

/** Only explicit role choices; every other role uses the default preset. */
function roleChoices({ rolePresets }: DelegationBehavior["models"]) {
  return Object.keys(rolePresets)
    .sort()
    .map((role) => [role, rolePresets[role]!] as const);
}

/** Machine-readable saved delegation status for scripts and deployment checks. */
export function delegationStatusJson(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
): DelegationStatusJson {
  try {
    const { state, roles, preset, settings } = readDelegationSettings(settingsLocation(ctx));
    const chosen = roleChoices(settings.models);
    return {
      state,
      enabled: settings.enabled,
      roles: Object.keys(roles).sort(),
      ...(preset !== undefined && { preset }),
      ...(chosen.length && { rolePresets: Object.fromEntries(chosen) }),
    };
  } catch {
    // A failed read is not an empty catalogue. Do not echo input or partial settings.
    return { state: "invalid_settings" };
  }
}

function listNames(table: object, limit: number, show: (name: string) => string): string {
  const names = Object.keys(table).sort();
  const shown = names.slice(0, limit).map(show);
  if (names.length > limit) shown.push(`+${names.length - limit} more`);
  return shown.join(", ") || "none";
}

function formatCapacity(layers: SettingsLayers, capacity: DelegationCapacity): string[] {
  const providers = listNames(
    capacity.byProvider,
    MAX_LISTED_PROVIDERS,
    (id) => `${quoted(id)}=${capacity.byProvider[id]}`,
  );
  const fields = [
    "concurrencyPerProvider",
    "byProvider",
    "maxResidentAgents",
    "maxQueuedRuns",
  ] as const;
  return [
    "capacity (user-only):",
    ...fields.map((key) => {
      const source = userOrDefault(layers, ["delegation", "capacity", key]);
      return `  ${key}: ${key === "byProvider" ? providers : capacity[key]} (${source})`;
    }),
  ];
}

/** Format parsed YAML layers into a read-only ASCII settings report. */
function formatDelegationSettingsReport({ admitted, lines }: ReportInput): SettingsReport {
  let hasError = false;
  const invalid = (section: string, path: string, error: unknown) => {
    hasError = true;
    lines.push(
      `${section}: invalid (${safeValidatorError(error, `check ${path} in alehouse.yaml`)})`,
    );
  };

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
    invalid("delegation", "delegation", error);
  }

  let roleNames: string[] | undefined;
  try {
    roleNames = Object.keys(resolveRoleSettings(admitted)).sort();
    lines.push(`roles: ${roleNames.length ? roleNames.join(", ") : "none"} (user-only)`);
  } catch (error) {
    invalid("roles", "delegation.roles", error);
  }

  if (behavior) {
    const defaultName = behavior.models.defaultPreset;
    lines.push(
      `defaultPreset: ${defaultName !== undefined ? quoted(defaultName) : "not set"} (${sourceOf(admitted, ["delegation", "models", "defaultPreset"])})`,
    );
    const chosen = roleChoices(behavior.models).map(
      ([role, preset]) => `${role}=${quoted(preset)}`,
    );
    lines.push(`rolePresets: ${chosen.join(", ") || "none"} (user-only)`);
    const presets = listNames(
      behavior.models.presets,
      MAX_LISTED_PRESETS,
      (name) => `${quoted(name)} (${presetScope(admitted, name)})`,
    );
    lines.push(`presets: ${presets}`);
    try {
      selectFreshPreset(behavior.models);
      if (roleNames) selectRolePresets(behavior.models, roleNames);
    } catch (error) {
      invalid("routing", "delegation.models", error);
    }
  }

  try {
    const capacity = resolveCapacitySettings(admitted);
    lines.push(...formatCapacity(admitted, capacity));
  } catch (error) {
    invalid("capacity", "delegation.capacity", error);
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
  lines.push(
    ...usage.lines,
    "Steward snapshots alehouse.yaml when it opens each session's Owner; edits apply to the next session.",
  );
  return { message: lines.join("\n"), level: hasError || usage.hasError ? "error" : "info" };
}

/** Read alehouse.yaml on demand and return a safe text settings report. */
export function readDelegationSettingsReport(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
): SettingsReport {
  const agentDir = resolve(getAgentDir());
  const { message, level } = readSettingsReport({
    title: "Delegation settings",
    ctx,
    read: (projectTrusted) => readSettingsFiles({ agentDir, cwd: ctx.cwd, projectTrusted }),
    format: formatDelegationSettingsReport,
    unreadable:
      "Cannot inspect delegation in alehouse.yaml. Check the file, its location and the delegation settings.",
  });
  const docs = resolve(import.meta.dirname, "../../../docs/reference/settings");
  return {
    level,
    message: [
      message,
      "",
      `Configuration guide: ${quoted(resolve(docs, "delegation.md"), Infinity)}`,
      `JSON Schema: ${quoted(resolve(docs, "alehouse.schema.json"), Infinity)}`,
      `User settings: ${quoted(resolve(agentDir, "alehouse.yaml"), Infinity)}`,
    ].join("\n"),
  };
}
