import type { ContextUsage, Theme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { APPROVAL_INDICATOR, HEALTH_INDICATOR } from "../../src/shared/overlay-protocol.mjs";
import { DEFAULT_USAGE_THRESHOLDS, type UsageThresholds } from "../../src/settings/ui.ts";
import { contextFigure, paintFigure } from "../../src/shared/usage-figures.mjs";
import { independentLabel, layoutFooterTray, type FooterTrayItem } from "./footer-tray.ts";
import type { CompactionProgressSnapshot } from "./compaction-progress.ts";
import type { FooterPart, FooterRecipe } from "./settings.ts";
import type { SessionFrame } from "./session-monitor.ts";
import type { UsageSum } from "./session-usage.ts";
import { formatModel, formatPercent } from "../joinery/format.ts";
import { usageFigures } from "./cost-view.ts";
import { contextAmount, contextOccupancy } from "./context-rows.ts";

const SEP = " · ";
const oneLine = (text: string): string => text.replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ");
// Metadata is plain text. Keep this separate from already styled Pi statuses.
const plainLabel = (text: string): string =>
  oneLine(stripTerminalSequences(text)).replace(/[\p{Cc}\p{Bidi_Control}]/gu, "");

type FooterModel = { id: string; reasoning?: boolean };

export type FooterPaintInput = SessionFrame & {
  width: number;
  theme: Theme;
  thresholds?: UsageThresholds;
  cwd: string;
  home: string | undefined;
  branch: string | null | undefined;
  model: FooterModel | undefined;
  thinkingLevel: string | undefined;
  statuses: Iterable<readonly [string, string]>;
};

/** Row-local terminal cells, not string offsets. Unkeyed usage figures keep
 * their own spans; background, gaps and non-interactive chrome have none. */
export type FooterHit = { x: number; width: number; key?: string; context?: boolean };
type Paint = { text: string; hits: FooterHit[] };

function locationLabel({ cwd, home, branch, theme }: FooterPaintInput): string {
  const path =
    home && (cwd === home || cwd.startsWith(`${home}/`)) ? `~${cwd.slice(home.length)}` : cwd;
  return `${theme.fg("accent", plainLabel(path))}${branch ? ` ${theme.fg("success", `(${plainLabel(branch)})`)}` : ""}`;
}

function modelLabel({ model, thinkingLevel, theme, route }: FooterPaintInput): string {
  const label = (id: string, effort: string | undefined): string =>
    theme.fg("accent", formatModel(plainLabel(id), effort && plainLabel(effort)));
  const selection = label(
    model?.id ?? "no-model",
    model?.reasoning ? (thinkingLevel ?? "off") : undefined,
  );
  if (!route) return selection;
  return selection + theme.fg("muted", " → ") + label(route.id, route.thinkingLevel);
}

function contextControl(
  usage: ContextUsage,
  theme: Theme,
  width: number,
  progress?: CompactionProgressSnapshot,
  thresholds = DEFAULT_USAGE_THRESHOLDS,
): string {
  const fraction = contextAmount({ usage });
  const occupancy = contextOccupancy(usage);
  const fits = (text: string) => visibleWidth(text) <= width;
  const { text, color: tone } = contextFigure(occupancy, thresholds.contextUsage, formatPercent);
  if (progress) {
    const accent = (text: string) => theme.fg("accent", text);
    const amount = paintFigure(theme, tone, fraction);
    const compact = accent(progress.text);
    const { frame, duration, percent } = progress;
    const estimate = percent === undefined ? undefined : `≈${percent}%`;
    const candidates = [
      `${amount} ${accent(progress.barText)}`,
      `${amount} ${compact}`,
      compact,
      ...(estimate === undefined
        ? []
        : [accent(`${frame} ${estimate}`), accent(estimate), accent(`${frame} ${duration}`)]),
      accent(frame),
    ];
    return candidates.find(fits) ?? "";
  }
  // After compaction Pi may know the window but not the current occupancy.
  // An empty bar would claim a known zero.
  const readings = [fraction];
  if (occupancy !== null) {
    const filled = Math.max(0, Math.min(6, Math.round((occupancy / 100) * 6)));
    readings.unshift(`${fraction} ${"█".repeat(filled)}${"░".repeat(6 - filled)}`);
  }
  return (
    [
      ...readings.map((reading) => paintFigure(theme, tone, `${reading} ${text}`)),
      paintFigure(theme, tone, fraction),
    ].find(fits) ?? ""
  );
}

function costFigures(
  totals: UsageSum,
  theme: Theme,
  thresholds?: UsageThresholds,
): FooterTrayItem[] {
  const { input, cache, output, cost } = usageFigures(totals, thresholds);
  const figure = (mark: string, text: string) => theme.fg("accent", mark) + theme.fg("text", text);
  const up = figure("↑", input);
  return [
    cache
      ? { text: `${up} ${paintFigure(theme, cache.color, `(${cache.text})`)}`, compact: up }
      : { text: up },
    { text: figure("↓", output), gap: " " },
    { text: theme.fg("text", cost), gap: " " },
  ];
}

function statusKey(part: FooterPart): string | undefined {
  switch (part) {
    case "approval":
      return APPROVAL_INDICATOR;
    case "health":
      return HEALTH_INDICATOR;
    default:
      return part.startsWith("status:") ? part.slice("status:".length) : undefined;
  }
}

type TrayItem = FooterTrayItem & { role?: "approval" | "health" };
type Group =
  | { kind: "chrome"; text: string }
  | { kind: "context"; usage: ContextUsage }
  | { kind: "tray"; items: TrayItem[] };

/** Resolve data before grouping: a missing optional item contributes neither
 * a separator nor a boundary between adjacent tray controls. */
function groupsFor(
  parts: readonly FooterPart[],
  input: FooterPaintInput,
  statuses: Map<string, string>,
  named: Set<string>,
): Group[] {
  const groups: Group[] = [];
  const addItem = (item: TrayItem) => {
    const last = groups.at(-1);
    if (last?.kind === "tray") last.items.push(item);
    else groups.push({ kind: "tray", items: [item] });
  };
  const addStatus = (key: string, raw: string, part: FooterPart) => {
    let text = oneLine(raw).replace(/ +/g, " ").trim();
    if (part === "approval") text = text.replace(/^approval: /, "");
    if (text)
      addItem({
        key,
        text,
        role: part === "approval" || part === "health" ? part : undefined,
      });
  };
  for (const part of parts) {
    switch (part) {
      case "location":
      case "model": {
        const text = part === "model" ? modelLabel(input) : locationLabel(input);
        const last = groups.at(-1);
        if (last?.kind === "chrome") last.text += SEP + text;
        else groups.push({ kind: "chrome", text });
        break;
      }
      case "context":
        if (input.context) groups.push({ kind: "context", usage: input.context });
        break;
      case "cost":
        if (input.totals) costFigures(input.totals, input.theme, input.thresholds).forEach(addItem);
        break;
      case "otherStatuses":
        for (const [key, raw] of statuses) {
          if (!named.has(key)) addStatus(key, raw, part);
        }
        break;
      default: {
        const key = statusKey(part);
        const raw = key === undefined ? undefined : statuses.get(key);
        if (key !== undefined && raw !== undefined) addStatus(key, raw, part);
      }
    }
  }
  return groups;
}

function fitTray(items: TrayItem[], room: number): Paint {
  // Preserve the full approval value next to a long explicit health label.
  // A wildcard health value is an ordinary status, with no special fitting.
  const health = items.at(-1);
  if (health?.role === "health") {
    const previous = items.at(-2);
    const approval = previous?.role === "approval" ? previous : undefined;
    const before = approval ? visibleWidth(approval.text) + SEP.length : 0;
    if (before + visibleWidth(health.text) > room) {
      const dot = truncateToWidth(health.text, 1, "");
      const cells = visibleWidth(dot);
      items = items.toSpliced(-1, 1, ...(cells === 1 ? [{ ...health, text: dot }] : []));
    }
  }
  const tray = layoutFooterTray(room, items);
  return { text: tray.text, hits: tray.hits.map((hit) => ({ ...hit, x: hit.x - tray.start })) };
}

function fitGroup(group: Group, room: number, input: FooterPaintInput): Paint {
  switch (group.kind) {
    case "tray":
      return fitTray(group.items, room);
    case "context": {
      const text = contextControl(group.usage, input.theme, room, input.progress, input.thresholds);
      return { text, hits: text ? [{ x: 0, width: visibleWidth(text), context: true }] : [] };
    }
    case "chrome": {
      // Adjacent path/model labels are one ellipsizable run.
      const text = truncateToWidth(group.text, room, "…");
      return { text: visibleWidth(text) <= room ? text : "…", hits: [] };
    }
  }
}

/** Reserve later runs first, but emit text and hits in recipe order. All hits
 * are attached to the fitted run, so moving it needs only a cell translation. */
function fitSide(groups: Group[], width: number, input: FooterPaintInput) {
  let room = width;
  const runs: Paint[] = [];
  for (let i = groups.length - 1; i >= 0 && room > 0; i--) {
    const group = groups[i]!;
    const run = fitGroup(group, room, input);
    const cells = visibleWidth(run.text);
    // A model/path can start with an orphan emoji modifier. Don't let it
    // borrow cells from a gutter and shift an otherwise valid hit. The tray
    // fitter checks each item's boundaries itself.
    const checkEdges = group.kind === "chrome";
    if (run.text && (!checkEdges || visibleWidth(` ${run.text} `) === cells + 2)) {
      runs.push(run);
      room -= cells + SEP.length;
    }
  }
  return { runs, width: runs.length ? width - room - SEP.length : 0 };
}

function paintSide(runs: Paint[]): Paint {
  let x = 0;
  const hits: FooterHit[] = [];
  const text = runs
    .reverse()
    .map((run) => {
      for (const hit of run.hits) hits.push({ ...hit, x: x + hit.x });
      x += visibleWidth(run.text) + SEP.length;
      return run.text;
    })
    .join(SEP);
  return { text, hits };
}

/** Pure synchronous paint: no host reads, clock sampling, accounting traversal,
 * network or UI mutation. Both sides use the same part expansion and fitter. */
export function paintFooter(
  input: FooterPaintInput,
  recipe: FooterRecipe,
): { row: string; hits: FooterHit[] } {
  const width = Math.floor(input.width);
  if (!Number.isSafeInteger(width) || width <= 0) return { row: "", hits: [] };
  const statuses = new Map(input.statuses);
  const named = new Set<string>();
  for (const part of [...recipe.left, ...recipe.right]) {
    const key = statusKey(part);
    if (key !== undefined) named.add(key);
  }
  const rightGroups = groupsFor(recipe.right, input, statuses, named);
  const rightFit = fitSide(rightGroups, width, input);
  const leftRoom = width - rightFit.width - (rightGroups.length ? 1 : 0);
  const leftFit = fitSide(groupsFor(recipe.left, input, statuses, named), leftRoom, input);

  // Fit the label in the remaining gap so it never displaces either side.
  const arrow = " → ";
  const room = Math.min(36, leftRoom - leftFit.width - arrow.length);
  if (input.progress && input.summaryModel && room > 0) {
    const run = [...leftFit.runs, ...rightFit.runs].find((item) => item.hits[0]?.context);
    const label = plainLabel(input.summaryModel).trim();
    if (run && (room >= 12 || visibleWidth(label) <= room)) {
      const name = truncateToWidth(label, room, "…");
      const cells = visibleWidth(name);
      if (cells > 0 && cells <= room && independentLabel(name)) {
        run.text += input.theme.fg("muted", arrow) + input.theme.fg("accent", name);
        run.hits[0]!.width = visibleWidth(run.text);
      }
    }
  }
  const left = paintSide(leftFit.runs);
  const right = paintSide(rightFit.runs);
  const start = width - visibleWidth(right.text);
  return {
    row: left.text + " ".repeat(Math.max(0, start - visibleWidth(left.text))) + right.text,
    hits: [...left.hits, ...right.hits.map((hit) => ({ ...hit, x: start + hit.x }))],
  };
}
