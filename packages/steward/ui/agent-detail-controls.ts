import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import type { HearthRunView } from "../../hearth/index.ts";
import { shortcutHint, type FrameEdges } from "../../joinery/controls.ts";
import { getDetailAttentionNotes, type DetailInput } from "./agent-detail-fields.ts";
import { SPINNER, type Theme } from "./format.ts";
import { agentIdentity, runPresentation } from "./run-presentation.ts";
import { clipPlainText, singleLineText } from "./text.ts";

/** Plain control bodies: the shortcut helper paints the key inline. */
const STOP_PLAIN = "stop";
const CONFIRM_PLAIN = "confirm stop";
const CONFIRM_HELP = "best-effort · Ctrl+S · Esc cancel";
const CONFIRM_HINT = `${CONFIRM_HELP} · ${CONFIRM_PLAIN}`;
/** The pane's actions menu control, painted before Message and Stop. */
const MENU_PLAIN = ". more";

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
  /** The text begins and ends in a tab's own padding space, not an arrow. */
  padded?: boolean;
  /** The selected tab's own `?`/`!` marker is actually painted, not just
   * implied by its attention facts: the footer's `!N` cue may not repeat it
   * only while this is true. */
  markerVisible?: boolean;
}

/** One tab never claims more than this, so a long nickname cannot crowd out peers. */
const TAB_LABEL_MAX = 16;

/**
 * The agent tabs, painted only when there is more than one agent. Each tab is
 * padded by a space on either side, and its click range includes that padding.
 * That padding alone separates neighbours on every edge: there is no ASCII
 * pipe join. The selected tab is always visible, with an accent, bold,
 * optionally underlined nickname and no background fill; hidden peers are
 * summarized as clickable `+N` with
 * attention counts, and optional `‹ ›` step to the previous/next Agent. Hit
 * ranges are relative to the returned text, so the caller adds its own offsets.
 */
