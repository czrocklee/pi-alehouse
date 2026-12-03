import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import {
  resolveCapacitySettings,
  resolveDelegationBehavior,
  resolveDelegationSettings,
} from "../../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";
import { resolveFooterSettings } from "../../../packages/lantern/settings/footer.ts";
import { parseSettingsLayers } from "../../../src/settings/layers.ts";

const { resolveRoleSettings } = await createJiti(import.meta.url, { fsCache: false }).import(
  "../../../packages/steward/settings/roles.ts",
);

const role = { description: "Summarize notes", instructions: "Use the supplied notes.", tools: [] };
const text = (roles) => JSON.stringify({ version: 1, delegation: { roles } });
const resolve = (roles) => resolveRoleSettings(parseSettingsLayers({ user: text(roles) }));

function rejects(roles, field, reason) {
  assert.throws(() => resolve(roles), {
    message: `user settings: delegation.roles${field}: ${reason}`,
  });
}

test("absence and an empty map yield fresh own-safe tables with no implicit roles", () => {
  const absent = resolveRoleSettings({});
  for (const result of [absent, resolve({}), resolve(undefined)]) {
    assert.equal(Object.getPrototypeOf(result), null);
    assert.deepEqual(Object.keys(result), []);
    assert.equal(result.constructor, undefined);
  }
  absent.inserted = role;
  assert.deepEqual(Object.keys(resolveRoleSettings({})), []);
});

test("arbitrary role keys preserve literal inline text and detached exact lists, including empty", () => {
  const layers = parseSettingsLayers({
    user: `version: 1
delegation:
  roles:
    notes-v2:
      description: '  Review résumé notes  '
      instructions: |
        Lead paragraph.
          Keep indentation.

        Keep this line too.
      tools: [ls, grep, read, find, write, bash, edit]
    query:
      description: Local fixture query
      instructions: ${JSON.stringify("One\tTwo\nThree")}
      tools: [get_search_content, fetch_content, source_check, web_search]
    reader: ${JSON.stringify(role)}`,
  });
  const result = resolveRoleSettings(layers);
  assert.equal(Object.getPrototypeOf(result), null);
  assert.deepEqual(Object.keys(result), ["notes-v2", "query", "reader"]);
  assert.deepEqual(result["notes-v2"], {
    description: "  Review résumé notes  ",
    instructions: "Lead paragraph.\n  Keep indentation.\n\nKeep this line too.\n",
    tools: ["ls", "grep", "read", "find", "write", "bash", "edit"],
  });
  assert.deepEqual(result.query, {
    description: "Local fixture query",
    instructions: "One\tTwo\nThree",
    tools: ["get_search_content", "fetch_content", "source_check", "web_search"],
  });
  assert.deepEqual(result.reader, role);
  result.reader.tools.push("read");
  result.query.description = "Modified after projection";
  assert.deepEqual(resolveRoleSettings(layers).reader, role);
  assert.equal(resolveRoleSettings(layers).query.description, "Local fixture query");
});

test("role names and count have exact boundaries; unsafe keys and duplicates cannot enter", () => {
  const roles = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`role${i}`, role]));
  const longest = `a${"0".repeat(23)}`;
  roles[longest] = role;
  assert.equal(Object.keys(resolve(roles)).length, 16);
  assert.deepEqual(resolve(roles)[longest], role);
  rejects({ ...roles, extra: role }, "", "expected at most 16 roles");
  for (const name of ["", "A", "0a", "two_parts", "two.parts", "name\n", `${longest}0`]) {
    rejects({ [name]: role }, "", "invalid or reserved role name");
  }
  for (const name of ["constructor", "prototype", "__proto__", "<<"]) {
    const roles = { [name]: role };
    assert.throws(() => resolve(roles), /user.*unsafe YAML mapping key/);
    assert.throws(() => resolveRoleSettings({ user: { version: 1, delegation: { roles } } }), {
      message: "user settings: delegation.roles: invalid or reserved role name",
    });
  }
  for (const roles of [
    `{ notes: ${JSON.stringify(role)}, "notes": ${JSON.stringify(role)} }`,
    "{ notes: {description: A, instructions: B, tools: [], tools: [read]} }",
  ]) {
    assert.throws(
      () => parseSettingsLayers({ user: `version: 1\ndelegation: {roles: ${roles}}` }),
      /user.*duplicate YAML mapping key/,
    );
  }
});

test("role objects are closed and all three fields are required", () => {
  for (const roles of [null, true, []]) rejects(roles, "", "expected a mapping");
  for (const malformed of [null, "secret-output", []]) {
    rejects({ notes: malformed }, ".*", "expected a mapping");
  }
  for (const field of [
    "permission",
    "permissions",
    "yolo",
    "model",
    "plugin",
    "instructionsFile",
  ]) {
    rejects({ notes: { ...role, [field]: "secret-output" } }, ".*", "unknown field");
  }
  for (const field of Object.keys(role)) {
    const incomplete = { ...role };
    delete incomplete[field];
    assert.throws(() => resolve({ notes: incomplete }), new RegExp(`roles\\.\\*\\.${field}:`));
  }
});

