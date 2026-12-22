import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { formatTokenCount } from "../../src/shared/token-format.mjs";
import { formatPrice } from "../../src/shared/usage-figures.mjs";
import {
  selectRecentErrors,
  type RecentError,
  type SessionModelStats,
  type SessionStatsSnapshot,
  type SessionToolStats,
} from "./session-stats.ts";
import type { SourceStatsSnapshot } from "./source-stats.ts";
import { sanitizeSingleLine as oneLine } from "./stats-model-projection.ts";

/** Main wall time and cumulative source time are deliberately separate. */
export interface StatsDashboardSnapshot extends SessionStatsSnapshot {
  sources?: SourceStatsSnapshot;
}

/** The small structural subset of Pi's theme the view needs. */
export type StatsTheme = Pick<Theme, "fg" | "bold" | "bg"> & Partial<Pick<Theme, "underline">>;
export type Tab = 0 | 1 | 2;
export type ThemeColor = Parameters<Theme["fg"]>[0];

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
/** A table gives up its least useful columns before names get narrower than this. */
const MIN_KEY = 20;
const LEGEND = "— not reported · 0 observed zero · * partial";
const TOOL_TIME_LEGEND = "Tool time: — not reported · ≥ measured lower bound.";
const TOOL_TRACKING_NOTE =
  "Some tool calls were not tracked; tool rows omit ambiguous calls, including their errors and timing.";
const SOURCE_BUSY_NOTE = "Source busy time is incomplete; ≥ is a lower bound.";
const ERROR_LEGEND =
  "Errors: ! warning active, · warning cleared. Clearing only changes the display; it does not confirm result delivery.";
/** Recent errors: the message is why anyone looks, so it gets the room. */
const ERROR_LINES = 3;
const ERROR_MESSAGE_MAX = 72;
const ERROR_MESSAGE_MIN = 24;
const ERROR_MODEL_MAX = 32;
const ERROR_WHERE_MAX = 20;

const nonNegative = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

const formatCount = (value: unknown): string => {
  const number = nonNegative(value);
  if (number === undefined) return "—";
  return formatTokenCount(number, { precision: "compact", trimKZero: true });
};

