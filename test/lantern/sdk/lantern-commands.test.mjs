// Pinned Pi command dispatch with source Lantern, synthetic templates and no provider.
import assert from "node:assert/strict";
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
const lantern = fileURLToPath(new URL("../../../packages/lantern/index.ts", import.meta.url));
const lanternCommands = ["alehouse-context", "alehouse-cost", "alehouse-stats"];

async function fixture(t, { templateNames = [], peer } = {}) {
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("Network is disabled"));
  const events = sdk.createEventBus();
  const loaded = await loadExtensions([lantern], cwd, events);
  assert.deepEqual(loaded.errors, []);
  if (peer) {
    const register = (pi) => pi.registerCommand(peer.name, { handler: peer.handler });
    loaded.extensions.push(await loadExtensionFromFactory(register, cwd, events, loaded.runtime));
  }
  const templates = templateNames.map((name) => ({
    name,
    content: `Host ${name} template: $1`,
    description: "Synthetic installed prompt template",
    filePath: join(cwd, `${name}.md`),
  }));
  const resourceLoader = {
    getExtensions: () => loaded,
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: templates, diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => undefined,
    getAppendSystemPrompt: () => [],
  };
  const modelRuntime = await sdk.ModelRuntime.create({
    credentials: AuthStorage.inMemory(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const provider = t.mock.method(modelRuntime, "streamSimple", () =>
    assert.fail("Provider is disabled"),
  );
  // Do not choose a model even if this test was launched with provider env vars.
  t.mock.method(modelRuntime, "getAvailableSnapshot", () => []);
  const manager = sdk.SessionManager.inMemory(cwd);
  const { session } = await sdk.createAgentSession({
    cwd,
    agentDir,
    resourceLoader,
    modelRuntime,
    sessionManager: manager,
    noTools: "all",
    settingsManager: sdk.SettingsManager.inMemory(
      { cacheWarming: "off" },
      { projectTrusted: false },
    ),
  });
  const initialModel = session.model;
  assert.equal(initialModel?.api, "unknown", "Pi uses a placeholder instead of a provider model");
  const notices = [];
  const effects = [];
  const errors = [];
  t.after(async () => {
    await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
    assert.deepEqual(errors, []);
    assert.deepEqual(effects, [], "discovery and help must not mount any UI");
    assert.equal(provider.mock.callCount(), 0);
    assert.equal(network.mock.callCount(), 0);
    assert.deepEqual(manager.buildSessionContext().messages, []);
    assert.equal(session.model, initialModel);
    assert.deepEqual(session.getActiveToolNames(), []);
  });
  const commands = () =>
    session.extensionRunner
      .getRegisteredCommands()
      .map(({ invocationName }) => invocationName)
      .sort();
  assert.deepEqual(
    commands(),
    peer ? [peer.name] : [],
    "Lantern registers no commands at factory load",
  );
  await session.bindExtensions({
    mode: "rpc",
    onError: (error) => errors.push(error),
    uiContext: {
      notify: (message) => notices.push(message),
      setStatus() {},
      setFooter: () => effects.push("footer"),
      setWidget: () => effects.push("widget"),
      custom: () => effects.push("custom"),
      theme: { bold: (text) => text, fg: (_color, text) => text },
    },
  });
  assert.deepEqual(notices, [], "startup must not invoke a command");
  const prompt = async (input, options = {}) => {
    const preflight = [];
    await session.prompt(input, { ...options, preflightResult: (value) => preflight.push(value) });
    return preflight;
  };
  return { commands, notices, prompt, session };
}

async function expectHelp(f, invocation) {
  assert.deepEqual(await f.prompt(`/${invocation} --help`), ["handled"]);
  const help = f.notices.shift();
  assert.ok(help?.startsWith(`Usage: /${invocation} `), help);
  return help;
}

test("Lantern registers only its three prefixed commands", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(f.commands(), lanternCommands);
  for (const name of lanternCommands) await expectHelp(f, name);
  assert.deepEqual(f.notices, []);
});

for (const name of lanternCommands) {
  test(`Lantern leaves an existing /${name} prompt template to Pi`, async (t) => {
    const f = await fixture(t, { templateNames: [name] });
    const remaining = lanternCommands.filter((command) => command !== name);
    assert.deepEqual(f.commands(), remaining);
    for (const command of remaining) await expectHelp(f, command);

    // Use Pi's queueing path to observe the actual template expansion without
    // starting a run or providing a model, credential, tool or network access.
    const streaming = t.mock.getter(f.session, "isStreaming", () => true);
    assert.deepEqual(await f.prompt(`/${name} --help`, { streamingBehavior: "steer" }), ["queued"]);
    assert.deepEqual(f.session.getSteeringMessages(), [`Host ${name} template: --help`]);
    streaming.mock.restore();
    f.session.clearQueue();
    assert.deepEqual(f.notices, []);
  });
}

test("bare host names do not collide with Lantern commands", async (t) => {
  const foreign = t.mock.fn(async () => {});
  const f = await fixture(t, {
    peer: { name: "stats", handler: foreign },
    templateNames: ["alehouse", "context", "cost"],
  });
  assert.deepEqual(f.commands(), [...lanternCommands, "stats"]);
  for (const name of lanternCommands) await expectHelp(f, name);
  assert.equal(foreign.mock.callCount(), 0);
  assert.deepEqual(await f.prompt("/stats"), ["handled"]);
  assert.equal(foreign.mock.callCount(), 1);
  assert.deepEqual(f.notices, []);
});

for (const name of lanternCommands) {
  test(`/${name} help keeps Pi's suffix and leaves the other extension callable`, async (t) => {
    const foreign = t.mock.fn(async () => {});
    const f = await fixture(t, { peer: { name, handler: foreign } });
    const ours = `${name}:1`;
    const theirs = `${name}:2`;
    const remaining = lanternCommands.filter((command) => command !== name);
    assert.deepEqual(f.commands(), [...remaining, ours, theirs].sort());
    const help = await expectHelp(f, ours);
    const { description } = f.session.extensionRunner.getCommand(ours);
    for (const text of [help, description]) assert.ok(!text.includes(`/${name} `), text);
    assert.equal(foreign.mock.callCount(), 0);
    assert.deepEqual(await f.prompt(`/${theirs}`), ["handled"]);
    assert.equal(foreign.mock.callCount(), 1);
    assert.deepEqual(f.notices, []);
  });
}
