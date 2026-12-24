import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import {
  DEFAULT_USAGE_THRESHOLDS,
  type UsageColor,
  type UsageThresholds,
} from "../../src/settings/ui.ts";
import { contextFigure, usagePercent } from "../../src/shared/usage-figures.mjs";
import { formatPercent, formatTokens as count } from "../joinery/format.ts";
import type { ContextCategory, ContextItem, ContextSnapshot } from "./context-stats.ts";
import { sanitizeSingleLine as safe } from "./stats-model-projection.ts";

export const CATEGORIES: readonly ContextCategory[] = [
  "system",
  "summary",
  "messages",
  "tools",
  "other",
];
const LABELS: Readonly<Record<ContextCategory, string>> = {
  system: "System",
  summary: "Summary",
  messages: "Messages",
  tools: "Tools",
  other: "Other (unattributed)",
};

export type ContextMetrics = { primary: number; secondary: number; kind: number };
export type ContextCoverage = { missing: ReadonlySet<ContextCategory>; partial: boolean };

const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const pad = (text: string, width: number, right = false): string => {
  const spaces = " ".repeat(Math.max(0, width - visibleWidth(text)));
  return right ? spaces + text : text + spaces;
};

export const hasContextData = (row: Pick<ContextItem, "rawTokens" | "count">): boolean =>
  row.rawTokens > 0 || row.count > 0;

// Proportional allocation gives unknown weights a placeholder zero. Other's
// SDK total is independent of estimates, so “not-applicable” is not missing.
const missingEstimate = ({ rawState }: ContextItem): boolean =>
  rawState !== "estimate" && rawState !== "not-applicable";
const sourceTokens = (item: ContextItem): number | null =>
  missingEstimate(item) ? null : item.tokens;

/** A non-throwing estimator can return an invalid weight without making the
 * collector mark attribution partial. Check all sources, not just this tab. */
export function contextCoverage(snapshot: ContextSnapshot): ContextCoverage {
  const missing = new Set<ContextCategory>();
  for (const item of snapshot.items) if (missingEstimate(item)) missing.add(item.category);
  const partial = snapshot.attribution === "partial" || missing.size > 0;
  return { missing, partial };
}

function contextNote(snapshot: ContextSnapshot, coverage: ContextCoverage): string {
  const note = safe(snapshot.note);
  return coverage.missing.size ? `Some source estimates are unknown, not zero. ${note}` : note;
}

export function contextSummary(
  snapshot: ContextSnapshot,
  reason: string,
  thresholds?: UsageThresholds,
): string {
  const coverage = contextCoverage(snapshot);
  const proportional = snapshot.allocation === "proportional";
  const lines = ["Context", contextUsage(snapshot, undefined, thresholds)];
  for (const row of snapshot.categories) {
    if (!hasContextData(row)) continue;
    if (row.id === "other" && !proportional) {
      lines.push(`${row.label}: ${count(row.tokens)} SDK tokens (unattributed)`);
      continue;
    }
    const missing = coverage.missing.has(row.id);
    // Filling gaps can shrink a normalized share. Only raw subtotals take “+?”.
    const figure = proportional
      ? count(missing && row.tokens === 0 ? null : row.tokens)
      : count(row.rawTokens, { partial: missing });
    const estimate = figure === "?" ? figure : `≈${figure}`;
    lines.push(`${row.label}: ${estimate}${proportional ? "" : " raw tokens"}`);
  }
  return [...lines, contextNote(snapshot, coverage), reason].join("\n");
}

export function orderedContextItems(
  snapshot: ContextSnapshot,
  selected: ContextCategory | undefined,
  order: readonly string[],
): ContextItem[] {
  // A new snapshot usually retains almost the whole list. Restore those
  // positions directly and rank only sources the user hasn't seen yet.
  const rank = new Map<string, number>();
  for (const [index, id] of order.entries()) rank.set(id, index);
  const groups = new Array<ContextItem | ContextItem[]>(order.length + 1);
  const include = (item: ContextItem) => {
    const index = rank.get(item.id) ?? order.length;
    const group = groups[index];
    if (!group) groups[index] = item;
    else if (Array.isArray(group)) group.push(item);
    else groups[index] = [group, item];
  };
  for (const item of snapshot.items) {
    if (selected ? item.category !== selected : item.category === "other") continue;
    if (hasContextData(item)) include(item);
  }
  if (!selected) {
    const other = snapshot.categories.find((category) => category.id === "other");
    if (other && hasContextData(other))
      include({
        ...other,
        id: "category:other",
        category: "other",
        label: LABELS.other,
        kind: "unattributed",
        rawState: "not-applicable",
      });
  }
  const proportional = snapshot.allocation === "proportional";
  const weight = (row: ContextItem): number => {
    if (row.rawState !== "estimate") return -1;
    return number(proportional ? row.tokens : row.rawTokens) ?? -1;
  };
  const compare = (a: ContextItem, b: ContextItem) => {
    // Other is an independent SDK ledger, never a raw-vs-SDK competitor.
    if (a.category === "other" || b.category === "other")
      return a.category === b.category ? 0 : a.category === "other" ? -1 : 1;
    return weight(b) - weight(a) || a.id.localeCompare(b.id);
  };
  const rows: ContextItem[] = [];
  for (const group of groups) {
    if (Array.isArray(group)) {
      for (const item of group.sort(compare)) rows.push(item);
    } else if (group) rows.push(group);
  }
  return rows;
}

