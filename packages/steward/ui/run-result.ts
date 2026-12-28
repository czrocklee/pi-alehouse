import type { HearthReader, HearthRunView } from "../../hearth/index.ts";
import { questionFacts, runPresentation, sameRun } from "./run-presentation.ts";
import {
  clipPlainText,
  previewFragment,
  previewText,
  singleLineText,
  wrapPlainText,
} from "./text.ts";

type Page = ReturnType<HearthReader["getResult"]>;

export interface ScrollPosition {
  offset: number;
  /** Source offset of the last painted top row while a resize is pending. */
  anchor?: number;
  moves: number[];
}

/** Paging says nothing about retention loss. A long failure reason must not
 * push the next-page cue or a retention warning off the edge. */
function resultNote(view: HearthRunView, page: Page, width: number) {
  if (page.snapshot.phase !== "settled") return "Live preview · not final";
  const ref = page.result_ref ?? view.result_ref;
  const lost = ref ? ref.chars < ref.total_chars : page.retained_chars < page.total_chars;
  const uncertain = ref?.truncated ?? (!page.next_cursor && page.truncated);
  const more = !!page.next_cursor;
  if (!more && !lost && !uncertain && view.status !== "failed") return;

  const state = runPresentation(view.status, 0, false, questionFacts(view));
  const glyph = view.status === "completed" ? "" : state.glyph;
  const status = glyph && `${glyph} ${state.label}`;
  const warning = lost ? "! Truncated" : uncertain ? "! Result may be incomplete" : "";
  const cue = more ? "More result text below" : lost && "the rest was not kept";
  let note = [status, warning, cue].filter(Boolean).join(" · ");
  if (note.length > width) {
    const cut = lost ? warning : uncertain ? "! Incomplete?" : "";
    const brief = lost ? "! cut" : uncertain ? "! cut?" : "";
    const compact = (label: string, alert: string, next: string) =>
      [label, alert, more && next].filter(Boolean).join(" ");
    note =
      [
        compact(status, cut, "↓ More"),
        compact(glyph, cut, "↓ More"),
        compact(status, brief, "↓"),
        compact(glyph, brief, "↓"),
      ].find((text) => text.length <= width) ??
      compact(glyph, lost ? "!cut" : uncertain ? "!?" : "", "↓");
  }
  const errorRoom = width - note.length - 3;
  if (view.status !== "failed" || errorRoom < 2) return note;
  const error = clipPlainText(singleLineText(view.outcome?.error ?? ""), errorRoom);
  return error ? `${note} · ${error}` : note;
}

/** Only the open Run owns a page cache. Keep sanitized chunks for reflow,
 * rewrapping only the last unsettled rows as more text arrives. */
export class RunResultReader {
  private page?: Page;
  private readonly chunks: string[] = [];
  private width = 0;
  private height = 0;
  private readonly lines: string[] = [];
  private readonly starts: number[] = [];
  private stable = 0;
  private stableUnits = 0;
  private tail = "";
  private pending = "";
  private reading = false;

  private layout(width: number, text: string, append: boolean) {
    if (!append) {
      this.chunks.length = 0;
      this.stable = this.stableUnits = 0;
      this.tail = "";
    }
    this.chunks.push(text);
    this.width = width;
    const source = this.tail + text;
    const base = this.stableUnits;
    this.lines.length = this.starts.length = this.stable;
    const rows = wrapPlainText(source, width, {
      start: (row, offset) => {
        this.starts[this.lines.length + row] = base + offset;
      },
      stable: (count, offset) => {
        this.stable = this.lines.length + count;
        this.stableUnits = base + offset;
      },
    });
    this.tail = source.slice(this.stableUnits - base);
    for (const row of rows) this.lines.push(row);
  }

  private reflow(width: number, height: number, scroll: ScrollPosition) {
    if (this.width === width && this.height === height) return;
    // A nested paint can discard this frame but keep its layout. Only the last
    // painted viewport can anchor a retry or tell us the reader was at the end.
    if (scroll.anchor === undefined) {
      const atEnd =
        scroll.offset > 0 &&
        scroll.offset + this.height === this.lines.length &&
        this.page?.snapshot.phase === "settled" &&
        !this.page.next_cursor;
      if (atEnd) scroll.offset = Infinity;
      else scroll.anchor = this.starts[scroll.offset];
    }
    this.height = height;
    if (this.width === width || !this.page) return;

    // Translate the row before getResult can trigger another paint.
    const { anchor } = scroll;
    this.layout(width, this.chunks.join(""), false);
    if (anchor !== undefined)
      scroll.offset = Math.max(
        0,
        this.starts.findLastIndex((offset) => offset <= anchor),
      );
  }

  read(
    reader: Pick<HearthReader, "getResult">,
    view: HearthRunView,
    width: number,
    scroll: ScrollPosition,
    {
      height = 0,
      stillReading = () => true,
    }: { height?: number; stillReading?: () => boolean } = {},
  ) {
    // The host can repaint synchronously during getResult. Only the outer read
    // advances the cursor and commits the corresponding text.
    if (this.reading || (this.page && !sameRun(view, this.page.snapshot))) return;
    this.reading = true;
    try {
      this.reflow(width, height, scroll);
      // A reversal may follow a move past the end. Read far enough to tell
      // where that move stops, not just where the last key would land.
      let row = scroll.offset,
        furthest = row;
      for (const delta of scroll.moves) {
        row = Math.max(0, row + delta);
        furthest = Math.max(furthest, row);
      }
      while (
        this.page?.snapshot.phase !== "settled" ||
        (this.page.next_cursor && this.lines.length <= furthest + height)
      ) {
        const cursor = this.page?.next_cursor;
        const page = reader.getResult(view.run_id, { cursor, limit: 16_384 });
        // End can span many pages. The host may have left this result during the read.
        if (!stillReading()) return;
        if (
          !sameRun(view, page.snapshot) ||
          (cursor && (!page.text || page.next_cursor === cursor))
        )
          throw new Error("Invalid result page");
        const fragment = previewFragment(
          (cursor ? this.pending : "") + page.text,
          !!page.next_cursor,
        );
        this.pending = fragment.pending;
        this.layout(width, fragment.text, !!cursor);
        this.page = page;
        if (page.next_cursor) continue;
        if (!this.lines.some((line) => line.trim())) {
          const { phase, outcome } = page.snapshot;
          const empty = phase === "settled" ? "No result text." : "No result text yet.";
          const question = previewText(outcome?.question ?? "");
          this.layout(width, question ? `${empty}\nAsked: ${question}` : empty, false);
        }
        break;
      }
    } catch {
      if (!stillReading()) return;
      return {
        lines: this.page?.snapshot.phase === "settled" ? this.lines : [],
        note: "! Result unavailable",
      };
    } finally {
      this.reading = false;
    }
    return { lines: this.lines, note: resultNote(view, this.page, width) };
  }
}
