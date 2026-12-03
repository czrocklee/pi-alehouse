import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { HearthStopResult } from "../../hearth/index.ts";

export const userStopMessage = "pi-alehouse:steward:user-stop:v1";

/** Host input adapter, not a lifecycle owner. `stopRun` is the session's user
 * Stop, which commits in core; optional parent-message failure cannot change
 * the command's accepted result. The SDK owns asynchronous message failures:
 * queuing is not model receipt. */
export function requestUserStop(
  stopRun: (run_id: string) => HearthStopResult,
  pi: Pick<ExtensionAPI, "sendMessage">,
  run_id: string,
) {
  const stopped = stopRun(run_id);
  const result = { result: stopped.result, already_stopping: stopped.already_stopping };
  if (stopped.result !== "stop_requested" || stopped.already_stopping) return result;
  const view = stopped.snapshot;
  try {
    pi.sendMessage(
      {
        customType: userStopMessage,
        display: true,
        content:
          `The user asked to stop ${JSON.stringify({ agent: view.name, task: view.task })} (cooperative stop). ` +
          "Do not automatically resume or redelegate this task; ask the user before restarting it. " +
          "This is a stop request, not confirmed execution exit; inspect the task state for confirmation.",
        details: {
          agent: view.name,
          task: view.task,
          run_id: view.run_id,
          stop_source: "user",
        },
      },
      { triggerTurn: false },
    );
  } catch {
    return {
      ...result,
      warnings: ["The stop request was accepted, but its parent-model notice could not be queued."],
    };
  }
  return result;
}
