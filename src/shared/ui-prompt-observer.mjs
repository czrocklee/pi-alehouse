import { types } from "node:util";

// Any integration may report the lifetime of a visible approval dialog here.
// This channel carries no policy, decision, proposed action or approval token.
export const APPROVAL_UI_EVENT = "pi-alehouse:shared:approval-ui:v1";

/** @typedef {{on: (channel: string, listener: (value: unknown) => void) => () => void}} ApprovalBus */

/** Every well-formed approval span, with the session that shows it.
 * @param {ApprovalBus} bus
 * @param {(sessionId: string, phase: "open" | "close", requestId: string) => void} notify */
function observeApprovalSpans(bus, notify) {
  let live = true;
  const off = bus.on(APPROVAL_UI_EVENT, (event) => {
    if (!live || !event || typeof event !== "object" || types.isProxy(event)) return;
    const id = Object.getOwnPropertyDescriptor(event, "sessionId")?.value;
    const request = Object.getOwnPropertyDescriptor(event, "requestId")?.value;
    const phase = Object.getOwnPropertyDescriptor(event, "phase")?.value;
    if (
      typeof id !== "string" ||
      !id ||
      typeof request !== "string" ||
      !request ||
      request.length > 256 ||
      (phase !== "open" && phase !== "close")
    )
      return;
    try {
      notify(id, phase, request);
    } catch {
      // A retired session or failed view is not a decision about the tool.
    }
  });
  return () => {
    if (!live) return;
    live = false;
    off();
  };
}

/** @param {ApprovalBus} bus
 * @param {() => string | undefined} currentSessionId
 * @param {(phase: "open" | "close", requestId: string) => void} notify */
export function observeApprovalUi(bus, currentSessionId, notify) {
  return observeApprovalSpans(bus, (id, phase, request) => {
    if (id === currentSessionId()) notify(phase, request);
  });
}

/** At most this many sessions, and dialogs per session, are remembered. */
const LEDGER_SESSIONS = 64;
const LEDGER_DIALOGS = 128;

/** The approval dialogs open on each session, from the moment this is
 * created. Create it when the plugin loads: a view that binds to its session
 * later still learns of a dialog that opened first. Only a close for a dialog
 * seen opening ends it.
 * @param {ApprovalBus} bus */
export function approvalLedger(bus) {
  /** @type {Map<string, Set<string>>} */
  const sessions = new Map();
  const dispose = observeApprovalSpans(bus, (id, phase, request) => {
    let open = sessions.get(id);
    if (phase === "close") {
      if (open?.delete(request) && !open.size) sessions.delete(id);
      return;
    }
    if (!open) {
      // The oldest session goes first; its dialogs have long been answered or abandoned.
      if (sessions.size >= LEDGER_SESSIONS)
        sessions.delete(/** @type {string} */ (sessions.keys().next().value));
      sessions.set(id, (open = new Set()));
    }
    if (open.size < LEDGER_DIALOGS) open.add(request);
  });
  return {
    /** The dialogs open on `sessionId` now, by request ID.
     * @param {string | undefined} sessionId @returns {string[]} */
    open: (sessionId) => (sessionId === undefined ? [] : [...(sessions.get(sessionId) ?? [])]),
    dispose,
  };
}

/** Observe one runner's SDK prompt notifications, not permission requests.
 * Bind at factory registration before the runner can show UI. Pi awaits earlier
 * handlers in each dispatch, so this observer can see an end first. With no
 * span ID or live UI query, retain that negative balance until delivery catches
 * up; it is not a hold. Attaching a view never resets the balance.
 * @param {{on?: (event: "ui_prompt_start" | "ui_prompt_end", handler: () => void) => (() => void) | undefined}} source
 */
export function observeSdkPrompts(source) {
  let balance = 0;
  let live = true;
  /** @type {Array<(() => void) | undefined>} */
  const off = [];
  /** @type {Set<(held: boolean) => void>} */
  const listeners = new Set();
  /** @param {1 | -1} delta */
  const observe = (delta) => {
    if (!live) return;
    const wasHeld = balance > 0;
    balance += delta;
    const held = balance > 0;
    if (wasHeld !== held) {
      for (const listener of [...listeners]) {
        if (listeners.has(listener)) listener(held);
      }
    }
  };
  const dispose = () => {
    if (!live) return;
    // An in-flight Pi dispatch can retain a callback after unsubscription.
    live = false;
    listeners.clear();
    for (const unsubscribe of off.splice(0)) {
      try {
        unsubscribe?.();
      } catch {
        // One failed unsubscription must not strand the other registration.
      }
    }
  };
  try {
    off.push(source.on?.("ui_prompt_start", () => observe(1)));
    off.push(source.on?.("ui_prompt_end", () => observe(-1)));
  } catch (error) {
    dispose();
    throw error;
  }
  return {
    get held() {
      return live && balance > 0;
    },
    /** @param {(held: boolean) => void} listener */
    subscribe(listener) {
      if (live) listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose,
  };
}
