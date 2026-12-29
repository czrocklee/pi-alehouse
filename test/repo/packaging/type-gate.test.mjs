import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const gate = join(root, "scripts/checks/check-pi-types.mjs");

function temporary(t) {
  const cwd = mkdtempSync(join(tmpdir(), "alehouse-type-gate-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

function put(cwd, name, text) {
  const path = join(cwd, name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function injectTypeError(cwd, file) {
  const original = readFileSync(join(cwd, file), "utf8");
  put(cwd, file, `${original}\nexport const typeGateProbe: string = 42;`);
  return original;
}

function copyFixture(t, files) {
  const cwd = temporary(t);
  for (const file of files) cpSync(join(root, file), join(cwd, file), { recursive: true });
  symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"), "dir");
  return cwd;
}

function checkFixture(t, files, overrides = {}) {
  const cwd = copyFixture(t, files);
  // Exercise the real npm check pipeline without recursively running the full
  // lint/format/test suites; the built-test stand-in records completion.
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  Object.assign(pkg.scripts, {
    lint: "true",
    "format:check": "true",
    "test:built": "node ran-tests.mjs",
    ...overrides,
  });
  put(cwd, "package.json", JSON.stringify(pkg));
  put(
    cwd,
    "ran-tests.mjs",
    'import { writeFileSync } from "node:fs"; writeFileSync("ran-tests.json", JSON.stringify(process.argv.slice(2)));',
  );
  return cwd;
}

function check(cwd) {
  const result = spawnSync("npm", ["--offline", "--silent", "run", "check"], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, npm_config_cache: join(cwd, ".npm-cache") },
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return { status: result.status, output: result.stdout + result.stderr };
}

test("an ancestor compiler cannot silently stand in for a missing checkout dependency", (t) => {
  const parent = temporary(t);
  const cwd = join(parent, "checkout");
  put(parent, "node_modules/typescript/bin/tsc", "process.exit(0);");
  put(cwd, "test/support/shared-library-types.mjs", "export {};");
  const checked = spawnSync(process.execPath, [gate, cwd], { encoding: "utf8" });
  assert.equal(checked.status, 1);
  assert.match(checked.stderr, /Missing checkout-local TypeScript/);
});

test("check rejects product type errors without publishing a failed build", (t) => {
  const cwd = checkFixture(t, [
    "packages/hearth",
    "packages/joinery",
    "packages/lantern",
    "packages/steward",
    "scripts/build",
    "scripts/checks/steward-artifact.mjs",
    "src/commands",
    "src/settings",
    "src/shared",
    "tsconfig.json",
  ]);
  // Unreferenced sources must be included by the root build, not just reachable via imports.
  for (const product of ["hearth", "steward"])
    put(cwd, `packages/${product}/probe.ts`, "export const x: string = 42;");
  injectTypeError(cwd, "packages/joinery/internal/centered-panel.ts");
  injectTypeError(cwd, "src/commands/entry.ts");
  injectTypeError(cwd, "src/settings/document.ts");
  const result = check(cwd);
  assert.notEqual(result.status, 0, result.output);
  assert.match(result.output, /packages\/hearth\/probe\.ts[^\n]*TS2322/);
  assert.match(result.output, /packages\/steward\/probe\.ts[^\n]*TS2322/);
  assert.match(result.output, /packages\/joinery\/internal\/centered-panel\.ts[^\n]*TS2322/);
  assert.match(result.output, /src\/commands\/entry\.ts[^\n]*TS2322/);
  assert.match(result.output, /src\/settings\/document\.ts[^\n]*TS2322/);
  for (const file of ["dist", "ran-tests.json"]) assert(!existsSync(join(cwd, file)), file);
});

test("check preserves published dist output when leaf copying rejects a symlink alias", (t) => {
  const cwd = checkFixture(t, [
    "packages",
    "scripts/build",
    "scripts/checks/steward-artifact.mjs",
    "src",
    "tsconfig.json",
  ]);
  const markerPath = "dist/previous-build.txt";
  const markerContents = "previous compiler output\n";
  put(cwd, markerPath, markerContents);

  symlinkSync("dock.mjs", join(cwd, "packages/joinery/internal/fixture-alias.mjs"));
  const result = check(cwd);
  assert.notEqual(result.status, 0, result.output);
  assert.match(
    result.output,
    /Unexpected source alias: packages\/joinery\/internal\/fixture-alias\.mjs/,
  );
  assert(!existsSync(join(cwd, "ran-tests.json")));
  const marker = join(cwd, markerPath);
  assert(existsSync(marker), `Failed build removed ${markerPath}`);
  assert.equal(readFileSync(marker, "utf8"), markerContents);
});

test("check rejects declaration drift and Lantern type errors before running built tests", (t) => {
  const cwd = checkFixture(
    t,
    [
      "packages/joinery",
      "packages/lantern",
      "scripts/checks/check-pi-types.mjs",
      "src/commands",
      "src/settings",
      "src/shared",
      "test/support/shared-library-types.mjs",
    ],
    { build: "true" },
  );
  const lantern = "packages/lantern/index.ts";
  const originalLantern = injectTypeError(cwd, lantern);

  const shared = "src/shared/stats-protocol.d.mts";
  const protocol = readFileSync(join(cwd, shared), "utf8");
  const changed = protocol.replace("stats-source-attach:v1", "stats-source-attach:v2");
  assert.notEqual(changed, protocol, "The fixture must mutate an actual shared declaration");
  put(cwd, shared, changed);

  const stack = "packages/joinery/internal/dock.d.mts";
  const declaration = readFileSync(join(cwd, stack), "utf8");
  const drifted = declaration.replace("DOCK_BOTTOM_ROWS: 1", "DOCK_BOTTOM_ROWS: 2");
  assert.notEqual(drifted, declaration, "The fixture must mutate an actual Joinery declaration");
  put(cwd, stack, drifted);
  const drift = check(cwd);
  assert.notEqual(drift.status, 0, drift.output);
  assert.match(drift.output, /FAIL: src\/shared JavaScript implementation\/declaration/);
  assert.match(
    drift.output,
    /contracts\.mts[^\n]*TS2344:[^\n]*\n[^\n]*implementation\/stats-protocol\.mjs/,
  );
  assert.match(
    drift.output,
    /FAIL: packages\/joinery\/internal JavaScript implementation\/declaration/,
  );
  assert.match(drift.output, /contracts\.mts[^\n]*TS2344:[^\n]*\n[^\n]*implementation\/dock\.mjs/);
  assert.doesNotMatch(drift.output, /packages\/lantern\/index\.ts/);
  assert(!existsSync(join(cwd, "ran-tests.json")));

  put(cwd, shared, protocol);
  put(cwd, stack, declaration);
  const brokenLantern = check(cwd);
  assert.notEqual(brokenLantern.status, 0, brokenLantern.output);
  assert.match(brokenLantern.output, /packages\/lantern\/index\.ts[^\n]*TS2322/);
  assert(!existsSync(join(cwd, "ran-tests.json")));

  put(cwd, lantern, originalLantern);
  const fixed = check(cwd);
  assert.equal(fixed.status, 0, fixed.output);
  assert.match(fixed.output, /^PASS: src\/shared:/m);
  assert.deepEqual(JSON.parse(readFileSync(join(cwd, "ran-tests.json"), "utf8")), []);
});

function stagingFixture(t) {
  return copyFixture(t, [
    "LICENSE",
    "THIRD_PARTY_NOTICES.md",
    "package.json",
    "packages",
    "scripts/stage-package.mjs",
    "scripts/checks/package-imports.mjs",
    "scripts/checks/steward-artifact.mjs",
    "src",
    "tsconfig.json",
  ]);
}

function stagePackage(cwd, product) {
  const result = spawnSync(process.execPath, ["scripts/stage-package.mjs", product, "stage"], {
    cwd,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  return { status: result.status, output: stripVTControlCharacters(result.stderr) };
}

test("staging rewrites a shorter JSDoc specifier without corrupting the following import type", (t) => {
  const cwd = stagingFixture(t);
  put(
    cwd,
    "packages/hearth/core/index.ts",
    String.raw`/** @import { RunStatus } from "./\x63ontracts.ts" */
export type Probe = () => import("./owner-input.ts").InputKind;`,
  );
  const { status, output } = stagePackage(cwd, "hearth");
  assert.equal(status, 0, output);
  const declaration = readFileSync(join(cwd, "stage/lib/packages/hearth/core/index.d.ts"), "utf8");
  assert.match(declaration, /@import .* from "\.\/contracts\.js"/u);
  assert.match(declaration, /import\("\.\/owner-input\.js"\)\.InputKind/u);
});

for (const product of ["hearth", "joinery", "lantern", "steward"]) {
  test(`staging rejects a type error in ${product}'s entry without writing any files`, (t) => {
    const cwd = stagingFixture(t);
    const entry = `packages/${product}/index.ts`;
    injectTypeError(cwd, entry);
    const { status, output } = stagePackage(cwd, product);
    assert.equal(status, 1, output);
    assert(
      output.split("\n").some((line) => line.includes(entry) && line.includes("TS2322")),
      output,
    );
    const stage = join(cwd, "stage");
    if (existsSync(stage)) assert.deepEqual(readdirSync(stage), [], product);
  });
}
