import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveCapacitySettings,
  resolveDelegationBehavior,
  resolveDelegationSettings,
  selectFreshPreset,
  selectRolePreset,
  selectRolePresets,
  slotEffort,
  workGuideline,
} from "../../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";

const envelope = (delegation) =>
  delegation === undefined ? { version: 1 } : { version: 1, delegation };
const layers = (user, workspace) => ({ user: envelope(user), workspace: envelope(workspace) });
const resolve = (user, workspace) =>
  resolveDelegationSettings(layers(user, workspace), packagedModes());
const definition = (provider = "local", version = "1") => ({
  version,
  slots: Object.fromEntries(
    ["d1", "d2", "d3", "d4", "d5"].map((slot) => [slot, { model: `${provider}/family/${slot}` }]),
  ),
});
const withDefinition = (preset) => ({ models: { presets: { team: preset } } });

const defaults = {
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
};

test("absent delegation is Off; UI is not consulted", () => {
  assert.deepEqual(resolveDelegationSettings({}, packagedModes()), defaults);
  assert.deepEqual(resolve({}, {}), defaults);
  assert.deepEqual(
    resolveDelegationSettings(
      {
        user: { version: 1, ui: { footer: "invalid" } },
        workspace: { version: 1, ui: { footer: false } },
      },
      packagedModes(),
    ),
    defaults,
  );
  assert.equal(selectFreshPreset(resolve().models), undefined);
});

test("scalar precedence is by presence, and workspace may select a user definition or the switch", () => {
  const user = {
    enabled: true,
    mode: "supervisor",
    childSkills: true,
    models: { defaultPreset: "not-defined", presets: { team: definition() } },
    capacity: { concurrencyPerProvider: 7, maxResidentAgents: 8 },
  };
  const result = resolve(user, {
    mode: "manual",
    childSkills: false,
    models: { defaultPreset: "team" },
  });
  assert.equal(result.enabled, true);
  assert.equal(result.mode, "manual");
  assert.equal(result.childSkills, false);
  assert.equal(selectFreshPreset(result.models), "team");
  assert.deepEqual(result.capacity, {
    ...defaults.capacity,
    concurrencyPerProvider: 7,
    maxResidentAgents: 8,
  });
  assert.equal(resolve(user, { enabled: false }).enabled, false);
  assert.equal(resolve({ ...user, enabled: false }, { enabled: true }).enabled, true);
  for (const enabled of ["true", 1, null]) {
    for (const [scope, pair] of [
      ["user", [{ enabled }, {}]],
      ["workspace", [{}, { enabled }]],
    ]) {
      assert.throws(
        () => resolve(...pair),
        new RegExp(`${scope} settings: delegation\\.enabled: expected a boolean`),
      );
    }
  }
});

test("catalogue validation leaves startup membership for the fresh selection step", () => {
  const user = {
    models: {
      defaultPreset: "Team",
      presets: { team: definition() },
    },
  };
  const { models } = resolve(user);
  assert.equal(models.defaultPreset, "Team");
  assert.equal(models.presets.team.version, "1");
  assert.throws(() => selectFreshPreset(models), {
    message: "effective: delegation.models.defaultPreset: does not name a defined preset",
  });

  const lookalike = resolve({ models: { defaultPreset: "toString" } }).models;
  assert.throws(() => selectFreshPreset(lookalike), /does not name a defined preset/);
  assert.throws(() => slotEffort(lookalike, "toString", "d1"), /preset is not defined/);
  const actual = resolve({
    models: { defaultPreset: "toString", presets: { toString: definition() } },
  }).models;
  assert.equal(selectFreshPreset(actual), "toString");
  assert.equal(slotEffort(actual, "toString", "d1"), "inherit");
});

