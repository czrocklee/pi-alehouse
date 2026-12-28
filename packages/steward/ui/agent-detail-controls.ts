import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { COMMUNICATION_LIMITS } from "../../hearth/core/index.ts";
import type { HearthRunView } from "../../hearth/index.ts";
import {
  fitKeyHints,
  joinGroups,
  shortcutHint,
  type FrameEdges,
  type KeyHint,
} from "../../joinery/controls.ts";
import { getDetailAttentionNotes, type DetailEntry } from "./agent-detail-fields.ts";
import { GLYPHS, SPINNER, type Theme } from "./format.ts";
import { agentIdentity, runPresentation } from "./run-presentation.ts";
import { clipPlainText, singleLineText } from "./text.ts";

interface DetailAgentStripItem {
  agent_id: string;
  from: number;
  to: number;
}
interface DetailAgentStrip {
  text: string;
  items: DetailAgentStripItem[];
  /** Not even the selected tab fit whole beside its summaries: it was clipped. */
  clipped?: boolean;
  /** The text ends in a tab's own padding space, and here also begins in one. */
  padded?: boolean;
  /** Only a fully painted attention marker can stand in for the footer's `!N` cue. */
  markerVisible?: boolean;
}

/** The label names exactly what Esc leaves. */
export type EscapeLayer = keyof typeof ESCAPE_WORD;
const ESCAPE_WORD = {
  menu: "back",
  confirmation: "cancel",
  draft: "discard",
  info: "back",
  pane: "close",
};
const upper = (letter: string): string => letter.toUpperCase();

/** One tab never claims more than this, so a long nickname cannot crowd out peers. */
const TAB_LABEL_MAX = 16;

/**
 * The Agent tabs, painted only when there is more than one Agent. Each tab is
 * padded by a space on either side, and its click range includes that padding.
 * The selected tab is always visible, marked as Joinery marks one; hidden peers
 * are summarized as a clickable `+N` with attention counts. Hit ranges are
 * relative to the returned text, so the caller adds its own offsets.
 */
export function renderDetailAgentStrip(input: {
  entries: readonly DetailEntry[];
  selected: string;
  width: number;
  spinnerFrame: number;
  theme: Theme;
  /** Only the selected tab, every peer summarized: an armed Stop names one target. */
  collapse?: boolean;
}): DetailAgentStrip {
  const { entries, selected, width, spinnerFrame, theme, collapse } = input;
  if (!(width >= 1)) return { text: "", items: [], markerVisible: false };
  return paintTabs(prepareTabs(entries, selected, spinnerFrame), theme, width, collapse);
}

/** The footer tries several widths. Read each Agent's attention and name once per frame. */
function prepareTabs(entries: readonly DetailEntry[], selected: string, spinnerFrame: number) {
  if (entries.length <= 1) return;
  const tabs = entries.map((entry) => {
    const view = entry.input.view;
    const state = runPresentation(view.status, spinnerFrame, view.finalization_pending);
    // One collection decides both the attention rows and the tab markers, so
    // a draining or errored peer can never lose its `!` to predicate drift.
    const notes = getDetailAttentionNotes(entry.input);
    const question = notes.some((note) => note.severity === "question");
    const error = notes.some((note) => note.severity === "error");
    const warning = notes.some((note) => note.severity === "warning");
    const selectedHere = entry.agent_id === selected;
    const { role, difficulty } = view.spec;
    return {
      agent_id: entry.agent_id,
      glyph: state.glyph,
      color: state.color,
      label: clipPlainText(agentIdentity(view.name, role, difficulty).name, TAB_LABEL_MAX),
      question,
      error,
      warning,
      // A completed peer with nothing to flag is ordinary background: its
      // glyph dims. Selection or any attention keeps the lifecycle colour.
      dimGlyph: !selectedHere && view.status === "completed" && !question && !error && !warning,
      // The glyph of a waiting Agent already is the `?`.
      marker:
        (question && state.glyph !== GLYPHS.question ? "?" : "") + (error || warning ? "!" : ""),
      selected: selectedHere,
    };
  });
  const selectedIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.selected),
  );
  // Cumulative widths and counts avoid rescanning the roster for every candidate.
  const totals = [{ width: 0, questions: 0, warnings: 0 }];
  for (const tab of tabs) {
    const prev = totals.at(-1)!;
    const unit = ` ${tab.glyph} ${tab.label}${tab.marker ? ` ${tab.marker}` : ""} `;
    totals.push({
      width: prev.width + visibleWidth(unit),
      questions: prev.questions + Number(tab.question),
      warnings: prev.warnings + Number(tab.error || tab.warning),
    });
  }
  const summary = (from: number, to: number): string => {
    if (from === to) return "";
    const questions = totals[to]!.questions - totals[from]!.questions;
    const warnings = totals[to]!.warnings - totals[from]!.warnings;
    return ` +${to - from}${questions ? ` ?${questions}` : ""}${warnings ? ` !${warnings}` : ""} `;
  };
  const windowWidth = (start: number, end: number): number =>
    totals[end + 1]!.width -
    totals[start]!.width +
    summary(0, start).length +
    summary(end + 1, tabs.length).length;
  return { tabs, selectedIndex, summary, windowWidth };
}

