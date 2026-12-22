import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { formatTokenCount } from "../../src/shared/token-format.mjs";
import type { ContextCategory, ContextItem, ContextSnapshot } from "./context-stats.ts";
import { sanitizeSingleLine as safe } from "./stats-model-projection.ts";

export const CATEGORIES: readonly ContextCategory[] = [
  "system",
  "summary",
  "messages",
  "tools",
  "other",
];
export const LABELS: Readonly<Record<ContextCategory, string>> = {
  system: "System",
  summary: "Summary",
  messages: "Messages",
  tools: "Tools",
  other: "Other (unattributed)",
};

export type ContextMetrics = { primary: number; secondary: number; kind: number };
const number = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
const count = (value: number | null): string => formatTokenCount(value, { precision: "compact" });
const percent = (value: unknown): string => {
  const n = number(value);
  return n === undefined ? "?" : `${n.toFixed(1)}%`;
};
const pad = (text: string, width: number, right = false): string => {
  const spaces = " ".repeat(Math.max(0, width - visibleWidth(text)));
  return right ? spaces + text : text + spaces;
};

export function contextSummary(snapshot: ContextSnapshot, reason: string): string {
  return [
    "Context · main session",
    `${count(snapshot.usage.tokens)}/${count(snapshot.usage.contextWindow || null)}`,
    ...snapshot.categories
      .filter((row) => row.rawTokens > 0 || row.count > 0)
      .map((row) => {
        if (snapshot.allocation === "proportional") return `${row.label}: ≈${count(row.tokens)}`;
        if (row.id === "other")
          return `${row.label}: ${count(row.tokens)} SDK tokens (unattributed)`;
        // Unknown source weights contribute a placeholder zero to the raw subtotal.
        const incomplete = snapshot.items.some(
          (item) => item.category === row.id && item.rawState === "unknown",
        );
        if (incomplete && !row.rawTokens) return `${row.label}: raw estimate unknown`;
        return `${row.label}: ≈${count(row.rawTokens)} raw tokens${incomplete ? " (partial)" : ""}`;
      }),
    snapshot.note,
    reason,
  ].join("\n");
}

export function orderedContextItems(
  snapshot: ContextSnapshot,
  selected: ContextCategory | undefined,
  order: readonly string[],
): ContextItem[] {
  const rows: ContextItem[] = snapshot.items.filter(
    (item) =>
      (selected ? item.category === selected : item.category !== "other") &&
      (item.rawTokens > 0 || item.count > 0),
  );
  if (!selected) {
    const other = snapshot.categories.find((category) => category.id === "other");
    if (other && (other.rawTokens > 0 || other.count > 0))
      rows.push({
        ...other,
        id: "category:other",
        category: "other",
        label: LABELS.other,
        kind: "unattributed",
        rawState: "not-applicable",
      });
  }
  const weight = (row: ContextItem): number =>
    snapshot.allocation === "proportional"
      ? (number(row.tokens) ?? -1)
      : row.rawState === "estimate"
        ? (number(row.rawTokens) ?? -1)
        : -1;
  const rank = new Map(order.map((id, index) => [id, index]));
  rows.sort((a, b) => {
    const ar = rank.get(a.id),
      br = rank.get(b.id);
    if (ar !== undefined || br !== undefined) return (ar ?? Infinity) - (br ?? Infinity);
    // Other is an independent SDK ledger, never a raw-vs-SDK competitor.
    if (a.category === "other" || b.category === "other")
      return a.category === b.category ? 0 : a.category === "other" ? -1 : 1;
    return weight(b) - weight(a) || a.id.localeCompare(b.id);
  });
  return rows;
}

