import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import schema from "../../../docs/reference/settings/alehouse.schema.json" with { type: "json" };
import terminalTheme from "../../../packages/joinery/themes/alehouse-base16-terminal.json" with { type: "json" };
import {
  DELEGATION_CAPACITY_FIELDS,
  DELEGATION_EFFORTS,
  DELEGATION_FIELDS,
  DELEGATION_MODE_FIELDS,
  DELEGATION_MODEL_FIELDS,
  DELEGATION_PRESET_FIELDS,
  DELEGATION_SLOT_FIELDS,
  DELEGATION_SLOTS,
  isDelegationModeName,
  isDelegationPresetName,
  MAX_MODE_GUIDELINE,
  MAX_MODES,
  ROLE_NAME,
} from "../../../packages/steward/settings/delegation.ts";
import { SETTINGS_ROOT_FIELDS } from "../../../src/settings/document.ts";
import {
  FOOTER_PARTS,
  RESERVED_FOOTER_STATUSES,
} from "../../../packages/lantern/settings/footer-recipe.ts";
import {
  BASE16_ALIASES,
  DEFAULT_USAGE_THRESHOLDS,
  USAGE_COLOR_ROLES,
  resolveUsageThresholds,
  UI_FIELDS,
} from "../../../src/settings/ui.ts";
import { parseSettingsDocument } from "../../support/settings-design-document.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { MAX_ROLE_TOOLS, ROLE_FIELDS, ROLE_TOOL_NAME } = await jiti.import(
  "../../../packages/steward/settings/roles.ts",
);
const { communicationToolNames, parentToolNames } = await jiti.import(
  "../../../packages/hearth/index.ts",
);

// The editor schema is a separate document, so nothing ties it to the readers
// except this test: each closed mapping and each enum must name exactly the
// fields and values the runtime readers accept.
const { definitions } = schema;
const sorted = (values) => [...values].sort();

function closedFields(name) {
  const definition = definitions[name];
  assert.equal(definition.additionalProperties, false, `${name} is a closed mapping`);
  return sorted(Object.keys(definition.properties));
}

test("every closed schema mapping names exactly the reader's fields", () => {
  for (const [name, fields] of [
    ["global", SETTINGS_ROOT_FIELDS],
    ["delegation", DELEGATION_FIELDS],
    ["delegationMode", DELEGATION_MODE_FIELDS],
    ["delegationModels", DELEGATION_MODEL_FIELDS],
    ["delegationCapacity", DELEGATION_CAPACITY_FIELDS],
    ["preset", DELEGATION_PRESET_FIELDS],
    ["presetSlots", DELEGATION_SLOTS],
    ["presetSlot", DELEGATION_SLOT_FIELDS],
    ["userRole", ROLE_FIELDS],
    ["ui", UI_FIELDS],
    ["contextUsage", Object.keys(DEFAULT_USAGE_THRESHOLDS.contextUsage)],
    ["cacheHitRate", Object.keys(DEFAULT_USAGE_THRESHOLDS.cacheHitRate)],
    ["usageColors", Object.keys(DEFAULT_USAGE_THRESHOLDS.contextUsage.colors)],
  ])
    assert.deepEqual(closedFields(name), sorted(fields), name);
});

test("editor usage fields match runtime defaults and percentage limits", () => {
  for (const [group, defaults] of Object.entries(DEFAULT_USAGE_THRESHOLDS)) {
    const { colors, ...numbers } = definitions[group].properties;
    assert.equal(colors.$ref, "#/definitions/usageColors");
    for (const [channel, field] of Object.entries(definitions.usageColors.properties)) {
      assert.equal(field.allOf[0].$ref, "#/definitions/usageColor");
      assert.equal(field.default, defaults.colors[channel]);
    }
    for (const [name, field] of Object.entries(numbers)) {
      assert.equal(field.type, "integer");
      assert.equal(field.minimum, 0);
      assert.equal(field.maximum, 100);
      assert.equal(field.default, defaults[name]);
    }
  }
});

test("all six usage colors accept Pi roles, Base16 slots and aliases, and quoted RGB without relabeling", () => {
  function check(label, fg) {
    const colors = { normal: label, warning: label, critical: label };
    const ui = { contextUsage: { colors }, cacheHitRate: { colors } };
    const user = { version: 1, ui };
    assert.deepEqual(parseSettingsDocument(JSON.stringify(user), "user"), user);
    const { thresholds, warnings } = resolveUsageThresholds({ user });
    assert.deepEqual(warnings, [], label);
    const expected = fg ? { label, fg } : label;
    for (const group of [thresholds.contextUsage, thresholds.cacheHitRate]) {
      assert.deepEqual(
        group.colors,
        { normal: expected, warning: expected, critical: expected },
        label,
      );
    }
  }
  for (const role of ["success", "text", "dim", "muted", "accent", "warning", "error"]) check(role);
  const terminal = [0, 18, 19, 8, 20, 7, 21, 15, 1, 16, 3, 2, 6, 4, 5, 17];
  for (const [slot, index] of terminal.entries()) {
    const name = `base0${slot.toString(16).toUpperCase()}`;
    assert.equal(terminalTheme.vars[name], index, `${terminalTheme.name} ${name}`);
    check(name, { kind: "indexed", index });
    if (slot >= 10) check(name.toLowerCase(), { kind: "indexed", index });
  }
  for (const [alias, index] of Object.entries({
    black: 0,
    white: 15,
    red: 1,
    orange: 16,
    yellow: 3,
    green: 2,
    cyan: 6,
    blue: 4,
    purple: 5,
    magenta: 5,
    brown: 17,
  })) {
    check(alias, { kind: "indexed", index });
  }
  check("#a0F", { kind: "rgb", r: 170, g: 0, b: 255 });
  check("#01bCdE", { kind: "rgb", r: 1, g: 188, b: 222 });
});