test("a workspace preset replaces the whole same-name user preset, efforts included", () => {
  const oldTeam = definition("user", "old");
  oldTeam.slots.d5.effort = "max";
  const newTeam = definition("project", "new");
  newTeam.slots.d2.effort = "medium";
  const spare = definition();
  spare.slots.d4.effort = "low";
  const { models } = resolve(
    {
      models: { defaultPreset: "team", presets: { team: oldTeam, spare, toString: definition() } },
    },
    { models: { presets: { team: newTeam, other: definition("other") } } },
  );
  assert.deepEqual(models.presets.team, newTeam);
  assert.deepEqual(Object.keys(models.presets).sort(), ["other", "spare", "team", "toString"]);
  assert.equal(slotEffort(models, "team", "d2"), "medium");
  assert.equal(
    slotEffort(models, "team", "d5"),
    "inherit",
    "the user's effort went with its definition",
  );
  assert.equal(slotEffort(models, "spare", "d4"), "low");
  assert.equal(slotEffort(models, "toString", "d4"), "inherit");
});

test("settings inspection validates both complete model sections, including unused default preset names", () => {
  const valid = {
    models: {
      defaultPreset: "team",
      presets: { team: definition() },
    },
  };
  for (const [bad, field] of [
    [null, "delegation"],
    [[], "delegation"],
    [{ unknown: false }, "delegation"],
    [{ models: null }, "delegation.models"],
    [{ models: { defaultPreset: "constructor" } }, "delegation.models.defaultPreset"],
    [{ models: { defaultPreset: "off" } }, "delegation.models.defaultPreset"],
    [withDefinition({ version: "v", slots: {} }), "delegation.models.presets.*.slots.d1"],
    [{ models: { effortOverrides: {} } }, "delegation.models"],
  ]) {
    for (const [scope, pair] of [
      ["user", layers(bad, valid)],
      ["workspace", layers(valid, bad)],
    ]) {
      assert.throws(
        () => resolveDelegationBehavior(pair, packagedModes()),
        (error) => error.message.startsWith(`${scope} settings: ${field}:`),
      );
    }
  }
});

test("settings inspection can show delegation behavior even when admission rejects workspace capacity", () => {
  const pair = layers(
    { mode: "manual", models: { defaultPreset: "team", presets: { team: definition() } } },
    { capacity: { maxQueuedRuns: 5 } },
  );
  const refusal = /workspace settings: delegation\.capacity: field is user-only/;
  assert.throws(() => resolveCapacitySettings(pair), refusal);
  assert.throws(() => resolveDelegationSettings(pair, packagedModes()), refusal);
  const { mode, models } = resolveDelegationBehavior(pair, packagedModes());
  assert.equal(mode, "manual");
  assert.equal(selectFreshPreset(models), "team");
});

test("full delegation keeps validation order when multiple inputs are invalid", () => {
  const badDefault = { defaultPreset: "constructor" };
  for (const [user, workspace, message] of [
    [
      { mode: false, models: badDefault, capacity: null },
      { capacity: false },
      "user settings: delegation.mode: invalid or reserved mode name",
    ],
    [
      { models: badDefault, capacity: null },
      { capacity: false },
      "user settings: delegation.models.defaultPreset: invalid or reserved preset name",
    ],
    [
      { capacity: null },
      { capacity: false },
      "user settings: delegation.capacity: expected a mapping",
    ],
    [
      {},
      { capacity: false, mode: false, models: badDefault },
      "workspace settings: delegation.capacity: field is user-only",
    ],
  ]) {
    assert.throws(() => resolve(user, workspace), { message });
  }
});

test("winning definitions and capacity maps are detached from both inputs", () => {
  const user = {
    models: { presets: { spare: definition() } },
    capacity: { byProvider: { local: 2 } },
  };
  const workspace = {
    models: { presets: { team: definition() } },
  };
  const before = structuredClone([user, workspace]);
  const first = resolve(user, workspace);
  const second = resolve(user, workspace);
  first.models.presets.spare.slots.d1.model = "changed/id";
  first.models.presets.team.version = "changed";
  first.capacity.byProvider.local = 3;
  assert.deepEqual([user, workspace], before);
  assert.deepEqual(second, resolve(...before));

  user.models.presets.spare.slots.d1.model = "later/id";
  workspace.models.presets.team.slots.d1.effort = "off";
  assert.deepEqual(second, resolve(...before));
});

