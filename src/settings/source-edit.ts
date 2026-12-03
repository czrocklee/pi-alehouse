import { isDeepStrictEqual } from "node:util";
import {
  isMap,
  isScalar,
  isSeq,
  stringify,
  type ParsedNode,
  type Pair,
  type Scalar,
  type YAMLMap,
} from "yaml";
import { parseSettingsYaml, type Scope } from "./document.ts";

type MapNode = YAMLMap.Parsed<Scalar.Parsed, ParsedNode | null>;
type Entry = Pair<Scalar.Parsed, ParsedNode | null>;
type Patch = { start: number; end: number; insert: string };

/** The edit would change more of the file than the value it saves. */
export class SettingsLayoutError extends Error {
  constructor() {
    super("cannot change this value and keep the file's layout and comments");
  }
}

function refuse(): never {
  throw new SettingsLayoutError();
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// The decoder has already proved that every key is a unique string scalar.
function mapping(node: ParsedNode | null): MapNode {
  if (!isMap(node)) refuse();
  return node as MapNode;
}
function singleLine(text: string) {
  if (/[\r\n]/.test(text)) refuse();
}
function simpleScalar(text: string, node: Scalar.Parsed) {
  const [a, b] = node.range;
  if (a === b || !["PLAIN", "QUOTE_SINGLE", "QUOTE_DOUBLE"].includes(node.type ?? "")) refuse();
  singleLine(text.slice(a, b));
}

/** A new scalar as YAML: plain when the YAML 1.2 emitter keeps it plain (and,
 * inside braces, it holds no flow indicator), otherwise double-quoted. */
function scalar(value: unknown, flow: boolean): string {
  if (typeof value === "string") {
    if ((!flow || !/[[\]{},]/u.test(value)) && stringify(value, { lineWidth: 0 }) === `${value}\n`)
      return value;
  } else if (typeof value !== "boolean" && typeof value !== "number" && value !== null) refuse();
  return JSON.stringify(value);
}

/** A mapping on one line, as the settings examples write a slot: `{ model: a/b, effort: low }`. */
function inline(value: unknown): string {
  if (!record(value)) return scalar(value, true);
  const entries = Object.entries(value);
  if (!entries.length) return "{}";
  return `{ ${entries.map(([key, child]) => `${scalar(key, true)}: ${inline(child)}`).join(", ")} }`;
}

/** A new key and its value as block YAML lines, indented from column 0. A
 * mapping of scalars two or more levels down stays on one line. */
function block(key: string, value: unknown, unit: number, depth = 0): string[] {
  const head = `${scalar(key, false)}:`;
  if (!record(value)) return [`${head} ${scalar(value, false)}`];
  const entries = Object.entries(value);
  if (!entries.length || (depth >= 2 && entries.every(([, child]) => !record(child))))
    return [`${head} ${inline(value)}`];
  return [
    head,
    ...entries.flatMap(([child, nested]) =>
      block(child, nested, unit, depth + 1).map((line) => " ".repeat(unit) + line),
    ),
  ];
}

// A whole-definition edit can touch several leaves. Never regenerate an
// existing mapping: retain even numeric spellings, key order and delimiters.
function replace(
  text: string,
  parent: MapNode,
  pair: Entry,
  old: unknown,
  value: unknown,
  patches: Patch[],
  unit: number,
) {
  if (isDeepStrictEqual(old, value)) return;
  const node = pair.value;
  if (isMap(node) && record(old) && record(value)) {
    const map = mapping(node);
    // For a validated definition only the optional effort in each slot can
    // be added. Visit existing values in source order and never drop a key.
    for (const child of map.items) {
      const k = child.key.value as string;
      if (!Object.hasOwn(value, k)) refuse();
      replace(text, map, child, old[k], value[k], patches, unit);
    }
    for (const k of Object.keys(value)) {
      if (Object.hasOwn(old, k)) continue;
      if (k !== "effort") refuse();
      patches.push(insert(text, map, k, value[k], unit));
    }
    return;
  }
  if (!isScalar(node) || (typeof value === "object" && value !== null)) refuse();
  if (node.range[0] === node.range[1] && node.value === null) {
    // `key: # note` has no value token. Insert after its literal colon,
    // leaving the existing separator before the comment (or delimiter).
    const gap = text.slice(pair.key.range[1], node.range[0]);
    if (!/^[ \t]*:[ \t]*$/u.test(gap)) refuse();
    const at = pair.key.range[1] + gap.indexOf(":") + 1;
    patches.push({ start: at, end: at, insert: ` ${scalar(value, parent.flow ?? false)}` });
    return;
  }
  simpleScalar(text, node);
  let replacement = scalar(value, parent.flow ?? false);
  if (typeof value === "string" && node.type === "QUOTE_SINGLE") {
    singleLine(value);
    replacement = `'${value.replaceAll("'", "''")}'`;
  } else if (typeof value === "string" && node.type === "QUOTE_DOUBLE")
    replacement = JSON.stringify(value);
  patches.push({ start: node.range[0], end: node.range[1], insert: replacement });
}

// Block collection ranges may include trailing comments, spaces or newlines. Locate
// the last concrete token instead of treating range[1] as an insertion site.
function contentEnd(text: string, node: ParsedNode | null): number {
  if (!node) refuse();
  if (isScalar(node)) simpleScalar(text, node);
  else if (isMap(node) && !node.flow)
    return contentEnd(text, mapping(node).items.at(-1)?.value ?? null);
  else if (isSeq<ParsedNode | null>(node) && !node.flow)
    return contentEnd(text, node.items.at(-1) ?? null);
  else if (!(isMap(node) || isSeq(node))) refuse();
  return node.range[1];
}

function blockSite(text: string, pair: Entry) {
  const start = pair.key.range[0];
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const indent = text.slice(lineStart, start).replace(/^\uFEFF/u, "");
  if (!/^ *$/u.test(indent)) refuse();
  simpleScalar(text, pair.key);
  const end = contentEnd(text, pair.value);
  const lf = text.indexOf("\n", end);
  const after = lf < 0 ? text.length : lf + 1;
  const lineEnd = lf < 0 ? after : lf - Number(text[lf - 1] === "\r");
  const suffix = text.slice(end, lineEnd);
  if (!/^[ \t]*(?:#[^\r\n]*)?$/u.test(suffix)) refuse();
  return { lineStart, indent, lineEnd, after };
}

/** A new pair after the mapping's last one, at its indentation. A comment that
 * follows at that indentation or deeper may belong to the mapping, so only one
 * that is less indented (the next section's) may stay after the new pair. */
function insert(text: string, map: MapNode, key: string, value: unknown, unit: number): Patch {
  if (map.flow) return flowInsert(text, map, `${scalar(key, true)}: ${inline(value)}`);
  const last = map.items.at(-1);
  if (!last) refuse();
  const { lineStart, indent, lineEnd, after } = blockSite(text, last);
  const next = /^(?:[ \t]*\r?\n)*([ \t]*)#/u.exec(text.slice(after));
  if (next && next[1]!.length >= indent.length) refuse();
  // Insert before the old line ending, including at unterminated EOF.
  const eol = text.slice(lineEnd, after) || (text[lineStart - 2] === "\r" ? "\r\n" : "\n");
  const lines = block(key, value, unit).map((line) => eol + indent + line);
  return { start: lineEnd, end: lineEnd, insert: lines.join("") };
}

// Structural flow edits are limited to one-line braced maps with normal
// separators. A trailing comma belongs to the map, not the previous item.
function flowBounds(text: string, map: MapNode) {
  const [open, end] = map.range;
  const close = end - 1;
  singleLine(text.slice(open, end));
  if (text[open] !== "{" || text[close] !== "}") refuse();
  return { open, close };
}

function flowInsert(text: string, map: MapNode, field: string): Patch {
  const { open, close } = flowBounds(text, map);
  const last = map.items.at(-1);
  if (!last) {
    if (!/^[ \t]*$/u.test(text.slice(open + 1, close))) refuse();
    return { start: open + 1, end: close, insert: ` ${field} ` };
  }
  const tail = contentEnd(text, last.value);
  if (!/^[ \t]*,?[ \t]*$/u.test(text.slice(tail, close))) refuse();
  return { start: tail, end: tail, insert: `, ${field}` };
}

/** The file's indentation step: its first indented line, else two spaces. */
function indentUnit(text: string): number {
  return /^( +)\S/mu.exec(text)?.[1]!.length ?? 2;
}

/** Set one value in settings YAML text and change nothing else: comments,
 * quoting, flow or block style and key order stay as written. A new key goes
 * after its mapping's last one. Throws SettingsLayoutError when that cannot
 * be done exactly; the caller validates what the value means. */
export function editSettingsSource(
  text: string,
  scope: Scope,
  path: readonly string[],
  value: unknown,
): string {
  if (!path.length || value === undefined) refuse();
  const { doc } = parseSettingsYaml(text, scope);
  let map = mapping(doc.contents);
  const expected: unknown = doc.toJS({ maxAliasCount: 0 });
  if (!record(expected)) refuse();
  const unit = indentUnit(text);
  let parent = expected;
  const patches: Patch[] = [];
  for (const [i, k] of path.entries()) {
    const pair = map.items.find(({ key }) => key.value === k);
    if (!pair) {
      let nested = value;
      for (let j = path.length - 1; j > i; j--) nested = { [path[j]!]: nested };
      patches.push(insert(text, map, k, nested, unit));
      Object.defineProperty(parent, k, {
        value: nested,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      break;
    }
    if (i === path.length - 1) {
      replace(text, map, pair, parent[k], value, patches, unit);
      parent[k] = value;
      break;
    }
    map = mapping(pair.value);
    const child = parent[k];
    if (!record(child)) refuse();
    parent = child;
  }
  if (!patches.length) return text;
  // replace() visits in original source order. Assemble once (linear copying).
  const chunks: string[] = [];
  let at = 0;
  for (const { start, end, insert: piece } of patches) {
    if (start < at || end < start || end > text.length) refuse();
    chunks.push(text.slice(at, start), piece);
    at = end;
  }
  chunks.push(text.slice(at));
  const result = chunks.join("");
  if (!isDeepStrictEqual(parseSettingsYaml(result, scope).doc.toJS({ maxAliasCount: 0 }), expected))
    refuse();
  return result;
}
