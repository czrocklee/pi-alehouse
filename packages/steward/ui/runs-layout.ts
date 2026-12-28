import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { RunIdentity, RunSummary } from "../../hearth/core/index.ts";
import { fitKeyHints, fitTabs, listCursor, type KeyHint } from "../../joinery/controls.ts";
import { formatCost } from "../../joinery/format.ts";
import type { Theme } from "./format.ts";
import { runElapsed, runPresentation } from "./run-presentation.ts";
import { clipName, clipPlainText, singleLineText } from "./text.ts";

/** Navigation only. Message and Stop belong to Agent Detail. */
export type RunsAction =
  | "open"
  | "tab"
  | "info"
  | "result"
  | "up"
  | "down"
  | "left"
  | "right"
  | "back"
  | "return"
  | "close";
export interface RunsHit {
  kind: "runs-action";
  op: RunsAction;
  target: RunIdentity;
  from: number;
  to: number;
  y: number;
}

const status = (row: RunSummary, frame: number) =>
  runPresentation(row.status, frame, row.finalization_pending, row);

export function renderRunTitle(
  row: RunSummary,
  width: number,
  theme: Theme,
  rows: readonly RunSummary[],
): string {
  const task = ` #${row.task}`;
  const prefix = width >= 10 + task.length ? "Run · " : "";
  const roomForName = Math.max(0, width - prefix.length - task.length);
  const full = singleLineText(row.name);
  const name =
    visibleWidth(full) <= roomForName
      ? full
      : clipName(
          full,
          roomForName,
          rows.map((item) => ({ name: singleLineText(item.name) })),
        );
  const head = theme.fg("accent", theme.bold(prefix + name + task));
  const room = width - visibleWidth(head) - 3;
  return room > 0 && row.description
    ? head + theme.fg("muted", ` · ${clipPlainText(singleLineText(row.description), room)}`)
    : truncateToWidth(head, width, "…");
}

/** Measure only visible rows. Drop whole figures before shortening the task label. */
export function renderRunsTable(
  window: readonly RunSummary[],
  selected: RunIdentity,
  width: number,
  theme: Theme,
  frame: number,
) {
  const lines = window.map((row) => {
    const state = status(row, frame);
    return {
      row,
      state,
      name: singleLineText(row.name),
      description: singleLineText(row.description),
      question: row.status === "needs_input" ? ` · ${state.label}` : "",
      task: `#${row.task}`,
      cost: formatCost(row.cost?.amount, { partial: row.cost?.partial }),
      time: runElapsed(row),
    };
  });
  const taskWidth = Math.max(2, ...lines.map(({ task }) => task.length));
  const room = width - 7 - taskWidth;
  const labelWidth = Math.max(
    4,
    ...lines.map(({ description, question }) => visibleWidth(description) + question.length),
  );
  // Keep a readable label beside a long name, splitting tight rows between them.
  const labelRoom = Math.min(Math.floor(room / 2), labelWidth);
  const nameWidth = Math.min(
    24,
    Math.max(2, ...lines.map(({ name }) => visibleWidth(name))),
    Math.max(1, room - labelRoom),
  );
  const agentWidth = nameWidth + 1 + taskWidth;
  let remaining = room - nameWidth;
  const fit = (size: number) => {
    if (remaining - size - 2 < Math.max(16, labelWidth)) return 0;
    remaining -= size + 2;
    return size;
  };
  const time = fit(Math.max(4, ...lines.map((item) => item.time.length)));
  const cost = fit(Math.max(4, ...lines.map((item) => visibleWidth(item.cost))));
  const pad = (value: string, cells: number) =>
    value + " ".repeat(Math.max(0, cells - visibleWidth(value)));
  const figures = (a: string, b: string) =>
    (cost ? "  " + a.padStart(cost) : "") + (time ? "  " + b.padStart(time) : "");
  const header = theme.fg(
    "dim",
    "    " + pad("Agent", agentWidth) + "  " + pad("Task", remaining) + figures("Cost", "Time"),
  );
  const rows = lines.map(({ row, name, state, description, question, task, cost, time }) => {
    const current = selected.run_id === row.run_id;
    const who = clipName(name, nameWidth, lines);
    const head =
      listCursor(theme, current) +
      theme.fg(state.color, state.glyph) +
      " " +
      theme.fg("accent", current ? theme.bold(who) : who) +
      theme.fg("muted", ` ${task}`);
    const suffix = remaining >= question.length + 9 ? question : "";
    const label = clipPlainText(description, Math.max(0, remaining - suffix.length));
    const taskLabel = suffix ? label + theme.fg(state.color, suffix) : label;
    return pad(head, 4 + agentWidth) + "  " + pad(taskLabel, remaining) + figures(cost, time);
  });
  return { header, rows };
}

