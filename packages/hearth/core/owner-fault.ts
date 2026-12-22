import { OrchestrationError } from "./ports.ts";

type OwnerFault =
  | { code: "OWNER_CLOSED" | "OWNER_CLEANUP_UNCERTAIN" }
  | { code: "OWNER_INTERNAL_ERROR" | "OWNER_PARENT_UNAVAILABLE"; error: string };

/** Read only the Owner's latched facts. Closing prevents new work, but is
 * not a fault to publish or a reason to fail queued work during shutdown. */
export function classifyOwnerFault(state: {
  closed: boolean;
  cleanupUncertain: boolean;
  internalError?: string;
  parentError?: string;
}): OwnerFault | undefined {
  if (state.closed) return { code: "OWNER_CLOSED" };
  if (state.cleanupUncertain) return { code: "OWNER_CLEANUP_UNCERTAIN" };
  if (state.internalError !== undefined)
    return { code: "OWNER_INTERNAL_ERROR", error: state.internalError };
  if (state.parentError !== undefined)
    return { code: "OWNER_PARENT_UNAVAILABLE", error: state.parentError };
  return undefined;
}

/** Only command errors carry diagnostics. Publication uses the stable code. */
export function ownerFaultError(fault: OwnerFault): OrchestrationError {
  switch (fault.code) {
    case "OWNER_CLOSED":
      return new OrchestrationError(fault.code, {
        resolution: "The Owner is closing or closed. Confirm closure before opening a new Owner.",
      });
    case "OWNER_CLEANUP_UNCERTAIN":
      return new OrchestrationError(fault.code, {
        resolution: "Cleanup is unconfirmed. Tell the user; there is no retry or force release.",
      });
    case "OWNER_INTERNAL_ERROR":
      return new OrchestrationError(fault.code, {
        error: fault.error,
        resolution:
          "Agent delegation stopped after an internal fault. Tell the user; do not retry.",
      });
    case "OWNER_PARENT_UNAVAILABLE":
      return new OrchestrationError(fault.code, {
        error: fault.error,
        resolution: "The session history writer is unavailable. Tell the user; do not retry.",
      });
  }
}
