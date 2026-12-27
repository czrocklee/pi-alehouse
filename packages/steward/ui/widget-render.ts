import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { RunView } from "../../hearth/core/index.ts";
import { shortcutHint } from "../../joinery/controls.ts";
import {
  renderActivity,
  GLYPHS,
  withoutBreaks,
  type Theme,
  type UsageThresholds,
} from "./format.ts";
import { clipPlainText, singleLineText } from "./text.ts";
import { active, activityPresentation, runPresentation, turnClock } from "./run-presentation.ts";
import {
  inlineLayout,
  prepareWidgetRow,
  renderHeader,
  widgetColumns,
  type WidgetRow,
} from "./widget-row.ts";
import type { WidgetOwner, WidgetRun } from "./subagents-widget.ts";

const BRANCH = "├─",
  LAST = "└─",
  TRUNK = "│  ";
const WIDGET_TITLE = "Subagents";

const ROW_ELLIPSIS = "…";
const attention = (run: WidgetRun): boolean =>
  run.has_run_warnings || run.pending_updates > 0 || run.limit_reached;
const hasEarlierQuestion = (run: WidgetRun | undefined): boolean =>
  run?.reopenedQuestionTask !== undefined;
// Fixed vocabulary for truthful overflow counts, not Agent display order.
const ROW_STATES = [
  { state: "needs input", short: "input", signal: "?" },
  { state: "running", short: "run" },
  { state: "attention", short: "attn", signal: "!" },
  { state: "queued", short: "queue" },
  { state: "failed", short: "fail", signal: "✗" },
  { state: "finished", short: "fin" },
] as const;
type RowState = (typeof ROW_STATES)[number]["state"];
function stateOf(run: WidgetRun, running: boolean): RowState {
  if (running) return "running";
  if (run.status === "needs_input") return "needs input";
  // A limit/warning flag must not relabel a real failure as generic attention.
  if (run.status === "failed") return "failed";
  if (attention(run)) return "attention";
  return run.status === "queued" ? "queued" : "finished";
}

export function renderRunningActivity(run: WidgetRun, theme: Theme, width: number): string {
  const { system, showGeneration } = activityPresentation(run);
  const prefix = theme.fg("dim", `  ${GLYPHS.subLine}  `);
  // This is the turn clock, not the duration of the displayed tool/thought.
  const clock = turnClock(run);
  const turn = clock ? theme.fg(clock.color, clock.text) + " " : "";
  const room = Math.max(0, width - visibleWidth(prefix + turn));
  const activity =
    run.active_tools.length || showGeneration
      ? renderActivity(run.active_tools, run, theme, room)
      : theme.fg("dim", clipPlainText(singleLineText(system ?? "thinking…"), room));
  return prefix + turn + activity;
}

// Allow extra activity lines on tall terminals without growing the dock unbounded.
const MAX_WIDGET_LINES = 16;
/**
 * Conservative fullscreen baseline, not a measurement of this host: widget
 * spacer 1 + editor minimum 3 + footer 2 + status 1 + one queued prompt 3
 * (SDK spacer, message, and dequeue hint) + transcript 2. A taller editor,
 * more queued prompts, or other extension widgets can still shrink the dock;
 * this budget does not probe private SDK layout.
 */
const INPUT_CHROME_RESERVE = 12;
/** Missing or non-finite height uses a conservative six-line budget. */
export const lineBudget = (rows?: number): number =>
  Number.isFinite(rows)
    ? Math.max(0, Math.min(MAX_WIDGET_LINES, Math.floor(rows! / 3), rows! - INPUT_CHROME_RESERVE))
    : 6;

/** One rendered row plus the Agent it belongs to; `agent` is what turns a click
 * at row N into "open that Agent". Chrome carries none: the heading has its own
 * expansion action, while aggregate queued/overflow/owner rows are inert. */
interface Row {
  line: string;
  agent?: string;
  kind?: "branch" | "activity";
}
interface RowGroup {
  run?: WidgetRun;
  state: RowState;
  count: number;
}
interface AllocatedGroup {
  group: RowGroup;
  activity: boolean;
}
/** Geometry belongs to one paint, not the Owner or the shared widget binding. */
export interface WidgetFrame {
  lines: string[];
  hits: (string | undefined)[];
  headingWidth?: number;
  pagination?: {
    page: number;
    pages: number;
    row: number;
    prev?: [number, number];
    next?: [number, number];
  };
}

