import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { reported, type UsageComponent } from "../../hearth/core/index.ts";
import {
  cacheHitRate,
  formatPrompt,
  formatUsageTokens,
} from "../../../src/shared/usage-figures.mjs";
import { shortcutHint } from "../../joinery/controls.ts";
import { validDifficulty } from "../difficulty.ts";
import type { HearthRunView } from "../../hearth/index.ts";
import type { DetailRunView } from "./subagents-widget.ts";
import type { ActiveTool, GenerationPreview } from "../runtime/activity-types.ts";
import { singleLineToolArgumentDisplay } from "../presentation/tool-argument-text.ts";
import {
  contextPercent,
  formatContextPercent,
  formatContextTokens,
  formatCost,
  formatDrain,
  formatMs,
  formatTurns,
  generationLine,
  GLYPHS,
  shortDisplayPath,
  type Theme,
} from "./format.ts";
import { clipPlainText, previewText, singleLineText, wrapPlainText as wrapText } from "./text.ts";
import {
  activityPresentation,
  agentIdentity,
  contextTint,
  formatModelEffort,
  needsInputWording,
  runPresentation,
  turnsElevated,
  turnsTint,
} from "./run-presentation.ts";
import { widgetCostPair } from "./widget-cost.ts";

/** Label column, so every field's value starts at the same place. */
const LABEL = 10;
/** A shortened model name never drops below a readable fragment: four
 * literal cells beside the ellipsis. */
const MODEL_FLOOR = 5;

/** A label as wide as its own column would run into the value, so clamp it here
 * rather than trusting every call site to stay short. */
const key = (label: string): string =>
  label.length >= LABEL ? `${label.slice(0, LABEL - 1)} ` : label.padEnd(LABEL);

/** Live child state the pane shows beside the Run projection. */
export interface DetailLive extends GenerationPreview {
  active_tools: readonly ActiveTool[];
  tool_uses: number;
}
export interface DetailInput {
  view: DetailRunView;
  live: DetailLive;
}

const reopenedQuestionText = ({ task, text }: NonNullable<DetailRunView["reopenedQuestion"]>) =>
  `task #${task} still needs an answer: ${text}`;

/** A heuristic estimate, marked as approximate wherever it is shown. */
const approxContextTokens = (tokens: number | null, unknown: string): string =>
  tokens === null ? unknown : `≈${formatContextTokens(tokens)}`;
