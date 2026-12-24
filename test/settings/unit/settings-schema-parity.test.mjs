import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import schema from "../../../docs/design/settings/alehouse.schema.json" with { type: "json" };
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
import { UI_FIELDS } from "../../../src/settings/ui.ts";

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
  ])
    assert.deepEqual(closedFields(name), sorted(fields), name);
});

test("every schema enum names exactly the reader's values", () => {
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