/** Pure body rendering. Returns the rows to display, already clipped to width. */
export function renderWidget(params: {
  /** Latest Run admission first, by the Owner's immutable enqueue sequence. */
  runs: readonly WidgetRun[];
  owner: WidgetOwner;
  spinnerFrame: number;
  width: number;
  theme: Theme;
  shouldShowFinished: (agent_id: string, status: RunView["status"]) => boolean;
  /** Explicit inspection pages through the complete projected roster. */
  expanded?: boolean;
  /** Total budget including heading, warning and controls. */
  maxLines?: number;
  page?: number;
  /** Mouse inspection entry: regular/unknown modes need no ordinary idle heading. */
  disclosure?: boolean;
  /** Opt-in Easter egg; normal disclosure uses arrows. */
  beerMugs?: boolean;
  thresholds?: UsageThresholds;
}): WidgetFrame {
  const {
    runs,
    owner,
    spinnerFrame,
    width,
    theme,
    shouldShowFinished,
    expanded = false,
    disclosure = true,
    beerMugs = false,
  } = params;
  const maxLines = Number.isFinite(params.maxLines)
    ? Math.max(0, Math.min(MAX_WIDGET_LINES, Math.floor(params.maxLines!)))
    : 6;
  if (maxLines === 0) return { lines: [], hits: [] };
  const eligible: RowGroup[] = [];
  const counts = new Map<WidgetRun["status"], number>();
  let hasActive = false,
    earlierQuestions = 0,
    rosterCost = 0;
  for (const run of runs) {
    const unfinished = active(run);
    const running = unfinished && run.status !== "queued";
    const earlier = hasEarlierQuestion(run);
    hasActive ||= unfinished;
    rosterCost += running ? 2 : 1;
    if (
      unfinished ||
      expanded ||
      run.status === "needs_input" ||
      earlier ||
      run.pending_updates > 0 ||
      shouldShowFinished(run.agent_id, run.status)
    )
      eligible.push({ run, state: stateOf(run, running), count: 1 });
    // Released failures remain inspectable, but capacity counts only residents.
    if (!run.resident) continue;
    const status = running ? "running" : run.status;
    counts.set(status, (counts.get(status) ?? 0) + 1);
    if (earlier) earlierQuestions++;
  }
  // Keep the full-capacity heading even with no active rows. A new Agent
  // needs a free slot; reusing a resident Agent does not.
  const saturated = owner.resident_limit > 0 && owner.resident >= owner.resident_limit;
  if (!eligible.length && !owner.blocked && !saturated && (!disclosure || owner.resident === 0))
    return { lines: [], hits: [] };

  const clip = (line: string) => truncateToWidth(withoutBreaks(line), width, ROW_ELLIPSIS);
  const color = owner.blocked ? "error" : hasActive ? "accent" : "dim";
  const states = ["needs_input", "running", "queued", "completed", "failed", "stopped"] as const;
  const summary = states
    .flatMap((status) => {
      const count = counts.get(status);
      if (!count) return [];
      // Keep summary glyphs static; animation belongs to individual Agent rows.
      if (status === "running") return theme.fg("accent", `${GLYPHS.running}${count}`);
      const presentation = runPresentation(status);
      return theme.fg(
        status === "completed" ? "dim" : presentation.color,
        `${presentation.glyph}${count}`,
      );
    })
    .join(" ");
  const questionSummary = earlierQuestions
    ? theme.fg("dim", " · ") + theme.fg("warning", `?${earlierQuestions} earlier`)
    : "";
  const capacity = saturated ? theme.fg("warning", " (full)") : "";
  // Reserve warning space before body allocation, never at the clipped bottom.
  const chrome = 1 + (owner.blocked && maxLines > 1 ? 1 : 0);
  const bodyBudget = maxLines - chrome;
  const needsPages = rosterCost > bodyBudget;
  const controlWidth = visibleWidth(`Prev ${runs.length}/${runs.length} Next`);
  const inspectable =
    runs.length > 0 &&
    bodyBudget >= (needsPages ? 2 : 1) &&
    width >= (needsPages ? controlWidth : 16);
  const disclosureGlyph = beerMugs ? (expanded ? "🍻" : "🍺") : expanded ? "▾" : "▸";
  const canDisclose =
    disclosure &&
    inspectable &&
    visibleWidth(`${disclosureGlyph} ${WIDGET_TITLE}${saturated ? " full" : ""}`) <= width;
  // Unavailable headings keep status dots by default. The opt-in Easter egg
  // keeps a single mug for branding, never an unavailable expanded marker.
  const glyph = canDisclose
    ? disclosureGlyph
    : beerMugs
      ? "🍺"
      : hasActive
        ? GLYPHS.agentsActive
        : GLYPHS.agentsIdle;
  const baseTitle = `${theme.fg(color, glyph)} ${theme.fg(color, WIDGET_TITLE)}`;
  const ownerError = owner.error ? singleLineText(owner.error).slice(0, 80) : "";
  const warning = theme.fg("error", `owner blocked${ownerError ? `: ${ownerError}` : ""}`);
  // The leading marker never moves. Keep capacity before optional counts;
  // drop counts first, then compact capacity if needed.
  const fallback =
    disclosure && runs.length && !canDisclose
      ? theme.fg("dim", " · ") + shortcutHint(theme, "", "Alt+A", { color: "dim" })
      : "";
  const prefix = baseTitle + capacity + questionSummary;
  const title = prefix + (summary ? theme.fg("dim", " · ") + summary : "") + fallback;
  const shortTitle = baseTitle + (saturated ? theme.fg("warning", " full") : "") + fallback;
  const headingTitle =
    visibleWidth(title) <= width
      ? title
      : visibleWidth(prefix + fallback) <= width
        ? prefix + fallback
        : shortTitle;
  const headingText = maxLines === 1 && owner.blocked ? warning : headingTitle;
  const heading = clip(headingText);
  const summaryWidth = visibleWidth(heading);
  const headingWidth = canDisclose && visibleWidth(headingText) <= width ? summaryWidth : 0;

  const pages = expanded && inspectable ? paginate(eligible, bodyBudget - Number(needsPages)) : [];
  const page = Math.max(0, Math.min(pages.length - 1, Math.floor(params.page ?? 0) || 0));
  const { shown, hidden } = expanded
    ? { shown: pages[page] ?? [], hidden: [] }
    : fitGroups(eligible, bodyBudget);
  // Compact columns follow painted Agent headers; expanded columns span pages.
  // Only a live row that lost its activity line needs the clock in its header.
  const prepared = new Map<WidgetRun, WidgetRow>();
  for (const { group, activity } of expanded ? pages.flat() : shown) {
    if (group.run)
      prepared.set(
        group.run,
        prepareWidgetRow(group.run, group.state === "running" && !activity, params.thresholds),
      );
  }
  const indent = visibleWidth(BRANCH) + 1;
  const rowWidth = Math.max(0, width - indent);
  const roster = [...prepared.values()];
  // Only fullscreen needs the figures to line up with labels after expansion.
  const labelOffset = disclosure || expanded ? summaryWidth - indent : 0;
  const columns = widgetColumns(roster, rowWidth, labelOffset);
  const layout = columns ?? inlineLayout(roster, rowWidth);
  const rows: Row[] = [
    { line: expanded && columns ? heading + theme.fg("dim", columns.labels()) : heading },
  ];
  const branch = (text: string, agent?: string) => {
    rows.push({ line: clip(`${theme.fg("dim", BRANCH)} ${text}`), agent, kind: "branch" });
  };
  if (owner.blocked && maxLines > 1) branch(`${theme.fg("error", GLYPHS.failure)} ${warning}`);
  for (const { group, activity } of shown) {
    const run = group.run;
    if (!run) {
      const { color, glyph } = runPresentation("queued");
      branch(`${theme.fg(color, glyph)} ${theme.fg("dim", `${group.count} queued`)}`);
      continue;
    }
    const row = prepared.get(run)!;
    const presentation = runPresentation(run.status, spinnerFrame, run.finishing);
    const icon = theme.fg(
      run.status === "completed" && run.limit_reached ? "warning" : presentation.color,
      presentation.glyph,
    );
    branch(
      renderHeader(row, icon, group.state === "running", theme, rowWidth, layout),
      run.agent_id,
    );
    if (activity)
      rows.push({
        line: clip(theme.fg("dim", TRUNK) + renderRunningActivity(run, theme, rowWidth)),
        agent: run.agent_id,
        kind: "activity",
      });
  }
  let pagination: WidgetFrame["pagination"];
  if (pages.length && needsPages) {
    // Pagination is click-only: no mnemonic emphasis may imply P/N keys.
    const hasNext = page + 1 < pages.length;
    const prev = shortcutHint(theme, "Prev", undefined, { color: page ? "muted" : "dim" });
    const next = shortcutHint(theme, "Next", undefined, { color: hasNext ? "muted" : "dim" });
    const prefix = prev + theme.fg("dim", ` ${page + 1}/${pages.length} `);
    pagination = { page, pages: pages.length, row: rows.length };
    if (page) pagination.prev = [0, visibleWidth(prev)];
    if (hasNext) {
      const from = visibleWidth(prefix);
      pagination.next = [from, from + visibleWidth(next)];
    }
    rows.push({ line: prefix + next });
  } else if (expanded && !inspectable && runs.length && bodyBudget > 0) {
    rows.push({ line: clip(shortcutHint(theme, "to inspect", "Alt+A", { color: "dim" })) });
  } else if (hidden.length) branch(renderOverflow(hidden, width, theme));
  closeLast(rows);
  return {
    lines: rows.map((row) => row.line),
    hits: rows.map((row) => row.agent),
    headingWidth,
    ...(pagination ? { pagination } : {}),
  };
}