function paintTabs(
  prepared: ReturnType<typeof prepareTabs>,
  theme: Theme,
  width: number,
  collapse = false,
): DetailAgentStrip {
  if (!prepared || !(width >= 1)) return { text: "", items: [], markerVisible: false };
  const { tabs, selectedIndex, summary, windowWidth } = prepared;
  type Tab = (typeof tabs)[number];
  const n = tabs.length;
  const found = (() => {
    if (collapse)
      return windowWidth(selectedIndex, selectedIndex) <= width
        ? { start: selectedIndex, end: selectedIndex }
        : undefined;
    // Prefer later Agents, then include as many earlier neighbours as fit.
    for (let end = n - 1; end >= selectedIndex; end--)
      for (let start = 0; start <= selectedIndex; start++)
        if (windowWidth(start, end) <= width) return { start, end };
    return undefined;
  })();
  const selectedText = (text: string): string => {
    const bold = theme.bold(text);
    return theme.underline ? theme.underline(bold) : bold;
  };
  const paintName = (tab: Tab, label: string): string =>
    !label ? "" : tab.selected ? selectedText(theme.fg("accent", label)) : theme.fg("muted", label);
  // Motion alone marks an active peer; the selected spinner keeps its lifecycle colour.
  // At glyph-only widths, bold/underline still identify the selected tab.
  const paintGlyph = (tab: Tab, selectedOnly = false): string => {
    const glyph =
      !tab.selected && SPINNER.includes(tab.glyph)
        ? tab.glyph
        : theme.fg(tab.dimGlyph ? "dim" : tab.color, tab.glyph);
    return selectedOnly && tab.selected ? selectedText(glyph) : glyph;
  };
  // `?` is a question (warning); `!` is an actual error, else a warning.
  const paintMarker = (tab: Tab, marker = tab.marker): string =>
    (marker.includes("?") ? theme.fg("warning", "?") : "") +
    (marker.includes("!") ? theme.fg(tab.error ? "error" : "warning", "!") : "");
  // Every painted tab keeps its glyph. A question needs no suffix when the
  // glyph is `?`, but any additional `!` must still fit.
  const markerVisible = (tab: Tab, suffix = tab.marker): boolean =>
    tab.marker ? suffix === tab.marker : tab.question;
  if (!found) {
    // Clip the selected tab alone. Reserve the glyph and attention marker
    // before the nickname: the marker may be the only warning on screen.
    // Keep its colour independent of the lifecycle glyph and selected name.
    const tab = tabs[selectedIndex]!;
    const budget = width - 2;
    const suffix = tab.marker.slice(0, Math.max(0, budget - 1));
    let text: string;
    if (width < 4) text = paintGlyph(tab, true);
    else if (!tab.marker) {
      // Only the single-cell lifecycle glyph is safe to split off by string
      // length. Clip the whole plain label by terminal cells first.
      const unmarked = clipPlainText(`${tab.glyph} ${tab.label}`, budget);
      const tail = unmarked.slice(tab.glyph.length);
      const space = tail.startsWith(" ") ? " " : "";
      const label = tail.slice(space.length);
      text = ` ${paintGlyph(tab, !label)}${space}${paintName(tab, label)} `;
    } else {
      const labelRoom = budget - 3 - tab.marker.length;
      if (labelRoom >= 1)
        text = ` ${paintGlyph(tab)} ${paintName(tab, clipPlainText(tab.label, labelRoom))} ${paintMarker(tab)} `;
      else {
        const gap = budget >= 2 + tab.marker.length ? " " : "";
        text = ` ${paintGlyph(tab, true)}${gap}${paintMarker(tab, suffix)} `;
      }
    }
    return {
      text,
      items: text ? [{ agent_id: tab.agent_id, from: 0, to: visibleWidth(text) }] : [],
      clipped: true,
      padded: width >= 4,
      markerVisible: markerVisible(tab, suffix),
    };
  }
  const items: DetailAgentStripItem[] = [];
  let text = "";
  let offset = 0;
  const append = (tab: Tab, part: string): void => {
    const from = offset;
    text += part;
    offset += visibleWidth(part);
    items.push({ agent_id: tab.agent_id, from, to: offset });
  };
  if (found.start > 0) append(tabs[found.start - 1]!, theme.fg("dim", summary(0, found.start)));
  for (let i = found.start; i <= found.end; i++) {
    const tab = tabs[i]!;
    append(
      tab,
      ` ${paintGlyph(tab)} ${paintName(tab, tab.label)}${tab.marker ? " " + paintMarker(tab) : ""} `,
    );
  }
  if (found.end < n - 1) append(tabs[found.end + 1]!, theme.fg("dim", summary(found.end + 1, n)));
  return {
    text,
    items,
    padded: true,
    markerVisible: markerVisible(tabs[selectedIndex]!),
  };
}

