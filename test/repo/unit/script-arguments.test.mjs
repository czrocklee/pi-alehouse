import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const repo = join(import.meta.dirname, "../../..");

function cli(t, script, usage, failure = 1) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "alehouse args 测试-")));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const entry = join(repo, "scripts", script);
  return (args, status = failure) => {
    // No writes or child processes, even if a guard regresses and tries to do real work.
    const result = spawnSync(
      process.execPath,
      ["--permission", `--allow-fs-read=${repo}`, `--allow-fs-read=${cwd}`, entry, ...args],
      {
        cwd,
        env: { HOME: cwd, PI_CODING_AGENT_DIR: join(cwd, "agent"), TMPDIR: join(cwd, "missing") },
        encoding: "utf8",
        timeout: 10_000,
      },
    );
    assert.ifError(result.error);
    const label = `${script} ${JSON.stringify(args)}`;
    assert.equal(result.status, status, `${label}\n${result.stdout}${result.stderr}`);
    assert.equal(result.stdout.trim(), status === 0 ? usage : "", label);
    assert.equal(result.stderr.trim(), status === 0 ? "" : usage, label);
    assert.deepEqual(readdirSync(cwd), [], label);
  };
}

test("Cost benchmark prints help and rejects invalid options and extra checkouts", (t) => {
  const run = cli(
    t,
    "bench-cost-panel.mjs",
    "Usage: node scripts/bench-cost-panel.mjs [--check] [--compare <baseline>] [checkout]",
    2,
  );
  run(["--help"], 0);
  run(["--unknown"]);
  run(["--check", ""]);
  run(["--check", "--check"]);
  run(["--check", "one", "two"]);
  run(["--compare"]);
  run(["--compare", "--check"]);
  run(["--check", "--compare", "one", ""]);
  run(["--compare", "one", "two", "three"]);
});

test("pack-previews rejects options and bad arity before staging", (t) => {
  const run = cli(
    t,
    "pack-previews.mjs",
    "pack-previews: Usage: node scripts/pack-previews.mjs <new-output-directory>",
  );
  for (const args of [[], [""], ["--help"], ["-x"], ["--plugin-delegation"], ["one", "two"]])
    run(args);
});

test("stage-package rejects --help both alone and as a destination", (t) => {
  const run = cli(
    t,
    "stage-package.mjs",
    "stage-package: Usage: node scripts/stage-package.mjs <hearth|joinery|lantern|steward> <new-output-directory>",
  );
  run(["--help"]);
  run(["hearth", "--help"]);
});

test("build rejects options and positional arguments before creating scratch output", (t) => {
  const run = cli(t, "build/index.mjs", "Usage: node scripts/build/index.mjs");
  run(["--help"]);
  run(["--unknown"]);
  run(["checkout"]);
});

test("type check rejects options and extra checkouts before finding the compiler", (t) => {
  const run = cli(
    t,
    "checks/check-pi-types.mjs",
    "Usage: node scripts/checks/check-pi-types.mjs [checkout]",
  );
  run(["--help"]);
  run(["--unknown"]);
  run([""]);
  run(["one", "two"]);
});

test("product checks reject unknown options and incomplete preview sets before installing", (t) => {
  const run = cli(
    t,
    "checks/check-products.mjs",
    "check-products: Usage: check-products.mjs [--plugin-delegation] [<previews>] | --upgrade-from <previous> <previews>",
  );
  for (const prefix of [[], ["--plugin-delegation"]]) {
    run([...prefix, "--help"]);
    run([...prefix, "--unknown"]);
    run([...prefix, ""]);
    run([...prefix, "one", "two"]);
  }
  run(["--plugin-delegation", "--plugin-delegation"]);
  for (const args of [
    [],
    ["old"],
    ["", "new"],
    ["old", ""],
    ["--plugin-delegation", "new"],
    ["old", "--unknown"],
    ["old", "new", "extra"],
  ])
    run(["--upgrade-from", ...args]);
  run(["--plugin-delegation", "--upgrade-from", "old", "new"]);
});
