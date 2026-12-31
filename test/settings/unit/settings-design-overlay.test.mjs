import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readSettingsFixture, slotEffort } from "../../support/settings-design-overlay.mjs";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";

const agentDir = "/fixture/agent";
const cwd = "/fixture/project/nested";
const defaultColors = { normal: "success", warning: "warning", critical: "error" };
const userPath = `${agentDir}/alehouse.yaml`;
const workspacePath = `${cwd}/.pi/alehouse.yaml`;
const example = readFileSync(
  new URL("../../../docs/reference/settings/alehouse.example.yaml", import.meta.url),
  "utf8",
);
const document = (yaml) => `version: 1\n${yaml}`;
function fixture(user, workspace, trusted = true) {
  const files = new Map([
    [userPath, user],
    [workspacePath, workspace],
  ]);
  return readSettingsFixture({
    agentDir,
    cwd,
    trusted,
    readText(path) {
      assert.ok(files.has(path), `unexpected path: ${path}`);
      return files.get(path);
    },
  });
}

test("absent files leave delegation off and footer ownership undecided; comments are input, not settings", () => {
  const empty = fixture(undefined, undefined);
  assert.deepEqual(empty, {
    delegation: {
      enabled: false,
      mode: "lead",
      modes: packagedModes().modes,
      childSkills: true,
      models: { presets: {}, rolePresets: {} },
      capacity: {
        concurrencyPerProvider: 4,
        byProvider: {},
        maxResidentAgents: 16,
        maxQueuedRuns: 16,
      },
    },
    ui: {
      borderLabels: true,
      beerMugs: false,
      contextUsage: { warningAt: 70, criticalAt: 90, colors: defaultColors },
      cacheHitRate: { warningBelow: 95, criticalBelow: 90, colors: defaultColors },
    },
  });
  assert.deepEqual(fixture(document("# 工作区未指定设置，沿用用户值\n"), document("")), empty);
  assert.equal(fixture(example, undefined).delegation.enabled, false);
  assert.equal(fixture(example, undefined).delegation.models.defaultPreset, "local-team");
  assert.deepEqual(Object.keys(fixture(example, undefined).delegation.modes), [
    "solo",
    "review-first",
    "lead",
  ]);
  assert.equal(fixture(document("ui: { footer: false }"), undefined).ui.footer, false);
});

test("workspace selects a user preset and overrides individual leaves, including false", () => {
  const result = fixture(
    example,
    document(`
delegation:
  enabled: true
  mode: lead
  childSkills: false
  models: { defaultPreset: quick }
ui: { borderLabels: false, beerMugs: true }
`),
  );
  assert.equal(result.delegation.enabled, true);
  assert.equal(result.delegation.models.defaultPreset, "quick");
  assert.equal(result.delegation.models.presets["local-team"].version, "1");
  assert.equal(result.delegation.childSkills, false);
  assert.equal(result.delegation.mode, "lead");
  assert.equal(result.delegation.capacity.maxResidentAgents, 8);
  assert.deepEqual(result.ui, {
    borderLabels: false,
    beerMugs: true,
    contextUsage: { warningAt: 70, criticalAt: 90, colors: { ...defaultColors, normal: "text" } },
    cacheHitRate: { warningBelow: 95, criticalBelow: 90, colors: defaultColors },
    footer: { left: ["model", "context"], right: ["cost", "health"] },
  });
});

test("a one-field workspace edit leaves nondefault sibling values alone", () => {
  const user = document(`delegation: { mode: supervisor, childSkills: false }
ui: { beerMugs: true }`);
  const workspace = document("delegation: { mode: manual }");
  const { delegation, ui } = fixture(user, workspace);
  assert.equal(delegation.mode, "manual");
  assert.equal(delegation.childSkills, false);
  assert.equal(ui.beerMugs, true);
});

