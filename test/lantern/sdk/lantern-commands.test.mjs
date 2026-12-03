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
const leaves = ["context", "cost", "stats"];

async function fixture(t, { templateNames = [], peer } = {}) {
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("Network is disabled"));
  const events = sdk.createEventBus();
  const loaded = await loadExtensions([lantern], cwd, events);
  assert.deepEqual(loaded.errors, []);
  if (peer) {
    loaded.extensions.push(await loadExtensionFromFactory(peer, cwd, events, loaded.runtime));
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
    peer ? ["stats"] : [],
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

async function expectList(f, names) {
  assert.deepEqual(await f.prompt("/alehouse"), ["handled"]);
  const [help, ...rows] = f.notices.splice(0, 1)[0].split("\n");
  assert.match(help, /^Usage: \/alehouse /u);
  assert.deepEqual(
    rows.map((row) => row.trim().split(/\s/u)[0]),
    names,
  );
  const completion = f.session.extensionRunner.getCommand("alehouse").getArgumentCompletions("");
  assert.deepEqual(
    completion.map(({ value }) => value),
    names,
  );
}

async function expectHelp(f, input, name) {
  assert.deepEqual(await f.prompt(input), ["handled"]);
  assert.ok(f.notices.shift()?.startsWith(`Usage: /${name}`));
}

test("Lantern registers each unclaimed leaf both directly and under /alehouse", async (t) => {
  const f = await fixture(t);
  assert.deepEqual(f.commands(), ["alehouse", ...leaves]);
  await expectList(f, leaves);
  for (const name of leaves) {
    await expectHelp(f, `/${name} --help`, name);
    await expectHelp(f, `/alehouse ${name} --help`, name);
  }
  assert.deepEqual(f.notices, []);
});

for (const name of leaves) {
  test(`Lantern leaves an existing /${name} prompt template to Pi`, async (t) => {
    const f = await fixture(t, { templateNames: [name] });
    const remaining = leaves.filter((leaf) => leaf !== name);
    assert.deepEqual(f.commands(), ["alehouse", ...remaining]);
    await expectList(f, remaining);
    assert.deepEqual(await f.prompt(`/alehouse ${name} --help`), ["handled"]);
    assert.match(f.notices.shift(), /^Unknown or unavailable Alehouse subcommand\./u);
    for (const leaf of remaining) await expectHelp(f, `/alehouse ${leaf} --help`, leaf);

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

test("an existing /alehouse template leaves Lantern's direct commands usable", async (t) => {
  const f = await fixture(t, { templateNames: ["alehouse"] });
  assert.deepEqual(f.commands(), leaves);
  for (const name of leaves) await expectHelp(f, `/${name} --help`, name);
  assert.deepEqual(f.notices, []);
});

test("Pi still suffixes extension-extension duplicates and /alehouse omits that leaf", async (t) => {
  const foreign = t.mock.fn(async () => {});
  const f = await fixture(t, { peer: (pi) => pi.registerCommand("stats", { handler: foreign }) });
  assert.deepEqual(f.commands(), ["alehouse", "context", "cost", "stats:1", "stats:2"]);
  await expectList(f, ["context", "cost"]);
  await expectHelp(f, "/stats:1 --help", "stats");
  assert.equal(foreign.mock.callCount(), 0);
  assert.deepEqual(await f.prompt("/stats:2"), ["handled"]);
  assert.equal(foreign.mock.callCount(), 1);
  assert.deepEqual(f.notices, []);
});
