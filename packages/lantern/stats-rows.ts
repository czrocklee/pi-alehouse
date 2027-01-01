import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { joinGroups, panelChrome } from "../joinery/controls.ts";
import {
  formatAge,
  formatClock,
  formatCost,
  formatDuration,
  formatTokens,
} from "../joinery/format.ts";
import {
  hasObservationGaps,
  selectRecentErrors,
  type ActivityStats,
  type RecentError,
  type SessionModelStats,
  type SessionStatsSnapshot,
  type SessionToolStats,
} from "./session-stats.ts";
import type { SourceStatsSnapshot } from "./source-stats.ts";
import { collisionTags, nonNegative, sanitizeSingleLine } from "./stats-model-projection.ts";

/** Main wall time and cumulative source time are deliberately separate. */
export interface StatsDashboardSnapshot extends SessionStatsSnapshot {
  sources?: SourceStatsSnapshot;
}

/** The small structural subset of Pi's theme the view needs. */
export type StatsTheme = Pick<Theme, "fg" | "bold" | "bg"> & Partial<Pick<Theme, "underline">>;
export type Tab = 0 | 1 | 2;
type ThemeColor = Parameters<Theme["fg"]>[0];

/** Pi supplies a live theme getter, including while painting the notes. */
type Palette = { readonly theme: StatsTheme };

const ATTACHED_SOURCES = "Attached sources";
const SHORT_SOURCES = "Sources";
const sourceSectionTitle = (width: number): string =>
  width < visibleWidth(ATTACHED_SOURCES) ? SHORT_SOURCES : ATTACHED_SOURCES;

/** Columns between table cells, and the indent of rows under a section title. */
const GAP = 2;
const INDENT = "  ";
/** Columns between Overview tables placed side by side. */
const BLOCK_GAP = 4;
/** Give up optional columns before cutting names below this width. */
const MIN_KEY = 20;
// Reserve room for ordinary clock changes before packing tables into bands.
const CLOCK_WIDTH = "12h34m".length;
const AGE_WIDTH = "59s ago".length;
/** A figure that does not apply here, unlike `?`, which nobody reported. */
const NONE = "—";
const LEGEND =
  "? was not reported, 0 is an observed zero and — does not apply. A name marked ! misses some of its data.";
const TOOL_TIME_LEGEND = "Some tool calls were not timed; ≥ is a lower bound.";
const TOOL_TRACKING_NOTE =
  "Some tool calls were not tracked; tool rows omit ambiguous calls, including their errors and timing.";
const ACTIVE_TOOLS_NOTE = "Tools Σ excludes running calls. Their age includes any approval wait.";
const ERROR_LEGEND =
  "! marks an active warning. A cleared one stays in the list without it; clearing does not confirm result delivery.";
/** Recent errors: the message is why anyone looks, so it gets the room. */
const ERROR_LINES = 3;
const ERROR_MESSAGE_MAX = 72;
const ERROR_MESSAGE_MIN = 24;
const ERROR_MODEL_MAX = 32;
const ERROR_WHERE_MAX = 20;

/** Bare figure for a `tok/s` column; the unit lives in the header. */
const formatRate = (value: unknown): string => {
  const tps = nonNegative(value);
  if (tps === undefined) return "?";
  if (tps >= 100) return `${Math.round(tps)}`;
  return tps.toFixed(tps >= 10 ? 1 : 2);
};

// Older complete snapshots imply every call was timed; a partial snapshot
// without the count cannot support a mean, even with a positive timing sum.
const timedToolCalls = (entry: SessionToolStats): number | undefined =>
  nonNegative(entry.timedCalls) ?? (entry.partial ? undefined : nonNegative(entry.calls));
const toolTimingIncomplete = (entry: SessionToolStats): boolean =>
  (timedToolCalls(entry) ?? 0) < (nonNegative(entry.calls) ?? 0);