export interface DetailFooterAction {
  kind: "stop" | "confirm";
  from: number;
  to: number;
}
interface DetailFooterMessageAction {
  kind: "message";
  from: number;
  to: number;
}
/** Footer chrome only. Agent Detail stores, expires and clears actions. */
export interface DetailFooterFrame {
  text: string;
  action?: DetailFooterAction;
  messageAction?: DetailFooterMessageAction;
  /** The optional actions menu `. more`. */
  menu?: { from: number; to: number };
  runsEntryRange?: { from: number; to: number };
  /** What the draft's `Enter send` covers. */
  send?: { from: number; to: number };
  /** What the Esc hint covers. */
  escape?: { from: number; to: number };
  /** Agent tabs and `+N` summaries, each naming the Agent a click selects. */
  tabs?: DetailAgentStripItem[];
  /** `↓ N more`: a click jumps to the end and resumes following. */
  tail?: { from: number; to: number };
  /** The text begins/ends in rule (or a padded tab): the frame's pad column
   * beside it is drawn as rule, so the edge meets each corner unbroken. */
  flush?: { start?: boolean; end?: boolean };
}

interface ComposeState {
  sendable: boolean;
  /** Enter refused an empty/whitespace draft; retained until its next edit. */
  empty?: boolean;
  /** The trimmed draft exceeds what one user message may carry. */
  tooLong?: boolean;
  /** The retained input cannot currently submit in the painted geometry. */
  unavailable?: "geometry";
  /** Suppress draft hints while resizing, confirming Stop or awaiting paste data. */
  quiet?: boolean;
}

/** What Enter and Esc do to the draft, or why Enter would do nothing. The
 * reason shortens and outlasts the word beside Esc before only `!` is left. */
