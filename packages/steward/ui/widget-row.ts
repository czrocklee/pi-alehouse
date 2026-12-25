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

export interface HeaderState {
  text: string;
  color: string;
  detail?: string;
  compact?: string;
}
/** Lifecycle state and reached-limit observations are independent: a soft-limit
 * wrap-up can still be running, ask a question, fail or be stopped. */
export function headerState(run: WidgetRun): HeaderState | undefined {
  if (run.status === "completed" || (run.status === "running" && !run.finishing)) return;
  const { label, compact, color } = runPresentation(run.status, 0, run.finishing, !!run.question);
  return run.status === "failed"
    ? { text: label, color, detail: run.error ?? run.reason }
    : { text: label, compact, color };
}
const plainTheme: Theme = { fg: (_color, text) => text, bold: (text) => text };
const METRICS = [
  { key: "turns", label: "Turns" },
  { key: "turnClock", label: "This turn" },
  { key: "context", label: "Ctx" },
  { key: "cost", label: "Run" },
  { key: "total", label: "Total" },
  { key: "elapsed", label: "Time" },
] as const;
type Metric = (typeof METRICS)[number]["key"];
interface Cell {
  text: string;
  color: FigureColor;
  /** Space for a live figure to grow without moving the next column. */
  reserve?: number;
  /** Self-contained wording when the roster has no column headings. */
  inline?: string;
  short?: string;
}
export interface WidgetColumns {
  name: number;
  shortNames?: ReadonlyMap<string, string>;
  tag: number;
  model: number;
  afterIdentity: string;
  labels: string;
  task: number;
  taskStyle: 0 | 1 | 2;
  metrics: { key: Metric; width: number }[];
}
export type WidgetLayout = WidgetColumns | { inline: readonly WidgetRow[] };
/** Detached, paint-local pure values. Width allocation and drawing reuse the
 * same observations instead of recomputing every metric in both passes. */
export interface WidgetRow {
  run: WidgetRun;
  headerClock: boolean;
  name: string;
  tag: string;
  model: string;
  description: string;
  state?: HeaderState;
  occupancy: ReturnType<typeof formatContext>["level"];
  cells: Record<Metric, Cell>;
}

/** Preserve severity order within the suffix; complete facts take allocation
 * priority over optional title/spec/telemetry. */