const formatMs = (value: unknown, lowerBound = false): string => {
  const milliseconds = nonNegative(value);
  if (milliseconds === undefined) return "—";
  if (milliseconds < 1_000) {
    return `${lowerBound ? Math.floor(milliseconds) : Math.round(milliseconds)}ms`;
  }
  const seconds = milliseconds / 1_000;
  if (seconds < 60) {
    const step = seconds < 10 ? 100 : 1_000;
    const displayed = lowerBound ? (Math.floor(milliseconds / step) * step) / 1_000 : seconds;
    return `${displayed.toFixed(seconds < 10 ? 1 : 0)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  if (minutes < 60) return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
};

/** Bare figure for a `tok/s` column; the unit lives in the header. */
const formatRate = (value: unknown): string => {
  const tps = nonNegative(value);
  if (tps === undefined) return "—";
  if (tps >= 100) return `${Math.round(tps)}`;
  if (tps >= 10) return tps.toFixed(1);
  return tps.toFixed(2);
};

const formatTps = (value: unknown): string => {
  const rate = formatRate(value);
  return rate === "—" ? rate : `${rate} tok/s`;
};

const formatCost = (value: unknown): string => {
  const cost = nonNegative(value);
  return cost === undefined ? "—" : formatPrice(cost, false, 3);
};

// Older complete snapshots imply every call was timed; a partial snapshot
// without the count cannot support a mean, even with a positive timing sum.
const timedToolCalls = (entry: SessionToolStats): number | undefined =>
  nonNegative(entry.timedCalls) ?? (entry.partial ? undefined : nonNegative(entry.calls));
const toolTimingIncomplete = (entry: SessionToolStats): boolean =>
  (timedToolCalls(entry) ?? 0) < (nonNegative(entry.calls) ?? 0);

function formatToolTime(
  value: number,
  tools: readonly SessionToolStats[],
  trackingPartial = false,
): string {
  if (!trackingPartial && !tools.some(toolTimingIncomplete)) return formatMs(value);
  if (!(value > 0 || tools.some((entry) => (timedToolCalls(entry) ?? 0) > 0))) return "—";
  return `≥${formatMs(value, true)}`;
}

function toolTimingNote(snapshot: StatsDashboardSnapshot): string[] {
  const trackingPartial = snapshot.toolTrackingPartial || snapshot.sources?.toolTrackingPartial;
  const timingPartial =
    trackingPartial ||
    snapshot.tools.some(toolTimingIncomplete) ||
    snapshot.sources?.tools.some(toolTimingIncomplete);
  return [
    ...(timingPartial ? [TOOL_TIME_LEGEND] : []),
    ...(trackingPartial ? [TOOL_TRACKING_NOTE] : []),
  ];
}

function timeNotes(snapshot: StatsDashboardSnapshot): string[] {
  return [
    ...(snapshot.sources?.busyPartial ? [SOURCE_BUSY_NOTE] : []),
    ...toolTimingNote(snapshot),
  ];
}

/** The collector exposes the age of the latest foreground event, not a wall timestamp. */
const formatAge = (value: unknown): string => {
  const elapsed = nonNegative(value);
  if (elapsed === undefined) return "—";
  if (elapsed < 1_000) return "now";
  if (elapsed < 60_000) return `${Math.floor(elapsed / 1_000)}s ago`;
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;
  return `${Math.floor(elapsed / 3_600_000)}h ago`;
};

const healthColor = (health: SessionStatsSnapshot["health"]): ThemeColor =>
  health === "busy"
    ? "accent"
    : health === "waiting"
      ? "warning"
      : health === "error"
        ? "error"
        : "dim";

/** The footer's dot, in the same color, with its state spelled out: activity
 * and attention, not a score. */
const healthText = (health: SessionStatsSnapshot["health"]): string =>
  health === "busy"
    ? "● busy"
    : health === "waiting"
      ? "● waiting"
      : health === "error"
        ? "● error"
        : health === "idle"
          ? "● idle"
          : "● no activity yet";

/** A real zero recedes, so the rows that did fail stand out. */
const errorTone = (value: unknown): ThemeColor | undefined => {
  const errors = nonNegative(value);
  return errors === undefined ? undefined : errors > 0 ? "error" : "dim";
};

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

/** A row name. Provider prefixes are the first thing a narrow table gives up. */
interface RowKey {
  name: string;
  prefix?: string;
  partial?: boolean;
}

interface Column<Row> {
  header: string;
  /** Use a whole shorter header before the name column starts clipping. */
  shortHeader?: string;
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

const keyLabel = (key: RowKey, prefixed: boolean): string =>
  `${prefixed && key.prefix ? key.prefix : ""}${key.name}${key.partial ? "*" : ""}`;

function keyCell(theme: StatsTheme, key: RowKey, room: number, prefixed: boolean): string {
  if (room <= 0) return "";
  const mark = key.partial ? "*" : "";
  const space = room - mark.length;
  // The prefix may be all that tells two rows apart: it is cut last.
  const prefix = prefixed && key.prefix ? truncateToWidth(key.prefix, space, "…") : "";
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
 * from the plain cell text before any color is applied. A narrow terminal
 * gives up columns before it starts eating names; with nothing left to give
 * up, names take whatever remains and the row clip has the final say.
 */
function grid<Row>(theme: StatsTheme, width: number, table: Grid<Row>): string[] {
  const sections = table.sections.map((section) => ({
    section,
    indent: section.title ? INDENT : "",
    rows: section.rows.map((row) => ({
      row,
      key: table.key(row),
      cells: table.columns.map((column) => column.cell(row)),
    })),
  }));
  const entries = sections.flatMap(({ indent, rows }) =>
    rows.map((entry) => ({ ...entry, indent })),
  );
  const cellWidths = table.columns.map((_, index) =>
    entries.reduce((max, { cells }) => Math.max(max, visibleWidth(cells[index]!)), 0),
  );
  const columnWidth = (header: string, index: number): number =>
    Math.max(visibleWidth(header), cellWidths[index]!);
  const headers = table.columns.map(({ header }) => header);
  const sizes = headers.map(columnWidth);
  let shown = table.columns.map((_, index) => index);
  const figures = (): number => shown.reduce((sum, index) => sum + GAP + sizes[index]!, 0);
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
    table.columns.forEach(({ shortHeader }, index) => {
      if (shortHeader === undefined) return;
      headers[index] = shortHeader;
      sizes[index] = columnWidth(shortHeader, index);
    });
  }
  const prefixed = ambiguous || prefixedWidth + figures() <= width;
  const nameWidth = prefixed ? prefixedWidth : baseWidth;
  const prefixRoom = ambiguous
    ? entries.reduce((max, { key }) => Math.max(max, visibleWidth(key.prefix ?? "")), 0)
    : 0;
  while (Math.min(nameWidth, MIN_KEY + prefixRoom) + figures() > width) {
    const victim = shown
      .filter((index) => table.columns[index]!.drop > 0)
      .sort((a, b) => table.columns[a]!.drop - table.columns[b]!.drop)[0];
    if (victim === undefined) break;
    shown = shown.filter((index) => index !== victim);
  }
  const keyWidth = Math.max(1, Math.min(nameWidth, width - figures()));
  const gap = " ".repeat(GAP);

  const head = padEnd(truncateToWidth(table.header, keyWidth, "…"), keyWidth);
  const lines = [
    (table.titled ? theme.fg("accent", theme.bold(head)) : theme.fg("muted", head)) +
      theme.fg(
        "muted",
        shown.map((index) => gap + padStart(headers[index]!, sizes[index]!)).join(""),
      ),
  ];
  for (const { section, indent, rows } of sections) {
    if (section.title) lines.push(theme.fg("accent", theme.bold(section.title)));
    if (rows.length === 0 && section.empty) lines.push(indent + theme.fg("dim", section.empty));
    for (const { row, key, cells } of rows) {
      lines.push(
        indent +
          keyCell(theme, key, keyWidth - indent.length, prefixed) +
          shown
            .map((index) => {
              const text = cells[index]!;
              const tone = text === "—" ? "dim" : (table.columns[index]!.tone?.(row) ?? "text");
              return gap + theme.fg(tone, padStart(text, sizes[index]!));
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
 * Where, when, which model and what the provider said. `!` marks an active
 * warning; `·` marks a warning cleared from the health display.
 */
function errorTable(theme: StatsTheme, width: number, snapshot: StatsDashboardSnapshot): string[] {
  const { recentErrors, hiddenActiveWarnings = 0 } = selectRecentErrors<RecentError>([
    ...list(snapshot.recentErrors),
    ...list(snapshot.sources?.recentErrors),
  ]);
  if (!recentErrors.length) return [];
  const hidden = hiddenActiveWarnings + (snapshot.sources?.hiddenActiveWarnings ?? 0);
  const cells = recentErrors.map((error) => {
    const provider = oneLine(error.provider);
    const model = oneLine(error.model);
    return {
      cleared: error.cleared === true,
      where: error.sourceId === undefined ? "main" : oneLine(error.sourceId) || "source",
      when: formatAge(error.ageMs),
      model: model ? `${provider ? `${provider}/` : ""}${model}` : "—",
      message: oneLine(error.message) || "No error text reported.",
    };
  });
  const title = "Recent errors";
  // Indent, the mark and its space come before the name.
  const keyWidth = Math.max(
    visibleWidth(title),
    ...cells.map(({ where }) => INDENT.length + 2 + Math.min(ERROR_WHERE_MAX, visibleWidth(where))),
  );
  const whenWidth = Math.max(visibleWidth("When"), ...cells.map(({ when }) => visibleWidth(when)));
  let modelWidth = Math.min(
    ERROR_MODEL_MAX,
    Math.max(visibleWidth("Model"), ...cells.map(({ model }) => visibleWidth(model))),
  );
  const lead = (): number => keyWidth + GAP + whenWidth + (modelWidth ? GAP + modelWidth : 0) + GAP;
  if (width - lead() < ERROR_MESSAGE_MIN) modelWidth = 0;
  const messageWidth = Math.max(1, Math.min(ERROR_MESSAGE_MAX, width - lead()));
  const gap = " ".repeat(GAP);
  const nameWidth = keyWidth - INDENT.length - 2;

  const lines = [
    theme.fg("accent", theme.bold(padEnd(title, keyWidth))) +
      theme.fg(
        "muted",
        gap +
          padStart("When", whenWidth) +
          (modelWidth ? gap + padEnd("Model", modelWidth) : "") +
          gap +
          "Message",
      ),
  ];
  for (const cell of cells) {
    const tone = cell.cleared ? "dim" : "text";
    const [first = "", ...rest] = wrapLines(cell.message, messageWidth, ERROR_LINES);
    lines.push(
      INDENT +
        theme.fg(cell.cleared ? "dim" : "error", cell.cleared ? "·" : "!") +
        " " +
        theme.fg(tone, padEnd(truncateToWidth(cell.where, nameWidth, "…"), nameWidth)) +
        gap +
        theme.fg(tone, padStart(cell.when, whenWidth)) +
        (modelWidth
          ? gap + theme.fg(tone, padEnd(truncateToWidth(cell.model, modelWidth, "…"), modelWidth))
          : "") +
        gap +
        theme.fg(tone, first),
    );
    for (const line of rest) lines.push(" ".repeat(lead()) + theme.fg(tone, line));
  }
  if (hidden) lines.push(theme.fg("error", `${INDENT}! Active warnings not shown: ${hidden}`));
  return lines;
}

/** An empty cell is "does not apply", unlike "—", which was not reported. */
interface OverviewRow {
  label: string;
  main: string;
  sources?: string;
}

function overviewGrids(snapshot: StatsDashboardSnapshot): Grid<OverviewRow>[] {
  const { sources } = snapshot;
  const sourceValue = (value: (sources: SourceStatsSnapshot) => string): string | undefined =>
    sources ? value(sources) : undefined;
  const table = (
    title: string,
    rows: OverviewRow[],
    showSources = !!sources,
  ): Grid<OverviewRow> => ({
    header: title,
    titled: true,
    key: (row) => ({ name: row.label }),
    columns: [
      { header: "Main", drop: 0, cell: (row) => row.main },
      ...(showSources
        ? [
            {
              header: ATTACHED_SOURCES,
              shortHeader: SHORT_SOURCES,
              drop: 0,
              cell: (row: OverviewRow) => row.sources ?? "",
            },
          ]
        : []),
    ],
    sections: [{ rows }],
  });
  return [
    table("Time", [
      {
        label: "Busy",
        main: formatMs(snapshot.busyMs),
        sources: sourceValue((source) => {
          if (!source.observedActivity) return "—";
          if (!source.busyPartial) return formatMs(source.busyMs);
          return source.busyMs > 0 ? `≥${formatMs(source.busyMs, true)}` : "—";
        }),
      },
      { label: "Idle", main: formatMs(snapshot.idleMs) },
      {
        label: "LLM Σ",
        main: formatMs(snapshot.llmMs),
        sources: sourceValue((source) => formatMs(source.llmMs)),
      },
      {
        label: "Tools Σ",
        main: formatToolTime(snapshot.toolMs, snapshot.tools, snapshot.toolTrackingPartial),
        sources: sourceValue((source) =>
          formatToolTime(source.toolMs, source.tools, source.toolTrackingPartial),
        ),
      },
      { label: "Approval wait", main: formatMs(snapshot.approvalMs) },
    ]),
    table("Now", [
      ...(sources
        ? [
            { label: "Open connections", main: "", sources: formatCount(sources.attached) },
            { label: "Active runs", main: "", sources: formatCount(sources.activeRuns) },
          ]
        : []),
      {
        label: "Requests",
        main: formatCount(snapshot.activeRequests),
        sources: sourceValue((source) => formatCount(source.activeRequests)),
      },
      {
        label: "Tracked tool calls",
        main: formatCount(snapshot.activeTools),
        sources: sourceValue((source) => formatCount(source.activeTools)),
      },
      // Running calls are not in Tools Σ; their age includes the permission gate.
      {
        label: "Oldest tracked call",
        main: formatAge(snapshot.longestActiveToolMs),
        sources: sourceValue((source) => formatAge(source.longestActiveToolMs)),
      },
      { label: "Approvals pending", main: formatCount(snapshot.pendingApprovals) },
      { label: "Last event", main: formatAge(snapshot.lastActivityMs) },
    ]),
    table(
      "Last main request",
      [
        { label: "TTFT", main: formatMs(snapshot.lastTtftMs) },
        { label: "First text", main: formatMs(snapshot.lastTextMs) },
        { label: "Output speed", main: formatTps(snapshot.lastTps) },
      ],
      false,
    ),
  ];
}

const MODEL_COLUMNS: readonly Column<SessionModelStats>[] = [
  { header: "Req", drop: 4, cell: (entry) => formatCount(entry.requests) },
  {
    header: "Err",
    drop: 3,
    cell: (entry) => formatCount(entry.errors),
    tone: (entry) => errorTone(entry.errors),
  },
  { header: "LLM Σ", drop: 5, cell: (entry) => formatMs(entry.llmMs) },
  // The collector already publishes the mean; without samples there is none.
  {
    header: "TTFT",
    drop: 0,
    cell: (entry) => ((nonNegative(entry.ttftSamples) ?? 0) === 0 ? "—" : formatMs(entry.ttftMs)),
  },
  { header: "tok/s", drop: 6, cell: (entry) => formatRate(entry.tps) },
  { header: "Out", drop: 1, cell: (entry) => formatCount(entry.outputTokens) },
  {
    header: "Reported cost",
    shortHeader: "Rpt. $",
    drop: 2,
    cell: (entry) => formatCost(entry.cost),
  },
];

const TOOL_COLUMNS: readonly Column<SessionToolStats>[] = [
  { header: "Calls", drop: 4, cell: (entry) => formatCount(entry.calls) },
  {
    header: "Err",
    drop: 2,
    cell: (entry) => formatCount(entry.errors),
    tone: (entry) => errorTone(entry.errors),
  },
  { header: "Σ time", drop: 0, cell: (entry) => formatToolTime(entry.totalMs, [entry]) },
  {
    header: "Avg",
    drop: 1,
    cell: (entry) => {
      const samples = timedToolCalls(entry);
      const total = nonNegative(entry.totalMs);
      return samples && total !== undefined ? formatMs(total / samples) : "—";
    },
  },
  { header: "Max", drop: 3, cell: (entry) => formatToolTime(entry.maxMs, [entry]) },
];

const connectionScope = (sources: SourceStatsSnapshot): string =>
  `Total connections: ${formatCount(sources.connections)}. Reconnecting the same source ID counts again.`;

/**
 * The Overview's "Time" table and recent errors as a plain-text notice.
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
    ...grid(plain, 60, overviewGrids(snapshot)[0]!),
    ...timeNotes(snapshot),
    ...(snapshot.sources ? ["", connectionScope(snapshot.sources)] : []),
    ...(errors.length > 0 ? ["", ...errors, ERROR_LEGEND] : []),
  ].map((line) => line.trimEnd());
}

/** The tables, and the caveats that qualify them, to be shown quietly below. */
function content(
  palette: Palette,
  snapshot: StatsDashboardSnapshot | undefined,
  tab: Tab,
  width: number,
): { figures: string[]; notes: string[] } {
  const theme = palette.theme;
  if (!snapshot) return { figures: [theme.fg("error", "Statistics are unavailable.")], notes: [] };
  if (tab === 0) {
    const errors = errorTable(theme, width, snapshot);
    return {
      figures: [
        ...beside(
          overviewGrids(snapshot).map((table) => grid(theme, width, table)),
          width,
        ),
        ...(errors.length > 0 ? ["", ...errors] : []),
      ],
      notes: [
        ...(errors.length > 0 ? [ERROR_LEGEND] : []),
        ...(snapshot.sources ? [connectionScope(snapshot.sources)] : []),
        "LLM/tool sums overlap; they are not additive wall-time parts.",
        ...timeNotes(snapshot),
        (snapshot.sources ? "Approval wait counts main-session dialogs only. " : "") +
          "Latency starts at SDK turn start (includes preflight), not transport-only.",
        "No replay; compaction, cache warming and hidden retries excluded.",
      ],
    };
  }
  if (tab === 1)
    return {
      figures: models(palette, snapshot, width),
      notes: [
        "TTFT is the mean from SDK turn start (includes preflight). " +
          "E2E tok/s = reported output / SDK turn time, not decoder speed.",
      ],
    };
  return {
    figures: tools(palette, snapshot, width),
    notes: [
      "Σ adds parallel calls and can exceed wall time. Avg uses timed calls only.",
      ...toolTimingNote(snapshot),
    ],
  };
}

/** Width measurement uses only figures. Body rows also include the wrapped, dim notes. */
export function statsRows(
  palette: Palette,
  snapshot: StatsDashboardSnapshot | undefined,
  tab: Tab,
  width: number,
  mode: "body" | "figures" = "body",
): string[] {
  const { figures, notes } = content(palette, snapshot, tab, width);
  if (mode === "figures") return figures;
  if (width <= 0) return [...figures, ""];
  notes.push(LEGEND);
  return [
    ...figures,
    "",
    ...notes
      .flatMap((note) => wrapTextWithAnsi(note, width))
      .map((line) => palette.theme.fg("dim", line)),
  ];
}

function models(palette: Palette, snapshot: StatsDashboardSnapshot, width: number): string[] {
  return grid(palette.theme, width, {
    header: "Model",
    // The collector keys by provider + model; the prefix keeps distinct rows
    // with the same raw model id apart, and shows wherever there is room.
    key: (entry) => {
      const provider = oneLine(entry.provider);
      return {
        name: oneLine(entry.model) || "unnamed model",
        ...(provider ? { prefix: `${provider}/` } : {}),
        partial: entry.partial === true,
      };
    },
    columns: MODEL_COLUMNS,
    sections: [
      { title: "Main", rows: list(snapshot.models), empty: "No observed model requests yet." },
      ...(snapshot.sources
        ? [
            {
              title: sourceSectionTitle(width),
              rows: list(snapshot.sources.models),
              empty: "No observed source requests yet.",
            },
          ]
        : []),
    ],
  });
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

/** What the dock indicator says, and for how long the window has been observing. */
export function statsStatus(
  theme: StatsTheme,
  snapshot: StatsDashboardSnapshot,
  elapsed = true,
): string {
  return (
    theme.fg(healthColor(snapshot.health), healthText(snapshot.health)) +
    (elapsed ? theme.fg("dim", ` · open ${formatMs(snapshot.elapsedMs)}`) : "") +
    (snapshot.partial ? theme.fg("warning", " *") : "")
  );
}
