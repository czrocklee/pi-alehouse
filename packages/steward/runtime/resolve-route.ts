import {
  DELEGATION_SLOTS,
  selectRolePreset,
  slotEffort,
  type DelegationModels,
  type DelegationSlot,
} from "../settings/delegation.ts";
import { OrchestrationError } from "../../hearth/index.ts";
import { invalidDifficultyResolution, validDifficulty, type Difficulty } from "../difficulty.ts";

export const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof thinkingLevels)[number];
export type Effort = ThinkingLevel | "inherit";

export interface ResolvedModelRoute {
  provider: string;
  model: string;
  /** Actual child thinking passed to Pi. */
  thinking: ThinkingLevel;
}

const VIRTUAL_API = "pi-virtual";
const unavailableResolution =
  "Ask the user to check the role's preset and model settings. Do not change reasoning_difficulty to bypass settings errors.";
const virtualModelResolution =
  "Ask the user to configure a physical model for this slot of the role's preset. Virtual models route each request and cannot be pinned to an Agent. Do not change reasoning_difficulty to bypass settings errors.";

/** Chat-catalogue identity only. Classifier and image catalogues cannot serve Agents. */
export type ModelRef = { provider: string; id: string; api?: string };

/** Exact provider/id match that can be pinned to an Agent.
 * A unique virtual catalogue entry is unavailable even when its thinking levels
 * would otherwise match: Pi routes it per request. Missing and ambiguous matches
 * keep the existing unavailable error and are not reclassified as virtual. */
export function selectPhysicalModel<M extends ModelRef>(models: readonly M[], exact: string): M {
  const matches = models.filter((model) => `${model.provider}/${model.id}` === exact);
  if (matches.length !== 1)
    throw new OrchestrationError("PRESET_MODEL_UNAVAILABLE", {
      resolution: unavailableResolution,
    });
  const model = matches[0]!;
  if (model.api !== VIRTUAL_API) return model;
  throw new OrchestrationError("PRESET_MODEL_UNAVAILABLE", {
    reason: "virtual_model",
    resolution: virtualModelResolution,
  });
}

/** Map the task rating to one slot and annotate slot resolution errors. */
export function resolveAtDifficulty<T>(
  difficulty: number,
  resolve: (slot: DelegationSlot, difficulty: Difficulty) => T,
): T {
  if (!validDifficulty(difficulty))
    throw new OrchestrationError("INVALID_DIFFICULTY", {
      key: "difficulty",
      resolution: invalidDifficultyResolution,
    });
  try {
    return resolve(DELEGATION_SLOTS[difficulty - 1]!, difficulty);
  } catch (error) {
    if (
      error instanceof OrchestrationError &&
      ["PRESET_MODEL_UNAVAILABLE", "THINKING_INCOMPATIBLE"].includes(error.code)
    )
      throw new OrchestrationError(error.code, { ...error.details, difficulty });
    throw error;
  }
}

interface ModelRouteInput<M extends ModelRef> {
  exact: string;
  effort: Effort;
  parentThinking: string | undefined;
  models: readonly M[];
  supportedThinking: (model: M) => readonly string[];
}

/** Resolve one configured model and effort, without selecting or storing a preset.
 * Inherit uses the versioned automatic policy only when identity is unsupported;
 * fixed effort never maps or falls back. */
export function resolveModelRoute<M extends ModelRef>(
  input: ModelRouteInput<M>,
): ResolvedModelRoute {
  const { effort, parentThinking } = input;
  const parentValid =
    typeof parentThinking === "string" && thinkingLevels.includes(parentThinking as ThinkingLevel);
  if (effort === "inherit" && !parentValid)
    throw new OrchestrationError("PARENT_THINKING_UNAVAILABLE", {
      error: "Pi did not provide a valid parent thinking level.",
      resolution:
        "Ask the user to check Pi's thinking setting or restart Pi. Do not change reasoning_difficulty to bypass settings errors.",
    });
  // Thinking support is not consulted for a virtual slot, including one that
  // advertises the level.
  const model = selectPhysicalModel(input.models, input.exact);
  const supported = [...input.supportedThinking(model)];
  const incompatible = (reason: string): never => {
    const resolution =
      reason === "no_supported_thinking_level" && supported.includes("off")
        ? "Ask the user to set this slot's fixed effort to \"off\", or change the parent Pi thinking level or the role's preset."
        : "Ask the user to change the parent Pi thinking level or the role's preset.";
    throw new OrchestrationError("THINKING_INCOMPATIBLE", {
      key: "parent_thinking",
      reason,
      parent_thinking: String(parentThinking).slice(0, 512),
      resolution: `${resolution} Do not change reasoning_difficulty to bypass settings errors.`,
    });
  };
  const parent = parentValid ? (parentThinking as ThinkingLevel) : undefined;
  if (effort !== "inherit") {
    if (!supported.includes(effort))
      throw new OrchestrationError("THINKING_INCOMPATIBLE", {
        reason: "fixed_effort_unsupported",
        resolution:
          "Ask the user to change the slot's effort setting to a level supported by its model. Do not change reasoning_difficulty to bypass settings errors.",
      });
    return { provider: model.provider, model: model.id, thinking: effort };
  }
  // Preserve exact support first. Otherwise round enabled thinking upward,
  // capped at the model's highest positive level. SDK order/duplicates/unknown
  // names do not affect this canonical policy. Never cross the off boundary.
  const inherited = parent!;
  let thinking: ThinkingLevel;
  if (supported.includes(inherited)) thinking = inherited;
  else {
    if (inherited === "off") return incompatible("off_unsupported");
    const enabled = thinkingLevels.filter((level) => level !== "off" && supported.includes(level));
    const highest = enabled.at(-1);
    if (highest === undefined) return incompatible("no_supported_thinking_level");
    thinking =
      enabled.find((level) => thinkingLevels.indexOf(level) > thinkingLevels.indexOf(inherited)) ??
      highest;
  }
  return { provider: model.provider, model: model.id, thinking };
}

/** Resolve only the role's fresh YAML preset and requested slot in an admitted
 * catalogue. The caller owns reading settings and obtaining model metadata. */
export function resolveYamlRoute<M extends ModelRef>(
  models: DelegationModels,
  role: string,
  difficulty: number,
  parentThinking: string | undefined,
  modelCatalogue: readonly M[],
  supportedThinking: (model: M) => readonly string[],
): ResolvedModelRoute {
  const name = selectRolePreset(models, role);
  const preset = models.presets[name]!;
  return resolveAtDifficulty(difficulty, (slot) =>
    resolveModelRoute({
      exact: preset.slots[slot].model,
      effort: slotEffort(models, name, slot),
      parentThinking,
      models: modelCatalogue,
      supportedThinking,
    }),
  );
}