/** Tokens in use of the context window. */
export function contextAmount(snapshot: ContextSnapshot): string {
  const window = number(snapshot.usage.contextWindow);
  // The collector uses zero as an unknown-window sentinel, not zero capacity.
  return `${count(snapshot.usage.tokens)}/${window ? count(window) : "?"}`;
}

/** Pi divides first, so exactly 57% can arrive as 56.99999999999999.
 * Correct that calculation only; never infer a missing or different reading. */
export function contextOccupancy({ tokens, contextWindow, percent }: ContextSnapshot["usage"]) {
  if (percent === null || !Number.isFinite(percent) || percent < 0) return null;
  if (tokens !== null && contextWindow > 0 && percent === (tokens / contextWindow) * 100)
    return usagePercent(tokens, contextWindow);
  return percent;
}

export function contextUsage(
  snapshot: ContextSnapshot,
  tint: (color: UsageColor, text: string) => string = (_color, text) => text,
  thresholds = DEFAULT_USAGE_THRESHOLDS,
): string {
  const window = number(snapshot.usage.contextWindow);
  const amount = contextAmount(snapshot);
  const occupancy = contextOccupancy(snapshot.usage);
  if (!window || occupancy === null) return amount;
  const { text, color } = contextFigure(occupancy, thresholds.contextUsage, formatPercent);
  return `${amount} ${tint(color, text)}`;
}

/** Always full-window occupancy. Selection only affects paint, never allocation. */
export function contextBar(
  snapshot: ContextSnapshot,
  width: number,
  figures: string,
  style: (text: string, category?: ContextCategory) => string,
): string {
  const cells = Math.max(0, width - visibleWidth(figures) - 1);
  if (!cells) return pad(figures, width, true);
  const total = number(snapshot.usage.tokens);
  const window = number(snapshot.usage.contextWindow);
  if (total === undefined || !window)
    return pad(style(truncateToWidth("Usage unknown", cells, "")), cells) + " " + figures;
  const used = Math.round(cells * Math.min(1, total / window));
  const weights = CATEGORIES.map((id) => {
    const category = snapshot.categories.find((entry) => entry.id === id);
    return number(category?.tokens) ?? 0;
  });
  const sum = weights.reduce((a, b) => a + b, 0);
  // Cumulative rounding is deterministic and sums to exactly the occupied
  // cells. If no attribution is known, all occupied cells are Other.
  let previous = 0,
    cumulative = 0;
  const pieces = CATEGORIES.map((id, index) => {
    cumulative += sum ? weights[index]! / sum : id === "other" ? 1 : 0;
    const end = Math.min(used, Math.round(used * cumulative));
    const text = "█".repeat(Math.max(0, end - previous));
    previous = end;
    return text ? style(text, id) : "";
  });
  return pieces.join("") + style("░".repeat(cells - used)) + " " + figures;
}

function share(tokens: unknown, total: number | undefined): string {
  const value = number(tokens);
  return formatPercent(total && value !== undefined ? (value / total) * 100 : undefined);
}

function rawFigure(row: ContextItem, detail = false): string {
  if (row.rawState === "not-applicable") return detail ? "— · not applicable" : "—";
  if (row.rawState !== "estimate") return detail ? "? · unknown" : "?";
  const raw = count(row.rawTokens);
  return detail ? `${raw} tokens · not provider token accounting` : raw;
}