function toolTotal(scope: ActivityStats): string {
  return formatDuration(scope.toolMs, {
    partial: scope.toolTrackingPartial || scope.tools.some(toolTimingIncomplete),
  });
}

/** A rate or mean over a subset is not a lower bound on the full sample. */
function sampled(text: string, samples: number, count: number, reserveMark = false): string {
  if (text === "?") return text;
  if (samples > 0 && samples < count) return `≈${text}`;
  return reserveMark ? ` ${text}` : text;
}

const HEALTH = {
  busy: { mark: "●", words: "busy", color: "accent" },
  waiting: { mark: "?", words: "waiting", color: "warning" },
  error: { mark: "✗", words: "error", color: "error" },
  idle: { mark: "○", words: "idle", color: "dim" },
  unknown: { mark: "○", words: "no activity yet", color: "dim" },
} as const;

/** Activity and attention, not a score. Without words, the footer's mark. */
export function healthLabel(
  theme: Pick<Theme, "fg">,
  health: SessionStatsSnapshot["health"],
  words = true,
): string {
  const { mark, words: label, color } = HEALTH[health];
  return theme.fg(color, words ? `${mark} ${label}` : mark);
}

/** A real zero recedes, so the rows that did fail stand out. */
const errorTone = (value: unknown): ThemeColor | undefined => {
  const errors = nonNegative(value);
  return errors === undefined ? undefined : errors > 0 ? "error" : "dim";
};

// Pi clips each ANSI run separately. Keep an orphan emoji modifier's two
// cells inside its own run so it cannot borrow the gutter and shift the frame.
const oneLine = (value: unknown): string =>
  sanitizeSingleLine(value).replace(/^(\p{Emoji_Modifier})/u, "  $1");

const padEnd = (text: string, size: number): string =>
  text + " ".repeat(Math.max(0, size - visibleWidth(text)));

const padStart = (text: string, size: number): string =>
  " ".repeat(Math.max(0, size - visibleWidth(text))) + text;

const list = <T>(value: readonly T[] | undefined): readonly T[] =>
  Array.isArray(value) ? (value as readonly T[]) : [];

/** Word wrap, hard-break what is still too wide, and end a cut message in "…". */
function wrapLines(text: string, width: number, max: number): string[] {
  if (!text || width <= 0) return [];
  const lines = wrapTextWithAnsi(text, width);
  if (lines.length <= max) return lines;
  const kept = lines.slice(0, max);
  kept[max - 1] = stripVTControlCharacters(truncateToWidth(`${kept[max - 1]!}…`, width, "…"));
  return kept;
}

/** After the name of a row that misses some of its data. */
const PARTIAL = " !";
/** A row name with an optional provider prefix to distinguish namesakes. */
interface RowKey {
  name: string;
  prefix?: string;
  partial?: boolean;
  reservePartial?: boolean;
}

interface Column<Row> {
  header: string;
  /** Use a whole shorter header before the name column starts clipping. */
  shortHeader?: string;
  /** Space for live figures that grow between paints. */
  reserve?: number;
  /** Lower numbers give way first on a narrow terminal; 0 never does. */
  drop: number;
  cell: (row: Row) => string;
  /** Text by default. A figure that was not reported is always dim. */
  tone?: (row: Row) => ThemeColor | undefined;
}

interface Section<Row> {
  /** Untitled, the rows sit directly under the header, without an indent. */
  title?: string;
  rows: readonly Row[];
  empty?: string;
}

interface Grid<Row> {
  /** Header of the name column, or with `titled` the name of the whole table. */
  header: string;
  titled?: boolean;
  key: (row: Row) => RowKey;
  columns: readonly Column<Row>[];
  sections: readonly Section<Row>[];
}

function keyLabel(key: RowKey, prefixed: boolean): string {
  const mark = key.partial || key.reservePartial ? PARTIAL : "";
  return `${prefixed && key.prefix ? key.prefix : ""}${key.name}${mark}`;
}

