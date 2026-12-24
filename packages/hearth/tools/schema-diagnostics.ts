import type { TObject } from "typebox";
import { Errors } from "typebox/value";
import { QUESTION_ID_PATTERN } from "../core/model-tools.ts";
import { OrchestrationError } from "../core/ports.ts";

// Parent schemas are closed and static. Turn pinned TypeBox errors into bounded
// model-facing guidance without echoing values or unknown property names.
type SchemaNode = Record<string, unknown>;
type ValidationError = ReturnType<typeof Errors>[number];
type Resolved = { node: SchemaNode; key?: string; segments: readonly string[] };
type Details = { key?: string; allowed?: string[]; resolution: string };
type BoundError = Extract<
  ValidationError,
  { keyword: "minItems" | "maxItems" | "minLength" | "maxLength" | "minimum" | "maximum" }
>;

const hasControl = (text: string) =>
  [...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
const KEY_LIMIT = 128;
const SAFE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const INDEX = /^(?:0|[1-9][0-9]?)$/;
const GENERIC =
  "The arguments do not match this tool's schema; check the required fields, their types and bounds.";
const TYPES: Readonly<Record<string, string>> = {
  object: "a JSON object",
  array: "an array",
  string: "a string",
  number: "a number",
  integer: "an integer",
  boolean: "a boolean",
  null: "null",
};

const asNode = (value: unknown): SchemaNode | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as SchemaNode) : undefined;
const properties = (node: SchemaNode) => asNode(node.properties);
const safeName = (name: string) =>
  SAFE.test(name) && name !== "constructor" && name !== "prototype";

function allowedOf(values: readonly unknown[], identifiers = false) {
  const allowed: string[] = [];
  for (const value of values) {
    if (typeof value !== "string" || !value || hasControl(value)) continue;
    if (identifiers && !safeName(value)) continue;
    allowed.push(value.slice(0, 128));
    if (allowed.length === 32) break;
  }
  return allowed.length ? { allowed } : {};
}

function resolve(root: SchemaNode, error: ValidationError): Resolved | undefined {
  // A known field path loses only its leading slash when converted to dotted notation.
  if (error.instancePath.length > KEY_LIMIT + 1) return undefined;
  const segments = error.instancePath === "" ? [] : error.instancePath.slice(1).split("/");
  let node = root;
  let schemaPath = "#";
  for (const segment of segments) {
    const props = properties(node);
    if (props && safeName(segment) && Object.hasOwn(props, segment)) {
      const child = asNode(props[segment]);
      if (!child) return undefined;
      node = child;
      schemaPath += `/properties/${segment}`;
      continue;
    }
    const child = asNode(node.items);
    if (child && INDEX.test(segment)) {
      node = child;
      schemaPath += "/items";
      continue;
    }
    return undefined;
  }
  if (schemaPath !== error.schemaPath) return undefined;
  return { node, key: segments.join(".") || undefined, segments };
}

function actualSize(raw: unknown, segments: readonly string[]): number | undefined {
  try {
    let value: unknown = raw;
    for (const segment of segments) {
      if (!value || typeof value !== "object") return undefined;
      const descriptor = Object.getOwnPropertyDescriptor(value, segment);
      if (!descriptor || !("value" in descriptor)) return undefined;
      value = descriptor.value;
    }
    if (Array.isArray(value)) return value.length;
    if (typeof value === "string") return value.length;
  } catch {
    // A hostile object/proxy cannot make diagnostics throw.
  }
  return undefined;
}

const failure = (details: Details) => new OrchestrationError("INVALID_PARAMETERS", details);
function fallback(root: SchemaNode): OrchestrationError {
  return failure({ ...allowedOf(Object.keys(properties(root) ?? {}), true), resolution: GENERIC });
}

function arrayLimitFailure(
  key: string,
  keyword: "minItems" | "maxItems",
  limit: string,
  count?: number,
): OrchestrationError {
  const direction = keyword === "minItems" ? "at least" : "at most";
  const suffix = count === undefined ? "." : `; it has ${count}.`;
  return failure({
    key,
    resolution: `${key} must contain ${direction} ${limit} ${limit === "1" ? "item" : "items"}${suffix}`,
  });
}

/** Failed arguments only: diagnose declared array bounds before TypeBox builds
 * item/duplicate errors. Walk known object fields, never the array elements.
 * This is not a validator or a general CPU bound for arbitrary schemas. */
