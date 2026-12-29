import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fixtureWorkspace, isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";
import { DEFAULT_USAGE_THRESHOLDS } from "../../../dist/src/settings/ui.js";
import { checkSettingsFiles } from "../../support/steward-guide.mjs";

const defaults = { thresholds: DEFAULT_USAGE_THRESHOLDS, warnings: [] };

const agentDir = isolateFixtureAgentDir();
const { readStewardSessionOptions } =
  await import("../../../dist/packages/steward/runtime/delegation-settings.js");

const { readDelegationSettingsReport } =
  await import("../../../dist/packages/steward/runtime/settings-report.js");

test("even without project trust information, the report locates the built references and full Pi user path", (t) => {
  t.after(() => {
    process.env.PI_CODING_AGENT_DIR = agentDir;
  });
  const directory = join(agentDir, 'a "quote"\n\x1b[31m', "路".repeat(80), "径".repeat(80));
  process.env.PI_CODING_AGENT_DIR = directory;
  const cwd = t.mock.fn(() => fixtureWorkspace());
  const { message, level } = readDelegationSettingsReport({
    get cwd() {
      return cwd();
    },
    isProjectTrusted() {
      throw new Error("unavailable");
    },
  });
  assert.equal(level, "error");
  assert.equal(cwd.mock.callCount(), 0);
  assert.match(message, /Pi project trust is unavailable/u);
  assert.doesNotMatch(message, /[^ -~\n]/u);
  checkSettingsFiles(
    message,
    join(import.meta.dirname, "../../../dist"),
    join(directory, "alehouse.yaml"),
  );
});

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
const read = (ui, trusted = false) => {
  writeFileSync(join(agentDir, "alehouse.yaml"), `version: 1\n${ui}\n${delegation}`);
  return readStewardSessionOptions({ cwd: fixtureWorkspace(), isProjectTrusted: () => trusted });
};

test("the Owner snapshot carries panel appearance and beer mugs beside delegation", () => {
  const absent = read("");
  assert.equal(absent.state, "configured");
  assert.deepEqual(absent.presentation(), {
    ...defaults,
    appearance: { borderLabels: true },
    beerMugs: false,
  });
  assert.deepEqual(read("ui: { borderLabels: false, beerMugs: true }").presentation(), {
    ...defaults,
    appearance: { borderLabels: false },
    beerMugs: true,
  });
});

test("the Owner keeps its own thresholds and safely reports an invalid group", () => {
  const before = read(
    `ui:
  contextUsage: {criticalAt: 85, colors: {normal: text}}
  cacheHitRate: {warningBelow: 98, colors: {normal: PRIVATE-BAD, critical: muted}}`,
  );
  const after = read("ui: {cacheHitRate: {colors: {normal: accent}}}");
  const { thresholds, warnings } = before.presentation();
  assert.deepEqual(thresholds.contextUsage, {
    warningAt: 70,
    criticalAt: 85,
    colors: { normal: "text", warning: "warning", critical: "error" },
  });
  assert.deepEqual(thresholds.cacheHitRate, DEFAULT_USAGE_THRESHOLDS.cacheHitRate);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /ui\.cacheHitRate\.colors\.normal/);
  assert.doesNotMatch(warnings[0], /PRIVATE-BAD/);
  assert.deepEqual(after.presentation().thresholds.cacheHitRate, {
    warningBelow: 95,
    criticalBelow: 90,
    colors: { normal: "accent", warning: "warning", critical: "error" },
  });
});

test("an invalid display choice is left out without blocking delegation or the other choice", () => {
  const badLabels = read("ui: { borderLabels: PRIVATE-BAD, beerMugs: true }");
  assert.equal(badLabels.state, "configured");
  assert.deepEqual(badLabels.presentation(), { ...defaults, beerMugs: true });
  const badMugs = read("ui: { borderLabels: false, beerMugs: PRIVATE-BAD }");
  assert.equal(badMugs.state, "configured");
  assert.deepEqual(badMugs.presentation(), { ...defaults, appearance: { borderLabels: false } });
});

test("an invalid workspace ui does not hide an invalid user beerMugs in the report", () => {
  const cwd = fixtureWorkspace();
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "alehouse.yaml"), "version: 1\nui: PRIVATE-WORKSPACE\n");
  read("ui: {beerMugs: PRIVATE-USER, contextUsage: {warningAt: 65}}", true);
  const { message, level } = readDelegationSettingsReport({ cwd, isProjectTrusted: () => true });
  assert.equal(level, "error");
  assert.match(
    message,
    /ui\.beerMugs: invalid \(user settings: ui\.beerMugs: expected a boolean\)/,
  );
  assert.equal(message.split("workspace settings: ui: expected a mapping").length, 2);
  assert.match(message, /warningAt: 70 \(default\)/);
  assert.doesNotMatch(message, /PRIVATE/);
});

test("invalid outer ui warns once and defaults both groups without blocking delegation", () => {
  const unknown = read("ui: { contextUsages: PRIVATE-BAD, cacheHitRate: {warningBelow: 98} }");
  assert.equal(unknown.state, "configured");
  assert.deepEqual(unknown.presentation(), {
    thresholds: DEFAULT_USAGE_THRESHOLDS,
    warnings: [
      "user settings: ui: unknown field; using defaults for ui.contextUsage and ui.cacheHitRate",
    ],
  });

  const cwd = fixtureWorkspace();
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  writeFileSync(join(cwd, ".pi", "alehouse.yaml"), "version: 1\nui: PRIVATE-BAD\n");
  const workspace = read(
    "ui: {contextUsage: {criticalAt: 85}, cacheHitRate: {warningBelow: 98}}",
    true,
  );
  assert.equal(workspace.state, "configured");
  assert.deepEqual(workspace.presentation(), {
    thresholds: DEFAULT_USAGE_THRESHOLDS,
    warnings: [
      "workspace settings: ui: expected a mapping; using defaults for ui.contextUsage and ui.cacheHitRate",
    ],
  });
});
