import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { Marked } from "marked";
import ts from "typescript";

const repo = join(import.meta.dirname, "../../..");
const nonSourceDirectories = new Set(["dist", "node_modules"]);

function* sourceFiles(directory) {
  for (const entry of readdirSync(join(repo, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory() && !nonSourceDirectories.has(entry.name)) yield* sourceFiles(path);
    else if (entry.isFile() && /\.(?:[cm]?[jt]s|[jt]sx)$/.test(path) && !/\.d\.[cm]?ts$/.test(path))
      yield path;
  }
}

function registersCommand(callee) {
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text === "registerCommand";
  return (
    ts.isElementAccessExpression(callee) &&
    ts.isStringLiteralLike(callee.argumentExpression) &&
    callee.argumentExpression.text === "registerCommand"
  );
}

function registeredNames(path) {
  const source = ts.createSourceFile(
    path,
    readFileSync(join(repo, path), "utf8"),
    ts.ScriptTarget.Latest,
  );
  assert.equal(source.parseDiagnostics.length, 0, `${path} must parse to audit registrations`);
  const names = [];
  // Inventory direct member calls with a literal name, not aliases, computed names,
  // reachability or which commands Pi actually loads in any installation.
  function visit(node) {
    if (ts.isCallExpression(node) && registersCommand(node.expression)) {
      const name = node.arguments[0];
      if (name && ts.isStringLiteralLike(name) && /^alehouse(?:-|$)/.test(name.text))
        names.push(name.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return names;
}

function sortedOwnerRecord(map) {
  return Object.fromEntries(
    [...map.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, paths]) => [name, [...paths].sort()]),
  );
}

test("docs/commands.md indexes each literal Alehouse slash command once", () => {
  const owners = new Map();
  for (const path of [...sourceFiles("packages"), ...sourceFiles("src")]) {
    for (const name of registeredNames(path)) {
      if (!owners.has(name)) owners.set(name, []);
      owners.get(name).push(path);
    }
  }

  assert.deepEqual(sortedOwnerRecord(owners), {
    alehouse: ["src/commands/entry.ts"],
    "alehouse-delegation": ["packages/steward/index.ts"],
  });

  const markdown = readFileSync(join(repo, "docs/commands.md"), "utf8");
  // Top-level headings only; ignore prose, examples in code fences, and other commands.
  const headings = new Marked({ gfm: true }).lexer(markdown).flatMap((token) => {
    if (token.type !== "heading" || token.depth !== 3) return [];
    const heading = /^### \/(alehouse(?:-[^\s`]*)?)\n*$/.exec(token.raw);
    return heading ? [heading[1]] : [];
  });
  assert.deepEqual(
    headings.sort(),
    [...owners.keys()].sort(),
    "Use exactly one `### /alehouse-NAME` heading per literal Alehouse command in docs/commands.md",
  );
});