export function contextUsage(snapshot: ContextSnapshot): string {
  const window = number(snapshot.usage.contextWindow);
  // The collector uses zero as an unknown-window sentinel, not zero capacity.
  return `${count(snapshot.usage.tokens)}/${window ? count(window) : "?"} · ${percent(window ? snapshot.usage.percent : undefined)}`;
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
  const used = Math.min(cells, Math.round(cells * Math.min(1, total / window)));
  const weights = CATEGORIES.map((id) => {
    const category = snapshot.categories.find((entry) => entry.id === id);
    return category ? (number(category.tokens) ?? 0) : 0;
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
  return total && value !== undefined ? percent((value / total) * 100) : "?";
}

/** A numeric placeholder is not evidence that a source estimate is available. */
function rawFigure(row: ContextItem): string {
  if (row.rawState === "not-applicable") return "—";
  return row.rawState === "estimate" ? count(row.rawTokens) : "?";
}

/** Choose one basis for the headers, measured widths and visible cells. */
export function contextColumns(snapshot: ContextSnapshot) {
  const { allocation } = snapshot;
  const proportional = allocation === "proportional";
  const total = proportional ? number(snapshot.usage.tokens) : undefined;
  return {
    primaryHeader: proportional ? "≈tok" : "≈raw",
    secondaryHeader: proportional ? "%used" : allocation === "unattributed" ? "SDK tok" : "",
    values(row: ContextItem) {
      if (!proportional) return { primary: rawFigure(row), secondary: count(row.tokens) };
      const tokens = row.tokens;
      return { primary: count(tokens), secondary: share(tokens, total) };
    },
  };
}

/** Measure a snapshot's rows once. Fitting a narrower table only changes which
 * columns fit; labels are read only when the view asks for a visible cell. */
export function contextTable(
  basis: ReturnType<typeof contextColumns>,
  rows: readonly ContextItem[],
  width: number,
  previous?: ContextMetrics,
) {
  const metrics = previous ?? {
    primary: visibleWidth(basis.primaryHeader),
    secondary: visibleWidth(basis.secondaryHeader),
    kind: 4,
  };
  if (!previous) {
    for (const row of rows) {
      const value = basis.values(row);
      metrics.primary = Math.max(metrics.primary, visibleWidth(value.primary));
      metrics.secondary = Math.max(metrics.secondary, visibleWidth(value.secondary));
      metrics.kind = Math.min(14, Math.max(metrics.kind, visibleWidth(safe(row.kind))));
    }
  }
  const { primary: primaryWidth, secondary: secondaryWidth, kind: kindWidth } = metrics;
  let kind = true,
    secondary = !!basis.secondaryHeader;
  const fixed = (): number =>
    2 + primaryWidth + (kind ? 2 + kindWidth : 0) + (secondary ? 2 + secondaryWidth : 0);
  if (width - fixed() < 12) kind = false;
  if (width - fixed() < 12) secondary = false;
  const sourceWidth = Math.max(0, width - fixed());
  const line = (source: string, k: string, primary: string, other: string): string =>
    pad(truncateToWidth(source, sourceWidth, "…"), sourceWidth) +
    (kind ? "  " + pad(truncateToWidth(k, kindWidth, "…"), kindWidth) : "") +
    "  " +
    pad(primary, primaryWidth, true) +
    (secondary ? "  " + pad(other, secondaryWidth, true) : "");
  return {
    header: line("Source", "Kind", basis.primaryHeader, basis.secondaryHeader),
    metrics,
    cell(row: ContextItem) {
      const value = basis.values(row);
      return line(safe(row.label), safe(row.kind), value.primary, value.secondary);
    },
  };
}

export function contextEstimates(snapshot: ContextSnapshot, compact = false): string {
  const label =
    snapshot.allocation === "proportional"
      ? compact
        ? "≈scaled"
        : "≈ proportional estimates"
      : snapshot.allocation === "unattributed"
        ? compact
          ? "≈unattr"
          : "≈ unattributed estimates"
        : compact
          ? "≈raw"
          : "≈ raw estimates";
  return label + (snapshot.attribution === "partial" ? (compact ? " partial" : " · partial") : "");
}

function rawComparison(snapshot: ContextSnapshot): string {
  return `Available raw subtotal ${count(snapshot.rawTokens)} | SDK total ${count(snapshot.usage.tokens)} (not normalized)`;
}

function metadata(item: ContextItem, snapshot: ContextSnapshot): string[] {
  const raw = rawFigure(item);
  const sdk = count(item.tokens);
  const rawQualifier =
    item.rawState === "not-applicable"
      ? "not applicable"
      : item.rawState === "estimate"
        ? "not provider token accounting"
        : "unknown";
  return [
    `Source ${safe(item.label)}`,
    `${LABELS[item.category]} · ${safe(item.kind)} · count ${count(item.count)}`,
    `SDK allocation ${sdk} tokens · ${contextEstimates(snapshot)}`,
    `Raw estimate ${raw}${item.rawState === "estimate" ? " tokens" : ""} · ${rawQualifier}`,
    ...(item.detail ?? []).map((line) => safe(line)),
  ];
}

/** Omit `item` to show the estimation note instead of a source's metadata. */
export function contextDetailLines(
  snapshot: ContextSnapshot,
  width: number,
  item?: ContextItem,
): string[] {
  const content = item
    ? metadata(item, snapshot)
    : [
        `Allocation: ${snapshot.allocation} · attribution: ${snapshot.attribution} · replay: ${snapshot.replay}`,
        ...(snapshot.allocation !== "proportional" ? [rawComparison(snapshot)] : []),
        safe(snapshot.note),
      ];
  return content.flatMap((line) => wrapTextWithAnsi(line, width));
}

export function contextScale(snapshot: ContextSnapshot): string {
  return `raw ${count(snapshot.rawTokens)} → SDK ${count(snapshot.usage.tokens)}`;
}
