import { visibleWidth } from "@earendil-works/pi-tui";
import { listCursor, panelChrome, shortcutHint } from "../../joinery/controls.ts";
import type { Theme } from "./format.ts";

export type DetailActionsItem = {
  kind: "info" | "transcript" | "tools" | "runs";
  y: number;
  from: number;
  to: number;
};

export type DetailActionsMenu = {
  rows: string[];
  items: DetailActionsItem[];
  /** The caller preserves transcript cells to the left of the popup. */
  from: number;
};

export function detailMenuActions(
  info: boolean,
  showRunsEntry?: boolean,
): DetailActionsItem["kind"][] {
  const actions: DetailActionsItem["kind"][] = [info ? "transcript" : "info", "tools"];
  if (showRunsEntry) actions.push("runs");
  return actions;
}

/** Both the menu and its footer hint depend on the reading viewport. At 16
 * columns even a framed Transcript fits with its cursor and padding. */
export const detailMenuFits = (width: number, height: number, showRunsEntry?: boolean): boolean =>
  Number.isFinite(width) &&
  Number.isFinite(height) &&
  width >= 16 &&
  height >= detailMenuActions(false, showRunsEntry).length;

/** The actions share a cursor column. Only the cursor and label are hits;
 * the optional frame and the padding out to the right edge are not. */
export function renderDetailActionsMenu(input: {
  width: number;
  height: number;
  info: boolean;
  toolsExpanded: boolean;
  showRunsEntry?: boolean;
  hiddenNotes?: number;
  selected?: number;
  theme: Pick<Theme, "fg" | "bold">;
}): DetailActionsMenu | undefined {
  if (!detailMenuFits(input.width, input.height, input.showRunsEntry)) return;
  const { theme, info, toolsExpanded, hiddenNotes = 0 } = input;
  const width = Math.floor(input.width);
  const count = Number.isFinite(hiddenNotes) ? Math.floor(hiddenNotes) : 0;
  const actions = detailMenuActions(info, input.showRunsEntry);
  const labels = {
    info: { key: "I", label: count > 0 ? `Info +${count}` : "Info", short: "Info" },
    transcript: { key: "I", label: "Transcript", short: "Transcript" },
    tools: { key: "T", label: toolsExpanded ? "Collapse tools" : "Expand tools", short: "Tools" },
    runs: { key: "R", label: "Runs", short: "Runs" },
  };
  const boxed = input.height >= actions.length + 2;
  const selected = actions[input.selected ?? 0] ?? actions[0];

  // Size the frame before shortening labels. Never clip a count into a different one.
  const inset = boxed ? 2 : 0;
  const room = width - inset * 2;
  const options = actions.map((kind) => {
    const { key, label, short } = labels[kind];
    const active = kind === selected;
    const cursor = listCursor(theme, active);
    const paint = (text: string) =>
      cursor + (active ? theme.fg("accent", theme.bold(text)) : shortcutHint(theme, text, key));
    const full = paint(label);
    const wanted = visibleWidth(full);
    const text = wanted <= room ? full : paint(short);
    return { kind, text, wanted, columns: visibleWidth(text) };
  });
  const inner = Math.min(
    room,
    Math.max(...options.map((item) => (boxed ? item.wanted : item.columns))),
  );
  const from = room - inner;
  const pad = " ".repeat(from);
  const side = boxed ? panelChrome.side(theme) : "";
  const rows: string[] = [];
  const items: DetailActionsItem[] = [];
  if (boxed) rows.push(pad + panelChrome.rule(theme, width - from, "top"));
  for (const { kind, text, columns } of options) {
    const start = from + inset;
    items.push({ kind, y: rows.length, from: start, to: start + columns });
    const option = text + " ".repeat(Math.max(0, inner - columns));
    rows.push(pad + (boxed ? `${side} ${option} ${side}` : option));
  }
  if (boxed) rows.push(pad + panelChrome.rule(theme, width - from, "bottom"));
  return { rows, items, from };
}
