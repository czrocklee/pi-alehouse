import {
  Composer,
  CST,
  isMap,
  isScalar,
  isSeq,
  Lexer,
  Parser,
  type Document,
  type ParsedNode,
} from "yaml";
import { FORBIDDEN_KEYS } from "./fields.ts";

/** `packaged`: defaults that ship inside a product, never a user's file. */
export type Scope = "user" | "workspace" | "packaged";

export type SettingsEnvelope = {
  readonly version: 1;
  readonly delegation?: unknown;
  readonly ui?: unknown;
};

const MAX_BYTES = 1024 * 1024;
// Cap parser work and CST allocation even within the byte limit. Count all
// lexemes, including trivia and the lexer's internal markers.
const MAX_LEXEMES = 65_536;
const MAX_DEPTH = 32;
const MAX_PARSER_STACK = MAX_DEPTH + 2; // A document frame and a leaf frame.
const MAX_ITEMS = 1024;
const MAX_FOLDED_INDENT = 128;
const EXCESS_FOLDED_INDENT = new RegExp(`\\n[ \\t]{${MAX_FOLDED_INDENT + 1}}`);
const NON_PRINTABLE_YAML =
  /[^\t\n\r\u0020-\u007e\u0085\u00a0-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;
const LONE_SURROGATE = /[\ud800-\udfff]/u;

type Fail = (reason: string, offset?: number) => never;
class SettingsParseError extends Error {}

function* parseTokens(text: string, fail: Fail): Generator<CST.Token> {
  const parser = new Parser();
  let count = 0;
  for (const lexeme of new Lexer().lex(text)) {
    const offset = parser.offset;
    if (++count > MAX_LEXEMES) fail(`YAML text exceeds ${MAX_LEXEMES} lexemes`, offset);
    yield* parser.next(lexeme);
    if (parser.stack.length > MAX_PARSER_STACK) {
      fail(`maximum YAML depth is ${MAX_DEPTH} (parser stack limit: ${MAX_PARSER_STACK})`, offset);
    }
  }
  yield* parser.end();
}

function* checkedTokens(tokens: Iterable<CST.Token>, fail: Fail): Generator<CST.Token> {
  let documentSeen = false;
  let directiveOffset: number | undefined;
  for (const token of tokens) {
    if (token.type === "directive") {
      if (!/^%YAML[ \t]+1\.2[ \t]*$/.test(token.source)) {
        fail("only a YAML 1.2 version directive is allowed", token.offset);
      }
      if (directiveOffset !== undefined) fail("duplicate YAML version directive", token.offset);
      directiveOffset = token.offset;
    }
    if (token.type === "document") {
      if (documentSeen) fail("expected exactly one YAML document", token.offset);
      documentSeen = true;
      directiveOffset = undefined;
      // Limit collections before recursive composition and reject node properties
      // before they can affect resolution. A trailing trivia-only item is possible.
      CST.visit(token, ({ start, key, sep, value }, path) => {
        for (const props of [start, sep]) {
          for (const prop of props ?? []) {
            if (prop.type === "anchor") fail("YAML anchors are not allowed", prop.offset);
            if (prop.type === "tag") fail("YAML tags are not allowed", prop.offset);
          }
        }
        for (const node of [key, value]) {
          if (node?.type === "alias") fail("YAML aliases are not allowed", node.offset);
          if (node?.type === "scalar" || node?.type === "single-quoted-scalar") {
            // Bound indentation before yaml folds continuation lines during composition.
            const indent = EXCESS_FOLDED_INDENT.exec(node.source);
            if (indent) {
              fail(
                `maximum YAML scalar continuation indentation is ${MAX_FOLDED_INDENT}`,
                node.offset + indent.index + indent[0].length - 1,
              );
            }
          }
          if (!CST.isCollection(node)) continue;
          if (path.length >= MAX_DEPTH) fail(`maximum YAML depth is ${MAX_DEPTH}`, node.offset);
          if (node.items.length > MAX_ITEMS + 1) {
            fail(`maximum YAML collection size is ${MAX_ITEMS}`, node.offset);
          }
        }
      });
    }
    yield token;
  }
  if (directiveOffset !== undefined)
    fail("version directive must precede a document", directiveOffset);
}

function isIntegralNumericSource(source: string): boolean {
  // The core schema's nondecimal numbers are integers. Other finite numbers
  // come from a decimal significand and optional base-10 exponent.
  if (source.startsWith("0x") || source.startsWith("0o")) return true;
  const exponentAt = source.search(/[eE]/);
  const point = source.indexOf(".");
  if (exponentAt < 0 && point < 0) return true;

  const end = exponentAt < 0 ? source.length : exponentAt;
  let trailingZeros = 0;
  let index = end - 1;
  for (; index >= 0; index--) {
    if (source[index] === "0") trailingZeros++;
    else if (source[index] !== ".") break;
  }
  if (index < 0 || source[index] === "+" || source[index] === "-") return true;

  const fractionDigits = point < 0 ? 0 : end - point - 1;
  // Only the exponent is converted here. The comparison threshold is bounded
  // by the input length, so rounding or overflow outside that range is harmless.
  const exponent = exponentAt < 0 ? 0 : Number(source.slice(exponentAt + 1));
  return exponent >= fractionDigits - trailingZeros;
}

function checkNode(node: ParsedNode | null, fail: Fail, depth = 0): void {
  if (node === null) return; // An omitted value is YAML null, not an absent key.
  const offset = node.range[0];
  if (isMap(node) || isSeq(node)) {
    // Flow sequence pairs can introduce implicit maps not present as CST collections.
    if (depth >= MAX_DEPTH) fail(`maximum YAML depth is ${MAX_DEPTH}`, offset);
    if (node.items.length > MAX_ITEMS) fail(`maximum YAML collection size is ${MAX_ITEMS}`, offset);
  }
  if (isMap<ParsedNode, ParsedNode | null>(node)) {
    const keys = new Set<string>();
    for (const { key, value } of node.items) {
      const keyOffset = key.range[0];
      if (!isScalar(key) || typeof key.value !== "string") {
        return fail("YAML mapping keys must be strings", keyOffset);
      }
      checkNode(key, fail, depth + 1);
      if (FORBIDDEN_KEYS.has(key.value))
        fail("unsafe YAML mapping key (including merge keys)", keyOffset);
      if (keys.has(key.value)) fail("duplicate YAML mapping key", keyOffset);
      keys.add(key.value);
      checkNode(value, fail, depth + 1);
    }
  } else if (isSeq<ParsedNode | null>(node)) {
    for (const item of node.items) checkNode(item, fail, depth + 1);
  } else {
    const value = isScalar(node) ? node.value : undefined;
    if (
      value !== null &&
      typeof value !== "boolean" &&
      !Number.isFinite(value) &&
      !(typeof value === "string" && !LONE_SURROGATE.test(value))
    ) {
      fail("expected a JSON-compatible YAML scalar", offset);
    }
    if (isScalar(node) && Number.isSafeInteger(value) && !isIntegralNumericSource(node.source)) {
      fail("nonintegral YAML scalar rounds to a safe integer", offset);
    }
  }
}

/** Parse only the shared, bounded YAML format. The design schema fixture also needs node locations. */
export function parseSettingsYaml(
  text: string,
  scope: Scope,
): { doc: Document.Parsed; fail: Fail } {
  if (scope !== "user" && scope !== "workspace" && scope !== "packaged") {
    throw new Error('settings scope: expected "user", "workspace" or "packaged"');
  }
  function fail(reason: string, offset = 0): never {
    let line = 1;
    let lineStart = 0;
    while (lineStart < offset) {
      const newline = text.indexOf("\n", lineStart);
      if (newline < 0 || newline >= offset) break;
      line++;
      lineStart = newline + 1;
    }
    throw new SettingsParseError(
      `${scope} settings at line ${line}, column ${offset - lineStart + 1}: ${reason}`,
    );
  }
  if (typeof text !== "string") fail("expected UTF-8 YAML text");
  if (text.length > MAX_BYTES || Buffer.byteLength(text, "utf8") > MAX_BYTES) {
    fail(`YAML text exceeds ${MAX_BYTES} UTF-8 bytes`);
  }
  const invalidChar = NON_PRINTABLE_YAML.exec(text);
  if (invalidChar) fail("expected printable UTF-8 YAML text", invalidChar.index);
  // yaml 2.9.0 logs tokens/CST under these flags regardless of logLevel.
  if (process.env.LOG_TOKENS || process.env.LOG_STREAM) {
    fail("YAML debug logging must be disabled (LOG_TOKENS and LOG_STREAM)");
  }

  const composer = new Composer({
    version: "1.2",
    schema: "core",
    strict: true,
    merge: false,
    resolveKnownTags: false,
    uniqueKeys: false, // Check resolved string keys in one pass below.
    logLevel: "silent",
  });
  let doc: Document.Parsed | undefined;
  try {
    [doc] = Array.from(
      composer.compose(checkedTokens(parseTokens(text, fail), fail), true, text.length),
    );
  } catch (error) {
    if (error instanceof SettingsParseError) throw error;
    fail(
      error instanceof RangeError ? "YAML nesting exceeds parser limits" : "invalid YAML syntax",
    );
  }
  if (!doc) fail("expected one YAML settings document");
  // Never expose upstream diagnostic text, which may quote arbitrary source.
  const issue = doc.errors[0] ?? doc.warnings[0];
  if (issue) fail("invalid YAML syntax", issue.pos[0]);
  if (!doc.contents) fail("expected one YAML settings document");
  checkNode(doc.contents, fail);
  return { doc, fail };
}

/** The settings root's closed fields; the editor schema must agree. */
export const SETTINGS_ROOT_FIELDS = ["version", "delegation", "ui"] as const;

/** Validate the closed envelope only; consumers own their sections and scope exclusions. */
export function parseSettingsEnvelope(text: string, scope: Scope): SettingsEnvelope {
  const { doc, fail } = parseSettingsYaml(text, scope);
  const root = doc.contents;
  if (!isMap<ParsedNode, ParsedNode | null>(root)) {
    return fail("expected a YAML mapping at the settings root", root?.range[0]);
  }
  let versionSeen = false;
  for (const { key, value } of root.items) {
    if (!isScalar(key)) return fail("YAML mapping keys must be strings", key.range[0]);
    switch (key.value) {
      case "version":
        if (!isScalar(value) || value.value !== 1) {
          return fail("version must be the number 1", value?.range[0] ?? key.range[0]);
        }
        versionSeen = true;
        break;
      default:
        if (!(SETTINGS_ROOT_FIELDS as readonly unknown[]).includes(key.value))
          return fail("unknown settings root field", key.range[0]);
    }
  }
  if (!versionSeen) return fail("version is required", root.range[0]);
  return doc.toJS({ maxAliasCount: 0 }) as SettingsEnvelope;
}