function keyCell(
  theme: StatsTheme,
  key: RowKey,
  room: number,
  prefixed: boolean,
  tag: string,
): string {
  if (room <= 0) return "";
  const mark = key.partial ? PARTIAL : "";
  const space = room - mark.length;
  // The prefix may be all that tells two rows apart: it is cut last.
  const prefix = truncateToWidth(tag + (prefixed ? (key.prefix ?? "") : ""), space, "…");
  const name = truncateToWidth(key.name, Math.max(0, space - visibleWidth(prefix)), "…");
  const used = visibleWidth(prefix) + visibleWidth(name) + mark.length;
  return (
    (prefix ? theme.fg("dim", prefix) : "") +
    theme.fg("text", name) +
    (mark ? theme.fg("warning", mark) : "") +
    " ".repeat(Math.max(0, room - used))
  );
}

/**
 * Left-aligned names, right-aligned figures, one row per entry. Sizes come
 * from the plain cell text before any color is applied. Drop columns and
 * shorten names, but never let the frame clip a figure.
 */
function grid<Row>(theme: StatsTheme, width: number, table: Grid<Row>): string[] {
  const sections = table.sections.map((section) => {
    const indent = section.title ? INDENT : "";
    const rows = section.rows.map((row) => ({
      row,
      indent,
      key: table.key(row),
      cells: table.columns.map((column) => column.cell(row)),
    }));
    return { section, indent, rows };
  });
  const entries = sections.flatMap(({ rows }) => rows);
  let shown = table.columns.map(({ header, shortHeader, reserve = 0, drop, tone }, index) => {
    const content = entries.reduce(
      (max, { cells }) => Math.max(max, visibleWidth(cells[index]!)),
      reserve,
    );
    const size = Math.max(content, visibleWidth(header));
    return { index, header, shortHeader, content, size, drop, tone };
  });
  const figures = (): number => shown.reduce((sum, column) => sum + GAP + column.size, 0);
  // Only as wide as the longest name: figures sit next to what they describe
  // instead of drifting to the far edge of a wide terminal.
  const wanted = (prefixed: boolean): number =>
    entries.reduce(
      (max, { key, indent }) =>
        Math.max(max, indent.length + visibleWidth(keyLabel(key, prefixed))),
      visibleWidth(table.header),
    );
  // All rows or none: a prefix on only the rows short enough for one would
  // read as a difference between them. Same names in one section are told
  // apart only by it, so then optional columns give way to it instead.
  const ambiguous = sections.some(
    ({ rows }) => new Set(rows.map(({ key }) => key.name)).size < rows.length,
  );
  const prefixedWidth = wanted(true);
  const baseWidth = ambiguous ? prefixedWidth : wanted(false);
  if (baseWidth + figures() > width) {
    for (const column of shown) {
      if (column.shortHeader === undefined) continue;
      column.header = column.shortHeader;
      column.size = Math.max(column.content, visibleWidth(column.header));
    }
  }
  const prefixed = ambiguous || prefixedWidth + figures() <= width;
  const nameWidth = prefixed ? prefixedWidth : baseWidth;
  const prefixRoom = ambiguous
    ? entries.reduce((max, { key }) => Math.max(max, visibleWidth(key.prefix ?? "")), 0)
    : 0;
  const optional = shown.filter((column) => column.drop > 0).sort((a, b) => a.drop - b.drop);
  for (const victim of optional) {
    if (Math.min(nameWidth, MIN_KEY + prefixRoom) + figures() <= width) break;
    shown = shown.filter((column) => column !== victim);
  }
  const keyWidth = Math.min(nameWidth, width - figures());
  // A Pi-clamped overlay can be narrower than its minimum. Leave room for
  // the section indent, a recognizable name and a possible partial mark.
  if (keyWidth < Math.min(nameWidth, INDENT.length + 3 + PARTIAL.length))
    return [theme.fg("muted", truncateToWidth(`${table.header}: enlarge terminal.`, width, "…"))];
  const gap = " ".repeat(GAP);

  const head = padEnd(truncateToWidth(table.header, keyWidth, "…"), keyWidth);
  const columns = shown.map(({ header, size }) => gap + padStart(header, size)).join("");
  const lines = [
    table.titled
      ? theme.bold(head) + panelChrome.columnHeader(theme, columns)
      : panelChrome.columnHeader(theme, head + columns),
  ];
  for (const { section, indent, rows } of sections) {
    if (section.title) lines.push(theme.bold(section.title));
    if (rows.length === 0 && section.empty) lines.push(indent + theme.fg("muted", section.empty));
    const room = keyWidth - indent.length;
    const tags = collisionTags(
      rows.map(({ key }) => {
        const label = (prefixed ? (key.prefix ?? "") : "") + key.name;
        const space = room - (key.partial || key.reservePartial ? PARTIAL.length : 0);
        return stripVTControlCharacters(truncateToWidth(label, space, "…"));
      }),
    );
    for (const [index, { row, key, cells }] of rows.entries()) {
      lines.push(
        indent +
          keyCell(theme, key, room, prefixed, tags[index]!) +
          shown
            .map(({ index, size, tone }) => {
              const text = cells[index]!;
              const color = text === NONE || text === "?" ? "dim" : (tone?.(row) ?? "text");
              return gap + theme.fg(color, padStart(text, size));
            })
            .join(""),
      );
    }
  }
  return lines;
}

