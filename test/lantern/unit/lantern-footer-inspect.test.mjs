import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";
import { createUiFixture, isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";

const agentDir = isolateFixtureAgentDir();
const workspace = join(dirname(agentDir), "workspace");
mkdirSync(join(workspace, ".pi"), { recursive: true });
const userPath = join(agentDir, "alehouse.yaml");
const workspacePath = join(workspace, ".pi", "alehouse.yaml");
const initialUser =
  'version: 1\nui:\n  footer:\n    left: [model, "status:ci:build"]\n    right: [health]\n  borderLabels: true\n';
const initialWorkspace = "version: 1\nui: { borderLabels: false }\n";
writeFileSync(userPath, initialUser);
writeFileSync(workspacePath, initialWorkspace);

const jiti = createJiti(import.meta.url, { fsCache: false });
const { default: lanternExtension } = await jiti.import("../../../packages/lantern/index.ts");
const { registerStats } = await jiti.import("../../../packages/lantern/stats.ts");

async function fixture(t, { extension = lanternExtension, trusted = false } = {}) {
  const f = createUiFixture("rpc");
  const notices = [];
  f.pi.getCommands = () => [...f.commands.keys()].map((name) => ({ name, source: "extension" }));
  Object.assign(f.ctx.ui, {
    theme: { fg: (_color, text) => text },
    setStatus() {},
    notify: (message, level) => notices.push({ message, level }),
  });
  f.ctx.cwd = workspace;
  const trust = t.mock.fn(() => trusted);
  f.ctx.isProjectTrusted = trust;
  f.ctx.sessionManager = { getSessionId: () => "lifecycle-session" };
  extension(f.pi);
  t.after(() => f.emit("session_shutdown"));
  await f.emit("session_start");
  assert.equal(trust.mock.callCount(), 0, "RPC startup must not sample settings trust");
  return {
    ...f,
    notices,
    stats: (args, ctx = f.ctx) => f.commands.get("alehouse-stats").handler(args, ctx),
  };
}

function assertFilesUnchanged(user = initialUser, ws = initialWorkspace) {
  assert.deepEqual(readdirSync(agentDir), ["alehouse.yaml"]);
  assert.deepEqual(readdirSync(workspace), [".pi"]);
  assert.deepEqual(readdirSync(join(workspace, ".pi")), ["alehouse.yaml"]);
  assert.equal(readFileSync(userPath, "utf8"), user);
  assert.equal(readFileSync(workspacePath, "utf8"), ws);
}

test("/alehouse-stats without arguments shows session activity without changing settings", async (t) => {
  const f = await fixture(t);
  await f.stats("");
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0].message, /^Stats · main session\n/u);
  assertFilesUnchanged();
});

test("/alehouse-stats footer reports saved ui.footer and ui.borderLabels with trust boundaries", async (t) => {
  const untrusted = await fixture(t, { trusted: false });
  await untrusted.stats(" footer ");
  assert.equal(untrusted.notices.length, 1);
  const [{ message, level }] = untrusted.notices;
  assert.equal(level, "info");
  assert.match(message, /^Lantern settings \|/u);
  assert.match(message, /User YAML: present; Workspace YAML: withheld \(project trust\)/u);
  assert.match(message, /Effective saved: user recipe/u);
  assert.match(message, /"status:ci:build"/u);
  assert.match(message, /Effective saved: true \(user; inlaid\)/u);
  assert.ok(message.includes(JSON.stringify(userPath)));
  assertFilesUnchanged();

  const trusted = await fixture(t, { trusted: true });
  await trusted.stats("footer");
  assert.equal(trusted.notices.length, 1);
  assert.equal(trusted.notices[0].level, "info");
  assert.match(trusted.notices[0].message, /Workspace YAML: present \(trusted\)/u);
  assert.match(trusted.notices[0].message, /Effective saved: false \(workspace; inset\)/u);
  assertFilesUnchanged();
});

