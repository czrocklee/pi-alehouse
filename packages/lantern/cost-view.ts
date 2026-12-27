import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  DEFAULT_USAGE_THRESHOLDS,
  type UsageColor,
  type UsageThresholds,
} from "../../src/settings/ui.ts";
import { cacheHitFigure, paintFigure, promptUsage } from "../../src/shared/usage-figures.mjs";
import { panelAppearance, panelChrome } from "../joinery/controls.ts";
import { formatCost, formatTokens } from "../joinery/format.ts";
import {
  bucketKey,
  usageKind,
  type ModelUsage,
  type SessionUsage,
  type UsageSum,
} from "./session-usage.ts";
import { COMPACTION_MODEL_PREFIX } from "../../src/shared/usage-attribution.mjs";
import { collisionTags, sanitizeSingleLine } from "./stats-model-projection.ts";

export function formatPrompt(totals: UsageSum): string {
  const prompt = promptUsage(totals);
  return formatTokens(prompt.tokens, prompt);
}
export const formatOutput = (t: UsageSum): string =>
  formatTokens(t.output, { partial: t.outputPartial });
export const formatUsageCost = (t: UsageSum): string =>
  formatCost(t.cost, { partial: t.costPartial, digits: 3 });

export function usageFigures(t: UsageSum, thresholds = DEFAULT_USAGE_THRESHOLDS) {
  const cost = formatUsageCost(t);
  return {
    input: formatPrompt(t),
    cache: cacheHitFigure(t, thresholds.cacheHitRate),
    output: formatOutput(t),
    cost: cost === "?" ? "$?" : cost,
  };
}

/** Project a safe display label without altering the accounting key. Shorten
 * to the model ID only when the compact table can use an unambiguous label. */
function rowLabel(row: ModelUsage, qualified = false): string {
  const { key } = row;
  const kind = usageKind(row);
  if (kind === "bucket") return boundedLabel(sanitizeSingleLine(key));
  const compact = kind === "compaction";
  const model = sanitizeSingleLine(compact ? key.slice(COMPACTION_MODEL_PREFIX.length) : key);
  const label = (qualified ? model : model.slice(model.indexOf("/") + 1)).trim() || "unknown model";
  const name = compact ? `Agent compact · ${label}` : label;
  return boundedLabel(name);
}

function boundedLabel(name: string): string {
  // Combining marks can cost no columns, so bound code points as well.
  const prefix = name.length <= 96 ? name : name.match(/^.{0,96}/u)![0];
  const bounded = prefix.length < name.length ? `${prefix}…` : prefix;
  // Pi's fitter can insert SGR resets even for plain text; the label stays plain.
  if (visibleWidth(bounded) <= 72) return bounded;
  return stripVTControlCharacters(truncateToWidth(bounded, 72, "…"));
}

type Cell = { text: string; width: number };
type FigureCell = Cell & { color: UsageColor };
type CostColumn = {
  label: Cell;
  /** Lower positive values go first. Keep cost (0) only if it fits whole. */
  drop: number;
  value: (
    totals: UsageSum,
    thresholds: UsageThresholds,
  ) => string | { text: string; color: UsageColor };
};

type CostRow =
  | { key: string; usage: ModelUsage; kind: "model" | "bucket" }
  | { key: string; usage: UsageSum; kind: "total" };
type CostTable = {
  body: CostRow[];
  hidden: number;
  qualifiedWidth: number;
  thresholds: UsageThresholds;
};

const COST_TITLE = "Usage";
const COST_SCOPE = "estimated cost";
const COST_HEADING = `${COST_TITLE} · ${COST_SCOPE}`;
const COST_NAMES = "Model";
const COST_LABEL_COLOR = { model: "accent", bucket: "muted", total: "text" } as const;
const COST_TOTAL = "Total";
const COST_EMPTY = "No usage yet.";
const COST_MIN_KEY = Math.max(6, visibleWidth(COST_NAMES));
const COST_GAP = 2;
/** Non-model rows: headings, total/separator, overflow and bottom edge, plus the top band. */
export const costChromeRows = (): number => 5 + panelChrome.layout({ framed: true }).top.rows;
const heading = (text: string): Cell => ({ text, width: visibleWidth(text) });
const COST_COLUMNS: readonly CostColumn[] = [
  { label: heading("↑"), drop: 2, value: formatPrompt },
  {
    label: heading("CHR"),
    drop: 1,
    value: (t, limits) => cacheHitFigure(t, limits.cacheHitRate) ?? { text: "?", color: "dim" },
  },
  { label: heading("↓"), drop: 3, value: formatOutput },
  { label: heading("Cost"), drop: 0, value: formatUsageCost },
];
/** The narrowest name column that keeps every figure. */
const leastKey = (table: CostTable): number => Math.max(COST_MIN_KEY, table.qualifiedWidth);

