import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const scripts = join(import.meta.dirname, "../../../scripts");

test("the Cost panel benchmark checks all viewport and update variants without timing", () => {
  const result = spawnSync(process.execPath, [join(scripts, "bench-cost-panel.mjs"), "--check"], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.check, true);
  assert.deepEqual(report.cases.map(({ name }) => name).sort(), [
    "tight-stable",
    "tight-updating",
    "wide-stable",
    "wide-updating",
  ]);
  for (const sample of report.cases) {
    assert.match(sample.frameSha256, /^[0-9a-f]{64}$/);
    assert.equal(sample.ms, undefined);
  }
});

test("pack-previews refuses options and symlink ancestors before staging", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "alehouse-pack-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "real", "parent"), { recursive: true });
  symlinkSync("real", join(cwd, "link"));
  for (const [output, reason] of [
    ["--help", /Usage:/],
    ["-x", /Usage:/],
    ["link/parent/previews", /symlink/],
  ]) {
    const result = spawnSync(process.execPath, [join(scripts, "pack-previews.mjs"), output], {
      cwd,
      encoding: "utf8",
      // Even on regression, stop at scratch creation rather than staging packages.
      env: { TMPDIR: join(cwd, "missing") },
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, reason);
  }
  assert.deepEqual(readdirSync(cwd).sort(), ["link", "real"]);
  assert.deepEqual(readdirSync(join(cwd, "real", "parent")), []);
});
