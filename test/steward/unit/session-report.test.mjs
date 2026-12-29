import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const { SessionRouting } = await load("../../../packages/steward/runtime/session-routing.ts");
const { delegationSessionReport } = await load(
  "../../../packages/steward/runtime/session-report.ts",
);

function fixture() {
  const roles = {
    names: ["reader", "scout"],
    toolIssues: [
      { role: "scout", tool: "remote", reason: "parent_only" },
      { role: "scout", tool: "read", reason: "inactive" },
    ],
  };
  const slots = {
    d1: { model: "local/light" },
    d2: { model: "local/light", effort: "max" },
    d3: { model: "local/virtual", effort: "off" },
    d4: { model: "local/duplicate" },
    d5: { model: "local/basic" },
  };
  const routing = new SessionRouting(
    {
      enabled: true,
      mode: "lead",
      models: {
        rolePresets: { reader: "review", scout: "review" },
        presets: { review: { version: "1", slots } },
      },
    },
    ["reader"],
  );
  const report = (ctx, name) =>
    delegationSessionReport(ctx, roles, routing, "/alehouse-delegation:3", name).message;
  return { routing, report };
}

const catalogue = [
  { provider: "local", id: "light", reasoning: true, thinkingLevelMap: { medium: null } },
  { provider: "local", id: "basic", reasoning: false },
  { provider: "local", id: "virtual", api: "pi-virtual" },
  { provider: "local", id: "duplicate", reasoning: true },
  { provider: "local", id: "duplicate", api: "pi-virtual" },
];

test("only an offered role preview reads the registry and it never needs the model picker", (t) => {
  const { report } = fixture();
  const getAll = t.mock.fn(() => catalogue);
  const getAvailable = t.mock.fn(() => []);
  const ctx = { thinkingLevel: "medium", modelRegistry: { getAll, getAvailable } };
  assert.match(report(ctx), /reader: review \(role preset\)/u);
  assert.match(report(ctx, "scout"), /scout: remote \(parent only\), read \(inactive\)/u);
  assert.doesNotMatch(report(ctx, "MISSING_INPUT"), /MISSING_INPUT/u);
  assert.equal(getAll.mock.callCount(), 0);
  const preview = report(ctx, "reader");
  assert.match(preview, /Slot preview · parent thinking: medium/u);
  const slots = preview.split("\n").filter((line) => /^ {2}d\d/u.test(line));
  assert.deepEqual(slots, [
    '  d1: "local/light" · inherit → high',
    '  d2: "local/light" · max → fixed effort unsupported',
    '  d3: "local/virtual" · off → virtual model; choose a physical model',
    '  d4: "local/duplicate" · inherit → no unique model in registry',
    '  d5: "local/basic" · inherit → cannot inherit parent thinking',
  ]);
  assert.equal(getAll.mock.callCount(), 1);
  assert.equal(getAvailable.mock.callCount(), 0);
});

test("missing tool diagnostics cannot turn an excluded role into an offered one", () => {
  const { routing } = fixture();
  const { message: report } = delegationSessionReport(
    {},
    { names: ["reader", "scout"] },
    routing,
    "/alehouse-delegation",
    "scout",
  );
  assert.match(report, /scout: tool details unavailable/u);
  assert.doesNotMatch(report, /Slot preview|review \(role preset\)/u);
});

test("a preview uses one set of session edits even if the registry refreshes routing", () => {
  const { routing, report } = fixture();
  routing.setModel("review", "d1", "local/basic");
  routing.setEffort("review", "d1", "off");
  const ctx = {
    thinkingLevel: "medium",
    modelRegistry: {
      getAll() {
        routing.resetSlot("review", "d1");
        routing.setEnabled(false);
        return catalogue;
      },
    },
  };
  const initial = report(ctx, "reader");
  assert.match(initial, /reader: review \(role preset, edited slots\)/u);
  assert.match(initial, /d1: "local\/basic" · off → off \(session edit\)/u);
  assert.doesNotMatch(initial, /Delegation is Off/u);
  const next = report(ctx, "reader");
  assert.match(next, /d1: "local\/light" · inherit → high/u);
  assert.match(next, /Use \/alehouse-delegation:3 on/u);
  assert.doesNotMatch(next, /edited slots|session edit/u);
});

test("unreadable preview inputs stay distinct from an unavailable model", () => {
  const { routing, report } = fixture();
  const ctx = { thinkingLevel: "PRIVATE", modelRegistry: { getAll: () => catalogue } };
  const unknown = report(ctx, "reader");
  assert.match(unknown, /inherit → parent thinking unavailable/u);
  assert.match(unknown, /max → fixed effort unsupported/u);
  assert.doesNotMatch(unknown, /PRIVATE/u);
  routing.setModel("review", "d1", "local/\x1b[0m");
  ctx.modelRegistry.getAll = () => {
    throw new Error("PRIVATE");
  };
  const unavailable = report(ctx, "reader");
  assert.match(unavailable, /d1: "local\/\\u001b\[0m" · inherit → preview unavailable/u);
  assert(!unavailable.includes("\x1b"));
  assert.doesNotMatch(unavailable, /PRIVATE|no unique model|unsupported/u);
});
