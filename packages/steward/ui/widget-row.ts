import { sliceByColumn, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import {
  formatContext,
  formatTurns,
  GLYPHS,
  paintFigure,
  type FigureColor,
  type Theme,
  type UsageThresholds,
} from "./format.ts";
import { clipPlainText, singleLineText } from "./text.ts";
import {
  active,
  agentIdentity,
  runElapsed,
  runModel,
  runPresentation,
  turnClock,
  turnsElevated,
  turnsTint,
} from "./run-presentation.ts";
import type { WidgetRun } from "./subagents-widget.ts";
import { widgetCosts } from "./widget-cost.ts";

interface HeaderState {
  text: string;
  color: string;
  detail?: string;
  compact?: string;
}
/** Lifecycle state and reached-limit observations are independent: a soft-limit
 * wrap-up can still be running, ask a question, fail or be stopped. */
function headerState(run: WidgetRun): HeaderState | undefined {
  if (run.status === "completed" || (run.status === "running" && !run.finishing)) return;
  const { label, compact, color } = runPresentation(run.status, 0, run.finishing, run);
  if (run.status === "failed") {
    const cause = run.error ?? run.reason;
    return { text: label, color, detail: cause && singleLineText(cause) };
  }
  return { text: label, compact, color };
}
const plainTheme: Theme = { fg: (_color, text) => text, bold: (text) => text };
const ICON_ROOM = 2; // One status cell and the space before the name.
const LIVE_RUN_COST_MIN = 6;
const LIVE_CLOCK_WIDTH = 6;
const METRICS = [
  { key: "turns", label: "Turns" },
  { key: "turnClock", label: "This turn" },
  { key: "context", label: "Ctx" },
  { key: "cost", label: "Run" },
  { key: "total", label: "(Total)" },
  { key: "elapsed", label: "Time" },
] as const;
type Metric = (typeof METRICS)[number]["key"];
const TASK_STYLES = [0, 1, 2] as const;
type TaskStyle = (typeof TASK_STYLES)[number];
interface Cell {
  text: string;
  color: FigureColor;
  /** Space for a live figure to grow without moving the next column. */
  reserve?: number;
  /** Self-contained wording for the narrow, inline layout. */
  inline?: string;
  short?: string;
  elevated?: boolean;
}
interface MetricColumn {
  key: Metric;
  width: number;
}
export interface WidgetColumns {
  name: number;
  shortNames?: ReadonlyMap<string, string>;
  tag: number;
  model: number;
  afterIdentity: string;
  labels(): string;
  task: number;
  taskStyle: TaskStyle;
  metrics: MetricColumn[];
}
type WidgetLayout = WidgetColumns | ReturnType<typeof inlineLayout>;
/** Detached, paint-local pure values. Width allocation and drawing reuse the
 * same observations instead of recomputing every metric in both passes. */
export interface WidgetRow {
  run: WidgetRun;
  name: string;
  tag: string;
  model: string;
  description: string;
  state?: HeaderState;
  cells: Record<Metric, Cell>;
}

/** Preserve severity order within the suffix; complete facts take allocation
 * priority over optional title/spec/telemetry. */
function attentionText(
  { run, state }: WidgetRow,
  theme: Theme,
  compact: TaskStyle,
  detailRoom: number,
): string {
  const signals: string[] = [];
  if (run.has_run_warnings)
    signals.push(theme.fg("error", compact === 0 ? "run warning" : compact === 1 ? "warn" : "!"));
  if (run.pending_updates > 0)
    signals.push(
      theme.fg("warning", `${run.pending_updates}${compact === 2 ? "pend" : " pending"}`),
    );
  if (state) {
    const cause = compact === 0 && state.detail ? readableText(state.detail, detailRoom) : "";
    const detail = cause ? `: ${cause}` : "";
    signals.push(
      theme.fg(state.color, (compact === 2 ? (state.compact ?? state.text) : state.text) + detail),
    );
  }
  if (run.reopenedQuestionTask !== undefined) {
    const task = `#${run.reopenedQuestionTask}`;
    signals.push(theme.fg("warning", compact === 0 ? `task ${task} needs answer` : `${task}?`));
  }
  return signals.join(theme.fg("dim", compact === 0 ? " · " : " "));
}

export function prepareWidgetRow(
  run: WidgetRun,
  headerClock = false,
  thresholds?: UsageThresholds,
): WidgetRow {
  const { name, tag } = agentIdentity(run.name, run.role, run.difficulty);
  const observation = run.runtime?.context;
  const context = formatContext(observation, thresholds);
  const clock = headerClock ? turnClock(run) : undefined;
  const { turns, max_turns: maxTurns } = run;
  const turnText = formatTurns(turns, maxTurns);
  const cost = widgetCosts(run.cost, run.cost_partial, run.agent_cost);
  const live = active(run);
  // An Agent total can temporarily become a floor before the first quote.
  // Allow for its mark even when the price is exact or duplicates the Run.
  const liveTotal = live && (cost.total || (cost.earlier ? cost.run : ""));
  return {
    run,
    name,
    tag,
    model: runModel(run.model, run.effort),
    description: singleLineText(run.description),
    state: headerState(run),
    cells: {
      turns: {
        text: turnText.slice(GLYPHS.turns.length),
        inline: turnText,
        color: turnsTint(turns, maxTurns),
        elevated: turnsElevated(turns, maxTurns),
        reserve: live ? Math.max(7, String(maxTurns).length * 2 + 1) : 0,
      },
      turnClock: { text: clock?.text ?? "", color: clock?.color ?? "dim" },
      context: {
        text: observation ? context.text : "",
        inline: observation ? `ctx ${context.text}` : "",
        color: context.color,
        elevated: context.level !== undefined,
        reserve: live && observation ? 4 : 0,
      },
      cost: {
        text: cost.run,
        inline: cost.text,
        short: cost.short,
        color: "text",
        reserve: live && cost.run ? LIVE_RUN_COST_MIN : 0,
      },
      total: {
        text: cost.total ? `(${cost.total})` : "",
        color: "dim",
        reserve: liveTotal
          ? 2 + Math.max(7, visibleWidth(liveTotal) + (cost.totalFloor ? 0 : 1))
          : 0,
      },
      elapsed: { text: runElapsed(run), color: "dim", reserve: live ? LIVE_CLOCK_WIDTH : 0 },
    },
  };
}
const LIMIT_SUFFIX = "(turn limit reached)";
const SHORT_LIMIT_SUFFIX = "(limit)";
/** Facts belong to this task, never to a separately padded roster column. */
function taskSuffix(
  row: WidgetRow,
  theme: Theme,
  style: TaskStyle,
  detailRoom: number,
  limit = LIMIT_SUFFIX,
): string {
  const attention = attentionText(row, theme, style, detailRoom);
  const facts = attention ? theme.fg("dim", "(") + attention + theme.fg("dim", ")") : "";
  return [facts, row.run.limit_reached && limit ? theme.fg("warning", limit) : ""]
    .filter(Boolean)
    .join(" ");
}

/** A short label fits whole; an ellipsized label needs four literal cells,
 * excluding the ellipsis. A one-cell title fragment is not useful content. */
function readableText(text: string, width: number): string {
  if (!(width > 0) || visibleWidth(text) === 0) return "";
  const clipped = clipPlainText(text, width);
  if (clipped === text) return text;
  const prefix = clipped.endsWith("…") ? clipped.slice(0, -1) : clipped;
  return visibleWidth(prefix) >= Math.min(4, visibleWidth(text)) ? clipped : "";
}
const readableMinimum = (text: string): number => {
  return Math.min(5, visibleWidth(text));
};
function preferredTaskWidth(row: WidgetRow): number {
  // Reserve up to 24 cells for the title alone, before attention notes.
  const title = Math.min(24, visibleWidth(row.description));
  const suffix = visibleWidth(taskSuffix(row, plainTheme, 0, 60));
  return title + suffix + (title && suffix ? 1 : 0);
}

/** One row's actual task budget, shared by measurement and painting. The
 * complete short limit participates in fit before facts/cause are shortened;
 * it can disappear only as a whole when even that marker cannot fit. */
function planTask(row: WidgetRow, width: number, style: TaskStyle, allowOmitLimit = true) {
  const suffixWidth = (detail: number, limit: string): number =>
    visibleWidth(taskSuffix(row, plainTheme, style, detail, limit));
  const cause = style === 0 ? (row.state?.detail ?? "") : "";
  const maximumDetail = Math.min(60, visibleWidth(cause));
  const minimumDetail = readableMinimum(cause);
  const minimumTitle = readableMinimum(row.description);
  let limit = row.run.limit_reached ? LIMIT_SUFFIX : "";
  if (limit && suffixWidth(maximumDetail, limit) + (minimumTitle ? minimumTitle + 1 : 0) > width)
    limit = SHORT_LIMIT_SUFFIX;
  let base = suffixWidth(0, limit);
  if (base > width && limit && allowOmitLimit) {
    limit = "";
    base = suffixWidth(0, limit);
  }
  if (base > width) return undefined;
  // A readable title is a soft floor. If it cannot coexist with a useful
  // cause, the title yields; extra title space never displaces cause cells.
  const titleReserve =
    minimumTitle &&
    base + minimumTitle + (base ? 1 : 0) + (maximumDetail ? 2 + minimumDetail : 0) <= width
      ? minimumTitle + (base ? 1 : 0)
      : 0;
  let detailRoom = maximumDetail
    ? Math.min(maximumDetail, Math.max(0, width - base - titleReserve - 2))
    : 0;
  if (detailRoom < minimumDetail) detailRoom = 0;
  const suffix = detailRoom ? suffixWidth(detailRoom, limit) : base;
  const title = readableText(row.description, width - suffix - (suffix ? 1 : 0));
  return { title, detailRoom, limit };
}

/** Paint only a fitting plan: no count, parenthetical fact or limit marker is
 * handed to the outer row clip as an oversized/truncated fragment. */
function taskText(
  row: WidgetRow,
  theme: Theme,
  tint: string,
  width: number,
  style: TaskStyle,
): string {
  const plan = planTask(row, width, style);
  if (!plan) return "";
  const suffix = taskSuffix(row, theme, style, plan.detailRoom, plan.limit);
  return (
    (plan.title ? theme.fg(tint, plan.title) : "") + (plan.title && suffix ? " " : "") + suffix
  );
}

// Only cut the middle when a prefix would identify more than one Agent.
function clipName(
  text: string,
  width: number,
  rows: readonly WidgetRow[],
  nameWidth: (row: WidgetRow) => number = () => width,
): string {
  const length = visibleWidth(text);
  if (length <= width) return text;
  const prefix = clipPlainText(text, width);
  if (width < 3) return prefix;
  const unique = (head: string, tail: string) => {
    const stem = head.slice(0, -1);
    // A complete name can only look like a clipped one if it contains a literal ellipsis.
    return !rows.some(
      (row) =>
        row.name !== text &&
        row.name.startsWith(stem) &&
        row.name.endsWith(tail) &&
        (row.name.includes("…") || visibleWidth(row.name) > nameWidth(row)),
    );
  };
  if (unique(prefix, "")) return prefix;
  // A longer tail can lose a distinguishing prefix. Keep the last unique
  // split if a balanced one would collide with another group of names.
  let label = prefix;
  for (let size = 1; size < width; size++) {
    const tail = sliceByColumn(text, length - size, size, true);
    const head = clipPlainText(text, width - visibleWidth(tail));
    if (!unique(head, tail)) continue;
    label = head + tail;
    if (size >= Math.floor(width / 2)) break;
  }
  return label;
}

const pad = (text: string, width: number): string => truncateToWidth(text, width, "…", true);
// The parenthesized total belongs to the Run price, but keeps its own right edge.
const span = ({ key, width }: MetricColumn): number => width + (key === "total" ? 1 : 2);
const leadingSpace = (text: string, column: MetricColumn): string =>
  " ".repeat(span(column) - visibleWidth(text));

/** The caller supplies painted compact headers or the complete expanded roster.
 * One geometry spans those rows; task facts and a fallback turn clock never
 * yield to optional model/context columns. */
export function widgetColumns(
  rows: readonly WidgetRow[],
  width: number,
  labelOffset = 0,
): WidgetColumns | undefined {
  if (!Number.isFinite(width) || width < 80 || rows.length === 0) return undefined;
  let name = Math.min(24, Math.max(...rows.map((row) => visibleWidth(row.name))));
  const tag = Math.max(...rows.map((row) => visibleWidth(row.tag)));
  let model = Math.max(...rows.map((row) => visibleWidth(row.model)));
  const columnWidth = (value: number, label: string) =>
    labelOffset && value ? Math.max(value, label.length) : value;
  let metrics = METRICS.flatMap(({ key, label }) => {
    let value = 0;
    for (const { cells } of rows) {
      const { text, reserve = 0 } = cells[key];
      value = Math.max(value, visibleWidth(text), reserve);
    }
    return value ? [{ key, label, width: columnWidth(value, label) }] : [];
  });
  const wanted = columnWidth(Math.max(...rows.map(preferredTaskWidth)), "Task");
  // The disclosure and status summary own the left of the heading. Never
  // drop a status to fit a column label above a short identity.
  const identity = () => ICON_ROOM + name + (tag ? tag + 2 : 0) + (model ? model + 2 : 0);
  const contentRoom = () =>
    width -
    Math.max(labelOffset, identity()) -
    metrics.reduce((sum, column) => sum + span(column), 0) -
    (wanted ? 2 : 0);
  const total = metrics.find(({ key }) => key === "total");
  // Don't drop a model that fits under the summary or only costs us Total.
  if (identity() > labelOffset && contentRoom() + (total ? span(total) : 0) < wanted) model = 0;
  let shortNames: ReadonlyMap<string, string> | undefined;
  for (const key of ["total", "context", "elapsed", "cost", "turns"] as const) {
    const deficit = wanted - contentRoom();
    if (deficit <= 0) break;
    // Shorten names only if that saves the remaining figures. Otherwise
    // drop the column and try again with the full names.
    if (
      key !== "total" &&
      key !== "context" &&
      name - deficit >= 12 &&
      identity() - deficit >= labelOffset
    ) {
      const narrower = name - deficit;
      const labels = new Map(rows.map(({ name }) => [name, clipName(name, narrower, rows)]));
      if (new Set(labels.values()).size === labels.size) {
        shortNames = labels;
        name = narrower;
        break;
      }
    }
    metrics = metrics.filter((column) => column.key !== key);
  }
  // The turn clock normally grows inside its label. Without labels, use only spare cells.
  if (!labelOffset) {
    const turn = metrics.find(({ key }) => key === "turnClock");
    if (turn && turn.width < LIVE_CLOCK_WIDTH)
      turn.width += Math.min(LIVE_CLOCK_WIDTH - turn.width, Math.max(0, contentRoom() - wanted));
  }
  // Reserve the extra cell for ≥$10.00 only if it costs no column or preferred task space.
  const runCost = metrics.find(({ key }) => key === "cost");
  if (
    runCost?.width === LIVE_RUN_COST_MIN &&
    contentRoom() > wanted &&
    rows.some(({ cells }) => cells.cost.reserve)
  )
    runCost.width++;
  const room = contentRoom();
  if (wanted && room < Math.min(wanted, "Task".length)) return undefined;
  const fitsFacts = (style: TaskStyle) =>
    rows.every(
      (row) => visibleWidth(taskSuffix(row, plainTheme, style, 0, SHORT_LIMIT_SUFFIX)) <= room,
    );
  const taskStyle = room >= wanted ? 0 : TASK_STYLES.find(fitsFacts);
  if (taskStyle === undefined) return undefined;
  const task = wanted ? room : 0;
  const gap = identity() - labelOffset;
  return {
    name,
    shortNames,
    tag,
    model,
    afterIdentity: " ".repeat(Math.max(0, -gap)),
    labels() {
      if (!labelOffset) return "";
      return (
        " ".repeat(Math.max(0, gap)) +
        metrics.map((column) => leadingSpace(column.label, column) + column.label).join("") +
        (task ? "  Task" : "")
      );
    },
    task,
    taskStyle,
    metrics,
  };
}

// Other pages need a task budget only when their names might collide with a visible one.
export function inlineLayout(rows: readonly WidgetRow[], width: number) {
  const plans = new Map<WidgetRow, ReturnType<typeof planInline>>();
  const plan = (row: WidgetRow) => {
    let result = plans.get(row);
    if (!result) {
      result = planInline(row, width);
      plans.set(row, result);
    }
    return result;
  };
  const nameWidth = (row: WidgetRow) => plan(row).nameWidth;
  return (row: WidgetRow) => {
    const current = plan(row);
    return { ...current, shortName: clipName(row.name, current.nameWidth, rows, nameWidth) };
  };
}

function planInline(row: WidgetRow, width: number) {
  const { run, name, tag, description } = row;
  const wantedName = Math.min(8, visibleWidth(name));
  const minimumName = Math.min(3, wantedName);
  const clock = row.cells.turnClock.text;
  let clockRoom = clock ? visibleWidth(` · ${clock}`) : 0;
  const hasFacts = attentionText(row, plainTheme, 2, 0) !== "";
  const gapRoom = hasFacts ? 2 : 3;
  let limit = run.limit_reached ? SHORT_LIMIT_SUFFIX : "";
  const suffixWidth = (style: TaskStyle, detail = 0, marker = limit): number =>
    visibleWidth(taskSuffix(row, plainTheme, style, detail, marker));
  let minimumSuffix = suffixWidth(2);
  let tagRoom = tag ? visibleWidth(` (${tag})`) : 0;
  const requiredGap = (): number => (minimumSuffix ? gapRoom : 0);
  // A clock is useful telemetry, never a reason to cut a count or the name.
  // Shorten facts before a nickname/tag, and drop the clock before either.
  const room = width - ICON_ROOM;
  if (room - tagRoom - clockRoom - wantedName - requiredGap() < minimumSuffix) clockRoom = 0;
  if (room - tagRoom - minimumName - clockRoom - requiredGap() < minimumSuffix) tagRoom = 0;
  if (room - minimumName - clockRoom - requiredGap() < minimumSuffix) {
    limit = "";
    minimumSuffix = suffixWidth(2);
  }
  if (room < minimumName || room - minimumName - clockRoom - requiredGap() < minimumSuffix) {
    // Keep the real lifecycle glyph and, if it fits, the earlier task's whole
    // question marker. Do not clip a numeric fact or half a parenthetical.
    const marker = run.reopenedQuestionTask === undefined ? "" : ` #${run.reopenedQuestionTask}?`;
    const earlier = visibleWidth(marker) < width ? marker : "";
    return { earlier, nameWidth: Math.max(0, Math.min(32, room - visibleWidth(earlier))) };
  }
  const factsRoom = room - tagRoom - wantedName - clockRoom - gapRoom;
  const taskStyle = TASK_STYLES.find((style) => suffixWidth(style) <= factsRoom) ?? 2;
  const preferred = planTask(row, factsRoom, taskStyle, false);
  const detailRoom = preferred?.detailRoom ?? 0;
  const marker = preferred?.limit ?? limit;
  const suffixRoom = suffixWidth(taskStyle, detailRoom, marker);
  // Optional title space is computed only AFTER the wanted name, never from
  // the smaller emergency nickname floor. No readable prefix means no title.
  const titleReserve = preferred?.title ? readableMinimum(description) : 0;
  const taskReserve =
    (suffixRoom || titleReserve ? gapRoom : 0) +
    suffixRoom +
    titleReserve +
    (suffixRoom && titleReserve ? 1 : 0);
  const nameWidth = Math.min(32, Math.max(minimumName, room - tagRoom - clockRoom - taskReserve));
  return { nameWidth, tagRoom, clockRoom, hasFacts, gapRoom, taskStyle, suffixRoom, titleReserve };
}

export function renderHeader(
  row: WidgetRow,
  icon: string,
  running: boolean,
  theme: Theme,
  width: number,
  layout: WidgetLayout,
): string {
  width = Math.max(0, Math.floor(width));
  if (!(width > 0)) return "";
  const { name, tag, model, description } = row;
  const tint = running ? "text" : "muted";
  const paintName = (text: string) => theme.fg("accent", running ? theme.bold(text) : text);
  if (typeof layout !== "function") {
    const columns = layout;
    const shortName = columns.shortNames?.get(name) ?? clipPlainText(name, columns.name);
    const head =
      `${icon} ${pad(paintName(shortName), columns.name)}` +
      (columns.tag ? `  ${pad(theme.fg("dim", tag), columns.tag)}` : "") +
      (columns.model ? `  ${pad(theme.fg("dim", model), columns.model)}` : "");
    return (
      head +
      columns.afterIdentity +
      columns.metrics
        .map((column) => {
          const { key } = column;
          const { text, color } = row.cells[key];
          const value = text || (key === "total" || key === "turnClock" ? "" : "—");
          return leadingSpace(value, column) + (value && paintFigure(theme, color, value));
        })
        .join("") +
      (columns.task ? "  " + taskText(row, theme, tint, columns.task, columns.taskStyle) : "")
    );
  }

  const plan = layout(row);
  const { shortName } = plan;
  if (plan.earlier !== undefined) {
    const prefix = plan.earlier ? icon + theme.fg("warning", plan.earlier) : icon;
    return shortName ? `${prefix} ${paintName(shortName)}` : truncateToWidth(prefix, width, "");
  }
  const { taskStyle, titleReserve, suffixRoom, gapRoom } = plan;
  const separator = theme.fg("dim", " · ");
  const taskGap = plan.hasFacts ? "  " : theme.fg("dim", " → ");
  const tagText = plan.tagRoom ? ` ${theme.fg("dim", `(${tag})`)}` : "";
  const clock = row.cells.turnClock;
  const clockText = plan.clockRoom ? separator + paintFigure(theme, clock.color, clock.text) : "";
  const head = `${icon} ${paintName(shortName)}${tagText}${clockText}`;
  // The clock is already in the heading; Total is part of the inline cost.
  const figures = new Map<Metric, string>();
  for (const { key } of METRICS) {
    if (key === "turnClock" || key === "total") continue;
    const cell = row.cells[key];
    const text = cell.inline ?? cell.text;
    if (text) figures.set(key, separator + paintFigure(theme, cell.color, text));
  }
  const minimumTitle = width >= 48 ? Math.min(12, visibleWidth(description)) : titleReserve;
  const taskMinimum = suffixRoom + minimumTitle + (suffixRoom && minimumTitle ? 1 : 0);
  const renderMetrics = () => [...figures.values()].join("");
  let metrics = renderMetrics();
  const fits = () => visibleWidth(head + metrics) + gapRoom + taskMinimum <= width;
  // Shorten cost before dropping whole figures. Elevated figures yield last.
  const cost = row.cells.cost;
  if (cost.short !== cost.inline && !fits()) {
    if (cost.short) figures.set("cost", separator + paintFigure(theme, cost.color, cost.short));
    else figures.delete("cost");
    metrics = renderMetrics();
  }
  const optionalOrder: Metric[] = ["context", "turns", "elapsed", "cost"];
  const elevated = (key: Metric) => Number(!!row.cells[key].elevated);
  for (const key of optionalOrder.sort((a, b) => elevated(a) - elevated(b))) {
    if (fits()) break;
    if (figures.delete(key)) metrics = renderMetrics();
  }
  const allocation = model ? ` ${theme.fg("dim", `[${model}]`)}` : "";
  const wantedTitle = Math.min(24, visibleWidth(description));
  const wantedTask = Math.max(24, suffixRoom + wantedTitle + (suffixRoom && wantedTitle ? 1 : 0));
  const allocationText =
    width - visibleWidth(head + allocation + metrics) - gapRoom >= wantedTask ? allocation : "";
  const room = width - visibleWidth(head + allocationText + metrics) - gapRoom;
  const body = taskText(row, theme, tint, room, taskStyle);
  return head + allocationText + metrics + (body ? taskGap + body : "");
}
