import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { fixtureWorkspace, isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";

const agentDir = isolateFixtureAgentDir();
const cwd = fixtureWorkspace();
const sdk = await import("@earendil-works/pi-coding-agent");
const sdkModule = (path) =>
  import(new URL(path, import.meta.resolve("@earendil-works/pi-coding-agent")).href);
const { loadExtensions, loadExtensionFromFactory } = await sdkModule("core/extensions/loader.js");
const { AuthStorage } = await sdkModule("core/auth-storage.js");
const plugin = fileURLToPath(new URL("../../../packages/steward/index.ts", import.meta.url));
const template = (name) => ({
  name,
  description: "Synthetic Pi prompt template",
  content: "Host template: $1",
  filePath: join(cwd, `${name}.md`),
});

async function fixture(t, { templates = [], peer } = {}) {
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("Network is disabled"));
  const events = sdk.createEventBus();
  const loaded = await loadExtensions([plugin], cwd, events);
  assert.deepEqual(loaded.errors, []);
  if (peer) {
    loaded.extensions.unshift(await loadExtensionFromFactory(peer, cwd, events, loaded.runtime));
  }
  const modelRuntime = await sdk.ModelRuntime.create({
    credentials: AuthStorage.inMemory(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const provider = t.mock.method(modelRuntime, "streamSimple", () =>
    assert.fail("Provider is disabled"),
  );
  t.mock.method(modelRuntime, "getAvailableSnapshot", () => []);
  const manager = sdk.SessionManager.inMemory(cwd);
  const { session } = await sdk.createAgentSession({
    cwd,
    agentDir,
    noTools: "all",
    resourceLoader: {
      getExtensions: () => loaded,
      getSkills: () => ({ skills: [], diagnostics: [] }),
      getPrompts: () => ({ prompts: templates, diagnostics: [] }),
      getAgentsFiles: () => ({ agentsFiles: [] }),
      getSystemPrompt: () => undefined,
      getAppendSystemPrompt: () => [],
    },
    modelRuntime,
    sessionManager: manager,
    settingsManager: sdk.SettingsManager.inMemory({ cacheWarming: "off" }),
  });
  const notices = [],
    errors = [];
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
    assert.deepEqual(errors, []);
    assert.deepEqual(manager.buildSessionContext().messages, []);
    assert.deepEqual(session.getActiveToolNames(), []);
    assert.equal(provider.mock.callCount(), 0);
    assert.equal(network.mock.callCount(), 0);
  });
  await session.bindExtensions({
    mode: "rpc",
    onError: (error) => errors.push(error),
    uiContext: { notify: (text) => notices.push(text) },
  });
  const prompt = async (text) => {
    const disposition = [];
    await session.prompt(text, {
      streamingBehavior: "steer",
      preflightResult: (value) => disposition.push(value),
    });
    return disposition;
  };
  return { session, notices, prompt };
}

test("Steward skips settings lookup for help, invalid flags and a closed session's startup guidance", async (t) => {
  const { session, prompt, notices } = await fixture(t);
  assert.deepEqual(
    session.extensionRunner.getRegisteredCommands().map(({ invocationName }) => invocationName),
    ["alehouse-delegation"],
  );
  // Watch probes of the absent user file only after the plugin's startup read.
  const stats = t.mock.method(fs, "lstatSync");
  syncBuiltinESMExports();
  t.after(() => {
    stats.mock.restore();
    syncBuiltinESMExports();
  });
  const probed = () =>
    stats.mock.calls.some(({ arguments: [path] }) => path === join(agentDir, "alehouse.yaml"));
  assert.deepEqual(await prompt("/alehouse-delegation --help"), ["handled"]);
  assert.match(notices.shift(), /^Usage: \/alehouse-delegation\b/u);
  for (const flag of ["--help", "--unknown"]) {
    assert.deepEqual(await prompt(`/alehouse-delegation settings ${flag}`), ["handled"]);
    assert.match(notices.shift(), /^Usage: \/alehouse-delegation settings\b/u);
    assert.deepEqual(await prompt(`/alehouse-delegation --status ${flag}`), ["handled"]);
    assert.match(notices.shift(), /^Usage: \/alehouse-delegation --status \[ROLE\]/u);
  }
  for (const action of ["on", "--status"]) {
    assert.deepEqual(await prompt(`/alehouse-delegation ${action}`), ["handled"]);
    const closed = notices.shift();
    assert.match(closed, /not open in this session/u);
    assert.match(closed, /No roles were configured at startup/u);
    assert.match(closed, /\/alehouse-delegation settings\b/u);
    assert.match(closed, /\/new\b/u);
  }
  const runner = session.extensionRunner;
  const command = runner.getCommand("alehouse-delegation");
  assert.deepEqual(command.getArgumentCompletions("--status "), [
    { value: "--status --help", label: "--status --help" },
  ]);
  await runner.getShortcuts({}).get("alt+s").handler(runner.createContext());
  assert.match(notices.shift(), /No roles were configured at startup/u);
  assert.deepEqual(notices, []);
  assert.equal(probed(), false, "only explicit inspection should reread the file");
  assert.deepEqual(await prompt("/alehouse-delegation settings --json"), ["handled"]);
  assert.equal(probed(), true, "the same probe observes a real settings lookup");
});

test("Steward keeps Pi's suffix in help and the settings suggestion when delegation is closed", async (t) => {
  const foreign = t.mock.fn(async () => {});
  const { prompt, notices } = await fixture(t, {
    peer: (pi) => pi.registerCommand("alehouse-delegation", { handler: foreign }),
  });
  const command = "/alehouse-delegation:2";
  assert.deepEqual(await prompt(`${command} --help`), ["handled"]);
  assert.match(notices.shift(), /^Usage: \/alehouse-delegation:2 /u);
  assert.deepEqual(await prompt(`${command} settings --help`), ["handled"]);
  assert.match(notices.shift(), /^Usage: \/alehouse-delegation:2 settings /u);
  assert.deepEqual(await prompt(`${command} --status --help`), ["handled"]);
  assert.match(notices.shift(), /^Usage: \/alehouse-delegation:2 --status /u);
  assert.deepEqual(await prompt(command), ["handled"]);
  assert.match(notices.shift(), /\/alehouse-delegation:2 settings\b/u);
  assert.equal(foreign.mock.callCount(), 0);
});

test("Steward leaves a matching delegation prompt template to Pi", async (t) => {
  const { session, prompt, notices } = await fixture(t, {
    templates: [template("alehouse-delegation")],
  });
  // Observe Pi's actual prompt expansion through queueing, without a model turn.
  const streaming = t.mock.getter(session, "isStreaming", () => true);
  try {
    assert.deepEqual(await prompt("/alehouse-delegation --help"), ["queued"]);
    assert.deepEqual(session.getSteeringMessages(), ["Host template: --help"]);
    assert.deepEqual(notices, []);
  } finally {
    streaming.mock.restore();
    session.clearQueue();
  }
  assert.deepEqual(session.extensionRunner.getRegisteredCommands(), []);
  const runner = session.extensionRunner;
  await runner.getShortcuts({}).get("alt+s").handler(runner.createContext());
  assert.equal(notices.length, 1);
  assert.match(notices[0], /No roles were configured at startup/u);
  assert.match(notices[0], /If .*picker.*Steward.*settings/u);
  assert.match(notices[0], /\/new\b/u);
  assert.doesNotMatch(notices[0], /\/alehouse-delegation/u);
});