/** Small tables side by side while they fit, wrapping to a new band below. */
function beside(blocks: readonly string[][], width: number): string[] {
  const lines: string[] = [];
  let band: { block: string[]; width: number }[] = [];
  const bandWidth = (): number =>
    band.reduce((sum, { width }) => sum + width, Math.max(0, band.length - 1) * BLOCK_GAP);
  const flush = (): void => {
    if (band.length === 0) return;
    if (lines.length > 0) lines.push("");
    const height = Math.max(...band.map(({ block }) => block.length));
    for (let row = 0; row < height; row++) {
      lines.push(
        band
          .map(({ block, width }, index) =>
            index === band.length - 1 ? (block[row] ?? "") : padEnd(block[row] ?? "", width),
          )
          .join(" ".repeat(BLOCK_GAP)),
      );
    }
    band = [];
  };
  for (const block of blocks) {
    const blockWidth = block.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
    if (band.length > 0 && bandWidth() + BLOCK_GAP + blockWidth > width) flush();
    band.push({ block, width: blockWidth });
  }
  flush();
  return lines;
}

/**
 * Where, when, which model and what failed. `!` marks an active
 * warning; one cleared from the health display has no mark.
 */
function errorTable(theme: StatsTheme, width: number, snapshot: StatsDashboardSnapshot): string[] {
  const { recentErrors, hiddenActiveWarnings = 0 } = selectRecentErrors<RecentError>([
    ...list(snapshot.recentErrors),
    ...list(snapshot.sources?.recentErrors),
  ]);
  if (!recentErrors.length) return [];
  const hidden = hiddenActiveWarnings + (snapshot.sources?.hiddenActiveWarnings ?? 0);
  // Multiple failures from the same source must keep the same label.
  const sources = new Map<string, string>();
  for (const { sourceId } of recentErrors) {
    if (sourceId === undefined) continue;
    const name = oneLine(sourceId) || "source";
    sources.set(sourceId, name === "main" ? "source:main" : name);
  }
  // Indent, the mark and its space come before the name.
  const inset = INDENT.length + 2;
  const nameLimit = Math.min(ERROR_WHERE_MAX, width - inset - GAP - "Message".length);
  const tags = collisionTags(
    [...sources.values(), "main"].map((name) =>
      stripVTControlCharacters(truncateToWidth(name, nameLimit, "…")),
    ),
  );
  let index = 0;
  for (const [id, name] of sources) sources.set(id, tags[index++] + name);
  const cells = recentErrors.map((error) => {
    const provider = oneLine(error.provider);
    const model = oneLine(error.model);
    return {
      cleared: error.cleared === true,
      where: error.sourceId === undefined ? "main" : sources.get(error.sourceId)!,
      when: formatAge(error.ageMs),
      model: model ? `${provider ? `${provider}/` : ""}${model}` : "?",
      message: oneLine(error.message) || "No error text reported.",
    };
  });
  const title = "Recent errors";
  const nameWidth = Math.min(
    nameLimit,
    Math.max(visibleWidth(title) - inset, ...cells.map(({ where }) => visibleWidth(where))),
  );
  const keyWidth = inset + nameWidth;
  const whenWidth = Math.max(AGE_WIDTH, ...cells.map(({ when }) => visibleWidth(when)));
  let modelWidth = Math.min(
    ERROR_MODEL_MAX,
    Math.max(visibleWidth("Model"), ...cells.map(({ model }) => visibleWidth(model))),
  );
  const gap = " ".repeat(GAP);
  const showWhen = width >= keyWidth + GAP + whenWidth + GAP + "Message".length;
  const lead = keyWidth + (showWhen ? GAP + whenWidth : 0) + GAP;
  if (width - lead - GAP - modelWidth < ERROR_MESSAGE_MIN) modelWidth = 0;
  const messageX = lead + (modelWidth ? GAP + modelWidth : 0);
  const messageWidth = Math.min(ERROR_MESSAGE_MAX, width - messageX);

  const columns =
    (showWhen ? gap + padStart("When", whenWidth) : "") +
    (modelWidth ? gap + padEnd("Model", modelWidth) : "") +
    gap +
    "Message";
  const lines = [
    theme.bold(padEnd(truncateToWidth(title, keyWidth, "…"), keyWidth)) +
      panelChrome.columnHeader(theme, columns),
  ];
  for (const cell of cells) {
    const tone = cell.cleared ? "dim" : "text";
    const [first = "", ...rest] = wrapLines(cell.message, messageWidth, ERROR_LINES);
    lines.push(
      INDENT +
        (cell.cleared ? " " : theme.fg("error", "!")) +
        " " +
        theme.fg(tone, padEnd(truncateToWidth(cell.where, nameWidth, "…"), nameWidth)) +
        (showWhen ? gap + theme.fg(tone, padStart(cell.when, whenWidth)) : "") +
        (modelWidth
          ? gap + theme.fg(tone, padEnd(truncateToWidth(cell.model, modelWidth, "…"), modelWidth))
          : "") +
        gap +
        theme.fg(tone, first),
    );
    for (const line of rest) lines.push(" ".repeat(messageX) + theme.fg(tone, line));
  }
  if (hidden) {
    const warning = [`${INDENT}! Active warnings not shown: ${hidden}`, `! ${hidden} more`].find(
      (text) => text.length <= width,
    );
    lines.push(theme.fg("error", warning ?? "! More warnings"));
  }
  return lines;
}

