import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { resolveDelegationSettings } from "../../../packages/steward/settings/delegation.ts";
import { packagedModes } from "../../../packages/steward/runtime/packaged-modes.ts";
import { parseSettingsLayers } from "../../../src/settings/layers.ts";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const { SessionRouting } = await load("../../../packages/steward/runtime/session-routing.ts");
const { offerSessionChoices, sessionHandoff, takeCarriedChoices } = await load(
  "../../../packages/steward/runtime/session-handoff.ts",
);
const KEY = Symbol.for("pi-alehouse:steward:session-handoff:v1");

const slots = (provider, d2 = `${provider}/d2`) =>
  [1, 2, 3, 4, 5]
    .map((n) => `          d${n}: { model: ${n === 2 ? d2 : `${provider}/d${n}`} }`)
    .join("\n");
const yaml = ({
  enabled = true,
  mode = "lead",
  preset = "team",
  wide = true,
  teamD2,
} = {}) => `version: 1
delegation:
  enabled: ${enabled}
  mode: ${mode}
  models:
    defaultPreset: ${preset}
    presets:
      team:
        version: "1"
        slots:
${slots("local", teamD2)}
${
  wide
    ? `      wide:
        version: "1"
        slots:
${slots("cloud")}
`
    : ""
}`;
const routing = (options) =>
  new SessionRouting(
    resolveDelegationSettings(
      parseSettingsLayers({ user: yaml(options), workspace: undefined }),
      packagedModes(),
    ),
    ["worker"],
  );

test("a session carries only what it changed, and a new session applies it over fresh settings", () => {
  const before = routing();
  assert.deepEqual(before.choices(), { slots: {} });
  before.setEnabled(false);
  before.setMode("supervisor");
  before.usePreset("wide");
  before.setModel("team", "d3", "other/model");
  before.setEffort("team", "d1", "high");
  const choices = before.choices();
  assert.deepEqual(choices, {
    enabled: false,
    mode: "supervisor",
    preset: "wide",
    slots: { team: { d3: { model: "other/model" }, d1: { effort: "high" } } },
  });
  before.setModel("team", "d3", "third/model");
  assert.equal(choices.slots.team.d3.model, "other/model", "a carried copy, not live state");

  // The file changed meanwhile: untouched values follow it, changed ones win.
  const after = routing({ mode: "manual", teamD2: "fresh/d2" });
  assert.deepEqual(after.restore(choices), []);
  assert.equal(after.enabled, false);
  assert.equal(after.mode, "supervisor");
  assert.equal(after.preset, "wide");
  assert.deepEqual(after.slot("team", "d3"), {
    model: "other/model",
    effort: "inherit",
    changed: { model: true, effort: false },
  });
  assert.equal(after.slot("team", "d2").model, "fresh/d2", "an untouched slot follows fresh YAML");
  assert.equal(after.status(), "off");
  assert.deepEqual(after.choices(), choices);
});

test("a value the new settings already give stops being a change; one they lack is left out", () => {
  const after = routing({ wide: false, preset: "team" });
  assert.deepEqual(
    after.restore({
      mode: "gone",
      preset: "wide",
      slots: {
        wide: { d1: { model: "x/y" } },
        team: { d2: { model: "local/d2" }, d4: { effort: "nonsense" }, d9: { model: "a/b" } },
      },
    }),
    ["mode gone", "default preset wide", "wide's slot changes", "team d4", "team d9"],
  );
  assert.equal(after.mode, "lead");
  assert.equal(after.preset, "team");
  assert.equal(after.edited("team"), false, "a carried value equal to the file is no change");
  assert.deepEqual(after.choices(), { slots: {} });
});

function context(id, script = {}) {
  const calls = [];
  return {
    calls,
    ctx: {
      sessionManager: { getSessionId: () => id },
      async newSession(options) {
        calls.push(options);
        if (script.cancelled) return { cancelled: true };
        await options?.setup?.({ getSessionId: () => script.to ?? "next" });
        await script.opened?.();
        await options?.withSession?.("replaced");
        return { cancelled: false };
      },
    },
  };
}

