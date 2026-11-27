import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const shippedScripts = pkg.files.filter((path) => path.startsWith("scripts/"));
const buildFiles = (directory = "scripts/build/") =>
  readdirSync(new URL(directory, root), { withFileTypes: true }).flatMap((entry) => {
    const path = `${directory}${entry.name}`;
    assert(entry.isDirectory() || entry.isFile(), `${path} must be a regular build input`);
    return entry.isDirectory() ? buildFiles(`${path}/`) : [path];
  });

// The production tarball is a minimal reproducible runtime: sources, generated
// output, docs, resources, the CLI and its necessary build inputs. Regression
// suites, checker topics, self-tests and private state never ship.
const allowedFiles = [
  /^(bin|src|generated|resources)\//,
  /^docs\/(?:[^/]+\.md$|assets\/)/,
  /^scripts\/(?:build\/|init\.mjs$)/,
  /^(tsconfig\.json|eslint\.config\.mjs|release-policy\.json)$/,
  /^(README\.md|THIRD_PARTY_NOTICES\.md|LICENSE)$/,
];

test("tarball allowlist ships only source, docs, generated output, resources, CLI and build inputs", () => {
  for (const path of ["test/", "scripts/"])
    assert(!pkg.files.includes(path), `${path} must not be shipped wholesale`);
  for (const path of pkg.files)
    assert(
      allowedFiles.some((pattern) => pattern.test(path)),
      `${path} is outside the single-package tarball allowlist`,
    );
  for (const path of ["bin/", "src/", "generated/", "resources/"])
    assert(pkg.files.includes(path), `${path} is a required runtime or reproducible build input`);
  assert.deepEqual(shippedScripts, ["scripts/build/", "scripts/init.mjs"]);
});

test("CLI init and source build helpers remain in the slim tarball", () => {
  const cli = readFileSync(new URL("bin/pi-alehouse.mjs", root), "utf8");
  assert.match(cli, /import\("\.\.\/scripts\/init\.mjs"\)/);
  for (const path of shippedScripts) {
    const entry = new URL(path, root);
    if (path.endsWith("/"))
      assert(readdirSync(entry).length > 0, `${path} must not be an empty build input`);
    else assert(readFileSync(entry, "utf8").length > 0, path);
  }
});

// Test payloads stay in the source check lane: not in the tarball, not in the
// generated runtime copy or its integrity manifest, and not loaded by the guard.
const testPayload = /(^|\/)test-support\/|static-safety-selftest|^test\/|^scripts\/checks\//;

function scratchDirectory(t) {
  const scratch = mkdtempSync(join(tmpdir(), "alehouse-packlist-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  return scratch;
}

function packPaths(packagePath, scratch) {
  const npm = process.env.npm_execpath;
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^npm_config_/i.test(key)),
  );
  const userconfig = join(scratch, "user.npmrc");
  const globalconfig = join(scratch, "global.npmrc");
  // Keep npm's project prefix here even when TMPDIR is inside another checkout.
  writeFileSync(join(scratch, "package.json"), '{"private":true}\n');
  writeFileSync(userconfig, "");
  writeFileSync(globalconfig, "");
  // Pass the package path explicitly: npm must use its real packlist without
  // treating the target's directory as the source of project npm settings.
  const result = spawnSync(
    npm ? process.execPath : "npm",
    [
      ...(npm ? [npm] : []),
      "pack",
      "--dry-run",
      "--json",
      "--ignore-scripts",
      "--offline",
      "--workspaces=false",
      "--userconfig",
      userconfig,
      "--globalconfig",
      globalconfig,
      "--cache",
      join(scratch, "npm-cache"),
      packagePath,
    ],
    {
      cwd: scratch,
      encoding: "utf8",
      env: { ...env, HOME: scratch, XDG_CONFIG_HOME: scratch },
    },
  );
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const [{ files }] = JSON.parse(result.stdout);
  return files.map((file) => file.path);
}

test("real packlist keeps docs and omits test payloads and maintainer-only scripts", (t) => {
  const paths = packPaths(fileURLToPath(root), scratchDirectory(t));
  for (const path of [
    "docs/README.md",
    "docs/getting-started.md",
    "docs/development.md",
    "docs/assets/README.md",
    "docs/assets/effort-panel.svg",
    "docs/assets/stats-panel.svg",
  ])
    assert(paths.includes(path), `${path} must remain in the tarball`);
  assert(paths.includes("src/extensions/static-safety-guard.ts"));
  assert.deepEqual(
    paths.filter((path) => testPayload.test(path)),
    [],
  );
  assert.deepEqual(
    paths.filter((path) => path.startsWith("scripts/")).sort(),
    [...buildFiles(), "scripts/init.mjs"].sort(),
  );
  for (const path of [
    "scripts/build/index.mjs",
    "scripts/build/generate-workers.mjs",
    "scripts/build/prepare-authority.mjs",
    "scripts/build/normalize-runtime-imports.mjs",
    "scripts/build/patches/apply-patch.mjs",
  ])
    assert(paths.includes(path), `${path} is required to reproduce the matched runtime`);
});

test("npm ships manuals and assets without admitting private docs in a clean tree", (t) => {
  const enclosing = scratchDirectory(t);
  const scratch = mkdtempSync(join(enclosing, "npm-prefix-"));
  const fixture = join(enclosing, "package");
  const inheritedLogs = join(enclosing, "parent-npm-logs");
  // A TMPDIR under another checkout must not select that checkout's .npmrc.
  writeFileSync(join(enclosing, "package.json"), '{"private":true}\n');
  writeFileSync(join(enclosing, ".npmrc"), `logs-dir=${JSON.stringify(inheritedLogs)}\n`);
  const shippedDocs = ["docs/assets/panel.svg", "docs/manual.md"];
  // With no local ignore files, only the real package manifest can exclude these.
  for (const path of [...shippedDocs, "docs/plan/notes.md", "docs/internal/drafts/notes.md"]) {
    const file = join(fixture, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `Fixture for ${path}\n`);
  }
  writeFileSync(join(fixture, "package.json"), JSON.stringify(pkg));
  assert.deepEqual(
    packPaths(fixture, scratch)
      .filter((path) => path.startsWith("docs/"))
      .sort(),
    shippedDocs,
  );
  assert(!existsSync(inheritedLogs), "pack must not load the parent project's .npmrc");
});

test("generated policy copy and its manifest carry no test support", () => {
  assert.equal(existsSync(new URL("src/extensions/test-support", root)), false);
  assert.equal(existsSync(new URL("generated/extensions/test-support", root)), false);
  const manifest = JSON.parse(readFileSync(new URL("generated/manifest.json", root), "utf8"));
  assert.deepEqual(
    Object.keys(manifest.files).filter((path) => testPayload.test(path)),
    [],
  );
});

test("the production static guard has no self-test hook and keeps its policy private", () => {
  const guard = readFileSync(new URL("src/extensions/static-safety-guard.ts", root), "utf8");
  assert.doesNotMatch(
    guard,
    /test-support|static-safety-selftest|PI_STATIC_SAFETY_SELFTEST|createRequire/,
  );
  assert.doesNotMatch(guard, /export\s+(const|let|var)\s+WORKER_POLICY/);
  assert.doesNotMatch(guard, /export\s+function\s+(registerGuard|workerProfiles)\b/);
  assert.match(guard, /const WORKER_POLICY = freezePolicy\(\/\* @worker-policy@ \*\/ \{\}\);/);
});