function fitName(name: string, width: number): string {
  const used = visibleWidth(name);
  return used <= width
    ? name + " ".repeat(width - used)
    : stripVTControlCharacters(truncateToWidth(name, width, "…", true));
}

const padStart = ({ text, width }: Cell, size: number): string => " ".repeat(size - width) + text;

/** A legacy tool split can have no provider to distinguish it from Total or
 * a bucket. Reserve full labels, even below the fold, before assigning aliases. */
function qualifiedLabels(rows: readonly ModelUsage[]) {
  let taken: Set<string> | undefined;
  let number = 0;
  return (row: ModelUsage) => {
    const label = rowLabel(row, true);
    const reserved = bucketKey(label) || (rows.length > 1 && label === COST_TOTAL);
    if (!reserved || usageKind(row) === "bucket") return label;
    taken ??= new Set(rows.map((other) => rowLabel(other, true)));
    let alias: string;
    do {
      number++;
      alias = `Model${number === 1 ? "" : ` ${number}`} · ${label}`;
    } while (taken.has(alias));
    return alias;
  };
}

function distinctLabels(labels: string[]): string[] {
  const tags = collisionTags(labels);
  return labels.map((name, i) => (tags[i] ? boundedLabel(tags[i] + name) : name));
}

export function costTable(
  { rows, total }: SessionUsage,
  maxRows: number,
  thresholds = DEFAULT_USAGE_THRESHOLDS,
): CostTable {
  const hasTotal = rows.length > 1;
  const first = new Map<string, number>();
  const qualified = new Set<number>();
  const labels = rows.map((usage, i) => {
    const key = rowLabel(usage);
    const other = first.get(key);
    if (other !== undefined) {
      qualified.add(other);
      qualified.add(i);
    } else {
      first.set(key, i);
      if ((hasTotal && key === COST_TOTAL) || (usageKind(usage) === "model" && bucketKey(key)))
        qualified.add(i);
    }
    return key;
  });
  // A qualified name like openai/gpt can itself be a router's short ID.
  // Set iteration visits newly qualified rows too, once each, even below the fold.
  const fullLabel = qualifiedLabels(rows);
  for (const i of qualified) {
    const name = fullLabel(rows[i]!);
    labels[i] = name;
    const other = first.get(name);
    if (other !== undefined) qualified.add(other);
  }
  const names = distinctLabels(labels);
  let qualifiedWidth = 0;
  const body: CostRow[] = rows.slice(0, Math.max(1, maxRows)).map((usage, i) => {
    const key = names[i]!;
    const source = usageKind(usage);
    if (source !== "bucket" && qualified.has(i))
      qualifiedWidth = Math.max(qualifiedWidth, visibleWidth(key));
    const unknownCompaction =
      source === "compaction" && usage.key === `${COMPACTION_MODEL_PREFIX}unknown`;
    const kind = source === "bucket" || unknownCompaction ? "bucket" : "model";
    return { key, usage, kind };
  });
  const hidden = rows.length - body.length;
  // The total covers every row, including the ones the viewport had no room for.
  if (hasTotal) body.push({ key: COST_TOTAL, usage: total, kind: "total" });
  return { body, hidden, qualifiedWidth, thresholds };
}

const SUMMARY_ROWS = 8;

/** Plain local accounting for hosts without a fullscreen panel. */
export function costSummary(
  { rows, total }: SessionUsage,
  reason?: string,
  thresholds = DEFAULT_USAGE_THRESHOLDS,
): string {
  const lines = [COST_HEADING];
  const hasTotal = rows.length > 1;
  const figures = (totals: UsageSum): string => {
    const { input, cache, output, cost } = usageFigures(totals, thresholds);
    const share = cache ? ` (${cache.text})` : "";
    // Without a panel this is the only place for the count behind the share.
    const read =
      totals.cacheRead > 0 && formatTokens(totals.cacheRead, { partial: totals.cacheReadPartial });
    return `↑${input}${share} ↓${output} ${cost}${read ? ` · cache read ${read}` : ""}`;
  };
  const visible = rows.slice(0, SUMMARY_ROWS);
  const labels = distinctLabels(visible.map(qualifiedLabels(rows)));
  for (const [index, row] of visible.entries()) {
    lines.push(`${labels[index]}: ${figures(row)}`);
  }
  if (rows.length > SUMMARY_ROWS) lines.push(`+${rows.length - SUMMARY_ROWS} more`);
  if (hasTotal) lines.push(`${COST_TOTAL}: ${figures(total)}`);
  if (!rows.length) lines.push(COST_EMPTY);
  if (reason) lines.push(reason);
  return lines.join("\n");
}

