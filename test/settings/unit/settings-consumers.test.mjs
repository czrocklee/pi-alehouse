import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import {
  resolveDelegationSettings,
  selectFreshPreset,
  selectRolePresets,
} from "../../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";
import { resolveFooterSettings } from "../../../packages/lantern/settings/footer.ts";
import { parseSettingsLayers } from "../../../src/settings/layers.ts";
import {
  DEFAULT_USAGE_THRESHOLDS,
  resolveBeerMugs,
  resolvePanelAppearance,
  resolveUsageThresholds,
} from "../../../src/settings/ui.ts";
import { readSettingsFiles } from "../../../src/shared/settings-files.mjs";

const { resolveRoleSettings } = await createJiti(import.meta.url, { fsCache: false }).import(
  "../../../packages/steward/settings/roles.ts",
);

const text = (fields) => (fields === undefined ? undefined : `version: 1\n${fields}\n`);
const layers = (user, workspace) =>
  parseSettingsLayers({ user: text(user), workspace: text(workspace) });

test("a fresh consumer can read the two admitted files without creating settings or changing either layer", (t) => {
  const root = mkdtempSync(join(tmpdir(), "alehouse-yaml-projections-"));
  t.after(() => rmSync(root, { recursive: true }));
  const agentDir = join(root, "user"),
    cwd = join(root, "workspace");
  mkdirSync(agentDir);
  mkdirSync(join(cwd, ".pi"), { recursive: true });
  const load = (projectTrusted) =>
    parseSettingsLayers(readSettingsFiles({ agentDir, cwd, projectTrusted }));
  const absent = load(true);
  assert.equal(resolveDelegationSettings(absent, packagedModes()).enabled, false);
  assert.equal(
    selectFreshPreset(resolveDelegationSettings(absent, packagedModes()).models),
    undefined,
  );
  assert.equal(resolveFooterSettings(absent), undefined);
  assert.deepEqual(resolvePanelAppearance(absent), { borderLabels: true });
  assert.equal(resolveBeerMugs(absent), false);
  assert.deepEqual(readdirSync(agentDir), []);
  assert.deepEqual(readdirSync(join(cwd, ".pi")), []);

  const userPath = join(agentDir, "alehouse.yaml"),
    workspacePath = join(cwd, ".pi/alehouse.yaml");
  const user = readFileSync(
    new URL("../../../docs/reference/settings/alehouse.example.yaml", import.meta.url),
    "utf8",
  );
  const workspace = text(
    "delegation: {enabled: true, models: {defaultPreset: quick}, childSkills: false}\nui: {borderLabels: false}",
  );
  writeFileSync(userPath, user);
  writeFileSync(workspacePath, workspace);
  const trusted = load(true),
    withheld = load(false);
  assert.equal(resolveDelegationSettings(trusted, packagedModes()).enabled, true);
  assert.equal(resolveDelegationSettings(withheld, packagedModes()).enabled, false);
  assert.equal(
    selectFreshPreset(resolveDelegationSettings(trusted, packagedModes()).models),
    "quick",
  );
  assert.equal(
    selectFreshPreset(resolveDelegationSettings(withheld, packagedModes()).models),
    "local-team",
  );
  assert.equal(resolveDelegationSettings(trusted, packagedModes()).childSkills, false);
  // Only the reviewer follows the default when it changes.
  const rolePresets = (layers) =>
    selectRolePresets(
      resolveDelegationSettings(layers, packagedModes()).models,
      Object.keys(resolveRoleSettings(layers)),
    );
  assert.deepEqual(rolePresets(trusted), { scout: "quick", reviewer: "quick" });
  assert.deepEqual(rolePresets(withheld), { scout: "quick", reviewer: "local-team" });
  assert.equal(resolvePanelAppearance(trusted).borderLabels, false);
  assert.equal(resolvePanelAppearance(withheld).borderLabels, true);
  assert.deepEqual(resolveFooterSettings(trusted), {
    left: ["model", "context"],
    right: ["cost", "health"],
  });
  assert.equal(readFileSync(userPath, "utf8"), user);
  assert.equal(readFileSync(workspacePath, "utf8"), workspace);
});

test("one invalid envelope rejects the pair before any startup choice is available", () => {
  const valid = text("ui: {borderLabels: false}");
  for (const invalid of [
    "",
    "---",
    "version: '1'",
    "version: 1\nmodules: []",
    "version: 1\napproval: {onStart: confirm-yolo}",
    "version: 1\nui: {footer: &recipe false}",
    "version: 1\ndelegation: {unconsumed: 1.00000000000000001}", // lossy integer even in an inactive section
    "version: 1\n---\nversion: 1",
  ]) {
    for (const scope of ["user", "workspace"]) {
      assert.throws(
        () => parseSettingsLayers({ user: valid, workspace: valid, [scope]: invalid }),
        new RegExp(scope),
      );
    }
  }
});

