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

/** Divide last so that 57 out of 100 stays exactly 57%. Exact threshold
 * comparisons require safe integer counts, including the accumulated total.
 * @param {number} part @param {number} total */
export function usagePercent(part, total) {
  if (part === total) return 100;
  const scaled = part * 100;
  if (Number.isSafeInteger(scaled)) return scaled / total;
  // A large integer count can lose a token on either side of a threshold
  // under either order of operations. Split off the whole percent exactly.
  if (Number.isSafeInteger(part) && Number.isSafeInteger(total)) {
    const numerator = BigInt(part) * 100n;
    const denominator = BigInt(total);
    const whole = Number(numerator / denominator);
    const percent = whole + Number(numerator % denominator) / total;
    if (Math.floor(percent) === whole) return percent;

    // The fraction rounded up to the next integer. All thresholds are integers,
    // so use the adjacent lower double to preserve the exact band. Positive
    // doubles are ordered by their unsigned bit patterns.
    const bits = new DataView(new ArrayBuffer(8));
    bits.setFloat64(0, percent);
    bits.setBigUint64(0, bits.getBigUint64(0) - 1n);
    return bits.getFloat64(0);
  }
  return Number.isFinite(scaled) ? scaled / total : (part / total) * 100;
}

/** The cached share of a prompt, from 0 to 100. It needs both a complete
 * numerator and a complete, nonempty prompt.
 * @param {PromptUsage} usage */
export function cacheHitRate(usage) {
  const { tokens, partial } = promptUsage(usage);
  if (partial || !Number.isFinite(tokens) || tokens <= 0) return null;
  return usagePercent(usage.cacheRead, tokens);
}

/** Use the live theme even for a concrete color: Pi chooses the terminal encoding.
 * @template {string} Role
 * @template Color
 * @param {{fg: (role: Role, text: string) => string, style?: (text: string, options: {fg: Color}) => string}} theme
 * @param {Role | {fg: Color}} color
 * @param {string} text */
export function paintFigure(theme, color, text) {
  return typeof color === "string"
    ? theme.fg(color, text)
    : (theme.style?.(text, { fg: color.fg }) ?? text);
}

/** Color the unrounded share. Don't print the next band before we reach it.
 * @template T
 * @param {PromptUsage} usage
 * @param {{warningBelow: number, criticalBelow: number, colors: {normal: T, warning: T, critical: T}}} limits
 * @returns {{text: string, color: T} | undefined} */
export function cacheHitFigure(usage, { warningBelow, criticalBelow, colors }) {
  const rate = cacheHitRate(usage);
  if (rate === null) return undefined;
  const color =
    rate < criticalBelow ? colors.critical : rate < warningBelow ? colors.warning : colors.normal;
  const rounded = Math.round(rate * 10);
  if (rate > 0 && rounded === 0) return { text: "<0.1%", color };
  if (rate < 100 && rounded === 1000) return { text: ">99.9%", color };
  const next = rate < criticalBelow ? criticalBelow : warningBelow;
  const tenths = rate < next && rounded === next * 10 ? rounded - 1 : rounded;
  return { text: `${(tenths / 10).toFixed(1)}%`, color };
}

/** Only the alert level affects layout priority, never its configured color.
 * @template T
 * @param {number | null | undefined} percent
 * @param {{warningAt: number, criticalAt: number, colors: {normal: T, warning: T, critical: T}}} limits
 * @param {(percent: number) => string} formatPercent
 * @returns {{text: string, color: T | "dim", level?: "warning" | "critical"}} */
export function contextFigure(percent, { warningAt, criticalAt, colors }, formatPercent) {
  if (percent == null || !Number.isFinite(percent) || percent < 0)
    return { text: "?", color: "dim" };
  const level = percent >= criticalAt ? "critical" : percent >= warningAt ? "warning" : undefined;
  const next = percent < warningAt ? warningAt : criticalAt;
  const crosses = percent < next && Math.round(percent) === next;
  const text =
    crosses && next < 100 ? (next === 1 ? "<1%" : `${next - 1}%`) : formatPercent(percent);
  return { text, color: colors[level ?? "normal"], level };
}
