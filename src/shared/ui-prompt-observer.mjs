import { types } from "node:util";

/** Pi 1.10.0 can submit input before repainting the editor. Never force a
 * first frame or wait for an asynchronous display hook to take the keyboard.
 * @param {object} tui */
export function refreshPanelFrame(tui) {
  const host = /** @type {{ getScreenLines?(): string[], renderNow(): unknown }} */ (tui);
  if (!host.getScreenLines?.().length) return false;
  const result = host.renderNow();
  if (types.isPromise(result)) void Promise.prototype.then.call(result, undefined, () => {});
  return true;
}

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

const LEDGER_SESSIONS = 64;
export const MAX_OPEN_APPROVALS = 128;

/** Subscribe at plugin load. A view binding later needs both the pending IDs
 * and any loss of tracking: after overflow even the last matching close
 * cannot prove there's no other dialog waiting.
 * @param {ApprovalBus} bus */
export function approvalLedger(bus) {
  /** @type {Map<string, { ids: Set<string>, saturated: boolean }>} */
  const sessions = new Map();
  const dispose = observeApprovalSpans(bus, (id, phase, request) => {
    let open = sessions.get(id);
    if (phase === "close") {
      if (open?.ids.delete(request) && !open.ids.size && !open.saturated) sessions.delete(id);
      return;
    }
    if (!open) {
      // Bound pre-bind history; bound views track their own session independently.
      if (sessions.size >= LEDGER_SESSIONS)
        sessions.delete(/** @type {string} */ (sessions.keys().next().value));
      open = { ids: new Set(), saturated: false };
      sessions.set(id, open);
    }
    if (open.ids.size < MAX_OPEN_APPROVALS) open.ids.add(request);
    else if (!open.ids.has(request)) open.saturated = true;
  });
  return {
    /** @param {string | undefined} sessionId */
    snapshot(sessionId) {
      const open = sessionId === undefined ? undefined : sessions.get(sessionId);
      return { ids: [...(open?.ids ?? [])], saturated: open?.saturated ?? false };
    },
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