interface OverviewRow {
  label: string;
  /** Omitted on rows that apply only to attached sources. */
  main?: string;
  sources?: string;
}

function overviewGrids(snapshot: StatsDashboardSnapshot): Grid<OverviewRow>[] {
  const { sources } = snapshot;
  const both = (label: string, format: (scope: ActivityStats) => string): OverviewRow => ({
    label,
    main: format(snapshot),
    sources: sources ? format(sources) : undefined,
  });
  // Model request counts include unfinished requests.
  const requests = list(snapshot.models).reduce(
    (sum, entry) => sum + (nonNegative(entry.requests) ?? 0),
    0,
  );
  const last = (value: string): string => (requests > snapshot.activeRequests ? value : NONE);
  const table = (title: string, reserve: number, rows: OverviewRow[]): Grid<OverviewRow> => ({
    header: title,
    titled: true,
    key: (row) => ({ name: row.label }),
    columns: [
      { header: "Main", reserve, drop: 0, cell: (row) => row.main ?? NONE },
      ...(rows.some((row) => row.sources !== undefined)
        ? [
            {
              header: ATTACHED_SOURCES,
              shortHeader: SHORT_SOURCES,
              drop: 0,
              cell: (row: OverviewRow) => row.sources ?? NONE,
            },
          ]
        : []),
    ],
    sections: [{ rows }],
  });
  return [
    table("Time", CLOCK_WIDTH + (snapshot.busyPartial ? 1 : 0), [
      {
        label: "Busy",
        main: formatDuration(snapshot.busyMs, { partial: snapshot.busyPartial }),
        sources: !sources
          ? undefined
          : sources.observedActivity
            ? formatDuration(sources.busyMs, { partial: sources.busyPartial })
            : "?",
      },
      { label: "Idle", main: formatDuration(snapshot.idleMs) },
      both("LLM Σ", (scope) => formatDuration(scope.llmMs)),
      both("Tools Σ", toolTotal),
      { label: "Approval wait", main: formatDuration(snapshot.approvalMs) },
    ]),
    table("Now", AGE_WIDTH, [
      ...(sources
        ? [
            { label: "Open connections", sources: formatTokens(sources.attached) },
            { label: "Active runs", sources: formatTokens(sources.activeRuns) },
          ]
        : []),
      both("Requests", (scope) => formatTokens(scope.activeRequests)),
      both("Tracked tool calls", (scope) => formatTokens(scope.activeTools)),
      both("Oldest tracked call", (scope) =>
        scope.activeTools ? formatClock(scope.longestActiveToolMs) : NONE,
      ),
      { label: "Approvals pending", main: formatTokens(snapshot.pendingApprovals) },
      {
        label: "Last event",
        main: snapshot.lastActivityMs === undefined ? NONE : formatAge(snapshot.lastActivityMs),
      },
    ]),
    table("Last main request", 0, [
      { label: "TTFT", main: last(formatDuration(snapshot.lastTtftMs)) },
      { label: "First text", main: last(formatDuration(snapshot.lastTextMs)) },
      { label: "Output tok/s", main: last(formatRate(snapshot.lastTps)) },
    ]),
  ];
}

