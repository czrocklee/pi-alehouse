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
const { loadExtensions } = await sdkModule("core/extensions/loader.js");
const { AuthStorage } = await sdkModule("core/auth-storage.js");
const plugin = fileURLToPath(new URL("../../../packages/steward/index.ts", import.meta.url));
const template = (name) => ({
  name,
  description: "Synthetic Pi prompt template",
  content: "Host template: $1",
  filePath: join(cwd, `${name}.md`),
});

async function fixture(t, entry, templates = []) {
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("Network is disabled"));
  const events = sdk.createEventBus();
  const loaded = await loadExtensions([entry], cwd, events);
  assert.deepEqual(loaded.errors, []);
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

test("both delegation commands show help and reject invalid flags without reading settings", async (t) => {
  const { prompt, notices } = await fixture(t, plugin);
  // Watch probes of the absent user file only after the plugin's startup read.
  const stats = t.mock.method(fs, "lstatSync");
  syncBuiltinESMExports();
  t.after(() => {
    stats.mock.restore();
    syncBuiltinESMExports();
  });
  const probed = () =>
    stats.mock.calls.some(({ arguments: [path] }) => path === join(agentDir, "alehouse.yaml"));
  assert.deepEqual(await prompt("/alehouse"), ["handled"]);
  const help = notices.shift();
  assert.match(help, /^ {2}delegation {2}/mu);
  for (const command of ["/alehouse-delegation", "/alehouse delegation"]) {
    assert.deepEqual(await prompt(`${command} --help`), ["handled"]);
    assert.match(notices.shift(), /^Usage: \/alehouse-delegation\b/u);
    for (const flag of ["--help", "--unknown"]) {
      assert.deepEqual(await prompt(`${command} settings ${flag}`), ["handled"]);
      assert.match(notices.shift(), /^Usage: \/alehouse-delegation settings\b/u);
    }
  }
  assert.deepEqual(notices, []);
  assert.equal(probed(), false, "help and invalid flags skip settings lookup");
  assert.deepEqual(await prompt("/alehouse-delegation settings --json"), ["handled"]);
  assert.equal(probed(), true, "the same probe observes a real settings lookup");
});

test("Steward leaves a matching delegation prompt template to Pi", async (t) => {
  const { session, prompt, notices } = await fixture(t, plugin, [template("alehouse-delegation")]);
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
  assert.deepEqual(await prompt("/alehouse"), ["handled"]);
  assert.doesNotMatch(notices.shift(), /^ {2}delegation {2}/mu);
  assert.deepEqual(await prompt("/alehouse delegation --help"), ["handled"]);
  assert.match(notices.shift(), /^Unknown or unavailable Alehouse subcommand\./u);
});
