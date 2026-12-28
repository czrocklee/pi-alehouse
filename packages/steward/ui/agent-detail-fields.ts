import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { shortcutHint } from "../../joinery/controls.ts";
import { singleLineToolArgumentDisplay } from "../presentation/tool-argument-text.ts";
import { generationLine, shortDisplayPath, type Theme, type UsageThresholds } from "./format.ts";
import {
  appendRunFacts,
  collectRunDiagnostics,
  layoutRunInfo,
  renderRunMetrics,
  runActivity,
  SEVERITY_STYLE,
  shortId,
  startRunFields,
  usageCosts,
} from "./run-fields.ts";
import { activityPresentation, agentIdentity, hasLiveTurn } from "./run-presentation.ts";
import type { AgentDetailSource } from "./subagents-widget.ts";
import { clipPlainText, previewText, singleLineText, wrapPlainText as wrapText } from "./text.ts";

/** Live child state the panel shows beside the Run projection. */
export type DetailLive = AgentDetailSource["live"];
export interface DetailInput {
  thresholds?: UsageThresholds;
  view: AgentDetailSource["view"];
  live: DetailLive;
}
export interface DetailEntry {
  agent_id: string;
  input: DetailInput;
}

/** The panel's title: who, which Run and what it does. The Run cue never yields:
 * the task goes first, then the tag, then the name shortens. A task or a name
 * is not worth a cell or two, so each has a floor. */
export function renderDetailTitle(input: DetailInput, theme: Theme, width: number): string {
  const { view } = input;
  const spec = view.spec;
  const { name, tag } = agentIdentity(view.name, spec.role, spec.difficulty);
  const task = singleLineText(view.description).trim() || "task";
  const marker =
    Number.isSafeInteger(view.task) && view.task > 0
      ? `#${view.task}`
      : shortId(singleLineText(view.run_id));
  const room = Math.max(0, Math.floor(width));
  if (room < 1) return "";
  const cue = theme.fg("dim", ` · ${marker}`);
  const cueWidth = 3 + visibleWidth(marker);
  const tagText = tag ? theme.fg("dim", ` (${tag})`) : "";
  const tagWidth = tag ? visibleWidth(` (${tag})`) : 0;
  const taskFloor = Math.min(8, visibleWidth(task));
  const identity = (nameRoom: number): string =>
    theme.fg("accent", theme.bold(clipPlainText(name, Math.max(1, Math.min(32, nameRoom)))));
  // Three cells including the ellipsis; a shorter name keeps all of it.
  const nameFloor = Math.min(3, visibleWidth(name));
  const withTask = (nameRoom: number, nameTag: string): string | undefined => {
    if (nameRoom < nameFloor) return undefined;
    const head = identity(nameRoom) + nameTag + cue;
    const taskRoom = room - visibleWidth(head) - 1;
    if (taskRoom < taskFloor) return undefined;
    return head + " " + theme.fg("muted", clipPlainText(task, taskRoom));
  };
  return (
    withTask(room - tagWidth - cueWidth - 1 - taskFloor, tagText) ??
    withTask(room - cueWidth - 1 - taskFloor, "") ??
    (room - cueWidth >= 1 ? identity(room - cueWidth) + cue : undefined) ??
    truncateToWidth(cue, room, "…")
  );
}

/** The Agent's current activity follows its Run usage and precedes diagnostics. */
export function renderDetailFields(
  input: DetailInput,
  theme: Theme,
  width: number,
  wrap = wrapText,
): string[] {
  const { view, live, thresholds } = input;
  const fields = startRunFields(view, theme, width, wrap);
  appendRunFacts(fields, view, {
    thresholds,
    resumable: view.resumable,
    cost: usageCosts(view.usage, view.agent_cost).text,
  });
  const { field, blank, lineRoom, oneLineField } = fields;
  field(
    "calls",
    `${live.tool_uses} use${live.tool_uses === 1 ? "" : "s"}` +
      (live.active_tools.length ? ` · ${live.active_tools.length} running` : ""),
  );

  if (live.active_tools.length) {
    blank();
    for (const [i, tool] of live.active_tools.entries()) {
      const name = singleLineText(tool.name);
      let detail = singleLineToolArgumentDisplay(tool.detail ?? "…");
      if (["read", "edit", "write", "ls"].includes(name)) {
        detail = shortDisplayPath(
          detail,
          view.spec.cwd,
          Math.max(0, lineRoom - visibleWidth(`${name} `)),
        );
      }
      oneLineField(
        i === 0 ? "active" : "",
        `${name} ${detail}`,
        "accent",
        singleLineToolArgumentDisplay,
      );
    }
  }
  if (activityPresentation(runActivity(view)).showGeneration) {
    // The native transcript already holds the full streaming message. Keep each
    // supplemental preview to one row, clipping plain text before theme styling.
    const thinking = generationLine(live.thinking ?? ""),
      draft = generationLine(live.preview);
    if (thinking) {
      blank();
      oneLineField("thinking", thinking);
    }
    if (draft) {
      blank();
      oneLineField("draft", draft);
    }
    if (live.preparing_tool !== undefined) {
      blank();
      oneLineField("preparing", singleLineText(live.preparing_tool) || "tool");
    }
  }

  // Info lists the same facts as the attention rows, in field order rather than by priority.
  fields.diagnostics(detailDiagnostics(view));
  return fields.rows;
}

/** The optional wrapper lets the pane reuse its bounded wrapping cache. */
export function renderDetailInfo(
  input: DetailInput,
  theme: Theme,
  width: number,
  wrap = wrapText,
): string[] {
  return layoutRunInfo(width, (column) => renderDetailFields(input, theme, column, wrap));
}