function errorColumn(drop: number): Column<{ errors: number }> {
  return {
    header: "Err",
    drop,
    cell: (entry) => formatTokens(entry.errors),
    tone: (entry) => errorTone(entry.errors),
  };
}

// A new request adds ! to the name and ≈ to the previous samples. Measure
// both marks even while absent so the same figures keep their columns.
const MODEL_COLUMNS: readonly Column<SessionModelStats>[] = [
  { header: "Req", drop: 4, cell: (entry) => formatTokens(entry.requests) },
  errorColumn(3),
  { header: "LLM Σ", reserve: CLOCK_WIDTH, drop: 5, cell: (entry) => formatDuration(entry.llmMs) },
  {
    header: "TTFT",
    drop: 0,
    cell: ({ ttftSamples, ttftMs, requests }) =>
      nonNegative(ttftSamples)
        ? sampled(formatDuration(ttftMs), ttftSamples, requests, true)
        : NONE,
  },
  {
    header: "tok/s",
    drop: 6,
    cell: ({ tps, tpsSamples, requests }) => sampled(formatRate(tps), tpsSamples, requests, true),
  },
  { header: "Out", drop: 1, cell: (entry) => formatTokens(entry.outputTokens) },
  {
    header: "Reported cost",
    shortHeader: "Cost",
    drop: 2,
    cell: (entry) => formatCost(entry.cost, { digits: 3 }),
  },
];

const TOOL_COLUMNS: readonly Column<SessionToolStats>[] = [
  { header: "Calls", drop: 4, cell: (entry) => formatTokens(entry.calls) },
  errorColumn(2),
  {
    header: "Σ time",
    drop: 0,
    cell: (entry) => formatDuration(entry.totalMs, { partial: toolTimingIncomplete(entry) }),
  },
  {
    header: "Avg",
    drop: 1,
    cell: (entry) => {
      const samples = timedToolCalls(entry);
      const total = nonNegative(entry.totalMs);
      return samples && total !== undefined
        ? sampled(formatDuration(total / samples), samples, entry.calls)
        : "?";
    },
  },
  {
    header: "Max",
    drop: 3,
    cell: (entry) => formatDuration(entry.maxMs, { partial: toolTimingIncomplete(entry) }),
  },
];