test("invalid layers fail even when the other layer would mask their values", () => {
  assert.throws(
    () => resolve({ childSkills: "false" }, { childSkills: false }),
    /user settings: delegation\.childSkills:/,
  );
  assert.throws(
    () => resolve({ mode: "lead" }, { mode: null }),
    /workspace settings: delegation\.mode:/,
  );
  assert.throws(
    () =>
      resolve({ models: { defaultPreset: "constructor" } }, { models: { defaultPreset: "off" } }),
    /user settings: delegation\.models\.defaultPreset:/,
  );
  assert.throws(
    () =>
      resolve(withDefinition({ version: "incomplete", slots: {} }), withDefinition(definition())),
    /user settings: delegation\.models\.presets\.\*\.slots\.d1:/,
  );
  assert.throws(
    () =>
      resolve(withDefinition(definition()), withDefinition({ version: "incomplete", slots: {} })),
    /workspace settings: delegation\.models\.presets\.\*\.slots\.d1:/,
  );
  for (const capacity of [{}, null, false, { maxQueuedRuns: 4 }]) {
    assert.throws(() => resolve({}, { capacity }), {
      message: "workspace settings: delegation.capacity: field is user-only",
    });
  }
});

test("closed delegation records reject unknown, missing, null and array shapes", () => {
  for (const [section, at] of [
    [null, "delegation"],
    [[], "delegation"],
    [{ theme: {} }, "delegation"],
    [{ eagerness: "balanced" }, "delegation"],
    [{ models: null }, "delegation.models"],
    [{ models: { presets: [] } }, "delegation.models.presets"],
    [{ models: { effortOverrides: null } }, "delegation.models"],
    [withDefinition({ slots: definition().slots }), "delegation.models.presets.*.version"],
    [withDefinition({ version: "1" }), "delegation.models.presets.*.slots"],
    [withDefinition({ ...definition(), models: {} }), "delegation.models.presets.*"],
    [
      withDefinition({ version: "1", slots: { ...definition().slots, d6: {} } }),
      "delegation.models.presets.*.slots",
    ],
    [
      withDefinition({ version: "1", slots: { ...definition().slots, d1: {} } }),
      "delegation.models.presets.*.slots.d1.model",
    ],
    [
      withDefinition({
        version: "1",
        slots: { ...definition().slots, d3: { model: "local/m", effort: null } },
      }),
      "delegation.models.presets.*.slots.d3.effort",
    ],
    [
      withDefinition({
        version: "1",
        slots: { ...definition().slots, d3: { model: "local/m", thinking: "high" } },
      }),
      "delegation.models.presets.*.slots.d3",
    ],
    [
      withDefinition({
        version: "1",
        slots: { ...definition().slots, d1: { model: "local/m", effort: "unsupported" } },
      }),
      "delegation.models.presets.*.slots.d1.effort",
    ],
    [{ capacity: { concurrency: 2 } }, "delegation.capacity"],
    [{ capacity: { byProvider: [] } }, "delegation.capacity.byProvider"],
  ]) {
    assert.throws(
      () => resolve(section),
      (error) => error.message.startsWith(`user settings: ${at}:`),
    );
  }
});

test("preset names are exact bounded ASCII and exclude reserved keys", () => {
  const name = `T${"a".repeat(60)}-._`;
  const { models } = resolve({
    models: { defaultPreset: name, presets: { [name]: definition() } },
  });
  assert.equal(selectFreshPreset(models), name);
  for (const bad of [
    "",
    "bad name",
    "équipe",
    "_team",
    "team\n",
    `${name}x`,
    "constructor",
    "prototype",
    "__proto__",
    "<<",
    "on",
    "off",
    "settings",
  ]) {
    assert.throws(
      () => resolve({ models: { presets: { [bad]: definition() } } }),
      /user settings: delegation\.models\.presets:/,
    );
    assert.throws(
      () => resolve({}, { models: { presets: { [bad]: definition() } } }),
      /workspace settings: delegation\.models\.presets:/,
    );
  }
});

