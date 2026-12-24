import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { DEFAULT_USAGE_THRESHOLDS } from "../../../src/settings/ui.ts";
import { createUiFixture, isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";

const agentDir = isolateFixtureAgentDir();
const cwd = join(dirname(agentDir), "settings-workspace");
mkdirSync(join(cwd, ".pi"), { recursive: true });
const userFile = join(agentDir, "alehouse.yaml");
const workspaceFile = join(cwd, ".pi/alehouse.yaml");
const jiti = createJiti(import.meta.url, { fsCache: false });
const { registerLanternSettings } = await jiti.import("../../../packages/lantern/footer.ts");
const { applyPanelAppearance, panelAppearance } = await jiti.import(
  "../../../packages/joinery/controls.ts",
);
const labels = () => panelAppearance().borderLabels;

function setup(mode = "tui") {
  applyPanelAppearance({ borderLabels: true });
  const f = createUiFixture(mode);
  const warnings = [];
  Object.assign(f.ctx, { cwd, isProjectTrusted: () => false });
  f.ctx.ui.notify = (message, level) => warnings.push([message, level]);
  const snapshot = registerLanternSettings(f.pi, (snapshot) => snapshot);
  return { ...f, warnings, snapshot };
}

test("no location, trust or settings access outside interactive startup", async (t) => {
  for (const mode of ["rpc", "print"]) {
    const f = setup(mode);
    const cwd = t.mock.fn(() => assert.fail("read cwd"));
    const trust = t.mock.fn(() => assert.fail("read trust"));
    Object.defineProperties(f.ctx, {
      cwd: { get: cwd },
      isProjectTrusted: { get: trust },
    });
    await f.emit("session_start");
    assert.equal(f.snapshot(), undefined);
    assert.deepEqual(f.warnings, []);
    assert.equal(cwd.mock.callCount(), 0);
    assert.equal(trust.mock.callCount(), 0);
    await f.emit("session_shutdown");
  }
});

test("settings and trust are sampled together; a read cannot change an already running view", async () => {
  const f = setup();
  writeFileSync(userFile, "version: 1\nui: {footer: false, borderLabels: true}\n");
  writeFileSync(workspaceFile, "version: 1\nui: {borderLabels: false}\n");
  let trusted = true;
  let samples = 0;
  f.ctx.isProjectTrusted = () => {
    samples++;
    return trusted;
  };
  await f.emit("session_start");
  const first = f.snapshot();
  assert.deepEqual(first, { footer: false, thresholds: DEFAULT_USAGE_THRESHOLDS });
  assert.equal(labels(), false, "the trusted workspace appearance applies to every panel");
  trusted = false;
  writeFileSync(userFile, "version: 1\nui: {footer: {left: [health], right: []}}\n");
  assert.equal(f.snapshot(), first);
  assert.equal(labels(), false, "an edit applies at the next session start, not live");
  assert.equal(samples, 1);
  await f.emit("session_start");
  assert.deepEqual(f.snapshot(), {
    footer: { left: ["health"], right: [] },
    thresholds: DEFAULT_USAGE_THRESHOLDS,
  });
  assert.equal(labels(), true, "absence applies the default appearance");
  assert.equal(samples, 2);
  assert.deepEqual(f.warnings, []);
  await f.emit("session_shutdown");
  assert.equal(f.snapshot(), undefined);
  await f.emit("session_start");
  assert.equal(samples, 2, "retired registrations cannot reread files");
});

test("an unavailable trust decision or a throwing host getter cannot leak location or content", async () => {
  for (const failure of ["trust", "non-boolean", "cwd"]) {
    const f = setup();
    const secret = "PRIVATE-FIXTURE-DO-NOT-DISPLAY";
    let locationReads = 0;
    f.ctx.isProjectTrusted = () => {
      if (failure === "trust") throw new Error(secret);
      return failure === "cwd" ? true : "yes";
    };
    Object.defineProperty(f.ctx, "cwd", {
      get() {
        locationReads++;
        throw new Error(secret);
      },
    });
    applyPanelAppearance({ borderLabels: false });
    await f.emit("session_start");
    assert.equal(locationReads, failure === "cwd" ? 1 : 0);
    assert.deepEqual(f.snapshot(), { footer: false });
    assert.equal(labels(), false, "an unavailable read leaves the current appearance");
    assert.equal(f.warnings.length, 1);
    assert.equal(f.warnings[0][1], "warning");
    assert.match(f.warnings[0][0], /alehouse\.yaml/);
    assert(!f.warnings[0][0].includes(secret));
    await f.emit("session_shutdown");
  }
});

test("an invalid critical color resets only its group and stays out of diagnostics", async () => {
  writeFileSync(
    userFile,
    `version: 1
ui:
  footer: {left: [cost], right: [context]}
  contextUsage: {colors: {normal: muted}}
  cacheHitRate: {warningBelow: 99, colors: {critical: PRIVATE-BAD}}
`,
  );
  const f = setup();
  await f.emit("session_start");
  const { footer, thresholds } = f.snapshot();
  assert.deepEqual(footer, { left: ["cost"], right: ["context"] });
  assert.equal(thresholds.contextUsage.colors.normal, "muted");
  assert.deepEqual(thresholds.cacheHitRate, DEFAULT_USAGE_THRESHOLDS.cacheHitRate);
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0][0], /ui\.cacheHitRate\.colors\.critical.*defaults/);
  assert.doesNotMatch(f.warnings[0][0], /PRIVATE-BAD/);
  await f.emit("session_shutdown");
});

test("a malformed ui reports the shared reason once, not once per projection", async () => {
  writeFileSync(userFile, "version: 1\nui: {contextUsages: PRIVATE-BAD, footer: false}\n");
  const f = setup();
  applyPanelAppearance({ borderLabels: false });
  await f.emit("session_start");
  assert.deepEqual(f.warnings, [
    ["Invalid alehouse.yaml: user settings: ui: unknown field", "warning"],
  ]);
  assert.deepEqual(f.snapshot(), { footer: false, thresholds: DEFAULT_USAGE_THRESHOLDS });
  assert.equal(labels(), false);
  await f.emit("session_shutdown");
});

test("an appearance warning does not veto the footer recipe", async () => {
  writeFileSync(
    userFile,
    "version: 1\nui: {borderLabels: PRIVATE-BAD, footer: {left: [], right: [health]}}\n",
  );
  const f = setup("tui");
  applyPanelAppearance({ borderLabels: false });
  await f.emit("session_start");
  assert.deepEqual(f.snapshot(), {
    footer: { left: [], right: ["health"] },
    thresholds: DEFAULT_USAGE_THRESHOLDS,
  });
  assert.equal(labels(), false, "an invalid appearance leaves the current one");
  assert.equal(f.warnings.length, 1);
  assert.match(f.warnings[0][0], /ui\.borderLabels/);
  assert.doesNotMatch(f.warnings[0][0], /PRIVATE-BAD/);
  await f.emit("session_shutdown");
});
