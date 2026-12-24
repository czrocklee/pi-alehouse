import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const helper = new URL("../../support/offline-sdk.mjs", import.meta.url);
const flag = "ALEHOUSE_STEWARD_PLUGIN_ENTRY_FIXTURE";

test("an inherited SDK fixture flag cannot run cases in the caller's workspace", (t) => {
  const outer = realpathSync(mkdtempSync(join(tmpdir(), "sdk caller 测试-")));
  t.after(() => rmSync(outer, { recursive: true, force: true }));
  const file = join(outer, "probe.mjs");
  const report = join(outer, "report.json");
  writeFileSync(
    file,
    `import { writeFileSync } from "node:fs";
     import test from "node:test";
     import { offlineSdkSuite } from ${JSON.stringify(helper.href)};
     await offlineSdkSuite(import.meta.filename, "probe", () => {
       test("record the isolated case", () => {
         const { HOME, PATH, PI_CODING_AGENT_DIR, PI_OFFLINE, ${flag}, CALLER_ONLY } = process.env;
         writeFileSync(new URL("report.json", import.meta.url), JSON.stringify({
           cwd: process.cwd(), HOME, PATH, PI_CODING_AGENT_DIR, PI_OFFLINE, ${flag}, CALLER_ONLY
         }), { flag: "wx" });
       });
     });`,
  );
  const result = spawnSync(process.execPath, ["--test", file], {
    cwd: outer,
    env: {
      [flag]: "1",
      CALLER_ONLY: "synthetic",
      TMPDIR: outer,
      HOME: outer,
      PATH: outer,
      PI_CODING_AGENT_DIR: outer,
    },
    timeout: 10_000,
    encoding: "utf8",
  });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const observed = JSON.parse(readFileSync(report, "utf8"));
  const root = dirname(observed.cwd);
  assert.equal(dirname(root), outer);
  assert.deepEqual(observed, {
    cwd: join(root, "workspace"),
    HOME: join(root, "home"),
    PATH: join(root, "empty-path"),
    PI_CODING_AGENT_DIR: join(root, "agent"),
    PI_OFFLINE: "1",
  });
});