/** A paint reuses the figures it measured. A width probe need not keep them. */
function measureColumn(
  { body, thresholds }: CostTable,
  column: CostColumn,
  values?: FigureCell[],
): number {
  let size = column.label.width;
  for (const row of body) {
    const figure = column.value(row.usage, thresholds);
    const text = typeof figure === "string" ? figure : figure.text;
    const width = visibleWidth(text);
    size = Math.max(size, width);
    values?.push({ text, width, color: typeof figure === "string" ? "text" : figure.color });
  }
  return COST_GAP + size;
}

/** The width the table wants. The caller still clamps it to the terminal. */
export function costWidth(table: CostTable): number {
  const key = table.body.reduce(
    (max, row) => Math.max(max, visibleWidth(row.key)),
    leastKey(table),
  );
  const empty = table.body.length ? 0 : visibleWidth(COST_EMPTY);
  const numeric = COST_COLUMNS.reduce((sum, column) => sum + measureColumn(table, column), 0);
  // Reserve the full inlaid heading, including `╭─ ` and ` ✕ ─╮`.
  return Math.max(key + numeric + 4, empty + 4, visibleWidth(COST_HEADING) + 8);
}

/** Header rows for the current chrome mode; the owner repaints these alone.
 * Cost never takes the keyboard, so its frame is always quiet. */
export function costTitle(theme: Theme, width: number, closeHovered = false): string[] {
  const { borderLabels } = panelAppearance();
  const options = { closable: true, closeHovered, borderLabels, focused: false };
  const room = panelChrome.labelWidth(width, "top", true, borderLabels);
  if (borderLabels && room < visibleWidth(COST_TITLE))
    return [panelChrome.rule(theme, width, "top", options)];
  const title = panelChrome.title(theme, COST_TITLE, COST_SCOPE, room);
  // A lone spare cell should separate the title from ✕, not touch it with a stroke.
  const pad = borderLabels && visibleWidth(title) + 1 === room ? " " : "";
  return panelChrome.labelRows(theme, width, title + pad, "top", options);
}

function fitColumns(table: CostTable, inner: number) {
  // A narrow terminal gives up the least interesting columns before it starts
  // eating model names, which are what the Cost panel is for.
  const minKey = leastKey(table);
  let keyWidth = inner;
  let columns = COST_COLUMNS.map((column) => {
    const values: FigureCell[] = [];
    const size = measureColumn(table, column, values);
    keyWidth -= size;
    return { label: column.label, drop: column.drop, size, values };
  });
  if (keyWidth < minKey) {
    const optional = columns.filter((column) => column.drop > 0).sort((a, b) => a.drop - b.drop);
    for (const victim of optional) {
      columns = columns.filter((column) => column !== victim);
      keyWidth += victim.size;
      if (keyWidth >= minKey) break;
    }
  }
  // Beside a clipped name the cost stays whole, or goes.
  return keyWidth < 1 ? { columns: [], keyWidth: inner } : { columns, keyWidth };
}

function costLines(table: CostTable, theme: Theme, width: number): string[] {
  const inner = Math.max(1, width - 4);
  const rule = (kind: "bottom" | "divider"): string =>
    panelChrome.rule(theme, width, kind, { focused: false });
  const row = (cells: string[]): string =>
    `${panelChrome.side(theme)} ${cells.join("")} ${panelChrome.side(theme)}`;
  const note = (text: string): string =>
    row([theme.fg("muted", text), " ".repeat(Math.max(0, inner - visibleWidth(text)))]);

  const lines: string[] = [...costTitle(theme, width, false)];
  if (table.body.length === 0) {
    lines.push(note(stripVTControlCharacters(truncateToWidth(COST_EMPTY, inner, "…"))));
  } else {
    const { columns, keyWidth } = fitColumns(table, inner);
    const header =
      fitName(COST_NAMES, keyWidth) +
      columns.map(({ label, size }) => padStart(label, size)).join("");
    lines.push(row([panelChrome.columnHeader(theme, header)]));
    const keys = table.body.map(({ key }) => fitName(key, keyWidth));
    const tags = collisionTags(keys);
    for (const [index, entry] of table.body.entries()) {
      if (entry.kind === "total") lines.push(rule("divider"));
      const emphasize = (text: string): string =>
        entry.kind === "total" ? theme.bold(text) : text;
      const tag = tags[index];
      const key = !tag
        ? keys[index]!
        : tag.length >= keyWidth
          ? tag.slice(0, keyWidth)
          : fitName(tag + entry.key, keyWidth);
      lines.push(
        row([
          emphasize(theme.fg(COST_LABEL_COLOR[entry.kind], key)),
          ...columns.map(({ values, size }) => {
            const cell = values[index]!;
            return emphasize(paintFigure(theme, cell.color, padStart(cell, size)));
          }),
        ]),
      );
    }
    const count = `+${table.hidden}`;
    if (table.hidden > 0)
      lines.push(note([`${count} more`, count].find((text) => text.length <= inner) ?? ""));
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
