import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { quoted } from "../../../src/settings/report.ts";
import { OrchestrationError, type PluginToolIssue } from "../../hearth/index.ts";
import { DELEGATION_SLOTS, THINKING_LEVELS } from "../settings/delegation.ts";
import { resolveSlot } from "./resolve-route.ts";
import type { SessionRouting } from "./session-routing.ts";

export interface StartupRoles {
  readonly names: readonly string[];
  readonly toolIssues?: readonly PluginToolIssue[];
}

const toolReasons = {
  not_registered: "not registered",
  inactive: "inactive",
  parent_only: "parent only",
};

function toolProblems(name: string, issues: readonly PluginToolIssue[], detail: boolean): string {
  const shown = detail ? issues : issues.slice(0, 3);
  const tools = shown.map(({ tool, reason }) => `${tool} (${toolReasons[reason]})`);
  if (shown.length < issues.length) tools.push(`+${issues.length - shown.length} more`);
  return `  ${name}: ${tools.join(", ") || "tool details unavailable"}`;
}

function routeProblem(error: unknown): string {
  if (error instanceof OrchestrationError) {
    switch (error.code) {
      case "PRESET_MODEL_UNAVAILABLE":
        return error.details.reason === "virtual_model"
          ? "virtual model; choose a physical model"
          : "no unique model in registry";
      case "THINKING_INCOMPATIBLE":
        return error.details.reason === "fixed_effort_unsupported"
          ? "fixed effort unsupported"
          : "cannot inherit parent thinking";
      case "PARENT_THINKING_UNAVAILABLE":
        return "parent thinking unavailable";
    }
  }
  return "preview unavailable";
}

function previewSlots(
  ctx: Pick<ExtensionContext, "modelRegistry" | "thinkingLevel">,
  routing: SessionRouting,
  preset: string,
): string[] {
  const slots = DELEGATION_SLOTS.map((slot) => ({ slot, ...routing.slot(preset, slot) }));
  let catalogue;
  let thinking;
  try {
    const parent = ctx.thinkingLevel;
    thinking = THINKING_LEVELS.find((level) => level === parent);
    catalogue = ctx.modelRegistry.getAll();
  } catch {
    // Keep the selected models and efforts visible even without a local preview.
  }
  const lines = [`Slot preview · parent thinking: ${thinking ?? "unknown"}`];
  for (const { slot, model, effort, changed } of slots) {
    const edit = changed.model || changed.effort ? " (session edit)" : "";
    let result = "preview unavailable";
    if (catalogue) {
      try {
        result = resolveSlot(
          model,
          effort,
          thinking,
          catalogue,
          getSupportedThinkingLevels,
        ).thinking;
      } catch (error) {
        result = routeProblem(error);
      }
    }
    lines.push(`  ${slot}: ${quoted(model, 256)} · ${effort} → ${result}${edit}`);
  }
  return lines;
}

export function sessionChoice({ enabled, mode }: SessionRouting): string {
  return `Session choice: ${enabled ? "On" : "Off"} · mode: ${mode}`;
}

export function delegationSessionReport(
  ctx: Pick<ExtensionContext, "modelRegistry" | "thinkingLevel">,
  { names, toolIssues = [] }: StartupRoles,
  routing: SessionRouting | undefined,
  command: string,
  name?: string,
): { message: string; level: "info" | "warning" } {
  const selected = name === undefined ? names : names.filter((role) => role === name);
  if (!selected.length)
    return {
      message: `No such role in this session. Run ${command} --status to list roles.`,
      level: "warning",
    };
  const enabled = routing?.enabled;
  const lines = [
    "Delegation · this session",
    routing ? sessionChoice(routing) : "Closed · no role passed the tool check at startup.",
  ];
  if (routing) lines.push("Current agent_* tool activation is not checked.");
  const offered: string[] = [];
  const blocked: string[] = [];
  for (const role of selected) {
    const choice = routing?.offeredPreset(role);
    if (!routing || !choice) {
      const issues = toolIssues.filter((issue) => issue.role === role);
      blocked.push(toolProblems(role, issues, name !== undefined));
      continue;
    }
    const { preset, explicit } = choice;
    const source = explicit ? "role preset" : "default";
    const edits = routing.edited(preset) ? ", edited slots" : "";
    offered.push(`  ${role}: ${preset} (${source}${edits})`);
    if (name !== undefined) offered.push("", ...previewSlots(ctx, routing, preset));
  }
  if (offered.length) {
    lines.push("", "Roles that passed the startup tool check:", ...offered);
    if (!enabled) lines.push(`Delegation is Off. Use ${command} on to enable it.`);
  }
  if (blocked.length) {
    lines.push("", "Not offered (startup tool check):", ...blocked);
    lines.push("Check role tools and their sources. Start a new session to load YAML edits.");
  }
  lines.push("");
  if (name === undefined) lines.push(`Run ${command} --status ROLE for details.`);
  if (offered.length)
    lines.push("Existing Agents keep their routes. No provider or permission checks.");
  lines.push(`For saved settings, run ${command} settings.`);
  return { message: lines.join("\n"), level: "info" };
}
