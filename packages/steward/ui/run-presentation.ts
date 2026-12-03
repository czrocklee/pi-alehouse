import type { RunView } from "../../hearth/core/index.ts";
import { validDifficulty } from "../difficulty.ts";
import { formatDrain, GLYPHS, SPINNER } from "./format.ts";
import { singleLineText } from "./text.ts";

export const CONTEXT_WARNING_PERCENT = 70;
export const CONTEXT_ERROR_PERCENT = 90;

export const contextTint = (percent: number | undefined): "dim" | "warning" | "error" =>
  percent === undefined
    ? "dim"
    : percent >= CONTEXT_ERROR_PERCENT
      ? "error"
      : percent >= CONTEXT_WARNING_PERCENT
        ? "warning"
        : "dim";

export const turnsElevated = (turns: number, maxTurns: number): boolean =>
  maxTurns > 0 && turns / maxTurns >= 0.8;

export const turnsTint = (turns: number, maxTurns: number): "warning" | "dim" =>
  turnsElevated(turns, maxTurns) ? "warning" : "dim";

export const formatModelEffort = (model: string | undefined, effort: string | undefined): string =>
  [model, effort]
    .filter((part): part is string => Boolean(part))
    .map(singleLineText)
    .filter(Boolean)
    .join("/");

export const needsInputWording = (question: boolean): { label: string; compact: string } =>
  question
    ? { label: "needs answer", compact: "answer?" }
    : { label: "needs input", compact: "input?" };

export function agentIdentity(
  rawName: string | undefined,
  rawRole: string | undefined,
  difficulty: unknown,
): { name: string; tag: string } {
  const name = rawName ? singleLineText(rawName) : "";
  const role = rawRole ? singleLineText(rawRole) : "";
  const slot = validDifficulty(difficulty) ? `d${difficulty}` : "";
  return {
    name: name || role,
    tag: name ? [role, slot].filter(Boolean).join("/") : slot,
  };
}

export interface ActivityState {
  status: RunView["status"];
  finishing: boolean;
  execution_exited?: boolean;
  drain?: RunView["drain"];
  runtime?: RunView["runtime"];
}

/** Shared by widget and details: lifecycle/maintenance hides only generated
 * previews. Actual active tools remain observable, including during Stop/drain. */
export function activityPresentation(state: ActivityState): {
  showGeneration: boolean;
  system?: string;
} {
  const system = state.finishing
    ? "finishing…"
    : state.drain
      ? formatDrain(state.drain)
      : state.status === "stopping"
        ? "stopping…"
        : state.runtime?.activity === "compacting"
          ? "compacting context…"
          : state.runtime?.activity === "retrying"
            ? "retrying provider request…"
            : undefined;
  return {
    showGeneration: state.status === "running" && !state.execution_exited && system === undefined,
    system,
  };
}

interface RunPresentation {
  glyph: string;
  color: string;
  label: string;
  compact: string;
}
type State = RunView["status"] | "finishing";
/** Shared lifecycle defaults; surfaces may choose different wording/tints, but
 * an Agent's glyph must not change merely because a different pane shows it. */
const STATES: Record<State, Omit<RunPresentation, "glyph"> & { glyph?: string }> = {
  queued: { glyph: GLYPHS.queued, color: "muted", label: "queued", compact: "queued" },
  running: { color: "accent", label: "running", compact: "run" },
  stopping: { color: "warning", label: "stopping", compact: "stop" },
  completed: { glyph: GLYPHS.success, color: "success", label: "completed", compact: "done" },
  needs_input: { glyph: GLYPHS.question, color: "warning", label: "needs input", compact: "input" },
  failed: { glyph: GLYPHS.failure, color: "error", label: "failed", compact: "failed" },
  stopped: { glyph: GLYPHS.stopped, color: "dim", label: "stopped", compact: "stop" },
  finishing: { color: "dim", label: "finishing", compact: "finish" },
};

export function runPresentation(
  status: RunView["status"],
  spinnerFrame = 0,
  finishing = false,
): RunPresentation {
  const state = STATES[status === "running" && finishing ? "finishing" : status];
  const frame = Number.isFinite(spinnerFrame)
    ? Math.max(0, Math.floor(spinnerFrame)) % SPINNER.length
    : 0;
  return { ...state, glyph: state.glyph ?? SPINNER[frame]! };
}
