import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { resolveDelegationSettings } from "../../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";
import { parseSettingsLayers } from "../../../src/settings/layers.ts";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const { resolveYamlRoute } = await load("../../../packages/steward/runtime/resolve-route.ts");
const { createStewardRouter } = await load("../../../packages/steward/router.ts");

const { models } = resolveDelegationSettings(
  parseSettingsLayers({
    user: `version: 1
delegation:
  models:
    defaultPreset: team
    presets:
      team:
        version: user-v1
        slots:
          d1: { model: user/d1 }
          d2: { model: user/d2 }
          d3: { model: user/d3, effort: high }
          d4: { model: user/d4 }
          d5: { model: user/d5 }`,
    workspace: `version: 1
delegation:
  models:
    presets:
      team:
        version: workspace-v2
        slots:
          d1: { model: local/family/d1, effort: minimal }
          d2: { model: local/family/d2, effort: low }
          d3: { model: local/family/d3 }
          d4: { model: local/family/d4 }
          d5: { model: local/family/d5, effort: off }`,
  }),
  packagedModes(),
);
const model = (rating, extra) => ({ provider: "local", id: `family/d${rating}`, ...extra });

test("YAML routing uses the selected slot and the merged YAML effort policy only", () => {
  const before = structuredClone(models);
  const cases = [
    [1, undefined, ["minimal"], "minimal"], // The workspace definition replaces the user's, efforts included.
    [2, undefined, ["low"], "low"],
    [3, "medium", ["low", "medium", "high"], "medium"], // Omission inherits, replacing user high.
    [4, "medium", ["max", "high", "low", "future", "high"], "high"], // Maps upward.
    [5, "high", ["off"], "off"], // A fixed effort ignores the parent.
  ];
  for (const [rating, parent, supported, thinking] of cases) {
    const physical = model(rating);
    // The other four slots have no registered model. No need to resolve them.
    const resolved = resolveYamlRoute(models, "scout", rating, parent, [physical], (selected) => {
      assert.equal(selected, physical);
      return supported;
    });
    assert.deepEqual(resolved, {
      provider: physical.provider,
      model: physical.id,
      thinking,
    });
  }
  assert.deepEqual(models, before);
});

test("YAML routing refuses a role without a preset, stale defaults and invalid difficulty before model lookup", () => {
  const noLookup = () => assert.fail("must not query thinking support");
  const noModels = new Proxy([], { get: () => assert.fail("must not consult the catalogue") });
  assert.throws(
    () =>
      resolveYamlRoute(
        resolveDelegationSettings({}, packagedModes()).models,
        "scout",
        3,
        "low",
        noModels,
        noLookup,
      ),
    /defaultPreset: required for role scout, which has no role preset/,
  );
  assert.throws(
    () =>
      resolveYamlRoute(
        { ...models, defaultPreset: "absent" },
        "scout",
        3,
        "low",
        noModels,
        noLookup,
      ),
    /defaultPreset: does not name a defined preset/,
  );
  for (const rating of [0, 6, 1.5, "3", NaN]) {
    assert.throws(() => resolveYamlRoute(models, "scout", rating, "low", noModels, noLookup), {
      code: "INVALID_DIFFICULTY",
    });
  }
});

test("each role routes through its own preset, else the default", () => {
  const cheap = structuredClone(models.presets.team);
  cheap.version = "cheap-v1";
  for (const slot of Object.keys(cheap.slots)) cheap.slots[slot] = { model: `cheap/${slot}` };
  const roleModels = {
    ...models,
    presets: { ...models.presets, cheap },
    rolePresets: { scout: "cheap" },
  };
  const physical = { provider: "cheap", id: "d3" };
  const route = (role, catalogue) =>
    resolveYamlRoute(roleModels, role, 3, "low", catalogue, () => ["low"]);
  const catalogue = [model(3), physical];
  assert.deepEqual(route("scout", catalogue), {
    provider: "cheap",
    model: "d3",
    thinking: "low",
  });
  assert.equal(route("worker", catalogue).model, "family/d3");
  assert.throws(() => route("scout", [model(3)]), { code: "PRESET_MODEL_UNAVAILABLE" });
});

test("YAML routing refuses missing, approximate, ambiguous and virtual models", () => {
  const noLookup = () => assert.fail("must not query thinking support");
  for (const catalogue of [
    [],
    [model(2), model(3, { provider: "Local" }), model(3, { id: "family/D3" })],
    [model(3), model(3, { api: "pi-virtual" })],
    [model(3, { api: "pi-virtual" })],
  ]) {
    const virtual = catalogue.length === 1;
    assert.throws(
      () => resolveYamlRoute(models, "scout", 3, "low", catalogue, noLookup),
      (error) => {
        assert.equal(error.code, "PRESET_MODEL_UNAVAILABLE");
        assert.equal(error.details.reason, virtual ? "virtual_model" : undefined);
        assert.equal(error.details.difficulty, 3);
        return true;
      },
    );
  }
});

test("inherited thinking caps at the highest enabled level and never maps across Off", () => {
  const inherit = (parent, supported) =>
    resolveYamlRoute(models, "scout", 4, parent, [model(4)], () => supported);
  assert.equal(inherit("max", ["off", "xhigh", "low"]).thinking, "xhigh");
  assert.equal(inherit("off", ["off", "max"]).thinking, "off");
  for (const [parent, supported, reason] of [
    ["off", ["high"], "off_unsupported"],
    ["high", ["off", "future"], "no_supported_thinking_level"],
    ["high", ["future"], "no_supported_thinking_level"],
  ]) {
    assert.throws(
      () => inherit(parent, supported),
      (error) => error.code === "THINKING_INCOMPATIBLE" && error.details.reason === reason,
    );
  }
  assert.throws(() => inherit(undefined, ["off"]), { code: "PARENT_THINKING_UNAVAILABLE" });
  assert.throws(
    () => resolveYamlRoute(models, "scout", 1, "off", [model(1)], () => ["low", "max", "off"]),
    (error) =>
      error.code === "THINKING_INCOMPATIBLE" && error.details.reason === "fixed_effort_unsupported",
  );
});

test("the Steward router maps a rating to the role's model and reports the public field", () => {
  const router = createStewardRouter({ models, mode: "lead" });
  const physical = { ...model(5), api: "fixture", reasoning: false };
  const request = (fields) => ({
    role: "scout",
    fields,
    parentThinking: "high",
    parentModel: undefined,
    models: [physical],
  });
  // Every saved role has a preset, so the router never hides one.
  assert.equal(router.routable, undefined);
  assert.deepEqual(router.route(request({ reasoning_difficulty: 5 })), {
    provider: "local",
    model: "family/d5",
    thinking: "off",
    fields: { difficulty: 5 },
  });
  assert.throws(
    () => router.route(request({})),
    (error) => error.code === "INVALID_DIFFICULTY" && error.details.key === "reasoning_difficulty",
  );
});
