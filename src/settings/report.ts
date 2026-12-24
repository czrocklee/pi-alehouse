import { parseSettingsLayers, type SettingsLayers } from "./layers.ts";
import { DEFAULT_USAGE_THRESHOLDS, resolveUsageThresholds, type UsageColor } from "./ui.ts";

/** A read-only `alehouse.yaml` report for a notification. */
export type SettingsReport = { message: string; level: "info" | "error" };

type SettingsFiles = Parameters<typeof parseSettingsLayers>[0];

/** Escape to printable ASCII within `budget` UTF-16 units. */
function escapeWithin(value: string, budget: number): { text: string; clipped: boolean } {
  let text = "";
  for (const character of value) {
    const token = JSON.stringify(character)
      .slice(1, -1)
      .replace(/[^ -~]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);
    if (text.length + token.length > budget) return { text, clipped: true };
    text += token;
  }
  return { text, clipped: false };
}

/** Show text as ASCII, never raw terminal or YAML text. */
function escapeAscii(value: string, budget: number): string {
  const { text, clipped } = escapeWithin(value, budget);
  return clipped ? `${text} (clipped)` : text;
}

/** Quote as an ASCII display literal, never raw terminal or YAML text. */
export function quoted(value: string, budget = 64): string {
  const { text, clipped } = escapeWithin(value, budget);
  return clipped ? `"${text}" (clipped)` : `"${text}"`;
}

/** The value at `path` in one parsed layer, if that layer sets it. */
export function leaf(value: unknown, path: readonly string[]): unknown {
  for (const key of path) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** The highest layer defining `path`. For whole-preset replacement, ask
 * about the preset itself: an omitted effort never falls through to user YAML. */
export function sourceOf(
  layers: SettingsLayers,
  path: readonly string[],
): "workspace" | "user" | "default" {
  if (leaf(layers.workspace, path) !== undefined) return "workspace";
  if (leaf(layers.user, path) !== undefined) return "user";
  return "default";
}

/** Use only for validators that supply safe reasons. The pattern checks
 * the diagnostic's shape, not whether its reason contains private text. */
export function safeValidatorError(error: unknown, fallback: string): string {
  if (!(error instanceof Error)) return fallback;
  const match =
    /^(?:user settings|workspace settings|packaged settings|effective): [A-Za-z0-9._*-]+: [^\n]+$/.exec(
      error.message,
    );
  return match ? escapeAscii(match[0], 240) : fallback;
}

export function usageThresholdReport(layers: SettingsLayers) {
  const { thresholds, warnings, uiError } = resolveUsageThresholds(layers);
  const lines = warnings.map((warning) => `Invalid: ${warning}`);
  for (const group of ["contextUsage", "cacheHitRate"] as const) {
    const values = thresholds[group];
    // An absent or rejected group uses the shared defaults, even over explicit user fields.
    const defaults = values === DEFAULT_USAGE_THRESHOLDS[group];
    const show = (value: number | UsageColor, ...path: string[]) => {
      const source = defaults ? "default" : sourceOf(layers, ["ui", group, ...path]);
      const label = typeof value === "object" ? value.label : value;
      const shown = typeof label === "string" && label.startsWith("#") ? quoted(label) : label;
      return `${path.join(".")}: ${shown} (${source})`;
    };
    const { colors, ...limits } = values;
    const fields = [
      ...Object.entries(limits).map(([key, value]) => show(value, key)),
      ...Object.entries(colors).map(([key, value]) => show(value, "colors", key)),
    ];
    lines.push(`ui.${group} (user-only): ${fields.join(", ")}`);
  }
  return { lines, uiError, hasError: uiError !== undefined || warnings.length > 0 };
}

/** Pi's current project trust, or undefined when Pi cannot say. */
export function projectTrust(ctx: { isProjectTrusted(): unknown }): boolean | undefined {
  try {
    const trust = ctx.isProjectTrusted();
    return typeof trust === "boolean" ? trust : undefined;
  } catch {
    return undefined;
  }
}

/** The layers a report may show (no workspace without trust) and its first lines. */
export function reportStart(
  title: string,
  layers: SettingsLayers,
  projectTrusted: boolean,
): { admitted: SettingsLayers; lines: string[] } {
  const admitted: SettingsLayers = projectTrusted
    ? layers
    : { user: layers.user, workspace: undefined };
  const workspace = !projectTrusted
    ? "withheld (project trust)"
    : admitted.workspace
      ? "present (trusted)"
      : "absent (trusted)";
  return {
    admitted,
    lines: [
      `${title} | version 1 YAML file values, not live state`,
      `User YAML: ${admitted.user ? "present" : "absent"}; Workspace YAML: ${workspace}`,
    ],
  };
}

/** Inspect one admitted snapshot. On a read or parse failure, show the YAML
 * position or the caller's fixed message, never the underlying error text. */
export function readSettingsReport(options: {
  projectTrusted: boolean | undefined;
  userPath: string;
  read: (projectTrusted: boolean) => SettingsFiles;
  format: (layers: SettingsLayers, projectTrusted: boolean, userPath: string) => SettingsReport;
  /** Shown when the failure has no YAML position. */
  unreadable: string;
}): SettingsReport {
  const { projectTrusted, userPath } = options;
  if (projectTrusted === undefined) {
    return {
      message: "Cannot inspect alehouse.yaml: Pi project trust is unavailable.",
      level: "error",
    };
  }
  try {
    return options.format(
      parseSettingsLayers(options.read(projectTrusted)),
      projectTrusted,
      userPath,
    );
  } catch (error) {
    const at =
      error instanceof Error &&
      /^(user|workspace) settings at line \d+, column \d+(?=:)/.exec(error.message);
    return {
      message: [
        at
          ? `Invalid alehouse.yaml: ${at[0]}. This inspection does not change the running session.`
          : options.unreadable,
        `User settings file ${quoted(userPath, 512)}.`,
      ].join("\n"),
      level: "error",
    };
  }
}