const shortId = (value: string): string =>
  value.length <= 14 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`;
/** Busy describes reuse availability, not a session fault. Keep the core fact
 * unchanged while excluding it from both the Info diagnostics and attention. */
const sessionProblem = (view: HearthRunView): string | undefined =>
  view.unavailable_reason === "agent_busy" ? undefined : view.unavailable_reason;

/** The pane's own title row: identity and task at the left. The lifecycle
 * status lives in the bottom metrics row and the frame's close control is the
 * pane's own, so this row is content only. The task/Run cue never scrolls
 * away: task text truncates first, then the identity shortens. The tag yields
 * before the name falls below three terminal cells including the ellipsis;
 * a shorter name can keep the tag while it still fits whole. */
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
  // A task-bearing title reserves readable task context and name cells. If
  // both cannot fit, keep identity plus Run cue rather than a bare-ellipsis name.
  const taskFloor = Math.min(8, visibleWidth(task));
  const identity = (nameRoom: number): string =>
    theme.bold(clipPlainText(name, Math.max(1, Math.min(32, nameRoom))));
  // With or without a tag, reserve three terminal cells including the
  // ellipsis; a name that is itself shorter keeps all of it.
  const nameFloor = Math.min(3, visibleWidth(name));
  const withTask = (nameRoom: number, nameTag: string): string | undefined => {
    if (nameRoom < nameFloor) return undefined;
    const head = identity(nameRoom) + nameTag;
    const taskRoom = room - visibleWidth(head) - 2 - cueWidth;
    if (taskRoom < taskFloor) return undefined;
    return head + "  " + theme.fg("muted", clipPlainText(task, taskRoom)) + cue;
  };
  // A narrower row drops the tag before the identity falls below that floor,
  // then the task yields, and finally the cue alone remains, clipped.
  return (
    withTask(room - tagWidth - cueWidth - 2 - taskFloor, tagText) ??
    withTask(room - cueWidth - 2 - taskFloor, "") ??
    (room - cueWidth >= 1 ? identity(room - cueWidth) + cue : undefined) ??
    truncateToWidth(cue, room, "…")
  );
}

/**
 * Everything the widget's one line cannot hold: identity, spec,
 * lifecycle, usage, every active tool with its argument, and each stalling
 * condition under its own label. The transcript follows these rows and is
 * rendered by Pi's own components, not here.
 */
export function renderDetailFields(
  input: DetailInput,
  theme: Theme,
  width: number,
  wrap = wrapText,
): string[] {
  const { view, live } = input;
  const inner = Math.max(8, width - LABEL - 2);
  const out: string[] = [];
  const field = (label: string, value: string, color = "text"): void => {
    for (const [i, line] of wrap(value, inner).entries()) {
      out.push(
        truncateToWidth(
          `  ${theme.fg("dim", i === 0 ? key(label) : " ".repeat(LABEL))}` +
            (color === "text" ? line : theme.fg(color, line)),
          width,
        ),
      );
    }
  };
  const lineRoom = Math.max(0, width - LABEL - 2);
  const oneLineField = (
    label: string,
    value: string,
    color = "muted",
    display = singleLineText,
  ): void => {
    out.push(
      theme.fg("dim", clipPlainText(`  ${key(label)}`, Math.max(0, width))) +
        theme.fg(color, clipPlainText(display(value), lineRoom)),
    );
  };
  const blank = (): void => {
    if (out.length && out[out.length - 1] !== "") out.push("");
  };

  if (view.description) {
    field("task", view.description);
    blank();
  }
  field(
    "run",
    `${shortId(singleLineText(view.run_id))} · agent ${shortId(singleLineText(view.agent_id))}` +
      (view.history_ref
        ? ` · session ${shortId(singleLineText(view.history_ref.session_id))}`
        : ""),
  );
  const s = view.spec;
  // Only admitted route facts; a missing or invalid rating is not inferred.
  if (validDifficulty(s.difficulty)) field("slot", `d${s.difficulty}`);
  field("model", s.model);
  field("effort", `${s.thinking} · fixed at creation`);
  field("cwd", s.cwd);
  field(
    "phase",
    [view.phase, view.resumable ? "resumable" : "", view.execution_exited ? "exited" : ""]
      .filter(Boolean)
      .join(" · "),
  );
  if (view.status === "queued") {
    if (view.queued_for === "dependencies") field("queue", "waiting for dependencies");
    else if (view.queued_for === "capacity") field("queue", "waiting for provider capacity");
    if (view.blocked_by?.length)
      field("depends", (view.dependencyLabels ?? view.blocked_by.map(shortId)).join(" · "));
  }
  if (!view.execution_exited && view.drain) field("drain", formatDrain(view.drain), "warning");
  else if (!view.execution_exited && view.runtime) field("activity", view.runtime.activity);
  if (view.model_stop_reason) field("model stop", view.model_stop_reason);
  const context = view.runtime?.context;
  if (context)
    field(
      "context",
      `${approxContextTokens(context.tokens, "unknown")}/` +
        `${formatContextTokens(context.context_window)} tokens · ${formatContextPercent(context)}`,
    );

  blank();
  const clock =
    view.turn_elapsed_ms !== undefined ? ` · this turn ${formatMs(view.turn_elapsed_ms)}` : "";
  field(
    "turns",
    `${formatTurns(view.turns, view.max_turns)}${clock} · total ${formatMs(view.elapsed_ms)}`,
  );
  field(
    "execution",
    view.execution_elapsed_ms === undefined ? "not started" : formatMs(view.execution_elapsed_ms),
  );
  const u = view.usage;
  const count = (name: UsageComponent): string =>
    formatUsageTokens(u?.total[name], u?.partial.includes(name), "detailed");
  field(
    "tokens",
    u
      ? `in ${count("input")} · out ${count("output")} · ` +
          `cache r ${count("cache_read")} · w ${count("cache_write")}`
      : "not reported",
  );
  // Observed usage reaches the host as session usage entries at the binding's
  // drain points. Rendering neither drains that accounting nor acknowledges
  // communication.
  field(
    "cost",
    widgetCostPair(reported(u, "cost"), u?.partial.includes("cost"), view.agent_cost, formatCost) ||
      "not reported",
  );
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
        detail = shortDisplayPath(detail, s.cwd, Math.max(0, lineRoom - visibleWidth(`${name} `)));
      }
      oneLineField(
        i === 0 ? "active" : "",
        `${name} ${detail}`,
        "accent",
        singleLineToolArgumentDisplay,
      );
    }
  }
  if (activityPresentation({ ...view, finishing: view.finalization_pending }).showGeneration) {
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

  // Label, colour, text: the same facts the attention rows collect, listed
  // here in the Info page's own fixed order rather than by attention priority.
  const diagnostics = collectDiagnostics(view).filter(
    (entry): entry is DiagnosticEntry & { label: string; fieldText: string } =>
      entry.label !== undefined && entry.fieldText !== undefined,
  );
  if (diagnostics.length) {
    blank();
    for (const entry of diagnostics)
      field(entry.label, entry.fieldText, SEVERITY_STYLE[entry.severity].color);
  }

  return out;
}

/** The live-turn clock in whole, floored seconds: `18s`, `1m02s`. One spelling
 * per magnitude keeps every tick the same shape. */
const turnClockText = (ms: number): string => {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  return seconds < 60
    ? `${seconds}s`
    : `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
};
interface DockSegment {
  key: "status" | "model" | "turns" | "context" | "usage" | "cost" | "elapsed" | "clock";
  /** Plain visible text, kept for re-clipping: only the model shortens. */
  plain: string;
  /** Painted text. */
  text: string;
  /** Painted cells. The trailing clock reserves nothing after it. */
  width: number;
}

