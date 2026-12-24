import { matchesKey, visibleWidth } from "@earendil-works/pi-tui";
import { formatRange } from "../format.ts";
import { shortcutHint } from "./shortcut-hint.mjs";

/** The colors the parts paint with. Pi's theme fits; `underline` is optional. */
export interface PartTheme {
  fg(color: "accent" | "muted" | "dim" | "warning", text: string): string;
  bold(text: string): string;
  underline?(text: string): string;
}

/** Terminal cells `[start, end)` of a part, and what a click on them does. */
export interface PartArea<Action> {
  readonly start: number;
  readonly end: number;
  readonly action: Action;
}

export interface PanelPart<Action> {
  readonly text: string;
  readonly width: number;
  readonly areas: readonly PartArea<Action>[];
}

const SEPARATOR = " · ";
const SEPARATOR_COLUMNS = 3;
/** What `panelChrome.labelRows` needs between the two halves of an edge. */
const EDGE_GAP = 3;

/** Without a limit, `Infinity` measures a part at its full length. */
const cells = (width: number): number => Math.max(0, width) || 0;

/** Separate groups with a dim dot. An absent group takes its dot with it. */
export function joinGroups(
  theme: Pick<PartTheme, "fg">,
  groups: readonly (string | undefined)[],
): string {
  return groups.filter(Boolean).join(theme.fg("dim", SEPARATOR));
}

/** The two-cell column before a row of a list: `▸ ` on the selected one. */
export function listCursor(
  theme: Pick<PartTheme, "fg">,
  selected: boolean,
  focused = true,
): string {
  return selected ? `${theme.fg(focused ? "accent" : "dim", "▸")} ` : "  ";
}

export type MovingKey = "up" | "down" | "left" | "right" | "pageUp" | "pageDown" | "home" | "end";

const MOVING_KEYS: readonly (readonly [MovingKey, readonly Parameters<typeof matchesKey>[1][]])[] =
  [
    ["up", ["up", "k", "shift+k"]],
    ["down", ["down", "j", "shift+j"]],
    ["left", ["left", "h", "shift+h"]],
    ["right", ["right", "l", "shift+l"]],
    ["pageUp", ["pageUp", "shift+up"]],
    ["pageDown", ["pageDown", "shift+down"]],
    ["home", ["home"]],
    ["end", ["end"]],
  ];

/** The movement a key asks for, the same in every panel. Do not ask while the
 * panel takes typed text: there, letters and most of these keys are text. */
export function movingKey(data: string): MovingKey | undefined {
  return MOVING_KEYS.find(([, keys]) => keys.some((key) => matchesKey(data, key)))?.[0];
}

export interface KeyHint<Action = never> {
  /** As it is shown: `Enter`, `↑↓`, or a letter to highlight inside the label.
   * Without a key, the label is there only to be clicked. */
  readonly key?: string | undefined;
  /** What the key does, as one lowercase word where that is clear. */
  readonly label: string;
  /** How much the hint matters when there is no room for all: `move` gives way
   * first, then `other` (the default), then `main`. `escape` always stays. */
  readonly role?: "move" | "other" | "main" | "escape" | undefined;
  /** Reports a problem: painted `! label` in `warning`, and only `escape` stays longer. */
  readonly attention?: boolean | undefined;
  /** What a click does. It must be what the key does. */
  readonly action?: Action | undefined;
  /** A second key under the same label, as in `G/W save as default`. Each key is
   * then its own click target, and the label is none. */
  readonly also?: { readonly key: string; readonly action?: Action | undefined } | undefined;
}

/** How much of a hint is left: key and label, only the key, or nothing. */
type Form = 0 | 1 | 2;
const FULL: Form = 0;
const BARE: Form = 1;
const GONE: Form = 2;
/** Shorten both essential hints before dropping either. This is also the
 * minimum that fitPanelEdge reserves before allocating a position. */
const PRIORITIES = [["move"], ["other"], ["main"], ["attention", "escape"]] as const;

/** A key without a word to match: a letter is a capital. */
const paintKey = (theme: PartTheme, key: string): string =>
  shortcutHint(theme, "", /^[a-z]$/.test(key) ? key.toUpperCase() : key);
/** One hint as painted. */
function paintHint(theme: PartTheme, hint: KeyHint<unknown>, form: Form): string {
  const { key, label, attention, also } = hint;
  const color = attention ? "warning" : "muted";
  const mark = attention ? theme.fg("warning", form === BARE && !key ? "!" : "! ") : "";
  if (form === FULL && !(key && also)) return mark + shortcutHint(theme, label, key, { color });
  const keys = key ? [key, ...(also ? [also.key] : [])].map((each) => paintKey(theme, each)) : [];
  return (
    mark + keys.join(theme.fg("dim", "/")) + (form === FULL ? ` ${theme.fg(color, label)}` : "")
  );
}