function composeHints(
  theme: Theme,
  width: number,
  { sendable, empty, tooLong, unavailable, quiet }: ComposeState,
): FooterPart {
  if (quiet) return { text: "", width: 0, areas: [] };
  const reasons =
    unavailable === "geometry"
      ? ["panel too small", "too small"]
      : !sendable
        ? ["input unavailable", "no input"]
        : tooLong
          ? ["message too long", "too long"]
          : empty
            ? ["message is empty", "empty"]
            : undefined;
  const esc: KeyHint<FooterControl> = {
    key: "Esc",
    label: ESCAPE_WORD.draft,
    role: "escape",
    action: "escape",
  };
  if (!reasons)
    return fitKeyHints(theme, width, [
      { key: "Enter", label: "send", role: "main", action: "send" },
      esc,
    ]);
  const [long, short] = reasons.map((label): KeyHint<FooterControl> => ({
    label,
    attention: true,
  }));
  const forms = [
    [long!, esc],
    [short!, esc],
    [short!, { ...esc, label: "" }],
  ].map((hints) => fitKeyHints(theme, Infinity, hints));
  return forms.find((form) => form.width <= width) ?? fitKeyHints(theme, width, [short!, esc]);
}

/** Message mode replaces the footer with one input row; nothing else moves.
 * The hints give way before the input does. A stale target keeps the text on
 * screen but says plainly that Enter no longer sends it. `x` is the pane column
 * of the row's first cell. */
export function renderComposeFooter(
  input: ComposeState & {
    width: number;
    x?: number;
    input: (room: number) => string;
    /** Attention without space for a pinned row. */
    hiddenNotes?: number;
    theme: Theme;
  },
): DetailFooterFrame {
  const { width, x = 0, theme: th } = input;
  const cue =
    input.hiddenNotes && input.hiddenNotes > 0
      ? th.fg("warning", clipPlainText(`!${input.hiddenNotes}`, Math.max(0, width - 2))) + " "
      : "";
  const available = width - visibleWidth(cue);
  const least = input.empty || input.tooLong ? 1 : 16;
  const hint = composeHints(th, available - 2 - least, input);
  const room = hint.width ? available - hint.width - 2 : available;
  const row = cue + input.input(room);
  if (!hint.width) return { text: row };
  return { text: `${row}  ${hint.text}`, ...footerAreas(hint, x + visibleWidth(row) + 2) };
}

/** Convert Joinery's hint offsets to pane columns once, at the painted origin. */
function footerAreas(
  { areas }: FooterPart,
  x: number,
): Partial<Record<FooterControl | "tail", { from: number; to: number }>> {
  return Object.fromEntries(
    areas.map(({ start, end, action }) => [action, { from: x + start, to: x + end }]),
  );
}

/** The compose heading row above the input: who is being steered, and what
 * Enter/Esc do. The input itself is the caller's own full-width body row. */
export function renderDetailComposeHeading(
  input: ComposeState & { width: number; x?: number; name: string; task?: number; theme: Theme },
): Pick<DetailFooterFrame, "text" | "send" | "escape"> {
  const { width, x = 0, theme: th } = input;
  const name = singleLineText(input.name);
  const task = input.task;
  const marker =
    typeof task === "number" && Number.isSafeInteger(task) && task > 0 ? ` #${task}` : "";
  const hint = composeHints(th, Math.max(3, width - 10), input);
  const room = width - hint.width - 2;
  const left =
    room >= 8 + visibleWidth(marker) + Math.min(visibleWidth(name), 32)
      ? `${th.fg("dim", "Steer")} ${th.bold(name)}${marker ? th.fg("dim", marker) : ""}`
      : th.fg("dim", clipPlainText(`Steer ${name}${marker}`, Math.max(1, room)));
  const gap = Math.max(hint.width ? 1 : 0, width - visibleWidth(left) - hint.width);
  const at = visibleWidth(left) + gap;
  return {
    text: truncateToWidth(left + " ".repeat(gap) + hint.text, width, "…"),
    ...(at + hint.width <= width ? footerAreas(hint, x + at) : {}),
  };
}

