import { truncateToWidth, visibleWidth, type Color } from "@earendil-works/pi-tui";
import type { RunView } from "../../hearth/core/index.ts";
import { formatClock, formatDuration, formatPercent } from "../../joinery/format.ts";
import { contextFigure, usagePercent } from "../../../src/shared/usage-figures.mjs";
import { DEFAULT_USAGE_THRESHOLDS } from "../../../src/settings/ui.ts";
import type { ActiveTool, GenerationPreview } from "../runtime/activity-types.ts";
import {
  singleLineToolArgumentDisplay,
  singleLineToolArgumentText,
} from "../presentation/tool-argument-text.ts";
import { clipPlainText, previewText, singleLineText } from "./text.ts";
import { safeStyledRow } from "./styled-row.ts";

export { DEFAULT_USAGE_THRESHOLDS, type UsageThresholds } from "../../../src/settings/ui.ts";
export { paintFigure } from "../../../src/shared/usage-figures.mjs";
export type FigureColor = string | { readonly fg: Color };

export const GLYPHS = {
  turns: "↻",
  success: "✓",
  failure: "✗",
  stopped: "■",
  question: "?",
  subLine: "⎿",
  toolCall: "▸",
  running: "▹",
  queued: "◦",
  agentsActive: "●",
  agentsIdle: "○",
} as const;
export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export type Theme = {
  fg(color: string, text: string): string;
  style?(text: string, options: { fg: Color }): string;
  bold(text: string): string;
  italic?(text: string): string;
  /** Selected tab names use the host's underline, with accent/bold as the fallback. */
  underline?(text: string): string;
};

const TOOL_ACTION: Record<string, { verb: string; noun?: string; joiner?: string }> = {
  read: { verb: "reading", noun: "files" },
  bash: { verb: "running", noun: "commands" },
  edit: { verb: "editing", noun: "files" },
  write: { verb: "writing", noun: "files" },
  grep: { verb: "searching", noun: "patterns" },
  find: { verb: "finding", noun: "patterns" },
  ls: { verb: "listing", noun: "directories" },
  ask_parent: { verb: "asking parent", joiner: ": " },
  tell_parent: { verb: "updating parent", joiner: ": " },
};
/** A downstream activity path is already encoded. Strip its encoded cwd
 * prefix if present, but never interpret its visible escapes as raw input. */
export function shortDisplayPath(value: string, cwd: string, columns: number): string {
  const path = singleLineToolArgumentDisplay(value);
  const base = singleLineToolArgumentText(cwd);
  const relative = base && path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
  return shortPlainPath(relative, columns);
}

/** Tail clipping only: the identifying path has already been escaped. */
function shortPlainPath(relative: string, columns: number): string {
  if (visibleWidth(relative) <= columns) return relative;
  const parts = relative.split("/");
  let tail = parts.pop() ?? relative;
  while (parts.length && visibleWidth(`…/${parts[parts.length - 1]}/${tail}`) <= columns)
    tail = `${parts.pop()}/${tail}`;
  return clipPlainText(parts.length ? `…/${tail}` : tail, columns);
}

interface ActivityPart {
  action: string;
  detail?: string;
  path?: boolean;
}

/** Compact prose only. Simplify leading Markdown, never inline code, globs or
 * arithmetic. Removing an unfinished leading ** also keeps its left edge steady
 * when the matching closing marker arrives. */
