import { isPromise } from "node:util/types";

const ignore = () => undefined;

/** A void display hook may return a Promise. Never await it or call a foreign `then`. */
export function discardDisplayResult(result: unknown): void {
  if (result === undefined || !isPromise(result)) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- both handlers discard the result
    void Promise.prototype.then.call(result, ignore, ignore);
  } catch {
    // An unusable Promise constructor does not mean the display hook failed.
  }
}

/** Keep independent views working when one fails. */
export function observeDisplay(...hooks: Array<() => unknown>): void {
  for (const hook of hooks) {
    try {
      discardDisplayResult(hook());
    } catch {
      // Only this view is lost.
    }
  }
}
