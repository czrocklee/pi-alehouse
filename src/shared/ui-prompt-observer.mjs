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
