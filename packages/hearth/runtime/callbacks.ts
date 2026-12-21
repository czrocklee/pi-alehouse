import { discardNativePromise } from "../core/discard-async-result.ts";
import { OrchestrationError } from "../core/ports.ts";

/** Only a synchronous result can supply an observer or a removal hook. */
export function observe<T>(hook: () => T | Promise<unknown>): T | undefined {
  try {
    const result = hook();
    if (result !== undefined && !discardNativePromise(result)) return result;
  } catch {
    // A broken observer only loses its view.
  }
  return undefined;
}

/** Host assertions must complete synchronously and return no value. */
export function checkSync(result: unknown, operation: string): void {
  if (result === undefined) return;
  discardNativePromise(result);
  throw new Error(`${operation} must return synchronous undefined`);
}

export function requireDecision(
  result: unknown,
  code: "INVALID_ROUTER" | "INVALID_POLICY",
): boolean {
  if (typeof result === "boolean") return result;
  discardNativePromise(result);
  throw new OrchestrationError(code);
}

export function requireGuideline(result: unknown): string | undefined {
  if (result === undefined || typeof result === "string") return result;
  discardNativePromise(result);
  throw new OrchestrationError("INVALID_POLICY");
}

export function assertUnsubscribe(result: unknown, message: string): asserts result is () => void {
  if (typeof result === "function") return;
  discardNativePromise(result);
  throw new Error(message);
}