test("version and physical model spelling enforce real UTF-16 bounds and Unicode categories", () => {
  const preset = definition("p", "😀".repeat(32));
  preset.slots.d1.model = `p/${"😀".repeat(127)}`;
  assert.deepEqual(resolve(withDefinition(preset)).models.presets.team, preset);
  for (const version of [
    "",
    1,
    "😀".repeat(33),
    "v\u200d",
    "v\u0000",
    "v\ue000",
    "v\u0378",
    "v\ud800",
  ]) {
    assert.throws(
      () => resolve(withDefinition({ ...preset, version })),
      /delegation\.models\.presets\.\*\.version:/,
    );
  }
  for (const model of [
    "local",
    "local/",
    "/m",
    "-local/m",
    "é/m",
    "local/m*",
    "local/m?",
    "local/m\n",
    "local/ m",
    "local/\u00a0m",
    "local/m\u200d",
    "local/m\u0000",
    "local/m\ue000",
    "local/m\u0378",
    "local/m\ud800",
    `${preset.slots.d1.model}x`,
  ]) {
    const bad = { ...preset, slots: { ...preset.slots, d1: { model } } };
    assert.throws(
      () => resolve(withDefinition(bad)),
      /delegation\.models\.presets\.\*\.slots\.d1\.model:/,
    );
  }
});

test("capacity accepts exact provider keys and only positive safe integers within Owner bounds", () => {
  const byProvider = {
    toString: 2,
    hasOwnProperty: 3,
    __defineGetter__: 4,
    "provider/segment": 5,
    " literal*? ": 6,
    Local: 7,
    local: Number.MAX_SAFE_INTEGER,
  };
  const capacity = {
    byProvider,
    concurrencyPerProvider: Number.MAX_SAFE_INTEGER,
    maxQueuedRuns: Number.MAX_SAFE_INTEGER,
    maxResidentAgents: 16,
  };
  assert.deepEqual(resolve({ capacity }).capacity, capacity);
  for (const key of ["", "__proto__", "constructor", "prototype", "<<"]) {
    assert.throws(
      () => resolve({ capacity: { byProvider: { [key]: 2 } } }),
      /user settings: delegation\.capacity\.byProvider:/,
    );
  }
  for (const limit of [0, -1, 1.5, "2", false, null, Number.MAX_SAFE_INTEGER + 1]) {
    for (const field of ["concurrencyPerProvider", "maxResidentAgents", "maxQueuedRuns"]) {
      assert.throws(
        () => resolve({ capacity: { [field]: limit } }),
        (error) => error.message.startsWith(`user settings: delegation.capacity.${field}:`),
      );
    }
    assert.throws(
      () => resolve({ capacity: { byProvider: { local: limit } } }),
      /user settings: delegation\.capacity\.byProvider\.\*:/,
    );
  }
  assert.throws(
    () => resolve({ capacity: { maxResidentAgents: 17 } }),
    /user settings: delegation\.capacity\.maxResidentAgents:/,
  );
});

test("diagnostics contain only known fields and scope, not user keys or values", () => {
  const key = "secret-provider\u001b\n";
  assert.throws(() => resolve({ capacity: { byProvider: { [key]: "secret-limit" } } }), {
    message: `user settings: delegation.capacity.byProvider.*: expected an integer from 1 to ${Number.MAX_SAFE_INTEGER}`,
  });
  assert.throws(
    () =>
      resolve(
        {},
        {
          models: {
            presets: {
              "secret-catalogue": { version: "secret-version", slots: { "secret-slot": {} } },
            },
          },
        },
      ),
    {
      message: "workspace settings: delegation.models.presets.*.slots: unknown field",
    },
  );
});