export function generationLine(text: string): string {
  const line =
    previewText(text)
      .split("\n")
      .findLast((part) => part.trim())
      ?.trim() ?? "";
  return line
    .replace(/^(?:#{1,6}\s+|[-+*]\s+|\d{1,3}[.)]\s+)/, "")
    .replace(/^\*\*((?=[\p{L}\p{N}])\S(?:[^*]*\S)?)\*\*/u, "$1")
    .replace(/^\*\*(?=[\p{L}\p{N}])/u, "");
}

function activityParts(tools: readonly ActiveTool[], live: GenerationPreview): ActivityPart[] {
  if (tools.length <= 2 && tools.length > 0)
    return tools.map((tool) => {
      const name = singleLineText(tool.name),
        detail = tool.detail ? singleLineToolArgumentDisplay(tool.detail) : "";
      const action = TOOL_ACTION[name];
      return {
        action: `${action?.verb ?? name}${detail ? (action?.joiner ?? " ") : "…"}`,
        detail,
        path: ["read", "edit", "write", "ls"].includes(name),
      };
    });
  if (tools.length > 2) {
    const groups = new Map<string, number>();
    for (const tool of tools) {
      const name = singleLineText(tool.name);
      groups.set(name, (groups.get(name) ?? 0) + 1);
    }
    const parts = [...groups].map(([name, count]): ActivityPart => {
      const action = TOOL_ACTION[name];
      return {
        action: action?.verb ?? name,
        detail: count > 1 && action?.noun ? ` ${count} ${action.noun}` : "",
      };
    });
    parts[parts.length - 1]!.detail += "…";
    return parts;
  }
  if (live.preparing_tool !== undefined)
    return [{ action: "preparing ", detail: `${singleLineText(live.preparing_tool) || "tool"}…` }];
  if (!live.channel) return [{ action: "thinking…" }];
  const thinking = live.channel === "thinking";
  const line = generationLine(thinking ? (live.thinking ?? "") : live.preview);
  return line
    ? [{ action: thinking ? "thinking: " : "replying: ", detail: line }]
    : [{ action: thinking ? "thinking…" : "replying…" }];
}

/** Small calls get their natural width; the remaining columns go to long calls
 * rather than reserving an unused half-row for e.g. `reading a.ts`. */
function activityWidths(parts: readonly ActivityPart[], columns: number): number[] {
  const available = Math.max(0, columns - (parts.length - 1) * 2);
  const widths = parts.map((part) => visibleWidth(part.action + (part.detail ?? "")));
  if (widths.reduce((sum, width) => sum + width, 0) <= available) return widths;
  const result = new Array<number>(parts.length).fill(0);
  let remaining = available,
    count = parts.length;
  for (const index of widths.map((_, index) => index).sort((a, b) => widths[a]! - widths[b]!)) {
    const room = Math.min(widths[index]!, Math.floor(remaining / count));
    result[index] = room;
    remaining -= room;
    count--;
  }
  return result;
}

function activityText(parts: readonly ActivityPart[], columns: number, theme: Theme): string {
  if (columns < (parts.length - 1) * 2)
    return theme.fg(
      "dim",
      clipPlainText(parts.map((part) => part.action + (part.detail ?? "")).join(", "), columns),
    );
  const widths = activityWidths(parts, columns);
  return parts
    .map((part, index) => {
      const room = widths[index]!;
      const detailRoom = Math.max(0, room - visibleWidth(part.action));
      const detail =
        part.path && part.detail ? shortPlainPath(part.detail, detailRoom) : (part.detail ?? "");
      const clipped = clipPlainText(part.action + detail, room);
      const action = clipped.startsWith(part.action) ? part.action : clipped;
      // Clip plain strings first, then color every visible cell, including ….
      return (
        theme.fg("dim", action) +
        (clipped.length > action.length ? theme.fg("muted", clipped.slice(action.length)) : "")
      );
    })
    .join(theme.fg("dim", ", "));
}

/** Observed occupancy as a percentage, including values over 100. */
export function contextPercent(
  context: NonNullable<RunView["runtime"]>["context"],
): number | undefined {
  if (
    context?.tokens == null ||
    !Number.isSafeInteger(context.tokens) ||
    context.tokens < 0 ||
    !Number.isSafeInteger(context.context_window) ||
    context.context_window <= 0
  )
    return undefined;
  return usagePercent(context.tokens, context.context_window);
}

export function formatContext(
  context: NonNullable<RunView["runtime"]>["context"],
  thresholds = DEFAULT_USAGE_THRESHOLDS,
) {
  return contextFigure(contextPercent(context), thresholds.contextUsage, formatPercent);
}

export const formatDrain = (drain: NonNullable<RunView["drain"]>): string =>
  `draining ${formatClock(drain.elapsed_ms)}, awaiting ${drain.waiting_for === "sdk_idle" ? "SDK idle" : "tracked inputs or abort"}`;
/** Time ticks in whole seconds until it `ended`; then it says how long that took. */
export const formatElapsed = (milliseconds: number, ended: boolean): string =>
  (ended ? formatDuration : formatClock)(milliseconds);
export const formatTurns = (turns: number, max: number): string => `${GLYPHS.turns}${turns}/${max}`;

/** Fit the widget's activity to the space left after the turn clock. */
export function renderActivity(
  tools: readonly ActiveTool[],
  live: GenerationPreview,
  theme: Theme,
  columns: number,
): string {
  const width =
    columns === Infinity
      ? Infinity
      : Number.isFinite(columns)
        ? Math.max(0, Math.floor(columns))
        : 0;
  const text = activityText(activityParts(tools, live), width, theme);
  // Fit and color the complete preview before styling it, so the action and
  // content share emphasis without pulling the separate turn clock into it.
  return text && theme.italic ? theme.italic(text) : text;
}

/** Fold row breaks without removing already-applied theme styling. This is
 * deliberately NOT a sanitizer: raw fields must pass through plainText or
 * singleLineText before styling, measuring or assembling a rendered row. */
const ROW_BREAKS = /[\t\n\v\f\r\u0085\u2028\u2029]+/g;
export const withoutBreaks = (text: string): string => text.replace(ROW_BREAKS, " ");

export interface TranscriptFrame {
  readonly lineCount: number;
  slice(start: number, count: number): string[];
  /** Presentation-only stable read anchor, scoped to THIS frame's already
   * captured block heights/identities (and the streaming tail's component
   * identity): anchorAt(row) identifies the message block the row falls
   * inside plus the row's offset within it, without resampling the source;
   * resolveAnchor(anchor) maps an anchor back under a LATER frame's layout,
   * clamping within the same block if it collapsed. Both are pure reads over
   * the frame's own snapshot: a frame keeps its scope even if the source
   * changes afterwards, and an anchor whose block the new frame's retained
   * history no longer contains (compaction/branch rewrite, another pane, a
   * finished stream) resolves to undefined — no position is invented.
   * Frames without these methods give NO stability guarantee; callers must
   * not silently assume one. */
  anchorAt?(row: number): unknown;
  resolveAnchor?(anchor: unknown): number | undefined;
}
export interface TranscriptRows {
  /** Capture settled history and the streaming tail once for a pane frame. */
  frame(width: number): TranscriptFrame;
  /** Presentation-only default expansion for settled, successful tool cards.
   * Active/incomplete and failed cards stay expanded; implementers invalidate
   * only the caches whose cards actually changed. */
  setToolsExpanded?(expanded: boolean): void;
}
/** Filter even SDK-styled rows before fitting them. Replaying Pi's OSC 133
 * turn markers on each scroll would turn viewport positions into terminal
 * prompt marks. OSC 8 links and SGR styling belong to the displayed content. */
export const paneRow = (line: string, width: number): string => {
  const safe = safeStyledRow(line);
  // Styled ASCII that already fits is returned byte-for-byte by the SDK's
  // truncator, but only after accounting for the row's visible width. A
  // fitting row needs only the length check; measure styled rows only when
  // the length check cannot decide.
  // Keep Unicode on the original path: stripping ANSI before measuring can
  // join graphemes that the truncator observes as separate runs.
  if (
    width > 0 &&
    !/[\u0080-\uffff]/.test(safe) &&
    (safe.length <= width || (safe.includes("\x1b") && visibleWidth(safe) <= width))
  )
    return safe;
  return truncateToWidth(safe, width, "…");
};