const SOURCE_MODELS =
  "Sources may show the requested model. The Cost panel may show the model that answered.";
const OVERLAP = "LLM and tool sums overlap; they do not add up to wall time.";
const NOT_COUNTED =
  "Earlier history, compaction, cache warming and hidden retries are not counted.";
const connectionScope = (sources: SourceStatsSnapshot): string =>
  `Total connections: ${formatTokens(sources.connections)}. Reconnecting the same source ID counts again.`;

/**
 * The status, the Overview's "Time" table and recent errors as plain text.
 * Regular-mode Pi has no overlay for the full view.
 */
export function statsSummary(snapshot: StatsDashboardSnapshot): string[] {
  const plain: StatsTheme = {
    fg: (_color, text) => text,
    bold: (text) => text,
    bg: (_color, text) => text,
  };
  const errors = errorTable(plain, 100, snapshot);
  return [
    statsStatus(plain, snapshot),
    "",
    ...grid(plain, 60, overviewGrids(snapshot)[0]!),
    ...reasons(snapshot, 0),
    "",
    OVERLAP,
    NOT_COUNTED,
    ...(snapshot.sources ? [connectionScope(snapshot.sources)] : []),
    ...(errors.length > 0 ? ["", ...errors, ERROR_LEGEND] : []),
  ].map((line) => line.trimEnd());
}

/** What qualifies the figures of one view, for its notes page. */
function notes(snapshot: StatsDashboardSnapshot, tab: Tab): string[] {
  if (tab === 0)
    return [
      ...(list(snapshot.recentErrors).length || list(snapshot.sources?.recentErrors).length
        ? [ERROR_LEGEND]
        : []),
      ...(snapshot.sources ? [connectionScope(snapshot.sources)] : []),
      OVERLAP,
      (snapshot.sources ? "Approval wait counts dialogs in the main session only. " : "") +
        "Latency starts with the SDK turn, so it includes preflight.",
      NOT_COUNTED,
    ];
  if (tab === 1)
    return [
      ...(list(snapshot.sources?.models).length ? [SOURCE_MODELS] : []),
      "TTFT is the mean time to first output, including preflight. tok/s divides reported output by the corresponding total SDK turn time, not decoder time.",
      "≈ means only some requests contributed. Cost adds only reported prices.",
    ];
  return [
    "Σ adds up parallel calls and can exceed wall time. Avg uses timed calls only. ≈ means only some calls were timed.",
  ];
}

/** Gaps that the running-tool caveat alone cannot explain. */
export function statsHaveGaps(snapshot: StatsDashboardSnapshot): boolean {
  return hasObservationGaps(snapshot) || hasObservationGaps(snapshot.sources);
}

/** Why a figure of one view is incomplete, which the hint `! notes` leads to. */
function reasons(snapshot: StatsDashboardSnapshot, tab: Tab): string[] {
  const { sources } = snapshot;
  const caveats: string[] = [];
  if (tab === 0) {
    if (snapshot.busyPartial) caveats.push("Main busy time is incomplete; ≥ is a lower bound.");
    if (sources?.busyPartial) caveats.push("Source busy time is incomplete; ≥ is a lower bound.");
  }
  if (tab !== 1) {
    if (snapshot.activeTools || sources?.activeTools) caveats.push(ACTIVE_TOOLS_NOTE);
    const untracked = snapshot.toolTrackingPartial || sources?.toolTrackingPartial;
    if (
      untracked ||
      snapshot.tools.some(toolTimingIncomplete) ||
      sources?.tools.some(toolTimingIncomplete)
    )
      caveats.push(TOOL_TIME_LEGEND);
    if (untracked) caveats.push(TOOL_TRACKING_NOTE);
  }
  if (statsHaveGaps(snapshot)) caveats.push("Some observations are incomplete.");
  return caveats;
}

