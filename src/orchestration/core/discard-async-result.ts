import { isPromise } from "node:util/types";

const ignore = () => undefined;

/** Detect a genuine Promise across realms and attach best-effort rejection cleanup.
 * Neither operation reads the value's `then` or adopts an arbitrary thenable.
 * Discard fulfillment too, so there is no value to forward to the derived Promise.
 */
export function discardNativePromise(value: unknown): boolean {
  if (!isPromise(value)) return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- both handlers return undefined; the intrinsic bypasses a shadowed then
    void Promise.prototype.then.call(value, ignore, ignore);
  } catch {
    /* A handler could not be attached; the value still counts as a Promise. */
  }
  return true;
}
