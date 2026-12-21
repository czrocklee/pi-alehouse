import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { formatTokenCount } from "../../src/shared/token-format.mjs";
import { panelAppearance, panelChrome } from "../joinery/controls.ts";
import {
  promptTokens,
  cacheHitRate,
  sumUsage,
  TOOL_USAGE_KEY,
  SUMMARY_USAGE_KEY,
  type ModelUsage,
  type UsageSum,
} from "./session-usage.ts";
import { COMPACTION_MODEL_PREFIX } from "../../src/shared/usage-attribution.mjs";
import { sanitizeSingleLine } from "./stats-model-projection.ts";

type ThemeColorName = Parameters<Theme["fg"]>[0];

export const formatHitRate = (rate: number | null): string =>
  rate == null ? "?" : `${rate.toFixed(1)}%`;

export const hitRateColor = (rate: number | null): ThemeColorName =>
  rate == null ? "dim" : rate > 90 ? "success" : rate > 70 ? "warning" : "error";

export const formatTokens = (value: number | null | undefined, partial = false): string => {
  const count = formatTokenCount(value, { precision: "compact" });
  // Compact counts can round up: show the observation plus an unknown part,
  // not a lower bound on the exact number of tokens.
  if (!partial) return count;
  return count === "?" || count === "0" ? "?" : `${count}+?`;
};

export const formatPrompt = (t: UsageSum) => formatTokens(promptTokens(t), t.promptPartial);
export const formatOutput = (t: UsageSum) => formatTokens(t.output, t.outputPartial);
const formatCacheRead = (t: UsageSum) => formatTokens(t.cacheRead, t.cacheReadPartial);

export function formatUsageCost({ cost, costPartial }: UsageSum, currency = true): string {
  if (!Number.isFinite(cost) || cost < 0 || (costPartial && cost === 0)) {
    return currency ? "cost ?" : "?";
  }
  const symbol = currency ? "$" : "";
  if (!costPartial) return `${symbol}${cost.toFixed(3)}`;
  // A lower bound must not round up past the cost we actually observed.
  const floor = cost < 1e21 ? Math.floor(cost * 1_000) / 1_000 : cost;
  return `≥${symbol}${floor.toFixed(3)}`;
}

/** Project a safe display label without altering the accounting key. Shorten
 * to the model ID only when the compact table can use an unambiguous label. */
function rowLabel(key: string, qualified = false): string {
  if (key === TOOL_USAGE_KEY || key === SUMMARY_USAGE_KEY) return key;
  const compact = key.startsWith(COMPACTION_MODEL_PREFIX);
  const model = sanitizeSingleLine(compact ? key.slice(COMPACTION_MODEL_PREFIX.length) : key);
  const label = (qualified ? model : model.slice(model.indexOf("/") + 1)).trim() || "unknown model";
  const name = compact ? `Agent compact · ${label}` : label;
  // Combining marks can cost no columns, so bound code points as well.
  const prefix = name.match(/^.{0,96}/u)![0];
  // Pi's fitter can insert SGR resets even for plain text; the label stays plain.
  return stripVTControlCharacters(
    truncateToWidth(prefix + (prefix.length < name.length ? "…" : ""), 72, "…"),
  );
}

type CostColumn = {
  label: string;
  /** Order in which a column is given up when the overlay will not fit; the
   * cost column is 0 and is never dropped, because it is the point. */
  drop: number;
  color: ThemeColorName | ((totals: UsageSum) => ThemeColorName);
  value: (totals: UsageSum) => string;
};

type CostRow =
  | { key: string; usage: ModelUsage; kind: "model" | "bucket" }
  | { key: string; usage: UsageSum; kind: "total" };
type CostTable = { body: CostRow[]; hidden: number; qualifiedWidth: number };

const COST_TITLE = "cost by model";
const COST_MIN_KEY = 6;
const COST_GAP = 2;
/** Non-model rows: headings, total/separator, overflow and bottom edge, plus the top band. */
export const costChromeRows = (): number => 5 + panelChrome.layout({ framed: true }).top.rows;
const COST_COLUMNS: readonly CostColumn[] = [
  { label: "↑", drop: 4, color: "text", value: formatPrompt },
  { label: "R", drop: 2, color: "accent", value: formatCacheRead },
  // Outlives the raw cache-read count it summarizes: the rate is what says
  // whether a model is being re-prompted at full price.
  {
    label: "CH",
    drop: 3,
    color: (t) => hitRateColor(cacheHitRate(t)),
    value: (t) => formatHitRate(cacheHitRate(t)),
  },
  { label: "↓", drop: 5, color: "text", value: formatOutput },
  { label: "$", drop: 0, color: "warning", value: (t) => formatUsageCost(t, false) },
];