function paginate(groups: readonly RowGroup[], budget: number): AllocatedGroup[][] {
  const pages: AllocatedGroup[][] = [[]];
  let used = 0;
  for (const group of groups) {
    const activity = group.state === "running" && budget >= 2;
    const cost = activity ? 2 : 1;
    if (used + cost > budget) {
      pages.push([]);
      used = 0;
    }
    pages.at(-1)!.push({ group, activity });
    used += cost;
  }
  return pages;
}

function fitGroups(
  eligible: readonly RowGroup[],
  maxBody: number,
): { shown: AllocatedGroup[]; hidden: RowGroup[] } {
  if (maxBody <= 0) return { shown: [], hidden: [] };
  // Replace ordinary queued Runs with one inert count at the first one's position.
  const groups: RowGroup[] = [];
  let queued: RowGroup | undefined;
  for (const group of eligible) {
    if (group.state !== "queued") groups.push(group);
    else if (queued) queued.count++;
    else {
      queued = { state: "queued", count: 1 };
      groups.push(queued);
    }
  }
  if (groups.length <= maxBody) {
    let room = maxBody - groups.length;
    const shown = groups.map((group) => ({
      group,
      activity: group.state === "running" && room-- > 0,
    }));
    return { shown, hidden: [] };
  }
  const slots = maxBody - 1; // Leave the last line for the overflow count.
  // Newer ordinary rows must not hide all blocked questions or live work.
  // A question wins the only slot; with two slots both identities are reserved.
  const reserved = [
    groups.find(
      (group) =>
        hasEarlierQuestion(group.run) || (group.state === "needs input" && group.run?.has_question),
    ),
    groups.find((group) => group.state === "running"),
  ]
    .filter((group): group is RowGroup => group !== undefined)
    .slice(0, slots);
  const selected = new Set(reserved);
  for (const group of groups) {
    if (selected.size >= slots) break;
    selected.add(group);
  }
  // Reserve identities without changing the roster order. No room for activity.
  const shown: AllocatedGroup[] = [];
  const hidden: RowGroup[] = [];
  for (const group of groups) {
    if (selected.has(group)) shown.push({ group, activity: false });
    else hidden.push(group);
  }
  return { shown, hidden };
}

