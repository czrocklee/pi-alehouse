import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fixtureWorkspace, isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";

// Keep failed reads isolated from tests that cache a valid defaults.yaml.
const userYaml = join(isolateFixtureAgentDir(), "alehouse.yaml");
const { delegationStatusJson, readDelegationSettingsReport } =
  await import("../../../dist/packages/steward/runtime/settings-report.js");

for (const [failure, yaml] of [
  ["defaults.yaml: unreadable"],
  ["defaults.yaml: invalid YAML document", "version: 1\ndelegation: [PRIVATE-DEFAULTS\n"],
  [
    "delegation.mode: not a packaged mode",
    "version: 1\ndelegation:\n  mode: lead\n  modes:\n    solo: { guideline: PRIVATE-DEFAULTS }\n",
  ],
]) {
  test(`Steward identifies its packaged defaults, not the user's YAML: ${failure}`, (t) => {
    const source = new URL("../../../dist/packages/steward/defaults.yaml", import.meta.url);
    const readFile = fs.readFileSync;
    const mock = t.mock.method(fs, "readFileSync", (file, ...args) => {
      if (file.href !== source.href) return readFile(file, ...args);
      if (yaml === undefined) throw new Error("PRIVATE-PATH");
      return yaml;
    });
    syncBuiltinESMExports();
    t.after(() => {
      mock.mock.restore();
      syncBuiltinESMExports();
    });
    const ctx = { cwd: fixtureWorkspace(), isProjectTrusted: () => false };
    const { message, level } = readDelegationSettingsReport(ctx);
    assert.equal(level, "error");
    const diagnostic = `delegation: invalid (packaged settings: ${failure})`;
    assert.ok(message.split("\n").includes(diagnostic), message);
    assert.match(message, /Repair or reinstall Steward.*defaults\.yaml/u);
    assert.doesNotMatch(message, /check delegation in alehouse\.yaml|\/new|PRIVATE-/u);
    assert.deepEqual(delegationStatusJson(ctx), { state: "invalid_settings" });

    fs.writeFileSync(userYaml, "version: 1\ndelegation:\n  capacity: PRIVATE-USER\n");
    t.after(() => fs.unlinkSync(userYaml));
    const mixed = readDelegationSettingsReport(ctx).message;
    assert.ok(mixed.includes(diagnostic), mixed);
    assert.match(mixed, /capacity: invalid \(user settings: delegation\.capacity:/u);
    assert.match(mixed, /If you edit alehouse\.yaml.*\/new/u);
    assert.match(mixed, /Repair or reinstall Steward/u);
    assert.doesNotMatch(mixed, /PRIVATE-/u);
  });
}
