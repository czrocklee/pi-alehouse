import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ESLint } from "eslint";
import ts from "typescript";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const eslint = new ESLint({
  cwd: repo,
  overrideConfigFile: join(repo, "eslint.config.mjs"),
});
// lintText only: no fixture code runs, no files are rewritten, and no SDK/model
// is instantiated. An existing project file gives the real project service a
// TSConfig owner without permitting a broad, untyped default project.
const probe = (text, filePath = join(repo, "packages/hearth/core/result-text.ts")) =>
  eslint.lintText(text, { filePath });

for (const [name, code, rule] of [
  [
    "floating Promise",
    "export function f() { Promise.resolve(1); }",
    "@typescript-eslint/no-floating-promises",
  ],
  [
    "void is not a rejection handler",
    "export function f() { void Promise.resolve(1); }",
    "@typescript-eslint/no-floating-promises",
  ],
  [
    "detached finally",
    "export function f() { void Promise.resolve().finally(() => {}); }",
    "@typescript-eslint/no-floating-promises",
  ],
  [
    "misused async callback",
    "export const callback: () => void = async () => {};",
    "@typescript-eslint/no-misused-promises",
  ],
  [
    "unsafe JSON assignment",
    'export const value: number = JSON.parse("1");',
    "@typescript-eslint/no-unsafe-assignment",
  ],
  [
    "unsafe call",
    'export function f() { return JSON.parse("null").run(); }',
    "@typescript-eslint/no-unsafe-call",
  ],
  [
    "explicit any",
    "export function f(value: any): unknown { return value; }",
    "@typescript-eslint/no-explicit-any",
  ],
  [
    "unused import",
    'import { join } from "node:path"; export const value = 1;',
    "@typescript-eslint/no-unused-vars",
  ],
  [
    "redundant assertion",
    "const value: number = Math.random(); export const copy = value as number;",
    "@typescript-eslint/no-unnecessary-type-assertion",
  ],
  [
    "unbound method",
    "const obj = { value: 1, get() { return this.value; } }; export const get = obj.get;",
    "@typescript-eslint/unbound-method",
  ],
])
  test(`typed lint rejects ${name}`, async () => {
    const [result] = await probe(code);
    assert(
      result.messages.some((message) => message.ruleId === rule && message.severity === 2),
      JSON.stringify(result.messages),
    );
    assert.equal(
      result.fatalErrorCount,
      0,
      "a parser/config error must not masquerade as rule coverage",
    );
  });

for (const path of [
  "packages/hearth/core/result-text.ts",
  "packages/steward/index.ts",
  "packages/steward/host.ts",
  "src/commands/entry.ts",
  "src/settings/layers.ts",
  "packages/joinery/controls.ts",
  "packages/joinery/format.ts",
  "packages/joinery/internal/centered-panel.ts",
])
  test(`typed lint checks floating promises in ${path}`, async () => {
    const [result] = await probe("export function f() { Promise.resolve(1); }", join(repo, path));
    assert.equal(result.fatalErrorCount, 0);
    assert.ok(
      result.messages.some(({ ruleId }) => ruleId === "@typescript-eslint/no-floating-promises"),
    );
  });

test("typed lint accepts observed Promises and synchronous implementations of async ports", async () => {
  const [result] = await probe(`
export async function port() { return 1; }
export async function awaited() { return await port(); }
export function observed() { void port().catch((error: unknown) => { console.error(error); }); }
export function forwarded() { return port(); }
`);
  assert.deepEqual(result.messages, []);
});

test("unused lint suppressions fail rather than accumulating exceptions", async () => {
  const [result] = await probe(
    "// eslint-disable-next-line no-debugger -- deliberately unused probe\nexport const value = 1;",
  );
  assert(
    result.messages.some(
      (message) =>
        message.severity === 2 && /Unused eslint-disable directive/.test(message.message),
    ),
  );
});

test("scripts, JS fixtures, shared leaves and Joinery primitives use real lint rules", async () => {
  for (const filePath of [
    join(repo, "scripts/pack-previews.mjs"),
    join(repo, "scripts/checks/new/nested.mjs"),
    join(repo, "test/steward/unit/tools-schema.test.mjs"),
    join(repo, "src/shared/usage-attribution.mjs"),
    join(repo, "packages/joinery/internal/dock.mjs"),
  ]) {
    assert.equal(await eslint.isPathIgnored(filePath), false);
    const [result] = await probe('const unused = 1; nonexistent(); require("node:fs");', filePath);
    assert(result.messages.some((message) => message.ruleId === "no-unused-vars"));
    assert(
      result.messages.some(
        (message) => message.ruleId === "no-undef" && message.message.includes("'require'"),
      ),
      "ES modules must not inherit CommonJS globals",
    );
    assert.equal(result.fatalErrorCount, 0);
  }
  for (const filePath of [
    "dist/packages/steward/index.js",
    ".build-fixture/dist/index.js",
    "node_modules/fixture/index.js",
  ]) {
    assert.equal(await eslint.isPathIgnored(join(repo, filePath)), true);
  }
});

test("lint does not autofix and orchestration retains its strict compiler settings", () => {
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
  assert.deepEqual(pkg.scripts.lint.split(/\s+/), [
    "eslint",
    "--max-warnings",
    "0",
    "packages/hearth",
    "packages/steward",
    "packages/lantern",
    "packages/joinery",
    '"scripts/**/*.mjs"',
    "src/commands",
    "src/settings",
    "src/shared",
    "test/hearth",
    "test/steward",
    "test/lantern",
    "test/joinery",
    "test/settings",
    "test/repo",
    "test/support",
  ]);
  // Project Service uses the nearest tsconfig, not necessarily the root.
  for (const project of [
    ".",
    "packages/hearth",
    "packages/steward",
    "packages/lantern",
    "packages/joinery",
  ]) {
    const config = ts.getParsedCommandLineOfConfigFile(
      join(repo, project, "tsconfig.json"),
      {},
      {
        ...ts.sys,
        onUnRecoverableConfigFileDiagnostic: (diagnostic) =>
          assert.fail(String(diagnostic.messageText)),
      },
    );
    assert.deepEqual(config.errors, []);
    assert.equal(config.options.strict, true, `${project}: strict`);
    for (const key of ["noUncheckedIndexedAccess", "noUnusedLocals", "noUnusedParameters"])
      assert.equal(config.options[key], true, `${project}: ${key}`);
    if (project === ".") {
      assert(config.fileNames.includes(join(repo, "src/commands/entry.ts")));
    }
  }
});