const STATE = Symbol.for("pi-alehouse:steward:session-choices:v1");

test("the handoff gives one new session this session's choices, once", async (t) => {
  delete globalThis[KEY];
  delete globalThis[STATE];
  t.after(() => {
    delete globalThis[KEY];
    delete globalThis[STATE];
  });
  const handoff = sessionHandoff();
  assert.equal(globalThis[KEY], handoff, "installed where another extension finds it");
  assert.equal(sessionHandoff(), handoff);
  assert.deepEqual(Object.keys(handoff), ["newSession"], "only newSession is public");
  assert(Object.isFrozen(handoff));

  // No open Owner: an ordinary new session, with the caller's options as given.
  const plain = context("a");
  const options = { withSession: async () => {} };
  assert.deepEqual(await handoff.newSession(plain.ctx, options), { cancelled: false });
  assert.equal(plain.calls[0], options);
  // Steward's own state behind the handoff, shared by its instances.
  const { offered, carried } = globalThis[STATE];
  assert.equal(carried.size, 0);

  const before = routing();
  const withdraw = offerSessionChoices("a", () => before.choices());
  // Nothing changed: nothing to carry.
  const unchanged = context("a", {
    opened: () => assert.equal(takeCarriedChoices("next"), undefined),
  });
  await handoff.newSession(unchanged.ctx, options);
  assert.equal(unchanged.calls[0], options);

  before.setMode("manual");
  const seen = [];
  let received;
  const next = context("a", {
    to: "b",
    opened: () => {
      assert.equal(takeCarriedChoices("other"), undefined);
      received = takeCarriedChoices("b");
      // Test consumption before newSession's final cleanup could hide a second take.
      assert.equal(takeCarriedChoices("b"), undefined);
    },
  });
  await handoff.newSession(next.ctx, {
    setup: async (manager) => seen.push(["setup", manager.getSessionId()]),
    withSession: async (ctx) => seen.push(["with", ctx]),
  });
  assert.deepEqual(received, { mode: "manual", slots: {} });
  assert.deepEqual(seen, [
    ["setup", "b"],
    ["with", "replaced"],
  ]);

  // A new session that did not take them, or a cancelled switch, keeps nothing.
  await handoff.newSession(context("a", { to: "c" }).ctx);
  assert.equal(takeCarriedChoices("c"), undefined);
  assert.deepEqual(await handoff.newSession(context("a", { cancelled: true }).ctx), {
    cancelled: true,
  });
  assert.equal(carried.size, 0);

  // A closed Owner offers nothing; another Owner's withdrawal leaves this one.
  const again = offerSessionChoices("a", () => before.choices());
  withdraw();
  assert.equal(offered.size, 1);
  again();
  assert.equal(offered.size, 0);
  await handoff.newSession(context("a").ctx);
  assert.equal(carried.size, 0);
});

test("two sessions handed off at once each get their own choices", async (t) => {
  delete globalThis[KEY];
  delete globalThis[STATE];
  t.after(() => {
    delete globalThis[KEY];
    delete globalThis[STATE];
  });
  const handoff = sessionHandoff();
  const left = routing();
  const right = routing();
  left.setMode("manual");
  right.setMode("supervisor");
  offerSessionChoices("left", () => left.choices());
  offerSessionChoices("right", () => right.choices());
  // Both new sessions are set up before either Owner opens.
  const gate = Promise.withResolvers();
  let opened = 0;
  const received = {};
  const start = (from, to) =>
    handoff.newSession(
      context(from, {
        to,
        opened: async () => {
          if (++opened === 2) gate.resolve();
          await gate.promise;
          received[to] = takeCarriedChoices(to);
        },
      }).ctx,
    );
  await Promise.all([start("left", "left-next"), start("right", "right-next")]);
  assert.deepEqual(received, {
    "left-next": { mode: "manual", slots: {} },
    "right-next": { mode: "supervisor", slots: {} },
  });
  assert.equal(globalThis[STATE].carried.size, 0);
});
