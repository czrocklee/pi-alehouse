import { TASK_LIMITS, terminal, type RunView } from "./contracts.ts";
import { OrchestrationError } from "./ports.ts";

export const INBOX_LIMIT = 8;
export const INBOX_CHARS = 32768;
export type InputKind = "send" | "steer" | "soft_budget";

export function validateMessage(message: string): void {
  if (typeof message !== "string" || !message.trim() || message.length > TASK_LIMITS.message)
    throw new OrchestrationError("INVALID_MESSAGE");
}

interface SendTarget {
  readonly record: Readonly<
    Pick<RunView, "run_id" | "agent_id" | "status" | "phase" | "stop_reason" | "execution_exited">
  >;
  readonly quarantine?: string;
  readonly question?: string;
}

/** Decide how a fresh message could reach its original Run, not whether
 * delivery succeeded. Only the Owner probes the live port or commits input. */
export function sendPath(
  agent: { readonly current?: string; readonly inbox: readonly string[] },
  target: SendTarget,
  message: string,
): "join" | "steer" | "closed" {
  const { run_id, agent_id, status, stop_reason, execution_exited } = target.record;
  if (agent.current !== run_id || terminal(status)) return "closed";
  if (target.quarantine)
    throw new OrchestrationError("AGENT_UNAVAILABLE", { agent_id, reason: "releasing" });
  // A fresh send cannot answer a question, even before the Run settles.
  if (target.question !== undefined || stop_reason || execution_exited) return "closed";
  if (target.record.phase === "executing") return status === "running" ? "steer" : "closed";
  if (
    agent.inbox.length >= INBOX_LIMIT ||
    agent.inbox.reduce((sum, text) => sum + text.length, message.length) > INBOX_CHARS
  )
    throw new OrchestrationError("UPDATE_LIMIT", {
      agent_id,
      resolution: "Wait for this task to start, then send one combined message.",
    });
  return "join";
}

/** A failed readiness probe can itself have closed the session. */
export function inputRefusal(
  kind: InputKind,
  agent_id: string,
  sessionInputClosed: boolean | undefined,
): OrchestrationError {
  if (kind !== "send") return new OrchestrationError("RUN_INPUT_CLOSED");
  if (sessionInputClosed)
    return new OrchestrationError("AGENT_UNAVAILABLE", { agent_id, reason: "releasing" });
  return new OrchestrationError("RUN_INPUT_NOT_READY", {
    agent_id,
    resolution: "The task is starting; retry shortly.",
  });
}