test("consumer errors do not erase another consumer's valid settings", () => {
  const badFooter = layers(
    "ui: {footer: {left: [model], right: [model]}, borderLabels: false, beerMugs: true}\ndelegation: {mode: manual}",
  );
  assert.throws(() => resolveFooterSettings(badFooter), /user.*ui\.footer/);
  assert.equal(resolveDelegationSettings(badFooter, packagedModes()).mode, "manual");
  assert.equal(resolvePanelAppearance(badFooter).borderLabels, false);
  assert.equal(resolveBeerMugs(badFooter), true);

  const badRouting = layers("delegation: {models: {presets: []}}\nui: {footer: false}");
  assert.equal(resolveFooterSettings(badRouting), false);
  assert.throws(() => resolveDelegationSettings(badRouting, packagedModes()), /user.*models/);
  const unresolved = layers(
    "delegation: {models: {defaultPreset: missing}}\nui: {footer: {left: [], right: [model]}}",
  );
  assert.deepEqual(resolveFooterSettings(unresolved), { left: [], right: ["model"] });
  assert.throws(
    () => selectFreshPreset(resolveDelegationSettings(unresolved, packagedModes()).models),
    /defaultPreset/,
  );
});

test("validate authored UI settings even when the other layer supplies a valid override", () => {
  const input = layers("ui: {beerMugs: true, borderLabels: false}", "ui: {beerMugs: false}");
  assert.deepEqual(resolvePanelAppearance(input), { borderLabels: false });
  assert.equal(resolveBeerMugs(input), false);
  for (const scope of ["user", "workspace"]) {
    for (const [bad, resolve, reason] of [
      ["ui: null", resolvePanelAppearance, /ui:/],
      ["ui: {borderLabels: 'false'}", resolvePanelAppearance, /borderLabels/],
      ["ui: {beerMugs: 'false'}", resolveBeerMugs, /beerMugs/],
      ["ui: {extra: secret}", resolveFooterSettings, /ui:/],
    ]) {
      const ok = "ui: {beerMugs: false, borderLabels: true}";
      const pair = scope === "user" ? layers(bad, ok) : layers(ok, bad);
      assert.throws(
        () => resolve(pair),
        (err) => err.message.startsWith(scope) && reason.test(err.message),
      );
    }
  }
});

test("usage groups fill omitted leaves independently and accept inclusive percentage limits", () => {
  for (const input of [layers(), layers("ui: {contextUsage: {}, cacheHitRate: {colors: {}}}")]) {
    assert.deepEqual(resolveUsageThresholds(input), {
      thresholds: DEFAULT_USAGE_THRESHOLDS,
      warnings: [],
    });
  }
  const input = layers(`ui:
  contextUsage: {warningAt: 0, criticalAt: 100, colors: {warning: error, critical: warning}}
  cacheHitRate: {warningBelow: 100, criticalBelow: 0, colors: {normal: dim}}`);
  assert.deepEqual(resolveUsageThresholds(input), {
    thresholds: {
      contextUsage: {
        warningAt: 0,
        criticalAt: 100,
        colors: { normal: "success", warning: "error", critical: "warning" },
      },
      cacheHitRate: {
        warningBelow: 100,
        criticalBelow: 0,
        colors: { normal: "dim", warning: "warning", critical: "error" },
      },
    },
    warnings: [],
  });
});

test("bad usage settings warn without echoing input or discarding valid siblings", () => {
  const contextUsage = {
    warningAt: 89,
    criticalAt: 90,
    colors: { normal: "text", warning: "warning", critical: "error" },
  };
  const cacheHitRate = {
    warningBelow: 95,
    criticalBelow: 94,
    colors: { normal: "success", warning: "warning", critical: "accent" },
  };
  for (const [key, value, reason] of [
    ["contextUsage", null, /mapping/],
    ["cacheHitRate", [], /mapping/],
    ["contextUsage", { PRIVATE_FIXTURE: 33 }, /unknown field/],
    ["cacheHitRate", { colors: null }, /colors.*mapping/],
    ["contextUsage", { colors: { PRIVATE_FIXTURE: "text" } }, /colors.*unknown field/],
    [
      "cacheHitRate",
      { warningBelow: 99, colors: { warning: "PRIVATE_FIXTURE", critical: "text" } },
      /colors\.warning.*Pi usage color/,
    ],
    ["contextUsage", { colors: { normal: null } }, /colors\.normal.*Pi usage color/],
    ["contextUsage", { warningAt: "70" }, /warningAt.*integer/],
    ["contextUsage", { criticalAt: 101 }, /criticalAt.*integer/],
    ["cacheHitRate", { warningBelow: 91.5 }, /warningBelow.*integer/],
    ["cacheHitRate", { criticalBelow: -1 }, /criticalBelow.*integer/],
    ["contextUsage", { warningAt: 90, colors: { normal: "text" } }, /warningAt.*less.*criticalAt/],
    ["contextUsage", { criticalAt: 69 }, /warningAt.*less.*criticalAt/],
    ["cacheHitRate", { warningBelow: 90 }, /warningBelow.*greater.*criticalBelow/],
    [
      "cacheHitRate",
      { criticalBelow: 96, colors: { warning: "muted" } },
      /warningBelow.*greater.*criticalBelow/,
    ],
  ]) {
    const ui = {
      contextUsage: { warningAt: 89, colors: { normal: "text" } },
      cacheHitRate: { criticalBelow: 94, colors: { critical: "accent" } },
      [key]: value,
    };
    const { thresholds, warnings } = resolveUsageThresholds(layers(`ui: ${JSON.stringify(ui)}`));
    assert.deepEqual(thresholds, {
      contextUsage,
      cacheHitRate,
      [key]: DEFAULT_USAGE_THRESHOLDS[key],
    });
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0].startsWith(`user settings: ui.${key}`));
    assert.match(warnings[0], reason);
    assert.match(warnings[0], /defaults/);
    assert.doesNotMatch(warnings[0], /PRIVATE_FIXTURE/);
  }
});