test("role presets are user-only choices of a defined preset, else the default", () => {
  const user = {
    models: {
      defaultPreset: "team",
      presets: { team: definition(), cheap: definition("cheap") },
      rolePresets: { scout: "cheap", reviewer: "team" },
    },
  };
  const { models } = resolve(user, { models: { defaultPreset: "cheap" } });
  assert.deepEqual(models.rolePresets, { scout: "cheap", reviewer: "team" });
  assert.equal(selectRolePreset(models, "scout"), "cheap");
  assert.equal(selectRolePreset(models, "reviewer"), "team");
  // The workspace may still change the default for roles without a choice.
  assert.equal(selectRolePreset(models, "worker"), "cheap");
  assert.deepEqual(selectRolePresets(models, ["worker", "scout", "reviewer"]), {
    worker: "cheap",
    scout: "cheap",
    reviewer: "team",
  });
  // The returned choices are detached from the input.
  models.rolePresets.scout = "team";
  assert.equal(user.models.rolePresets.scout, "cheap");

  assert.throws(
    () => resolve({}, { models: { rolePresets: {} } }),
    /^Error: workspace settings: delegation\.models\.rolePresets: field is user-only$/,
  );
  assert.throws(
    () =>
      resolveDelegationBehavior(
        layers({}, { models: { rolePresets: { scout: "team" } } }),
        packagedModes(),
      ),
    /workspace settings: delegation\.models\.rolePresets: field is user-only/,
  );
  for (const [rolePresets, message] of [
    [[], /rolePresets: expected a mapping/],
    [{ Scout: "team" }, /rolePresets: invalid or reserved role name/],
    [{ toString: "team" }, /rolePresets: invalid or reserved role name/],
    [{ scout: "constructor" }, /rolePresets\.\*: invalid or reserved preset name/],
    [{ scout: null }, /rolePresets\.\*: invalid or reserved preset name/],
    [{ scout: "off" }, /rolePresets\.\*: invalid or reserved preset name/],
  ])
    assert.throws(() => resolve({ models: { rolePresets } }), message);
});

test("role presets must name defined roles and presets, and the default must resolve too", () => {
  const models = (rolePresets, defaultPreset = "team") =>
    resolve({ models: { defaultPreset, presets: { team: definition() }, rolePresets } }).models;
  assert.throws(
    () => selectRolePresets(models({ ghost: "team" }), ["scout"]),
    /^Error: effective: delegation\.models\.rolePresets: names an undefined role$/,
  );
  assert.throws(
    () => selectRolePresets(models({ scout: "missing" }), ["scout"]),
    /^Error: effective: delegation\.models\.rolePresets: does not name a defined preset$/,
  );
  assert.throws(
    () => selectRolePreset(models({ scout: "team" }, "missing"), "scout"),
    /defaultPreset: does not name a defined preset/,
  );
  assert.deepEqual(selectRolePresets(models({}), []), {});
  // Without a default, every role needs its own preset.
  const own = resolve({
    models: { presets: { team: definition() }, rolePresets: { scout: "team" } },
  }).models;
  assert.deepEqual(selectRolePresets(own, ["scout"]), { scout: "team" });
  assert.throws(
    () => selectRolePresets(own, ["scout", "reviewer"]),
    /^Error: effective: delegation\.models\.defaultPreset: required for role reviewer, which has no role preset$/,
  );
});

