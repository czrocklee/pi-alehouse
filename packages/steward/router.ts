import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { DelegationModels, DelegationSettings } from "./settings/delegation.ts";
import { OrchestrationError, type HearthRouter, type SpawnFields } from "../hearth/index.ts";
import { invalidDifficultyResolution, validDifficulty } from "./difficulty.ts";
import { resolveYamlRoute } from "./runtime/resolve-route.ts";

/** The parent's rating of a new task. Steward maps it to a preset slot. */
export const reasoningDifficultyField = Type.Integer({
  minimum: 1,
  maximum: 5,
  description:
    "Fixed model by reasoning difficulty, not task kind, volume, cost, strictness, blockers or queueing: 1=mechanical or already specified; 2=clear path in a narrow scope; 3=multiple reasoning steps within clear boundaries; 4=cross-component constraints or competing hypotheses within known patterns; 5=first-principles design or proof (coupled invariants/interleavings, elusive causes, unstated cross-system semantics), or a reasoning impasse.",
});

/** Steward's agent_spawn contribution: the rating, its targeted validation
 * and the roster field derived from an Agent's admitted difficulty. */
export const stewardSpawnFields: SpawnFields = Object.freeze({
  schema: Object.freeze({ reasoning_difficulty: reasoningDifficultyField }),
  check({ reasoning_difficulty }: Readonly<Record<string, unknown>>) {
    if (reasoning_difficulty !== undefined && !validDifficulty(reasoning_difficulty))
      throw new OrchestrationError("INVALID_DIFFICULTY", {
        key: "reasoning_difficulty",
        resolution: invalidDifficultyResolution,
      });
  },
  row: ({ difficulty }: Readonly<Record<string, unknown>>) =>
    validDifficulty(difficulty) ? { reasoning_difficulty: difficulty } : {},
});

/** Route errors name the internal setting; the model knows the spawn field. */
export function publicRouteError(error: unknown): unknown {
  if (!(error instanceof OrchestrationError)) return error;
  const { key, difficulty, ...details } = error.details;
  if (key !== "difficulty" && difficulty === undefined) return error;
  return new OrchestrationError(error.code, {
    ...details,
    ...(key === undefined ? {} : { key: key === "difficulty" ? "reasoning_difficulty" : key }),
    ...(difficulty === undefined ? {} : { reasoning_difficulty: difficulty }),
  });
}

/** This session's routing choices, read at each spawn. */
export interface LiveRouting {
  models(): DelegationModels;
}

/** Steward's preset routing for Hearth: the parent rates each new task and the
 * role's saved preset (or the default) maps that rating to an exact physical
 * model and effort. With `live`, each spawn routes through the session's
 * current choices instead. Hearth refuses new work while delegation is Off
 * before it asks for a route. */
export function createStewardRouter(
  settings: Pick<DelegationSettings, "models">,
  live?: LiveRouting,
): HearthRouter {
  const { models } = settings;
  return {
    spawnFields: stewardSpawnFields,
    route({ role, fields, parentThinking, models: catalogue }) {
      const difficulty = fields.reasoning_difficulty;
      try {
        if (!validDifficulty(difficulty))
          throw new OrchestrationError("INVALID_DIFFICULTY", {
            key: "difficulty",
            resolution: invalidDifficultyResolution,
          });
        const { provider, model, thinking } = resolveYamlRoute(
          live ? live.models() : models,
          role,
          difficulty,
          parentThinking,
          catalogue,
          getSupportedThinkingLevels,
        );
        return { provider, model, thinking, fields: { difficulty } };
      } catch (error) {
        throw publicRouteError(error);
      }
    },
  };
}
