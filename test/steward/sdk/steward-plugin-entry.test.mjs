import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const fixtureFlag = "ALEHOUSE_STEWARD_PLUGIN_ENTRY_FIXTURE";
if (process.env[fixtureFlag] === "1") {
  await registerCases();
} else {
  test("Steward plugin entry with the offline pinned SDK", (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "alehouse-plugin-entry-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = (name) => {
      const path = join(root, name);
      mkdirSync(path);
      return path;
    };
    // Do not inherit credentials, active Pi state, or executable search paths.
    const result = spawnSync(process.execPath, ["--test", import.meta.filename], {
      cwd: dir("workspace"),
      env: {
        [fixtureFlag]: "1",
        HOME: dir("home"),
        PATH: dir("empty-path"),
        XDG_CONFIG_HOME: dir("config"),
        XDG_CACHE_HOME: dir("cache"),
        XDG_DATA_HOME: dir("data"),
        XDG_STATE_HOME: dir("state"),
        XDG_RUNTIME_DIR: dir("runtime"),
        TMPDIR: dir("tmp"),
        PI_CODING_AGENT_DIR: dir("agent"),
        PI_CODING_AGENT_SESSION_DIR: dir("sessions"),
        PI_OFFLINE: "1",
      },
      encoding: "utf8",
      timeout: 30_000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

async function registerCases() {
  const sdk = await import("@earendil-works/pi-coding-agent");
  const ai = await import("@earendil-works/pi-ai");
  const { createJiti } = await import("jiti");
  const source = createJiti(import.meta.url, { fsCache: false });
  const { default: steward } = await source.import("../../../packages/steward/index.ts");
  const { SessionRouting } = await source.import(
    "../../../packages/steward/runtime/session-routing.ts",
  );
  const cwd = process.cwd();
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const userYaml = join(agentDir, "alehouse.yaml");
  const provider = "plugin-entry-fixture";
  const instructions = "Use these literal fixture instructions.";
  const configured = `version: 1
delegation:
  enabled: true
  childSkills: false
  roles:
    fixture:
      description: Fixture role
      instructions: ${instructions}
      tools: [read]
  models:
    defaultPreset: team
    presets:
      team:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: ${provider}/child, effort: off }`).join("\n")}
`;
  const off = configured.replace("enabled: true", "enabled: false");
  const wide = configured.replace(
    "    presets:\n",
    `    presets:
      wide:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: ${provider}/scout-child, effort: off }`).join("\n")}
`,
  );
  const presetEntry = "pi-alehouse:steward:session-preset:v1";
  const noRoutes =
    "No saved role can run here: each lists a tool that is not active in this session or that a child cannot load (MCP, or from -e or an SDK host).";
  const delegationUsage =
    "Usage: /alehouse-delegation [on|off|<preset>|settings [--json]]\nWithout an argument, open the Delegation panel (fullscreen) or show the current choice. on shows the agent_* tools; off hides them and is refused while work is unfinished. A preset name routes new Agents of roles without a role preset through that preset. In the fullscreen panel, G reviews a user save and W reviews a trusted workspace save. settings inspects saved alehouse.yaml values (--json prints machine-readable status).";
  // A pending promise holds every child response until a case releases it.
  let held = Promise.resolve();
  const unexpected = (operation) => () => assert.fail(`Unexpected ${operation}`);

  const settings = () =>
    sdk.SettingsManager.inMemory(
      { cacheWarming: "off", compaction: { enabled: false }, retry: { enabled: false } },
      { projectTrusted: false },
    );

  async function fixture(
    t,
    {
      yaml = configured,
      noTools,
      sessionManager = sdk.SessionManager.inMemory(cwd),
      plugin = steward,
    } = {},
  ) {
    await writeFile(userYaml, yaml);
    const network = t.mock.method(globalThis, "fetch", unexpected("fetch"));
    const notices = [];
    const errors = [];
    const requests = [];
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new ai.InMemoryModelsStore(),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    modelRuntime.registerProvider(provider, {
      api: provider,
      apiKey: "synthetic-not-a-credential",
      baseUrl: "https://invalid.invalid",
      models: [{ id: "parent" }, { id: "child" }, { id: "scout-child" }],
      streamSimple(model, context) {
        requests.push({
          model: model.id,
          system: ai.getCurrentSystemPrompt(context.messages),
          tools: ai.getCurrentTools(context.messages).map(({ name }) => name),
        });
        const stream = ai.createAssistantMessageEventStream();
        const message = {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [{ type: "text", text: "Fixture result." }],
          stopReason: "stop",
          timestamp: Date.now(),
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        const gate = held;
        void gate.then(() => {
          stream.push({ type: "start", partial: message });
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
        });
        return stream;
      },
    });
    const settingsManager = settings();
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noContextFiles: true,
      noPromptTemplates: true,
      extensionFactories: [plugin],
    });
    await resourceLoader.reload();
    const { session: parent, extensionsResult } = await sdk.createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      model: modelRuntime.getModel(provider, "parent"),
      settingsManager,
      resourceLoader,
      sessionManager,
      ...(noTools === undefined ? {} : { noTools }),
    });
    t.after(async () => {
      try {
        await parent.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      } finally {
        parent.dispose();
      }
      assert.deepEqual(errors, []);
      assert.equal(network.mock.callCount(), 0);
    });
    assert.deepEqual(extensionsResult.errors, []);
    await parent.bindExtensions({
      mode: "rpc",
      uiContext: { notify: (message) => notices.push(message) },
      onError: (error) => errors.push(error),
    });
    return {
      parent,
      notices,
      requests,
      async status(command = "/alehouse-delegation settings --json") {
        assert.deepEqual(notices, []);
        const dispositions = [];
        await parent.prompt(command, { preflightResult: (value) => dispositions.push(value) });
        assert.deepEqual(dispositions, ["handled"]);
        assert.equal(notices.length, 1);
        return JSON.parse(notices.pop());
      },
      async call(name, args = {}, id = "fixture-call") {
        const tool = parent.getToolDefinition(name);
        assert(tool, `Missing tool: ${name}`);
        const ctx = parent.extensionRunner.createToolContext(id, undefined);
        const result = await tool.execute(id, args, undefined, undefined, ctx);
        return JSON.parse(result.content[0].text);
      },
    };
  }

  test("Pi with noTools: all keeps saved status without exposing parent tools", async (t) => {
    const f = await fixture(t, { noTools: "all" });
    assert.deepEqual(f.parent.getActiveToolNames(), [], "respect the parent SDK tool exclusion");
    // The role needs read, which Pi withheld: no Owner opens and nothing publishes.
    assert.deepEqual(f.notices.splice(0), [noRoutes]);
    const expected = { state: "configured", enabled: true, roles: ["fixture"], preset: "team" };
    assert.deepEqual(await f.status(), expected);
    assert.deepEqual(await f.status("/alehouse delegation settings --json"), expected);
    assert.deepEqual(f.requests, []);
  });

  test("saved Off stays quiet when no role can run, and turning it on says why", async (t) => {
    const f = await fixture(t, { yaml: off, noTools: "all" });
    assert.deepEqual(f.notices, []);
    await f.parent.prompt("/alehouse-delegation on", { preflightResult: () => {} });
    assert.deepEqual(f.notices.splice(0), [noRoutes]);
    assert.deepEqual(f.parent.getActiveToolNames(), []);
  });

  test("saved Off opens the Owner with its tools hidden until the session turns it on", async (t) => {
    const f = await fixture(t, { yaml: off });
    const command = async (text) => {
      await f.parent.prompt(text, { preflightResult: () => {} });
      return f.notices.splice(0);
    };
    const parentTools = () =>
      f.parent.getActiveToolNames().filter((name) => name.startsWith("agent_"));
    assert.deepEqual(f.notices, []);
    assert.deepEqual(parentTools(), []);
    assert.deepEqual(await command("/alehouse-delegation"), [
      `Delegation: off. Presets: team.\n${delegationUsage}`,
    ]);
    assert.deepEqual(await command("/alehouse-delegation on"), [
      "Delegation is on for this session.",
    ]);
    assert(parentTools().includes("agent_spawn"));
    assert.deepEqual(await command("/alehouse-delegation on"), [
      "Delegation is already on in this session.",
    ]);
    await f.call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      reasoning_difficulty: 1,
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
    const waited = await f.call("agent_wait", { agents: ["finch"], timeout_sec: 1 });
    assert.equal(waited.tasks[0].status, "completed");
    // Nothing was saved: the file still starts sessions Off.
    assert.equal(await readFile(userYaml, "utf8"), off);
    assert.equal((await f.status()).enabled, false);
  });

  test("configured plugin entry keeps its startup snapshot while status inspects saved YAML", async (t) => {
    const f = await fixture(t);
    assert.deepEqual(f.notices, []);
    assert(f.parent.getActiveToolNames().includes("agent_spawn"));

    // Status inspects current saved files, while the open Owner keeps its startup snapshot.
    await writeFile(userYaml, off.replace(instructions, "New on-disk instructions."));
    assert.deepEqual(await f.status(), {
      state: "configured",
      enabled: false,
      roles: ["fixture"],
      preset: "team",
    });

    await f.call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      reasoning_difficulty: 1,
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
    const waited = await f.call("agent_wait", { agents: ["finch"], timeout_sec: 1 });
    assert.equal(waited.tasks[0].status, "completed");
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].model, "child");
    assert(f.requests[0].system.includes(instructions));
    assert.deepEqual(f.requests[0].tools.sort(), ["ask_parent", "read", "tell_parent"]);
    assert.deepEqual(await f.call("agent_kill", { agent: "finch" }), {
      agent: "finch",
      agent_status: "released",
      label: "Fixture task",
    });
  });

  test("each role routes through its own preset, else the default", async (t) => {
    const scoutInstructions = "Scout the fixture quickly.";
    const roles = `  roles:
    fixture:
      description: Fixture role
      instructions: ${instructions}
      tools: [read]
    scout:
      description: Scout role
      instructions: ${scoutInstructions}
      tools: [read]
    reviewer:
      description: Reviewer role
      instructions: Review the fixture.
      tools: [read]
`;
    const yaml = configured.replace(/ {2}roles:\n[\s\S]*?(?= {2}models:)/, roles).replace(
      "    presets:\n",
      `    rolePresets: { scout: cheap }
    presets:
      cheap:
        version: cheap-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: ${provider}/scout-child, effort: off }`).join("\n")}
`,
    );
    const f = await fixture(t, { yaml });
    assert.deepEqual(f.notices, []);
    assert.deepEqual(await f.status(), {
      state: "configured",
      enabled: true,
      roles: ["fixture", "reviewer", "scout"],
      preset: "team",
      rolePresets: { scout: "cheap" },
    });
    const spawn = f.parent.getToolDefinition("agent_spawn");
    assert.deepEqual(spawn.parameters.properties.role.enum, ["fixture", "scout", "reviewer"]);
    for (const [agent, role] of [
      ["finch", "fixture"],
      ["wren", "scout"],
    ])
      await f.call(
        "agent_spawn",
        {
          agent,
          role,
          reasoning_difficulty: 2,
          prompt: "Complete the fixture task.",
          label: `Fixture ${role}`,
        },
        `spawn-${agent}`,
      );
    const waited = await f.call("agent_wait", { agents: ["finch", "wren"], timeout_sec: 1 });
    assert.deepEqual(
      waited.tasks.map(({ status }) => status),
      ["completed", "completed"],
    );
    const byModel = Object.fromEntries(f.requests.map((request) => [request.model, request]));
    assert.deepEqual(Object.keys(byModel).sort(), ["child", "scout-child"]);
    assert(byModel.child.system.includes(instructions));
    assert(byModel["scout-child"].system.includes(scoutInstructions));

    // Without a default, every role needs its own preset.
    await writeFile(userYaml, yaml.replace("    defaultPreset: team\n", ""));
    assert.deepEqual(await f.status(), { state: "invalid_settings" });
    await writeFile(
      userYaml,
      yaml
        .replace("    defaultPreset: team\n", "")
        .replace("rolePresets: {", "rolePresets: { fixture: team, reviewer: team,"),
    );
    assert.deepEqual(await f.status(), {
      state: "configured",
      enabled: true,
      roles: ["fixture", "reviewer", "scout"],
      rolePresets: { fixture: "team", reviewer: "team", scout: "cheap" },
    });
    // A choice for an undefined role makes the saved settings invalid.
    await writeFile(userYaml, yaml.replace("scout: cheap", "ghost: cheap"));
    assert.deepEqual(await f.status(), { state: "invalid_settings" });
  });

  test("/alehouse-delegation routes new Agents for this session only, and Off waits for unfinished work", async (t) => {
    const f = await fixture(t, { yaml: wide });
    const command = async (text) => {
      const dispositions = [];
      await f.parent.prompt(text, { preflightResult: (value) => dispositions.push(value) });
      assert.deepEqual(dispositions, ["handled"]);
      return f.notices.splice(0);
    };
    let calls = 0;
    const spawn = (agent) =>
      f.call(
        "agent_spawn",
        {
          agent,
          role: "fixture",
          reasoning_difficulty: 1,
          prompt: "Complete the fixture task.",
          label: "Fixture task",
        },
        `spawn-${++calls}`,
      );
    const parentTools = () =>
      f.parent.getActiveToolNames().filter((name) => name.startsWith("agent_"));
    assert(parentTools().includes("agent_spawn"));

    assert.deepEqual(await command("/alehouse-delegation wide"), [
      "New Agents in roles without a role preset use wide for this session.",
    ]);
    let release;
    held = new Promise((resolve) => (release = resolve));
    t.after(() => release());
    await spawn("finch");
    const [refused] = await command("/alehouse-delegation off");
    assert.match(refused, /^Delegation stays on: [1-9]\d* unfinished/);
    assert(parentTools().includes("agent_spawn"));
    release();
    held = Promise.resolve();
    const waited = await f.call("agent_wait", { agents: ["finch"], timeout_sec: 1 }, "wait-finch");
    assert.equal(waited.tasks[0].status, "completed");
    assert.deepEqual(
      f.requests.map(({ model }) => model),
      ["scout-child"],
    );

    assert.deepEqual(await command("/alehouse-delegation off"), [
      "Delegation is off: the agent_* tools are hidden until you turn it on.",
    ]);
    assert.deepEqual(parentTools(), []);
    await assert.rejects(spawn("robin"), /Parent tools unavailable/);

    // Choosing a preset does not turn delegation back on.
    assert.deepEqual(await command("/alehouse-delegation team"), [
      "New Agents in roles without a role preset use team once delegation is on.",
    ]);
    assert.deepEqual(parentTools(), []);
    assert.deepEqual(await command("/alehouse-delegation on"), [
      "Delegation is on for this session.",
    ]);
    assert(parentTools().includes("agent_spawn"));
    await spawn("robin");
    await f.call("agent_wait", { agents: ["robin"], timeout_sec: 1 }, "wait-robin");
    assert.deepEqual(
      f.requests.map(({ model }) => model),
      ["scout-child", "child"],
    );

    assert.match(
      (await command("/alehouse-delegation nope"))[0],
      /No preset named nope. Presets: wide, team\./,
    );
    assert.match(
      (await command("/alehouse-delegation"))[0],
      /^Delegation: lead\/team\. Presets: wide, team\./,
    );
    // Only the session preset changed: settings still reads the file's default.
    assert.equal(await readFile(userYaml, "utf8"), wide);
    assert.equal((await f.status()).preset, "team");
  });

  async function handoffFixture(
    t,
    {
      yaml = configured,
      extensionFactories = [],
      sessionManager = sdk.SessionManager.inMemory(cwd),
    } = {},
  ) {
    await writeFile(userYaml, yaml);
    const network = t.mock.method(globalThis, "fetch", unexpected("fetch"));
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new ai.InMemoryModelsStore(),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    modelRuntime.registerProvider(provider, {
      api: provider,
      apiKey: "synthetic-not-a-credential",
      baseUrl: "https://invalid.invalid",
      models: [{ id: "parent" }, { id: "child" }, { id: "scout-child" }],
      streamSimple: unexpected("model request"),
    });
    // A user's own /clear in another extension, as the Steward contract describes it.
    const clear = (pi) =>
      pi.registerCommand("clear", {
        description: "Start a new session",
        handler: async (_args, ctx) => {
          const handoff = globalThis[Symbol.for("pi-alehouse:steward:session-handoff:v1")];
          await (handoff ? handoff.newSession(ctx) : ctx.newSession());
        },
      });
    const settingsManager = settings();
    const notices = [];
    const errors = [];
    const runtime = await sdk.createAgentSessionRuntime(
      async ({ cwd: at, agentDir: dir, sessionManager, sessionStartEvent }) => {
        const services = await sdk.createAgentSessionServices({
          cwd: at,
          agentDir: dir,
          settingsManager,
          modelRuntime,
          resourceLoaderOptions: {
            noExtensions: true,
            noSkills: true,
            noThemes: true,
            noContextFiles: true,
            noPromptTemplates: true,
            extensionFactories: [steward, clear, ...extensionFactories],
          },
        });
        const result = await sdk.createAgentSessionFromServices({
          services,
          sessionManager,
          sessionStartEvent,
          model: modelRuntime.getModel(provider, "parent"),
        });
        return { ...result, services, diagnostics: services.diagnostics };
      },
      { cwd, agentDir, sessionManager },
    );
    const bind = (session) =>
      session.bindExtensions({
        mode: "rpc",
        uiContext: { notify: (message, level) => notices.push([message, level]) },
        onError: (error) => errors.push(error),
        commandContextActions: {
          waitForIdle: async () => {},
          newSession: (options) => runtime.newSession(options),
          fork: unexpected("fork"),
          navigateTree: unexpected("navigateTree"),
          switchSession: unexpected("switchSession"),
          reload: unexpected("reload"),
        },
      });
    runtime.setRebindSession(bind);
    await bind(runtime.session);
    t.after(async () => {
      await runtime.dispose();
      assert.deepEqual(errors, []);
      assert.equal(network.mock.callCount(), 0);
    });
    const command = async (text) => {
      const dispositions = [];
      await runtime.session.prompt(text, {
        preflightResult: (value) => dispositions.push(value),
      });
      assert.deepEqual(dispositions, ["handled"]);
      return notices.splice(0);
    };
    const status = async () => (await command("/alehouse-delegation"))[0][0].split(".")[0];
    return { runtime, notices, command, status };
  }

  test("opening an Owner needs no late Pi registrations and leaves the session reusable", async (t) => {
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    const first = await fixture(t, {
      sessionManager,
      plugin(pi) {
        steward(pi);
        t.mock.method(pi, "on", unexpected("registration after extension load"));
      },
    });
    assert(first.parent.getActiveToolNames().includes("agent_spawn"));
    await first.parent.extensionRunner.emit({ type: "session_shutdown", reason: "resume" });
    const next = await fixture(t, { sessionManager });
    assert.deepEqual(next.notices, [], "no previous Owner still holds this session");
    assert(next.parent.getActiveToolNames().includes("agent_spawn"));
    assert.deepEqual(first.notices, []);
  });

  test("failed preset setup releases the Owner before reporting the open failure", async (t) => {
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    t.mock.method(
      SessionRouting.prototype,
      "subscribe",
      () => {
        throw new Error("fixture subscribe failure");
      },
      { times: 1 },
    );
    const first = await fixture(t, { sessionManager });
    assert.deepEqual(first.notices, ["Delegation could not open for this session."]);
    assert(!first.parent.getActiveToolNames().includes("agent_spawn"));
    const next = await fixture(t, { sessionManager });
    assert.deepEqual(next.notices, []);
    assert(next.parent.getActiveToolNames().includes("agent_spawn"));
  });

  test("a failing routing unsubscribe cannot prevent Owner shutdown", async (t) => {
    const { subscribe } = SessionRouting.prototype;
    const failCleanup = t.mock.fn(() => {
      throw new Error("fixture unsubscribe failure");
    });
    t.mock.method(
      SessionRouting.prototype,
      "subscribe",
      function (listener) {
        const unsubscribe = subscribe.call(this, listener);
        return () => {
          unsubscribe();
          failCleanup();
        };
      },
      { times: 1 },
    );
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    const first = await fixture(t, { sessionManager, yaml: wide });
    await first.parent.prompt("/alehouse-delegation wide");
    await first.parent.extensionRunner.emit({ type: "session_shutdown", reason: "resume" });
    assert.equal(failCleanup.mock.callCount(), 1);
    const next = await fixture(t, { sessionManager, yaml: wide });
    assert.deepEqual(next.notices, [], "the old Owner released its claim");
    assert(next.parent.getActiveToolNames().includes("agent_spawn"));
    await next.parent.prompt("/alehouse-delegation");
    assert.match(next.notices.pop(), /^Delegation: lead\/wide\./);
  });

  test("history selects a current preset, never On/Off, mode or a slot's model", async (t) => {
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    sessionManager.appendCustomEntry(presetEntry, {
      sessionId: sessionManager.getSessionId(),
      preset: "wide",
      enabled: true,
      mode: "manual",
      slots: { wide: { d1: { model: `${provider}/child` } } },
    });
    const f = await fixture(t, {
      yaml: wide.replace("enabled: true", "enabled: false"),
      sessionManager,
    });
    assert(!f.parent.getActiveToolNames().includes("agent_spawn"));
    await f.parent.prompt("/alehouse-delegation on");
    await f.parent.prompt("/alehouse-delegation");
    assert.match(f.notices.at(-1), /^Delegation: lead\/wide\./);
    await f.call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      reasoning_difficulty: 1,
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
    await f.call("agent_wait", { agents: ["finch"], timeout_sec: 1 });
    assert.deepEqual(
      f.requests.map(({ model }) => model),
      ["scout-child"],
    );
  });

  test("a removed preset masks older choices and falls back to the current default", async (t) => {
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    const sessionId = sessionManager.getSessionId();
    sessionManager.appendCustomEntry(presetEntry, { sessionId, preset: "wide" });
    sessionManager.appendCustomEntry(presetEntry, { sessionId, preset: "removed" });
    const { status } = await handoffFixture(t, { yaml: wide, sessionManager });
    assert.equal(await status(), "Delegation: lead/team");
  });

  test("resume restores the active branch's preset without replaying other choices or appending history", async (t) => {
    const manager = sdk.SessionManager.create(cwd, process.env.PI_CODING_AGENT_SESSION_DIR);
    manager.appendMessage({ role: "user", content: "Fixture", timestamp: Date.now() });
    const file = manager.getSessionFile();
    const sessionId = manager.getSessionId();
    const { runtime, command, status } = await handoffFixture(t, {
      yaml: wide,
      sessionManager: manager,
    });
    const records = () =>
      runtime.session.sessionManager
        .getEntries()
        .filter((entry) => entry.customType === presetEntry);
    assert.deepEqual(records(), []);
    await command("/alehouse-delegation wide");
    await command("/alehouse-delegation wide");
    await command("/alehouse-delegation off");
    assert.deepEqual(
      records().map((entry) => entry.data),
      [{ sessionId, preset: "wide" }],
    );
    await runtime.newSession();
    assert.equal(await status(), "Delegation: lead/team");
    await runtime.switchSession(file);
    assert.equal(await status(), "Delegation: lead/wide");
    await command("/alehouse-delegation team");
    const [selected, reset] = records();
    assert.deepEqual(reset.data, { sessionId, preset: null });
    await runtime.newSession();
    await runtime.switchSession(file);
    assert.equal(await status(), "Delegation: lead/team");
    await runtime.session.navigateTree(selected.id);
    assert.equal(await status(), "Delegation: lead/wide");
    await runtime.session.navigateTree(reset.id);
    assert.equal(await status(), "Delegation: lead/team");
    assert.equal(records().length, 2, "no writes on resume or tree navigation");
    assert.equal(await readFile(userYaml, "utf8"), wide);
  });

  test("a /clear through Steward's session handoff keeps unsaved choices; a plain new session does not", async (t) => {
    const { runtime, notices, command, status } = await handoffFixture(t, { yaml: wide });
    const first = runtime.session.sessionManager.getSessionId();
    assert.equal(await status(), "Delegation: lead/team");
    await command("/alehouse-delegation wide");
    await command("/alehouse-delegation off");
    assert.deepEqual(await command("/clear"), [
      ["Kept the previous session's delegation choices: off.", "info"],
    ]);
    assert.notEqual(runtime.session.sessionManager.getSessionId(), first);
    assert.equal(await status(), "Delegation: off");
    await command("/alehouse-delegation on");
    assert.equal(await status(), "Delegation: lead/wide", "the default preset came too");
    const next = runtime.session.sessionManager;
    assert.deepEqual(
      next
        .getBranch()
        .filter((entry) => entry.customType === presetEntry)
        .map((entry) => entry.data),
      [{ sessionId: next.getSessionId(), preset: "wide" }],
    );

    // Pi's own new session starts from the file, and so does /clear with nothing changed.
    await runtime.newSession();
    assert.deepEqual(notices.splice(0), []);
    assert.equal(await status(), "Delegation: lead/team");
    assert.deepEqual(await command("/clear"), []);
    assert.equal(await status(), "Delegation: lead/team");
    assert.equal(await readFile(userYaml, "utf8"), wide, "no YAML change");
  });

  const notKept = [
    "The previous session's delegation choices were not kept: delegation did not open in this session.",
    "warning",
  ];

  test("/clear warns once when the new session's saved YAML is invalid", async (t) => {
    const { runtime, notices, command, status } = await handoffFixture(t);
    const first = runtime.session.sessionManager.getSessionId();
    await command("/alehouse-delegation off");
    assert.equal(await status(), "Delegation: off");
    await writeFile(userYaml, "version: 1\ndelegation: [\n");

    const couldNotOpen = ["Delegation could not open for this session.", "warning"];
    assert.deepEqual(await command("/clear"), [notKept, couldNotOpen]);
    assert.notEqual(runtime.session.sessionManager.getSessionId(), first);
    assert(!runtime.session.getActiveToolNames().some((name) => name.startsWith("agent_")));

    // A normal start with the same failure still reports it, but has no handoff to warn about.
    await runtime.newSession();
    assert.deepEqual(notices.splice(0), [couldNotOpen]);
  });

  test("/clear warns once when an explicit host reserves the new session", async (t) => {
    const { reserveParentForHost } = await source.import("../../../packages/hearth/index.ts");
    let reserveNext = false;
    const { runtime, command, status } = await handoffFixture(t, {
      extensionFactories: [
        (pi) =>
          pi.on("session_start", (_event, ctx) => {
            if (reserveNext) {
              reserveNext = false;
              reserveParentForHost(ctx);
            }
          }),
      ],
    });
    const first = runtime.session.sessionManager.getSessionId();
    await command("/alehouse-delegation off");
    assert.equal(await status(), "Delegation: off");
    reserveNext = true;

    assert.deepEqual(await command("/clear"), [
      notKept,
      [
        "A delegation host reserved this session but did not open; plugin delegation stays off.",
        "warning",
      ],
    ]);
    assert.notEqual(runtime.session.sessionManager.getSessionId(), first);
    assert(!runtime.session.getActiveToolNames().some((name) => name.startsWith("agent_")));

    assert.deepEqual(await command("/clear"), []);
    assert.equal(
      await status(),
      "Delegation: lead/team",
      "the failed handoff does not carry again",
    );
  });

  test("/alehouse-delegation on resumes when every role has its own preset", async (t) => {
    const f = await fixture(t, {
      yaml: configured.replace(
        "    presets:\n",
        "    rolePresets: { fixture: team }\n    presets:\n",
      ),
    });
    const command = async (text) => {
      await f.parent.prompt(text, { preflightResult: () => {} });
      return f.notices.splice(0);
    };
    assert.deepEqual(await command("/alehouse-delegation team"), [
      "Every role in this session uses its own role preset; the default changes no route.",
    ]);
    assert.deepEqual(await command("/alehouse-delegation off"), [
      "Delegation is off: the agent_* tools are hidden until you turn it on.",
    ]);
    assert.deepEqual(await command("/alehouse-delegation team"), [
      "Every role in this session uses its own role preset; the default changes no route.",
    ]);
    assert(!f.parent.getActiveToolNames().includes("agent_spawn"));
    assert.deepEqual(await command("/alehouse-delegation on"), [
      "Delegation is on for this session.",
    ]);
    assert(f.parent.getActiveToolNames().includes("agent_spawn"));
  });

  test("settings reports text layers, redacts unsafe parse input, and withholds untrusted workspace", async (t) => {
    const f = await fixture(t, { yaml: "version: 1\n" });
    const command = async (text) => {
      const dispositions = [];
      await f.parent.prompt(text, { preflightResult: (value) => dispositions.push(value) });
      assert.deepEqual(dispositions, ["handled"]);
      return f.notices.splice(0);
    };
    const none = { state: "no_roles", enabled: false, roles: [] };
    assert.deepEqual(await f.status(), none);
    // A workspace may not declare roles: read, this file would be invalid.
    const workspace = join(cwd, ".pi");
    await mkdir(workspace, { recursive: true });
    t.after(() => rm(workspace, { recursive: true, force: true }));
    await writeFile(join(workspace, "alehouse.yaml"), configured);
    assert.deepEqual(await f.status(), none);

    const [emptyReport] = await command("/alehouse-delegation settings");
    assert.match(emptyReport, /^Delegation settings \|/u);
    assert.match(emptyReport, /User YAML: present; Workspace YAML: withheld \(project trust\)/u);
    assert.match(emptyReport, /enabled: false \(default\)/u);
    assert.match(emptyReport, /mode: lead \(default\)/u);
    assert.match(emptyReport, /modes: manual, lead, supervisor \(default\)/u);
    assert.match(emptyReport, /roles: none \(user-only\)/u);
    assert.match(emptyReport, /ui\.beerMugs: false \(default; arrows\)/u);

    // Rich valid user YAML: report names source layers without dumping role instructions.
    const rich = `${configured}  capacity:\n    concurrencyPerProvider: 6\n    byProvider: { "local\\nsecret": 2 }\nui:\n  beerMugs: true\n`;
    await writeFile(userYaml, rich);
    const [richReport] = await command("/alehouse-delegation settings");
    assert.match(richReport, /enabled: true \(user\)/u);
    assert.match(richReport, /mode: lead \(default\)/u);
    assert.match(richReport, /childSkills: false \(user\)/u);
    assert.match(richReport, /roles: fixture \(user-only\)/u);
    assert.match(richReport, /defaultPreset: "team" \(user\)/u);
    assert.match(richReport, /presets: "team" \(user\)/u);
    assert.match(richReport, /concurrencyPerProvider: 6 \(user\)/u);
    assert.match(richReport, /"local\\nsecret"=2 \(user\)/u);
    assert.match(richReport, /ui\.beerMugs: true \(user; mugs\)/u);
    assert(!richReport.includes(instructions), "report must not dump role instructions");
    assert.equal(await readFile(userYaml, "utf8"), rich);

    // Malformed YAML: line/column only, never echo private input values.
    const secret = "PRIVATE_DO_NOT_ECHO";
    await writeFile(userYaml, `version: 1\ndelegation: [${secret}\n`);
    const [parseErr] = await command("/alehouse-delegation settings");
    assert.match(parseErr, /^Invalid alehouse\.yaml: user settings at line \d+, column \d+\./u);
    assert(!parseErr.includes(secret));

    // Invalid validator value: fixed field + reason, never echo input values.
    await writeFile(userYaml, `version: 1\ndelegation:\n  mode: ${secret}\n`);
    const [fieldErr] = await command("/alehouse-delegation settings");
    assert.match(
      fieldErr,
      /delegation: invalid \(user settings: delegation\.mode: invalid or reserved mode name\)/u,
    );
    assert(!fieldErr.includes(secret));

    // A user's modes: names and source, never their guideline text.
    await writeFile(
      userYaml,
      `version: 1\ndelegation:\n  mode: pair\n  modes:\n    solo: { guideline: ${secret} }\n    pair: { guideline: Work alongside Agents. }\n`,
    );
    const [modesReport] = await command("/alehouse-delegation settings");
    assert.match(modesReport, /mode: pair \(user\)/u);
    assert.match(modesReport, /modes: solo, pair \(user\)/u);
    assert(!modesReport.includes(secret));
    await writeFile(
      userYaml,
      `version: 1\ndelegation:\n  modes:\n    solo: { guideline: Work alone. }\n`,
    );
    const [unnamed] = await command("/alehouse-delegation settings");
    assert.match(
      unnamed,
      /delegation: invalid \(effective: delegation\.mode: does not name a defined mode; choose one, or define it under delegation\.modes\)/u,
    );

    // Invalid flags return usage without touching files.
    const [badArgs] = await command("/alehouse-delegation settings --unknown");
    assert.match(badArgs, /^Usage: \/alehouse-delegation settings/u);
  });
}
