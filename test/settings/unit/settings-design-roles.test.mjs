import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { parseSettingsLayers } from "../../../src/settings/layers.ts";
import { resolveDelegationSettings } from "../../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";
import { parseSettingsDocument } from "../../support/settings-design-document.mjs";

const { resolveRoleSettings } = await createJiti(import.meta.url, { fsCache: false }).import(
  "../../../packages/steward/settings/roles.ts",
);

const role = { description: "Summarize", instructions: "Keep\tspaces\nverbatim", tools: [] };
const document = (roles) => JSON.stringify({ version: 1, delegation: { roles } });
const validate = (roles, scope = "user") => parseSettingsDocument(document(roles), scope);

test("the offline schema validates authored roles without defaults or coercion", () => {
  assert.deepEqual(validate(undefined), { version: 1, delegation: {} });
  assert.deepEqual(validate({}).delegation.roles, {});
  const roles = {
    "report-v2": role,
    reader: { ...role, tools: ["read", "web_search", "bash", "mcp__docs__search"] },
    draft: { ...role, tools: ["grep", "edit"] },
  };
  assert.deepEqual(validate(roles).delegation.roles, roles);
  const atLimit = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`role${i}`, role]));
  assert.deepEqual(validate(atLimit).delegation.roles, atLimit);
  assert.throws(() => validate({ ...atLimit, extra: role }), /roles: must NOT have more than 16/);
});

test("the offline schema rejects workspace roles on presence, even when empty", () => {
  assert.deepEqual(validate(undefined, "workspace"), { version: 1, delegation: {} });
  for (const roles of [{}, { report: role }]) {
    assert.throws(() => validate(roles, "workspace"), /workspace.*roles: field is user-only/);
  }
});

test("the offline schema rejects malformed, unknown or unauthorized role fields", () => {
  for (const [roles, reason] of [
    [[], /roles: must be object/],
    [{ report: null }, /roles\.report: must be object/],
    [{ "capital-A": role }, /roles\.capital-A:/],
    [{ report: { ...role, description: "  " } }, /description: must match pattern/],
    [{ report: { ...role, description: "First\u2028Second" } }, /description: must NOT be valid/],
    [
      { report: { ...role, description: "x".repeat(161) } },
      /description: must NOT have more than 160/,
    ],
    [{ report: { ...role, instructions: 42 } }, /instructions: must be string/],
    [{ report: { ...role, instructions: "First\u0000Second" } }, /instructions: must NOT be valid/],
    [{ report: { ...role, tools: undefined } }, /tools: required field is missing/],
    [{ report: { ...role, tools: "read" } }, /tools: must be array/],
    [{ report: { ...role, tools: ["read", "read"] } }, /tools: must NOT have duplicate/],
    [{ report: { ...role, tools: ["web enable"] } }, /tools\.0: must match pattern/],
    [{ report: { ...role, tools: ["agent_spawn"] } }, /tools\.0: must NOT be valid/],
    [{ report: { ...role, tools: ["tell_parent"] } }, /tools\.0: must NOT be valid/],
    [
      { report: { ...role, tools: Array.from({ length: 65 }, (_, i) => `t${i}`) } },
      /tools: must NOT have more than 64/,
    ],
    [{ report: { ...role, permissions: {} } }, /permissions: unknown field/],
  ]) {
    assert.throws(() => validate(roles), reason);
  }
});

test("UTF-16 admission and format controls are runtime checks beyond the editor schema", () => {
  for (const [field, value] of [
    ["description", "🍺".repeat(81)],
    ["instructions", "🍺".repeat(4097)],
    ["instructions", "First\u202eSecond"],
  ]) {
    const report = { ...role, [field]: value };
    const roles = { report };
    assert.deepEqual(validate(roles).delegation.roles, roles);
    const layers = parseSettingsLayers({ user: document(roles) });
    assert.throws(() => resolveRoleSettings(layers), new RegExp(`roles\\.\\*\\.${field}:`));
  }
});

const withRolePresets = (rolePresets) =>
  JSON.stringify({ version: 1, delegation: { models: { rolePresets } } });

test("the offline schema and runtime parser agree on role preset shape and scope", () => {
  const settings = (rolePresets, scope = "user") =>
    parseSettingsLayers({ [scope]: withRolePresets(rolePresets) });
  const choices = { scout: "cheap.v1", reviewer: "team" };
  assert.deepEqual(
    parseSettingsDocument(withRolePresets(choices), "user").delegation.models.rolePresets,
    choices,
  );
  assert.deepEqual(
    resolveDelegationSettings(settings(choices), packagedModes()).models.rolePresets,
    choices,
  );
  const atLimit = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`role${i}`, "team"]));
  for (const [rolePresets, schemaReason, runtimeReason] of [
    [{ ...atLimit, extra: "team" }, /must NOT have more than 16/, /expected at most 16 roles/],
    [{ Scout: "team" }, /rolePresets\.Scout:/, /invalid or reserved role name/],
    [{ scout: "constructor" }, /rolePresets\.scout:/, /invalid or reserved preset name/],
    [{ scout: "off" }, /rolePresets\.scout:/, /invalid or reserved preset name/],
    [{ scout: "settings" }, /rolePresets\.scout:/, /invalid or reserved preset name/],
    [{ scout: 1 }, /rolePresets\.scout:/, /invalid or reserved preset name/],
  ]) {
    assert.throws(() => parseSettingsDocument(withRolePresets(rolePresets), "user"), schemaReason);
    assert.throws(
      () => resolveDelegationSettings(settings(rolePresets), packagedModes()),
      runtimeReason,
    );
  }
  for (const rolePresets of [{}, { scout: "team" }]) {
    assert.throws(
      () => parseSettingsDocument(withRolePresets(rolePresets), "workspace"),
      /workspace.*rolePresets: field is user-only/,
    );
    assert.throws(
      () => resolveDelegationSettings(settings(rolePresets, "workspace"), packagedModes()),
      /workspace settings: delegation\.models\.rolePresets: field is user-only/,
    );
  }
});