/** Compact live metrics for the pane's bottom dock: exactly one metrics row.
 * Normal running/completed work leads with its lifecycle glyph alone; an
 * ambiguous state keeps a readable label. The live current-turn clock closes
 * the row after the bare cumulative elapsed time, while the Run is actually
 * running (not finishing, not exited). The task lives in the title, so it is
 * not repeated here. Figures drop from the least urgent end when the row is
 * narrow; a figure some response left out stays a floor (`≥`) or unknown
 * (`?`), never zero, and no numeric fact is clipped mid-figure. Activity stays
 * in the transcript and Info, not beside the metrics. */
export function renderDetailSummary(
  input: DetailInput,
  theme: Theme,
  width: number,
  options: { spinnerFrame?: number } = {},
): string[] {
  const { view } = input;
  const s = view.spec;
  const room = Math.max(0, Math.floor(width));
  const state = runPresentation(view.status, options.spinnerFrame ?? 0, view.finalization_pending);
  // The current-turn clock is live only while the Run is actually running:
  // finishing or exited execution has no current turn to time.
  const clockMs =
    view.status === "running" && !view.finalization_pending && !view.execution_exited
      ? view.turn_elapsed_ms
      : undefined;
  // The Subagents widget spells a pending question in words; the dock shares
  // that wording instead of the raw status key. Every other status keeps the
  // shared runPresentation labels.
  const { label, compact } =
    view.status === "needs_input" ? needsInputWording(!!view.outcome?.question) : state;
  // Normal running/completed work is unambiguous from its glyph alone; every
  // ambiguous lifecycle state keeps a readable label.
  const normal =
    view.status === "completed" ||
    (view.status === "running" && !view.finalization_pending && !view.execution_exited);
  const status = (text: string): DockSegment => ({
    key: "status",
    plain: text,
    text: theme.fg(state.color, text),
    width: visibleWidth(text),
  });
  const labelledStatus = (text: string): DockSegment => status(`${state.glyph} ${text}`);
  const glyphStatus = (): DockSegment => status(state.glyph);
  const segments: DockSegment[] = [];
  const push = (key: DockSegment["key"], plain: string, color: string): void => {
    segments.push({ key, plain, text: theme.fg(color, plain), width: visibleWidth(plain) });
  };
  segments.push(normal ? glyphStatus() : labelledStatus(label));
  const model = formatModelEffort(s.model, s.thinking);
  if (model) push("model", model, "dim");
  push(
    "turns",
    `${GLYPHS.turns}${view.turns}/${view.max_turns}`,
    turnsTint(view.turns, view.max_turns),
  );
  const context = view.runtime?.context;
  const percent = contextPercent(context);
  if (context)
    push(
      "context",
      `ctx ${approxContextTokens(context.tokens, "?")}/${formatContextTokens(context.context_window)}`,
      contextTint(percent),
    );
  const usage = view.usage;
  const usageText = (withRatio: boolean): string | undefined => {
    if (!usage) return undefined;
    // Keep the observed subtotal even when an entire component is missing.
    const { total, partial } = usage;
    const prompt = {
      input: total.input,
      cacheRead: total.cache_read,
      cacheWrite: total.cache_write,
      promptPartial: partial.includes("input") || partial.includes("cache_write"),
      cacheReadPartial: partial.includes("cache_read"),
    };
    const rate = withRatio ? cacheHitRate(prompt) : null;
    const ratio = rate === null ? "" : ` (${rate.toFixed(1)}%)`;
    return `↑${formatPrompt(prompt)}${ratio} ↓${formatUsageTokens(total.output, partial.includes("output"))}`;
  };
  const usagePlain = usageText(true);
  if (usagePlain) push("usage", usagePlain, "dim");
  const cost = widgetCostPair(
    reported(usage, "cost"),
    usage?.partial.includes("cost"),
    view.agent_cost,
  );
  if (cost) push("cost", cost, "dim");
  // Bare cumulative elapsed time, without a label or parentheses.
  push("elapsed", formatMs(view.elapsed_ms), "dim");
  // The live turn clock closes the row. It is last, so nothing after it needs
  // a reservation: its own ticks never leave a trailing hole.
  const clockSegment: DockSegment | undefined =
    clockMs === undefined
      ? undefined
      : (() => {
          const plain = `turn ${turnClockText(clockMs)}`;
          return {
            key: "clock",
            plain,
            text: theme.fg(clockMs >= 60_000 ? "warning" : "dim", plain),
            width: visibleWidth(plain),
          };
        })();
  if (clockSegment) segments.push(clockSegment);

  const SEP = 3;
  const total = (list: readonly DockSegment[]): number =>
    list.reduce((sum, segment, index) => sum + segment.width + (index ? SEP : 0), 0);
  let kept = segments;
  const fits = (): boolean => total(kept) <= room;
  const drop = (key: DockSegment["key"]): void => {
    kept = kept.filter((segment) => segment.key !== key);
  };
  const replace = (key: DockSegment["key"], next: DockSegment): void => {
    kept = kept.map((segment) => (segment.key === key ? next : segment));
  };
  // The model shortens before any whole figure yields, never below a
  // readable fragment.
  if (!fits()) {
    const overflow = total(kept) - room;
    const current = kept.find((segment) => segment.key === "model");
    if (current && current.width > MODEL_FLOOR) {
      const plain = clipPlainText(current.plain, Math.max(MODEL_FLOOR, current.width - overflow));
      kept = kept.map((segment) =>
        segment === current
          ? { ...segment, plain, text: theme.fg("dim", plain), width: visibleWidth(plain) }
          : segment,
      );
    }
  }
  // Whole figures then yield, least urgent first: the cumulative elapsed time,
  // the cache percentage, the usage group, cost, turns (elevated turn pressure
  // lasts longer), the shortened model, and finally the context. Ambiguous
  // status wording compacts to its glyph before the context ever yields -- the
  // window is essential. The live clock outlasts every routine figure, then
  // yields before the context; once the context must yield, the freed row
  // takes back the most readable status that fits, and the clock beside it.
  if (!fits()) drop("elapsed");
  if (!fits()) {
    const plain = usageText(false);
    if (plain)
      replace("usage", {
        key: "usage",
        plain,
        text: theme.fg("dim", plain),
        width: visibleWidth(plain),
      });
  }
  if (!fits()) drop("usage");
  if (!fits()) drop("cost");
  const elevatedTurns = turnsElevated(view.turns, view.max_turns);
  if (!fits() && !elevatedTurns) drop("turns");
  if (!fits()) drop("model");
  if (!fits()) drop("turns");
  if (!fits() && !normal) {
    for (const form of [labelledStatus(compact), glyphStatus()]) {
      replace("status", form);
      if (fits()) break;
    }
  }
  if (!fits()) drop("clock");
  if (!fits()) {
    drop("context");
    // No status form could hold the context: the freed row takes back the most
    // readable status that fits it, never a needless glyph alone, and brings
    // the live clock back when both still fit.
    const statusForms = normal
      ? [glyphStatus()]
      : [labelledStatus(label), labelledStatus(compact), glyphStatus()];
    const rest = kept.filter((segment) => segment.key !== "status");
    const candidates: DockSegment[][] = [];
    for (const form of statusForms) {
      if (clockSegment) candidates.push([form, ...rest, clockSegment]);
      candidates.push([form, ...rest]);
    }
    kept = candidates.find((candidate) => total(candidate) <= room) ?? [glyphStatus(), ...rest];
  }
  // Dropping whole figures can free more than the initial model shortening
  // needed. Give those cells back to a surviving model, without restoring any
  // dropped field or borrowing from the live clock.
  const keptModel = kept.find((segment) => segment.key === "model");
  if (keptModel && fits()) {
    const modelRoom = Math.min(visibleWidth(model), keptModel.width + room - total(kept));
    const label = clipPlainText(model, modelRoom);
    replace("model", {
      ...keptModel,
      plain: label,
      text: theme.fg("dim", label),
      width: visibleWidth(label),
    });
  }
  // No segment reserves trailing cells: the clock is last, so its ticks only
  // change its own painted width and never leave a hole.
  const metrics = fits()
    ? kept.map((segment) => segment.text).join(theme.fg("dim", " · "))
    : theme.fg(state.color, clipPlainText(state.glyph, room));
  return [metrics];
}

