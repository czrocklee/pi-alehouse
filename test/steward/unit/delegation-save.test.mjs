import assert from "node:assert/strict";
import fs, {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const { SessionRouting } = await load("../../../packages/steward/runtime/session-routing.ts");
const { bindSessionPreset } = await load("../../../packages/steward/runtime/session-preset.ts");
const { readDelegationSettings } = await load(
  "../../../packages/steward/runtime/delegation-settings.ts",
);
const { planDelegationSave, saveDelegation } = await load(
  "../../../packages/steward/runtime/delegation-save.ts",
);
const { DelegationPanel } = await load("../../../packages/steward/ui/delegation-panel.ts");

const USER = `# Delegation for this machine
version: 1
delegation:
  enabled: true # always on here
  roles:
    scout: { description: Find files, instructions: Read only., tools: [read] }
  models:
    defaultPreset: team
    presets:
      team:
        version: "1"
        slots:
          d5: { model: cloud/big, effort: high } # hardest
          d4: { model: cloud/big }
          d3:
            model: cloud/mid
            effort: medium
          d2: { model: cloud/small }
          d1: { model: cloud/small, effort: low }
      wide:
        version: "1"
        slots:
          d5: { model: wide/5 }
          d4: { model: wide/4 }
          d3: { model: wide/3 }
          d2: { model: wide/2 }
          d1: { model: wide/1 }

# Display
ui:
  borderLabels: true
`;

function fixture(t, options = {}) {
  const { user: userText = USER, workspace, trusted = true } = options;
  const scratch = mkdtempSync(join(tmpdir(), "alehouse-delegation-save-"));
  const locked = [];
  t.after(() => {
    for (const path of locked) chmodSync(path, 0o755);
    rmSync(scratch, { recursive: true, force: true });
  });
  const base = realpathSync(scratch);
  const agentDir = join(base, "agent");
  const cwd = join(base, "project");
  mkdirSync(agentDir);
  mkdirSync(cwd);
  const user = join(agentDir, "alehouse.yaml");
  const project = join(cwd, ".pi", "alehouse.yaml");
  writeFileSync(user, userText);
  if (workspace !== undefined) {
    mkdirSync(join(cwd, ".pi"));
    writeFileSync(project, workspace);
  }
  const location = { agentDir, cwd, projectTrusted: trusted };
  const routing = new SessionRouting(readDelegationSettings(location).settings, ["scout"]);
  return {
    routing,
    location,
    user,
    project,
    agentDir,
    base,
    read: (path = user) => readFileSync(path, "utf8"),
    readOnly(path) {
      chmodSync(path, 0o555);
      locked.push(path);
    },
  };
}

test("a plan lists the session's mode, default preset and slot changes, not On or Off", (t) => {
  const f = fixture(t);
  f.routing.setMode("supervisor");
  f.routing.usePreset("wide");
  f.routing.setModel("team", "d3", "other/fast");
  f.routing.setEffort("team", "d5", "xhigh");
  f.routing.setEnabled(false);
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.equal(plan.path, f.user);
  assert.deepEqual(plan.lines, [
    { label: "mode", from: "lead", to: "supervisor" },
    { label: "default preset", from: "team", to: "wide" },
    { label: "team d5 effort", from: "high", to: "xhigh" },
    { label: "team d3", from: "cloud/mid", to: "other/fast" },
  ]);
  assert.deepEqual(plan.overridden, []);
  assert.deepEqual(
    plan.changes.map(({ path }) => path.join(".")),
    ["delegation.mode", "delegation.models.defaultPreset", "delegation.models.presets.team"],
  );
});

test("a user review distinguishes an absent default from the preset named none", (t) => {
  const f = fixture(t, {
    user: USER.replace("    defaultPreset: team\n", "").replace("      wide:", "      none:"),
    workspace: "version: 1\ndelegation:\n  models:\n    defaultPreset: team\n",
  });
  f.routing.usePreset("none");
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.deepEqual(plan.lines, [{ label: "default preset", from: "(not set)", to: "none" }]);
  assert.deepEqual(plan.overridden, ["default preset"]);
  saveDelegation(plan, f.routing, f.location);
  assert.equal(readDelegationSettings({ ...f.location, projectTrusted: false }).preset, "none");
  assert.equal(readDelegationSettings(f.location).preset, "team");
});

test("a save clears the session preset only when it becomes the effective default", (t) => {
  const { routing, location } = fixture(t, {
    workspace: "version: 1\ndelegation:\n  models:\n    defaultPreset: team\n",
  });
  const records = [];
  const sessionId = "save";
  bindSessionPreset(
    { appendEntry: (_type, data) => records.push(data) },
    { sessionManager: { getBranch: () => [] } },
    sessionId,
    routing,
    false,
    assert.fail,
  );
  routing.usePreset("wide");
  const user = planDelegationSave(routing, location, "user");
  assert.deepEqual(user.overridden, ["default preset"]);
  saveDelegation(user, routing, location);
  assert.equal(routing.savedPreset, "team");
  assert.deepEqual(records, [{ sessionId, preset: "wide" }]);

  const workspace = planDelegationSave(routing, location, "workspace");
  saveDelegation(workspace, routing, location);
  assert.equal(routing.savedPreset, "wide");
  assert.deepEqual(records, [
    { sessionId, preset: "wide" },
    { sessionId, preset: null },
  ]);
});

test("saving to the user file changes only the reviewed values", (t) => {
  const f = fixture(t);
  f.routing.setMode("supervisor");
  f.routing.setModel("team", "d3", "other/fast");
  f.routing.setEffort("team", "d3", "inherit");
  assert.equal(f.routing.status(), "supervisor/team*");
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.equal(plan.path, f.user);
  assert.deepEqual(plan.lines, [
    { label: "mode", from: "lead", to: "supervisor" },
    { label: "team d3", from: "cloud/mid", to: "other/fast" },
    { label: "team d3 effort", from: "medium", to: "inherit" },
  ]);
  assert.equal(f.read(), USER, "planning a save writes nothing");
  assert.deepEqual(saveDelegation(plan, f.routing, f.location), { path: f.user });
  assert.equal(
    f.read(),
    USER.replace(
      "model: cloud/mid\n            effort: medium",
      "model: other/fast\n            effort: inherit",
    ).replace(
      "          d1: { model: wide/1 }\n",
      "          d1: { model: wide/1 }\n  mode: supervisor\n",
    ),
  );
  assert.equal(f.routing.status(), "supervisor/team", "saved changes are the settings now");
  assert.equal(f.routing.edited("team"), false);
  assert.equal(f.routing.slot("team", "d3").model, "other/fast");
  assert.deepEqual(planDelegationSave(f.routing, f.location, "user").lines, []);
});

test("a committed save with a cleanup warning still resets to the saved slot", (t) => {
  const f = fixture(t, { workspace: "version: 1\ndelegation:\n  mode: manual\n" });
  f.routing.setMode("supervisor");
  f.routing.setModel("team", "d3", "other/fast");
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.deepEqual(plan.overridden, ["mode"]);
  const unlink = fs.unlinkSync;
  const mock = t.mock.method(fs, "unlinkSync", (path) => {
    if (path.endsWith(".saving")) throw Object.assign(new Error("marker busy"), { code: "EBUSY" });
    return unlink(path);
  });
  syncBuiltinESMExports();
  let saved;
  try {
    saved = saveDelegation(plan, f.routing, f.location);
  } finally {
    mock.mock.restore();
    syncBuiltinESMExports();
  }
  assert.equal(saved.path, f.user);
  assert.match(saved.cleanupWarning, /could not remove .*\.saving \(EBUSY\)/);
  assert.equal(f.read(`${f.user}.saving`), USER);
  assert.match(f.read(), /model: other\/fast/);
  assert.deepEqual(f.routing.choices(), { mode: "supervisor", slots: {} });
  f.routing.setModel("team", "d3", "other/later");
  f.routing.resetSlot("team", "d3");
  assert.equal(f.routing.slot("team", "d3").model, "other/fast");
});

test("a plan and write keep a long preset name intact", (t) => {
  const long = "p".repeat(64);
  const workspace = `version: 1
delegation:
  models:
    presets:
      ${long}:
        version: "1"
        slots:
          d1: { model: p/1 }
          d2: { model: p/2 }
          d3: { model: p/3 }
          d4: { model: p/4 }
          d5: { model: p/5 }
`;
  const f = fixture(t, { workspace });
  f.routing.setEffort(long, "d5", "high");
  const plan = planDelegationSave(f.routing, f.location, "workspace");
  assert.deepEqual(plan.lines, [{ label: `${long} d5 effort`, from: "inherit", to: "high" }]);
  saveDelegation(plan, f.routing, f.location);
  assert.equal(f.read(f.project), workspace.replace("model: p/5", "model: p/5, effort: high"));
});

test("a preset new to the file lists every value it adds; a changed version is listed", (t) => {
  const proj = `version: 1
delegation:
  models:
    presets:
      proj:
        version: "1"
        slots:
          d1: { model: p/1 }
          d2: { model: p/2 }
          d3: { model: p/3 }
          d4: { model: p/4 }
          d5: { model: p/5, effort: high }
`;
  const f = fixture(t, { workspace: proj });
  f.routing.setModel("proj", "d3", "other/fast");
  assert.deepEqual(planDelegationSave(f.routing, f.location, "user").lines, [
    { label: "proj", from: "not in this file", to: "added" },
    { label: "proj version", from: "none", to: "1" },
    { label: "proj d5", from: "none", to: "p/5" },
    { label: "proj d5 effort", from: "none", to: "high" },
    { label: "proj d4", from: "none", to: "p/4" },
    { label: "proj d3", from: "none", to: "other/fast" },
    { label: "proj d2", from: "none", to: "p/2" },
    { label: "proj d1", from: "none", to: "p/1" },
  ]);
  // The file moved on since this session read it: the save would put back version 1.
  writeFileSync(f.project, proj.replace('version: "1"', 'version: "2"'));
  assert.deepEqual(planDelegationSave(f.routing, f.location, "workspace").lines, [
    { label: "proj version", from: "2", to: "1" },
    { label: "proj d3", from: "p/3", to: "other/fast" },
  ]);
});

test("a workspace save writes only that file, and a user plan names what the workspace still decides", (t) => {
  const workspace = "version: 1\ndelegation:\n  mode: manual\n";
  const f = fixture(t, { workspace });
  assert.equal(f.routing.mode, "manual");
  f.routing.setMode("supervisor");
  const projectPlan = planDelegationSave(f.routing, f.location, "workspace");
  assert.equal(projectPlan.path, f.project);
  assert.deepEqual(projectPlan.lines, [{ label: "mode", from: "manual", to: "supervisor" }]);
  const savedWorkspace = workspace.replace("manual", "supervisor");
  assert.deepEqual(saveDelegation(projectPlan, f.routing, f.location), { path: f.project });
  assert.equal(f.read(f.project), savedWorkspace);
  assert.equal(f.read(), USER);

  // The user plan compares with the user file alone, whose mode is the packaged lead.
  f.routing.setMode("manual");
  const userPlan = planDelegationSave(f.routing, f.location, "user");
  assert.deepEqual(userPlan.lines, [{ label: "mode", from: "lead", to: "manual" }]);
  assert.deepEqual(userPlan.overridden, ["mode"]);
  assert.deepEqual(saveDelegation(userPlan, f.routing, f.location), { path: f.user });
  assert.match(f.read(), /\n {2}mode: manual\n/);
  assert.equal(f.read(f.project), savedWorkspace);
});

const customModes = USER.replace(
  "  roles:",
  `  modes:
    solo: { guideline: Work alone. }
    pair: { guideline: Pair up. }
  roles:`,
);
const workspaceMode = `version: 1
delegation:
  mode: solo
  enabled: false
  models:
    presets:
      project:
        version: "1"
        slots:
          d1: { model: p/1 }
          d2: { model: p/2 }
          d3: { model: p/3 }
          d4: { model: p/4 }
          d5: { model: p/5 }
`;

test("G can repair a missing or stale user mode masked by a workspace choice", (t) => {
  for (const [user, missing] of [
    [customModes, "lead"],
    [customModes.replace("  modes:", "  mode: retired\n  modes:"), "retired"],
  ]) {
    const f = fixture(t, { user, workspace: workspaceMode });
    assert.equal(f.routing.mode, "solo");
    f.routing.setMode("pair");
    const plan = planDelegationSave(f.routing, f.location, "user");
    assert.deepEqual(plan.lines, [{ label: "mode", from: `${missing} (not defined)`, to: "pair" }]);
    assert.deepEqual(plan.overridden, ["mode"]);
    assert.equal(f.read(), user, "review alone does not repair the file");
    saveDelegation(plan, f.routing, f.location);
    assert.equal(
      f.read().replace("  mode: pair\n", ""),
      customModes,
      "only the reviewed mode changed",
    );
    assert.equal(f.read(f.project), workspaceMode);
    const standalone = readDelegationSettings({ ...f.location, projectTrusted: false });
    assert.equal(standalone.settings.mode, "pair");
    assert.equal(readDelegationSettings(f.location).settings.mode, "solo");
    assert.equal(f.routing.choices().mode, "pair", "the workspace still overrides the saved mode");
  }
});

const workspaceRole = customModes
  .replace("  modes:", "  mode: solo\n  modes:")
  .replace("    presets:", "    rolePresets: { scout: project }\n    presets:");

test("G still saves a mode when a role already depends on a workspace preset", (t) => {
  const f = fixture(t, { user: workspaceRole, workspace: workspaceMode });
  f.routing.setMode("pair");
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.deepEqual(plan.lines, [{ label: "mode", from: "solo", to: "pair" }]);
  saveDelegation(plan, f.routing, f.location);
  assert.equal(f.read(), workspaceRole.replace("mode: solo", "mode: pair"));
  assert.equal(f.read(f.project), workspaceMode);
});

test("G refuses a removed mode even when the role already needs a workspace preset", (t) => {
  const f = fixture(t, { user: workspaceRole, workspace: workspaceMode });
  f.routing.setMode("pair");
  const changed = workspaceRole.replace("    pair: { guideline: Pair up. }\n", "");
  writeFileSync(f.user, changed);
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.throws(
    () => saveDelegation(plan, f.routing, f.location),
    /The saved settings would be invalid: effective: delegation\.mode: does not name a defined mode/,
  );
  assert.equal(f.read(), changed);
  assert.equal(f.read(f.project), workspaceMode);
  assert.equal(f.routing.choices().mode, "pair");
});

test("repairing a user mode cannot introduce a dependency on a workspace preset", (t) => {
  const f = fixture(t, { user: customModes, workspace: workspaceMode });
  f.routing.setMode("pair");
  f.routing.usePreset("project");
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.throws(
    () => saveDelegation(plan, f.routing, f.location),
    /delegation\.models\.defaultPreset: does not name a defined preset/,
  );
  assert.equal(f.read(), customModes);
  assert.equal(f.read(f.project), workspaceMode);
  assert.equal(f.routing.choices().preset, "project");
});

test("saving workspace settings needs a trusted project and creates a missing .pi file", (t) => {
  const untrusted = fixture(t, { trusted: false });
  untrusted.routing.setMode("manual");
  assert.throws(
    () => planDelegationSave(untrusted.routing, untrusted.location, "workspace"),
    /Saving to this project needs Pi to trust it\./,
  );
  assert.equal(existsSync(untrusted.project), false);

  const f = fixture(t);
  f.routing.setModel("wide", "d2", "other/fast");
  const plan = planDelegationSave(f.routing, f.location, "workspace");
  assert.deepEqual(
    plan.lines.find(({ label }) => label === "wide d2"),
    { label: "wide d2", from: "wide/2", to: "other/fast" },
  );
  assert.equal(existsSync(f.project), false, "planning does not create a settings file");
  saveDelegation(plan, f.routing, f.location);
  assert.equal(
    f.read(f.project),
    `version: 1
delegation:
  models:
    presets:
      wide:
        version: "1"
        slots:
          d1: { model: wide/1 }
          d2: { model: other/fast }
          d3: { model: wide/3 }
          d4: { model: wide/4 }
          d5: { model: wide/5 }
`,
  );
});

test("a change in the layer below a reviewed workspace save refuses the write", (t) => {
  const workspace = "version: 1\n";
  const f = fixture(t, { workspace });
  f.routing.setModel("team", "d3", "other/fast");
  const plan = planDelegationSave(f.routing, f.location, "workspace");
  assert.deepEqual(
    plan.lines.find(({ label }) => label === "team d3"),
    { label: "team d3", from: "cloud/mid", to: "other/fast" },
  );
  // Another editor changes d1 in the user file: writing team now would hide it.
  const changed = USER.replace(
    "d1: { model: cloud/small, effort: low }",
    "d1: { model: cloud/new }",
  );
  writeFileSync(f.user, changed);
  assert.throws(() => saveDelegation(plan, f.routing, f.location), /review it again/);
  assert.equal(f.read(f.project), workspace);
  assert.equal(f.read(), changed);
  assert.equal(f.routing.edited("team"), true);
  f.routing.resetSlot("team", "d3");
  assert.equal(f.routing.slot("team", "d3").model, "cloud/mid");
});

test("a save refuses even a comment-only edit to either reviewed layer", (t) => {
  for (const [scope, layer] of [
    ["user", "user"],
    ["user", "project"],
    ["workspace", "user"],
    ["workspace", "project"],
  ]) {
    const f = fixture(t, { workspace: "version: 1\n" });
    f.routing.setMode("manual");
    const plan = planDelegationSave(f.routing, f.location, scope);
    const changed = `${f.read(f[layer])}# another editor\n`;
    writeFileSync(f[layer], changed);
    assert.throws(
      () => saveDelegation(plan, f.routing, f.location),
      /review it again/,
      `${scope}/${layer}`,
    );
    assert.equal(f.read(), layer === "user" ? changed : USER);
    assert.equal(f.read(f.project), layer === "project" ? changed : "version: 1\n");
    assert.equal(f.routing.choices().mode, "manual", "refusing a save does not settle the choice");
    if (scope === "user" && layer === "user") {
      saveDelegation(planDelegationSave(f.routing, f.location, scope), f.routing, f.location);
      assert.equal(f.read().replace("  mode: manual\n", ""), changed);
      assert.match(f.read(), /^ {2}mode: manual$/mu);
    }
  }
});

for (const [scope, layer] of [
  ["user", "user"],
  ["workspace", "project"],
]) {
  test(`a same-path, same-content replacement is not the ${scope} file reviewed`, (t) => {
    const f = fixture(t, { workspace: "version: 1\n" });
    f.routing.setMode("manual");
    const plan = planDelegationSave(f.routing, f.location, scope);
    const original = join(f.base, "original.yaml");
    const target = f[layer];
    const bytes = f.read(target);
    renameSync(target, original);
    writeFileSync(target, bytes);
    assert.throws(() => saveDelegation(plan, f.routing, f.location), /review it again/);
    assert.equal(f.read(original), bytes);
    assert.equal(f.read(target), bytes);
  });
}

test("a workspace save requires trust again at confirmation", (t) => {
  const workspace = "version: 1\n";
  const f = fixture(t, { workspace });
  f.routing.setMode("manual");
  const plan = planDelegationSave(f.routing, f.location, "workspace");
  assert.throws(
    () => saveDelegation(plan, f.routing, { ...f.location, projectTrusted: false }),
    /needs a trusted project/,
  );
  assert.equal(f.read(f.project), workspace);
  assert.equal(f.read(), USER);
});

test("a final user symlink cannot redirect G but still supplies the user layer to W", (t) => {
  const workspace = "version: 1\n";
  const f = fixture(t, { workspace });
  const user = USER.replace("delegation:\n", "delegation:\n  mode: supervisor\n");
  writeFileSync(f.user, user);
  f.routing.setMode("manual");
  const userPlan = planDelegationSave(f.routing, f.location, "user");
  const dotfiles = join(f.base, "dotfiles");
  mkdirSync(dotfiles);
  const host = join(dotfiles, "host.yaml");
  const sibling = join(dotfiles, "alehouse.yaml");
  for (const path of [host, sibling]) writeFileSync(path, user);
  rmSync(f.user);
  symlinkSync(host, f.user);
  assert.throws(() => planDelegationSave(f.routing, f.location, "user"), /is a link/);
  assert.throws(() => saveDelegation(userPlan, f.routing, f.location), /is a link/);
  assert.equal(lstatSync(f.user).isSymbolicLink(), true);
  assert.equal(
    readDelegationSettings(f.location).settings.mode,
    "supervisor",
    "the startup reader follows the link",
  );
  for (const path of [host, sibling]) assert.equal(f.read(path), user);

  // The link resolves to host.yaml, not a writable Alehouse destination.
  // W must still compare that text without taking host.yaml.lock.
  const workspacePlan = planDelegationSave(f.routing, f.location, "workspace");
  const changed = `${user}# another editor\n`;
  writeFileSync(host, changed);
  writeFileSync(`${host}.lock`, "not W's lock\n");
  assert.throws(
    () => saveDelegation(workspacePlan, f.routing, f.location),
    /settings files changed/,
  );
  assert.equal(f.read(f.project), workspace);
  saveDelegation(planDelegationSave(f.routing, f.location, "workspace"), f.routing, f.location);
  assert.match(f.read(f.project), /^ {2}mode: manual$/mu);
  assert.equal(f.read(host), changed);
  assert.equal(f.read(sibling), user);
  assert.equal(f.read(`${host}.lock`), "not W's lock\n");
});

test("after a save the session keeps its routes; only what the file now decides stops being a change", (t) => {
  const team = (d1) => `version: 1
delegation:
  models:
    presets:
      team:
        version: "1"
        slots:
          d1: { model: ${d1} }
          d2: { model: w/2 }
          d3: { model: w/3 }
          d4: { model: w/4 }
          d5: { model: w/5 }
`;
  const f = fixture(t, { workspace: team("w/1") });
  f.routing.setMode("manual");
  f.routing.setModel("team", "d3", "other/fast");
  // Another editor changes a slot this session did not touch.
  writeFileSync(f.project, team("w/elsewhere"));
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.deepEqual(plan.overridden, ["team"]);
  saveDelegation(plan, f.routing, f.location);
  assert.match(f.read(), /\n {2}mode: manual\n/);
  assert.equal(f.routing.slot("team", "d1").model, "w/1", "the unreviewed edit stays out");
  assert.equal(f.routing.slot("team", "d3").model, "other/fast");
  assert.equal(f.routing.edited("team"), true, "the workspace still decides team here");
  assert.deepEqual(
    f.routing.choices(),
    {
      slots: { team: { d3: { model: "other/fast" } } },
    },
    "the saved mode is no longer a session choice",
  );
});

test("a save refuses choices that changed since the review, and a file changed under it", (t) => {
  const f = fixture(t);
  f.routing.setMode("manual");
  const plan = planDelegationSave(f.routing, f.location, "user");
  f.routing.setMode("supervisor");
  assert.throws(
    () => saveDelegation(plan, f.routing, f.location),
    /The choices changed since you reviewed this save; review it again\./,
  );
  f.routing.setMode("manual");
  writeFileSync(f.user, USER.replace("  enabled: true", "  mode: supervisor\n  enabled: true"));
  assert.throws(() => saveDelegation(plan, f.routing, f.location), /review it again/);
  assert.match(f.read(), /mode: supervisor/, "the file's own change stays");
});

test("a save that would leave the user file invalid on its own is refused", (t) => {
  const f = fixture(t, {
    workspace: `version: 1
delegation:
  models:
    presets:
      proj:
        version: "1"
        slots:
          d1: { model: p/1 }
          d2: { model: p/2 }
          d3: { model: p/3 }
          d4: { model: p/4 }
          d5: { model: p/5 }
`,
  });
  f.routing.usePreset("proj");
  const plan = planDelegationSave(f.routing, f.location, "user");
  assert.throws(
    () => saveDelegation(plan, f.routing, f.location),
    /The saved settings would be invalid: effective: delegation\.models\.defaultPreset: does not name a defined preset\./,
  );
  assert.equal(f.read(), USER);
});

test("an unwritable settings file is reported, never worked around", (t) => {
  if (process.getuid?.() === 0) return t.skip("root ignores permission bits");
  const f = fixture(t);
  f.routing.setMode("manual");
  const plan = planDelegationSave(f.routing, f.location, "user");
  f.readOnly(f.agentDir);
  assert.throws(() => saveDelegation(plan, f.routing, f.location), {
    message: `Cannot save ${f.user}: ${f.agentDir} is not writable`,
  });
  assert.equal(f.read(), USER);
});

test("the panel's G/W affordances request review of the respective scope, not a write", (t) => {
  const f = fixture(t);
  f.routing.setMode("manual");
  const requests = [];
  const panel = new DelegationPanel(
    { routing: f.routing, models: () => [], unfinished: () => 0 },
    (scope) => requests.push(scope),
  );
  const { length } = panel.render(80, 60);
  const save = panel.hints().find(({ key }) => key === "G");
  assert.deepEqual([save.label, save.also.key], ["save as default", "W"]);
  for (const key of ["g", "W"]) panel.handleInput(key);
  save.action(length);
  save.also.action(length);
  assert.deepEqual(requests, ["user", "workspace", "user", "workspace"]);
  assert.equal(f.read(), USER);
  assert.equal(existsSync(f.project), false);
  assert.deepEqual(f.routing.choices(), { mode: "manual", slots: {} });
});

test("the panel offers no save where the host cannot request review", (t) => {
  const f = fixture(t);
  f.routing.setMode("manual");
  const panel = new DelegationPanel({ routing: f.routing, models: () => [], unfinished: () => 0 });
  panel.render(80, 60);
  assert(!panel.hints().some(({ key }) => key === "G"));
  for (const key of ["g", "W"]) panel.handleInput(key);
  assert.deepEqual(f.routing.choices(), { mode: "manual", slots: {} });
  assert.equal(f.read(), USER);
  assert.equal(existsSync(f.project), false);
});

test("W lists every value of a user preset it copies whole into the workspace file", (t) => {
  const f = fixture(t, { workspace: "version: 1\n" });
  f.routing.setModel("team", "d3", "other/fast");
  const plan = planDelegationSave(f.routing, f.location, "workspace");
  assert.deepEqual(plan.lines, [
    { label: "team", from: "only in user settings", to: "copied whole to this file" },
    { label: "team version", from: "1", to: "1" },
    { label: "team d5", from: "cloud/big", to: "cloud/big" },
    { label: "team d5 effort", from: "high", to: "high" },
    { label: "team d4", from: "cloud/big", to: "cloud/big" },
    { label: "team d3", from: "cloud/mid", to: "other/fast" },
    { label: "team d3 effort", from: "medium", to: "medium" },
    { label: "team d2", from: "cloud/small", to: "cloud/small" },
    { label: "team d1", from: "cloud/small", to: "cloud/small" },
    { label: "team d1 effort", from: "low", to: "low" },
  ]);
  // Once the workspace file has it, only what differs.
  saveDelegation(plan, f.routing, f.location);
  f.routing.setModel("team", "d2", "other/fast");
  assert.deepEqual(planDelegationSave(f.routing, f.location, "workspace").lines, [
    { label: "team d2", from: "cloud/small", to: "other/fast" },
  ]);
});

test("the plan and receipt escape controls but the writer uses the original path", (t) => {
  const f = fixture(t, { workspace: "version: 1\n" });
  const odd = join(f.base, "two  spaces\u001b[31m\u202e\\");
  const file = join(odd, ".pi", "alehouse.yaml");
  mkdirSync(join(odd, ".pi"), { recursive: true });
  writeFileSync(file, "version: 1\n");
  const location = { ...f.location, cwd: odd };
  f.routing.setMode("manual");
  const plan = planDelegationSave(f.routing, location, "workspace");
  const shown = `${f.base}/two  spaces\\u{1b}[31m\\u{202e}\\u{5c}/.pi/alehouse.yaml`;
  assert.equal(plan.path, shown);
  assert.deepEqual(saveDelegation(plan, f.routing, location), { path: shown });
  assert.equal(f.read(file), "version: 1\ndelegation:\n  mode: manual\n");
  assert.equal(f.read(f.project), "version: 1\n");
});