const columnColor = (column: CostColumn, totals: UsageSum): ThemeColorName =>
  typeof column.color === "function" ? column.color(totals) : column.color;

const padEnd = (text: string, size: number): string =>
  text + " ".repeat(Math.max(0, size - visibleWidth(text)));

const padStart = (text: string, size: number): string =>
  " ".repeat(Math.max(0, size - visibleWidth(text))) + text;

export function costTable(rows: ModelUsage[], maxRows: number): CostTable {
  const limit = Math.max(1, maxRows);
  const body: CostRow[] = [];
  const seen = new Set<string>(rows.length > 1 ? ["total"] : []);
  const ambiguous = new Set<string>();
  // A model must keep its provider even when its namesake is below the fold.
  for (const usage of rows) {
    const key = rowLabel(usage.key);
    if (seen.has(key)) ambiguous.add(key);
    if (body.length >= limit) continue; // Only visible names need to be retained.
    seen.add(key);
    body.push({
      key,
      usage,
      kind: usage.key === TOOL_USAGE_KEY || usage.key === SUMMARY_USAGE_KEY ? "bucket" : "model",
    });
  }
  const hidden = rows.length - body.length;
  let qualifiedWidth = 0;
  for (const row of body) {
    if (row.kind !== "model" || !ambiguous.has(row.key)) continue;
    row.key = rowLabel(row.usage.key, true);
    qualifiedWidth = Math.max(qualifiedWidth, visibleWidth(row.key));
  }
  // The total covers every row, including the ones the viewport had no room for.
  if (rows.length > 1) body.push({ key: "total", usage: sumUsage(rows), kind: "total" });
  return { body, hidden, qualifiedWidth };
}

const SUMMARY_ROWS = 8;

/** Plain local accounting for hosts without a fullscreen panel. */
export function costSummary(rows: ModelUsage[], reason?: string): string {
  const lines = ["Cost by model"];
  const figures = (totals: UsageSum): string => {
    const rate = cacheHitRate(totals);
    const hit = formatHitRate(Number.isFinite(rate) ? rate : null);
    const cost = formatUsageCost(totals);
    return `prompt ${formatPrompt(totals)} · output ${formatOutput(totals)} · cache read ${formatCacheRead(totals)} · cache hit ${hit} · ${cost}`;
  };
  for (const row of rows.slice(0, SUMMARY_ROWS)) {
    lines.push(`${rowLabel(row.key, true)}: ${figures(row)}`);
  }
  if (rows.length > SUMMARY_ROWS) lines.push(`+${rows.length - SUMMARY_ROWS} more rows`);
  if (rows.length > 1) lines.push(`Total (all rows): ${figures(sumUsage(rows))}`);
  if (!rows.length) lines.push("Nothing recorded yet.");
  if (reason) lines.push(reason);
  return lines.join("\n");
}

const columnWidth = (column: CostColumn, body: CostRow[]): number =>
  body.reduce(
    (max, row) => Math.max(max, visibleWidth(column.value(row.usage))),
    visibleWidth(column.label),
  );

const columnsWidth = (columns: readonly CostColumn[], body: CostRow[]): number =>
  columns.reduce((sum, column) => sum + COST_GAP + columnWidth(column, body), 0);

/** The width the table wants. The caller still clamps it to the terminal. */
export function costWidth(table: CostTable): number {
  const key = table.body.reduce(
    (max, row) => Math.max(max, visibleWidth(row.key)),
    visibleWidth("model"),
  );
  return Math.max(key + columnsWidth(COST_COLUMNS, table.body), visibleWidth(COST_TITLE) + 2) + 4;
}

/** Header rows for the current chrome mode; the owner repaints these alone. */
export function costTitle(theme: Theme, width: number, closeHovered = false): string[] {
  const { borderLabels } = panelAppearance();
  const closable = !!panelChrome.closeHit(width, borderLabels);
  // Keep the border title readable. Inset titles use the shared band renderer
  // rather than this narrow-edge fallback.
  if (
    borderLabels &&
    panelChrome.labelWidth(width, "top", closable) < visibleWidth(COST_TITLE) + 1
  ) {
    return [panelChrome.rule(theme, width, "top", { closable, closeHovered })];
  }
  return panelChrome.titleRows(theme, width, COST_TITLE, {
    closable,
    closeHovered,
    borderLabels,
  });
}