function attentionText(
  run: WidgetRun,
  state: HeaderState | undefined,
  theme: Theme,
  compact: 0 | 1 | 2,
  detailRoom = 60,
): string {
  const signals: string[] = [];
  if (run.has_run_warnings)
    signals.push(theme.fg("error", compact === 0 ? "run warning" : compact === 1 ? "warn" : "!"));
  if (run.pending_updates > 0)
    signals.push(
      theme.fg("warning", `${run.pending_updates}${compact === 2 ? "pend" : " pending"}`),
    );
  if (state) {
    const cause =
      compact === 0 && state.detail ? readableText(singleLineText(state.detail), detailRoom) : "";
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
  const state = headerState(run);
  const clock = headerClock ? turnClock(run) : undefined;
  const turns = formatTurns(run.turns, run.max_turns);
  const cost = widgetCosts(run.cost, run.cost_partial, run.agent_cost);
  const live = active(run);
  // An Agent total can temporarily become a floor before the first quote.
  // Allow for its mark even when the price is exact or duplicates the Run.
  const liveTotal = live && (cost.total || (cost.earlier ? cost.run : ""));
  return {
    run,
    headerClock: clock !== undefined,
    name,
    tag,
    model: runModel(run.model, run.effort),
    description: singleLineText(run.description),
    state,
    occupancy: context.level,
    cells: {
      turns: {
        text: turns.slice(GLYPHS.turns.length),
        inline: turns,
        color: turnsTint(run.turns, run.max_turns),
        reserve: live ? Math.max(7, String(run.max_turns).length * 2 + 1) : 0,
      },
      turnClock: { text: clock?.text ?? "", color: clock?.color ?? "dim" },
      context: {
        text: observation ? context.text : "",
        inline: observation ? `ctx ${context.text}` : "",
        color: context.color,
        reserve: live && observation ? 4 : 0,
      },
      cost: {
        text: cost.run,
        inline: cost.text,
        short: cost.short,
        color: "text",
        reserve: live && cost.run ? (cost.runFloor ? 7 : 6) : 0,
      },
      total: {
        text: cost.total,
        color: "dim",
        reserve: liveTotal ? Math.max(7, visibleWidth(liveTotal) + (cost.totalFloor ? 0 : 1)) : 0,
      },
      elapsed: { text: runElapsed(run), color: "dim", reserve: live ? 6 : 0 },
    },
  };
}
const LIMIT_SUFFIX = "(turn limit reached)";
const SHORT_LIMIT_SUFFIX = "(limit)";
/** Facts belong to this task, never to a separately padded roster column. */
function taskSuffix(
  row: WidgetRow,
  theme: Theme,
  style: 0 | 1 | 2,
  detailRoom: number,
  limit = LIMIT_SUFFIX,
  state = row.state,
): string {
  const attention = attentionText(row.run, state, theme, style, detailRoom);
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
  const width = visibleWidth(text);
  return width <= 4 ? width : 5;
};
function preferredTaskWidth(row: WidgetRow): number {
  // Reserve up to 24 cells for the title alone, before attention notes.
  const title = Math.min(24, visibleWidth(row.description));
  const suffix = visibleWidth(taskSuffix(row, plainTheme, 0, 60));
  if (!title && !suffix) return 0;
  return Math.max("Task".length, title + suffix + (title && suffix ? 1 : 0));
}

/** One row's actual task budget, shared by measurement and painting. The
 * complete short limit participates in fit before facts/cause are shortened;
 * it can disappear only as a whole when even that marker cannot fit. */
function planTask(
  row: WidgetRow,
  width: number,
  style: 0 | 1 | 2,
  state = row.state,
  allowOmitLimit = true,
) {
  const suffixWidth = (detail: number, limit: string): number =>
    visibleWidth(taskSuffix(row, plainTheme, style, detail, limit, state));
  const cause = style === 0 && state?.detail ? singleLineText(state.detail) : "";
  const maximumDetail = Math.min(60, visibleWidth(cause));
  const minimumDetail = readableMinimum(cause);
  const minimumTitle = readableMinimum(row.description);
  let limit = row.run.limit_reached ? LIMIT_SUFFIX : "";
  const titleGap = minimumTitle ? minimumTitle + (suffixWidth(maximumDetail, limit) ? 1 : 0) : 0;
  if (row.run.limit_reached && suffixWidth(maximumDetail, limit) + titleGap > width)
    limit = SHORT_LIMIT_SUFFIX;
  if (suffixWidth(0, limit) > width) {
    if (!allowOmitLimit) return undefined;
    limit = "";
  }
  const base = suffixWidth(0, limit);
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
  const suffix = suffixWidth(detailRoom, limit);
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
  style: 0 | 1 | 2 = 0,
  state = row.state,
): string {
  const plan = planTask(row, width, style, state);
  if (!plan) return "";
  const suffix = taskSuffix(row, theme, style, plan.detailRoom, plan.limit, state);
  return (
    (plan.title ? theme.fg(tint, plan.title) : "") + (plan.title && suffix ? " " : "") + suffix
  );
}

// Only cut the middle when a prefix would identify more than one Agent.
function clipName(text: string, width: number, rows: readonly WidgetRow[]): string {
  const length = visibleWidth(text);
  if (length <= width) return text;
  const prefix = clipPlainText(text, width);
  if (width < 5) return prefix;
  const unique = (head: string, tail: string) => {
    const stem = head.slice(0, -1);
    return !rows.some(({ name }) => name !== text && name.startsWith(stem) && name.endsWith(tail));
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
const leadingSpace = (text: string, width: number): string =>
  " ".repeat(2 + Math.max(0, width - visibleWidth(text)));

/** The caller supplies painted compact headers or the complete expanded roster.
 * One geometry spans those rows; task facts and a fallback turn clock never
 * yield to optional model/context columns. */
export function widgetColumns(
  rows: readonly WidgetRow[],
  width: number,
  headingWidth = 0,
): WidgetColumns | undefined {
  if (!Number.isFinite(width) || width < 80 || rows.length === 0) return undefined;
  let name = Math.min(24, Math.max(...rows.map((row) => visibleWidth(row.name))));
  const tag = Math.max(...rows.map((row) => visibleWidth(row.tag)));
  let model = Math.max(...rows.map((row) => visibleWidth(row.model)));
  let metrics = METRICS.flatMap(({ key, label }) => {
    let value = 0;
    for (const { cells } of rows) {
      const { text, reserve = 0 } = cells[key];
      value = Math.max(value, visibleWidth(text), reserve);
    }
    return value ? [{ key, label, width: Math.max(value, label.length) }] : [];
  });
  const wanted = Math.max(...rows.map(preferredTaskWidth));
  // The disclosure and status summary own the left of the heading. Never
  // drop a status to fit a column label above a short identity.
  const identity = () => 2 + name + (tag ? tag + 2 : 0) + (model ? model + 2 : 0);
  const contentRoom = () =>
    width -
    Math.max(headingWidth, identity()) -
    metrics.reduce((sum, column) => sum + column.width + 2, 0) -
    (wanted ? 2 : 0);
  const total = metrics.find(({ key }) => key === "total");
  // Don't drop a model that fits under the summary or only costs us Total.
  if (identity() > headingWidth && contentRoom() + (total ? total.width + 2 : 0) < wanted)
    model = 0;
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
      identity() - deficit >= headingWidth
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
  const room = contentRoom();
  if (wanted && room < "Task".length) return undefined;
  const fitsFacts = (style: 0 | 1 | 2) =>
    rows.every(
      (row) => visibleWidth(taskSuffix(row, plainTheme, style, 0, SHORT_LIMIT_SUFFIX)) <= room,
    );
  const taskStyle = room >= wanted ? 0 : ([0, 1, 2] as const).find(fitsFacts);
  if (taskStyle === undefined) return undefined;
  const task = wanted ? room : 0;
  const gap = identity() - headingWidth;
  const labels =
    " ".repeat(Math.max(0, gap)) +
    metrics.map(({ label, width }) => leadingSpace(label, width) + label).join("") +
    (task ? "  Task" : "");
  return {
    name,
    shortNames,
    tag,
    model,
    afterIdentity: " ".repeat(Math.max(0, -gap)),
    labels,
    task,
    taskStyle,
    metrics,
  };
}

export function renderHeader(
  run: WidgetRun,
  icon: string,
  state: HeaderState | undefined,
  running: boolean,
  theme: Theme,
  width: number,
  layout?: WidgetLayout | null,
  row = prepareWidgetRow(run),
): string {
  width = Math.max(0, Math.floor(width));
  if (!(width > 0)) return "";
  const { name, tag, model, description } = row;
  const tint = running ? "text" : "muted";
  const paintName = (text: string) => theme.fg("accent", running ? theme.bold(text) : text);
  if (layout && "metrics" in layout) {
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
        .map(({ key, width }) => {
          const { text, color } = row.cells[key];
          const value = text || (key === "total" || key === "turnClock" ? "" : "—");
          return leadingSpace(value, width) + (value && paintFigure(theme, color, value));
        })
        .join("") +
      (columns.task
        ? "  " + taskText(row, theme, tint, columns.task, columns.taskStyle, state)
        : "")
    );
  }

  const inlineName = (room: number) => clipName(name, Math.min(32, room), layout?.inline ?? []);
  const separator = theme.fg("dim", " · ");
  const wantedName = Math.min(8, visibleWidth(name));
  const minimumName = Math.min(3, wantedName);
  const iconRoom = visibleWidth(icon) + 1;
  const clockCell = row.cells.turnClock;
  let clockText = clockCell.text
    ? separator + paintFigure(theme, clockCell.color, clockCell.text)
    : "";
  const hasFacts = attentionText(run, state, plainTheme, 2, 0) !== "";
  const taskGap = hasFacts ? "  " : theme.fg("dim", " → ");
  const gapRoom = visibleWidth(taskGap);
  let limit = run.limit_reached ? SHORT_LIMIT_SUFFIX : "";
  const suffixWidth = (style: 0 | 1 | 2, detail = 0, marker = limit): number =>
    visibleWidth(taskSuffix(row, plainTheme, style, detail, marker, state));
  let minimumSuffix = suffixWidth(2);
  let tagText = tag ? ` ${theme.fg("dim", `(${tag})`)}` : "";
  const requiredGap = (): number => (minimumSuffix ? gapRoom : 0);
  // A clock is useful telemetry, never a reason to cut a count or the name.
  // Shorten facts before a nickname/tag, and drop the clock before either.
  if (
    width - iconRoom - visibleWidth(tagText + clockText) - wantedName - requiredGap() <
    minimumSuffix
  )
    clockText = "";
  const clockRoom = visibleWidth(clockText);
  if (
    width - iconRoom - visibleWidth(tagText) - minimumName - clockRoom - requiredGap() <
    minimumSuffix
  )
    tagText = "";
  if (width - iconRoom - minimumName - clockRoom - requiredGap() < minimumSuffix) {
    limit = "";
    minimumSuffix = suffixWidth(2);
  }
  if (
    width < iconRoom + minimumName ||
    width - iconRoom - minimumName - clockRoom - requiredGap() < minimumSuffix
  ) {
    // Keep the real lifecycle glyph and, if it fits, the earlier task's whole
    // question marker. Do not clip a numeric fact or half a parenthetical.
    const earlier = run.reopenedQuestionTask === undefined ? "" : ` #${run.reopenedQuestionTask}?`;
    const prefix =
      earlier && visibleWidth(icon) + visibleWidth(earlier) <= width
        ? icon + theme.fg("warning", earlier)
        : icon;
    const label = inlineName(Math.max(0, width - visibleWidth(prefix) - 1));
    return label ? `${prefix} ${paintName(label)}` : truncateToWidth(prefix, width, "");
  }
  const factsRoom = width - iconRoom - visibleWidth(tagText) - wantedName - clockRoom - gapRoom;
  const taskStyle = ([0, 1, 2] as const).find((style) => suffixWidth(style) <= factsRoom) ?? 2;
  const preferred = planTask(row, factsRoom, taskStyle, state, false);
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
  const availableName = width - iconRoom - visibleWidth(tagText) - clockRoom - taskReserve;
  const shortName = inlineName(Math.max(minimumName, availableName));
  const head = `${icon} ${paintName(shortName)}${tagText}${clockText}`;
  let cells = METRICS.filter(({ key }) => key !== "turnClock" && key !== "total")
    .map(({ key }) => ({
      key,
      ...row.cells[key],
      text: row.cells[key].inline ?? row.cells[key].text,
    }))
    .filter((cell) => cell.text);
  const renderMetrics = (): string =>
    cells.length
      ? separator + cells.map((cell) => paintFigure(theme, cell.color, cell.text)).join(separator)
      : "";
  const minimumTitle = width >= 48 ? Math.min(12, visibleWidth(description)) : titleReserve;
  const taskMinimum = suffixRoom + minimumTitle + (suffixRoom && minimumTitle ? 1 : 0);
  const elevated = (key: Metric): boolean =>
    (key === "context" && row.occupancy !== undefined) ||
    (key === "turns" && turnsElevated(run.turns, run.max_turns));
  const fits = (): boolean => width - visibleWidth(head + renderMetrics()) - gapRoom >= taskMinimum;
  // The Agent's total yields first, then whole figures.
  if (!fits())
    cells = cells
      .map((cell) => ({ ...cell, text: cell.short ?? cell.text }))
      .filter((cell) => cell.text);
  const optionalOrder: Metric[] = ["context", "turns", "elapsed", "cost"];
  for (const key of [
    ...optionalOrder.filter((key) => !elevated(key)),
    ...optionalOrder.filter(elevated),
  ]) {
    if (fits()) break;
    cells = cells.filter((cell) => cell.key !== key);
  }
  const metrics = renderMetrics();
  const allocation = model ? ` ${theme.fg("dim", `[${model}]`)}` : "";
  const wantedTitle = Math.min(24, visibleWidth(description));
  const wantedTask = Math.max(24, suffixRoom + wantedTitle + (suffixRoom && wantedTitle ? 1 : 0));
  const allocationText =
    width - visibleWidth(head + allocation + metrics) - gapRoom >= wantedTask ? allocation : "";
  const room = width - visibleWidth(head + allocationText + metrics) - gapRoom;
  const body = taskText(row, theme, tint, room, taskStyle, state);
  return head + allocationText + metrics + (body ? taskGap + body : "");
}
