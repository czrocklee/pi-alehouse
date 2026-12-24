import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveCapacitySettings,
  resolveDelegationSettings,
} from "../../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";
import { parseSettingsLayers } from "../../../src/settings/layers.ts";

const defaults = {
  concurrencyPerProvider: 4,
  byProvider: {},
  maxResidentAgents: 16,
  maxQueuedRuns: 16,
};
const text = (body) => (body === undefined ? undefined : `version: 1\n${body}\n`);
const layers = (user, workspace) =>
  parseSettingsLayers({ user: text(user), workspace: text(workspace) });

function rejectsBoth(pair, message) {
  assert.throws(() => resolveCapacitySettings(pair), { message });
  assert.throws(() => resolveDelegationSettings(pair, packagedModes()), { message });
}

test("capacity uses the full resolver's defaults and exact, detached provider overrides", () => {
  const absent = resolveCapacitySettings(layers());
  assert.deepEqual(absent, defaults);
  assert.deepEqual(resolveCapacitySettings(layers("delegation: {capacity: {}}")), defaults);
  assert.equal(Object.hasOwn(absent.byProvider, "toString"), false);
  absent.byProvider.local = 2;
  assert.deepEqual(resolveCapacitySettings(layers()), defaults);

  const pair = layers(`delegation:
  capacity:
    maxResidentAgents: 8
    byProvider: {toString: 1, hasOwnProperty: 2, Local: 3, 'local ': 4}`);
  const expected = {
    ...defaults,
    maxResidentAgents: 8,
    byProvider: { toString: 1, hasOwnProperty: 2, Local: 3, "local ": 4 },
  };
  const capacity = resolveCapacitySettings(pair);
  assert.deepEqual(capacity, expected);
  assert.deepEqual(resolveDelegationSettings(pair, packagedModes()).capacity, expected);
  assert.equal(Object.hasOwn(capacity.byProvider, "local"), false);
  capacity.byProvider.toString = 5;
  assert.deepEqual(resolveCapacitySettings(pair), expected);
  pair.user.delegation.capacity.byProvider.Local = 6;
  assert.equal(capacity.byProvider.Local, 3);
});

test("inactive delegation values and UI are not interpreted by the capacity projection", () => {
  const inactive = `mode: null, childSkills: 'false', models: {presets: []}`;
  const unrelated = "\nui: {footer: false, unknown: []}";
  for (const [user, workspace, scope] of [
    [`delegation: {capacity: {maxQueuedRuns: 7}, ${inactive}}${unrelated}`, undefined, "user"],
    [
      `delegation: {capacity: {maxQueuedRuns: 7}}${unrelated}`,
      `delegation: {${inactive}}${unrelated}`,
      "workspace",
    ],
  ]) {
    const pair = layers(user, workspace);
    assert.deepEqual(resolveCapacitySettings(pair), { ...defaults, maxQueuedRuns: 7 });
    assert.throws(() => resolveDelegationSettings(pair, packagedModes()), {
      message: `${scope} settings: delegation.mode: invalid or reserved mode name`,
    });
  }
});

test("both delegation maps are closed and workspace capacity is rejected on presence", () => {
  for (const [input, reason] of [
    ["delegation: false", "expected a mapping"],
    ["delegation: null", "expected a mapping"],
    ["delegation: []", "expected a mapping"],
    ["delegation: {privateField: true}", "unknown field"],
  ]) {
    rejectsBoth(layers(input), `user settings: delegation: ${reason}`);
    rejectsBoth(layers(undefined, input), `workspace settings: delegation: ${reason}`);
  }
  for (const value of ["false", "null", "{}", "{maxQueuedRuns: 2}"]) {
    rejectsBoth(
      layers("delegation: {capacity: {maxQueuedRuns: 7}}", `delegation: {capacity: ${value}}`),
      "workspace settings: delegation.capacity: field is user-only",
    );
  }
});

test("active capacity fields use identical validation and fixed diagnostics", () => {
  const integer = `expected an integer from 1 to ${Number.MAX_SAFE_INTEGER}`;
  for (const [capacity, suffix] of [
    ["null", ": expected a mapping"],
    ["false", ": expected a mapping"],
    ["{unknown: 2}", ": unknown field"],
    ["{maxResidentAgents: 17}", ".maxResidentAgents: expected an integer from 1 to 16"],
    ["{concurrencyPerProvider: 0}", `.concurrencyPerProvider: ${integer}`],
    ["{maxQueuedRuns: 9007199254740992}", `.maxQueuedRuns: ${integer}`],
    ["{byProvider: {toString: 'secret'}}", `.byProvider.*: ${integer}`],
  ]) {
    rejectsBoth(
      layers(`delegation: {capacity: ${capacity}}`),
      `user settings: delegation.capacity${suffix}`,
    );
  }
  for (const key of ["", "__proto__", "constructor", "prototype", "<<"]) {
    // Also exercise the projection without the common decoder's unsafe-key check.
    const user = { version: 1, delegation: { capacity: { byProvider: { [key]: 1 } } } };
    rejectsBoth({ user }, "user settings: delegation.capacity.byProvider: invalid provider ID");
  }
});