test("text validation counts UTF-16 units, permits literal tabs and line feeds only in instructions", () => {
  const description = "🍺".repeat(80);
  const instructions = "🍺".repeat(4096);
  assert.deepEqual(resolve({ notes: { description, instructions, tools: [] } }).notes, {
    description,
    instructions,
    tools: [],
  });
  for (const value of [
    false,
    "  ",
    `${description}!`,
    "A\nB",
    "A\tB",
    "A\u2028B",
    "A\u2029B",
    "A\u202eB",
  ]) {
    assert.throws(
      () => resolve({ notes: { ...role, description: value } }),
      /roles\.\*\.description:/,
    );
  }
  for (const value of [
    false,
    "\n\t ",
    `${instructions}!`,
    "A\u0000B",
    "A\u001bB",
    "A\u0085B",
    "A\rB",
    "A\u202eB",
  ]) {
    assert.throws(
      () => resolve({ notes: { ...role, instructions: value } }),
      /roles\.\*\.instructions:/,
    );
  }
});

test("any well-formed unique tool name can be requested; availability is checked at open", () => {
  const withTools = (tools) => ({ notes: { ...role, tools } });
  for (const value of [null, false, "read", { read: true }]) {
    rejects(withTools(value), ".*.tools", "expected an explicit tool list");
  }
  const badName = "expected tool names of 1-64 letters, digits, underscores or hyphens";
  for (const value of [null, 1, "", " read", "read ", "a.b", "web/search", "x".repeat(65)]) {
    rejects(withTools([value]), ".*.tools", badName);
  }
  // Every child has the communication tools; a role never lists them.
  for (const tool of ["tell_parent", "ask_parent"]) {
    rejects(withTools(["read", tool]), ".*.tools", `${tool} is always available; do not list it`);
  }
  for (const tool of ["agent_spawn", "agent_list"]) {
    rejects(withTools([tool]), ".*.tools", `${tool} is a parent tool; a child never gets it`);
  }
  rejects(withTools(["read", "read"]), ".*.tools", "duplicate tool");
  // Names a Pi session may have: Pi's own, an extension's, MCP, any case.
  const named = ["Read", "web_enable", "message_parent", "mcp__docs__search", "x".repeat(64)];
  assert.deepEqual(resolve(withTools(named)).notes.tools, named);
  const many = Array.from({ length: 64 }, (_, i) => `tool_${i}`);
  assert.deepEqual(resolve(withTools(many)).notes.tools, many);
  rejects(withTools([...many, "tool_64"]), ".*.tools", "expected at most 64 tools");
  for (const local of ["bash", "edit", "write"]) {
    for (const web of ["web_search", "source_check", "fetch_content", "get_search_content"]) {
      const tools = [web, "read", local];
      assert.deepEqual(resolve(withTools(tools)).notes.tools, tools);
    }
  }
});

test("workspace presence rejects even with delegation off, while sibling projections remain independent", () => {
  const user = `version: 1\ndelegation: {mode: lead, capacity: {maxQueuedRuns: 7}, roles: {notes: ${JSON.stringify(role)}}}\nui: {footer: false}`;
  for (const roles of [{}, null, false, { notes: role }]) {
    const workspace = JSON.stringify({
      version: 1,
      delegation: { roles, enabled: false },
    });
    const layers = parseSettingsLayers({ user, workspace });
    assert.throws(() => resolveRoleSettings(layers), {
      message: "workspace settings: delegation.roles: field is user-only",
    });
    assert.equal(resolveCapacitySettings(layers).maxQueuedRuns, 7);
    assert.equal(resolveDelegationBehavior(layers, packagedModes()).mode, "lead");
    assert.equal(resolveDelegationSettings(layers, packagedModes()).enabled, false);
    assert.equal(resolveFooterSettings(layers), false);
  }
  const independent = parseSettingsLayers({
    user: `version: 1\ndelegation: {roles: {notes: ${JSON.stringify(role)}}, capacity: false, mode: null, models: []}\nui: []`,
  });
  assert.deepEqual(resolveRoleSettings(independent).notes, role);
  assert.throws(
    () => resolveCapacitySettings(independent),
    /delegation\.capacity: expected a mapping/,
  );
  for (const scope of ["user", "workspace"]) {
    for (const [delegation, reason] of [
      ["[]", "expected a mapping"],
      ["{permission: true}", "unknown field"],
    ]) {
      const bad = parseSettingsLayers({ [scope]: `version: 1\ndelegation: ${delegation}` });
      assert.throws(() => resolveRoleSettings(bad), {
        message: `${scope} settings: delegation: ${reason}`,
      });
    }
  }
});
