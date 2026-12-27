import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const scripts = join(import.meta.dirname, "../../../scripts");

function temporary(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "alehouse scripts 测试-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return cwd;
}

function checkSyntax(root) {
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".mjs"))
    .map((entry) => join(entry.parentPath, entry.name))
    .sort();
  assert(files.length > 0, `No .mjs scripts in ${root}`);
  for (const file of files) {
    const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${file}\n${result.stderr}`);
  }
  return files;
}

test("node --check parses every .mjs script without executing it", () => {
  const files = checkSyntax(scripts);
  assert(files.includes(join(scripts, "pack-previews.mjs")));
  assert(files.includes(join(scripts, "checks/product-smoke.mjs")));
});

test("script syntax inventory refuses empty trees and catches new nested errors", (t) => {
  const root = temporary(t);
  const nested = join(root, "new", "nested");
  mkdirSync(nested, { recursive: true });
  writeFileSync(join(root, "notes.txt"), "not a script");
  assert.throws(() => checkSyntax(root), /No \.mjs scripts/);
  const first = join(root, "first.mjs");
  const second = join(nested, "second.mjs");
  writeFileSync(first, 'throw new Error("must not execute");');
  assert.deepEqual(checkSyntax(root), [first]);
  writeFileSync(second, "export {};");
  assert.deepEqual(checkSyntax(root), [first, second]);
  writeFileSync(second, "export const broken = ;");
  assert.throws(() => checkSyntax(root), /second\.mjs[\s\S]+SyntaxError/);
});

function checkCostFrames(baseline) {
  const result = spawnSync(
    process.execPath,
    [join(scripts, "bench-cost-panel.mjs"), "--check", "--compare", baseline],
    { encoding: "utf8" },
  );
  assert.ifError(result.error);
  return result;
}

test("the Cost panel benchmark checks all viewport and update variants without timing", () => {
  const result = checkCostFrames(resolve(scripts, ".."));
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.check, true);
  assert.equal(report.paired, true);
  assert.deepEqual(report.cases.map(({ name }) => name).sort(), [
    "tight-stable",
    "tight-updating",
    "wide-stable",
    "wide-updating",
  ]);
  for (const sample of report.cases) {
    assert.match(sample.frameSha256, /^[0-9a-f]{64}$/);
    assert.equal(sample.ms, undefined);
    assert.equal(sample.cpuMs, undefined);
  }
});

test("Cost comparison rejects a different title even when both checkouts pass their own checks", (t) => {
  const baseline = temporary(t);
  const root = resolve(scripts, "..");
  const lantern = join(baseline, "packages/lantern");
  cpSync(join(root, "packages/lantern"), lantern, { recursive: true });
  for (const path of ["src", "packages/joinery", "node_modules"])
    symlinkSync(join(root, path), join(baseline, path), "dir");
  const view = join(lantern, "cost-view.ts");
  const source = readFileSync(view, "utf8");
  const changed = source.replace('COST_TITLE = "Usage"', 'COST_TITLE = "Other"');
  assert.notEqual(changed, source, "fixture must change the Cost title");
  writeFileSync(view, changed);

  const result = checkCostFrames(baseline);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /: frames differ/);
});

function packWithoutStaging(cwd, output) {
  const result = spawnSync(process.execPath, [join(scripts, "pack-previews.mjs"), output], {
    cwd,
    encoding: "utf8",
    timeout: 10_000,
    // Even on regression, stop at scratch creation rather than staging packages.
    env: { TMPDIR: join(cwd, "missing") },
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stderr);
  return result.stderr;
}

test("pack-previews rejects noncanonical parents before staging or creating output", (t) => {
  const cwd = temporary(t);
  mkdirSync(join(cwd, "real", "parent", "nested"), { recursive: true });
  symlinkSync("real/parent", join(cwd, "link"));
  const before = readdirSync(cwd, { recursive: true }).sort();
  for (const [output, reason] of [
    ["real/parent", /already exists/],
    ["link/previews", /symlink/],
    ["link/nested/previews", /symlink/],
    // resolve() alone silently turns all of these into writable paths.
    ["link/../previews", /canonical/],
    ["missing/../previews", /canonical/],
    ["real/parent/../previews", /canonical/],
    ["real/./parent/previews", /canonical/],
    [`${cwd}/real//parent/previews`, /canonical/],
  ]) {
    const error = packWithoutStaging(cwd, output);
    assert.match(error, reason, `${output}: ${error}`);
    assert.deepEqual(readdirSync(cwd, { recursive: true }).sort(), before);
  }
});

test("product checks accept the packer's destination argument unchanged", (t) => {
  const cwd = temporary(t);
  mkdirSync(join(cwd, "parent"));
  for (const output of ["./--plugin-delegation", "parent/new previews/", join(cwd, "预览 包")]) {
    // Get past path validation but not into staging. An empty stand-in then
    // proves the checker reaches this directory's inventory, not option handling.
    assert.match(packWithoutStaging(cwd, output), /ENOENT: .*mkdtemp/);
    mkdirSync(resolve(cwd, output));
    // The checker inspects TMPDIR's ancestors and creates private scratch.
    // Never let an option-parsing regression launch the packer.
    const result = spawnSync(
      process.execPath,
      [
        "--permission",
        "--allow-fs-read=*",
        `--allow-fs-write=${cwd}`,
        join(scripts, "checks/check-products.mjs"),
        output,
      ],
      { cwd, encoding: "utf8", env: { TMPDIR: cwd }, timeout: 10_000 },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Preview directory inventory/);
  }
});
