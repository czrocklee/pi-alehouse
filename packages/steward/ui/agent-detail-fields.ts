import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { reported, terminal, type UsageComponent } from "../../hearth/core/index.ts";
import { cacheHitFigure, promptUsage, usageWarnings } from "../../../src/shared/usage-figures.mjs";
import { joinGroups, shortcutHint } from "../../joinery/controls.ts";
import { formatClock, formatTokens } from "../../joinery/format.ts";
import { validDifficulty } from "../difficulty.ts";
import type { HearthRunView } from "../../hearth/index.ts";
import type { AgentDetail, DetailRunView } from "./subagents-widget.ts";
import { singleLineToolArgumentDisplay } from "../presentation/tool-argument-text.ts";
import {
  DEFAULT_USAGE_THRESHOLDS,
  formatContext,
  formatDrain,
  formatElapsed,
  formatTurns,
  generationLine,
  GLYPHS,
  paintFigure,
  shortDisplayPath,
  type FigureColor,
  type Theme,
  type UsageThresholds,
} from "./format.ts";
import { clipPlainText, previewText, singleLineText, wrapPlainText as wrapText } from "./text.ts";
import {
  activityPresentation,
  agentIdentity,
  hasLiveTurn,
  questionFacts,
  runElapsed,
  runModel,
  runPresentation,
  turnClock,
  turnsElevated,
  turnsTint,
  type ActivityState,
} from "./run-presentation.ts";
import { widgetCosts } from "./widget-cost.ts";

/** Label column, so every field's value starts at the same place. */
const LABEL = 10;
/** A shortened model name never drops below a readable fragment: four
 * literal cells beside the ellipsis. */
const MODEL_FLOOR = 5;

/** A label as wide as its own column would run into the value, so clamp it here
 * rather than trusting every call site to stay short. */
const key = (label: string): string =>
  label.length >= LABEL ? `${label.slice(0, LABEL - 1)} ` : label.padEnd(LABEL);

/** Live child state the panel shows beside the Run projection. */
export type DetailLive = AgentDetail["live"];
export interface DetailInput {
  thresholds?: UsageThresholds;
  view: DetailRunView;
  live: DetailLive;
}
export interface DetailEntry {
  agent_id: string;
  input: DetailInput;
}

const detailActivity = (view: DetailRunView): ActivityState => ({
  status: view.status,
  finishing: view.finalization_pending,
  execution_exited: view.execution_exited,
  turn_elapsed_ms: view.turn_elapsed_ms,
  drain: view.drain,
  runtime: view.runtime,
});

const detailCosts = ({ usage, agent_cost }: DetailRunView) =>
  widgetCosts(reported(usage, "cost"), usage?.partial.includes("cost"), agent_cost);

/** A heuristic estimate, marked as approximate wherever it is shown. */
const approxContextTokens = (tokens: number | null): string =>
  tokens === null ? "?" : `≈${formatTokens(tokens)}`;