type FooterControl = "menu" | "runsEntryRange" | "message" | "stop" | "confirm" | "send" | "escape";
interface FooterPart {
  text: string;
  width: number;
  areas: readonly { start: number; end: number; action: FooterControl | "tail" }[];
}

/** Model-tool nicknames are ASCII, so this many cells shows them in full.
 * Other core names are clipped by display width, not by string length. */
function stopPrompt(theme: Theme, name: string): FooterPart {
  const target = clipPlainText(singleLineText(name), COMMUNICATION_LIMITS.agent_name_units);
  const question = `Stop ${target}?`;
  const groups = [
    { text: theme.bold(theme.fg("warning", question)) },
    { text: shortcutHint(theme, "stop", "Ctrl+S", { color: "warning" }), action: "confirm" },
    {
      text: shortcutHint(theme, ESCAPE_WORD.confirmation, "Esc", { color: "warning" }),
      action: "escape",
    },
  ] as const;
  const areas: FooterPart["areas"][number][] = [];
  let at = 0;
  for (const group of groups) {
    const end = at + visibleWidth(group.text);
    if ("action" in group) areas.push({ start: at, end, action: group.action });
    at = end + 3;
  }
  return {
    text: joinGroups(
      theme,
      groups.map(({ text }) => text),
    ),
    width: at - 3,
    areas,
  };
}

/** Pure bottom-edge layout. Agent Detail owns confirmation and painted control ranges.
 *
 * The edge holds the Agent tabs at the left and, at the right, the jump back to
 * the end (`↓ N more`) and the key hints. An armed Stop replaces the jump and
 * hints, leaving only the selected tab and peer counts if there is room.
 *
 * Under width pressure the Runs hint goes before peer tabs fold into `+N`. Framed, the jump goes
 * next, because the scroll thumb also shows the position; without a frame the
 * hints shorten first. Prefer the menu, Stop and Esc keys over full tab names.
 * Hit ranges use pane columns, including any frame and inset.
 */