const PLAIN: PartTheme = { fg: (_color, text) => text, bold: (text) => text };

/** The width below which `Esc` or a hint that reports a problem is lost. */
function leastHintColumns(hints: readonly KeyHint<unknown>[]): number {
  const kept = hints.filter((hint) => hint.attention || hint.role === "escape");
  const text = kept.reduce((sum, hint) => sum + visibleWidth(paintHint(PLAIN, hint, BARE)), 0);
  return text + SEPARATOR_COLUMNS * Math.max(0, kept.length - 1);
}

/**
 * Key hints in the order given, separated by dots. When they do not all fit, a
 * less important hint gives up its label and then itself first. `Esc` can
 * lose its label to keep a warning, and stays while its three cells fit.
 */
export function fitKeyHints<Action>(
  theme: PartTheme,
  width: number,
  hints: readonly KeyHint<Action>[],
): PanelPart<Action> {
  const room = cells(width);
  const shown = hints.map((hint) => ({
    hint,
    role: hint.attention ? "attention" : (hint.role ?? "other"),
    form: FULL,
    columns: visibleWidth(paintHint(PLAIN, hint, FULL)),
  }));
  let used = shown.reduce(
    (sum, item) => sum + SEPARATOR_COLUMNS + item.columns,
    -SEPARATOR_COLUMNS,
  );
  for (const group of PRIORITIES) {
    if (used <= room) break;
    // Among equals the last goes first: the first is the more usual one.
    const items = group.flatMap((role) => shown.filter((item) => item.role === role).reverse());
    for (const form of [BARE, GONE]) {
      for (const item of items) {
        if (used <= room) break;
        if (item.form === GONE) continue;
        used -= item.columns;
        item.columns = form === BARE ? visibleWidth(paintHint(PLAIN, item.hint, BARE)) : 0;
        item.form = item.columns ? BARE : GONE;
        used += item.columns || -SEPARATOR_COLUMNS;
      }
    }
  }
  const separator = theme.fg("dim", SEPARATOR);
  const areas: PartArea<Action>[] = [];
  let text = "";
  let at = 0;
  for (const { hint, form, columns } of shown) {
    if (form === GONE) continue;
    if (at) {
      text += separator;
      at += SEPARATOR_COLUMNS;
    }
    text += paintHint(theme, hint, form);
    const end = at + columns;
    if (hint.key && hint.also) {
      let from = at + (hint.attention ? 2 : 0);
      for (const { key, action } of [{ key: hint.key, action: hint.action }, hint.also]) {
        const to = from + visibleWidth(key);
        if (action !== undefined) areas.push({ start: from, end: to, action });
        from = to + 1;
      }
    } else if (hint.action !== undefined) areas.push({ start: at, end, action: hint.action });
    at = end;
  }
  return { text, width: at, areas };
}

export interface PanelTab<Action> {
  /** The same name from longest to shortest, such as `["Messages", "Msg", "M"]`. */
  readonly labels: readonly [string, ...string[]];
  readonly selected: boolean;
  readonly action: Action;
}

/**
 * Tabs in one row. They all shorten together; when even the shortest names do
 * not fit, the ones farthest from the selected tab go. A click may land on the
 * space beside a name.
 */
export function fitTabs<Action>(
  theme: PartTheme,
  width: number,
  tabs: readonly PanelTab<Action>[],
  focused = true,
): PanelPart<Action> {
  const room = cells(width);
  const levels = Math.max(0, ...tabs.map(({ labels }) => labels.length));
  const at = (level: number) =>
    tabs.map((tab) => {
      const label = tab.labels[Math.min(level, tab.labels.length - 1)]!;
      return { tab, label, columns: visibleWidth(label) };
    });
  const total = (items: ReturnType<typeof at>, gap: number): number =>
    items.reduce((sum, { columns }) => sum + columns, gap * Math.max(0, items.length - 1));
  let items = at(0);
  let used = total(items, 2);
  for (let level = 1; level < levels && used > room; level++) {
    items = at(level);
    used = total(items, 2);
  }
  const gap = used <= room ? 2 : 1;
  if (gap === 1) used = total(items, gap);
  if (used > room) {
    const selected = Math.max(
      0,
      items.findIndex(({ tab }) => tab.selected),
    );
    // Keep a window around the selected tab. On a tie drop the first tab.
    let first = 0;
    let end = items.length;
    while (first < end && used > room) {
      const drop = selected - first < end - 1 - selected ? --end : first++;
      used -= items[drop]!.columns + gap;
    }
    items = items.slice(first, end);
  }
  const areas: PartArea<Action>[] = [];
  let text = "";
  let x = 0;
  for (const { tab, label, columns } of items) {
    if (x) {
      text += " ".repeat(gap);
      x += gap;
    }
    if (tab.selected) {
      const bold = theme.bold(label);
      const marked = theme.underline ? theme.underline(bold) : bold;
      text += focused ? theme.fg("accent", marked) : marked;
    } else text += theme.fg("muted", label);
    areas.push({
      // One space between two names belongs to the first of them.
      start: Math.max(0, x - (gap - 1)),
      end: Math.min(room, x + columns + 1),
      action: tab.action,
    });
    x += columns;
  }
  return { text, width: x, areas };
}