function arrayBounds(node: SchemaNode, value: unknown, key = ""): OrchestrationError | undefined {
  if (node.type === "array" && Array.isArray(value)) {
    for (const keyword of ["maxItems", "minItems"] as const) {
      const limit = node[keyword];
      if (
        typeof limit !== "number" ||
        !Number.isSafeInteger(limit) ||
        limit < 0 ||
        !(keyword === "maxItems" ? value.length > limit : value.length < limit)
      )
        continue;
      if (key && key.length <= KEY_LIMIT)
        return arrayLimitFailure(key, keyword, String(limit), value.length);
    }
    return undefined;
  }
  if (node.type !== "object" || !value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  for (const [name, child] of Object.entries(properties(node) ?? {})) {
    if (!safeName(name)) continue;
    const schema = asNode(child);
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (!schema || !descriptor || !("value" in descriptor)) continue;
    const result = arrayBounds(schema, descriptor.value, key ? `${key}.${name}` : name);
    if (result) return result;
  }
  return undefined;
}

function bound(
  key: string,
  raw: unknown,
  segments: readonly string[],
  error: BoundError,
): OrchestrationError | undefined {
  const limit =
    typeof error.params.limit === "number" && Number.isFinite(error.params.limit)
      ? String(error.params.limit)
      : undefined;
  if (limit === undefined) return undefined;
  const count = actualSize(raw, segments);
  const suffix = count === undefined ? "." : `; it has ${count}.`;
  const unit = limit === "1" ? "character" : "characters";
  switch (error.keyword) {
    case "minItems":
    case "maxItems":
      return arrayLimitFailure(key, error.keyword, limit, count);
    case "minLength":
      // TypeBox's approximate grapheme count is not JavaScript .length. In
      // particular, an invalid token can have 34 UTF-16 units and still fail.
      return failure({
        key,
        resolution: `${key} does not meet the schema's minimum string-length requirement of ${limit}.`,
      });
    case "maxLength":
      return failure({
        key,
        resolution: `${key} must be a string of at most ${limit} ${unit}${suffix}`,
      });
    case "minimum":
      return failure({ key, resolution: `${key} must be at least ${limit}.` });
    case "maximum":
      return failure({ key, resolution: `${key} must be at most ${limit}.` });
  }
}

function explain(
  root: SchemaNode,
  raw: unknown,
  error: ValidationError,
): OrchestrationError | undefined {
  const resolved = resolve(root, error);
  if (!resolved) return undefined;
  const { key, node, segments } = resolved;
  // Only object diagnostics can name the root. Never echo an undeclared property.
  if (error.keyword === "required" || error.keyword === "additionalProperties") {
    const props = properties(node);
    if (!props) return undefined;
    if (error.keyword === "required") {
      const field = error.params.requiredProperties.find(
        (name) => safeName(name) && Object.hasOwn(props, name),
      );
      if (!field) return undefined;
      const missing = key ? `${key}.${field}` : field;
      if (missing.length > KEY_LIMIT || hasControl(missing)) return undefined;
      return failure({
        key: missing,
        ...allowedOf(Object.keys(props), true),
        resolution: `${missing} is required.`,
      });
    }
    return failure({
      ...(key ? { key } : {}),
      ...allowedOf(Object.keys(props), true),
      resolution: key
        ? `${key} contains an undeclared field; use only its declared properties.`
        : "The arguments contain an undeclared field; use only the documented parameters.",
    });
  }
  if (!key) return undefined;
  if (
    (error.keyword === "pattern" ||
      error.keyword === "minLength" ||
      error.keyword === "maxLength") &&
    node.pattern === QUESTION_ID_PATTERN
  )
    return failure({
      key,
      resolution: `${key} must be the exact pending question_id token copied from agent_wait or agent_read (q_ followed by 32 lowercase hex digits).`,
    });
  switch (error.keyword) {
    case "type": {
      const phrase = typeof error.params.type === "string" ? TYPES[error.params.type] : undefined;
      return failure({
        key,
        resolution: phrase ? `${key} must be ${phrase}.` : `${key} has the wrong type.`,
      });
    }
    case "enum":
      return failure({
        key,
        ...allowedOf(error.params.allowedValues),
        resolution: `${key} must be one of the allowed values.`,
      });
    case "minItems":
    case "maxItems":
    case "minLength":
    case "maxLength":
    case "minimum":
    case "maximum":
      return bound(key, raw, segments, error);
    case "uniqueItems":
      return failure({ key, resolution: `${key} must not contain duplicate entries.` });
    case "pattern":
      return failure({ key, resolution: `${key} does not match the required format.` });
    default:
      return undefined;
  }
}

/** Explain a failed `Check(schema, raw)` with bounded model-facing guidance.
 * Callers keep their valid-path Check and specialized raw checks; this helper
 * runs only after that Check has failed. */
export function parentSchemaFailure(schema: TObject, raw: unknown): OrchestrationError {
  const root = schema as unknown as SchemaNode;
  let errors: ValidationError[];
  try {
    const arrayFailure = arrayBounds(root, raw);
    if (arrayFailure) return arrayFailure;
    errors = Errors(schema, raw);
  } catch {
    return fallback(root);
  }
  for (const error of errors) {
    // Unmapped errors (including TypeBox's false-subschema companion for extra
    // fields) yield to a later safely interpretable error.
    const result = explain(root, raw, error);
    if (result) return result;
  }
  return fallback(root);
}
