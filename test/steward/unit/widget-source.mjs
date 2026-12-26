import assert from "node:assert/strict";
import { createJiti } from "jiti";
import { stripTerminalSequences, styleTextWithAnsi, visibleWidth } from "@earendil-works/pi-tui";

// These layout probes also run before a build, unlike the mounted widget tests.
const jiti = createJiti(import.meta.url, { fsCache: false });
const { renderWidget, renderRunningActivity } = await jiti.import(
  "../../../packages/steward/ui/widget-render.ts",
);
export { renderRunningActivity };
export const { renderActivity } = await jiti.import("../../../packages/steward/ui/format.ts");
export const { renderHeader, prepareWidgetRow, inlineLayout, widgetColumns } = await jiti.import(
  "../../../packages/steward/ui/widget-row.ts",
);
export const { formatClock, formatDuration } = await jiti.import(
  "../../../packages/joinery/format.ts",
);

export const plain = { fg: (_color, text) => text, bold: (text) => text };
export const italic = (text) => styleTextWithAnsi(text, undefined, undefined, { italic: true });
export const italicTheme = { ...plain, italic };
export const colors = {
  error: 31,
  warning: 33,
  dim: 90,
  muted: 35,
  text: 36,
  accent: 34,
  success: 32,
};
export const styled = {
  fg: (color, text) => `\x1b[${colors[color] ?? 37}m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
};

export const run = (id, overrides) => ({
  agent_id: id,
  run_id: `${id}-run`,
  resident: true,
  status: "completed",
  name: id,
  role: "worker",
  difficulty: 3,
  model: "m",
  effort: "high",
  description: "Review task",
  turns: 3,
  max_turns: 256,
  elapsed_ms: 12_400,
  active_tools: [],
  preview: "",
  pending_updates: 0,
  has_run_warnings: false,
  limit_reached: false,
  question: false,
  finishing: false,
  ...overrides,
});
export const taskRun = (id, overrides) => run(id, { name: "otter", ...overrides });
export const activityRun = (overrides) =>
  run("a-editor", {
    run_id: "r-current",
    name: "editor",
    role: "editor",
    model: "test-model",
    effort: "medium",
    description: "Review activity previews",
    status: "running",
    execution_exited: false,
    turns: 2,
    max_turns: 20,
    elapsed_ms: 193_000,
    turn_elapsed_ms: 1_200,
    tool_uses: 3,
    ...overrides,
  });

export const owner = (resident) => ({ blocked: false, resident, resident_limit: 12 });
export const frame = (runs, options = {}) =>
  renderWidget({
    runs,
    owner: owner(runs.length),
    spinnerFrame: 0,
    width: 160,
    maxLines: 13,
    theme: plain,
    shouldShowFinished: () => true,
    ...options,
  });
export const paintRunning = (current, theme, width) =>
  frame([current], { owner: { ...owner(1), resident_limit: 8 }, theme, width }).lines.slice(1);
export const paintedHeader = (result, id) => {
  const index = result.hits.indexOf(id);
  assert(index >= 0, `missing identity hit ${id}: ${result.lines}`);
  return result.lines[index];
};
export const header = (result, id) => stripTerminalSequences(paintedHeader(result, id));
export const position = (line, token, end = false) => {
  const index = line.indexOf(token);
  assert(index >= 0, `${token}: ${line}`);
  return visibleWidth(line.slice(0, index)) + (end ? visibleWidth(token) : 0);
};

// Inspect emitted ANSI spans, not calls made while measuring discarded layouts.
export const spans = (text) =>
  text.split("\x1b[").flatMap((part) => {
    const match = /^(\d+)m(.*)$/s.exec(part);
    return match && Number(match[1]) !== 0 ? [[Number(match[1]), match[2]]] : [];
  });
