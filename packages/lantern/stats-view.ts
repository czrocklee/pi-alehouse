import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import type {
  OverlayHandle,
  OverlayOptions,
  TuiMouseEvent,
  TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import {
  matchesKey,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import {
  centeredPanelOptions,
  createBackdropDismiss,
  createCenteredPanel,
  createPanelCloseControl,
  createPanelTextSelection,
  onPanelAppearanceChange,
  panelAppearance,
  panelChrome,
  shortcutHint,
  type FrameEdges,
} from "../joinery/controls.ts";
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
type StatsTheme = Pick<Theme, "fg" | "bold" | "bg"> & Partial<Pick<Theme, "underline">>;

type StatsTui = {
  readonly terminal: { readonly rows: number; readonly columns?: number };
  requestRender(): void;
};

export interface StatsViewOptions {
  tui: StatsTui;
  theme: StatsTheme;
  /** Enabled only by the owner of the centered fullscreen overlay. */
  centeredResize?: boolean;
  /** Read at paint time. The owner, rather than this component, owns refresh. */
  snapshot: () => StatsDashboardSnapshot;
  close: () => void;
}

type Tab = 0 | 1 | 2;
type ThemeColor = Parameters<Theme["fg"]>[0];

const TABS = ["Overview", "Models", "Tools"] as const;
const TITLE = "Stats";
const MAIN_TITLE = `${TITLE} · main session`;
const SOURCE_TITLE = `${MAIN_TITLE} + sources`;
const ATTACHED_SOURCES = "Attached sources";
const SHORT_SOURCES = "Sources";
const sourceSectionTitle = (width: number): string =>
  width < visibleWidth(ATTACHED_SOURCES) ? SHORT_SOURCES : ATTACHED_SOURCES;

export function statsTitle(snapshot: StatsDashboardSnapshot | undefined): string {
  return snapshot ? (snapshot.sources ? SOURCE_TITLE : MAIN_TITLE) : TITLE;
}

/** Tab row and divider, in addition to the shared top and bottom bands. */
const TAB_ROWS = 2;
const MIN_WIDTH = 40;
const AUTO_HEIGHT_PERCENT = 75;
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
/** Footer hint ladders as label/key pairs: an empty label is a bare chord or
 * arrow key. The plain form drives fitting; the styled form paints helper
 * fragments, so no outer fg wraps the whole hint and resets a nested key. */
type HintPiece = readonly [label: string, key: string];
const SCROLL_HINTS: readonly (readonly HintPiece[])[] = [
  [
    ["view", "1-3/Tab"],
    ["scroll", "↑↓ PgUp/PgDn"],
    ["close", "Esc"],
  ],
  [
    ["", "Tab"],
    ["", "↑↓"],
    ["", "Esc"],
  ],
  [["", "Esc"]],
];
const STATIC_HINTS: readonly (readonly HintPiece[])[] = [
  [
    ["view", "1-3/Tab"],
    ["close", "Esc"],
  ],
  [
    ["", "Tab"],
    ["", "Esc"],
  ],
  [["", "Esc"]],
];
const plainHint = (pieces: readonly HintPiece[]): string =>
  pieces.map(([label, key]) => (label ? `${key} ${label}` : key)).join(" · ");
const styledHint = (theme: StatsTheme, pieces: readonly HintPiece[]): string =>
  pieces
    .map(([label, key]) => shortcutHint(theme, label, key, { color: "dim" }))
    .join(theme.fg("dim", " · "));
/** Recent errors: the message is why anyone looks, so it gets the room. */
const ERROR_LINES = 3;
const ERROR_MESSAGE_MAX = 72;
const ERROR_MESSAGE_MIN = 24;
const ERROR_MODEL_MAX = 32;
const ERROR_WHERE_MAX = 20;

const finite = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const nonNegative = (value: unknown): number | undefined => {
  const number = finite(value);
  return number === undefined || number < 0 ? undefined : number;
};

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
  if (wanted(ambiguous) + figures() > width) {
    table.columns.forEach(({ shortHeader }, index) => {
      if (shortHeader === undefined) return;
      headers[index] = shortHeader;
      sizes[index] = columnWidth(shortHeader, index);
    });
  }
  const prefixed = ambiguous || wanted(true) + figures() <= width;
  const prefixRoom = ambiguous
    ? entries.reduce((max, { key }) => Math.max(max, visibleWidth(key.prefix ?? "")), 0)
    : 0;
  while (Math.min(wanted(prefixed), MIN_KEY + prefixRoom) + figures() > width) {
    const victim = shown
      .filter((index) => table.columns[index]!.drop > 0)
      .sort((a, b) => table.columns[a]!.drop - table.columns[b]!.drop)[0];
    if (victim === undefined) break;
    shown = shown.filter((index) => index !== victim);
  }
  const keyWidth = Math.max(1, Math.min(wanted(prefixed), width - figures()));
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

/** A separate, keyboard-owning view for main session and source observations. */
export class StatsView {
  private tab: Tab = 0;
  /** Per-tab positions survive refreshes and a trip through another tab. */
  private readonly offsets: [number, number, number] = [0, 0, 0];
  private disposed = false;
  private readonly backdrop = createBackdropDismiss();
  private readonly closeHover: ReturnType<typeof createPanelCloseControl>;
  private readonly resize?: ReturnType<typeof createCenteredPanel>;
  /** Body-local text selection. Registers the painted text viewport only; the
   * helper binds the host's own selection gesture, so no mouse path here. */
  private readonly selection: ReturnType<typeof createPanelTextSelection>;
  /** Last painted tab/scroll pair, so the viewport key is not reallocated. */
  private selectionTab = -1;
  private selectionOffset = -1;
  private selectionVersion = 0;
  private readonly unwatchBorderLabels: () => void;
  private paintedTabRow = -1;
  private paintedViewport = 0;
  private paintedMaxScroll = 0;
  private tabTargets: { start: number; end: number; tab: Tab }[] = [];
  /** Widest content seen while open; see `preferredWidth`. */
  private wanted = 0;
  private frameSnapshot?: {
    value: StatsDashboardSnapshot | undefined;
    phase: "pre-render" | "post-render";
    token: object;
  };

  constructor(private readonly options: StatsViewOptions) {
    this.closeHover = createPanelCloseControl({
      host: options.tui,
      requestRender: () => options.tui.requestRender(),
    });
    this.selection = createPanelTextSelection({ host: options.tui, component: this });
    if (options.centeredResize) {
      this.resize = createCenteredPanel({
        terminal: () => ({
          columns: options.tui.terminal.columns ?? 0,
          rows: options.tui.terminal.rows,
        }),
        host: options.tui,
        theme: options.theme,
        requestRender: () => options.tui.requestRender(),
        minWidth: MIN_WIDTH,
        get minHeight() {
          return panelChrome.layout({ framed: true }).rows + TAB_ROWS + 1;
        },
        changed: () => this.retirePaintedGeometry(),
      });
    }
    // A border-label switch is a geometry change: retire painted hit geometry
    // and request a repaint so input cannot act on the retired layout.
    this.unwatchBorderLabels = onPanelAppearanceChange(() => {
      this.resize?.reset();
      this.retirePaintedGeometry();
    });
  }

  overlayOptions(): OverlayOptions {
    const width = () =>
      this.measureWidth(Math.floor((this.options.tui.terminal.columns ?? 0) * 0.85), true);
    return centeredPanelOptions(() => this.resize, {
      get width() {
        return width();
      },
      minWidth: MIN_WIDTH,
      maxHeight: `${AUTO_HEIGHT_PERCENT}%`,
    });
  }

  private frameSize(columns: number) {
    const { borderLabels } = panelAppearance();
    const layout = panelChrome.layout({ framed: true }, borderLabels);
    const exactHeight = this.resize?.height;
    const rows = Math.floor(nonNegative(this.options.tui.terminal.rows) ?? 0);
    // A very narrow, explicitly sized top uses one rule row instead of an inset title.
    const topRows = exactHeight !== undefined && columns < 4 ? 1 : layout.top.rows;
    return {
      borderLabels,
      layout,
      exactHeight,
      chrome: topRows + TAB_ROWS + layout.bottom.rows,
      budget: exactHeight ?? Math.floor((rows * AUTO_HEIGHT_PERCENT) / 100),
    };
  }

  /**
   * Columns the content wants, at most `max`. The box hugs its tables rather
   * than stretching a few narrow columns across a wide terminal, and it is
   * sized for its widest tab so it does not move when the tab changes. It
   * never narrows while open: a figure losing a digit must not make the
   * centered box twitch at the next refresh.
   */
  preferredWidth(max: number): number {
    return this.measureWidth(max, false);
  }

  private measureWidth(max: number, shareFrameSnapshot: boolean): number {
    const limit = Math.max(1, Math.floor(finite(max) ?? 1));
    if (this.disposed) return limit;
    const { budget, chrome } = this.frameSize(limit);
    // Pi queries width even when render() can show only the compact frame.
    // Keep any previously measured width without reading invisible tables.
    if (budget < chrome + 1) return Math.min(limit, Math.max(MIN_WIDTH, this.wanted));
    const snapshot = shareFrameSnapshot ? this.takeFrameSnapshot(false) : this.readSnapshot();
    const figures = ([0, 1, 2] as const).flatMap(
      (tab) => this.content(snapshot, tab, Math.max(1, limit - 4)).figures,
    );
    const tabs = this.tabLabels(Number.MAX_SAFE_INTEGER).reduce(
      (sum, label) => sum + visibleWidth(label) + 2,
      0,
    );
    this.wanted = Math.max(
      this.wanted,
      4 + figures.reduce((widest, line) => Math.max(widest, visibleWidth(line)), 0),
      4 + tabs + (snapshot ? GAP + visibleWidth(this.status(snapshot)) : 0),
      // `╭─`, the padded title, one rule column and the five-cell ` ✕ ─╮` close tail.
      2 + visibleWidth(statsTitle(snapshot)) + 2 + 1 + 5,
    );
    return Math.min(limit, this.wanted);
  }

  get focused(): boolean {
    return this.backdrop.focused;
  }
  set focused(value: boolean) {
    const wasFocused = this.backdrop.focused;
    this.backdrop.focused = value;
    if (wasFocused && !value) this.resize?.reset();
  }
  attachBackdrop(handle: OverlayHandle): () => void {
    return this.backdrop.attach(this.options.tui, handle, this.options.close);
  }

  handleInput(data: string): void {
    if (this.disposed) return;
    if (this.resize?.input(data)) return;
    if (matchesKey(data, "escape")) return this.finish();
    if (matchesKey(data, "1")) return this.select(0);
    if (matchesKey(data, "2")) return this.select(1);
    if (matchesKey(data, "3")) return this.select(2);
    if (matchesKey(data, "tab")) return this.select(((this.tab + 1) % TABS.length) as Tab);
    if (matchesKey(data, "shift+tab"))
      return this.select(((this.tab + TABS.length - 1) % TABS.length) as Tab);
    if (this.paintedViewport === 0) return;

    if (matchesKey(data, "home")) return this.scrollTo(0);
    if (matchesKey(data, "end")) return this.scrollTo(this.paintedMaxScroll);
    if (matchesKey(data, "up")) return this.scrollBy(-1);
    if (matchesKey(data, "down")) return this.scrollBy(1);
    if (matchesKey(data, "pageUp") || matchesKey(data, "shift+up"))
      return this.scrollBy(-this.paintedViewport);
    if (matchesKey(data, "pageDown") || matchesKey(data, "shift+down"))
      return this.scrollBy(this.paintedViewport);
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const resize = this.resize?.mouse(event);
    if (resize) return resize;
    // Eligibility is a flag, not a gate: the control still observes the event
    // so it can cancel an in-progress gesture the view would reject.
    const close = this.closeHover.mouse(event, !this.disposed);
    if (close) {
      if (close.close) this.finish();
      return { handled: true };
    }
    if (this.disposed) return undefined;
    if (event.type === "wheel") {
      const delta = finite(event.wheelDelta);
      if (delta !== undefined && delta !== 0) this.scrollBy(Math.trunc(delta));
      // Keep a wheel over this modal view out of the transcript behind it.
      return { handled: true };
    }
    if (event.type !== "click" || event.button !== "left") return undefined;
    if (event.y === this.paintedTabRow) {
      const target = this.tabTargets.find(({ start, end }) => event.x >= start && event.x < end);
      if (target) this.select(target.tab);
    }
    return { handled: true };
  }

  render(width: number): string[] {
    if (this.disposed) return [];
    const columns = Math.max(0, Math.floor(finite(width) ?? 0));
    const { borderLabels, layout, exactHeight, chrome, budget } = this.frameSize(columns);
    this.paintedTabRow = -1;
    this.tabTargets = [];
    this.paintedViewport = this.paintedMaxScroll = 0;
    if (columns === 0 || budget === 0) {
      this.frameSnapshot = undefined;
      this.closeHover.paint(columns, false, 0);
      this.selection.paint(undefined);
      this.resize?.paint([], columns);
      return [];
    }
    if (budget < chrome + 1) {
      this.frameSnapshot = undefined;
      this.resize?.paint([], columns);
      return this.compact(columns, budget, exactHeight !== undefined, borderLabels);
    }
    const snapshot = this.takeFrameSnapshot(true);
    const inner = Math.max(1, columns - 4);
    const body = (tab: Tab): string[] => {
      const { figures, notes } = this.content(snapshot, tab, inner);
      return [...figures, ...this.notes(notes, inner)];
    };
    // An untouched box hugs its longest tab. A user-sized box instead fills
    // its requested height even when every tab could fit in fewer rows.
    const bodies = exactHeight === undefined ? ([0, 1, 2] as const).map(body) : undefined;
    const content = bodies?.[this.tab] ?? body(this.tab);
    const viewport = bodies
      ? Math.max(1, Math.min(budget - chrome, Math.max(...bodies.map((lines) => lines.length))))
      : budget - chrome;
    const maxScroll = Math.max(0, content.length - viewport);
    const offset = Math.min(this.offsets[this.tab], maxScroll);
    this.offsets[this.tab] = offset;
    this.paintedViewport = viewport;
    this.paintedMaxScroll = maxScroll;
    this.closeHover.paint(
      columns,
      !!panelChrome.closeHit(columns, borderLabels),
      viewport + chrome,
    );

    const edges = this.resize?.edges;
    // Leave a space and one rule cell before maximize so the border still
    // offers a top-edge resize handle after the title.
    const titleBudget = this.resize
      ? this.resize.titleWidth(columns) - 2
      : panelChrome.labelWidth(columns, "top", true);
    const title =
      [statsTitle(snapshot), snapshot?.sources ? "Stats · main + sources" : "Stats · main"].find(
        (label) => visibleWidth(label) <= titleBudget,
      ) ?? TITLE;
    const lines = this.top(columns, title, borderLabels, edges);
    const tabRow = lines.length;
    lines.push(this.tabs(columns, snapshot, tabRow, edges));
    lines.push(panelChrome.rule(this.options.theme, columns, "divider", { edges }));
    for (const line of content.slice(offset, offset + viewport))
      lines.push(this.row(line, columns, edges));
    while (lines.length < tabRow + TAB_ROWS + viewport) lines.push(this.row("", columns, edges));
    lines.push(...this.bottomRows(columns, content.length, offset, viewport, borderLabels, edges));
    // Selectable text is the scroll viewport under the tab row and its
    // divider, above the bottom band: never the frame, gutter or footer. The
    // key advances only when the painted tab or scroll position changes.
    if (this.tab !== this.selectionTab || offset !== this.selectionOffset) {
      this.selectionTab = this.tab;
      this.selectionOffset = offset;
      this.selectionVersion++;
    }
    const fitted = lines.map((line) => this.fit(line, columns));
    const frame = this.resize?.paint(fitted, columns, visibleWidth(title)) ?? fitted;
    this.selection.paint(
      this.resize?.modal
        ? undefined
        : panelChrome.textRect(
            columns,
            lines.length,
            {
              inset: 2,
              top: tabRow + TAB_ROWS,
              bottom: layout.bottom.rows,
            },
            borderLabels,
          ),
      this.selectionVersion,
    );
    return frame;
  }

  /** Pi calls this on theme/data invalidation; refresh ownership remains outside.
   * A palette change repaints the same rows, so the bound selection is retired
   * here exactly as ContextView's invalidate path does. Painted hit geometry
   * stays with `retirePaintedGeometry`, which owns the tab/scroll retirement. */
  invalidate(): void {
    this.frameSnapshot = undefined;
    this.closeHover.reset(false);
    this.selection.reset();
    if (!this.disposed) this.options.tui.requestRender();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.frameSnapshot = undefined;
    for (const retire of [
      () => this.resize?.reset(),
      () => this.unwatchBorderLabels(),
      () => this.closeHover.dispose(),
      () => this.selection.dispose(),
    ]) {
      try {
        retire();
      } catch {
        // A retiring renderer may reject redraw. Still detach every observer.
      }
    }
    this.tabTargets = [];
    this.paintedViewport = 0;
    this.paintedMaxScroll = 0;
  }

  /** Retires painted hit geometry without touching retained tab/scroll state. */
  private retirePaintedGeometry(): void {
    this.frameSnapshot = undefined;
    this.closeHover.reset(false);
    this.selection.reset();
    this.tabTargets = [];
    this.paintedTabRow = -1;
    this.paintedViewport = 0;
    this.paintedMaxScroll = 0;
    if (!this.disposed) this.options.tui.requestRender();
  }

  private finish(): void {
    if (this.disposed) return;
    this.dispose();
    this.options.close();
  }

  private select(next: Tab): void {
    if (this.disposed || next === this.tab) return;
    this.tab = next;
    this.options.tui.requestRender();
  }

  private scrollBy(delta: number): void {
    this.scrollTo(this.offsets[this.tab] + delta);
  }

  private scrollTo(next: number): void {
    if (this.disposed) return;
    const offset = Math.max(0, Math.min(this.paintedMaxScroll, Math.floor(next)));
    if (offset === this.offsets[this.tab]) return;
    this.offsets[this.tab] = offset;
    this.options.tui.requestRender();
  }

  private takeFrameSnapshot(forRender: boolean): StatsDashboardSnapshot | undefined {
    const current = this.frameSnapshot;
    if (current?.phase === "pre-render") {
      if (forRender) current.phase = "post-render";
      return current.value;
    }
    if (!forRender && current?.phase === "post-render") {
      this.frameSnapshot = undefined;
      return current.value;
    }
    const value = this.readSnapshot();
    const token = {};
    this.frameSnapshot = { value, phase: forRender ? "post-render" : "pre-render", token };
    queueMicrotask(() => {
      if (this.frameSnapshot?.token === token) this.frameSnapshot = undefined;
    });
    return value;
  }

  private readSnapshot(): StatsDashboardSnapshot | undefined {
    try {
      return this.options.snapshot();
    } catch {
      // The view deliberately reports no exception text: a provider/tool may
      // have placed sensitive text in it, and statistics are not an error log.
      return undefined;
    }
  }

  /** The tables, and the caveats that qualify them, to be shown quietly below. */
  private content(
    snapshot: StatsDashboardSnapshot | undefined,
    tab: Tab,
    width: number,
  ): { figures: string[]; notes: string[] } {
    const theme = this.options.theme;
    if (!snapshot)
      return { figures: [theme.fg("error", "Statistics are unavailable.")], notes: [LEGEND] };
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
          LEGEND,
        ],
      };
    }
    if (tab === 1)
      return {
        figures: this.models(snapshot, width),
        notes: [
          "TTFT is the mean from SDK turn start (includes preflight). " +
            "E2E tok/s = reported output / SDK turn time, not decoder speed.",
          LEGEND,
        ],
      };
    return {
      figures: this.tools(snapshot, width),
      notes: [
        "Σ adds parallel calls and can exceed wall time. Avg uses timed calls only.",
        ...toolTimingNote(snapshot),
        LEGEND,
      ],
    };
  }

  /** Wrapped to the row, below a blank line, dim: present, but not competing with the figures. */
  private notes(notes: string[], width: number): string[] {
    if (width <= 0) return [""];
    return [
      "",
      ...notes
        .flatMap((note) => (note ? wrapTextWithAnsi(note, width) : []))
        .map((line) => this.options.theme.fg("dim", line)),
    ];
  }

  private models(snapshot: StatsDashboardSnapshot, width: number): string[] {
    return grid(this.options.theme, width, {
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

  private tools(snapshot: StatsDashboardSnapshot, width: number): string[] {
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
    return grid(this.options.theme, width, {
      header: "Tool",
      key: (entry) => ({
        name: oneLine(entry.tool) || "unnamed tool",
        partial: entry.partial === true,
      }),
      columns: TOOL_COLUMNS,
      sections,
    });
  }

  private compact(width: number, budget: number, exactHeight: boolean, labels: boolean): string[] {
    // No scroll viewport is painted here, so there is no selectable body.
    this.selection.paint(undefined);
    // Border labels off, below room for both shared inset bands: a readonly
    // minimal frame, never a partial inset. No close glyph is painted, so the
    // control stays disabled and Esc remains the only way out.
    const topRows = this.top(width, TITLE, labels);
    const bottomRows = this.bottomRows(width, 0, 0, 0, labels);
    const full = !labels && budget >= topRows.length + bottomRows.length;
    this.closeHover.paint(width, !!panelChrome.closeHit(width, labels) && (labels || full), budget);
    const message = this.row(this.options.theme.fg("dim", "Terminal too short for Stats"), width);
    if (labels || full) {
      // tabs() publishes hit targets as a side effect, so it runs only when
      // its row survives the budget: a dropped row must not leave a phantom
      // target on the bottom edge.
      const room = Math.max(0, budget - topRows.length - bottomRows.length);
      const lines = [...topRows];
      if (room >= 1) lines.push(this.tabs(width, undefined, topRows.length));
      if (room >= 2) lines.push(message);
      while (lines.length < budget - bottomRows.length) lines.push(this.row("", width));
      if (budget > 1) lines.push(...bottomRows);
      return lines.map((line) => this.fit(line, width));
    }
    if (budget < 3) {
      const text = this.options.theme.fg("dim", "Terminal too short for Stats");
      return exactHeight && budget === 2
        ? [this.fit(text, width), this.fit("", width)]
        : [this.fit(text, width)];
    }
    const lines = [panelChrome.rule(this.options.theme, width, "top"), message];
    // Even when the live terminal clamps a user-sized box below the full
    // layout, keep its bottom edge at the requested height.
    while (exactHeight && lines.length < budget - 1) lines.push(this.row("", width));
    lines.push(panelChrome.rule(this.options.theme, width, "bottom"));
    return lines.map((line) => this.fit(line, width));
  }

  private bottomRows(
    width: number,
    total: number,
    offset: number,
    viewport: number,
    borderLabels: boolean,
    edges?: FrameEdges,
  ): string[] {
    const theme = this.options.theme;
    if (borderLabels && width < 8) return [panelChrome.rule(theme, width, "bottom", { edges })];
    const capacity = panelChrome.labelWidth(width, "bottom");
    const scrollable = total > viewport && viewport > 0;
    let right = scrollable ? `${Math.min(total, offset + viewport)}/${total} lines` : "";
    let rightWidth = visibleWidth(right);
    // Inlaid bottom edges reserve space + rule + space between hint and line count.
    if (borderLabels && right && capacity - rightWidth - 3 < 3) {
      right = "";
      rightWidth = 0;
    }
    const hintRoom = borderLabels && right ? capacity - rightWidth - 3 : capacity - rightWidth;
    const hint = (scrollable ? SCROLL_HINTS : STATIC_HINTS).find(
      (pieces) => visibleWidth(plainHint(pieces)) <= hintRoom,
    );
    const left = hint ? styledHint(theme, hint) : "";
    const rightStyled = right && rightWidth <= capacity ? theme.fg("dim", right) : "";
    if (borderLabels && !left && !rightStyled)
      return [panelChrome.rule(theme, width, "bottom", { edges })];
    return panelChrome.labelRows(theme, width, { left, right: rightStyled }, "bottom", {
      edges,
      borderLabels,
    });
  }

  private top(width: number, title: string, borderLabels: boolean, edges?: FrameEdges): string[] {
    if (width < 3)
      return [
        this.fit(
          this.options.theme.fg("borderAccent", (edges?.top ? "═" : "─").repeat(width)),
          width,
        ),
      ];
    if (width < 4) return [panelChrome.rule(this.options.theme, width, "top", { edges })];
    return panelChrome.titleRows(this.options.theme, width, title, {
      closable: !!panelChrome.closeHit(width, borderLabels),
      closeHovered: this.closeHover.hovered,
      edges,
      borderLabels,
    });
  }

  /** Tabs on the left; on the right, what the dock indicator said, and for how long. */
  private tabs(
    width: number,
    snapshot: StatsDashboardSnapshot | undefined,
    y: number,
    edges?: FrameEdges,
  ): string {
    const theme = this.options.theme;
    const inner = Math.max(0, width - 4);
    const choices = this.tabLabels(inner);
    let used = 0;
    const pieces: string[] = [];
    this.paintedTabRow = y;
    // Bold each selected fragment on its own. The helper's key-only hook
    // adds underline, rather than introducing a nested bold reset.
    const selectedTheme = {
      fg: (color: ThemeColor, text: string) => theme.fg(color, theme.bold(text)),
      bold: (text: string) => theme.underline?.(text) ?? text,
    };
    const marker = (text: string): string => selectedTheme.fg("accent", text);
    for (let index = 0; index < choices.length; index++) {
      const label = choices[index]!;
      const tab = index as Tab;
      const selected = tab === this.tab;
      const hinted = shortcutHint(selected ? selectedTheme : theme, label, String(index + 1), {
        color: selected ? "accent" : "muted",
      });
      const raw = selected ? marker("›") + hinted + marker("‹") : ` ${hinted} `;
      const segmentWidth = visibleWidth(raw);
      if (used + segmentWidth > inner) break;
      const styled = selected ? (theme.bg?.("selectedBg", raw) ?? raw) : raw;
      pieces.push(styled);
      // Content starts after the side border and its one-column pad.
      this.tabTargets.push({ start: 2 + used, end: 2 + used + segmentWidth, tab });
      used += segmentWidth;
    }
    const left = pieces.join("");
    if (!snapshot) return this.row(left, width, edges);
    const fits = (text: string): boolean => used + GAP + visibleWidth(text) <= inner;
    const full = this.status(snapshot);
    const right = fits(full) ? full : [this.status(snapshot, false)].find(fits);
    return this.row(
      right ? left + " ".repeat(inner - used - visibleWidth(right)) + right : left,
      width,
      edges,
    );
  }

  /** What the dock indicator says, and for how long the window has been observing. */
  private status(snapshot: StatsDashboardSnapshot, elapsed = true): string {
    const theme = this.options.theme;
    return (
      theme.fg(healthColor(snapshot.health), healthText(snapshot.health)) +
      (elapsed ? theme.fg("dim", ` · open ${formatMs(snapshot.elapsedMs)}`) : "") +
      (snapshot.partial ? theme.fg("warning", " *") : "")
    );
  }

  private tabLabels(inner: number): readonly string[] {
    const full = ["1 Overview", "2 Models", "3 Tools"] as const;
    const short = ["1 Ovr", "2 Mod", "3 Tool"] as const;
    const tiny = ["1", "2", "3"] as const;
    const width = (labels: readonly string[]) =>
      labels.reduce((sum, label) => sum + visibleWidth(label) + 2, 0);
    if (width(full) <= inner) return full;
    if (width(short) <= inner) return short;
    return tiny;
  }

  private row(content: string, width: number, edges?: FrameEdges): string {
    if (width < 4) return this.fit(content, width);
    const inner = width - 4;
    const clipped = truncateToWidth(content, inner, "…");
    const padded = clipped + " ".repeat(Math.max(0, inner - visibleWidth(clipped)));
    const theme = this.options.theme;
    return `${panelChrome.side(theme, edges, "left")} ${padded} ${panelChrome.side(theme, edges, "right")}`;
  }

  private fit(line: string, width: number): string {
    const clipped = truncateToWidth(line, width, "");
    return clipped + " ".repeat(Math.max(0, width - visibleWidth(clipped)));
  }
}