/** One operator-facing attention fact. `severity` classifies the fact for tab
 * markers: a question or an informational admission is never a warning `!`. */
export interface DetailAttentionNote {
  key: string;
  priority: number;
  glyph: string;
  color: string;
  text: string;
  severity?: "error" | "warning" | "question" | "info";
}

type DiagnosticSeverity = NonNullable<DetailAttentionNote["severity"]>;
const SEVERITY_STYLE: Record<DiagnosticSeverity, { glyph: string; color: string }> = {
  question: { glyph: GLYPHS.question, color: "warning" },
  error: { glyph: GLYPHS.failure, color: "error" },
  warning: { glyph: "!", color: "warning" },
  info: { glyph: GLYPHS.success, color: "dim" },
};
interface DiagnosticEntry {
  severity: DiagnosticSeverity;
  label?: string;
  fieldText?: string;
  key?: string;
  priority?: number;
  noteText?: string;
}
function collectDiagnostics(view: DetailRunView): DiagnosticEntry[] {
  const out: DiagnosticEntry[] = [];
  const add = (
    severity: DiagnosticSeverity,
    label: string,
    fieldText: string,
    key: string,
    priority: number,
    noteText = `${label}: ${fieldText}`,
  ): void => {
    out.push({ severity, label, fieldText, key, priority, noteText });
  };
  if (view.reopenedQuestion) {
    const text = reopenedQuestionText(view.reopenedQuestion);
    add("question", "question", text, "reopened-question", 1, text);
  }
  if (view.outcome?.question) add("question", "asked", view.outcome.question, "asked", 1);
  if (view.outcome?.error) add("error", "error", view.outcome.error, "error", 2);
  else if (view.outcome?.reason)
    out.push({ severity: "info", label: "reason", fieldText: view.outcome.reason });
  if (view.outcome?.limit_reached)
    add(
      "warning",
      "limit",
      "stopped at the turn limit",
      "turn-limit",
      7,
      "stopped at the turn limit",
    );
  const unavailable = sessionProblem(view);
  if (unavailable) add("error", "session", unavailable, "session", 4);
  if (view.owner_error) add("error", "owner", view.owner_error, "owner", 3);
  if (view.history_error) add("warning", "history", view.history_error, "history", 8);
  if (view.pending_updates > 0) {
    const count = `${view.pending_updates} pending update${view.pending_updates === 1 ? "" : "s"}`;
    add(
      "warning",
      "pending",
      `${count} from this Run awaiting local presentation`,
      "pending-updates",
      9,
      count,
    );
  }
  for (const note of view.cleanup_errors) add("error", "cleanup", note, "cleanup", 5);
  for (const note of view.discarded_inputs) add("warning", "discarded", note, "discarded", 11);
  if (!view.execution_exited && view.drain)
    out.push({
      severity: "warning",
      key: "drain",
      priority: 6,
      noteText: formatDrain(view.drain),
    });
  // Admission only: a user steer was accepted into the input path, never
  // that it was delivered or answered.
  if (view.user_steered)
    add("info", "steer", "user message admitted", "user-steer", 12, "user message admitted");
  return out;
}

