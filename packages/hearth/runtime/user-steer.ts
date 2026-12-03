import type { OwnerController } from "../core/owner-controller.ts";
import { OrchestrationError } from "../core/ports.ts";
import { userSteerLead } from "../presentation/user-steer-text.ts";

export { USER_STEER_MAX_UNITS, userSteerLead } from "../presentation/user-steer-text.ts";

/** Host input adapter, not a lifecycle owner. Admission commits in core and is
 * not delivery. Unlike a user Stop, nothing is published to the parent session:
 * the Run only carries the bounded `user_steered` marker. */
export function requestUserSteer(
  owner: Pick<OwnerController, "steer">,
  run_id: string,
  text: string,
): { accepted: true } {
  if (typeof text !== "string" || !text.trim()) throw new OrchestrationError("INVALID_MESSAGE");
  owner.steer(run_id, `${userSteerLead}\n\n${text.trim()}`, { source: "user" });
  return { accepted: true };
}