test("same-name replacement keeps other presets and takes the replacement's efforts", () => {
  const definition = (provider, effort, lastEffort) =>
    `{version: "1", slots: {d1: {model: ${provider}/1}, d2: {model: ${provider}/2, effort: ${effort}}, d3: {model: ${provider}/3, effort: high}, d4: {model: ${provider}/4}, d5: {model: ${provider}/5${lastEffort ? `, effort: ${lastEffort}` : ""}}}}`;
  const user = document(`
delegation:
  models:
    defaultPreset: team
    presets:
      team: ${definition("user", "low", "high")}
      spare: ${definition("spare", "high")}
`);
  const workspace = document(`
delegation:
  models:
    presets:
      team: ${definition("project", "medium")}
`);
  const { models } = fixture(user, workspace).delegation;
  assert.deepEqual(
    Object.values(models.presets.team.slots).map(({ model }) => model),
    ["project/1", "project/2", "project/3", "project/4", "project/5"],
  );
  assert.equal(models.presets.spare.slots.d1.model, "spare/1");
  assert.equal(slotEffort(models, "team", "d1"), "inherit", "a slot without effort inherits");
  assert.equal(slotEffort(models, "team", "d2"), "medium", "the replacement's effort");
  assert.equal(
    slotEffort(models, "team", "d5"),
    "inherit",
    "the user definition's optional effort is not merged back",
  );
  assert.equal(slotEffort(models, "spare", "d2"), "high", "another preset keeps its efforts");
  assert.throws(
    () =>
      fixture(
        user,
        document(
          "delegation: { models: { presets: { team: { slots: { d2: { model: changed/model } } } } } }",
        ),
      ),
    /workspace.*(?:version|slots|presets)/i,
  );
});

test("a workspace may change the initial selection; off is not a preset, and an unresolved name fails against the merged catalogue", () => {
  const selection = (name) => document(`delegation: {models: {defaultPreset: ${name}}}`);
  assert.equal(fixture(example, selection("quick")).delegation.models.defaultPreset, "quick");
  assert.throws(
    () => fixture(example, selection("off")),
    /workspace settings: delegation\.models\.defaultPreset: invalid or reserved preset name/,
  );
  assert.throws(
    () => fixture(selection("not-defined"), undefined),
    /effective: delegation\.models\.defaultPreset/,
  );
  assert.throws(
    () => fixture(example, selection("toString")),
    /effective: delegation\.models\.defaultPreset/,
  );
});

test("only the current trusted cwd can supply the second layer; never probe ancestors, project JSON, or an untrusted workspace", () => {
  for (const trusted of [false, true]) {
    const reads = [];
    const readText = (path) => {
      reads.push(path);
      return undefined;
    };
    readSettingsFixture({ agentDir, cwd, trusted, readText });
    assert.deepEqual(reads, trusted ? [userPath, workspacePath] : [userPath]);
    assert.throws(
      () =>
        readSettingsFixture({
          agentDir: `${cwd}/.pi`,
          cwd,
          trusted,
          readText() {
            assert.fail("ambiguous paths must not be read");
          },
        }),
      /workspace: settings path equals user path/,
    );
  }
});

test("invalid layers and read errors do not fall back to a lower or more permissive choice", () => {
  assert.throws(
    () =>
      fixture(
        document("delegation: { childSkills: nope }"),
        document("delegation: { childSkills: false }"),
      ),
    /user.*childSkills/i,
  );
  assert.throws(() => fixture(example, document("ui: { footer: false }")), /workspace.*footer/i);
  assert.throws(
    () => fixture(example, document("delegation: { capacity: {} }")),
    /workspace.*capacity/i,
  );
  const failure = new Error("unreadable fixture");
  assert.throws(
    () =>
      readSettingsFixture({
        agentDir,
        cwd,
        trusted: true,
        readText(path) {
          if (path === userPath) return example;
          throw failure;
        },
      }),
    (error) => error === failure,
  );
});
