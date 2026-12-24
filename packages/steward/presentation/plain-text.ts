import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { visibleControls } from "./tool-argument-text.ts";

/** Untrusted display text, never a row that already contains trusted theme ANSI.
 * Strip SDK-recognized protocols first, then neutralize every remaining control
 * introducer (including unsupported/incomplete sequences). Paragraphs stay
 * readable; bidi controls are explicit without destroying script/emoji joiners. */
export function plainText(text: string): string {
  return visibleControls(
    stripTerminalSequences(text)
      .replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n")
      .replace(/[\t\v\f\p{Zs}]/gu, " "),
  );
}

/** Index of the protocol terminator, or -1 for an unfinished payload. BEL ends
 * only OSC: treating it as ST in APC/DCS/SOS/PM would expose the remaining data. */
export function stringProtocolEnd(text: string, start: number, osc: boolean): number {
  for (let index = start; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 0x9c || (code === 0x1b && text[index + 1] === "\\")) return index;
    if (osc && code === 0x07) return index;
  }
  return -1;
}

/** Generation previews must not expose a protocol payload merely because its
 * terminator has not arrived yet. Ordinary metadata keeps plainText's explicit
 * escaping contract; previews conservatively omit complete OR unfinished string
 * protocols, including multiline OSC/APC and their C1 spellings. */
export function previewText(text: string): string {
  let out = "",
    from = 0,
    index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    const escape = code === 0x1b && "]_PX^".includes(text[index + 1] ?? "\0");
    const c1 = code === 0x90 || code === 0x98 || code === 0x9d || code === 0x9e || code === 0x9f;
    if (!escape && !c1) {
      index++;
      continue;
    }
    out += text.slice(from, index);
    const osc = escape ? text[index + 1] === "]" : code === 0x9d;
    const end = stringProtocolEnd(text, index + (escape ? 2 : 1), osc);
    if (end < 0) return plainText(out);
    index = end + (text.charCodeAt(end) === 0x1b ? 2 : 1);
    from = index;
  }
  return plainText(out + text.slice(from));
}

/** A raw field on a single-line surface, before measuring or applying styling. */
export const singleLineText = (text: string): string => plainText(text).replace(/\s+/g, " ").trim();

/** Shared by plain-text wrapping and bounded streaming observations. */
export const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
