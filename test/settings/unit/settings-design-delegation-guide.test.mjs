import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";
import {
  resolveDelegationSettings,
  selectRolePresets,
} from "../../../packages/steward/settings/delegation.ts";
import { parseSettingsLayers } from "../../../src/settings/layers.ts";
import { resolveBeerMugs } from "../../../src/settings/ui.ts";
import { parseSettingsDocument } from "../../support/settings-design-document.mjs";
import { guideExample } from "../../support/steward-guide.mjs";

const { resolveRoleSettings } = await createJiti(import.meta.url, { fsCache: false }).import(
  "../../../packages/steward/settings/roles.ts",
);

const { template } = guideExample();
const filled = template
  .replaceAll("ROLE_NAME", "scout")
  .replaceAll("MODEL_ID", "fixture/controlled");

test("the schema and Steward reject an unfilled ROLE_NAME in the guide", () => {
  const user = template.replaceAll("MODEL_ID", "fixture/controlled");
  assert.throws(() => parseSettingsDocument(user, "user"), /roles\.ROLE_NAME:/);
  assert.throws(
    () => resolveRoleSettings(parseSettingsLayers({ user })),
    /delegation\.roles: invalid or reserved role name/,
  );
});

test("the schema and Steward reject an unfilled MODEL_ID in the guide", () => {
  const user = template.replaceAll("ROLE_NAME", "scout");
  assert.throws(() => parseSettingsDocument(user, "user"), /slots\.d1\.model:/);
  assert.throws(
    () => resolveDelegationSettings(parseSettingsLayers({ user }), packagedModes()),
    /slots\.d1\.model: expected an exact provider\/model ID/,
  );
});

test("the filled guide routes a role with no requested tools through starter, Off with the packaged mode", () => {
  const { delegation } = parseSettingsDocument(filled, "user");
  assert.equal(delegation.enabled, false);
  assert.equal(delegation.mode, undefined);
  assert.equal(delegation.modes, undefined);

  const layers = parseSettingsLayers({ user: filled });
  const roles = resolveRoleSettings(layers);
  const { mode, models } = resolveDelegationSettings(layers, packagedModes());
  assert.equal(mode, "lead");
  assert.deepEqual(roles.scout.tools, []);
  assert.equal(models.defaultPreset, "starter");
  assert.deepEqual(selectRolePresets(models, Object.keys(roles)), { scout: "starter" });
  const { version, slots } = models.presets.starter;
  assert.equal(version, "1");
  for (const slot of ["d1", "d2", "d3", "d4", "d5"]) {
    assert.equal(slots[slot].model, "fixture/controlled", slot);
  }
});

test("copying just the delegation section preserves existing user UI settings", () => {
  const existing = "version: 1\nui: { beerMugs: true }\n";
  const section = filled.match(/^delegation:[\s\S]*/m);
  assert.ok(section, "expected a top-level delegation section to copy");
  const user = existing + section[0];
  parseSettingsDocument(user, "user");
  const layers = parseSettingsLayers({ user });
  assert.equal(resolveBeerMugs(layers), true);
  assert.equal(resolveDelegationSettings(layers, packagedModes()).models.defaultPreset, "starter");
});