function costLines(table: CostTable, theme: Theme, width: number): string[] {
  const inner = Math.max(1, width - 4);
  // A narrow terminal gives up the least interesting columns before it starts
  // eating model names, which are what the Cost panel is for.
  const minKey = Math.max(COST_MIN_KEY, table.qualifiedWidth);
  let columns = [...COST_COLUMNS];
  while (minKey + columnsWidth(columns, table.body) > inner) {
    const victim = columns.filter((column) => column.drop > 0).sort((a, b) => a.drop - b.drop)[0];
    if (!victim) break;
    columns = columns.filter((column) => column !== victim);
  }
  const sized = columns.map((column) => ({ column, size: columnWidth(column, table.body) }));
  const numeric = sized.reduce((sum, { size }) => sum + COST_GAP + size, 0);
  // With no column left to give up, the names take whatever remains: a name is
  // recoverable from a prefix, a frame missing its closing edge just looks broken.
  const keyWidth = Math.max(1, inner - numeric);
  const rule = (kind: "top" | "bottom" | "divider"): string => panelChrome.rule(theme, width, kind);
  // `used` is the plain width of the cells, which is known before they are
  // colored; measuring the escaped string instead would pad by the wrong amount.
  const row = (cells: string[], used: number): string =>
    `${panelChrome.side(theme)} ${cells.join("")}${" ".repeat(Math.max(0, inner - used))} ${panelChrome.side(theme)}`;

  const lines: string[] = [...costTitle(theme, width, false)];
  if (table.body.length === 0) {
    lines.push(row([theme.fg("dim", padEnd("nothing recorded yet", inner))], inner));
  } else {
    const used = keyWidth + numeric;
    lines.push(
      row(
        [
          theme.fg("dim", padEnd(truncateToWidth("model", keyWidth, "…"), keyWidth)),
          ...sized.map(({ column, size }) =>
            theme.fg("dim", " ".repeat(COST_GAP) + padStart(column.label, size)),
          ),
        ],
        used,
      ),
    );
    for (const entry of table.body) {
      if (entry.kind === "total") lines.push(rule("divider"));
      const emphasize = (text: string): string =>
        entry.kind === "total" ? theme.bold(text) : text;
      const key = padEnd(truncateToWidth(entry.key, keyWidth, "…"), keyWidth);
      lines.push(
        row(
          [
            emphasize(
              theme.fg(
                entry.kind === "model" ? "accent" : entry.kind === "total" ? "text" : "muted",
                key,
              ),
            ),
            ...sized.map(({ column, size }) =>
              emphasize(
                theme.fg(
                  columnColor(column, entry.usage),
                  " ".repeat(COST_GAP) + padStart(column.value(entry.usage), size),
                ),
              ),
            ),
          ],
          used,
        ),
      );
    }
    if (table.hidden > 0) {
      lines.push(row([theme.fg("dim", padEnd(`+${table.hidden} more`, used))], used));
    }
  }
  lines.push(rule("bottom"));
  return lines;
}

const COST_FIT_ROWS = 32;
const COST_FIT_UNITS = 2048;

/** Reuse only the final SDK clipping of identical, fully styled rows. Rebuild
 * the frame (including theme and live usage) normally; neither a plain-width
 * estimate nor previous placement is evidence that a styled row fits. */
export function createCostFramePainter() {
  let previousWidth: number | undefined;
  const previous: ({ input: string; fitted: string } | undefined)[] = [];
  const clear = () => {
    previousWidth = undefined;
    previous.length = 0;
  };
  return {
    clear,
    paint(table: CostTable, theme: Theme, width: number): string[] {
      const lines = costLines(table, theme, width);
      if (width !== previousWidth) clear();
      previousWidth = width;
      previous.length = Math.min(lines.length, COST_FIT_ROWS);
      for (let index = 0; index < lines.length; index++) {
        const input = lines[index]!;
        const cached = previous[index];
        if (cached?.input === input) {
          lines[index] = cached.fitted;
          continue;
        }
        const fitted = truncateToWidth(input, width, "");
        // A single frame's short rows only. Oversize rows still use the exact
        // same fitter; this is a retention bound, not a display limit.
        if (index < previous.length) {
          previous[index] =
            input.length <= COST_FIT_UNITS && fitted.length <= COST_FIT_UNITS
              ? { input, fitted }
              : undefined;
        }
        lines[index] = fitted;
      }
      return lines;
    },
  };
}