export function renderDetailAgentStrip(input: {
  entries: readonly { agent_id: string; input: DetailInput }[];
  selected: string;
  width: number;
  spinnerFrame: number;
  theme: Theme;
  /** Paint `‹ ›` previous/next controls at the ends. */
  arrows?: boolean;
  /** Only the selected tab, every peer summarized: an armed Stop names one target. */
  collapse?: boolean;
}): DetailAgentStrip {
  const { entries, selected, width, spinnerFrame, theme } = input;
  if (entries.length <= 1 || !(width >= 1)) return { text: "", items: [], markerVisible: false };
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
      marker: (question ? "?" : "") + (error || warning ? "!" : ""),
      selected: selectedHere,
    };
  });
  type Tab = (typeof tabs)[number];
  const n = tabs.length;
  const selectedIndex = Math.max(
    0,
    tabs.findIndex((tab) => tab.selected),
  );
  const unit = (tab: Tab): string =>
    ` ${tab.glyph} ${tab.label}${tab.marker ? ` ${tab.marker}` : ""} `;
  const widths = tabs.map((tab) => visibleWidth(unit(tab)));
  const summary = (hidden: readonly Tab[]): string => {
    const questions = hidden.filter((tab) => tab.question).length;
    const warnings = hidden.filter((tab) => tab.error || tab.warning).length;
    return ` +${hidden.length}${questions ? ` ?${questions}` : ""}${warnings ? ` !${warnings}` : ""} `;
  };
  const arrows = input.arrows ? 2 : 0;
  const windowWidth = (start: number, end: number): number => {
    const parts = widths.slice(start, end + 1);
    if (start > 0) parts.push(visibleWidth(summary(tabs.slice(0, start))));
    if (end < n - 1) parts.push(visibleWidth(summary(tabs.slice(end + 1))));
    return parts.reduce((sum, part) => sum + part, 0) + arrows;
  };
  const found = (() => {
    if (input.collapse)
      return windowWidth(selectedIndex, selectedIndex) <= width
        ? { start: selectedIndex, end: selectedIndex }
        : undefined;
    if (windowWidth(0, n - 1) <= width) return { start: 0, end: n - 1 };
    // Prefer the widest window in stable order: farthest end first, then the
    // earliest start that still fits beside it.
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
  const paintMarker = (tab: Tab): string =>
    (tab.question ? theme.fg("warning", "?") : "") +
    (tab.error || tab.warning ? theme.fg(tab.error ? "error" : "warning", "!") : "");
  if (!found) {
    // Not even the selected tab fits whole beside its summaries: clip it alone,
    // and keep its hit range inside what was actually painted. The glyph
    // stays first, then the `?`/`!` marker, then whatever label columns
    // remain: a question or warning outranks the nickname, so the clipped
    // tab keeps the cue the footer's `!N` suppression counts on. The marker
    // keeps the whole strip's semantics -- `?` warning-coloured, `!`
    // error-coloured, or warning-coloured for an ordinary warning -- so
    // neither the glyph's lifecycle colour nor the selected nickname's accent
    // can repaint a warning as success.
    const tab = tabs[selectedIndex]!;
    const marker = tab.marker ? ` ${tab.marker}` : "";
    // Styled only where it is painted, so an unpainted marker styles nothing.
    const markerStyled = (): string => ` ${paintMarker(tab)}`;
    const budget = Math.max(0, width - 2);
    const markerWidth = visibleWidth(marker);
    const labelRoom = budget - 2 - markerWidth;
    // When even the complete marker cannot fit, keep the glyph's priority
    // order and paint only the marker cells that do, each in its own colour.
    const clippedMarker = tab.marker.slice(0, Math.max(0, budget - 1));
    const clippedMarkerStyled = (): string =>
      (clippedMarker.includes("?") ? theme.fg("warning", "?") : "") +
      (clippedMarker.includes("!") ? theme.fg(tab.error ? "error" : "warning", "!") : "");
    // The glyph is a fixed, single-cell lifecycle symbol. Split only that
    // known plain prefix, after cell-aware clipping, to preserve every old
    // padding/hit column while styling the nickname separately.
    const unmarked = clipPlainText(`${tab.glyph} ${tab.label}`, budget);
    const tail = unmarked.slice(tab.glyph.length);
    const space = tail.startsWith(" ") ? " " : "";
    const label = tail.slice(space.length);
    const text =
      width < 4
        ? paintGlyph(tab, true)
        : !marker
          ? ` ${paintGlyph(tab, !label)}${space}${paintName(tab, label)} `
          : labelRoom >= 1
            ? ` ${paintGlyph(tab)} ${paintName(tab, clipPlainText(tab.label, labelRoom))}${markerStyled()} `
            : budget >= 1 + markerWidth
              ? ` ${paintGlyph(tab, true)}${markerStyled()} `
              : ` ${paintGlyph(tab, true)}${clippedMarkerStyled()} `;
    return {
      text,
      items: text ? [{ agent_id: tab.agent_id, from: 0, to: visibleWidth(text) }] : [],
      clipped: true,
      padded: width >= 4,
      // A complete marker is the bare `?`/`!` cells after the glyph; the
      // leading space above is layout padding, not part of the marker itself.
      markerVisible: !!tab.marker && width >= 4 && budget >= 1 + tab.marker.length,
    };
  }
  const elements: { text: string; agent_id: string }[] = [];
  if (found.start > 0)
    elements.push({
      text: theme.fg("dim", summary(tabs.slice(0, found.start))),
      agent_id: tabs[found.start - 1]!.agent_id,
    });
  for (let i = found.start; i <= found.end; i++) {
    const tab = tabs[i]!;
    elements.push({
      text:
        " " +
        paintGlyph(tab) +
        " " +
        paintName(tab, tab.label) +
        (tab.marker ? " " + paintMarker(tab) : "") +
        " ",
      agent_id: tab.agent_id,
    });
  }
  if (found.end < n - 1)
    elements.push({
      text: theme.fg("dim", summary(tabs.slice(found.end + 1))),
      agent_id: tabs[found.end + 1]!.agent_id,
    });
  if (input.arrows) {
    elements.unshift({
      text: theme.fg("dim", "‹"),
      agent_id: tabs[(selectedIndex - 1 + n) % n]!.agent_id,
    });
    elements.push({
      text: theme.fg("dim", "›"),
      agent_id: tabs[(selectedIndex + 1) % n]!.agent_id,
    });
  }
  const items: DetailAgentStripItem[] = [];
  let text = "";
  let offset = 0;
  for (const element of elements) {
    const from = offset;
    text += element.text;
    offset += visibleWidth(element.text);
    items.push({ agent_id: element.agent_id, from, to: offset });
  }
  // The selected tab is always inside the window, so its marker is painted
  // exactly when it has one.
  return {
    text,
    items,
    padded: !input.arrows,
    markerVisible: tabs[selectedIndex]!.marker !== "",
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
/** Footer chrome only. The pane alone stores, expires, and clears actions. */
export interface DetailFooterFrame {
  text: string;
  action?: DetailFooterAction;
  messageAction?: DetailFooterMessageAction;
  /** The optional actions menu `. more`, painted before Message and Stop. */
  menu?: { from: number; to: number };
  /** Agent tabs, `+N` summaries and `‹ ›`, each naming the Agent a click selects. */
  tabs?: DetailAgentStripItem[];
  /** `↓ N more`: a click jumps to the tail and resumes following. */
  tail?: { from: number; to: number };
  /** The text begins/ends in rule (or a padded tab): the frame's pad column
   * beside it is drawn as rule, so the edge meets each corner unbroken. */
  flush?: { start?: boolean; end?: boolean };
}

function composeHints(
  input: {
    sendable: boolean;
    empty?: boolean;
    tooLong?: boolean;
    unavailable?: "geometry";
    theme: Theme;
  },
  escapeLabel: "cancel" | "discard",
  keepUnavailableEsc = false,
): string[] {
  const th = input.theme;
  const color = input.sendable && !input.empty && !input.tooLong ? "dim" : "warning";
  const join = th.fg(color, " · ");
  const body = (text: string): string => th.fg(color, text);
  const chord = (label: string, key: string): string => shortcutHint(th, label, key, { color });
  const keyOnly = (key: string): string => shortcutHint(th, "", key, { color });
  if (input.unavailable === "geometry")
    return [
      `${body("pane too small")}${join}${chord("discard", "Esc")}`,
      `${body("too small")}${join}${keyOnly("Esc")}`,
      "",
    ];
  if (!input.sendable)
    return [
      `${body("input unavailable")}${join}${chord(escapeLabel, "Esc")}`,
      `${body("no input")}${join}${keyOnly("Esc")}`,
      keepUnavailableEsc ? keyOnly("Esc") : "",
    ];
  if (input.tooLong)
    return [
      `${body("message too long")}${join}${chord(escapeLabel, "Esc")}`,
      `${body("too long")}${join}${keyOnly("Esc")}`,
      body("too long"),
    ];
  if (input.empty)
    return [
      `${body("message is empty")}${join}${chord(escapeLabel, "Esc")}`,
      `${body("empty")}${join}${keyOnly("Esc")}`,
      body("empty"),
    ];
  return [
    `${chord("send", "Enter")}${join}${chord(escapeLabel, "Esc")}`,
    `${keyOnly("Enter")}${join}${keyOnly("Esc")}`,
    "",
  ];
}

/** Message mode replaces the footer with one input row; nothing else moves.
 * The hint yields whole before the input does. A stale target keeps the text
 * on screen but says plainly that Enter no longer sends it. */
export function renderComposeFooter(input: {
  width: number;
  input: (room: number) => string;
  sendable: boolean;
  /** Enter refused an empty/whitespace draft; retained until its next edit. */
  empty?: boolean;
  /** The trimmed draft exceeds what one user message may carry. */
  tooLong?: boolean;
  /** Attention without space for a pinned row. */
  hiddenNotes?: number;
  /** The retained input cannot currently submit in the painted geometry. */
  unavailable?: "geometry";
  theme: Theme;
}): string {
  const { width, theme: th } = input;
  const cue =
    input.hiddenNotes && input.hiddenNotes > 0
      ? th.fg("warning", clipPlainText(`!${input.hiddenNotes}`, Math.max(0, width - 2))) + " "
      : "";
  const available = width - visibleWidth(cue);
  const hints = composeHints(input, "cancel");
  const hint =
    hints.find(
      (text) =>
        !text || available - visibleWidth(text) - 2 >= (input.empty || input.tooLong ? 1 : 16),
    ) ?? "";
  const room = hint ? available - visibleWidth(hint) - 2 : available;
  const row = cue + input.input(room);
  return hint ? `${row}  ${hint}` : row;
}

/** The compose heading row above the input: who is being steered, and what
 * Enter/Esc do. The input itself is the caller's own full-width body row. */
export function renderDetailComposeHeading(input: {
  width: number;
  name: string;
  task?: number;
  sendable: boolean;
  /** Enter refused an empty/whitespace draft; retained until its next edit. */
  empty?: boolean;
  /** The trimmed draft exceeds what one user message may carry. */
  tooLong?: boolean;
  theme: Theme;
}): string {
  const { width, theme: th } = input;
  const name = singleLineText(input.name);
  const task = input.task;
  const marker =
    typeof task === "number" && Number.isSafeInteger(task) && task > 0 ? ` #${task}` : "";
  const hints = composeHints(input, "discard", true);
  const hint = hints.find((text) => width - visibleWidth(text) - 2 >= 8) ?? hints.at(-1)!;
  const hintWidth = visibleWidth(hint);
  const room = width - hintWidth - 2;
  const left =
    room >= 8 + visibleWidth(marker) + Math.min(visibleWidth(name), 32)
      ? `${th.fg("dim", "Steer")} ${th.bold(name)}${marker ? th.fg("dim", marker) : ""}`
      : th.fg("dim", clipPlainText(`Steer ${name}${marker}`, Math.max(1, room)));
  const gap = Math.max(hintWidth ? 1 : 0, width - visibleWidth(left) - hintWidth);
  return truncateToWidth(left + " ".repeat(gap) + hint, width);
}

/** Pure bottom-edge layout. Confirmation lifetime and painted hit geometry stay with the pane.
 *
 * The edge is the pane's navigation and action bar in one row: agent tabs at
 * the left, and at the right the jump back to the tail (`↓ N more`), then the
 * optional `. more` actions menu, `message` and `stop`, Stop always
 * outermost. An armed Stop confirmation hides the menu and the message, so
 * only the final row changes. Counters, the scroll
 * position, following and the static key legend are not repeated here: the
 * tabs, the scrollbar and the close control already say them. Docked, with no
 * close control, an `Esc` hint precedes the actions.
 *
 * Under width pressure the parts yield in a fixed order: peer tabs fold into
 * `+N` first, then the `‹ ›` arrows, then the tail cue (framed, where the
 * scrollbar also shows position) or `message` (docked, where the cue is
 * the only position left), and finally the other of those two. The selected
 * tab and an available Stop/confirmation never yield. Every hit range is in
 * pane columns, including the frame's `╰─ ` offset.
 */
export function renderDetailFooter(input: {
  width: number;
  entries: readonly { agent_id: string; input: DetailInput }[];
  selected: string;
  /** Body rows below the viewport; a positive count offers the jump to the tail. */
  below: number;
  /** The body below is still growing (a live Run's transcript). */
  live?: boolean;
  view: HearthRunView | undefined;
  available: boolean;
  confirming: boolean;
  /** The shown Run accepts a user message; advertises the M key. */
  messaging?: boolean;
  /** A draft owns the keyboard: M/S/←/→ are text, so only clicks remain. */
  composing?: boolean;
  /** Paint the `. more` actions menu before Message/Stop. An armed Stop
   * confirmation hides it; only the final row changes. */
  menu?: boolean;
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
  const {
    width,
    entries,
    selected,
    below,
    view,
    available,
    confirming,
    messaging,
    composing,
    menu,
    hiddenNotes,
    spinnerFrame,
    theme: th,
    framed,
  } = input;
  const base = framed ? 3 : 0;
  const inlaid = framed && input.borderLabels !== false;
  const stroke = input.edges?.bottom ? "═" : "─";
  const multi = entries.length > 1;
  const offerMessage = !!messaging && !composing && !confirming;
  const entry =
    multi && hiddenNotes && hiddenNotes > 0
      ? entries.find((candidate) => candidate.agent_id === selected)
      : undefined;
  const marked =
    !!entry &&
    getDetailAttentionNotes(entry.input).some(
      (note) =>
        note.severity === "question" || note.severity === "error" || note.severity === "warning",
    );
  // The `!N` cue repeats what the selected tab's own `?`/`!` marker says --
  // but only if that marker is actually painted. A clipped strip can drop
  // it, so the choice below re-runs with the cue forced when it did.
  const cueText = (force: boolean): string =>
    hiddenNotes && hiddenNotes > 0 && (!marked || force) ? `!${hiddenNotes}` : "";
  // Stop is offered only where its whole confirmation fits beside a minimal
  // selected tab, so an armed Stop can never be painted without its warning.
  // The live status needs no room here: the bottom metrics row keeps it.
  const TAB_FLOOR = multi ? 1 + 4 : 0;
  const canStop = available && !!view && visibleWidth(CONFIRM_HINT) + TAB_FLOOR <= width;
  const stopKind = canStop
    ? confirming
      ? ("confirm" as const)
      : composing
        ? ("click" as const)
        : ("stop" as const)
    : undefined;
  const armed = stopKind === "confirm";
  const esc = !framed && !composing && !armed ? "Esc" : "";
  const keyOnly = (key: string, color = "dim"): string => shortcutHint(th, "", key, { color });
  // The confirmation legend keeps its exact wording while the explicit
  // chords use the shared shortcut emphasis.
  const confirmHelp =
    th.fg("dim", "best-effort") +
    th.fg("dim", " · ") +
    keyOnly("Ctrl+S") +
    th.fg("dim", " · ") +
    shortcutHint(th, "cancel", "Esc", { color: "dim" });
  type Piece = { text: string; width: number; kind?: "tail" | "message" | "action" | "menu" };
  const assemble = (tailForm: number, messageForm: number): Piece[] => {
    const groups: Piece[][] = [];
    if (armed) {
      groups.push([
        { text: `${confirmHelp}${th.fg("dim", " · ")}`, width: visibleWidth(CONFIRM_HELP) + 3 },
        {
          // Click-only label beside the explicit Ctrl+S chord: plain S only
          // arms the confirmation, so the label never advertises it.
          text: th.bold(shortcutHint(th, CONFIRM_PLAIN, undefined, { color: "warning" })),
          width: visibleWidth(CONFIRM_PLAIN),
          kind: "action",
        },
      ]);
    } else {
      const tail = below > 0 ? [`↓ ${below} more`, `↓${below}`, ""][tailForm]! : "";
      if (tail)
        groups.push([
          {
            text: th.fg(input.live ? "accent" : "dim", tail),
            width: visibleWidth(tail),
            kind: "tail",
          },
        ]);
      const actions: Piece[] = [];
      // The menu is reserved: the optional peers, message and tail forms yield
      // before it ever does, and it is never clipped to a partial label.
      if (menu)
        actions.push({
          text: shortcutHint(th, "more", ".", { color: "dim" }),
          width: visibleWidth(MENU_PLAIN),
          kind: "menu",
        });
      const message = offerMessage ? ["message", "msg", ""][messageForm]! : "";
      if (message) {
        if (actions.length) actions.push({ text: " ", width: 1 });
        actions.push({
          text: shortcutHint(th, message, "m"),
          width: visibleWidth(message),
          kind: "message",
        });
      }
      if (stopKind) {
        if (actions.length) actions.push({ text: " ", width: 1 });
        actions.push({
          // While composing, S is draft text: the control stays clickable,
          // keyless.
          text:
            stopKind === "click"
              ? shortcutHint(th, STOP_PLAIN, undefined, { color: "dim" })
              : shortcutHint(th, STOP_PLAIN, "s", { color: "dim" }),
          width: visibleWidth(STOP_PLAIN),
          kind: "action",
        });
      }
      // Docked there is no close control: `Esc` precedes the actions, so
      // Stop stays outermost in every form.
      if (esc) groups.push([{ text: keyOnly(esc), width: visibleWidth(esc) }]);
      if (actions.length) groups.push(actions);
    }
    const out: Piece[] = [];
    for (const [index, group] of groups.entries()) {
      if (index)
        out.push(
          inlaid
            ? { text: ` ${th.fg("borderAccent", stroke)} `, width: 3 }
            : { text: "  ", width: 2 },
        );
      out.push(...group);
    }
    return out;
  };
  // [arrows, tail form, message form]; forms count up as they shorten.
  const order: readonly (readonly [boolean, number, number])[] = framed
    ? [
        [true, 0, 0],
        [false, 0, 0],
        [false, 1, 0],
        [false, 2, 0],
        [false, 2, 1],
        [false, 2, 2],
      ]
    : [
        [true, 0, 0],
        [false, 0, 0],
        [false, 0, 1],
        [false, 0, 2],
        [false, 1, 2],
        [false, 2, 2],
      ];
  const sum = (pieces: readonly Piece[]): number =>
    pieces.reduce((total, piece) => total + piece.width, 0);
  const choose = (forceCue: boolean): { right: Piece[]; strip: DetailAgentStrip; cue: string } => {
    const required = cueText(forceCue);
    let chosen: { right: Piece[]; strip: DetailAgentStrip; cue: string } | undefined;
    for (const [index, [arrows, tailForm, messageForm]] of order.entries()) {
      const right = assemble(tailForm, messageForm);
      const rightWidth = sum(right);
      const last = index === order.length - 1;
      // One column separates the halves, and only when both have content. The
      // cue is required: it clips only against the right side.
      const sep = rightWidth ? 1 : 0;
      const cue = required ? clipPlainText(required, Math.max(0, width - rightWidth - sep)) : "";
      const room = multi
        ? width - rightWidth - sep - visibleWidth(cue) - (cue ? 1 : 0)
        : width - rightWidth - (cue ? visibleWidth(cue) + sep : 0);
      // The cue is required: optional parts yield before it ever clips.
      if (!last && cue !== required) continue;
      if (!multi) {
        if (room >= 0 || last) {
          chosen = { right, strip: { text: "", items: [] }, cue };
          break;
        }
        continue;
      }
      const strip = renderDetailAgentStrip({
        entries,
        selected,
        width: Math.max(0, room),
        spinnerFrame,
        theme: th,
        arrows: arrows && !composing && !armed,
        collapse: armed,
      });
      if ((strip.text && !strip.clipped) || last) {
        chosen = { right, strip, cue };
        break;
      }
    }
    // The last rung always accepts, so a choice exists for every width.
    return chosen!;
  };
  let chosen = choose(false);
  // The marker the suppression assumed was clipped away after all: the cue
  // is required, so lay the edge out again with it forced.
  if (marked && !chosen.strip.markerVisible) chosen = choose(true);
  const { right, strip, cue } = chosen;
  const leftText = (cue ? th.fg("warning", cue) + (strip.text ? " " : "") : "") + strip.text;
  const leftWidth = visibleWidth(leftText);
  const stripFrom = base + leftWidth - visibleWidth(strip.text);
  const rightWidth = sum(right);
  const gap = Math.max(leftWidth && rightWidth ? 1 : 0, width - leftWidth - rightWidth);
  // Framed, the gap is border: a padded tab already ends in a space, and with
  // nothing at the left the rule meets the corner itself. With nothing at the
  // right, the frame's own pad and rule finish the edge.
  const lead = leftWidth === 0 || (strip.text && strip.padded) ? 0 : 1;
  const trail = rightWidth ? 1 : 0;
  const filler = !rightWidth
    ? ""
    : inlaid && gap - lead - trail >= 1
      ? " ".repeat(lead) +
        th.fg("borderAccent", stroke.repeat(gap - lead - trail)) +
        " ".repeat(trail)
      : " ".repeat(gap);
  const rightFrom = base + leftWidth + gap;
  let offset = rightFrom;
  let actionRange: DetailFooterAction | undefined;
  let messageRange: DetailFooterMessageAction | undefined;
  let menuRange: { from: number; to: number } | undefined;
  let tailRange: { from: number; to: number } | undefined;
  for (const piece of right) {
    const from = offset;
    offset += piece.width;
    if (piece.kind === "action")
      actionRange = { kind: armed ? "confirm" : "stop", from, to: offset };
    else if (piece.kind === "message") messageRange = { kind: "message", from, to: offset };
    else if (piece.kind === "menu") menuRange = { from, to: offset };
    else if (piece.kind === "tail") tailRange = { from, to: offset };
  }
  return {
    // An edge with nothing on it is plain border, drawn by the frame itself.
    text:
      leftWidth || rightWidth
        ? truncateToWidth(leftText + filler + right.map((piece) => piece.text).join(""), width)
        : "",
    // A padded tab at either end, like an empty side, continues the corner's
    // rule: `╰── +5 ─ ⠋ elm ─`, never a doubled space beside the corner.
    ...(inlaid
      ? {
          flush: {
            start: leftWidth ? !cue && !!strip.padded : rightWidth > 0,
            end: !rightWidth && leftWidth > 0 && !lead,
          },
        }
      : {}),
    tabs: strip.items.map((item) => ({
      agent_id: item.agent_id,
      from: item.from + stripFrom,
      to: item.to + stripFrom,
    })),
    ...(actionRange ? { action: actionRange } : {}),
    ...(messageRange ? { messageAction: messageRange } : {}),
    ...(menuRange ? { menu: menuRange } : {}),
    ...(tailRange ? { tail: tailRange } : {}),
  };
}