/** The tables of one view. */
export function statsRows(
  palette: Palette,
  snapshot: StatsDashboardSnapshot | undefined,
  tab: Tab,
  width: number,
): string[] {
  const theme = palette.theme;
  if (!snapshot) return [theme.fg("error", "Statistics are unavailable.")];
  if (tab === 1) return models(palette, snapshot, width);
  if (tab === 2) return tools(palette, snapshot, width);
  const errors = errorTable(theme, width, snapshot);
  return [
    ...beside(
      overviewGrids(snapshot).map((table) => grid(theme, width, table)),
      width,
    ),
    ...(errors.length > 0 ? ["", ...errors] : []),
  ];
}

/** The notes page of one view, wrapped. */
export function statsNotes(
  palette: Palette,
  snapshot: StatsDashboardSnapshot | undefined,
  tab: Tab,
  width: number,
): string[] {
  const text = snapshot
    ? [reasons(snapshot, tab).join("\n"), LEGEND, ...notes(snapshot, tab)].filter(Boolean)
    : ["Statistics are unavailable."];
  return text.flatMap((note, index) => [
    ...(index ? [""] : [palette.theme.bold("Notes")]),
    ...wrapTextWithAnsi(note, Math.max(1, width)),
  ]);
}

function models(palette: Palette, snapshot: StatsDashboardSnapshot, width: number): string[] {
  const sourceModels = list(snapshot.sources?.models);
  const lines = grid(palette.theme, width, {
    header: "Model",
    // The collector keys by provider + model; the prefix keeps distinct rows
    // with the same raw model id apart, and shows wherever there is room.
    key: (entry) => {
      const provider = oneLine(entry.provider);
      return {
        name: oneLine(entry.model) || "unnamed model",
        ...(provider ? { prefix: `${provider}/` } : {}),
        partial: entry.partial === true,
        reservePartial: true,
      };
    },
    columns: MODEL_COLUMNS,
    sections: [
      { title: "Main", rows: list(snapshot.models), empty: "No observed model requests yet." },
      ...(snapshot.sources
        ? [
            {
              title: sourceSectionTitle(width),
              rows: sourceModels,
              empty: "No observed source requests yet.",
            },
          ]
        : []),
    ],
  });
  if (sourceModels.length) {
    for (const line of wrapTextWithAnsi(SOURCE_MODELS, width))
      lines.push(palette.theme.fg("muted", line));
  }
  return lines;
}

function tools(palette: Palette, snapshot: StatsDashboardSnapshot, width: number): string[] {
  const sections: Section<SessionToolStats>[] = [
    {
      title: "Main",
      rows: list(snapshot.tools),
      empty: snapshot.toolTrackingPartial
        ? "No matched tool calls."
        : "No observed tool calls yet.",
    },
  ];
  const { sources } = snapshot;
  if (sources) {
    sections.push({
      title: sourceSectionTitle(width),
      rows: list(sources.tools),
      empty: sources.toolTrackingPartial
        ? "No matched source tool calls."
        : "No observed source tool calls yet.",
    });
  }
  return grid(palette.theme, width, {
    header: "Tool",
    key: (entry) => ({
      name: oneLine(entry.tool) || "unnamed tool",
      partial: entry.partial === true,
    }),
    columns: TOOL_COLUMNS,
    sections,
  });
}

/** What the footer's mark means, and for how long the window has been observing. */
export function statsStatus(
  theme: StatsTheme,
  snapshot: StatsDashboardSnapshot,
  elapsed: "show" | "hide" = "show",
): string {
  return joinGroups(theme, [
    healthLabel(theme, snapshot.health),
    elapsed === "show" ? theme.fg("dim", `open ${formatClock(snapshot.elapsedMs)}`) : undefined,
  ]);
}
