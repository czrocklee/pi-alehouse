/** Parent's assessment of the initial assignment, not a per-Run resource knob. */
export type Difficulty = 1 | 2 | 3 | 4 | 5;
export const validDifficulty = (value: unknown): value is Difficulty =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 5;
export const invalidDifficultyResolution = "Use an integer from 1 to 5 for reasoning_difficulty.";