/** The title already names the role. Ordinary running and completed work
 * needs only a glyph, leaving room for the Agent total and any Run badges. */
export function renderDetailSummary(
  input: DetailInput,
  theme: Theme,
  width: number,
  options: { spinnerFrame?: number } = {},
): string[] {
  const { view, thresholds, live } = input;
  return renderRunMetrics({ view, thresholds }, theme, width, {
    spinnerFrame: options.spinnerFrame,
    cost: usageCosts(view.usage, view.agent_cost),
    glyphOnly: view.status === "completed" || hasLiveTurn(runActivity(view)),
    decorateModel(model, room) {
      // runModel can be the effort alone. Badges require the full model label.
      if (!live.badges || !visibleWidth(singleLineText(view.spec.model))) return model;
      for (const icon of live.badges) {
        const next = `${model} ${icon}`;
        if (visibleWidth(next) > room) break;
        model = next;
      }
      return model;
    },
  });
}

/** One operator-facing attention fact. `severity` classifies the fact for tab
 * markers: a question or an informational admission is never a warning `!`. */
export interface DetailAttentionNote {
  key: string;
  priority: number;
  glyph: string;
  color: string;
  text: string;
  severity?: keyof typeof SEVERITY_STYLE;
}

function detailDiagnostics(view: DetailInput["view"]) {
  const entries = collectRunDiagnostics(view, view.unavailable_reason);
  if (view.reopenedQuestion) {
    const question = `task #${view.reopenedQuestion.task} still needs an answer: ${view.reopenedQuestion.text}`;
    entries.unshift({
      severity: "question",
      label: "question",
      fieldText: question,
      key: "reopened-question",
      priority: 1,
      noteText: question,
    });
  }
  return entries;
}

/** The pure attention collection, ordered by what blocks progress soonest.
 * One source for the attention rows, the agent-tab markers and the caller's
 * own overflow counts, so their predicates cannot drift apart. Collecting a
 * note is a projection only: it acknowledges and consumes nothing. */
export function getDetailAttentionNotes(input: DetailInput): readonly DetailAttentionNote[] {
  return detailDiagnostics(input.view)
    .filter((entry) => "noteText" in entry)
    .map((entry) => ({
      key: entry.key,
      priority: entry.priority,
      ...SEVERITY_STYLE[entry.severity],
      text: entry.noteText,
      severity: entry.severity,
    }))
    .sort((a, b) => a.priority - b.priority);
}

export interface DetailAttentionOptions {
  /** Info is already open: overflow counts must not advertise opening it. */
  info?: boolean;
  /** Rows painted before the rest are counted; the default is two, zero none. */
  maxRows?: number;
  /** The caller's final collection, including any transient display facts. */
  notes?: readonly DetailAttentionNote[];
}

/** At most `maxRows` (default two) bounded single-line rows for what the
 * operator must not miss, ordered by what blocks progress soonest. Notes
 * beyond the last shown row are counted (`+N`), with the Info key only when
 * that page is not already open; with zero rows the caller presents that cue from the
 * collected notes. Rendering a note is a projection only: it acknowledges
 * and consumes nothing. */
export function renderDetailAttention(
  input: DetailInput,
  theme: Theme,
  width: number,
  options: DetailAttentionOptions = {},
): string[] {
  const ordered =
    options.notes?.toSorted((a, b) => a.priority - b.priority) ?? getDetailAttentionNotes(input);
  const shown = ordered.slice(0, Math.max(0, options.maxRows ?? 2));
  const hidden = ordered.length - shown.length;
  if (!shown.length) return [];
  const plain = (note: DetailAttentionNote): string => singleLineText(`${note.glyph} ${note.text}`);
  // The inline key is the same shortcut styling the footer controls use.
  const info = shortcutHint(theme, "info", "I", { color: "dim" });
  return shown.map((note, index) => {
    const last = index === shown.length - 1;
    // The hidden-note counter yields its wording before the note text does,
    // but the count itself stays as long as one column of text remains.
    const suffixes =
      hidden > 0 && last
        ? [
            ...(!options.info
              ? [
                  theme.fg("dim", ` · +${hidden} · `) + info,
                  theme.fg("dim", ` +${hidden} · `) + info,
                ]
              : []),
            theme.fg("dim", ` · +${hidden}`),
            theme.fg("dim", ` +${hidden}`),
            "",
          ]
        : [""];
    for (const suffix of suffixes) {
      const room = width - visibleWidth(suffix);
      if (room >= 4) return theme.fg(note.color, clipPlainText(plain(note), room)) + suffix;
    }
    return theme.fg(note.color, clipPlainText(plain(note), width));
  });
}

/** One bounded page of already-settled Run output, never the Agent transcript. */
export interface RetainedRunResult {
  text: string;
  moreRetained: boolean;
  retentionTruncated: boolean;
}

const RESULT_PREVIEW_ROWS = 12;

/** An independent full-width Info section. Bound the wrapped display as well
 * as the read, and distinguish our preview limit from loss in Owner memory. */
export function renderRetainedRunResult(
  result: RetainedRunResult | undefined,
  theme: Theme,
  width: number,
): string[] {
  if (!result)
    return wrapText("The retained result is unavailable.", width).map((row) =>
      theme.fg("dim", row),
    );
  const text = previewText(result.text);
  const rows = wrapText(text.trim() ? text : "No displayable result text.", width);
  const previewClipped = result.moreRetained || rows.length > RESULT_PREVIEW_ROWS;
  const title =
    "Retained result" +
    (previewClipped ? " · preview clipped" : "") +
    (result.retentionTruncated ? " · Owner retention truncated" : "");
  return [
    ...wrapText(title, width).map((row) => theme.bold(row)),
    ...rows.slice(0, RESULT_PREVIEW_ROWS),
  ];
}
