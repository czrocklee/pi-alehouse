import { terminal, type RunIdentity, type RunView } from "../../hearth/core/index.ts";
import { formatClock, formatModel } from "../../joinery/format.ts";
import { validDifficulty } from "../difficulty.ts";
import { formatDrain, formatElapsed, GLYPHS, SPINNER } from "./format.ts";
import { singleLineText } from "./text.ts";

export const sameRun = (target: RunIdentity, view: RunIdentity | undefined): boolean =>
  !!view &&
  view.agent_id === target.agent_id &&
  view.owner_id === target.owner_id &&
  view.generation === target.generation &&
  view.run_id === target.run_id;

export const active = (run: Pick<RunView, "status">): boolean => !terminal(run.status);

export function dependencyLabel(id: string, run?: Pick<RunView, "name" | "task">): string {
  return run ? `${singleLineText(run.name)} #${run.task}` : singleLineText(id);
}

export function queueWait(
  view: RunView,
  dependencies?: readonly string[],
  room?: { width: number; height: number },
): string | undefined {
  if (view.status !== "queued") return;
  const lead = "Waiting for ";
  const limit = room && (room.height === 1 || room.width < lead.length) ? room.width : Infinity;
  if (view.queued_for === "capacity") {
    // `provider` is also a valid Agent name. Keep the distinguishing word visible,
    // with a column to spare for the ellipsis when the provider's name is cut.
    const cause = "provider capacity";
    const reason = lead + cause;
    if (limit <= reason.length || (room?.height === 2 && room.width <= cause.length))
      return "Capacity";
    return `${reason} · ${singleLineText(view.spec.provider)}`;
  }
  if (view.queued_for === "dependencies") {
    const blockers = dependencies?.join(", ") || "dependencies";
    const reason = lead + blockers;
    return limit < reason.length ? blockers : reason;
  }
}

export const runElapsed = (run: Pick<RunView, "elapsed_ms" | "status">): string =>
  formatElapsed(run.elapsed_ms, terminal(run.status));

export const runModel = (model: string, effort: string): string =>
  formatModel(singleLineText(model), singleLineText(effort));

export const turnsElevated = (turns: number, maxTurns: number): boolean =>
  maxTurns > 0 && turns / maxTurns >= 0.8;

export const turnsTint = (turns: number, maxTurns: number): "warning" | "dim" =>
  turnsElevated(turns, maxTurns) ? "warning" : "dim";

export interface QuestionFacts {
  /** Recorded in the outcome, even after release. */
  question: boolean;
  /** Answerable now. Only project the token's presence, not the token. */
  answerable: boolean;
}

export function questionFacts(view: Pick<RunView, "outcome" | "question_id">): QuestionFacts {
  return { question: !!view.outcome?.question, answerable: !!view.question_id };
}

function needsInputWording({ question, answerable }: QuestionFacts) {
  if (!question) return { label: "needs input", compact: "input?" };
  if (answerable === false) return { label: "asked", compact: "asked" };
  return { label: "needs answer", compact: "answer?" };
}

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
  /** Execution exited but the Run has not settled. */
  finishing: boolean;
  execution_exited?: boolean;
  turn_elapsed_ms?: number;
  drain?: RunView["drain"];
  runtime?: RunView["runtime"];
}

/** A turn can still be timed during maintenance, when its preview is hidden. */
export const hasLiveTurn = (run: ActivityState): boolean =>
  run.status === "running" && !run.finishing && !run.execution_exited;

export function turnClock(run: ActivityState): { text: string; color: string } | undefined {
  if (!hasLiveTurn(run) || run.turn_elapsed_ms === undefined) return;
  return {
    text: formatClock(run.turn_elapsed_ms),
    color: run.turn_elapsed_ms >= 60_000 ? "warning" : "dim",
  };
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
    showGeneration: hasLiveTurn(state) && system === undefined,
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
  question?: QuestionFacts,
): RunPresentation {
  const state = STATES[status === "running" && finishing ? "finishing" : status];
  const frame = Number.isFinite(spinnerFrame)
    ? Math.max(0, Math.floor(spinnerFrame)) % SPINNER.length
    : 0;
  const result = { ...state, glyph: state.glyph ?? SPINNER[frame]! };
  // Tabs and roster counts know only the status. A row with an outcome can
  // distinguish a question from another request for input.
  if (status === "needs_input" && question !== undefined)
    return { ...result, ...needsInputWording(question) };
  return result;
}
