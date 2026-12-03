import type { Scope } from "./document.ts";

export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "<<",
]);

// Field names and reasons are supplied by the schema, never by the document.
export function invalid(scope: Scope, field: string, reason: string): never {
  throw new Error(`${scope} settings: ${field}: ${reason}`);
}

// Consumers receive only JSON-compatible data from a checked YAML envelope.
export function mapping(scope: Scope, field: string, value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    invalid(scope, field, "expected a mapping");
  return value as Record<string, unknown>;
}

export function closed(scope: Scope, field: string, value: unknown, allowed: readonly string[]) {
  const record = mapping(scope, field, value);
  if (Object.keys(record).some((key) => !allowed.includes(key)))
    invalid(scope, field, "unknown field");
  return record;
}
