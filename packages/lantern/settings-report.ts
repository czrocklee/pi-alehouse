import { resolve } from "node:path";
import { getAgentDir, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readSettingsFiles } from "../../src/shared/settings-files.mjs";
import type { SettingsLayers } from "../../src/settings/layers.ts";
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
} from "../../src/settings/report.ts";
import { resolveBorderLabels } from "../../src/settings/ui.ts";
import { resolveFooterSettings } from "./settings/footer.ts";

const MAX_LISTED_PARTS = 10;

function scalar(value: unknown): string {
  if (typeof value === "string") return quoted(value);
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  return "not set";
}

function footerSideRows(side: "left" | "right", parts: readonly string[]): string[] {
  const visible = parts.slice(0, MAX_LISTED_PARTS);
  if (visible.length === 0) return [`  ${side}: []`];
  return [
    `  ${side} (${parts.length}):`,
    ...visible.map((part) => `    - ${part.startsWith("status:") ? quoted(part) : part}`),
    ...(visible.length < parts.length ? [`    +${parts.length - visible.length} more`] : []),
  ];
}

/** Format parsed YAML layers for `/stats footer` (read-only ASCII report). */
function formatLanternSettingsReport(
  layers: SettingsLayers,
  projectTrusted: boolean,
  userPath: string,
): SettingsReport {
  const { admitted, lines } = reportStart("Lantern settings", layers, projectTrusted);
  let hasError = false;

  lines.push("ui.footer (user-only):");
  try {
    const footer = resolveFooterSettings(admitted);
    if (footer === undefined) {
      lines.push("  Effective saved: not set (default; Lantern leaves Pi's footer alone)");
    } else if (footer === false) {
      lines.push("  Effective saved: false (user; no Lantern footer)");
    } else {
      lines.push(
        "  Effective saved: user recipe (parts in order)",
        ...footerSideRows("left", footer.left),
        ...footerSideRows("right", footer.right),
      );
    }
  } catch (error) {
    hasError = true;
    lines.push(`  Invalid: ${safeValidatorError(error, "check ui.footer in alehouse.yaml")}`);
  }

  lines.push("ui.borderLabels:");
  try {
    const borderLabels = resolveBorderLabels(admitted);
    const path = ["ui", "borderLabels"];
    const userValue = leaf(admitted.user, path);
    const workspaceValue = leaf(admitted.workspace, path);
    lines.push(
      `  Effective saved: ${borderLabels} (${sourceOf(admitted, path)}; ${borderLabels ? "inlaid" : "inset"})`,
      `  User: ${scalar(userValue)}; Workspace: ${projectTrusted ? scalar(workspaceValue) : "withheld"}`,
    );
  } catch (error) {
    hasError = true;
    lines.push(`  Invalid: ${safeValidatorError(error, "check ui.borderLabels in alehouse.yaml")}`);
  }

  const usage = usageThresholdReport(admitted);
  hasError ||= usage.hasError;
  lines.push(
    ...usage.lines,
    "Lantern reads these settings at the start of each interactive session.",
    `Edit ${quoted(userPath, 512)} to change saved user settings and start a new interactive session.`,
  );
  return { message: lines.join("\n"), level: hasError ? "error" : "info" };
}

/** Read alehouse.yaml on demand for `/stats footer` without echoing unsafe errors. */
export function readLanternSettingsReport(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
): SettingsReport {
  const agentDir = resolve(getAgentDir());
  return readSettingsReport({
    projectTrusted: projectTrust(ctx),
    userPath: resolve(agentDir, "alehouse.yaml"),
    read: (projectTrusted) => readSettingsFiles({ agentDir, cwd: ctx.cwd, projectTrusted }),
    format: formatLanternSettingsReport,
    unreadable:
      "Cannot inspect footer settings in alehouse.yaml. Check the file, its location and the ui settings.",
  });
}
