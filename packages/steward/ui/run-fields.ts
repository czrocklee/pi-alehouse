import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { reported, terminal, type UsageComponent } from "../../hearth/core/index.ts";
import type { HearthRunView } from "../../hearth/index.ts";
import { cacheHitFigure, promptUsage, usageWarnings } from "../../../src/shared/usage-figures.mjs";
import { joinGroups } from "../../joinery/controls.ts";
import { formatClock, formatTokens } from "../../joinery/format.ts";
import { validDifficulty } from "../difficulty.ts";
import {
  DEFAULT_USAGE_THRESHOLDS,
  formatContext,
  formatDrain,
  formatElapsed,
  formatTurns,
  GLYPHS,
  paintFigure,
  type FigureColor,
  type Theme,
  type UsageThresholds,
} from "./format.ts";
import {
  agentIdentity,
  questionFacts,
  runElapsed,
  runModel,
  runPresentation,
  turnClock,
  turnsElevated,
  turnsTint,
  type ActivityState,
} from "./run-presentation.ts";
import { clipPlainText, singleLineText, wrapPlainText as wrapText } from "./text.ts";
import { widgetCosts } from "./widget-cost.ts";

export interface PresentedRun extends HearthRunView {
  dependencyLabels?: readonly string[];
}

export interface RunFieldsOptions {
  view: PresentedRun;
  thresholds?: UsageThresholds;
  afterLabels?: readonly string[];
}

export const runActivity = (view: PresentedRun): ActivityState => ({
  status: view.status,
  finishing: view.finalization_pending,
  execution_exited: view.execution_exited,
  turn_elapsed_ms: view.turn_elapsed_ms,
  drain: view.drain,
  runtime: view.runtime,
});

export const usageCosts = (usage: PresentedRun["usage"], total?: PresentedRun["agent_cost"]) =>
  widgetCosts(reported(usage, "cost"), usage?.partial.includes("cost"), total);

/** A heuristic estimate, marked as approximate wherever it is shown. */
const approxContextTokens = (tokens: number | null): string =>
  tokens === null ? "?" : `≈${formatTokens(tokens)}`;
export const shortId = (value: string): string =>
  value.length <= 14 ? value : `${value.slice(0, 6)}…${value.slice(-4)}`;

/** Label column, so every field's value starts at the same place. */
const LABEL = 10;
/** A label as wide as its own column would run into the value, so clamp it here
 * rather than trusting every call site to stay short. */
const key = (label: string): string =>
  label.length >= LABEL ? `${label.slice(0, LABEL - 1)} ` : label.padEnd(LABEL);

/** Start both Info pages with the task and identity. Each page adds its own
 * fields to the same column so labels, wrapping and group breaks agree. */
