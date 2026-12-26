import {
  compositeTuiLine,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import {
  panelChrome,
  scrollThumb,
  type FrameEdges,
  type PanelScroll,
} from "../../joinery/controls.ts";
import type { DetailFooterFrame, EscapeLayer } from "./agent-detail-controls.ts";
import {
  getDetailAttentionNotes,
  renderDetailAttention,
  renderDetailSummary,
  type DetailAttentionNote,
  type DetailInput,
} from "./agent-detail-fields.ts";
import type { DetailActionsMenu } from "./detail-actions-menu.ts";
import type { Theme } from "./format.ts";

export const MIN_VIEWPORT = 3;
/** One side cell and one gutter cell on each side of a framed pane. */
export const DETAIL_INSET = 2;
const COMPOSE_ROWS = 2;
const BACK = "← Transcript";

/** The pane needs only these counts, not the rendered rows, for subsequent scrolls. */
export interface DetailBands {
  readonly fixedHeight: number;
  readonly bodyFloor: number;
  readonly composeRows?: number;
}

/** The admission notice temporarily replaces the Owner's user_steered note. */
function attentionNotes(input: DetailInput, recentSteer: boolean): readonly DetailAttentionNote[] {
  const notes = getDetailAttentionNotes(input);
  if (!recentSteer) return notes;
  return [
    ...notes.filter((note) => note.key !== "user-steer"),
    {
      key: "recent-steer",
      priority: 12,
      glyph: "✓",
      color: "dim",
      severity: "info",
      text: "Steer accepted, delivery unconfirmed",
    },
  ];
}

/** Fit the pinned rows independently of transcript length. Reserve a status row
 * even in tiny panes, and three dashboard rows before admitting a composer tray. */
export function layoutDetailDock(
  input: DetailInput,
  theme: Theme,
  options: {
    width: number;
    bodyRows: number;
    info: boolean;
    recentSteer: boolean;
    allowTray: boolean;
    spinnerFrame: number;
  },
) {
  const { width, bodyRows, info, recentSteer, allowTray, spinnerFrame } = options;
  const notes = attentionNotes(input, recentSteer);
  const trayRows = allowTray && bodyRows >= MIN_VIEWPORT + COMPOSE_ROWS + 3 ? COMPOSE_ROWS : 0;
  const bodyFloor = Math.min(MIN_VIEWPORT, Math.max(0, bodyRows - 1)) + trayRows;
  const capacity = Math.max(1, bodyRows - bodyFloor);
  const back =
    info && capacity >= 3 && width >= visibleWidth(BACK) ? [theme.fg("accent", BACK)] : [];
  const available = capacity - back.length;
  const ruleRows = available > 1 ? 1 : 0;
  const noticeRows = Math.min(2, Math.max(0, available - 1 - ruleRows), notes.length);
  const notices = renderDetailAttention(input, theme, width, { maxRows: noticeRows, notes, info });
  const summary = renderDetailSummary(input, theme, width, { spinnerFrame });
  const fixed = [
    ...notices,
    ...(ruleRows ? [theme.fg("borderMuted", "─".repeat(width))] : []),
    ...summary,
  ];
  return {
    back,
    fixed,
    /** The rule among the fixed rows, which a frame joins to its sides. */
    ruleAt: ruleRows ? notices.length : undefined,
    bands: { fixedHeight: back.length + fixed.length, bodyFloor },
    trayRows,
    // Partial overflow belongs on Info. The footer warns only if no note fits.
    overflowNotes: notes.length - noticeRows,
    hiddenNotes: noticeRows === 0 ? notes.length : 0,
  };
}

/** Explicit sizes fill the frame; automatic height follows content. Rendering
 * and scrolling share this calculation. Below the three-row body minimum,
 * the pane can show the title, status and footer without enabling Run actions. */
export function detailBounds(
  total: number,
  bodyRows: number,
  explicit: boolean,
  bands?: DetailBands,
) {
  const { fixedHeight = 0, bodyFloor = MIN_VIEWPORT, composeRows = 0 } = bands ?? {};
  const available = Math.max(0, bodyRows - fixedHeight);
  const bodyHeight = Math.max(bodyFloor, explicit ? available : Math.min(total, available));
  const viewportHeight = bodyHeight - composeRows;
  return {
    viewportHeight,
    maxScroll: Math.max(0, total - viewportHeight),
    fits: bodyRows >= MIN_VIEWPORT && bodyHeight + fixedHeight <= bodyRows,
  };
}

/** A clickable range in pane cells. Run identity and input eligibility stay in the pane. */
export type ChromeHit = { y: number; from: number; to: number } & (
  | { kind: "agent"; agent_id: string }
  | { kind: "tail" | "transcript" | "info" | "tools" | "menu" | "send" }
  /** `layer` is what its label promised to leave. */
  | { kind: "escape"; layer: EscapeLayer }
);

export function detailChromeHits(
  footer: DetailFooterFrame,
  edge: number,
  contentX: number,
  bodyY: number,
  back: boolean,
  layer: EscapeLayer,
): ChromeHit[] {
  const hits: ChromeHit[] = (footer.tabs ?? []).map((tab) => ({ kind: "agent", y: edge, ...tab }));
  if (footer.tail) hits.push({ kind: "tail", y: edge, ...footer.tail });
  if (footer.menu) hits.push({ kind: "menu", y: edge, ...footer.menu });
  hits.push(...draftHits(footer, edge, layer));
  if (back)
    hits.push({ kind: "transcript", y: bodyY, from: contentX, to: contentX + visibleWidth(BACK) });
  return hits;
}

/** `Enter send` and Esc, on the edge or beside the draft's heading. */
export function draftHits(
  { send, escape }: Pick<DetailFooterFrame, "send" | "escape">,
  y: number,
  layer: EscapeLayer,
): ChromeHit[] {
  return [
    ...(send ? [{ kind: "send" as const, y, ...send }] : []),
    ...(escape ? [{ kind: "escape" as const, y, layer, ...escape }] : []),
  ];
}

/** Mask page hits so a click outside the menu dismisses it without acting underneath. */
export function overlayDetailMenu(
  window: readonly string[],
  menu: DetailActionsMenu,
  hits: readonly ChromeHit[],
  width: number,
  x: number,
  y: number,
) {
  const offset = window.length - menu.rows.length;
  const rows = window.slice();
  for (const [index, row] of menu.rows.entries()) {
    // The SDK compositor closes SGR and OSC 8 at both segment boundaries.
    rows[offset + index] = compositeTuiLine(
      window[offset + index] ?? "",
      sliceByColumn(row, menu.from, width - menu.from, true),
      menu.from,
      width - menu.from,
      width,
    );
  }
  const chrome = hits.filter((hit) => hit.kind === "menu");
  for (const item of menu.items) {
    chrome.push({ kind: item.kind, y: y + offset + item.y, from: x + item.from, to: x + item.to });
  }
  return { rows, chrome };
}

export interface DetailScroll extends PanelScroll {
  /** The body row the reading area starts at. */
  from: number;
}

/** Framed panes have a one-cell gutter on each side of the reading area. */
export function renderDetailFrame(
  theme: Theme,
  options: {
    width: number;
    title: string;
    body: readonly string[];
    footer: Pick<DetailFooterFrame, "text" | "flush">;
    insetFooter: boolean;
    hovered: boolean;
    edges?: FrameEdges;
    scroll?: DetailScroll;
    /** The body row to draw as a divider joined to both sides. */
    divider?: number;
  },
): string[] {
  const { width, title, body, footer, insetFooter, hovered, edges, scroll, divider } = options;
  const left = panelChrome.side(theme, edges);
  const right = panelChrome.side(theme, edges, "right");
  const top = panelChrome.labelRows(theme, width, title, "top", {
    closable: true,
    closeHovered: hovered,
    edges,
  });
  // Reserve the bottom band even when no label fits, so changing the footer
  // cannot shift the viewport or the hit targets of painted controls.
  const bottom =
    footer.text || insetFooter
      ? panelChrome.labelRows(theme, width, footer.text, "bottom", { flush: footer.flush, edges })
      : [panelChrome.rule(theme, width, "bottom", { edges })];
  const columns = width - DETAIL_INSET * 2;
  const thumb = scroll ? scrollThumb(theme, scroll) : undefined;
  return [
    ...top,
    ...body.map((row, i) => {
      if (i === divider) return panelChrome.rule(theme, width, "divider", { edges });
      const edge = thumb?.(i - scroll!.from) ?? right;
      const line = truncateToWidth(row, columns, "…");
      return left + " " + line + " ".repeat(Math.max(0, columns - visibleWidth(line))) + " " + edge;
    }),
    ...bottom,
  ];
}
