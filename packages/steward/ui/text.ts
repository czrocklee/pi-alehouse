import {
  sliceByColumn,
  stripTerminalSequences,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { graphemes, plainText } from "../presentation/plain-text.ts";

// Keep existing UI imports stable; observations use the presentation leaf directly.
export {
  graphemes,
  plainText,
  previewFragment,
  previewText,
  singleLineText,
} from "../presentation/plain-text.ts";

/** Clip already-sanitized plain text before styling. Pi's truncator can emit
 * resets even for plain input; do not let them reset the ellipsis's own color. */
export const clipPlainText = (text: string, columns: number): string =>
  stripTerminalSequences(truncateToWidth(text, columns, "…"));

// Prefer a prefix, then both ends, then a distinguishing fragment of the name.
export function clipName<Row extends { name: string }>(
  text: string,
  width: number,
  rows: readonly Row[],
  nameWidth: (row: Row) => number = () => width,
): string {
  const length = visibleWidth(text);
  if (length <= width) return text;
  const prefix = clipPlainText(text, width);
  if (width < 3) return prefix;
  const unique = (head: string, tail: string) => {
    const stem = head.slice(0, -1);
    // A complete name can only look like a clipped one if it contains a literal ellipsis.
    return !rows.some(
      (row) =>
        row.name !== text &&
        row.name.startsWith(stem) &&
        row.name.endsWith(tail) &&
        (row.name.includes("…") || visibleWidth(row.name) > nameWidth(row)),
    );
  };
  if (unique(prefix, "")) return prefix;
  // A longer tail can lose a distinguishing prefix. Keep the last unique
  // split if a balanced one would collide with another group of names.
  let label = prefix;
  for (let size = 1; size < width; size++) {
    const tail = sliceByColumn(text, length - size, size, true);
    const head = clipPlainText(text, width - visibleWidth(tail));
    if (!unique(head, tail)) continue;
    label = head + tail;
    if (size >= Math.floor(width / 2)) break;
  }
  if (label !== prefix) return label;
  // Both ends can match, as in integration-a-validation and integration-b-validation.
  for (const { index } of graphemes.segment(text)) {
    if (!index) continue;
    const middle = clipPlainText(text.slice(index), width - 1);
    if (!middle.endsWith("…")) break;
    const part = middle.slice(0, -1);
    if (!rows.some(({ name }) => name !== text && name.includes(part))) return `…${middle}`;
  }
  return prefix;
}

type WrapBoundary = (rows: number, offset: number) => void;
interface WrapTracking {
  /** Offset of each row in the sanitized text, including skipped separators. */
  start: WrapBoundary;
  /** Only settled rows can be kept when the last grapheme grows. */
  stable: WrapBoundary;
}

/** Wrap plain paragraphs without splitting emoji, combining marks or joiners.
 * Keep spaces that fit, but consume the whole separator run at a soft wrap.
 * Sum grapheme (not code-point) widths, verifying whole rows at boundaries.
 * If concatenation ever changes the SDK's width semantics, use the exact
 * whole-candidate path for that paragraph. Overwide clusters become ellipses. */
export function wrapPlainText(text: string, columns: number, tracking?: WrapTracking): string[] {
  if (!(columns >= 1)) return [];
  const width = Math.floor(columns);
  const clean = plainText(text);
  const paragraphs = clean.split("\n");
  if (width === Infinity) return paragraphs;
  let count = 0,
    origin = 0;
  return paragraphs.flatMap((paragraph, index) => {
    const mark =
      tracking && index === paragraphs.length - 1
        ? (rows: number, offset: number) => tracking.stable(count + rows, origin + offset)
        : undefined;
    const start = tracking
      ? (row: number, offset: number) => tracking.start(count + row, origin + offset)
      : undefined;
    const rows = /[^ -~]/.test(paragraph)
      ? wrapParagraph(paragraph, width, mark, start)
      : wrapAscii(paragraph, width, mark, start);
    origin += paragraph.length + 1;
    count += rows.length;
    return rows;
  });
}

// After sanitization, every printable ASCII code unit is exactly one cell and
// its own grapheme. Work a row at a time without segmenting or measuring it.
function wrapAscii(
  paragraph: string,
  width: number,
  mark?: WrapBoundary,
  locate?: WrapBoundary,
): string[] {
  mark?.(0, 0);
  const rows: string[] = [];
  let start = 0;
  while (paragraph.length - start > width) {
    const line = paragraph.slice(start, start + width);
    // An overflowing separator after text belongs to this break, not to the
    // next row. Indentation alone is not a word boundary.
    const space = paragraph[start + width] === " " ? width : line.lastIndexOf(" ");
    const head = space > 0 ? line.slice(0, space).trimEnd() : "";
    const split = space === width || !!head;
    const row = split ? head : line.trimEnd();
    if (row) {
      locate?.(rows.length, start);
      rows.push(row);
    }
    start += split ? space + 1 : width;
    if (space === width && head) while (paragraph[start] === " ") start++;
    if (start < paragraph.length - 1) mark?.(rows.length, start);
  }
  if (start < paragraph.length || !rows.length) {
    locate?.(rows.length, start);
    rows.push(paragraph.slice(start));
  }
  return rows;
}

function wrapParagraph(
  paragraph: string,
  width: number,
  mark?: WrapBoundary,
  locate?: WrapBoundary,
  wholeCandidate = false,
): string[] {
  const out: string[] = [],
    widths = new Map<string, number>();
  const measure = (cluster: string): number => {
    let value = widths.get(cluster);
    if (value === undefined) {
      value = visibleWidth(cluster);
      widths.set(cluster, value);
    }
    return value;
  };
  const sum = (parts: string[]): number => parts.reduce((total, part) => total + measure(part), 0);
  // After ANSI removal, the next page can complete a trailing high surrogate
  // into a mark that changes the preceding grapheme's width.
  const last = paragraph.charCodeAt(paragraph.length - 1);
  const stableEnd = last >= 0xd800 && last <= 0xdbff ? paragraph.length - 1 : paragraph.length;
  mark?.(0, 0);
  let line: string[] = [],
    lineStart = 0,
    afterSpace = 0,
    lineWidth = 0,
    mismatch = false,
    skipSpaces = false;
  const emit = (parts: string[], trim = true): boolean => {
    let end = parts.length;
    while (trim && end && parts[end - 1] === " ") end--;
    const kept = parts.slice(0, end),
      row = kept.join("");
    if (!wholeCandidate && visibleWidth(row) !== sum(kept)) mismatch = true;
    if (!row && trim) return false;
    locate?.(out.length, lineStart);
    out.push(row);
    return true;
  };
  for (const { segment, index } of graphemes.segment(paragraph)) {
    if (skipSpaces) {
      if (segment === " ") continue;
      skipSpaces = false;
      if (index + segment.length < stableEnd) mark?.(out.length, index);
    }
    const cluster = measure(segment) > width ? "…" : segment,
      clusterWidth = measure(cluster);
    // Keep rewrapping from the last checkpoint before a replacement.
    if (cluster !== segment) mark = undefined;
    let separator = false;
    while (
      (wholeCandidate ? visibleWidth(line.join("") + cluster) : lineWidth + clusterWidth) > width
    ) {
      // Check concatenation only at a boundary, not for every growing prefix.
      if (!wholeCandidate && visibleWidth(line.join("") + cluster) !== lineWidth + clusterWidth)
        return wrapParagraph(paragraph, width, mark, locate, true);
      if (cluster === " ") {
        // Only a row with content can end at a separator run, not indentation.
        skipSpaces = emit(line);
        line = [];
        lineWidth = 0;
        separator = true;
        break;
      }
      // A marked space belongs to its grapheme, never to the word-break path.
      const space = line.findLastIndex((part) => part === " "),
        head = line.slice(0, space);
      if (space > 0 && head.some((part) => part !== " ")) {
        emit(head);
        line = line.slice(space + 1);
        lineStart = afterSpace;
        lineWidth = sum(line);
      } else {
        emit(line);
        line = [];
        lineStart = index;
        lineWidth = 0;
      }
      if (mark && index + segment.length < stableEnd) mark(out.length, lineStart);
    }
    if (!separator) {
      if (!line.length) lineStart = index;
      // A carried word can contain ellipses shorter than the source graphemes.
      if (segment === " ") afterSpace = index + 1;
      line.push(cluster);
      lineWidth += clusterWidth;
    }
  }
  if (line.length || !out.length) emit(line, false);
  return mismatch ? wrapParagraph(paragraph, width, mark, locate, true) : out;
}
