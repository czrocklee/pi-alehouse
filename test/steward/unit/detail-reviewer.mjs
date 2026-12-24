import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { fsCache: false });
export const { addToLedger } = await jiti.import("../../../packages/hearth/core/usage-ledger.ts");

export const usageFor = (
  input,
  output,
  cache_read,
  cache_write,
  cost,
  model = "anthropic/claude-opus-5",
) => addToLedger(undefined, { input, output, cache_read, cache_write, cost }, model);

export const live = (overrides) => ({ active_tools: [], tool_uses: 12, preview: "", ...overrides });

export const reviewerSpec = (overrides) => ({
  provider: "anthropic",
  model: "claude-opus-5",
  thinking: "medium",
  difficulty: 3,
  cwd: "/workspace/project",
  context_mode: "none",
  ...overrides,
});

const reviewer = () => ({
  owner_id: "o",
  generation: "g",
  agent_id: "a-19b7",
  run_id: "r-8f3a",
  name: "reviewer",
  status: "running",
  phase: "executing",
  execution_exited: false,
  finalization_pending: false,
  owner_blocked: false,
  pending_updates: 0,
  elapsed_ms: 93_000,
  turn_elapsed_ms: 1_100,
  turns: 3,
  max_turns: 256,
  cleanup_errors: [],
  discarded_inputs: [],
});

export const scoutView = (overrides) => ({
  ...reviewer(),
  description: "Review the lifecycle contract of controller.ts",
  spec: reviewerSpec({ role: "scout", difficulty: 5 }),
  resumable: true,
  execution_elapsed_ms: 93_000,
  usage: usageFor(61_200, 3_100, 19_900, 0, null),
  ...overrides,
});

export const metricsView = (spec, overrides) => ({
  ...reviewer(),
  task: 4,
  description: "Review the lifecycle contract",
  spec,
  resident: true,
  resumable: false,
  runtime: { activity: "generating", context: { tokens: 59_000, context_window: 500_000 } },
  usage: usageFor(20_000, 5_000, 60_000, 0, 1.234),
  ...overrides,
});
