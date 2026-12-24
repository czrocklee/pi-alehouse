/** @typedef {{costPartial?: true, promptPartial?: true, cacheReadPartial?: true,
 * outputPartial?: true}} UsageWarnings */

/** Missing cache reads affect both the cached share and the full prompt.
 * @param {readonly string[]} partial */
export function usageWarnings(partial) {
  const warnings = /** @type {UsageWarnings} */ ({});
  if (partial.includes("cost")) warnings.costPartial = true;
  if (partial.includes("output")) warnings.outputPartial = true;
  if (partial.includes("cache_read")) warnings.cacheReadPartial = true;
  if (warnings.cacheReadPartial || partial.includes("input") || partial.includes("cache_write"))
    warnings.promptPartial = true;
  return warnings;
}

/** @typedef {{ input: number, cacheRead: number, cacheWrite: number,
 * promptPartial?: boolean, cacheReadPartial?: boolean }} PromptUsage */

/** Everything a request sent, cached or not. Amounts include the known part
 * even if one component is missing.
 * @param {PromptUsage} usage */
export function promptUsage(usage) {
  return {
    tokens: usage.input + usage.cacheRead + usage.cacheWrite,
    partial: usage.promptPartial === true || usage.cacheReadPartial === true,
  };
}

/** The cached share of a prompt, from 0 to 100. It needs both a complete
 * numerator and a complete, nonempty prompt.
 * @param {PromptUsage} usage */
export function cacheHitRate(usage) {
  const { tokens, partial } = promptUsage(usage);
  return !partial && Number.isFinite(tokens) && tokens > 0
    ? (usage.cacheRead / tokens) * 100
    : null;
}
