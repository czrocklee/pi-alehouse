import { formatTokenCount } from "./token-format.mjs";

/** On a complete observation, zero and positive values are both known.
 * With a missing part, only a positive subtotal tells us anything.
 * @param {unknown} value
 * @param {boolean} [partial]
 * @returns {boolean}
 */
export function hasUsageValue(value, partial = false) {
  return (
    typeof value === "number" && Number.isFinite(value) && (value > 0 || (value === 0 && !partial))
  );
}

/** Compact counts can round up. Mark the missing part instead of claiming
 * the rounded figure itself is a floor.
 * @param {number | null | undefined} value
 * @param {boolean} [partial]
 * @param {"compact" | "detailed"} [precision]
 */
export function formatUsageTokens(value, partial = false, precision = "compact") {
  if (!hasUsageValue(value, partial)) return "?";
  const count = formatTokenCount(value, { precision });
  if (!partial) return count;
  return count === "0" ? "?" : `${count}+?`;
}

/** @typedef {{ input: number, cacheRead: number, cacheWrite: number,
 * promptPartial?: boolean, cacheReadPartial?: boolean }} PromptUsage */

/** Normalized amounts include the known part even if one component is missing.
 * @param {PromptUsage} usage */
const promptTokens = (usage) => usage.input + usage.cacheRead + usage.cacheWrite;

/** @param {PromptUsage} usage */
export function formatPrompt(usage) {
  return formatUsageTokens(promptTokens(usage), usage.promptPartial || usage.cacheReadPartial);
}

/** A rate needs both a complete numerator and a complete, nonempty prompt.
 * @param {PromptUsage} usage */
export function cacheHitRate(usage) {
  if (usage.cacheReadPartial || usage.promptPartial) return null;
  const prompt = promptTokens(usage);
  return Number.isFinite(prompt) && prompt > 0 ? (usage.cacheRead / prompt) * 100 : null;
}

/** Treat the shortest decimal spelling as the observation. Scaling a binary
 * float directly can lose a unit when flooring (e.g. 1.005 × 1000).
 * @param {number} value */
function decimal(value) {
  if (!hasUsageValue(value)) throw new RangeError("Invalid observed cost");
  const [mantissa = "0", exponent = "0"] = value.toExponential().split("e");
  const [whole = "0", fraction = ""] = mantissa.split(".");
  return { coefficient: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
}

/** Round known prices to the nearest unit, but floor partial prices.
 * A positive observation below display resolution isn't a free call.
 * @param {number} cost
 * @param {boolean} partial
 * @param {2 | 3} digits
 * @param {boolean} [currency]
 */
export function formatPrice(cost, partial, digits, currency = true) {
  if (cost === 0 && partial) return "?";
  const term = decimal(cost);
  const scale = Math.max(digits, term.scale);
  const total = term.coefficient * 10n ** BigInt(scale - term.scale);
  const unit = 10n ** BigInt(scale - digits);
  const rounded = (partial ? total : total + unit / 2n) / unit;
  const symbol = currency ? "$" : "";
  if (!partial && rounded === 0n && total > 0n)
    return `<${symbol}${digits === 2 ? "0.01" : "0.001"}`;
  // A tiny subtotal is positive, but the unreported part has no upper bound.
  const mark = partial ? (rounded === 0n ? ">" : "≥") : "";
  const base = 10n ** BigInt(digits);
  return `${mark}${symbol}${rounded / base}.${String(rounded % base).padStart(digits, "0")}`;
}
