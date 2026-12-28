import { visibleControls } from "./tool-argument-text.ts";

/** Untrusted display text, never a row that already contains trusted theme ANSI.
 * Unsupported controls stay explicit. Paragraphs stay readable; bidi controls
 * are escaped without destroying script/emoji joiners. */
export function plainText(text: string): string {
  return text.includes("\x1b") ? scan(text, "metadata").text : normalizeText(text);
}

function normalizeText(stripped: string): string {
  return visibleControls(
    stripped.replace(/\r\n?|[\u0085\u2028\u2029]/g, "\n").replace(/[\t\v\f\p{Zs}]/gu, " "),
  );
}

/** Only OSC accepts BEL in a preview: treating it as ST in APC/DCS/SOS/PM
 * would expose the remaining payload. Pi metadata accepts BEL or ESC \\ only. */
export function stringProtocolEnd(
  text: string,
  start: number,
  mode: "osc" | "st" | "metadata",
): number {
  for (let index = start; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code === 0x1b && text[index + 1] === "\\") return index;
    if (mode !== "metadata" && code === 0x9c) return index;
    if (mode !== "st" && code === 0x07) return index;
  }
  return -1;
}

/** The first final byte ends a CSI, even if it isn't a command we strip.
 * Looking for a supported command farther on can eat whole lines of prose. */
function csiFinal(text: string, index: number): number {
  while (text.charCodeAt(index) >= 0x30 && text.charCodeAt(index) <= 0x3f) index++;
  while (text.charCodeAt(index) >= 0x20 && text.charCodeAt(index) <= 0x2f) index++;
  return index;
}

/** Previews omit even unfinished string protocols. Metadata instead displays
 * unfamiliar controls literally and recognizes Pi's BEL-ended APC markers. */
function scan(text: string, mode: "metadata" | "preview" | "fragment") {
  const preview = mode !== "metadata";
  const more = mode === "fragment";
  let introducers = preview ? "]_PX^" : "]_";
  let out = "",
    pending = "",
    from = 0,
    index = 0;
  while (index < text.length) {
    const code = text.charCodeAt(index);
    const escape = code === 0x1b;
    const next = escape ? text[index + 1] : undefined;
    if (escape && !next && more) {
      pending = "\x1b";
      break;
    }
    if (next === "[") {
      const final = csiFinal(text, index + 2);
      if (final === text.length && more) {
        pending = text.slice(index);
        break;
      }
      if (final < text.length && "mGKHJ".includes(text.charAt(final))) {
        out += text.slice(from, index);
        from = index = final + 1;
      } else index = final;
      continue;
    }
    const stringEscape = next && introducers.includes(next);
    const c1 = preview && (code === 0x90 || code === 0x98 || (code >= 0x9d && code <= 0x9f));
    if (!stringEscape && !c1) {
      index++;
      continue;
    }
    const payload = index + (escape ? 2 : 1);
    const osc = next === "]" || code === 0x9d;
    const end = stringProtocolEnd(text, payload, !preview ? "metadata" : osc ? "osc" : "st");
    if (end < 0) {
      if (preview) {
        // Resume inside the protocol without keeping or rescanning its payload.
        // The two bytes of ST may themselves straddle the next page.
        if (more) pending = text.slice(index, payload) + (text.endsWith("\x1b") ? "\x1b" : "");
        break;
      }
      // No remaining Pi terminator. Keep escaping literal markers without rescanning.
      introducers = "";
      index = payload;
      continue;
    }
    out += text.slice(from, index);
    from = index = end + (text.charCodeAt(end) === 0x1b ? 2 : 1);
  }
  out += text.slice(from, index);
  if (more && out.endsWith("\r")) {
    pending = "\r" + pending;
    out = out.slice(0, -1);
  }
  return { text: normalizeText(out), pending };
}

export function previewText(text: string): string {
  return scan(text, "preview").text;
}

/** Only an unresolved suffix needs the next page. The rest can be wrapped now. */
export function previewFragment(text: string, more: boolean) {
  return scan(text, more ? "fragment" : "preview");
}

/** A raw field on a single-line surface, before measuring or applying styling. */
export const singleLineText = (text: string): string => plainText(text).replace(/\s+/g, " ").trim();

/** Shared by plain-text wrapping and bounded streaming observations. */
export const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