test("/alehouse-stats footer shows user thresholds, including a safe diagnostic and the affected defaults", async (t) => {
  const f = await fixture(t);
  t.after(() => writeFileSync(userPath, initialUser));
  const saved = `version: 1
ui:
  contextUsage: {warningAt: 70, criticalAt: 88, colors: {normal: '#a0F', warning: orange}}
  cacheHitRate: {colors: {normal: text, critical: PRIVATE_BAD_COLOR}}
`;
  writeFileSync(userPath, saved);
  await f.stats("footer");
  const [{ message, level }] = f.notices;
  assert.equal(level, "error");
  const rows = message
    .split("\n")
    .filter((line) => /^(?:Invalid:|ui\.(?:contextUsage|cacheHitRate))/u.test(line));
  assert.equal(rows.length, 3);
  assert.match(rows[0], /^Invalid: user settings: ui\.cacheHitRate\.colors\.critical/);
  assert.match(
    rows[1],
    /^ui\.contextUsage .*warningAt: 70 \(user\), criticalAt: 88 \(user\), colors\.normal: "#a0F" \(user\), colors\.warning: orange \(user\), colors\.critical: error \(default\)/,
  );
  assert.match(
    rows[2],
    /^ui\.cacheHitRate .*warningBelow: 95 \(default\), criticalBelow: 90 \(default\), colors\.normal: success \(default\), colors\.warning: warning \(default\), colors\.critical: error \(default\)/,
  );
  assert.doesNotMatch(message, /PRIVATE_BAD_COLOR/);
  assertFilesUnchanged(saved);
});

test("/alehouse-stats footer marks explicitly saved default thresholds as user values", async (t) => {
  const f = await fixture(t);
  t.after(() => writeFileSync(userPath, initialUser));
  const saved = `version: 1
ui:
  contextUsage: {warningAt: 70, criticalAt: 90, colors: {normal: success, warning: warning, critical: error}}
  cacheHitRate: {warningBelow: 95, criticalBelow: 90, colors: {normal: success, warning: warning, critical: error}}
`;
  writeFileSync(userPath, saved);
  await f.stats("footer");
  assert.equal(f.notices.length, 1);
  const [{ message, level }] = f.notices;
  assert.equal(level, "info");
  assert.match(
    message,
    /ui\.contextUsage .*warningAt: 70 \(user\), criticalAt: 90 \(user\), colors\.normal: success \(user\), colors\.warning: warning \(user\), colors\.critical: error \(user\)/,
  );
  assert.match(
    message,
    /ui\.cacheHitRate .*warningBelow: 95 \(user\), criticalBelow: 90 \(user\), colors\.normal: success \(user\), colors\.warning: warning \(user\), colors\.critical: error \(user\)/,
  );
  assertFilesUnchanged(saved);
});

test("/alehouse-stats footer refuses unavailable project trust and redacts unsafe YAML errors", async (t) => {
  const f = await fixture(t);
  let cwdReads = 0;
  await f.stats("footer", {
    ...f.ctx,
    get cwd() {
      cwdReads++;
      throw new Error("must not read cwd when project trust is unavailable");
    },
    isProjectTrusted() {
      throw new Error("trust unavailable");
    },
  });
  assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0].level, "error");
  assert.match(f.notices[0].message, /Pi project trust is unavailable/u);
  assert.equal(cwdReads, 0);
  f.notices.length = 0;

  const secret = "PRIVATE_FOOTER_SECRET";
  t.after(() => writeFileSync(userPath, initialUser));
  writeFileSync(userPath, `version: 1\nui: [${secret}\n`);
  await f.stats("footer");
  assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0].level, "error");
  assert.match(
    f.notices[0].message,
    /^Invalid alehouse\.yaml: user settings at line \d+, column \d+\./u,
  );
  assert(!f.notices[0].message.includes(secret));
  assert(f.notices[0].message.includes(JSON.stringify(userPath)));
  f.notices.length = 0;

  writeFileSync(userPath, `version: 1\nui: { footer: { left: ["${secret}"], right: [] } }\n`);
  await f.stats("footer");
  assert.equal(f.notices.length, 1);
  assert.equal(f.notices[0].level, "error");
  assert.match(f.notices[0].message, /Invalid: user settings: ui\.footer:/u);
  assert(!f.notices[0].message.includes(secret));
});

test("registerStats without showFooterHelp does not opt into the standalone footer shortcut", async (t) => {
  const f = await fixture(t, { extension: (pi) => registerStats(pi) });
  await f.stats("footer");
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0].message, /^Usage: \/alehouse-stats \[close\]\n/u);
});
