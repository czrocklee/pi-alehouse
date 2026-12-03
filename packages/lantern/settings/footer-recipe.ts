import { types } from "node:util";
import { APPROVAL_INDICATOR, HEALTH_INDICATOR } from "../../../src/shared/overlay-protocol.mjs";

/** Named footer parts; the editor schema must agree. */
export const FOOTER_PARTS = [
  "location",
  "model",
  "context",
  "cost",
  "otherStatuses",
  "approval",
  "health",
] as const;

export type FooterPart = (typeof FOOTER_PARTS)[number] | `status:${string}`;
export type FooterRecipe = {
  readonly left: readonly FooterPart[];
  readonly right: readonly FooterPart[];
};

const parts = new Set<string>(FOOTER_PARTS);
/** Status keys only their named parts may place. */
export const RESERVED_FOOTER_STATUSES = [HEALTH_INDICATOR, APPROVAL_INDICATOR] as const;
const reservedStatuses = new Set<string>(RESERVED_FOOTER_STATUSES);
const RECIPE_HINT =
  'Use false or an object with "left" and "right" arrays, with at least one nonempty side and no unknown or repeated parts.';

/** A `status:` part with an invalid or reserved key. Its message is fixed and
 * never quotes the key. */
export class FooterStatusError extends Error {
  constructor() {
    super(
      "Use status:<key> with a non-reserved key of 1-128 UTF-16 code units and no whitespace or control characters.",
    );
  }
}

function isFooterPart(value: unknown): value is FooterPart {
  if (typeof value !== "string") return false;
  if (parts.has(value)) return true;
  if (!value.startsWith("status:")) return false;
  const key = value.slice("status:".length);
  if (
    !key ||
    key.length > 128 ||
    /[\p{White_Space}\p{Cc}\p{Cf}]/u.test(key) ||
    reservedStatuses.has(key)
  )
    throw new FooterStatusError();
  return true;
}

// Read decoded data only; inherited properties and accessors are not parts.
function ownData(value: object, key: PropertyKey): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor?.enumerable && Object.hasOwn(descriptor, "value")
    ? descriptor.value
    : undefined;
}

function isDataArray(value: unknown): value is readonly unknown[] {
  return !types.isProxy(value) && Array.isArray(value);
}

/** Validate the decoded footer setting, independent of its enclosing document. */
export function parseFooterSetting(value: unknown): false | FooterRecipe {
  if (value === false) return false;
  if (
    !value ||
    typeof value !== "object" ||
    types.isProxy(value) ||
    Array.isArray(value) ||
    Reflect.ownKeys(value).length !== 2
  )
    throw new Error(RECIPE_HINT);

  const left = ownData(value, "left");
  const right = ownData(value, "right");
  if (!isDataArray(left) || !isDataArray(right)) throw new Error(RECIPE_HINT);

  const seen = new Set<FooterPart>();
  const parseSide = (side: readonly unknown[]): FooterPart[] => {
    const result: FooterPart[] = [];
    for (let index = 0; index < side.length; index++) {
      const part = ownData(side, index);
      if (!isFooterPart(part) || seen.has(part)) throw new Error(RECIPE_HINT);
      seen.add(part);
      result.push(part);
    }
    return result;
  };
  const recipe = { left: parseSide(left), right: parseSide(right) };
  if (seen.size === 0) throw new Error(RECIPE_HINT);
  return recipe;
}