export function startRunFields(view: PresentedRun, theme: Theme, width: number, wrap = wrapText) {
  const lineRoom = Math.max(0, width - LABEL - 2);
  const stacked = lineRoom < 8;
  const indent = width >= 4 ? "  " : "";
  const inner = stacked ? width - indent.length : lineRoom;
  const rows: string[] = [];
  const field = (label: string, value: string, color?: FigureColor): void => {
    if (stacked) rows.push(theme.fg("dim", clipPlainText(label, width)));
    for (const [i, line] of wrap(value, inner).entries()) {
      const prefix = stacked
        ? indent
        : `  ${theme.fg("dim", i === 0 ? key(label) : " ".repeat(LABEL))}`;
      const text = color === undefined ? line : paintFigure(theme, color, line);
      rows.push(truncateToWidth(prefix + text, width, "…"));
    }
  };
  const oneLineField = (
    label: string,
    value: string,
    color = "muted",
    display = singleLineText,
  ): void => {
    rows.push(
      theme.fg("dim", clipPlainText(`  ${key(label)}`, Math.max(0, width))) +
        theme.fg(color, clipPlainText(display(value), lineRoom)),
    );
  };
  const blank = (): void => {
    if (rows.length && rows[rows.length - 1] !== "") rows.push("");
  };
  const diagnostics = (entries: readonly DiagnosticEntry[]): void => {
    const fields = entries.filter((entry) => "fieldText" in entry);
    if (fields.length) blank();
    for (const entry of fields)
      field(entry.label, entry.fieldText, SEVERITY_STYLE[entry.severity].color);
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
  return { rows, field, oneLineField, blank, lineRoom, diagnostics };
}

export function appendRunFacts(
  { field, blank }: ReturnType<typeof startRunFields>,
  view: PresentedRun,
  options: { thresholds?: UsageThresholds; resumable?: boolean; cost: string },
): void {
  const s = view.spec;
  // Only admitted route facts; a missing or invalid rating is not inferred.
  if (validDifficulty(s.difficulty)) field("slot", `d${s.difficulty}`);
  field("model", s.model);
  field("effort", `${s.thinking} · fixed at creation`);
  field("cwd", s.cwd);
  field(
    "phase",
    [view.phase, options.resumable ? "resumable" : "", view.execution_exited ? "exited" : ""]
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
    const figure = formatContext(context, options.thresholds);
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
  field("cost", options.cost || "not reported");
}

export function renderRunFields(
  { view, afterLabels, thresholds }: RunFieldsOptions,
  theme: Theme,
  width: number,
  wrap = wrapText,
): string[] {
  const fields = startRunFields(view, theme, width, wrap);
  if (view.name) fields.field("agent", view.name);
  if (view.spec.role) fields.field("role", view.spec.role);
  fields.field(
    "status",
    runPresentation(view.status, 0, view.finalization_pending, questionFacts(view)).label,
  );
  if (afterLabels?.length) fields.field("after", afterLabels.join(" · "));
  appendRunFacts(fields, view, { thresholds, cost: usageCosts(view.usage).short });
  // A later release isn't a fault of a retained Run.
  const reason = view.unavailable_reason;
  fields.diagnostics(
    collectRunDiagnostics(view, reason === "explicitly_released" ? undefined : reason),
  );
  return fields.rows;
}

export function renderRunInfo(
  input: RunFieldsOptions,
  theme: Theme,
  width: number,
  wrap = wrapText,
): string[] {
  return layoutRunInfo(width, (column) => renderRunFields(input, theme, column, wrap));
}

/** Wrap at the final column width before balancing the two halves of a wide page. */
export function layoutRunInfo(width: number, render: (column: number) => string[]): string[] {
  if (!(width >= 110)) return render(width);
  const column = Math.floor((width - 2) / 2);
  const rows = render(column);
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

/** A shortened model name never drops below a readable fragment: four
 * literal cells beside the ellipsis. */
const MODEL_FLOOR = 5;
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

export function renderRunSummary(
  input: RunFieldsOptions,
  theme: Theme,
  width: number,
  options: { spinnerFrame?: number } = {},
): string[] {
  const { view } = input;
  const { role, difficulty } = view.spec;
  const cost = usageCosts(view.usage).short;
  return renderRunMetrics(input, theme, width, {
    spinnerFrame: options.spinnerFrame,
    cost: { text: cost, short: cost },
    tag: role ? agentIdentity(view.name, role, difficulty).tag : undefined,
  });
}

/** One metrics row. A figure some response left out stays a floor (`≥`) or
 * unknown (`?`), never zero, and no numeric fact is clipped mid-figure. */
export function renderRunMetrics(
  input: RunFieldsOptions,
  theme: Theme,
  width: number,
  options: {
    spinnerFrame?: number;
    cost: { text: string; short: string };
    glyphOnly?: boolean;
    tag?: string;
    decorateModel?: (model: string, room: number) => string;
  },
): string[] {
  const { view } = input;
  const s = view.spec;
  const room = Math.max(0, Math.floor(width));
  const activity = runActivity(view);
  const state = runPresentation(
    view.status,
    options.spinnerFrame,
    activity.finishing,
    questionFacts(view),
  );
  const { label, compact } = state;
  const clock = turnClock(activity);
  const { cost, glyphOnly, tag } = options;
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
  let kept = [status(glyphOnly ? undefined : label)];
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
  if (!fits() && !glyphOnly) {
    for (const form of [status(compact), status()]) {
      replace(form);
      if (fits()) break;
    }
  }
  if (!fits()) drop("clock");
  if (!fits()) {
    // Nothing else fit beside context. Give its space back to status, then the clock.
    const forms = glyphOnly ? [status()] : [status(label), status(compact), status()];
    kept = [forms.find((form) => form.width <= room) ?? forms.at(-1)!];
    if (clockSegment && total([...kept, clockSegment]) <= room) kept.push(clockSegment);
  }
  // Restore the model before fitting any optional decoration, so decoration
  // never decides which figures survive or shortens the model.
  const keptModel = kept.find((segment) => segment.key === "model");
  if (keptModel && fits()) {
    const modelRoom = keptModel.width + room - total(kept);
    let plain = clipPlainText(model, modelRoom);
    if (plain === model && options.decorateModel) plain = options.decorateModel(plain, modelRoom);
    replace(segment("model", plain));
  }
  if (tag && keptModel && total(kept) + visibleWidth(tag) + 3 <= room)
    kept.splice(1, 0, segment("model", tag, "muted"));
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

export const SEVERITY_STYLE = {
  question: { glyph: GLYPHS.question, color: "warning" },
  error: { glyph: GLYPHS.failure, color: "error" },
  warning: { glyph: "!", color: "warning" },
  info: { glyph: GLYPHS.success, color: "dim" },
};
type DiagnosticSeverity = keyof typeof SEVERITY_STYLE;
// Most diagnostics appear in both places. Reasons and closed questions are
// Info-only; drain already has an Info field and needs only an attention note.
type DiagnosticEntry =
  | { severity: DiagnosticSeverity; label: string; fieldText: string }
  | { severity: DiagnosticSeverity; key: string; priority: number; noteText: string };

export function collectRunDiagnostics(
  view: PresentedRun,
  sessionReason: PresentedRun["unavailable_reason"],
): DiagnosticEntry[] {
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
  if (sessionReason && sessionReason !== "agent_busy")
    add("error", "session", sessionReason, "session", 4);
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
