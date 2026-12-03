import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const fixtureFlag = "ALEHOUSE_PI_CHILD_OPENER_FIXTURE";
if (process.env[fixtureFlag] === "1") {
  await registerCases();
} else {
  test("Steward Pi child opener with the offline pinned SDK", (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "alehouse-pi-child-opener-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = (name) => {
      const path = join(root, name);
      mkdirSync(path);
      return path;
    };
    // Explicit environment, not an overlay: no provider keys or runner settings.
    const result = spawnSync(process.execPath, ["--test", import.meta.filename], {
      cwd: dir("workspace"),
      env: {
        [fixtureFlag]: "1",
        HOME: dir("home"),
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
  const load = createJiti(import.meta.url, { fsCache: false }).import;
  const { createPiChildOpener } = await load("../../../packages/hearth/index.ts");
  const { SessionInitializationError } = await load("../../../packages/hearth/core/index.ts");
  const cwd = process.cwd();
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const provider = "steward-opener-fixture";
  const instructions = "Use these literal child role instructions.";
  const events = {
    created: "pi-alehouse:hearth:child-session-created:v1",
    bound: "pi-alehouse:hearth:child-bound:v1",
    disposed: "pi-alehouse:hearth:child-disposed:v1",
  };
  // pi-subagents' names for the same notices, kept for permission plugins.
  const aliases = {
    created: "subagents:child:session-created",
    bound: "subagents:child:bound",
    disposed: "subagents:child:disposed",
  };
  const done = { shutdownExited: true, errors: [] };
  const unexpected = (operation) => () => assert.fail(`Unexpected ${operation}`);
  const phases = (records) => records.map(([phase]) => phase);
  const failOn = (event) => (pi) => {
    pi.on(event, () => {
      throw new Error(`fixture-${event}-failed`);
    });
  };
  const tool = (name) => ({
    name,
    label: name,
    description: `Fixture ${name}`,
    parameters: { type: "object", properties: {}, additionalProperties: false },
    execute: unexpected(`execution of ${name}`),
  });
  const settings = (projectTrusted = false) =>
    sdk.SettingsManager.inMemory({ cacheWarming: "off" }, { projectTrusted });

  async function runtime(models = [{ id: "parent" }, { id: "child", reasoning: true }]) {
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new ai.InMemoryModelsStore(),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    modelRuntime.registerProvider(provider, {
      api: provider,
      apiKey: "fixture-not-a-credential",
      baseUrl: "https://invalid.invalid",
      models,
      streamSimple: unexpected("provider request"),
    });
    modelRuntime.registerVirtualModel({
      provider,
      id: "virtual",
      name: "Fixture virtual model",
      route: unexpected("virtual routing"),
    });
    return modelRuntime;
  }

  function subscriptionProbe() {
    const eventBus = sdk.createEventBus();
    let calls = 0;
    return {
      eventBus,
      factory(pi) {
        pi.events.on("fixture:probe", () => calls++);
      },
      pulse() {
        eventBus.emit("fixture:probe", undefined);
        return calls;
      },
    };
  }

  async function loader(settingsManager, extensionFactories = [], append = [], eventBus) {
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      eventBus,
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noContextFiles: true,
      noPromptTemplates: true,
      appendSystemPromptOverride: () => append,
      extensionFactories,
    });
    await resourceLoader.reload();
    return resourceLoader;
  }

  async function fixture(t, { withLifecycle = true, withParentEvents = true } = {}) {
    const fetch = t.mock.method(globalThis, "fetch", unexpected("fetch"));
    const modelRuntime = await runtime();
    const stream = t.mock.method(modelRuntime, "streamSimple", unexpected("model request"));
    const parentSettings = settings();
    const parentModel = modelRuntime.getModel(provider, "parent");
    const childModel = modelRuntime.getModel(provider, "child");
    assert(parentModel && childModel);
    const parentEvents = sdk.createEventBus();
    const { session: parent } = await sdk.createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      model: parentModel,
      settingsManager: parentSettings,
      resourceLoader: await loader(parentSettings, [], [], parentEvents),
      sessionManager: sdk.SessionManager.inMemory(cwd),
      tools: ["read"], // SDK default, never invoked by the fixture.
    });
    t.after(() => {
      parent.dispose();
      assert.equal(fetch.mock.callCount(), 0);
      assert.equal(stream.mock.callCount(), 0);
    });
    await parent.bindExtensions({});
    const ctx = parent.extensionRunner.createContext();
    const lifecycle = [];
    const aliased = [];
    for (const [phase, channel] of Object.entries(events))
      parentEvents.on(channel, (data) => lifecycle.push([phase, data]));
    for (const [phase, channel] of Object.entries(aliases))
      parentEvents.on(channel, (data) => aliased.push([phase, data]));
    const observed = [];
    const request = {
      parentSessionId: parent.sessionId,
      agentId: randomUUID(),
      name: "finch",
      role: "fixture",
      instructions,
      cwd,
      projectTrusted: false,
      provider,
      model: "child",
      thinking: "low",
      tools: ["read"],
      childSkills: false,
      communicationTools: [],
      runGate(pi) {
        for (const [event, phase] of [
          ["session_start", "start"],
          ["session_shutdown", "shutdown"],
        ]) {
          pi.on(event, (_event, childCtx) => {
            lifecycle.push([phase, childCtx.sessionManager.getSessionId()]);
          });
        }
      },
    };
    const read = tool("read");
    async function prepare(
      admitted,
      {
        factories = [],
        trailing = [],
        tools = [read],
        trust,
        eventBus,
        settingsManager = settings(trust ?? admitted.projectTrusted),
      } = {},
    ) {
      return {
        settingsManager,
        resourceLoader: await loader(
          settingsManager,
          [...factories, admitted.runGate, ...trailing],
          [admitted.instructions],
          eventBus,
        ),
        tools,
      };
    }
    const lifecycleChecks = {
      assertBound(binding) {
        observed.push(["bound", binding]);
      },
      assertReleased(binding) {
        observed.push(["released", binding]);
      },
    };
    const host = { modelRuntime, prepare };
    if (withParentEvents) host.parentEvents = parentEvents;
    if (withLifecycle) host.lifecycle = lifecycleChecks;
    return {
      open: (overrides) => createPiChildOpener(ctx, { ...host, ...overrides }),
      lifecycleChecks,
      modelRuntime,
      parent,
      parentEvents,
      parentModel,
      childModel,
      parentSettings,
      request,
      prepare,
      read,
      observed,
      lifecycle,
      aliased,
    };
  }

  /** Each alias carries the very payload of Hearth's notice, phase by phase. */
  const assertAliased = (f) => {
    const notices = f.lifecycle.filter(([phase]) => Object.hasOwn(events, phase));
    assert.equal(f.aliased.length, notices.length);
    f.aliased.forEach(([phase, data], index) => {
      assert.equal(phase, notices[index][0]);
      assert.equal(data, notices[index][1]);
    });
  };

  test("binds exact host tool definitions and disposes once after the SDK shutdown hook", async (t) => {
    const f = await fixture(t);
    const lookup = tool("fixture_lookup");
    const tellTool = tool("tell_parent");
    let registerLookup;
    let prepared;
    const open = f.open({
      async prepare(request) {
        return (prepared ??= await f.prepare(request, {
          factories: [
            (pi) => {
              pi.registerTool(lookup);
              pi.registerTool(tool("write"));
              pi.registerTool(tool("mcp__unexpected"));
              registerLookup = (definition) => pi.registerTool(definition);
            },
          ],
        }));
      },
    });
    const requested = [lookup.name, f.read.name, tellTool.name];
    const request = { ...f.request, tools: requested, communicationTools: [tellTool] };
    const handle = await open(request);
    t.after(() => handle.dispose());
    await assert.rejects(open(request), /fresh loader/u);
    const reusedSettings = f.open({
      prepare: (request) => f.prepare(request, { settingsManager: prepared.settingsManager }),
    });
    await assert.rejects(reusedSettings(f.request), /fresh loader and settings/u);
    const { session } = handle;
    assert(session instanceof sdk.AgentSession);
    assert.notEqual(session.sessionId, f.parent.sessionId);
    assert.equal(session.sessionManager.getSessionFile(), undefined);
    assert.deepEqual(
      [session.model.provider, session.model.id, session.model.api],
      [provider, "child", f.childModel.api],
    );
    assert.equal(session.thinkingLevel, "low");
    assert(session.systemPrompt.includes(instructions));
    assert.deepEqual(
      session
        .getAllTools()
        .map(({ name }) => name)
        .sort(),
      requested,
    );
    assert.deepEqual(session.getActiveToolNames().sort(), requested);
    assert.deepEqual(session.getCallableToolNames().sort(), requested);
    for (const def of [f.read, lookup, tellTool])
      assert.equal(session.getToolDefinition(def.name), def);
    const identity = { parentSessionId: f.parent.sessionId, sessionId: session.sessionId };
    assert.deepEqual(f.lifecycle, [
      ["created", identity],
      ["start", identity.sessionId],
      ["bound", identity],
    ]);
    const binding = f.observed[0][1];
    assert.deepEqual(binding, identity);
    assert(Object.isFrozen(binding));
    handle.assertCurrent();
    const execute = lookup.execute;
    lookup.execute = unexpected("mutated fixture lookup");
    assert.equal(session.getToolDefinition(lookup.name), lookup);
    assert.throws(() => handle.assertCurrent(), /tool implementation changed.*fixture_lookup/u);
    lookup.execute = execute;
    registerLookup(tool(lookup.name));
    assert.notEqual(session.getToolDefinition(lookup.name), lookup);
    assert.throws(() => handle.assertCurrent(), /tool implementation changed.*fixture_lookup/u);
    registerLookup(lookup);
    handle.assertCurrent();

    // The SDK wrapper's pending count misses direct Agent-only queued input.
    session.agent.followUp({ role: "user", content: "not sent", timestamp: Date.now() });
    assert.equal(session.pendingMessageCount, 0);
    assert(session.agent.hasQueuedMessages());
    const sdkDispose = session.dispose.bind(session);
    const dispose = t.mock.method(session, "dispose", () => {
      sdkDispose();
      f.lifecycle.push(["sdk-dispose", session.sessionId]);
    });
    assert.deepEqual(await Promise.all([handle.dispose(), handle.dispose()]), [done, done]);
    assert.deepEqual(await handle.dispose(), done);
    assert.equal(dispose.mock.callCount(), 1);
    assert(!session.agent.hasQueuedMessages());
    assert.deepEqual(f.lifecycle.slice(3), [
      ["shutdown", identity.sessionId],
      ["sdk-dispose", identity.sessionId],
      ["disposed", { sessionId: identity.sessionId }],
    ]);
    assert.deepEqual(phases(f.observed), ["bound", "bound", "bound", "released"]);
    for (const [, value] of f.observed) assert.deepEqual(value, identity);
    assertAliased(f);
    assert.throws(() => handle.assertCurrent(), /disposing/u);
  });

  test("with lifecycle omitted, a real child still needs its original Run gate binding", async (t) => {
    const f = await fixture(t, { withLifecycle: false });
    let childLoader;
    const handle = await f.open({
      async prepare(request) {
        const prepared = await f.prepare(request);
        childLoader = prepared.resourceLoader;
        return prepared;
      },
    })(f.request);
    t.after(() => handle.dispose());
    const { session } = handle;
    assert(session instanceof sdk.AgentSession);
    const binding = { parentSessionId: f.parent.sessionId, sessionId: session.sessionId };
    assert.deepEqual(f.lifecycle, [
      ["created", binding],
      ["start", binding.sessionId],
      ["bound", binding],
    ]);
    handle.assertCurrent();
    assert.equal(session.getToolDefinition("read"), f.read);

    // Reload only the real loader, not the session. The SDK runner still sees
    // the same IDs and tools, but the prepared resource binding has changed.
    const originalRuntime = childLoader.getExtensions().runtime;
    const runner = session.extensionRunner;
    await childLoader.reload();
    const replacementRuntime = childLoader.getExtensions().runtime;
    assert.notEqual(replacementRuntime, originalRuntime);
    t.after(() => replacementRuntime.invalidate());
    assert.equal(session.extensionRunner, runner);
    assert.equal(session.sessionId, binding.sessionId);
    assert.equal(session.getToolDefinition("read"), f.read);
    assert.throws(() => handle.assertCurrent(), /resource binding changed/u);
    assert.deepEqual(await handle.dispose(), done);
    assert.deepEqual(f.lifecycle.slice(3), [
      ["shutdown", binding.sessionId],
      ["disposed", { sessionId: binding.sessionId }],
    ]);
    assert.deepEqual(f.observed, []);
  });

  test("opens and disposes a real child with neither notifications nor lifecycle selected", async (t) => {
    const f = await fixture(t, { withParentEvents: false, withLifecycle: false });
    const handle = await f.open()(f.request);
    t.after(() => handle.dispose());
    handle.assertCurrent();
    assert.deepEqual(await handle.dispose(), done);
    assert.deepEqual(f.lifecycle, [
      ["start", handle.session.sessionId],
      ["shutdown", handle.session.sessionId],
    ]);
  });

  for (const withParentEvents of [true, false]) {
    test(`waits for the exact link before SDK start ${withParentEvents ? "with" : "without"} a bus`, async (t) => {
      const f = await fixture(t, { withParentEvents });
      const sdkBind = t.mock.method(sdk.AgentSession.prototype, "bindExtensions");
      const sdkDispose = t.mock.method(sdk.AgentSession.prototype, "dispose");
      const entered = Promise.withResolvers();
      const resume = Promise.withResolvers();
      let link;
      let startedWith;
      const guard = (pi) => {
        pi.on("session_start", (_event, ctx) => {
          assert.deepEqual(link, {
            parentSessionId: f.parent.sessionId,
            sessionId: ctx.sessionManager.getSessionId(),
          });
          startedWith = link;
        });
      };
      const assertReleased = t.mock.fn((binding) => {
        assert.equal(sdkDispose.mock.calls[0]?.this.sessionId, binding.sessionId);
        assert.equal(binding, link);
        link = undefined;
      });
      const opening = f.open({
        prepare: (request) => f.prepare(request, { factories: [guard] }),
        lifecycle: {
          async beforeBind(binding) {
            entered.resolve(binding);
            await resume.promise;
            link = binding;
            f.lifecycle.push(["linked", binding]);
          },
          assertBound(binding) {
            assert.equal(binding, link);
            assert.equal(binding, startedWith);
          },
          assertReleased,
        },
      })(f.request);
      t.after(async () => {
        resume.resolve();
        const handle = await opening.catch(() => undefined);
        await handle?.dispose();
      });
      const binding = await Promise.race([
        entered.promise,
        opening.then(() => assert.fail("SDK opened without beforeBind")),
      ]);
      assert(Object.isFrozen(binding));
      assert.equal(link, undefined);
      assert.deepEqual(f.lifecycle, []);
      assert.equal(sdkBind.mock.callCount(), 0);
      assert.equal(sdkDispose.mock.callCount(), 0);
      assert.equal(assertReleased.mock.callCount(), 0);
      resume.resolve();

      const handle = await opening;
      const { sessionId } = handle.session;
      assert.notEqual(sessionId, f.parent.sessionId);
      assert.equal(sdkBind.mock.callCount(), 1);
      handle.assertCurrent();
      assert.deepEqual(await Promise.all([handle.dispose(), handle.dispose()]), [done, done]);
      assert.equal(sdkDispose.mock.callCount(), 1);
      assert.equal(assertReleased.mock.callCount(), 1);
      assert.equal(assertReleased.mock.calls[0].arguments[0], binding);
      assert.equal(link, undefined);
      assert.deepEqual(
        f.lifecycle,
        withParentEvents
          ? [
              ["linked", binding],
              ["created", binding],
              ["start", sessionId],
              ["bound", binding],
              ["shutdown", sessionId],
              ["disposed", { sessionId }],
            ]
          : [
              ["linked", binding],
              ["start", sessionId],
              ["shutdown", sessionId],
            ],
      );
    });
  }

  test("beforeBind refusal rolls back the provisional SDK child and link without starting it", async (t) => {
    const f = await fixture(t);
    const sdkBind = t.mock.method(sdk.AgentSession.prototype, "bindExtensions");
    const sdkDispose = t.mock.method(sdk.AgentSession.prototype, "dispose");
    for (const [index, [asynchronous, unconfirmed]] of [
      [false, false],
      [true, false],
      [false, true],
    ].entries()) {
      const original = new Error("fixture-before-bind-failed");
      const entered = Promise.withResolvers();
      const resume = Promise.withResolvers();
      let link;
      const failAfterAcquiring = (binding) => {
        link = binding;
        throw original;
      };
      const beforeBind = t.mock.fn(
        asynchronous
          ? async (binding) => {
              entered.resolve();
              await resume.promise;
              failAfterAcquiring(binding);
            }
          : failAfterAcquiring,
      );
      const assertReleased = t.mock.fn((binding) => {
        assert.equal(sdkDispose.mock.calls[index]?.this.sessionId, binding.sessionId);
        assert.equal(binding, link);
        if (unconfirmed) throw new Error("fixture-provisional-link-release-unconfirmed");
        link = undefined;
      });
      const opening = f.open({
        lifecycle: { beforeBind, assertBound: unexpected("assertBound"), assertReleased },
      })(f.request);
      if (asynchronous) {
        try {
          await Promise.race([
            entered.promise,
            opening.then(() => assert.fail("SDK opened without beforeBind")),
          ]);
          assert.equal(link, undefined);
          assert.deepEqual(f.lifecycle, []);
          assert.equal(sdkBind.mock.callCount(), 0);
          assert.equal(sdkDispose.mock.callCount(), index);
          assert.equal(assertReleased.mock.callCount(), 0);
        } finally {
          resume.resolve();
        }
      }
      await assert.rejects(opening, (error) => {
        assert.equal(error instanceof SessionInitializationError, unconfirmed);
        if (unconfirmed) {
          assert.equal(error.cause, original);
          assert.match(error.message, /fixture-provisional-link-release-unconfirmed/u);
        } else {
          assert.equal(error, original);
        }
        return true;
      });
      assert.equal(sdkBind.mock.callCount(), 0);
      assert.equal(sdkDispose.mock.callCount(), index + 1);
      assert.equal(beforeBind.mock.callCount(), 1);
      assert.equal(assertReleased.mock.callCount(), 1);
      assert.equal(link, unconfirmed ? beforeBind.mock.calls[0].arguments[0] : undefined);
      assert.deepEqual(f.lifecycle, [], "A never-bound child runs no SDK hooks or notifications");
    }
  });

  test("parent drift in a created observer prevents SDK bind and retires the announcement", async (t) => {
    const f = await fixture(t);
    const sdkBind = t.mock.method(sdk.AgentSession.prototype, "bindExtensions");
    const sdkDispose = t.mock.method(sdk.AgentSession.prototype, "dispose");
    let announcement;
    f.parentEvents.on(events.created, (binding) => {
      announcement = binding;
      f.parentSettings.setProjectTrusted(true);
    });
    f.parentEvents.on(events.disposed, ({ sessionId }) => {
      assert.equal(announcement?.sessionId, sessionId);
      announcement = undefined;
    });
    const assertReleased = t.mock.fn((binding) => {
      assert.equal(announcement, undefined);
      assert.equal(sdkDispose.mock.calls[0]?.this.sessionId, binding.sessionId);
    });
    const opening = f.open({
      lifecycle: { assertBound: unexpected("assertBound"), assertReleased },
    })(f.request);
    await assert.rejects(opening, (error) => {
      assert(!(error instanceof SessionInitializationError));
      assert.match(error.message, /parent context changed/u);
      return true;
    });
    assert.equal(sdkBind.mock.callCount(), 0);
    assert.equal(sdkDispose.mock.callCount(), 1);
    assert.equal(assertReleased.mock.callCount(), 1);
    const binding = assertReleased.mock.calls[0].arguments[0];
    assert.equal(f.lifecycle[0][1], binding);
    assert.deepEqual(f.lifecycle, [
      ["created", { parentSessionId: f.request.parentSessionId, sessionId: binding.sessionId }],
      ["disposed", { sessionId: binding.sessionId }],
    ]);
    assertAliased(f);
  });

  test("each notice reaches pi-subagents' name next, and a failed disposed notice skips neither", async (t) => {
    const f = await fixture(t);
    const channels = [];
    const parentEvents = {
      emit(channel, data) {
        channels.push(channel);
        f.parentEvents.emit(channel, data);
        if (channel === events.disposed) throw new Error("fixture disposed notice failed");
      },
    };
    const handle = await f.open({ parentEvents })(f.request);
    const result = await handle.dispose();
    assert.equal(result.shutdownExited, true);
    assert.deepEqual(result.errors, ["Error: fixture disposed notice failed"]);
    assert.deepEqual(
      channels,
      ["created", "bound", "disposed"].flatMap((phase) => [events[phase], aliases[phase]]),
    );
    assertAliased(f);
    assert.deepEqual(phases(f.observed), ["bound", "released"]);
  });

  test("refuses invalid optional notifications and beforeBind before preparing a child", async (t) => {
    const f = await fixture(t, { withParentEvents: false, withLifecycle: false });
    const prepare = t.mock.fn(unexpected("prepare"));
    for (const parentEvents of [undefined, null, {}, { emit: false }]) {
      await assert.rejects(
        async () => f.open({ prepare, parentEvents })(f.request),
        /event bus|parentEvents/iu,
      );
    }
    for (const beforeBind of [undefined, null, false]) {
      await assert.rejects(
        async () => f.open({ prepare, lifecycle: { ...f.lifecycleChecks, beforeBind } })(f.request),
        /lifecycle|beforeBind/iu,
      );
    }
    assert.equal(prepare.mock.callCount(), 0);
    assert.deepEqual(f.lifecycle, []);
  });

  test("refuses malformed lifecycle selections without preparing a child", async (t) => {
    const f = await fixture(t, { withLifecycle: false });
    const prepare = t.mock.fn(f.prepare);
    const assertBound = t.mock.fn();
    const assertReleased = t.mock.fn();
    const lifecycle = { assertBound, assertReleased };
    for (const [label, options] of [
      ["present undefined", { lifecycle: undefined }],
      ["null", { lifecycle: null }],
      ["missing both members", { lifecycle: {} }],
      ["missing assertBound", { lifecycle: { assertReleased } }],
      ["missing assertReleased", { lifecycle: { assertBound } }],
      ["non-callable assertBound", { lifecycle: { ...lifecycle, assertBound: false } }],
      ["non-callable assertReleased", { lifecycle: { ...lifecycle, assertReleased: false } }],
    ]) {
      await assert.rejects(
        async () => f.open({ prepare, ...options })(f.request),
        /lifecycle|assertBound|assertReleased/iu,
        label,
      );
    }
    assert.equal(prepare.mock.callCount(), 0);
    assert.equal(assertBound.mock.callCount(), 0);
    assert.equal(assertReleased.mock.callCount(), 0);
    assert.deepEqual(f.lifecycle, []);
  });

  test("refuses ambiguous tool sources and unsafe loaders before publishing a child", async (t) => {
    const f = await fixture(t);
    const registerRead = (pi) => pi.registerTool(tool("read"));
    const cases = [
      [
        "overlapping explicit and extension read",
        { factories: [registerRead] },
        /duplicate.*read/u,
      ],
      [
        "overlapping extensions",
        { tools: [], factories: [registerRead, registerRead] },
        /extension load failed|duplicate.*read/u,
      ],
      ["duplicate explicit definitions", { tools: [f.read, f.read] }, /duplicate.*read/u],
      ["gate not last", { trailing: [() => {}] }, /Run gate last/u],
      [
        "loader diagnostics",
        { factories: [unexpected("extension factory")] },
        /extension load failed/u,
      ],
    ];
    for (const [label, options, pattern] of cases) {
      const open = f.open({ prepare: (request) => f.prepare(request, options) });
      await assert.rejects(open(f.request), pattern, label);
    }
    assert.deepEqual(f.lifecycle, []);
    assert.deepEqual(f.observed, []);
  });

  test("refuses queued provider registration before mutating the shared runtime", async (t) => {
    const f = await fixture(t);
    const probe = subscriptionProbe();
    const name = `${provider}-unapproved`;
    const register = t.mock.method(f.modelRuntime, "registerProvider");
    const open = f.open({
      async prepare(request) {
        const prepared = await f.prepare(request, {
          eventBus: probe.eventBus,
          factories: [
            probe.factory,
            (pi) => {
              pi.registerProvider(name, {
                api: name,
                apiKey: "fixture-not-a-credential",
                baseUrl: "https://invalid.invalid",
                models: [{ id: "unused" }],
                streamSimple: unexpected("unapproved provider request"),
              });
            },
          ],
        });
        const { runtime } = prepared.resourceLoader.getExtensions();
        assert(runtime.pendingProviderRegistrations.some(({ name: id }) => id === name));
        assert.equal(probe.pulse(), 1);
        return prepared;
      },
    });
    await assert.rejects(open(f.request), /Pi child extensions must not register model providers/u);
    assert.equal(register.mock.callCount(), 0);
    assert.equal(f.modelRuntime.getModel(name, "unused"), undefined);
    assert.equal(probe.pulse(), 1, "The unused loader's subscription was removed");
    assert.deepEqual(f.lifecycle, []);
  });

  test("invalidates each owned loader when its tools or settings are refused", async (t) => {
    const f = await fixture(t);
    assert(f.parent.getToolDefinition("read"), "Pi can supply read without a host definition");
    for (const [options, reason] of [
      [{ tools: [] }, /did not provide.*read/u],
      [{ trust: true }, /different project trust/u],
    ]) {
      const probe = subscriptionProbe();
      let prepared;
      const open = f.open({
        async prepare(request) {
          prepared = await f.prepare(request, {
            ...options,
            eventBus: probe.eventBus,
            factories: [probe.factory],
          });
          assert.equal(probe.pulse(), 1);
          return prepared;
        },
      });
      await assert.rejects(open(f.request), reason);
      assert.throws(() => prepared.resourceLoader.getExtensions().runtime.assertActive());
      assert.equal(probe.pulse(), 1, "The refused loader's subscription was removed");
    }
    assert.deepEqual(f.lifecycle, []);
    assert.deepEqual(f.observed, []);
  });

  test("refuses the wrong model, virtual model, effort and parent identity without preparing resources", async (t) => {
    const f = await fixture(t);
    const prepare = t.mock.fn(unexpected("preparing for an inadmissible route"));
    const open = f.open({ prepare });
    for (const [request, pattern] of [
      [{ model: "missing" }, /physical model unavailable/u],
      [{ model: "virtual", thinking: "off" }, /physical model unavailable/u],
      [{ thinking: "xhigh" }, /thinking level unavailable/u],
      [{ parentSessionId: randomUUID() }, /parent context changed/u],
    ])
      await assert.rejects(open({ ...f.request, ...request }), pattern);
    assert.equal(prepare.mock.callCount(), 0);
    const wrongRuntime = f.open({ modelRuntime: await runtime([{ id: "parent" }]) });
    await assert.rejects(wrongRuntime(f.request), /runtime.*parent's selected model/u);
    assert.deepEqual(f.lifecycle, []);
  });

  test("rechecks the parent's trust after prepare, not its model scope, and rejects a prior parent session", async (t) => {
    const f = await fixture(t);
    const openAcross = (change) =>
      f.open({
        async prepare(request) {
          const prepared = await f.prepare(request);
          change();
          return prepared;
        },
      });
    await assert.rejects(
      openAcross(() => f.parentSettings.setProjectTrusted(true))(f.request),
      /parent context changed/u,
    );
    f.parentSettings.setProjectTrusted(false);
    assert.deepEqual(f.lifecycle, []);
    // Pi's model scope leaving out the child's model changes nothing.
    const open = openAcross(() => f.parent.setScopedModels([{ model: f.parentModel }]));
    const handle = await open(f.request);
    t.after(() => handle.dispose());
    assert.doesNotThrow(() => handle.assertCurrent());
    f.parent.sessionManager.newSession();
    await assert.rejects(
      open({ ...f.request, parentSessionId: f.parent.sessionId }),
      /parent context changed/u,
    );
    assert.throws(() => handle.assertCurrent(), /parent context changed/u);
    assert.deepEqual(await handle.dispose(), done);
  });

  test("refuses a skill added during bind when child skills were disabled", async (t) => {
    const f = await fixture(t);
    const dir = join(cwd, "fixture-skill");
    const path = join(dir, "SKILL.md");
    mkdirSync(dir);
    writeFileSync(
      path,
      "---\nname: fixture-skill\ndescription: Test-only fixture\n---\nFixture.\n",
    );
    let loader;
    const open = f.open({
      async prepare(request) {
        assert.equal(request.childSkills, false);
        const prepared = await f.prepare(request, {
          factories: [
            (pi) => {
              // Load this single absolute file, not a directory or ambient skill roots.
              pi.on("resources_discover", () => ({ skillPaths: [path] }));
            },
          ],
        });
        loader = prepared.resourceLoader;
        assert.deepEqual(loader.getSkills().skills, []);
        return prepared;
      },
    });
    await assert.rejects(open(f.request), /child skills were not disabled/u);
    assert.deepEqual(
      loader.getSkills().skills.map(({ filePath }) => filePath),
      [path],
    );
    assert.deepEqual(phases(f.lifecycle), ["created", "start", "bound", "shutdown", "disposed"]);
    assert.deepEqual(phases(f.observed), ["released"]);
  });

  test("a reported running user Bash retains child guards rather than claiming disposal", async (t) => {
    const f = await fixture(t);
    const guard = subscriptionProbe();
    const handle = await f.open({
      prepare: (request) =>
        f.prepare(request, { factories: [guard.factory], eventBus: guard.eventBus }),
    })(f.request);
    const { session } = handle;
    handle.assertCurrent();
    assert.equal(guard.pulse(), 1);
    // Model only the SDK's public observation; no subprocess is started.
    let running = true;
    t.mock.getter(session, "isBashRunning", () => running);
    t.after(() => {
      running = false;
      session.dispose();
    });
    const report = await handle.dispose();
    assert.equal(report.shutdownExited, false);
    assert.match(report.errors.join("; "), /Bash exit not confirmed/u);
    assert.deepEqual(phases(f.lifecycle), ["created", "start", "bound"]);
    assert.deepEqual(phases(f.observed), ["bound", "bound"]);
    assert.equal(guard.pulse(), 2, "The guard remains subscribed");
  });

  test("the actual Pi error hook rejects a failed bind and fences an already bound child", async (t) => {
    const f = await fixture(t);
    const open = (event) =>
      f.open({
        prepare: (request) => f.prepare(request, { factories: [failOn(event)] }),
      })(f.request);
    await assert.rejects(open("session_start"), /fixture-session_start-failed/u);
    assert.deepEqual(phases(f.lifecycle), ["created", "start", "shutdown", "disposed"]);
    assert.deepEqual(phases(f.observed), ["released"]);

    // Pi reports errors from a later hook without propagating the original throw.
    const late = await open("input");
    t.after(() => late.dispose());
    await late.session.extensionRunner.emitInput("offline", undefined, "extension");
    assert.throws(() => late.assertCurrent(), /fixture-input-failed/u);
    assert.deepEqual(await late.dispose(), done);
  });

  test("requires synchronous assertions and distinguishes confirmed from uncertain provisional cleanup", async (t) => {
    const f = await fixture(t);
    const faulty = new Error("fixture-binding-failed");
    const asyncBound = f.open({ lifecycle: { ...f.lifecycleChecks, assertBound: async () => {} } });
    await assert.rejects(asyncBound(f.request), (error) => {
      assert(!(error instanceof SessionInitializationError));
      assert.match(error.message, /assertBound.*synchronous/u);
      return true;
    });
    const attempted = ["created", "start", "bound", "shutdown", "disposed"];
    assert.deepEqual(phases(f.observed), ["released"]);
    assert.deepEqual(phases(f.lifecycle), attempted);
    const uncertain = f.open({
      lifecycle: {
        assertBound() {
          throw faulty;
        },
        assertReleased: async () => {
          throw new Error("fixture-release-uncertain");
        },
      },
    });
    await assert.rejects(uncertain(f.request), (error) => {
      assert(error instanceof SessionInitializationError);
      assert.equal(error.cause, faulty);
      assert.match(error.message, /assertReleased.*synchronous/u);
      return true;
    });
    assert.deepEqual(phases(f.lifecycle), [...attempted, ...attempted]);
  });

  test("a selected lifecycle must still verify the live binding and confirm its release", async (t) => {
    const f = await fixture(t);
    let guardActive = true;
    const lost = new Error("fixture-guard-binding-lost");
    const assertReleased = t.mock.fn(() => {
      throw new Error("fixture-release-unconfirmed");
    });
    const handle = await f.open({
      lifecycle: {
        assertBound(binding) {
          if (!guardActive) throw lost;
          f.lifecycleChecks.assertBound(binding);
        },
        assertReleased,
      },
    })(f.request);
    t.after(() => handle.dispose());
    handle.assertCurrent();
    const binding = f.observed[0][1];
    guardActive = false;
    assert.throws(
      () => handle.assertCurrent(),
      (error) => error === lost,
    );
    const report = await handle.dispose();
    assert.equal(report.shutdownExited, true);
    assert.match(report.errors.join("; "), /fixture-release-unconfirmed/u);
    assert.deepEqual(
      assertReleased.mock.calls.map(({ arguments: args }) => args),
      [[binding]],
    );
    assert.deepEqual(phases(f.lifecycle), ["created", "start", "bound", "shutdown", "disposed"]);
  });

  test("failed provisional SDK shutdown is not confirmed cleanup", async (t) => {
    const f = await fixture(t);
    const open = f.open({
      prepare: (request) =>
        f.prepare(request, { factories: [failOn("session_start"), failOn("session_shutdown")] }),
    });
    await assert.rejects(open(f.request), (error) => {
      assert(error instanceof SessionInitializationError);
      assert.match(error.cause.message, /fixture-session_start-failed/u);
      assert.match(error.message, /fixture-session_shutdown-failed/u);
      return true;
    });
    assert.deepEqual(phases(f.lifecycle), ["created", "start", "shutdown", "disposed"]);
  });

  test("identity drift never tears down a replacement child or claims release", async (t) => {
    const f = await fixture(t);
    const handle = await f.open()(f.request);
    const { session } = handle;
    const originalId = session.sessionId;
    // Only fixture teardown may dispose the replacement; it is not the handle's child.
    t.after(() => session.dispose());
    session.sessionManager.newSession();
    assert.notEqual(session.sessionId, originalId);
    assert.throws(() => handle.assertCurrent(), /identity/u);
    const report = await handle.dispose();
    assert.equal(report.shutdownExited, false);
    assert.match(report.errors.join("; "), /identity/u);
    assert.equal(session.extensionRunner.createContext().cwd, cwd, "Replacement was not disposed");
    assert.deepEqual(phases(f.lifecycle), ["created", "start", "bound"]);
    assert.deepEqual(
      f.observed.map(([phase, binding]) => [phase, binding.sessionId]),
      [["bound", originalId]],
    );
  });
}
