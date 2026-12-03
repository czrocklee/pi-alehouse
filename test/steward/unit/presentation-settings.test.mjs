import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";

const agentDir = isolateFixtureAgentDir();
const { readStewardSessionOptions } =
  await import("../../../dist/packages/steward/runtime/delegation-settings.js");

const delegation = `delegation:
  enabled: true
  roles:
    fixture:
      description: Fixture role
      instructions: Use these literal fixture instructions.
      tools: [read]
  models:
    defaultPreset: team
    presets:
      team:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: fixture/child, effort: off }`).join("\n")}
`;
const read = (ui) => {
  writeFileSync(join(agentDir, "alehouse.yaml"), `version: 1\n${ui}\n${delegation}`);
  return readStewardSessionOptions({ cwd: process.cwd(), isProjectTrusted: () => false });
};

test("the Owner snapshot carries panel appearance and beer mugs beside delegation", () => {
  const absent = read("");
  assert.equal(absent.state, "configured");
  assert.deepEqual(absent.presentation(), { appearance: { borderLabels: true }, beerMugs: false });
  assert.deepEqual(read("ui: { borderLabels: false, beerMugs: true }").presentation(), {
    appearance: { borderLabels: false },
    beerMugs: true,
  });
});

test("an invalid display choice is left out without blocking delegation or the other choice", () => {
  const badLabels = read("ui: { borderLabels: PRIVATE-BAD, beerMugs: true }");
  assert.equal(badLabels.state, "configured");
  assert.deepEqual(badLabels.presentation(), { beerMugs: true });
  const badMugs = read("ui: { borderLabels: false, beerMugs: PRIVATE-BAD }");
  assert.equal(badMugs.state, "configured");
  assert.deepEqual(badMugs.presentation(), { appearance: { borderLabels: false } });
  const unknown = read("ui: { PRIVATE-BAD: true }");
  assert.equal(unknown.state, "configured");
  assert.deepEqual(unknown.presentation(), {});
});