test("a user's modes replace the packaged ones whole, in settings order", () => {
  const modes = {
    solo: { guideline: "Do the work yourself." },
    pair: { guideline: "Work alongside Agents." },
  };
  const result = resolve({ mode: "pair", modes });
  assert.equal(result.mode, "pair");
  assert.deepEqual(result.modes, modes);
  assert.deepEqual(Object.keys(result.modes), ["solo", "pair"]);
  assert.equal(workGuideline(result.modes, "solo"), "Do the work yourself.");
  assert.throws(() => workGuideline(result.modes, "lead"), /Unknown mode: lead/);

  // The workspace picks from the user's modes; it never defines one.
  assert.equal(resolve({ mode: "pair", modes }, { mode: "solo" }).mode, "solo");
  for (const [user, workspace] of [
    [{ modes }, undefined],
    [{ mode: "manual", modes }, undefined],
    [{ mode: "solo", modes }, { mode: "lead" }],
    [{ mode: "solo" }, undefined],
  ]) {
    assert.throws(() => resolve(user, workspace), {
      message:
        "effective: delegation.mode: does not name a defined mode; choose one, or define it under delegation.modes",
    });
    assert.deepEqual(resolveCapacitySettings(layers(user, workspace)), defaults.capacity);
  }
  // A packaged mode stays selectable while the user defines no modes.
  assert.equal(resolve({ mode: "supervisor" }, { mode: "manual" }).mode, "manual");
  // The packaged modes are the resolver's input, not a list it knows.
  const packaged = { mode: "steady", modes: { steady: { guideline: "Packaged." } } };
  assert.deepEqual(resolveDelegationBehavior(layers(), packaged).modes, packaged.modes);
  assert.equal(resolveDelegationBehavior(layers(), packaged).mode, "steady");
  assert.equal(resolveDelegationBehavior(layers({ mode: "pair", modes }), packaged).mode, "pair");
  assert.throws(() => resolveDelegationBehavior(layers({ mode: "lead" }), packaged), {
    message:
      "effective: delegation.mode: does not name a defined mode; choose one, or define it under delegation.modes",
  });

  const winning = resolve({ mode: "solo", modes });
  winning.modes.solo.guideline = "changed";
  assert.equal(modes.solo.guideline, "Do the work yourself.");
  assert.equal(resolve({ mode: "solo", modes }).modes.solo.guideline, "Do the work yourself.");
});

test("modes are user-only and closed, with bounded one-line guidelines", () => {
  for (const modes of [{}, { solo: { guideline: "x" } }, null])
    assert.throws(() => resolve({}, { modes }), {
      message: "workspace settings: delegation.modes: field is user-only",
    });
  const at = "user settings: delegation.modes";
  const name = `${at}: invalid or reserved mode name`;
  const line = `${at}.*.guideline: expected one nonblank printable line of up to 1024 UTF-16 units`;
  const many = Object.fromEntries(
    Array.from({ length: 17 }, (_, n) => [`m${n}`, { guideline: "x" }]),
  );
  for (const [modes, message] of [
    [{}, `${at}: expected 1 to 16 modes`],
    [many, `${at}: expected 1 to 16 modes`],
    [[], `${at}: expected a mapping`],
    [{ on: { guideline: "x" } }, name],
    [{ off: { guideline: "x" } }, name],
    [{ Lead: { guideline: "x" } }, name],
    [{ "1st": { guideline: "x" } }, name],
    [{ constructor: { guideline: "x" } }, name],
    [{ ["a".repeat(25)]: { guideline: "x" } }, name],
    [{ solo: "x" }, `${at}.*: expected a mapping`],
    [{ solo: { guideline: "x", label: "Solo" } }, `${at}.*: unknown field`],
    [{ solo: {} }, line],
    [{ solo: { guideline: " " } }, line],
    [{ solo: { guideline: "a\nb" } }, line],
    [{ solo: { guideline: "a\tb" } }, line],
    [{ solo: { guideline: "a\u200bb" } }, line],
    [{ solo: { guideline: "a\u2028b" } }, line],
    [{ solo: { guideline: "x".repeat(1025) } }, line],
  ])
    assert.throws(() => resolve({ modes }), { message }, JSON.stringify(modes));
  for (const mode of ["on", "off", "Lead", "", null, 1])
    assert.throws(() => resolve({ mode }), {
      message: "user settings: delegation.mode: invalid or reserved mode name",
    });
  const longest = "🍺".repeat(512);
  const tooLong = { lead: { guideline: `${longest}x` } };
  assert.throws(() => resolve({ modes: tooLong }), { message: line });
  const sixteen = Object.fromEntries(
    Array.from({ length: 16 }, (_, n) => [`m${n}`, { guideline: longest }]),
  );
  assert.equal(resolve({ mode: "m15", modes: sixteen }).modes.m15.guideline, longest);
  assert.equal(
    resolve({ mode: "a".repeat(24), modes: { ["a".repeat(24)]: { guideline: "x" } } }).mode,
    "a".repeat(24),
  );
});