test("workspace presence resets only the named usage groups, even over valid user values", () => {
  const user =
    "ui: {contextUsage: {warningAt: 60}, cacheHitRate: {colors: {warning: muted}}, footer: false, beerMugs: true, borderLabels: false}\ndelegation: {mode: manual}";
  for (const key of ["contextUsage", "cacheHitRate"]) {
    for (const value of ["null", "{}", "false", "{colors: {critical: text}}"]) {
      const input = layers(user, `ui: {${key}: ${value}}`);
      assert.deepEqual(resolveUsageThresholds(input), {
        thresholds: {
          contextUsage: {
            warningAt: 60,
            criticalAt: 90,
            colors: { normal: "success", warning: "warning", critical: "error" },
          },
          cacheHitRate: {
            warningBelow: 95,
            criticalBelow: 90,
            colors: { normal: "success", warning: "muted", critical: "error" },
          },
          [key]: DEFAULT_USAGE_THRESHOLDS[key],
        },
        warnings: [
          `workspace settings: ui.${key}: field is user-only; using defaults for ui.${key}`,
        ],
      });
    }
  }
  const input = layers(user, "ui: {contextUsage: {}, cacheHitRate: {}}");
  assert.equal(resolveUsageThresholds(input).warnings.length, 2);
  assert.equal(resolveFooterSettings(input), false);
  assert.equal(resolveBeerMugs(input), true);
  assert.deepEqual(resolvePanelAppearance(input), { borderLabels: false });
  assert.equal(resolveDelegationSettings(input, packagedModes()).mode, "manual");
});

test("usage distinguishes an invalid outer ui from unrelated flag errors", () => {
  for (const [input, uiError] of [
    [layers("ui: null"), "user settings: ui: expected a mapping"],
    [
      layers("ui: {contextUsage: {warningAt: 20}}", "ui: {extra: true}"),
      "workspace settings: ui: unknown field",
    ],
  ]) {
    assert.throws(() => resolvePanelAppearance(input), /ui:/);
    assert.deepEqual(resolveUsageThresholds(input), {
      thresholds: DEFAULT_USAGE_THRESHOLDS,
      warnings: [],
      uiError,
    });
  }
  const input = layers(
    "ui: {footer: null, beerMugs: null, borderLabels: null, contextUsage: {warningAt: 20}}\ndelegation: false",
  );
  assert.equal(resolveUsageThresholds(input).thresholds.contextUsage.warningAt, 20);
});

test("workspace cannot choose a footer, even false; footer ignores panel choices, not unknown ui keys", () => {
  const user = "ui: {footer: {left: [status:build], right: []}}";
  for (const value of ["false", "null", "{}", "{left: [], right: [health]}"]) {
    assert.throws(
      () => resolveFooterSettings(layers(user, `ui: {footer: ${value}}`)),
      /workspace.*ui\.footer.*user-only/,
    );
  }
  const panelError = layers(user, "ui: {borderLabels: null}");
  assert.deepEqual(resolveFooterSettings(panelError), { left: ["status:build"], right: [] });
  assert.throws(() => resolvePanelAppearance(panelError), /workspace.*borderLabels/);
  const privateValue = "PRIVATE_FIXTURE";
  for (const part of [privateValue, "status:approval", '"status:a\\u200Db"']) {
    assert.throws(
      () => resolveFooterSettings(layers(`ui: {footer: {left: [], right: [${part}]}}`)),
      (err) => /user.*ui\.footer/.test(err.message) && !err.message.includes(privateValue),
    );
  }
});