/** Choose one basis for the headers, measured widths and visible cells. */
export function contextColumns(snapshot: ContextSnapshot) {
  const { allocation } = snapshot;
  const proportional = allocation === "proportional";
  const total = proportional ? number(snapshot.usage.tokens) : undefined;
  return {
    primaryHeader: proportional ? "≈Tokens" : "≈Raw",
    secondaryHeader: proportional ? "Share" : allocation === "unattributed" ? "SDK tokens" : "",
    values(row: ContextItem) {
      const tokens = sourceTokens(row);
      return proportional
        ? { primary: count(tokens), secondary: share(tokens, total) }
        : { primary: rawFigure(row), secondary: count(tokens) };
    },
  };
}

type Columns = ReturnType<typeof contextColumns>;

/** Measure figures and kinds once per list; only visible cells need their labels. */
function measureColumns(basis: Columns, rows: readonly ContextItem[]): ContextMetrics {
  const metrics = {
    primary: visibleWidth(basis.primaryHeader),
    secondary: visibleWidth(basis.secondaryHeader),
    kind: 4,
  };
  for (const row of rows) {
    const value = basis.values(row);
    metrics.primary = Math.max(metrics.primary, visibleWidth(value.primary));
    metrics.secondary = Math.max(metrics.secondary, visibleWidth(value.secondary));
    metrics.kind = Math.min(14, Math.max(metrics.kind, visibleWidth(safe(row.kind))));
  }
  return metrics;
}

export function contextTable(
  basis: Columns,
  rows: readonly ContextItem[],
  width: number,
  metrics = measureColumns(basis, rows),
) {
  // Keep the primary figure whole. Give the source 12 cells before adding
  // the share/SDK column, then the kind.
  const base = Math.max(0, width - 2 - metrics.primary);
  const withSecondary = basis.secondaryHeader ? base - 2 - metrics.secondary : base;
  const withKind = withSecondary - 2 - metrics.kind;
  const showSecondary = !!basis.secondaryHeader && withSecondary >= 12;
  const showKind = withKind >= 12;
  const sourceWidth = showKind ? withKind : showSecondary ? withSecondary : base;
  const line = (source: string, kind: string, primary: string, secondary: string) => {
    const name = truncateToWidth(source, sourceWidth, "…");
    return {
      name,
      rest:
        " ".repeat(Math.max(0, sourceWidth - visibleWidth(name))) +
        (showKind ? "  " + pad(truncateToWidth(kind, metrics.kind, "…"), metrics.kind) : "") +
        "  " +
        pad(primary, metrics.primary, true) +
        (showSecondary ? "  " + pad(secondary, metrics.secondary, true) : ""),
    };
  };
  const header = line("Source", "Kind", basis.primaryHeader, basis.secondaryHeader);
  return {
    header: header.name + header.rest,
    metrics,
    /** The name apart from the figures, so a view can mark the selected one. */
    cell(row: ContextItem) {
      const value = basis.values(row);
      return line(safe(row.label), safe(row.kind), value.primary, value.secondary);
    },
  };
}

function notes(snapshot: ContextSnapshot, coverage: ContextCoverage): string[] {
  const raw = count(snapshot.rawTokens, { partial: coverage.missing.size > 0 });
  const scaled = snapshot.allocation === "proportional" ? "scaled to match" : "not scaled";
  const attribution = coverage.partial ? "partial" : "complete";
  return [
    `Allocation: ${snapshot.allocation} · attribution: ${attribution} · replay: ${snapshot.replay}`,
    `Raw estimates ${raw} · SDK total ${count(snapshot.usage.tokens)} · ${scaled}`,
    contextNote(snapshot, coverage),
  ];
}

function metadata(
  item: ContextItem,
  allocation: ContextSnapshot["allocation"],
  partial: boolean,
): string[] {
  const sdk = count(sourceTokens(item));
  const estimate = `≈ ${allocation} estimates${partial ? ", partial" : ""}`;
  return [
    `Source ${safe(item.label)}`,
    `${LABELS[item.category]} · ${safe(item.kind)} · count ${count(item.count)}`,
    `SDK allocation ${sdk} tokens · ${estimate}`,
    `Raw estimate ${rawFigure(item, true)}`,
    ...(item.detail ?? []).map((line) => safe(line)),
  ];
}

/** Omit `item` to show the notes on the estimates instead of a source's metadata. */
export function contextDetailLines(
  snapshot: ContextSnapshot,
  width: number,
  item?: ContextItem,
  coverage = contextCoverage(snapshot),
): string[] {
  const content = item
    ? metadata(item, snapshot.allocation, coverage.partial)
    : notes(snapshot, coverage);
  return content.flatMap((line) => wrapTextWithAnsi(line, width));
}