test("invalid color spellings and nonstrings fail closed without echoing the value", () => {
  for (const critical of [
    "critical",
    "Base0A",
    "baseA",
    "base10",
    "base0G",
    "GREEN",
    "toString",
    "constructor",
    "__proto__",
    " red",
    "blue ",
    "base0a\n",
    "#fff\n",
    "#abcd",
    "#11223344",
    "#fg0",
    "#00 000",
    "ff00ff",
    "rgb(1,2,3)",
    "4",
    "\x1b[31mPRIVATE_FIXTURE",
    4,
    false,
    null,
    ["red"],
    { kind: "indexed", index: 1 },
  ]) {
    const user = {
      version: 1,
      ui: {
        contextUsage: { colors: { normal: "text", critical }, warningAt: 30 },
        cacheHitRate: { colors: { warning: "blue" } },
      },
    };
    assert.throws(
      () => parseSettingsDocument(JSON.stringify(user), "user"),
      /ui\.contextUsage\.colors\.critical/,
    );
    const { thresholds, warnings } = resolveUsageThresholds({ user });
    assert.deepEqual(thresholds.contextUsage, DEFAULT_USAGE_THRESHOLDS.contextUsage);
    assert.deepEqual(thresholds.cacheHitRate.colors.warning, {
      label: "blue",
      fg: { kind: "indexed", index: 4 },
    });
    assert.equal(warnings.length, 1);
    assert.match(
      warnings[0],
      /user.*ui\.contextUsage\.colors\.critical: expected a Pi usage color, a Base16 slot or alias, or #RGB\/#RRGGBB.*defaults/,
    );
    assert.doesNotMatch(warnings[0], /PRIVATE_FIXTURE|[\r\n]/);
    assert.ok(!warnings[0].includes("\x1b"));
  }
});

test("every schema enum names exactly the reader's values", () => {
  const [roles, aliases] = definitions.usageColor.anyOf;
  assert.deepEqual(sorted(roles.enum), sorted(USAGE_COLOR_ROLES));
  assert.deepEqual(sorted(aliases.enum), sorted(Object.keys(BASE16_ALIASES)));
  const { mode, modes } = definitions.delegation.properties;
  assert.equal(mode.$ref, "#/definitions/modeName");
  assert.equal(modes.$ref, "#/definitions/delegationModes");
  assert.equal(definitions.modeName.pattern, ROLE_NAME.source);
  assert.equal(definitions.userRoles.propertyNames.pattern, ROLE_NAME.source);
  assert.equal(definitions.rolePresets.propertyNames.pattern, ROLE_NAME.source);
  for (const reserved of definitions.modeName.not.enum)
    assert.equal(isDelegationModeName(reserved), false, reserved);
  assert.deepEqual(
    sorted(definitions.modeName.not.enum),
    sorted(["on", "off", "constructor", "prototype"]),
  );
  assert.equal(definitions.delegationModes.minProperties, 1);
  assert.equal(definitions.delegationModes.maxProperties, MAX_MODES);
  assert.equal(definitions.delegationMode.properties.guideline.maxLength, MAX_MODE_GUIDELINE);
  assert.deepEqual(sorted(definitions.effort.enum), sorted(DELEGATION_EFFORTS));
  for (const reserved of definitions.presetName.not.enum)
    assert.equal(isDelegationPresetName(reserved), false, reserved);
  assert.deepEqual(
    sorted(definitions.presetName.not.enum),
    sorted(["on", "off", "settings", "__proto__", "constructor", "prototype"]),
  );
  const { tools } = definitions.userRole.properties;
  assert.equal(tools.items.pattern, ROLE_TOOL_NAME.source);
  assert.equal(tools.maxItems, MAX_ROLE_TOOLS);
  assert.deepEqual(
    sorted(tools.items.not.enum),
    sorted([...communicationToolNames, ...parentToolNames]),
  );
  const [named, status] = definitions.footerPart.anyOf;
  assert.deepEqual(sorted(named.enum), sorted(FOOTER_PARTS));
  assert.equal(status.$ref, "#/definitions/footerStatusPart");
  assert.deepEqual(
    sorted(definitions.footerStatusPart.not.enum),
    sorted(RESERVED_FOOTER_STATUSES.map((key) => `status:${key}`)),
  );
});