/** Rows `first` to `last` of `total`, and what stepping a page does. */
export interface PanelPosition<Action> {
  readonly first: number;
  readonly last: number;
  readonly total: number;
  readonly previous?: Action | undefined;
  readonly next?: Action | undefined;
}

export interface PanelEdge<Action> {
  /** For `panelChrome.labelRows`, on the edge or in its inset band. */
  readonly label: { readonly left: string; readonly right: string };
  /** Cells from the label's first one, the same in both placements. */
  readonly areas: readonly PartArea<Action>[];
}

/** A click may land on the space between an arrow and the figures. */
function paintPosition<Action>(
  theme: PartTheme,
  range: string,
  { previous, next }: PanelPosition<Action>,
): PanelPart<Action> {
  const arrow = (glyph: string) => theme.fg("accent", glyph);
  const pieces = [
    ...(previous === undefined ? [] : [arrow("‹")]),
    ...(range ? [theme.fg("muted", range)] : []),
    ...(next === undefined ? [] : [arrow("›")]),
  ];
  const text = pieces.join(" ");
  const width = visibleWidth(text);
  const reach = pieces.length > 1 ? 2 : 1;
  const areas: PartArea<Action>[] = [];
  if (previous !== undefined) areas.push({ start: 0, end: range ? reach : 1, action: previous });
  if (next !== undefined) areas.push({ start: width - reach, end: width, action: next });
  return { text, width, areas };
}

/**
 * Divide one edge between key hints on the left and the position on the right.
 * `Esc` and hints that report a problem come first, then the position, then the
 * other hints. A position shows only while something is out of view, and drops
 * its figures before its arrows.
 */
export function fitPanelEdge<Action>(
  theme: PartTheme,
  width: number,
  hints: readonly KeyHint<Action>[],
  position?: PanelPosition<Action>,
): PanelEdge<Action> {
  const room = cells(width);
  let right: PanelPart<Action> | undefined;
  if (position && (position.first > 1 || position.last < position.total)) {
    const least = leastHintColumns(hints);
    const free = room - (least ? least + EDGE_GAP : 0);
    for (const range of [formatRange(position.first, position.last, position.total), ""]) {
      const part = paintPosition(theme, range, position);
      if (part.width <= free) {
        right = part;
        break;
      }
    }
  }
  const left = fitKeyHints(theme, right?.width ? room - right.width - EDGE_GAP : room, hints);
  const offset = room - (right?.width ?? 0);
  return {
    label: { left: left.text, right: right?.text ?? "" },
    areas: [
      ...left.areas,
      ...(right?.areas ?? []).map(({ start, end, action }) => ({
        start: start + offset,
        end: end + offset,
        action,
      })),
    ],
  };
}

/** The rows of a text that a panel shows: `height` of `total`, from `offset`. */
export interface PanelScroll {
  readonly offset: number;
  readonly height: number;
  readonly total: number;
}

/**
 * The right side of the frame beside a scrolling text. The returned function
 * gives `┃` for the rows, counted from the first one shown, that say where in
 * the text they are, and nothing for the others or while all of it is in view.
 */
export function scrollThumb(
  theme: { fg(color: "borderAccent" | "borderMuted", text: string): string },
  { offset, height, total }: PanelScroll,
  focused = true,
): (row: number) => string | undefined {
  if (!(height > 0) || !(total > height)) return () => undefined;
  const size = Math.max(1, Math.floor((height * height) / total));
  const start = Math.round((offset / (total - height)) * (height - size));
  const thumb = theme.fg(focused ? "borderAccent" : "borderMuted", "┃");
  return (row) => (row >= start && row < start + size ? thumb : undefined);
}