export function renderDetailFooter(input: {
  width: number;
  x: number;
  entries: readonly DetailEntry[];
  selected: string;
  /** Body rows below the viewport; a positive count offers the jump to the end. */
  below: number;
  /** The body below is still growing (a live Run's transcript). */
  live?: boolean;
  view: HearthRunView | undefined;
  available: boolean;
  confirming: boolean;
  /** Offer the Message hint if it fits. The M key need not have a visible hint. */
  messaging?: boolean;
  /** A draft takes letters and Esc, so the normal footer offers only clicks. */
  composing?: boolean;
  /** Offer the `. more` actions menu. */
  menu?: boolean;
  showRunsEntry?: boolean;
  /** What Esc leaves next, unless Stop is armed. */
  layer?: EscapeLayer;
  /** Resize mode has the keys and names them in the title. */
  resizing?: boolean;
  /** Attention notes hidden because no attention row could present them. The
   * selected tab's own `?`/`!` marker already flags them; with no marker to
   * carry them, a `!N` cue leads the edge instead. */
  hiddenNotes?: number;
  spinnerFrame: number;
  theme: Theme;
  framed: boolean;
  /** A framed row can be interior chrome rather than an inlaid edge. */
  borderLabels?: boolean;
  edges?: FrameEdges;
}): DetailFooterFrame {
  const { width, entries, selected, below, view, composing, hiddenNotes, spinnerFrame } = input;
  const { theme: th, framed, x: base } = input;
  const inlaid = framed && input.borderLabels !== false;
  const stroke = input.edges?.bottom ? "═" : "─";
  const multi = entries.length > 1;
  const agent = view && agentIdentity(view.name, view.spec.role, view.spec.difficulty).name;
  const prompt = agent !== undefined && input.available ? stopPrompt(th, agent) : undefined;
  const canStop = prompt !== undefined && prompt.width <= width;
  const armed = canStop && input.confirming;

  let hints: KeyHint<FooterControl>[] = [];
  if (input.menu) hints.push({ key: ".", label: "more", role: "main", action: "menu" });
  if (input.messaging && !composing) hints.push({ key: "m", label: "message", action: "message" });
  if (canStop)
    hints.push({ key: composing ? undefined : "s", label: "stop", role: "main", action: "stop" });
  if (!composing)
    hints.push({
      key: "Esc",
      label: ESCAPE_WORD[input.layer ?? "pane"],
      role: "escape",
      action: "escape",
    });
  if (input.resizing) hints = [];
  const essential = hints.filter(({ role }) => role !== undefined);
  const bareKeys = fitKeyHints(
    th,
    Infinity,
    essential.map((hint) =>
      hint.key === undefined
        ? hint
        : { ...hint, key: hint.key.replace(/^[a-z]$/, upper), label: "" },
    ),
  );
  /** Stop and the menu work only while painted, so no other label outlasts them. */
  const fitHints = (room: number): FooterPart => {
    const part = fitKeyHints(th, room, hints);
    const kept = ({ action }: KeyHint<FooterControl>) =>
      part.areas.some((area) => area.action === action);
    return bareKeys.width > room || essential.every(kept) ? part : bareKeys;
  };

  const jump = (text: string): FooterPart => {
    const columns = visibleWidth(text);
    return {
      text: th.fg(input.live ? "accent" : "dim", text),
      width: columns,
      areas: [{ start: 0, end: columns, action: "tail" }],
    };
  };
  const between = inlaid ? ` ${th.fg("borderMuted", stroke)} ` : "  ";
  const right = (tail: string, keys: FooterPart): FooterPart => {
    const parts = [...(tail ? [jump(tail)] : []), keys].filter((part) => part.width > 0);
    let at = 0;
    const areas = parts.flatMap((part) => {
      const start = at;
      at += part.width + visibleWidth(between);
      return part.areas.map((area) => ({
        ...area,
        start: start + area.start,
        end: start + area.end,
      }));
    });
    return {
      text: parts.map(({ text }) => text).join(between),
      width: Math.max(0, at - visibleWidth(between)),
      areas,
    };
  };

  const prepared = prepareTabs(entries, selected, spinnerFrame);
  const strip = (room: number, collapse = false): DetailAgentStrip => {
    const paint = (width: number): DetailAgentStrip => paintTabs(prepared, th, width, collapse);
    const wide = room >= 1 ? paint(room + 1) : undefined;
    if (!wide?.padded) return paint(Math.max(0, room));
    // The frame's pad is the first tab's own, so the text starts in the column
    // where every other panel's label does.
    return {
      ...wide,
      text: wide.text.replace(" ", ""),
      items: wide.items.map(({ agent_id, from, to }) => ({
        agent_id,
        from: Math.max(0, from - 1),
        to: to - 1,
      })),
    };
  };
  const folded = visibleWidth(strip(Infinity, true).text);
  const choose = (cue: string): { left: DetailAgentStrip; right: FooterPart; cue: string } => {
    const cueColumns = cue ? visibleWidth(cue) + 1 : 0;
    // One column separates the halves, and only when both have content.
    const least = multi ? folded + 1 : 0;
    const free = width - cueColumns - least;
    if (armed) {
      // The prompt names its Agent, so a tab that does not fit whole is left
      // out; the `!N` cue still stands beside it where it fits.
      const room = width - prompt.width - 1;
      return {
        left:
          room - cueColumns >= folded ? strip(room - cueColumns, true) : { text: "", items: [] },
        right: prompt,
        cue: room >= visibleWidth(cue) ? cue : "",
      };
    }
    const short = `↓${below}`;
    const tails = below > 0 ? [`↓ ${below} more`, short, ...(framed ? [""] : [])] : [""];
    if (input.showRunsEntry && !composing && !input.confirming && !input.resizing) {
      const keys = fitKeyHints<FooterControl>(th, Infinity, [
        { key: "R", label: "runs", action: "runsEntryRange" },
        ...hints,
      ]);
      const actions = right(tails[0]!, keys);
      // The first tab's leading pad doubles as the gap between tabs and hints.
      const tabs = prepared?.windowWidth(0, entries.length - 1) ?? 0;
      if (tabs + cueColumns + actions.width <= width)
        return { left: strip(Infinity), right: actions, cue };
    }
    const full = fitHints(Infinity);
    const whole = tails
      .map((tail) => right(tail, full))
      .find((candidate) => candidate.width <= free);
    // Beside the selected tab the hints shorten, but the keys that open, stop
    // and close outlast its full name, and without a frame also the jump.
    const bare = bareKeys.width;
    const kept = framed || below <= 0 ? "" : short;
    const room = free - (kept ? visibleWidth(kept) + visibleWidth(between) : 0);
    const part =
      whole ??
      (room >= bare
        ? right(kept, fitHints(room))
        : right("", fitHints(Math.min(width, Math.max(free, bare)))));
    const gap = part.width ? 1 : 0;
    return { left: strip(width - part.width - gap - cueColumns), right: part, cue };
  };

  // The selected tab's own `?` or `!` says the same as the `!N` cue, but only
  // where it is painted: a clipped tab can lose it.
  const cue = hiddenNotes && hiddenNotes > 0 ? `!${hiddenNotes}` : "";
  const tab = prepared?.tabs[prepared.selectedIndex];
  const marked = cue && tab?.selected && (tab.question || tab.error || tab.warning);
  let chosen = choose(marked ? "" : cue);
  if (marked && !chosen.left.markerVisible) chosen = choose(cue);

  const { left, right: actions } = chosen;
  const cueText = clipPlainText(chosen.cue, Math.max(0, width - actions.width - 1));
  const leftText = (cueText ? th.fg("warning", cueText) + (left.text ? " " : "") : "") + left.text;
  const leftWidth = visibleWidth(leftText);
  const gap = Math.max(leftWidth && actions.width ? 1 : 0, width - leftWidth - actions.width);
  // Framed, the gap is border: a padded tab already ends in a space, and with
  // nothing at the left the rule meets the corner itself. With nothing at the
  // right, the frame's own pad and rule finish the edge.
  const lead = leftWidth === 0 || (left.text && left.padded) ? 0 : 1;
  const filler = !actions.width
    ? ""
    : inlaid && gap - lead - 1 >= 1
      ? " ".repeat(lead) + th.fg("borderMuted", stroke.repeat(gap - lead - 1)) + " "
      : " ".repeat(gap);
  const { stop, confirm, message, ...areas } = footerAreas(actions, base + leftWidth + gap);
  const stripFrom = base + leftWidth - visibleWidth(left.text);
  return {
    // An edge with nothing on it is plain border, drawn by the frame itself.
    text:
      leftWidth || actions.width
        ? truncateToWidth(leftText + filler + actions.text, width, "…")
        : "",
    // An empty side continues the corner's rule, and so does the last tab's own
    // padding: never a doubled space beside the corner.
    ...(inlaid
      ? {
          flush: {
            start: !leftWidth && actions.width > 0,
            end: !actions.width && leftWidth > 0 && !lead,
          },
        }
      : {}),
    tabs: left.items.map((item) => ({
      agent_id: item.agent_id,
      from: item.from + stripFrom,
      to: item.to + stripFrom,
    })),
    ...(confirm
      ? { action: { kind: "confirm" as const, ...confirm } }
      : stop
        ? { action: { kind: "stop" as const, ...stop } }
        : {}),
    ...(message ? { messageAction: { kind: "message" as const, ...message } } : {}),
    ...areas,
  };
}