/** The pure attention collection, ordered by what blocks progress soonest.
 * One source for the attention rows, the agent-tab markers and the caller's
 * own overflow counts, so their predicates cannot drift apart. Collecting a
 * note is a projection only: it acknowledges and consumes nothing. */
export function getDetailAttentionNotes(input: DetailInput): readonly DetailAttentionNote[] {
  return collectDiagnostics(input.view)
    .filter(
      (entry): entry is DiagnosticEntry & { key: string; priority: number; noteText: string } =>
        entry.key !== undefined && entry.priority !== undefined && entry.noteText !== undefined,
    )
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
    return wrapText("Retained result unavailable.", width).map((row) => theme.fg("dim", row));
  const text = previewText(result.text);
  const rows = wrapText(text.trim() ? text : "No displayable result text.", width);
  const previewClipped = result.moreRetained || rows.length > RESULT_PREVIEW_ROWS;
  const title =
    "Retained result" +
    (previewClipped ? " · preview clipped" : "") +
    (result.retentionTruncated ? " · Owner retention truncated" : "");
  return [
    ...wrapText(title, width).map((row) => theme.fg("accent", row)),
    ...rows.slice(0, RESULT_PREVIEW_ROWS),
  ];
}

/** The complete low-frequency fields view, laid out as two balanced columns
 * when the pane is wide and the existing single column otherwise. Wrapping, so
 * no field's data is truncated away; this is a separately scrollable page.
 * The optional `wrap` callback is the caller's own bounded wrapping cache, the
 * same seam renderDetailFields exposes; pass nothing for the default. */
export function renderDetailInfo(
  input: DetailInput,
  theme: Theme,
  width: number,
  wrap = wrapText,
): string[] {
  if (!(width >= 110)) return renderDetailFields(input, theme, width, wrap);
  const column = Math.floor((width - 2) / 2);
  const rows = renderDetailFields(input, theme, column, wrap);
  if (rows.length < 2) return rows;
  // Split on the group boundary nearest the middle, so each column starts at
  // a field group rather than mid-group.
  const half = rows.length / 2;
  let split = -1;
  for (let i = 1; i < rows.length; i++)
    if (rows[i] === "" && (split === -1 || Math.abs(i - half) < Math.abs(split - half))) split = i;
  const left = split === -1 ? rows.slice(0, Math.ceil(rows.length / 2)) : rows.slice(0, split);
  const right = split === -1 ? rows.slice(Math.ceil(rows.length / 2)) : rows.slice(split + 1);
  if (!right.length) return rows;
  const out: string[] = [];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const first = left[i] ?? "";
    out.push(
      first + " ".repeat(Math.max(0, column - visibleWidth(first))) + "  " + (right[i] ?? ""),
    );
  }
  return out;
}
