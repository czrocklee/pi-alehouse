import {
  DELEGATION_SLOTS,
  THINKING_LEVELS,
  selectRolePreset,
  slotEffort,
  type DelegationModels,
  type Effort,
  type ThinkingLevel,
} from "../settings/delegation.ts";
import { OrchestrationError } from "../../hearth/index.ts";
import { invalidDifficultyResolution, validDifficulty } from "../difficulty.ts";

interface ResolvedModelRoute {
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
type ModelRef = { provider: string; id: string; api?: string };

/** Exact provider/id match that can be pinned to an Agent.
 * A unique virtual catalogue entry is unavailable even when its thinking levels
 * would otherwise match: Pi routes it per request. Missing and ambiguous matches
 * keep the existing unavailable error and are not reclassified as virtual. */
function selectPhysicalModel<M extends ModelRef>(models: readonly M[], exact: string): M {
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

/** Shared by routing and the panel's preview. Preserve exact support, else
 * round up to an enabled level, capped at the highest. Never cross Off. */
export function inheritedThinking(
  parent: ThinkingLevel,
  supported: readonly string[],
): ThinkingLevel | undefined {
  if (supported.includes(parent)) return parent;
  if (parent === "off") return;
  const rank = THINKING_LEVELS.indexOf(parent);
  const enabled = THINKING_LEVELS.filter((level) => level !== "off" && supported.includes(level));
  return enabled.find((level) => THINKING_LEVELS.indexOf(level) > rank) ?? enabled.at(-1);
}

/** Only `inherit` can map an unsupported parent level to a supported one;
 * a fixed effort must match exactly. */
function resolveThinking(
  level: ThinkingLevel,
  inherit: boolean,
  supported: readonly string[],
): ThinkingLevel {
  if (!inherit) {
    if (!supported.includes(level))
      throw new OrchestrationError("THINKING_INCOMPATIBLE", {
        reason: "fixed_effort_unsupported",
        resolution:
          "Ask the user to change the slot's effort setting to a level supported by its model. Do not change reasoning_difficulty to bypass settings errors.",
      });
    return level;
  }
  const thinking = inheritedThinking(level, supported);
  if (thinking !== undefined) return thinking;

  const resolution = supported.includes("off")
    ? "Ask the user to set this slot's fixed effort to \"off\", or change the parent Pi thinking level or the role's preset."
    : "Ask the user to change the parent Pi thinking level or the role's preset.";
  throw new OrchestrationError("THINKING_INCOMPATIBLE", {
    key: "parent_thinking",
    reason: level === "off" ? "off_unsupported" : "no_supported_thinking_level",
    parent_thinking: level,
    resolution: `${resolution} Do not change reasoning_difficulty to bypass settings errors.`,
  });
}

/** Spawn and the session preview resolve the same effective model and effort. */
export function resolveSlot<M extends ModelRef>(
  exact: string,
  effort: Effort,
  parentThinking: string | undefined,
  modelCatalogue: readonly M[],
  supportedThinking: (model: M) => readonly string[],
): ResolvedModelRoute {
  const level =
    effort === "inherit" ? THINKING_LEVELS.find((item) => item === parentThinking) : effort;
  if (level === undefined)
    throw new OrchestrationError("PARENT_THINKING_UNAVAILABLE", {
      error: "Pi did not provide a valid parent thinking level.",
      resolution:
        "Ask the user to check Pi's thinking setting or restart Pi. Do not change reasoning_difficulty to bypass settings errors.",
    });
  const model = selectPhysicalModel(modelCatalogue, exact);
  const thinking = resolveThinking(level, effort === "inherit", [...supportedThinking(model)]);
  return { provider: model.provider, model: model.id, thinking };
}

/** Resolve just the requested slot. The caller supplies the Owner's presets
 * with any session choices already applied, and the current Pi catalogue. */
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
  if (!validDifficulty(difficulty))
    throw new OrchestrationError("INVALID_DIFFICULTY", {
      key: "difficulty",
      resolution: invalidDifficultyResolution,
    });
  const slot = DELEGATION_SLOTS[difficulty - 1]!;
  try {
    return resolveSlot(
      preset.slots[slot].model,
      slotEffort(models, name, slot),
      parentThinking,
      modelCatalogue,
      supportedThinking,
    );
  } catch (error) {
    if (
      error instanceof OrchestrationError &&
      ["PRESET_MODEL_UNAVAILABLE", "THINKING_INCOMPATIBLE"].includes(error.code)
    )
      throw new OrchestrationError(error.code, { ...error.details, difficulty });
    throw error;
  }
}
