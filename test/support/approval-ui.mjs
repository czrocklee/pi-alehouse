import { APPROVAL_UI_EVENT } from "../../src/shared/ui-prompt-observer.mjs";

/** The parent session a supervision fixture attaches its panels to. */
export const PARENT_SESSION = "parent-session";
export const parentSession = Object.freeze({ getSessionId: () => PARENT_SESSION });

/** An integration's `pi-alehouse:shared:approval-ui:v1` span for a dialog on that session. */
export const showApproval = (bus, requestId, sessionId = PARENT_SESSION) =>
  bus.emit(APPROVAL_UI_EVENT, { sessionId, requestId, phase: "open" });
export const closeApproval = (bus, requestId, sessionId = PARENT_SESSION) =>
  bus.emit(APPROVAL_UI_EVENT, { sessionId, requestId, phase: "close" });
