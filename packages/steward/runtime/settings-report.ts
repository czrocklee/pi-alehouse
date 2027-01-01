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
  type PackagedModes,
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
function formatDelegationSettingsReport(
  { admitted, lines }: ReportInput,
  defaults: PackagedModes | undefined,
): SettingsReport {
  const errors: string[] = [];
  const reasons = new Set<string>();
  const invalid = (section: string, path: string, error: unknown) => {
    // Each section checks the same outer delegation mapping.
    const reason = safeValidatorError(error, `check ${path} in alehouse.yaml`);
    if (reasons.has(reason)) return;
    reasons.add(reason);
    errors.push(`${section}: invalid (${reason})`);
  };

  let behavior: DelegationBehavior | undefined;
  try {
    if (defaults) behavior = resolveDelegationBehavior(admitted, defaults);
  } catch (error) {
    invalid("delegation", "delegation", error);
  }
  if (behavior) {
    lines.push(
      `enabled: ${behavior.enabled} (${sourceOf(admitted, ["delegation", "enabled"])})`,
      `mode: ${behavior.mode} (${sourceOf(admitted, ["delegation", "mode"])})`,
      `modes: ${Object.keys(behavior.modes).join(", ")} (${userOrDefault(admitted, ["delegation", "modes"])})`,
      `childSkills: ${behavior.childSkills} (${sourceOf(admitted, ["delegation", "childSkills"])})`,
    );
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
    const reason = safeValidatorError(error, "check ui.beerMugs in alehouse.yaml");
    if (reason !== usage.uiError) errors.push(`ui.beerMugs: invalid (${reason})`);
  }

  if (usage.uiError) errors.push(`Invalid: ${stewardUiWarning(usage.uiError)}`);
  lines.push(...usage.lines, ...usage.warnings, ...errors);
  return { message: lines.join("\n"), level: errors.length || usage.hasError ? "error" : "info" };
}

/** Read alehouse.yaml on demand and return a safe text settings report. */
export function readDelegationSettingsReport(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
): SettingsReport {
  const agentDir = resolve(getAgentDir());
  let packagedError: string | undefined;
  let read = false;
  const { message, level } = readSettingsReport({
    title: "Delegation settings",
    ctx,
    read(projectTrusted) {
      read = true;
      return readSettingsFiles({ agentDir, cwd: ctx.cwd, projectTrusted });
    },
    format(input) {
      let defaults;
      try {
        defaults = packagedModes();
      } catch (error) {
        packagedError = safeValidatorError(error, "packaged settings: defaults.yaml: invalid");
      }
      return formatDelegationSettingsReport(input, defaults);
    },
    unreadable:
      "Cannot inspect delegation in alehouse.yaml. Check the file, its location and the delegation settings.",
  });
  const guidance: string[] = [];
  if (level === "error") {
    if (read)
      guidance.push(
        "If you edit alehouse.yaml, start a new session (/new in the TUI) to load the changes.",
      );
  } else if (!packagedError) {
    guidance.push(
      "Steward snapshots alehouse.yaml when it opens each session's Owner; edits apply to the next session.",
    );
  }
  if (packagedError) {
    guidance.push(
      `delegation: invalid (${packagedError})`,
      "Repair or reinstall Steward to restore its packaged defaults.yaml.",
    );
  }
  const docs = resolve(import.meta.dirname, "../../../docs/reference/settings");
  return {
    level: packagedError ? "error" : level,
    message: [
      message,
      ...guidance,
      "",
      `Configuration guide: ${quoted(resolve(docs, "delegation.md"), Infinity)}`,
      `JSON Schema: ${quoted(resolve(docs, "alehouse.schema.json"), Infinity)}`,
      `User settings: ${quoted(resolve(agentDir, "alehouse.yaml"), Infinity)}`,
    ].join("\n"),
  };
}
