// Run in the installed consumer. The checkout supplies the compiler, lexer,
// fixture and contract; all product and peer types must come from the install.
import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { Marked } from "marked";
import ts from "typescript";

const consumer = process.cwd();
const modules = join(consumer, "node_modules");
const products = join(modules, "@pi-alehouse");
const guide = realpathSync(join(products, "steward/README.md"));
// Separate from the runtime .mjs fixture and from any previous compiler run.
const scratch = mkdtempSync(join(consumer, "host-types-"));
const fixture = "steward-host-consumer.mts";
const files = [join(scratch, fixture)];
copyFileSync(join(import.meta.dirname, fixture), files[0]);

// Only the maintainer check reads the packaged plugin declaration. Neither
// example nor the host fixture needs a private import. Forward the documented
// arguments to the real signature so dropping an optional parameter fails too.
const checkHandoff = `
import type { sessionHandoff } from "../node_modules/@pi-alehouse/steward/lib/packages/steward/runtime/session-handoff.js";
function checkInstalled(
  handoff: ReturnType<typeof sessionHandoff>,
  ...args: Parameters<Handoff["newSession"]>
): ReturnType<Handoff["newSession"]> {
  return handoff.newSession(...args);
}
`;
function addExample(path, name, label, key, extra = "") {
  const examples = new Marked()
    .lexer(readFileSync(path, "utf8"))
    .filter((token) => token.type === "code" && token.lang === "ts" && token.text.includes(key));
  assert.equal(examples.length, 1, `Expected one TypeScript ${label} example in ${path}`);
  const file = join(scratch, `${name}.mts`);
  writeFileSync(file, examples[0].text + extra, { flag: "wx" });
  files.push(file);
}
for (const [name, path] of [
  ["guide", guide],
  ["contract", join(import.meta.dirname, "../../docs/reference/protocols.md")],
]) {
  addExample(
    path,
    `handoff-${name}`,
    "handoff",
    "pi-alehouse:steward:session-handoff:v1",
    checkHandoff,
  );
}
addExample(guide, "run-badge", "Run badge", "pi-alehouse:steward:run-badge:v1");

// Node16 ESM resolution honors package exports without NodeNext's import
// attribute requirement on Pi's JSON declarations. Check the full type graph.
const options = {
  noEmit: true,
  strict: true,
  noUncheckedIndexedAccess: true,
  exactOptionalPropertyTypes: true,
  target: ts.ScriptTarget.ES2023,
  module: ts.ModuleKind.Node16,
  resolveJsonModule: true,
  types: ["node"],
  skipLibCheck: false,
};
const program = ts.createProgram(files, options);
const lib = realpathSync(dirname(ts.getDefaultLibFilePath(options)));
const inputs = new Set();
for (const file of program.getSourceFiles()) {
  const path = realpathSync(file.fileName);
  assert(
    files.includes(path) ||
      path.startsWith(modules + sep) ||
      (program.isSourceFileDefaultLibrary(file) && dirname(path) === lib),
    `Unexpected compiler input: ${path}`,
  );
  if (path.startsWith(products + sep))
    assert(file.isDeclarationFile, `Expected a declaration: ${path}`);
  inputs.add(path);
}
// TypeScript can otherwise fall back to a declaration beside the JS entry
// when the published "types" target is missing.
for (const [product, subpath] of [
  ["hearth", "."],
  ["hearth", "./core"],
  ["steward", "."],
  ["steward", "./host"],
]) {
  const dir = join(products, product);
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = manifest.exports[subpath].types;
  const path = join(dir, entry);
  assert(
    path.startsWith(dir + sep) && inputs.has(path),
    `Did not consume installed ${product} ${subpath} declaration: ${entry}`,
  );
}
const diagnostics = ts.getPreEmitDiagnostics(program);
if (diagnostics.length)
  throw new Error(ts.formatDiagnostics(diagnostics, ts.createCompilerHost(options)));
console.log("Installed Hearth and Steward host types, both handoffs and Run badge example passed");
