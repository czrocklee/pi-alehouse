import { isPromise } from "node:util/types";

const ignore = () => undefined;

/** For ports that allow either a synchronous record or a Promise, project the
 * record before handing it to Promise resolution. Its own `then` is not code
 * the port contract asked us to run. */
export async function projectPortResult<T, R>(
  result: T | Promise<T>,
  project: (value: T) => R,
): Promise<R> {
  return project(isPromise(result) ? await result : result);
}

/** Detect a genuine Promise across realms and attach best-effort rejection cleanup.
 * Neither operation reads the value's `then` or adopts an arbitrary thenable.
 * Discard fulfillment too, so there is no value to forward to the derived Promise.
 */
export function discardNativePromise(value: unknown): value is Promise<unknown> {
  if (!isPromise(value)) return false;
  try {
    // eslint-disable-next-line @typescript-eslint/no-floating-promises -- both handlers return undefined; the intrinsic bypasses a shadowed then
    void Promise.prototype.then.call(value, ignore, ignore);
  } catch {
    /* A handler could not be attached; the value still counts as a Promise. */
  }
  return true;
}