const shortId = (value: string): string =>
  value.length <= 14 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`;
/** Busy describes reuse availability, not a session fault. Keep the core fact
 * unchanged while excluding it from both the Info diagnostics and attention. */
const sessionProblem = (view: HearthRunView): string | undefined =>
  view.unavailable_reason === "agent_busy" ? undefined : view.unavailable_reason;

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
  const lineRoom = Math.max(0, width - LABEL - 2);
  const stacked = lineRoom < 8;
  const indent = width >= 4 ? "  " : "";
  const inner = stacked ? width - indent.length : lineRoom;
  const out: string[] = [];
  const field = (label: string, value: string, color?: FigureColor): void => {
    if (stacked) out.push(theme.fg("dim", clipPlainText(label, width)));
    for (const [i, line] of wrap(value, inner).entries()) {
      const prefix = stacked
        ? indent
        : `  ${theme.fg("dim", i === 0 ? key(label) : " ".repeat(LABEL))}`;
      const text = color === undefined ? line : paintFigure(theme, color, line);
      out.push(truncateToWidth(prefix + text, width, "…"));
    }
  };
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
  if (view.model_stop_reason) field("model end", view.model_stop_reason);
  const context = view.runtime?.context;
  if (context) {
    const figure = formatContext(context, input.thresholds);
    field(
      "context",
      `${approxContextTokens(context.tokens)}/${formatTokens(context.context_window)} tokens` +
        (context.tokens === null ? "" : ` · ${figure.text}`),
      figure.color,
    );
  }

  blank();
  const clock =
    view.turn_elapsed_ms !== undefined ? ` · this turn ${formatClock(view.turn_elapsed_ms)}` : "";
  field("turns", `${formatTurns(view.turns, view.max_turns)}${clock} · total ${runElapsed(view)}`);
  field(
    "execution",
    view.execution_elapsed_ms === undefined
      ? "not started"
      : formatElapsed(view.execution_elapsed_ms, view.execution_exited || terminal(view.status)),
  );
  const u = view.usage;
  const count = (name: UsageComponent): string =>
    formatTokens(u?.total[name], { partial: u?.partial.includes(name) });
  field(
    "tokens",
    u
      ? `input ${count("input")} · output ${count("output")} · ` +
          `cache read ${count("cache_read")} · cache write ${count("cache_write")}`
      : "not reported",
  );
  // Observed usage reaches the host as session usage entries at the binding's
  // drain points. Rendering neither drains that accounting nor acknowledges
  // communication.
  field("cost", detailCosts(view).text || "not reported");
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
  if (activityPresentation(detailActivity(view)).showGeneration) {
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
    (entry): entry is DiagnosticField => "fieldText" in entry && entry.fieldText !== undefined,
  );
  if (diagnostics.length) {
    blank();
    for (const entry of diagnostics)
      field(entry.label, entry.fieldText, SEVERITY_STYLE[entry.severity].color);
  }

  return out;
}

/** Figures that answer one question join with a space, the groups with a dot. */
const METRIC_GROUPS = {
  status: 1,
  model: 2,
  turns: 3,
  context: 3,
  usage: 4,
  cost: 4,
  elapsed: 5,
  clock: 5,
};
interface DockSegment {
  key: keyof typeof METRIC_GROUPS;
  /** Plain visible text, kept for re-clipping: only the model shortens. */
  plain: string;
  /** Painted text. */
  text: string;
  /** Painted cells. The trailing clock reserves nothing after it. */
  width: number;
}

/** Compact live metrics for the panel's bottom dock: exactly one metrics row,
 * grouped by the question each figure answers. Normal running/completed work leads with its lifecycle glyph alone; an
 * ambiguous state keeps a readable label. The live current-turn clock closes
 * the row after the bare cumulative elapsed time, while the Run is actually
 * running (not finishing, not exited). The task lives in the title, so it is
 * not repeated here. Figures drop from the least urgent end when the row is
 * narrow; a figure some response left out stays a floor (`≥`) or unknown
 * (`?`), never zero, and no numeric fact is clipped mid-figure. Run badges
 * use only spare cells after the full model label fits. Activity stays in
 * the transcript and Info, not beside the metrics. */
export function renderDetailSummary(
  input: DetailInput,
  theme: Theme,
  width: number,
  options: { spinnerFrame?: number } = {},
): string[] {
  const { view } = input;
  const s = view.spec;
  const room = Math.max(0, Math.floor(width));
  const activity = detailActivity(view);
  const state = runPresentation(
    view.status,
    options.spinnerFrame,
    activity.finishing,
    questionFacts(view),
  );
  const { label, compact } = state;
  const clock = turnClock(activity);
  // Only an ordinary running or completed Run can stand on its glyph alone.
  const normal = view.status === "completed" || hasLiveTurn(activity);
  const segment = (
    key: DockSegment["key"],
    plain: string,
    color: FigureColor = "text",
  ): DockSegment => ({
    key,
    plain,
    text: paintFigure(theme, color, plain),
    width: visibleWidth(plain),
  });
  const status = (word?: string): DockSegment =>
    segment("status", word ? `${state.glyph} ${word}` : state.glyph, state.color);
  let kept = [status(normal ? undefined : label)];
  const model = runModel(s.model, s.thinking);
  if (model) kept.push(segment("model", model));
  const { turns, max_turns } = view;
  kept.push(segment("turns", formatTurns(turns, max_turns), turnsTint(turns, max_turns)));
  const context = view.runtime?.context;
  if (context) {
    const tokens = `${approxContextTokens(context.tokens)}/${formatTokens(context.context_window)}`;
    kept.push(segment("context", `ctx ${tokens}`, formatContext(context, input.thresholds).color));
  }
  let shortUsage = "";
  if (view.usage) {
    // Keep the observed subtotal even when an entire component is missing.
    const { total, partial } = view.usage;
    const prompt = {
      input: total.input,
      cacheRead: total.cache_read,
      cacheWrite: total.cache_write,
      ...usageWarnings(partial),
    };
    const cache = cacheHitFigure(
      prompt,
      (input.thresholds ?? DEFAULT_USAGE_THRESHOLDS).cacheHitRate,
    );
    const sent = promptUsage(prompt);
    const up = `↑${formatTokens(sent.tokens, sent)}`;
    const down = `↓${formatTokens(total.output, { partial: prompt.outputPartial })}`;
    shortUsage = `${up} ${down}`;
    if (!cache) kept.push(segment("usage", shortUsage));
    else {
      const share = `(${cache.text})`;
      const plain = `${up} ${share} ${down}`;
      const text = `${theme.fg("text", up)} ${paintFigure(theme, cache.color, share)} ${theme.fg("text", down)}`;
      kept.push({ key: "usage", plain, text, width: visibleWidth(plain) });
    }
  }
  const cost = detailCosts(view);
  if (cost.text) kept.push(segment("cost", cost.text));
  kept.push(segment("elapsed", runElapsed(view), "dim"));
  const clockSegment = clock && segment("clock", `turn ${clock.text}`, clock.color);
  if (clockSegment) kept.push(clockSegment);

  // A lone status glyph marks what follows it; a worded one is a group.
  const joined = (left: DockSegment, right: DockSegment): boolean =>
    METRIC_GROUPS[left.key] === METRIC_GROUPS[right.key] ||
    (left.key === "status" && left.plain === state.glyph);
  const total = (list: readonly DockSegment[]): number =>
    list.reduce(
      (sum, segment, index) =>
        sum + segment.width + (index ? (joined(list[index - 1]!, segment) ? 1 : 3) : 0),
      0,
    );
  const fits = (): boolean => total(kept) <= room;
  const drop = (key: DockSegment["key"]): void => {
    kept = kept.filter((segment) => segment.key !== key);
  };
  const replace = (next: DockSegment): void => {
    kept = kept.map((current) => (current.key === next.key ? next : current));
  };
  // The model shortens before any whole figure yields, never below a
  // readable fragment.
  if (!fits()) {
    const overflow = total(kept) - room;
    const current = kept.find((segment) => segment.key === "model");
    if (current && current.width > MODEL_FLOOR) {
      const plain = clipPlainText(current.plain, Math.max(MODEL_FLOOR, current.width - overflow));
      replace(segment("model", plain));
    }
  }
  // Whole figures then yield, least urgent first: the cumulative elapsed time,
  // the cache percentage, the Agent's total, the usage group, cost, turns
  // (elevated turn pressure lasts longer), the shortened model, and finally the context. Ambiguous
  // status wording compacts to its glyph before the context ever yields -- the
  // window is essential. The live clock outlasts every routine figure, then
  // yields before the context; once the context must yield, the freed row
  // takes back the most readable status that fits, and the clock beside it.
  const shorten = (key: DockSegment["key"], plain: string): void =>
    plain ? replace(segment(key, plain)) : drop(key);
  if (!fits()) drop("elapsed");
  if (!fits()) shorten("usage", shortUsage);
  if (!fits()) shorten("cost", cost.short);
  if (!fits()) drop("usage");
  if (!fits()) drop("cost");
  const elevatedTurns = turnsElevated(turns, max_turns);
  if (!fits() && !elevatedTurns) drop("turns");
  if (!fits()) drop("model");
  if (!fits()) drop("turns");
  if (!fits() && !normal) {
    for (const form of [status(compact), status()]) {
      replace(form);
      if (fits()) break;
    }
  }
  if (!fits()) drop("clock");
  if (!fits()) {
    // Nothing else fit beside context. Give its space back to status, then the clock.
    const forms = normal ? [status()] : [status(label), status(compact), status()];
    kept = [forms.find((form) => form.width <= room) ?? forms.at(-1)!];
    if (clockSegment && total([...kept, clockSegment]) <= room) kept.push(clockSegment);
  }
  // Restore the model first with cells freed by dropping figures. Fit badges
  // last, so they never decide which figures survive or shorten the model.
  const keptModel = kept.find((segment) => segment.key === "model");
  if (keptModel && fits()) {
    const modelRoom = keptModel.width + room - total(kept);
    let plain = clipPlainText(model, modelRoom);
    const badges = input.live?.badges;
    // runModel can be the effort alone. Badges require the full model label.
    if (plain === model && badges && visibleWidth(singleLineText(s.model)) > 0) {
      for (const icon of badges) {
        const next = `${plain} ${icon}`;
        if (visibleWidth(next) > modelRoom) break;
        plain = next;
      }
    }
    replace(segment("model", plain));
  }
  // No segment reserves trailing cells: the clock is last, so its ticks only
  // change its own painted width and never leave a hole.
  const metrics = fits()
    ? joinGroups(
        theme,
        kept.reduce<string[]>((groups, segment, index) => {
          if (index && joined(kept[index - 1]!, segment))
            groups[groups.length - 1] += ` ${segment.text}`;
          else groups.push(segment.text);
          return groups;
        }, []),
      )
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
// Most diagnostics appear in both places. Reasons and closed questions are
// Info-only; drain already has an Info field and needs only an attention note.
type DiagnosticField = { severity: DiagnosticSeverity; label: string; fieldText: string };
type DiagnosticEntry =
  | DiagnosticField
  | { severity: DiagnosticSeverity; key: string; priority: number; noteText: string };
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
    const question = `task #${view.reopenedQuestion.task} still needs an answer: ${view.reopenedQuestion.text}`;
    add("question", "question", question, "reopened-question", 1, question);
  }
  if (view.outcome?.question) {
    // A finishing Run can already show what was asked, before it has a token.
    if (view.status === "needs_input" && !view.question_id)
      out.push({ severity: "info", label: "asked", fieldText: view.outcome.question });
    else add("question", "asked", view.outcome.question, "asked", 1);
  }
  if (view.outcome?.error) add("error", "error", view.outcome.error, "error", 2);
  else if (view.outcome?.reason)
    out.push({ severity: "info", label: "reason", fieldText: view.outcome.reason });
  if (view.limit_reached || view.outcome?.limit_reached) {
    const stopped =
      view.outcome && (view.stop_reason === "hard_budget" || view.outcome.reason === "turn_limit");
    const limit = stopped ? "stopped at the turn limit" : "turn limit reached";
    add("warning", "limit", limit, "turn-limit", 7, limit);
  }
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