export interface RunsFooterOptions {
  width: number;
  x: number;
  y: number;
  escape: "return" | "back" | "close";
  info: boolean;
  position: string;
  frame: number;
  theme: Theme;
}

/** Task tabs and their arrow targets address only Runs of this Agent. */
export function renderRunsFooter(
  selected: RunSummary,
  siblings: readonly RunSummary[],
  edge: RunsFooterOptions,
  hits: RunsHit[],
) {
  const { theme, width, x, y, escape } = edge;
  const detail = escape === "back";
  const choices: KeyHint<RunsAction | "move" | "scroll">[] = [];
  if (detail) {
    if (siblings.length > 1)
      choices.push({ key: "←→", label: "run", role: "move", action: "move" });
    choices.push({ key: "↑↓", label: "scroll", role: "move", action: "scroll" });
    choices.push({
      key: "I",
      label: edge.info ? "result" : "info",
      role: "main",
      action: edge.info ? "result" : "info",
    });
  } else {
    choices.push(
      { key: "↑↓", label: "choose", role: "move", action: "move" },
      { key: "Enter", label: "open", role: "main", action: "open" },
    );
  }
  choices.push({
    key: "Esc",
    label: escape === "close" ? "close" : "back",
    role: "escape",
    action: escape,
  });
  const position = !detail && width >= edge.position.length + 22 ? edge.position : "";
  const reserve = detail && siblings.length > 1 ? `#${selected.task}`.length : position.length;
  const hints = fitKeyHints(
    theme,
    width - (reserve && width >= reserve + 6 ? reserve + 3 : 0),
    choices,
  );
  const base = detail ? x + width - hints.width : x;
  for (const { start, end, action } of hints.areas) {
    if (action !== "move" && action !== "scroll") {
      hits.push({
        kind: "runs-action",
        y,
        from: base + start,
        to: base + end,
        op: action,
        target: selected,
      });
      continue;
    }
    for (const step of [-1, 1]) {
      const from = base + start + (step === 1 ? 1 : 0);
      const switchRun = detail && action === "move";
      const target = switchRun ? siblings[selected.task - 1 + step] : selected;
      if (target)
        hits.push({
          kind: "runs-action",
          y,
          from,
          to: from + 1,
          op: switchRun ? (step < 0 ? "left" : "right") : step < 0 ? "up" : "down",
          target,
        });
    }
  }
  if (!detail) return { left: hints.text, right: theme.fg("muted", position) };
  const tabs = fitTabs(
    theme,
    width - hints.width - 3,
    siblings.length < 2
      ? []
      : siblings.map((row) => ({
          labels: [`${status(row, edge.frame).glyph} #${row.task}`, `#${row.task}`] as const,
          selected: row.run_id === selected.run_id,
          action: row,
        })),
  );
  for (const { start, end, action } of tabs.areas)
    hits.push({ kind: "runs-action", y, from: x + start, to: x + end, op: "tab", target: action });
  return { left: tabs.text, right: hints.text };
}
