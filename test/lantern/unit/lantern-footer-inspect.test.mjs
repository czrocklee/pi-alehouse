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
    stats: (args, ctx = f.ctx) => f.commands.get("stats").handler(args, ctx),
  };
}

function assertFilesUnchanged(user = initialUser, ws = initialWorkspace) {
  assert.deepEqual(readdirSync(agentDir), ["alehouse.yaml"]);
  assert.deepEqual(readdirSync(workspace), [".pi"]);
  assert.deepEqual(readdirSync(join(workspace, ".pi")), ["alehouse.yaml"]);
  assert.equal(readFileSync(userPath, "utf8"), user);
  assert.equal(readFileSync(workspacePath, "utf8"), ws);
}

test("Lantern keeps bare /stats and contributes its existing commands to /alehouse", async (t) => {
  const f = await fixture(t);
  assert.deepEqual([...f.commands.keys()].sort(), ["alehouse", "context", "cost", "stats"]);
  await f.stats("");
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0].message, /^Stats · main session, since opening/u);
  assertFilesUnchanged();
});

test("/stats footer reports saved ui.footer and ui.borderLabels with trust boundaries", async (t) => {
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

test("/stats footer refuses unavailable project trust and redacts unsafe YAML errors", async (t) => {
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
  assert.match(f.notices[0].message, /^Stats · main session, since opening/u);
});