function renderOverflow(groups: readonly RowGroup[], width: number, theme: Theme): string {
  const counts = new Map<RowState, number>();
  let total = 0,
    earlier = 0;
  for (const { state, count, run } of groups) {
    counts.set(state, (counts.get(state) ?? 0) + count);
    total += count;
    if (hasEarlierQuestion(run)) earlier++;
  }
  const hidden = ROW_STATES.filter(({ state }) => counts.has(state)).map((entry) => ({
    ...entry,
    count: counts.get(entry.state)!,
  }));
  const other = hidden
    .filter((entry) => !("signal" in entry))
    .reduce((sum, entry) => sum + entry.count, 0);
  const signals = hidden.flatMap((entry) =>
    "signal" in entry ? [`${entry.signal}${entry.count}`] : [],
  );
  // An earlier question overlaps a Run's real lifecycle count, not another
  // hidden Agent and not a change to a stopped Run's status.
  const earlierWords = earlier ? `; ${earlier} earlier question${earlier === 1 ? "" : "s"}` : "";
  const earlierSignal = earlier ? `old?${earlier} ` : "";
  const choices = [
    `+${total} more (${hidden.map(({ state, count }) => `${count} ${state}`).join(", ")}${earlierWords})`,
    `+${total} more (${earlierSignal}${hidden.map(({ short, count }) => `${short}${count}`).join(" ")})`,
    `+${total} (${earlierSignal}${[...signals, ...(other ? [`other${other}`] : [])].join(" ")})`,
  ];
  const text = choices.find((text) => visibleWidth(`${BRANCH} ${text}`) <= width) ?? choices[2]!;
  return theme.fg("dim", text);
}
// Close the last painted branch, which might be an overflow count. A trailing
// activity line loses its trunk; the header above it owns the corner.
function closeLast(rows: Row[]): void {
  const last = rows.findLastIndex((row) => row.kind !== undefined);
  if (last < 1) return;
  const trailing = rows[last]!;
  if (trailing.kind === "activity" && rows[last - 1]?.kind === "branch") {
    rows[last - 1]!.line = rows[last - 1]!.line.replace(BRANCH, LAST);
    trailing.line = trailing.line.replace(TRUNK, "   ");
  } else trailing.line = trailing.line.replace(BRANCH, LAST);
}
