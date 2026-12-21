import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const fixtureFlag = "ALEHOUSE_STEWARD_TOOL_BINDING_FIXTURE";
if (process.env[fixtureFlag] === "1") {
  await registerCases();
} else {
  test("Steward tool binding with the offline pinned SDK", (t) => {
    const root = mkdtempSync(join(tmpdir(), "alehouse-tool-binding-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = (name) => {
      const path = join(root, name);
      mkdirSync(path);
      return path;
    };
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
  const { bindAgentTools: bindToolsForTest } = await source.import(
    "../../../packages/hearth/runtime/tool-binding.ts",
  );
  const { attachSessionBinding } = await source.import(
    "../../../packages/hearth/runtime/session-binding.ts",
  );
  const { compactionReminderMessage, compactionReminderText } = await source.import(
    "../../../packages/hearth/runtime/compaction-reminder.ts",
  );
  const { claimParent } = await source.import("../../../packages/hearth/runtime/parent-claims.ts");
  const cwd = process.cwd();
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const names = ["fixture_first", "fixture_second"];
  const privateText = "Private fixture: /path/do-not-print with literal role text";
  const success = { content: [{ type: "text", text: "fixture result" }] };
  const closed = { closed: true };
  const configuredYaml = `version: 1
delegation:
  enabled: true
  roles:
    fixture:
      description: Fixture role
      instructions: Inspect fixture inputs.
      tools: [read]
  models:
    defaultPreset: team
    presets:
      team:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: fixture/child, effort: off }`).join("\n")}
`;
  const tool = (name, execute = async () => success) => ({
    name,
    label: name,
    description: "An inert fixture tool",
    parameters: { type: "object", properties: {} },
    execute,
  });
  const openHandle = (
    tools = names.map((name) => tool(name)),
    shutdown = async () => closed,
    {
      active = false,
      hasActiveWork = () => active,
      stopActiveWork = async () => true,
      cleanupUnconfirmed = () => false,
      drainUsage = () => undefined,
      returnUsage = () => {},
      hasOutstandingCommunication = () => false,
      policy,
    } = {},
  ) =>
    attachSessionBinding(
      {
        state: "open",
        tools,
        shutdown,
      },
      {
        hasActiveWork,
        stopActiveWork,
        cleanupUnconfirmed,
        drainUsage,
        returnUsage,
        hasOutstandingCommunication,
        ...(policy ? { policy } : {}),
      },
    );

  async function fixture(
    t,
    open,
    { before = [], after = [], tools, excludeTools, bind, confirm } = {},
  ) {
    const fetch = t.mock.method(globalThis, "fetch", () =>
      assert.fail("Unexpected network request"),
    );
    const settingsManager = sdk.SettingsManager.inMemory({}, { projectTrusted: false });
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new ai.InMemoryModelsStore(),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noContextFiles: true,
      noPromptTemplates: true,
      extensionFactories: [
        ...before,
        (pi) => {
          bind?.(pi);
          bindToolsForTest(pi, open);
        },
        ...after,
      ],
    });
    await resourceLoader.reload();
    const { session, extensionsResult } = await sdk.createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      resourceLoader,
      settingsManager,
      sessionManager: sdk.SessionManager.inMemory(cwd),
      tools,
      excludeTools,
    });
    const notices = [];
    const errors = [];
    const runner = session.extensionRunner;
    const start = () =>
      session.bindExtensions({
        mode: "rpc",
        uiContext: { notify: (...args) => notices.push(args), ...(confirm ? { confirm } : {}) },
        onError: (error) => errors.push(error),
      });
    const shutdown = () => runner.emit({ type: "session_shutdown", reason: "resume" });
    t.after(async () => {
      try {
        await shutdown();
        assert.deepEqual(errors, [], "no raw failures reach Pi’s extension error reporter");
        assert(!JSON.stringify(notices).includes(privateText));
        assert.equal(fetch.mock.callCount(), 0);
      } finally {
        session.dispose();
      }
    });
    assert.deepEqual(extensionsResult.errors, []);
    const registered = () => session.getAllTools().map(({ name }) => name);
    const active = () => session.getActiveToolNames();
    const current = (name) => session.getToolDefinition(name);
    const context = runner.createToolContext("fixture-call", undefined);
    const call = (definition) =>
      definition.execute("fixture-call", {}, undefined, undefined, context);
    const beforeSwitch = () => runner.emit({ type: "session_before_switch", reason: "new" });
    const beforeFork = () =>
      runner.emit({ type: "session_before_fork", entryId: "fixture", position: "at" });
    return {
      session,
      notices,
      start,
      shutdown,
      registered,
      active,
      current,
      context,
      call,
      beforeSwitch,
      beforeFork,
    };
  }

  test("publishes only after open and forwards the original receiver, arguments and SDK context", async (t) => {
    const openings = [];
    const calls = [];
    const tools = names.map((name) => ({
      ...tool(name, async function (...args) {
        calls.push([this, args]);
        return success;
      }),
      prepareArguments(raw) {
        assert.equal(this, tools[0]);
        return raw;
      },
      prepareLoadout(loadout) {
        assert(loadout.declared.some(({ name: declared }) => declared === name));
        return { descriptions: { [name]: `Fixture description for ${name}` } };
      },
      promptGuidelines: ["Fixture-only guidance"],
    }));
    const f = await fixture(t, async (ctx) => {
      openings.push(ctx);
      return openHandle(tools);
    });
    assert.deepEqual(openings, []);
    assert(!f.registered().some((name) => names.includes(name)));
    await Promise.all([f.start(), f.start()]);
    await f.start();
    assert.equal(openings.length, 1);
    assert.equal(openings[0].sessionManager, f.session.sessionManager);
    assert.deepEqual(
      f.registered().filter((name) => names.includes(name)),
      names,
    );
    assert.deepEqual(
      f.active().filter((name) => names.includes(name)),
      names,
    );
    assert.deepEqual(f.notices, []);
    const first = f.current(names[0]);
    assert.deepEqual(first.parameters, tools[0].parameters);
    assert.deepEqual(first.promptGuidelines, tools[0].promptGuidelines);
    const raw = { fixture: true };
    assert.equal(first.prepareArguments(raw), raw);
    const args = ["fixture-call", raw, new AbortController().signal, () => {}, f.context];
    assert.equal(await first.execute(...args), success);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], tools[0]);
    for (const [i, arg] of args.entries()) assert.equal(calls[0][1][i], arg);
  });

  for (const state of ["no_roles", "no_routes"]) {
    test(`${state} registers no tools`, async (t) => {
      let opens = 0;
      const f = await fixture(t, async () => {
        opens++;
        return { state };
      });
      const before = f.registered();
      await f.start();
      await f.start();
      assert.equal(opens, 1);
      assert.deepEqual(f.registered(), before);
      assert.deepEqual(f.notices, []);
    });
  }

  const presented = (initial) => {
    const state = { ...initial };
    const listeners = new Set();
    return {
      state,
      listeners,
      change(next) {
        Object.assign(state, next);
        for (const listener of listeners) listener();
      },
      policy: {
        offered: () => state.offered,
        guideline: () => state.guideline,
        subscribe(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    };
  };
  const spawnGroup = ["agent_spawn", "fixture_second"];
  const spawnTools = () =>
    spawnGroup.map((name) => ({
      ...tool(name),
      ...(name === "agent_spawn" && { promptGuidelines: ["Startup guideline"] }),
    }));
  const members = (f) => f.active().filter((name) => spawnGroup.includes(name));

  test("a live policy updates agent_spawn's guideline and hides or restores the whole group", async (t) => {
    const live = presented({ offered: true, guideline: "Lead the work." });
    const f = await fixture(t, async () =>
      openHandle(spawnTools(), undefined, { policy: live.policy }),
    );
    await f.start();
    assert.deepEqual(f.current("agent_spawn").promptGuidelines, ["Lead the work."]);
    assert.deepEqual(members(f), spawnGroup);
    assert(f.session.systemPrompt.includes("Lead the work."));

    const before = f.active();
    live.change({ guideline: "Supervise the work." });
    assert.deepEqual(f.current("agent_spawn").promptGuidelines, ["Supervise the work."]);
    assert.deepEqual(f.active(), before, "re-registration keeps the active tools");
    assert(f.session.systemPrompt.includes("Supervise the work."));
    assert(!f.session.systemPrompt.includes("Lead the work."));
    assert.equal(await f.call(f.current("agent_spawn")), success, "still the same group");

    live.change({ offered: false });
    assert.deepEqual(members(f), []);
    assert(!f.session.systemPrompt.includes("Supervise the work."));
    await assert.rejects(f.call(f.current("fixture_second")), /Parent tools unavailable/);
    // Pi may reactivate a member, for example from a --tools allowlist.
    f.session.setActiveToolsByName([...f.active(), "fixture_second"]);
    await f.session.extensionRunner.emit({ type: "before_agent_start", prompt: "", images: [] });
    assert.deepEqual(members(f), [], "a hidden group stays hidden");

    live.change({ offered: true });
    assert.deepEqual(members(f), spawnGroup);
    assert.equal(await f.call(f.current("fixture_second")), success);
    assert.deepEqual(f.notices, []);
    await f.shutdown();
    assert.equal(live.listeners.size, 0, "closing unsubscribes");
  });

  test("a group opened while not offered registers inactive until it is offered", async (t) => {
    const live = presented({ offered: false, guideline: undefined });
    const f = await fixture(t, async () =>
      openHandle(spawnTools(), undefined, { policy: live.policy }),
    );
    await f.start();
    assert.deepEqual(
      f.registered().filter((name) => spawnGroup.includes(name)),
      spawnGroup,
    );
    assert.deepEqual(members(f), []);
    assert.equal(f.current("agent_spawn").promptGuidelines, undefined);
    live.change({ offered: true, guideline: "Work alongside Agents." });
    assert.deepEqual(members(f), spawnGroup);
    assert.deepEqual(f.current("agent_spawn").promptGuidelines, ["Work alongside Agents."]);
    assert.deepEqual(f.notices, []);
  });

  test("an explicit allowlist cannot revive a hidden group on a later Pi registry refresh", async (t) => {
    const live = presented({ offered: false, guideline: "Fixture delegation guidance." });
    const other = "fixture_other";
    const f = await fixture(
      t,
      async () => openHandle(spawnTools(), undefined, { policy: live.policy }),
      {
        tools: ["agent_*", spawnGroup[1], other],
        after: [
          (pi) => {
            pi.on("before_agent_start", () => pi.registerTool(tool(other)));
          },
        ],
      },
    );
    const beforeTurn = () =>
      f.session.extensionRunner.emit({ type: "before_agent_start", prompt: "", images: [] });
    await f.start();
    assert.deepEqual(members(f), []);
    await beforeTurn();
    assert.deepEqual(f.active(), [other]);
    assert(!f.session.systemPrompt.includes("Fixture delegation guidance."));

    live.change({ offered: true, guideline: "Updated fixture guidance." });
    assert.deepEqual(members(f), spawnGroup);
    assert(f.session.systemPrompt.includes("Updated fixture guidance."));
    live.change({ offered: false, guideline: "Hidden fixture guidance." });
    await beforeTurn();
    assert.deepEqual(f.active(), [other]);
    assert(!f.session.systemPrompt.includes("Hidden fixture guidance."));
    await assert.rejects(f.call(f.current("agent_spawn")), /Parent tools unavailable/);
  });

  test("an open result without the runtime binding is retired without publishing", async (t) => {
    const shutdown = t.mock.fn(async () => closed);
    const handle = openHandle(undefined, shutdown);
    const publicFields = Object.fromEntries(Object.entries(handle));
    const f = await fixture(t, async () => publicFields);
    await f.start();
    assert(!f.registered().some((name) => names.includes(name)));
    assert.match(f.notices[0][0], /could not publish/);
    assert.equal(shutdown.mock.callCount(), 1);
    await f.shutdown();
    assert.equal(shutdown.mock.callCount(), 1);
  });

  test("a failed restore is retried before the next turn", async (t) => {
    const live = presented({ offered: false, guideline: undefined });
    let failNext = false;
    const f = await fixture(
      t,
      async () => openHandle(spawnTools(), undefined, { policy: live.policy }),
      {
        bind(pi) {
          const setActiveTools = pi.setActiveTools;
          t.mock.method(pi, "setActiveTools", (tools) => {
            if (failNext) {
              failNext = false;
              throw new Error("fixture: activation failed");
            }
            return setActiveTools.call(pi, tools);
          });
        },
      },
    );
    await f.start();
    assert.deepEqual(members(f), []);
    failNext = true;
    live.change({ offered: true });
    assert.deepEqual(members(f), [], "the failed activation left the group inactive");
    assert.match(f.notices.at(-1)[0], /will retry before the next turn/);
    await f.session.extensionRunner.emit({ type: "before_agent_start", prompt: "", images: [] });
    assert.deepEqual(members(f), spawnGroup, "the next turn applies the choice");
    assert.equal(await f.call(f.current("fixture_second")), success);
  });

  test("open failure does not publish tools or expose the error", async (t) => {
    const f = await fixture(t, async () => {
      throw new Error(privateText);
    });
    await f.start();
    assert(!f.registered().some((name) => names.includes(name)));
    assert.match(f.notices[0][0], /could not open/);
  });

  test("a later explicit host claims the real Owner and binds its tools before plugin acquisition", async (t) => {
    const { openStewardSession } = await source.import("../../../packages/steward/host.ts");
    const settings = join(agentDir, "alehouse.yaml");
    writeFileSync(settings, configuredYaml, { flag: "wx" });
    t.after(() => rmSync(settings));

    const order = [];
    const explicitClose = t.mock.fn();
    const openChild = t.mock.fn(async () => assert.fail("Unexpected child open"));
    const pluginLease = t.mock.fn(() => assert.fail("Unexpected plugin lease acquisition"));
    const pluginOpen = t.mock.fn((ctx) => {
      order.push("plugin open attempt");
      return openStewardSession(ctx, { acquireLease: pluginLease, openChild });
    });
    let explicit;
    let explicitContext;
    let pluginRegister;
    let pluginActivate;
    const f = await fixture(t, pluginOpen, {
      bind(pi) {
        pluginRegister = t.mock.method(pi, "registerTool");
        pluginActivate = t.mock.method(pi, "setActiveTools");
      },
      after: [
        (pi) =>
          pi.on("session_start", async (_event, ctx) => {
            explicitContext = ctx;
            explicit = await openStewardSession(ctx, {
              acquireLease: (owner_id) => ({
                owner_id,
                generation: "explicit-fixture",
                assertHeld() {},
                close: explicitClose,
              }),
              openChild,
            });
            assert.equal(explicit.state, "open");
            for (const tool of explicit.tools) pi.registerTool(tool);
            order.push("explicit Owner acquired and tools bound");
          }),
      ],
    });
    try {
      await f.start();
      assert.deepEqual(order, ["explicit Owner acquired and tools bound", "plugin open attempt"]);
      const [attempt] = pluginOpen.mock.calls;
      assert.equal(attempt.arguments[0].sessionManager, explicitContext.sessionManager);
      await assert.rejects(attempt.result, { code: "OWNER_LOCKED" });
      await f.session.extendResourcesFromExtensions("startup");
      await f.shutdown();

      assert.equal(pluginOpen.mock.callCount(), 1, "no retry or fallback after OWNER_LOCKED");
      for (const spy of [openChild, pluginLease, pluginRegister, pluginActivate, explicitClose])
        assert.equal(spy.mock.callCount(), 0);
      assert.deepEqual(f.notices, []);
      for (const tool of explicit.tools) {
        assert.equal(f.current(tool.name), tool);
        assert(f.active().includes(tool.name));
      }
      const result = await f.call(f.current("agent_list"));
      assert.deepEqual(JSON.parse(result.content[0].text), { agents: [] });
    } finally {
      if (explicit?.state === "open") assert.deepEqual(await explicit.shutdown(), closed);
    }
  });

  test("a later startup handler keeps its name even when Steward loaded first", async (t) => {
    const peer = tool(names[1]);
    const shutdown = t.mock.fn(async () => closed);
    const f = await fixture(t, async () => openHandle(undefined, shutdown), {
      after: [(pi) => pi.on("session_start", () => pi.registerTool(peer))],
    });
    await f.start();
    assert.equal(shutdown.mock.callCount(), 1);
    assert.equal(
      f.current(names[0]),
      undefined,
      "no registration for the non-colliding member either",
    );
    assert.equal(f.current(names[1]), peer);
    assert(f.active().includes(names[1]));
    assert.match(f.notices[0][0], /could not publish/);
  });

  test("duplicate names never start publication", async (t) => {
    const shutdown = t.mock.fn(async () => closed);
    const f = await fixture(t, async () => openHandle([tool(names[0]), tool(names[0])], shutdown));
    await f.start();
    assert.equal(shutdown.mock.callCount(), 1);
    assert(!f.registered().some((name) => names.includes(name)));
  });

  test("a late visible replacement retires the Steward group but keeps the peer active", async (t) => {
    let registerPeer;
    const ran = t.mock.fn(async () => success);
    const f = await fixture(t, async () => openHandle(names.map((name) => tool(name, ran))), {
      before: [(pi) => (registerPeer = (definition) => pi.registerTool(definition))],
    });
    await f.start();
    const captured = names.map(f.current);
    // Even a peer reusing the public schema is from a different source.
    const peer = { ...captured[0], execute: async () => success };
    registerPeer(peer);
    assert.equal(f.current(names[0]), peer);
    for (const definition of captured) await assert.rejects(f.call(definition), /unavailable/);
    await f.shutdown();
    assert.equal(ran.mock.callCount(), 0);
    assert(f.active().includes(names[0]));
    assert(!f.active().includes(names[1]));
    assert.equal(await f.call(peer), success);
    assert.match(f.notices[0][0], /replaced by another extension/);
  });

  test("an inactive member withdraws the group without closing the Owner; enabling the set restores it", async (t) => {
    let pi;
    const ran = t.mock.fn(async () => success);
    const shutdown = t.mock.fn(async () => closed);
    const f = await fixture(
      t,
      async () =>
        openHandle(
          names.map((name) => tool(name, ran)),
          shutdown,
        ),
      {
        bind(api) {
          pi = api;
        },
      },
    );
    await f.start();
    const captured = names.map(f.current);
    pi.setActiveTools(f.active().filter((name) => name !== names[1]));
    assert(f.registered().includes(names[1]));
    await assert.rejects(f.call(captured[0]), /unavailable/);
    assert(!f.active().some((name) => names.includes(name)), "the rest is withdrawn");
    assert.equal(shutdown.mock.callCount(), 0, "accepted work keeps running");
    assert.match(f.notices[0][0], /all of them are enabled together/);
    pi.setActiveTools([...f.active(), ...names]);
    assert.equal(await f.call(captured[1]), success);
    assert.equal(ran.mock.callCount(), 1);
    await f.shutdown();
    assert.equal(shutdown.mock.callCount(), 1);
    assert(!f.active().some((name) => names.includes(name)));
  });

  test("a failed explicit host keeps plugin delegation off for that parent", async (t) => {
    const { openStewardSession } = await source.import("../../../packages/steward/host.ts");
    const { openPluginSession } = await source.import(
      "../../../packages/hearth/runtime/session.ts",
    );
    const settings = join(agentDir, "alehouse.yaml");
    writeFileSync(settings, configuredYaml, { flag: "wx" });
    t.after(() => rmSync(settings));
    let pi;
    const roles = { fixture: { description: "Fixture role", instructions: "Inspect.", tools: [] } };
    const openPlugin = t.mock.fn((ctx) => openPluginSession(pi, ctx, { roles }));
    let hostFailure;
    const f = await fixture(t, openPlugin, {
      bind(api) {
        pi = api;
      },
      after: [
        (api) =>
          api.on("session_start", async (_event, ctx) => {
            // No child binding: the host's own open fails after reserving the parent.
            hostFailure = await openStewardSession(ctx, {}).catch((error) => error);
          }),
      ],
    });
    await f.start();
    assert.equal(hostFailure?.code, "INVALID_CHILD_HOST");
    await assert.rejects(openPlugin.mock.calls[0].result, { code: "HOST_RESERVED" });
    assert(!f.registered().some((name) => names.includes(name) || name === "agent_spawn"));
    assert.match(f.notices[0][0], /reserved this session but did not open/);
  });

  async function reload(t, policy, warning) {
    let lease;
    const open = t.mock.fn(async () => {
      if (lease) throw Object.assign(new Error("locked"), { code: "OWNER_LOCKED" });
      return openHandle(undefined, undefined, { policy });
    });
    const f = await fixture(t, open);
    lease = await claimParent(f.session.sessionId);
    await f.start();
    assert(!f.registered().some((name) => names.includes(name)));
    assert.match(f.notices[0][0], /previous Owner finishes closing/);
    const previous = lease;
    lease = undefined;
    previous.close();
    const active = () => f.active().filter((name) => names.includes(name));
    if (warning) {
      await t.waitFor(() => assert(f.notices.some(([message]) => warning.test(message))));
      assert.deepEqual(active(), []);
      await assert.rejects(f.call(f.current(names[0])), /Parent tools unavailable/);
    } else {
      await t.waitFor(() => assert.deepEqual(active(), names));
      assert.equal(await f.call(f.current(names[0])), success);
    }
    assert.equal(open.mock.callCount(), 2);
    assert(!f.notices.some(([message]) => message.includes("Delegation is available")));
    return f;
  }

  test("after reload, the plugin waits for the previous Owner of the session and then publishes", async (t) => {
    await reload(t);
  });

  test("reload disables the tools after a failed policy subscription", async (t) => {
    await reload(t, { subscribe: () => undefined }, /could not publish/);
  });

  test("reload never announces availability when the post-subscription offer is invalid", async (t) => {
    const live = presented({ offered: true });
    const policy = {
      ...live.policy,
      subscribe(listener) {
        live.state.offered = undefined;
        return live.policy.subscribe(listener);
      },
    };
    const f = await reload(t, policy, /could not update its tools/);
    live.change({ offered: true });
    assert.equal(await f.call(f.current(names[0])), success, "the next notification recovers");
  });

  test("settled child usage is recorded as session usage entries, not tool-result usage", async (t) => {
    const ledger = {
      total: { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      byModel: {
        "fixture/child": { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      },
      partial: [],
    };
    const pending = [ledger];
    const returned = [];
    const f = await fixture(t, async () =>
      openHandle(undefined, undefined, {
        drainUsage: () => pending.shift(),
        returnUsage: (value) => returned.push(value),
      }),
    );
    await f.start();
    const event = (usage) => ({
      type: "tool_result",
      toolName: "read",
      toolCallId: "fixture",
      input: {},
      content: [{ type: "text", text: "ok" }],
      details: undefined,
      isError: false,
      ...(usage ? { usage } : {}),
    });
    // A tool result the model sees carries no projected child usage.
    const result = await f.session.extensionRunner.emitToolResult(event());
    assert.equal(result?.usage, undefined);
    const entries = () =>
      f.session.sessionManager.getEntries().filter((entry) => entry.type === "usage");
    assert.deepEqual(
      entries().map((entry) => [entry.kind, entry.provider, entry.model]),
      [["subagent", "fixture", "child"]],
      "the drain landed as one session usage entry",
    );
    assert.deepEqual(entries()[0].usage, {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.25 },
    });
    assert.equal((await f.session.extensionRunner.emitToolResult(event()))?.usage, undefined);
    assert.equal(entries().length, 1, "an empty drain appends nothing");
    pending.push(ledger);
    // The drain ignores the event payload, so a minimal turn boundary is
    // enough to prove the second trigger point.
    await f.session.extensionRunner.emit({
      type: "turn_end",
      turnIndex: 0,
      message: { role: "assistant" },
      toolResults: [],
      messageEntryId: "fixture",
      toolResultEntryIds: [],
    });
    assert.equal(entries().length, 2, "turn end drains the same way");
    assert.deepEqual(returned, [], "a successful delivery hands nothing back");
  });

  test("a refused delivery hands the undelivered ledger back and retries at the next drain", async (t) => {
    const ledger = {
      total: { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      byModel: {
        "fixture/child": { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      },
      partial: [],
    };
    const pending = [ledger];
    const returned = [];
    let pi;
    const f = await fixture(
      t,
      async () =>
        openHandle(undefined, undefined, {
          drainUsage: () => pending.shift(),
          // A refused handover goes back on the Owner's queue.
          returnUsage: (value) => {
            returned.push(value);
            pending.push(value);
          },
        }),
      {
        bind(api) {
          pi = api;
        },
      },
    );
    await f.start();
    const event = () => ({
      type: "tool_result",
      toolName: "read",
      toolCallId: "fixture",
      input: {},
      content: [{ type: "text", text: "ok" }],
      details: undefined,
      isError: false,
    });
    // A session that refuses usage entries (for example, while closing):
    // the ledger must not be lost with it.
    const original = pi.appendUsage;
    pi.appendUsage = () => {
      throw new Error("session closed");
    };
    try {
      await f.session.extensionRunner.emitToolResult(event());
    } finally {
      pi.appendUsage = original;
    }
    assert.equal(
      f.session.sessionManager.getEntries().filter((entry) => entry.type === "usage").length,
      0,
      "nothing was appended",
    );
    assert.deepEqual(returned, [ledger], "the refused ledger goes back to the Owner");
    // The next trigger delivers it.
    await f.session.extensionRunner.emitToolResult(event());
    assert.equal(
      f.session.sessionManager.getEntries().filter((entry) => entry.type === "usage").length,
      1,
      "the retry lands once Pi takes entries again",
    );
  });

  test("a nested tool result drains the same way: delivery is independent of the call tree", async (t) => {
    const ledger = {
      total: { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      byModel: {
        "fixture/child": { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      },
      partial: [],
    };
    const pending = [ledger];
    const f = await fixture(t, async () =>
      openHandle(undefined, undefined, { drainUsage: () => pending.shift() }),
    );
    await f.start();
    const nested = await f.session.extensionRunner.emitToolResult({
      type: "tool_result",
      toolName: "read",
      toolCallId: "script/1",
      parentToolCallId: "script",
      input: {},
      content: [{ type: "text", text: "ok" }],
      details: undefined,
      isError: false,
    });
    assert.equal(nested?.usage, undefined, "the nested result itself stays untouched");
    assert.equal(
      f.session.sessionManager
        .getEntries()
        .filter((entry) => entry.type === "usage" && entry.kind === "subagent").length,
      1,
      "a nested call's result delivers settled child usage too",
    );
    assert.equal(pending.length, 0);
  });

  test("session shutdown delivers settled child usage before closing the Owner", async (t) => {
    const ledger = {
      total: { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      byModel: {
        "fixture/child": { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      },
      partial: [],
    };
    const pending = [ledger];
    const shutdown = t.mock.fn(async () => closed);
    const f = await fixture(t, async () =>
      openHandle(undefined, shutdown, { drainUsage: () => pending.shift() }),
    );
    await f.start();
    await f.session.extensionRunner.emit({ type: "session_shutdown" });
    assert.deepEqual(
      f.session.sessionManager
        .getEntries()
        .filter((entry) => entry.type === "usage")
        .map((entry) => [entry.kind, entry.provider, entry.model]),
      [["subagent", "fixture", "child"]],
      "the final drain lands while the session is still the one being saved",
    );
    assert.equal(shutdown.mock.callCount(), 1);
    assert.equal(pending.length, 0);
  });

  test("usage settled by the shutdown stop is delivered after the Owner drains, not lost", async (t) => {
    const stopped = {
      total: { input: 7, output: 2, cache_read: 0, cache_write: 0, cost: 0.125 },
      byModel: {
        "fixture/child": { input: 7, output: 2, cache_read: 0, cache_write: 0, cost: 0.125 },
      },
      partial: [],
    };
    const pending = [];
    const order = [];
    const shutdown = t.mock.fn(async () => {
      order.push("shutdown");
      // Shutdown stops every Run: its usage settles only now.
      pending.push(stopped);
      return closed;
    });
    let pi;
    const f = await fixture(
      t,
      async () =>
        openHandle(undefined, shutdown, {
          drainUsage: () => pending.shift(),
          returnUsage: () => {},
        }),
      {
        bind(api) {
          pi = api;
        },
      },
    );
    await f.start();
    const original = pi.appendUsage;
    pi.appendUsage = (record) => {
      order.push("append");
      return original(record);
    };
    await f.session.extensionRunner.emit({ type: "session_shutdown" });
    assert.deepEqual(order, ["shutdown", "append"], "the close hand-off drains after the stop");
    assert.deepEqual(
      f.session.sessionManager
        .getEntries()
        .filter((entry) => entry.type === "usage")
        .map((entry) => entry.usage.cost.total),
      [0.125],
      "what stopped Runs cost still reaches the session, including on quit and reload",
    );
    assert.equal(shutdown.mock.callCount(), 1);
  });

  test("a shutdown delivery Pi refuses is handed back and lost with the Owner", async (t) => {
    const ledger = {
      total: { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      byModel: {
        "fixture/child": { input: 10, output: 5, cache_read: 0, cache_write: 0, cost: 0.25 },
      },
      partial: [],
    };
    const pending = [ledger];
    const returned = [];
    const shutdown = t.mock.fn(async () => closed);
    let pi;
    const f = await fixture(
      t,
      async () =>
        openHandle(undefined, shutdown, {
          drainUsage: () => pending.shift(),
          returnUsage: (value) => returned.push(value),
        }),
      {
        bind(api) {
          pi = api;
        },
      },
    );
    await f.start();
    const original = pi.appendUsage;
    pi.appendUsage = () => {
      throw new Error("session closing");
    };
    try {
      await f.session.extensionRunner.emit({ type: "session_shutdown" });
    } finally {
      pi.appendUsage = original;
    }
    assert.equal(
      f.session.sessionManager.getEntries().filter((entry) => entry.type === "usage").length,
      0,
      "nothing was appended",
    );
    assert.deepEqual(returned, [ledger], "the refused remainder goes back to the closing Owner");
    assert.equal(shutdown.mock.callCount(), 1);
    // The Owner is discarded with the session, so the remainder dies with it:
    // the documented limit, not a retry, because nothing can still deliver.
  });

  test("compaction appends one fixed reminder while an open bound session owes communication", async (t) => {
    let owed = true;
    const sent = [];
    const f = await fixture(
      t,
      async () =>
        openHandle(undefined, undefined, {
          hasOutstandingCommunication: () => owed,
        }),
      {
        bind(pi) {
          t.mock.method(pi, "sendMessage", (message, options) => sent.push({ message, options }));
        },
      },
    );
    await f.session.extensionRunner.emit({
      type: "session_compact",
      compactionEntry: {},
      fromExtension: false,
    });
    assert.deepEqual(sent, [], "no open Owner yet");
    await f.start();
    await f.session.extensionRunner.emit({
      type: "session_compact",
      compactionEntry: {},
      fromExtension: false,
    });
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], {
      message: {
        customType: compactionReminderMessage,
        display: false,
        content: compactionReminderText,
      },
      options: { triggerTurn: false },
    });
    owed = false;
    await f.session.extensionRunner.emit({
      type: "session_compact",
      compactionEntry: {},
      fromExtension: false,
    });
    assert.equal(sent.length, 1, "nothing owed: nothing sent");
    owed = true;
    await f.shutdown();
    await f.session.extensionRunner.emit({
      type: "session_compact",
      compactionEntry: {},
      fromExtension: false,
    });
    assert.equal(sent.length, 1, "closed Owner: nothing sent");
  });

  for (const [filter, options] of [
    ["allowlist", { tools: ["read", names[0]] }],
    ["exclusion", { tools: ["read", ...names], excludeTools: [names[1]] }],
  ]) {
    test(`Pi's ${filter} cannot leave a subset executable`, async (t) => {
      const shutdown = t.mock.fn(async () => closed);
      const f = await fixture(t, async () => openHandle(undefined, shutdown), options);
      await f.start();
      assert.equal(shutdown.mock.callCount(), 1);
      assert.deepEqual(f.active(), ["read"]);
      assert.equal(f.current(names[1]), undefined);
      await assert.rejects(f.call(f.current(names[0])), /unavailable/);
      assert.match(f.notices[0][0], /could not publish/);
    });
  }

  test("registration failure seals the captured member and waits for cleanup", async (t) => {
    const drain = Promise.withResolvers();
    const draining = Promise.withResolvers();
    let captured;
    let duringPublication;
    const f = await fixture(
      t,
      async () =>
        openHandle(undefined, (...args) => {
          draining.resolve(args);
          return drain.promise;
        }),
      {
        tools: ["read", ...names],
        bind(pi) {
          const register = pi.registerTool.bind(pi);
          t.mock.method(pi, "registerTool", (definition) => {
            if (definition.name === names[1]) {
              duringPublication = assert.rejects(f.call(captured), /unavailable/);
              duringPublication.catch(() => {}); // Observed after startup enters drain.
              throw new Error(privateText);
            }
            register(definition);
            captured = definition;
          });
        },
      },
    );
    let finished = false;
    const startup = f.start().then(() => (finished = true));
    try {
      assert.deepEqual(
        await draining.promise,
        [],
        "uses normal shutdown() without a timeout override",
      );
      assert.equal(finished, false);
      assert.deepEqual(f.active(), ["read"]);
      await duringPublication;
      await assert.rejects(f.call(captured), /unavailable/);
    } finally {
      drain.resolve(closed);
    }
    await startup;
    assert.match(f.notices[0][0], /could not publish/);
  });

  test("shutdown seals captured tools; an idle replacement neither closes nor waits", async (t) => {
    const drain = Promise.withResolvers();
    const draining = Promise.withResolvers();
    const shutdown = t.mock.fn(() => {
      draining.resolve();
      return drain.promise;
    });
    const f = await fixture(t, async () => openHandle(undefined, shutdown));
    await f.start();
    const first = f.current(names[0]);
    assert.equal(await f.call(first), success);
    let finished = false;
    const shutdownEvent = f.shutdown().then(() => (finished = true));
    const switching = f.beforeSwitch();
    try {
      await assert.rejects(f.call(first), /unavailable/);
      await draining.promise;
      assert.equal(finished, false);
      assert(!f.active().some((name) => names.includes(name)));
    } finally {
      drain.resolve(closed);
    }
    await shutdownEvent;
    assert.equal(await switching, undefined);
    await f.start();
    assert.equal(shutdown.mock.callCount(), 1);
    await assert.rejects(f.call(first), /unavailable/);
    assert.deepEqual(f.notices, []);
  });

  test("an open that resolves after shutdown cannot publish or reattach", async (t) => {
    const opening = Promise.withResolvers();
    const entered = Promise.withResolvers();
    const shutdown = t.mock.fn(async () => closed);
    const open = t.mock.fn(() => {
      entered.resolve();
      return opening.promise;
    });
    const f = await fixture(t, open);
    const startup = f.start();
    await entered.promise;
    const closing = f.shutdown();
    opening.resolve(openHandle(undefined, shutdown));
    await Promise.all([startup, closing, f.start()]);
    assert.equal(open.mock.callCount(), 1);
    assert.equal(shutdown.mock.callCount(), 1);
    assert(!f.registered().some((name) => names.includes(name)));
  });

  test("an idle Owner leaves replacement to session_shutdown without side effects", async (t) => {
    const shutdown = t.mock.fn(async () => closed);
    const f = await fixture(t, async () => openHandle(undefined, shutdown));
    await f.start();
    assert.equal(await f.beforeSwitch(), undefined);
    assert.equal(await f.beforeFork(), undefined);
    assert.equal(shutdown.mock.callCount(), 0, "another handler may still cancel");
    assert.equal(await f.call(f.current(names[0])), success);
    await f.shutdown();
    assert.equal(shutdown.mock.callCount(), 1);
  });

  test("leaving with running work asks first; a declined or unconfirmed stop vetoes replacement", async (t) => {
    let answer = false;
    const confirm = t.mock.fn(async () => answer);
    const shutdown = t.mock.fn(async () => closed);
    const stopActiveWork = t.mock.fn(async () => false);
    stopActiveWork.mock.mockImplementationOnce(async () => {
      throw new Error(privateText);
    }, 0);
    const open = t.mock.fn(async () =>
      openHandle(undefined, shutdown, { active: true, stopActiveWork }),
    );
    const f = await fixture(t, open, { confirm });
    await f.start();
    const captured = f.current(names[0]);
    // Declined: nothing stops and the tools stay usable.
    assert.deepEqual(await f.beforeSwitch(), { cancel: true });
    assert.equal(stopActiveWork.mock.callCount(), 0);
    assert.equal(await f.call(captured), success);
    // Accepted, but the stop fails or the work outlives the wait: the session
    // stays, with the Owner and its tools.
    answer = true;
    assert.deepEqual(await f.beforeFork(), { cancel: true });
    assert.deepEqual(await f.beforeSwitch(), { cancel: true });
    assert.equal(stopActiveWork.mock.callCount(), 2);
    assert.equal(stopActiveWork.mock.calls[1].arguments[0], 10_000);
    assert.equal(shutdown.mock.callCount(), 0);
    assert.match(f.notices.at(-1)[0], /did not stop in time; this session stays/);
    assert.equal(await f.call(captured), success);
    // A confirmed stop allows the replacement; session_shutdown closes.
    stopActiveWork.mock.mockImplementation(async () => true);
    assert.equal(await f.beforeSwitch(), undefined);
    assert.equal(shutdown.mock.callCount(), 0, "another handler may still cancel");
    assert.equal(confirm.mock.callCount(), 4);
    await f.shutdown();
    assert.equal(shutdown.mock.callCount(), 1);
    await assert.rejects(f.call(captured), /unavailable/);
  });

  test("a confirmed leave that a later handler cancels keeps delegation open", async (t) => {
    const shutdown = t.mock.fn(async () => closed);
    const stopActiveWork = t.mock.fn(async () => true);
    const f = await fixture(
      t,
      async () => openHandle(undefined, shutdown, { active: true, stopActiveWork }),
      {
        confirm: async () => true,
        after: [
          (pi) => {
            pi.on("session_before_switch", () => ({ cancel: true }));
            pi.on("session_before_fork", () => ({ cancel: true }));
          },
        ],
      },
    );
    await f.start();
    assert.deepEqual(await f.beforeSwitch(), { cancel: true });
    assert.deepEqual(await f.beforeFork(), { cancel: true });
    assert.equal(stopActiveWork.mock.callCount(), 2, "the work stopped");
    assert.equal(shutdown.mock.callCount(), 0);
    assert(f.active().includes(names[0]));
    assert.equal(await f.call(f.current(names[0])), success, "delegation stays usable");
  });

  test("settled Runs with unconfirmed child cleanup ask before leaving", async (t) => {
    let answer = false,
      unconfirmed = true,
      active = true;
    const prompts = [];
    const confirm = t.mock.fn(async (title) => {
      prompts.push(title);
      return title === "Stop delegated work?" || answer;
    });
    const shutdown = t.mock.fn(async () => closed);
    // The confirmed stop settles every Run, but closing a child is unconfirmed.
    const stopActiveWork = t.mock.fn(async () => {
      active = false;
      return true;
    });
    const f = await fixture(
      t,
      async () =>
        openHandle(undefined, shutdown, {
          hasActiveWork: () => active,
          stopActiveWork,
          cleanupUnconfirmed: () => unconfirmed,
        }),
      { confirm },
    );
    await f.start();
    const captured = f.current(names[0]);
    assert.deepEqual(await f.beforeSwitch(), { cancel: true });
    assert.deepEqual(prompts, ["Stop delegated work?"]);
    assert.equal(stopActiveWork.mock.callCount(), 1);
    assert.equal(
      f.notices.at(-1)[0],
      "Delegated work stopped, but child session cleanup is still unconfirmed. This session stays. Retry the same session action to decide whether to leave anyway.",
    );
    assert.equal(shutdown.mock.callCount(), 0);
    assert.equal(await f.call(captured), success);
    // Nothing is left to stop; declining still keeps the session.
    assert.deepEqual(await f.beforeFork(), { cancel: true });
    assert.deepEqual(prompts.slice(1), ["Leave without confirmed cleanup?"]);
    assert.equal(stopActiveWork.mock.callCount(), 1);
    assert.equal(shutdown.mock.callCount(), 0);
    assert.equal(await f.call(captured), success);
    // An unreadable state is not a confirmed one.
    unconfirmed = undefined;
    assert.deepEqual(await f.beforeSwitch(), { cancel: true });
    assert.deepEqual(prompts.slice(2), ["Leave without confirmed cleanup?"]);
    // Leaving anyway is the user's informed choice, but another handler may cancel.
    unconfirmed = true;
    answer = true;
    assert.equal(await f.beforeSwitch(), undefined);
    assert.deepEqual(prompts.slice(3), ["Leave without confirmed cleanup?"]);
    assert.equal(stopActiveWork.mock.callCount(), 1);
    assert.equal(shutdown.mock.callCount(), 0);
    assert.equal(await f.call(captured), success);
    // Confirmed cleanup needs no question.
    unconfirmed = false;
    assert.equal(await f.beforeFork(), undefined);
    assert.equal(prompts.length, 4);
    assert.equal(shutdown.mock.callCount(), 0);
    await f.shutdown();
    assert.equal(shutdown.mock.callCount(), 1);
    await assert.rejects(f.call(captured), /unavailable/);
  });

  test("unconfirmed child cleanup that cannot be asked vetoes replacement", async (t) => {
    const shutdown = t.mock.fn(async () => closed);
    const f = await fixture(t, async () =>
      openHandle(undefined, shutdown, { cleanupUnconfirmed: () => true }),
    );
    await f.start();
    // The fixture UI has no confirm; an unanswerable prompt is a refusal.
    assert.deepEqual(await f.beforeSwitch(), { cancel: true });
    assert.deepEqual(await f.beforeFork(), { cancel: true });
    assert.equal(shutdown.mock.callCount(), 0);
    assert.equal(await f.call(f.current(names[0])), success);
  });

  test("running work without a UI vetoes replacement and keeps the tools", async (t) => {
    const shutdown = t.mock.fn(async () => closed);
    const f = await fixture(t, async () => openHandle(undefined, shutdown, { active: true }));
    await f.start();
    // The fixture UI has no confirm; an unanswerable prompt is a refusal.
    assert.deepEqual(await f.beforeSwitch(), { cancel: true });
    assert.equal(shutdown.mock.callCount(), 0);
    assert.equal(await f.call(f.current(names[0])), success);
  });
}
