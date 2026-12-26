import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";

/** One trusted, styled display value. Items on the right have precedence. */
export interface FooterTrayItem {
  readonly text: string;
  readonly key?: string;
  /** Adjacent figures may use a space instead of the default ` · `. */
  readonly gap?: " " | " · ";
  /** A complete shorter value to use under width pressure. */
  readonly compact?: string;
}

type Span = { x: number; width: number; key: string | undefined };
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const oneLine = (text: string): string => text.replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, " ");

/** A leading combining mark or trailing prepend character can turn the gap
 * itself into part of an item. Such a label has no independent click span. */
export function independentLabel(text: string): boolean {
  if (!/\P{ASCII}/u.test(text)) return true;
  const plain = stripTerminalSequences(text);
  if (plain.charCodeAt(0) <= 127 && plain.charCodeAt(plain.length - 1) <= 127) return true;
  const padded = ` ${plain} `;
  const segments = graphemes.segment(padded);
  return (
    segments.containing(0)?.segment === " " &&
    segments.containing(padded.length - 1)?.segment === " "
  );
}

/** Lay out a right-aligned tray. Spans are in footer-local terminal cells;
 * neither separators nor the unused area to the left are item hits. */
export function layoutFooterTray(
  width: number,
  items: readonly FooterTrayItem[],
): { text: string; start: number; hits: Span[] } {
  const columns = Math.floor(width);
  if (!Number.isSafeInteger(columns) || columns <= 0) return { text: "", start: 0, hits: [] };
  const cells = items.flatMap((item) => {
    const text = oneLine(item.text);
    if (!text || !independentLabel(text)) return [];
    const size = visibleWidth(text);
    // Always keep a printable separator between independently styled labels.
    const gap = item.gap === " " ? " " : " · ";
    return [{ item, text, size, gap, gapWidth: gap.length }];
  });
  let used = cells.reduce((sum, cell, i) => sum + cell.size + (i ? cell.gapWidth : 0), 0);
  if (used > columns) {
    for (const cell of cells) {
      if (cell.item.compact === undefined) continue;
      const text = oneLine(cell.item.compact);
      const size = visibleWidth(text);
      if (size > 0 && size < cell.size && independentLabel(text)) {
        used -= cell.size - size;
        cell.text = text;
        cell.size = size;
      }
    }
  }
  // Find the largest suffix that fits; never clip a status or numeric value.
  let first = 0;
  while (used > columns && first < cells.length) {
    const cell = cells[first++]!;
    used -= cell.size + (cells[first]?.gapWidth ?? 0);
  }
  const start = columns - used;
  let x = start;
  let text = "";
  const hits: Span[] = [];
  for (let i = first; i < cells.length; i++) {
    const cell = cells.at(i)!;
    if (i > first) {
      text += cell.gap;
      x += cell.gapWidth;
    }
    if (cell.size > 0) hits.push({ x, width: cell.size, key: cell.item.key });
    text += cell.text;
    x += cell.size;
  }
  return { text, start, hits };
}
