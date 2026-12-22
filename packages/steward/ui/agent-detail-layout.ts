import {
  compositeTuiLine,
  sliceByColumn,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { DetailFooterFrame } from "./agent-detail-controls.ts";
import {
  getDetailAttentionNotes,
  renderDetailAttention,
  renderDetailSummary,
  type DetailAttentionNote,
  type DetailInput,
} from "./agent-detail-fields.ts";
import type { DetailActionsMenu } from "./detail-actions-menu.ts";
import type { Theme } from "./format.ts";
import { panelBottom, panelLabelRows, panelSide, type FrameEdges } from "./panel-frame.ts";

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
      text: "Steer accepted · delivery unconfirmed",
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
  { kind: "agent"; agent_id: string } | { kind: "tail" | "transcript" | "info" | "tools" | "menu" }
);

export function detailChromeHits(
  footer: DetailFooterFrame,
  edge: number,
  contentX: number,
  bodyY: number,
  back: boolean,
): ChromeHit[] {
  const hits: ChromeHit[] = (footer.tabs ?? []).map((tab) => ({ kind: "agent", y: edge, ...tab }));
  if (footer.tail) hits.push({ kind: "tail", y: edge, ...footer.tail });
  if (footer.menu) hits.push({ kind: "menu", y: edge, ...footer.menu });
  if (back)
    hits.push({ kind: "transcript", y: bodyY, from: contentX, to: contentX + visibleWidth(BACK) });
  return hits;
}

/** Only the menu toggle and the popup items remain active over the page. */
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

export interface DetailScroll {
  from: number;
  height: number;
  offset: number;
  total: number;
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
  },
): string[] {
  const { width, title, body, footer, insetFooter, hovered, edges, scroll } = options;
  const left = panelSide(theme, edges, "left");
  const right = panelSide(theme, edges, "right");
  const top = panelLabelRows(theme, width, title, "top", true, hovered, undefined, edges);
  // Reserve the bottom band even when no label fits, so changing the footer
  // cannot shift the viewport or the hit targets of painted controls.
  const bottom =
    footer.text || insetFooter
      ? panelLabelRows(theme, width, footer.text, "bottom", false, false, footer.flush, edges)
      : [panelBottom(theme, width, edges)];
  const columns = width - DETAIL_INSET * 2;
  let thumbStart = 0;
  let thumb = 0;
  if (scroll && scroll.total > scroll.height && scroll.height > 0) {
    thumb = Math.max(1, Math.floor((scroll.height * scroll.height) / scroll.total));
    thumbStart =
      scroll.from +
      Math.round((scroll.offset / (scroll.total - scroll.height)) * (scroll.height - thumb));
  }
  return [
    ...top,
    ...body.map((row, i) => {
      const edge =
        i >= thumbStart && i < thumbStart + thumb ? theme.fg("borderAccent", "┃") : right;
      const line = truncateToWidth(row, columns);
      return left + " " + line + " ".repeat(Math.max(0, columns - visibleWidth(line))) + " " + edge;
    }),
    ...bottom,
  ];
}
