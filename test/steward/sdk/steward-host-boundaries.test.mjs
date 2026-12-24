import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "alehouse-steward-host-boundaries-"));
Object.assign(process.env, {
  HOME: root,
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_CACHE_HOME: join(root, "cache"),
  XDG_DATA_HOME: join(root, "data"),
  XDG_STATE_HOME: join(root, "state"),
  XDG_RUNTIME_DIR: join(root, "runtime"),
  PI_CODING_AGENT_DIR: join(root, "agent"),
  PI_CODING_AGENT_SESSION_DIR: join(root, "sessions"),
  PI_OFFLINE: "1",
});
const originalCwd = process.cwd();
process.chdir(root);
test.after(async () => {
  process.chdir(originalCwd);
  await rm(root, { recursive: true, force: true });
});

const sdk = await import("@earendil-works/pi-coding-agent");
const ai = await import("@earendil-works/pi-ai");
const jiti = createJiti(import.meta.url, { fsCache: false });
const { openStewardSession } = await jiti.import("../../../packages/steward/host.ts");
const { openHearthSession } = await jiti.import("../../../packages/hearth/index.ts");
const { readSessionBinding } = await jiti.import(
  "../../../packages/hearth/runtime/session-binding.ts",
);
const provider = "steward-boundary-fixture";
const instructions = "Use the original admitted fixture instructions.";
const done = { shutdownExited: true, errors: [] };
const spawn = (agent = "finch") => ({
  agent,
  role: "fixture",
  reasoning_difficulty: 1,
  prompt: "Complete the fixture task.",
  label: "Fixture task",
});
const followUp = {
  agent: "finch",
  continues: "The fixture task above.",
  prompt: "Continue the fixture task.",
  label: "Follow-up fixture task",
};

const configured = `version: 1
delegation:
  enabled: true
  childSkills: false
  capacity:
    concurrencyPerProvider: 1
  roles:
    fixture:
      description: Fixture role
      instructions: ${instructions}
      tools: []
  models:
    defaultPreset: team
    presets:
      team:
        version: boundary-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: ${provider}/child, effort: off }`).join("\n")}
`;

async function fixture(t, hooks = {}) {
  const base = await mkdtemp(join(root, "case-"));
  const cwd = join(base, "workspace");
  const agentDir = join(base, "agent");
  const userYaml = join(agentDir, "alehouse.yaml");
  const workspaceYaml = join(cwd, ".pi", "alehouse.yaml");
  await Promise.all([mkdir(join(cwd, ".pi"), { recursive: true }), mkdir(agentDir)]);
  process.env.PI_CODING_AGENT_DIR = agentDir;
  await writeFile(userYaml, configured);
  const noNetwork = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected fetch"));
  const modelRuntime = await sdk.ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(),
    modelsPath: null,
    modelsStore: new ai.InMemoryModelsStore(),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const noModel = t.mock.method(modelRuntime, "streamSimple", () =>
    assert.fail("Unexpected provider request"),
  );
  modelRuntime.registerProvider(provider, {
    api: provider,
    apiKey: "fixture-not-a-credential",
    baseUrl: "https://invalid.invalid",
    models: [{ id: "parent" }, { id: "child" }],
    streamSimple: () => assert.fail("Unexpected provider call"),
  });
  const parentModel = modelRuntime.getModel(provider, "parent");
  const childModel = modelRuntime.getModel(provider, "child");
  assert(parentModel && childModel);
  const sessions = new Set();
  const owners = [];
  const errors = [];
  t.after(async () => {
    try {
      for (const owner of owners) assert.deepEqual(await owner.shutdown(1_000), { closed: true });
    } finally {
      for (const session of sessions) session.dispose();
    }
    assert.deepEqual(errors, []);
    assert.equal(noNetwork.mock.callCount(), 0);
    assert.equal(noModel.mock.callCount(), 0);
  });

  async function loadResources(settingsManager, extensionFactories, child) {
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noContextFiles: true,
      noPromptTemplates: true,
      appendSystemPromptOverride: () => (child ? [child.instructions] : []),
      extensionFactories,
    });
    await resourceLoader.reload();
    return resourceLoader;
  }

  async function makeSession({
    settingsManager,
    sessionManager,
    model,
    extensionFactories,
    child,
  }) {
    const resourceLoader = await loadResources(settingsManager, extensionFactories, child);
    const { session, extensionsResult } = await sdk.createAgentSession({
      cwd,
      agentDir,
      settingsManager,
      sessionManager,
      resourceLoader,
      modelRuntime,
      model,
      thinkingLevel: child?.thinking ?? "off",
      ...(child
        ? { tools: [...child.tools], customTools: [...child.communicationTools] }
        : { noTools: "all" }),
    });
    sessions.add(session);
    assert.deepEqual(extensionsResult.errors, []);
    await session.bindExtensions({ mode: "rpc", onError: (error) => errors.push(error) });
    return session;
  }
  const settings = (projectTrusted) =>
    sdk.SettingsManager.inMemory(
      { cacheWarming: "off", compaction: { enabled: false } },
      { projectTrusted },
    );
  const parentSettings = settings(false);
  const parentManager = sdk.SessionManager.inMemory(cwd);
  const makeParent = (sessionManager = parentManager) =>
    makeSession({
      settingsManager: parentSettings,
      sessionManager,
      model: parentModel,
      extensionFactories: [],
    });
  const parent = await makeParent();
  const ctx = parent.extensionRunner.createContext();
  const state = { acquired: [], requests: [], inputs: [], lifecycle: [], child: undefined };
  let held;
  const lease = (id = parent.sessionId) => {
    assert.equal(held, undefined, "Only one fixture lease at a time");
    const exact = {
      owner_id: id,
      generation: randomUUID(),
      assertHeld() {
        assert.equal(held, exact);
        hooks.assertHeld?.();
      },
      close() {
        assert.equal(held, exact, "Close the exact acquisition once");
        held = undefined;
        state.lifecycle.push("lease closed");
      },
    };
    held = exact;
    return exact;
  };
  const childFactories = (request) => [
    ...(hooks.input ? [(pi) => pi.on("input", hooks.input)] : []),
    request.runGate,
  ];
  const sdkHost = {
    modelRuntime,
    async prepare(request) {
      state.requests.push(request);
      const settingsManager = settings(request.projectTrusted);
      return {
        settingsManager,
        resourceLoader: await loadResources(settingsManager, childFactories(request), request),
        tools: [], // Hearth installs both communication tools outside prepare().
      };
    },
  };
  const host = {
    acquireLease(id) {
      state.acquired.push(id);
      return lease(id);
    },
    async openChild(request) {
      const childLease = held;
      state.requests.push(request);
      const child = await makeSession({
        settingsManager: settings(request.projectTrusted),
        sessionManager: sdk.SessionManager.inMemory(request.cwd),
        model: hooks.virtualChild ? { ...childModel, api: "pi-virtual" } : childModel,
        extensionFactories: childFactories(request),
        child: request,
      });
      state.child = child;
      // Use Pi's actual input runner and Hearth's adapter but synthesize
      // the terminal SDK events once the input gate admits it. No model request.
      const listeners = new Set();
      t.mock.method(child, "subscribe", (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      });
      const emit = (event) => {
        for (const listener of listeners) listener(event);
      };
      // `holdUntilAbort`: the turn runs until Hearth aborts the child.
      const aborted = Promise.withResolvers();
      if (hooks.holdUntilAbort) t.mock.method(child, "abort", async () => aborted.resolve());
      t.mock.method(child, "prompt", async (text) => {
        const result = await child.extensionRunner.emitInput(text, undefined, "extension");
        if (result.action === "handled") return;
        assert.equal(result.action, "transform", "Only a stripped Run ticket can enter");
        assert.doesNotMatch(result.text, /alehouse-input:/u);
        state.inputs.push(result.text);
        emit({ type: "message_end", message: { role: "user" } });
        if (hooks.holdUntilAbort) {
          hooks.holdUntilAbort();
          await aborted.promise;
          emit({
            type: "message_end",
            message: {
              role: "assistant",
              provider,
              model: childModel.id,
              content: [],
              stopReason: "aborted",
            },
          });
          return;
        }
        emit({
          type: "message_end",
          message: {
            role: "assistant",
            provider,
            model: childModel.id,
            content: [{ type: "text", text: "fixture result" }],
            stopReason: "stop",
          },
        });
      });
      await hooks.beforeHandoff?.();
      return {
        session: child,
        assertCurrent() {
          assert(sessions.has(child));
        },
        async dispose() {
          // The fixture observes only its custom lease, not the production default.
          if (childLease) assert.equal(held, childLease, "Keep the custom lease through disposal");
          await hooks.beforeDispose?.();
          await child.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
          child.dispose();
          sessions.delete(child);
          state.lifecycle.push("child disposed");
          return done;
        },
      };
    },
  };
  async function open(binding = host, context = ctx) {
    const owner = await openStewardSession(context, binding);
    if (owner.state === "open") owners.push(owner);
    return owner;
  }
  const scope = (...models) => parent.setScopedModels(models.map((model) => ({ model })));
  const teardown = () => {
    parent.dispose();
    sessions.delete(parent);
  };
  return {
    userYaml,
    workspaceYaml,
    parent,
    ctx,
    makeParent,
    state,
    parentSettings,
    host,
    sdkHost,
    defaultHost: { openChild: host.openChild },
    lease,
    open,
    scope,
    parentModel,
    childModel,
    teardown,
  };
}

function toolCalls(owner, ctx) {
  assert.equal(owner.state, "open");
  let sequence = 0;
  const tool = (name) => {
    const definition = owner.tools.find((item) => item.name === name);
    assert(definition, `Missing ${name}`);
    return definition;
  };
  return async (name, args, current = ctx) => {
    const result = await tool(name).execute(
      `fixture-call-${++sequence}`,
      args,
      undefined,
      undefined,
      current,
    );
    return JSON.parse(result.content[0].text);
  };
}
const toolError = (code) => (error) => {
  assert.equal(JSON.parse(error.message).error.code, code);
  return true;
};
const waitFor = (call, agent = "finch") => call("agent_wait", { agents: [agent], timeout_sec: 1 });

// Cases are sequential: PI_CODING_AGENT_DIR and the fetch tripwire are per process.
test("open ignores child bindings and takes no lease with no roles, Off, or invalid trusted YAML", async (t) => {
  const f = await fixture(t);
  const touchBinding = t.mock.fn(() => assert.fail("Unexpected child binding access"));
  const host = new Proxy(
    {
      acquireLease: f.host.acquireLease,
      get sdk() {
        return touchBinding();
      },
      get openChild() {
        return touchBinding();
      },
    },
    {
      has(target, key) {
        if (key === "sdk" || key === "openChild") touchBinding();
        return Reflect.has(target, key);
      },
    },
  );
  await writeFile(f.userYaml, "version: 1\n");
  assert.deepEqual(await f.open(host), { state: "no_roles" });
  await writeFile(f.userYaml, configured.replace("enabled: true", "enabled: false"));
  assert.deepEqual(await f.open(host), { state: "off" });
  await writeFile(f.userYaml, configured);
  await writeFile(f.workspaceYaml, "version: 1\ndelegation:\n  roles: {}\n");
  f.parentSettings.setProjectTrusted(true);
  await assert.rejects(f.open(host), /delegation\.roles.*user-only/u);
  assert.equal(touchBinding.mock.callCount(), 0);
  assert.deepEqual(f.state.acquired, []);
  assert.deepEqual(f.state.requests, []);
  f.parentSettings.setProjectTrusted(false);
  assert.equal((await f.open()).state, "open");
  assert.deepEqual(f.state.acquired, [f.parent.sessionId]);
});

test("supportedTools filters whole roles before taking a lease, not the communication tools", async (t) => {
  const f = await fixture(t);
  const restricted = { ...f.host, supportedTools: ["read"] };
  const needsBoth = configured.replace("tools: []", "tools: [read, bash]");
  await writeFile(f.userYaml, needsBoth);
  assert.deepEqual(await f.open(restricted), { state: "no_routes" });
  assert.deepEqual(f.state.acquired, []);

  await writeFile(
    f.userYaml,
    needsBoth.replace(
      "  models:\n",
      "    reader: { description: Read, instructions: Read only., tools: [read] }\n  models:\n",
    ),
  );
  const owner = await f.open(restricted);
  const call = toolCalls(owner, f.ctx);
  const spawnTool = owner.tools.find((tool) => tool.name === "agent_spawn");
  assert.deepEqual(spawnTool.parameters.properties.role.enum, ["reader"]);
  await assert.rejects(call("agent_spawn", spawn()), toolError("INVALID_ROLE"));
  assert.deepEqual(f.state.requests, []);
  assert.deepEqual(f.state.acquired, [f.parent.sessionId]);
  const result = await call("agent_spawn", { ...spawn(), role: "reader", wait: true });
  assert.equal(result.tasks[0].status, "completed");
  assert.deepEqual(f.state.requests[0].tools.toSorted(), ["ask_parent", "read", "tell_parent"]);
});

const invalidChildHost = { name: "OrchestrationError", code: "INVALID_CHILD_HOST" };

test("configured open rejects missing or ambiguous child bindings before reading them or acquiring a lease", async (t) => {
  const f = await fixture(t);
  const readBinding = t.mock.fn(() => assert.fail("Unexpected child binding getter"));
  const missing = { acquireLease: f.host.acquireLease };
  const inherited = {
    get openChild() {
      return readBinding();
    },
  };
  const ambiguous = Object.setPrototypeOf(
    {
      ...missing,
      get sdk() {
        return readBinding();
      },
    },
    inherited,
  );
  const explicitlyUndefined = Object.setPrototypeOf({ ...missing, sdk: undefined }, inherited);
  for (const host of [missing, ambiguous, explicitlyUndefined]) {
    await assert.rejects(f.open(host), invalidChildHost);
  }
  assert.equal(readBinding.mock.callCount(), 0);
  assert.deepEqual(f.state.acquired, []);
  assert.deepEqual(f.state.requests, []);
});

test("configured open rejects an invalid explicit SDK binding without taking a lease or preparing a child", async (t) => {
  const f = await fixture(t);
  const prepare = t.mock.fn(() => assert.fail("Unexpected child preparation"));
  const { modelRuntime } = f.sdkHost;
  const invalid = [
    [undefined, invalidChildHost],
    [null, invalidChildHost],
    ["invalid", invalidChildHost],
    [{ modelRuntime }, /Missing Pi child resource preparer/u],
    [{ modelRuntime, prepare: false }, /Missing Pi child resource preparer/u],
    [{ prepare }, /Missing host Pi model runtime/u],
    [{ prepare, modelRuntime: {} }, /Missing host Pi model runtime/u],
  ];
  for (const [sdk, error] of invalid) {
    await assert.rejects(f.open({ sdk, acquireLease: f.host.acquireLease }), error);
  }
  assert.equal(prepare.mock.callCount(), 0);
  assert.deepEqual(f.state.acquired, []);
  assert.deepEqual(f.state.requests, []);
});

test("the direct SDK host binds a real child lazily and disposes it before releasing the custom lease", async (t) => {
  // Stop inside the real SDK input runner, before any provider request.
  const input = t.mock.fn(() => ({ action: "handled" }));
  const f = await fixture(t, { input });
  const parentEvents = sdk.createEventBus();
  const onBound = t.mock.fn();
  parentEvents.on("pi-alehouse:hearth:child-bound:v1", onBound);
  parentEvents.on("pi-alehouse:hearth:child-disposed:v1", () => {
    f.state.lifecycle.push("child disposed");
  });
  const owner = await f.open({
    sdk: { ...f.sdkHost, parentEvents },
    acquireLease: f.host.acquireLease,
  });
  assert.deepEqual(f.state.acquired, [f.parent.sessionId]);
  assert.deepEqual(f.state.requests, []);
  const call = toolCalls(owner, f.ctx);
  await call("agent_spawn", spawn());
  assert.equal((await waitFor(call)).tasks[0].status, "failed");
  assert.equal(input.mock.callCount(), 1);
  assert.equal(f.state.requests.length, 1);
  assert.equal(onBound.mock.callCount(), 1);
  const [binding] = onBound.mock.calls[0].arguments;
  assert.equal(binding.parentSessionId, f.parent.sessionId);
  assert.notEqual(binding.sessionId, f.parent.sessionId);
  assert.deepEqual(await owner.shutdown(), { closed: true });
  assert.deepEqual(f.state.lifecycle, ["child disposed", "lease closed"]);
});

const ownerLocked = { code: "OWNER_LOCKED" };

test("default Owner reservations follow session IDs and only the current handle can release one", async (t) => {
  const f = await fixture(t);
  const first = await f.open(f.defaultHost);
  await assert.rejects(f.open(f.defaultHost), ownerLocked);
  const aliasManager = sdk.SessionManager.inMemory(f.ctx.cwd, { id: f.parent.sessionId });
  const alias = await f.makeParent(aliasManager);
  const aliasCtx = alias.extensionRunner.createContext();
  assert.equal(alias.sessionId, f.parent.sessionId);
  await assert.rejects(f.open({ ...f.defaultHost }, aliasCtx), ownerLocked);

  const independent = await f.makeParent(sdk.SessionManager.inMemory(f.ctx.cwd));
  const independentCtx = independent.extensionRunner.createContext();
  assert.notEqual(independent.sessionId, f.parent.sessionId);
  const other = await f.open(f.defaultHost, independentCtx);
  assert.deepEqual(await toolCalls(other, independentCtx)("agent_list", {}), { agents: [] });

  assert.deepEqual(await first.shutdown(), { closed: true });
  const replacement = await f.open(f.defaultHost, aliasCtx);
  await assert.rejects(toolCalls(first, f.ctx)("agent_list", {}), toolError("STALE_OWNER_CONTEXT"));
  assert.deepEqual(await first.shutdown(), { closed: true });
  await assert.rejects(f.open(f.defaultHost), ownerLocked);
  assert.deepEqual(await toolCalls(replacement, aliasCtx)("agent_list", {}), { agents: [] });
  assert.deepEqual(f.state.acquired, []);
});

test("pending custom acquisition reserves the same slot as default open; rejection frees it", async (t) => {
  const f = await fixture(t);
  const entered = Promise.withResolvers();
  const pending = Promise.withResolvers();
  const unavailable = new Error("Fixture acquisition refused before transfer");
  const acquireLease = t.mock.fn(() => {
    entered.resolve();
    return pending.promise;
  });
  const rival = t.mock.fn(f.host.acquireLease);
  const custom = { ...f.defaultHost, acquireLease };
  const competing = { ...f.defaultHost, acquireLease: rival };
  const opening = f.open(custom);
  const refused = assert.rejects(opening, (error) => error === unavailable);
  await Promise.race([entered.promise, refused]);
  try {
    assert.equal(acquireLease.mock.callCount(), 1);
    await assert.rejects(f.open(f.defaultHost), ownerLocked);
    await assert.rejects(f.open(competing), ownerLocked);
  } finally {
    pending.reject(unavailable);
    await refused;
  }
  const owner = await f.open(f.defaultHost);
  assert.equal(owner.state, "open");
  await assert.rejects(f.open(competing), ownerLocked);
  assert.equal(rival.mock.callCount(), 0);
  assert.deepEqual(f.state.lifecycle, []);
});

test("explicit acquisition returning null or undefined never substitutes the default lease", async (t) => {
  const f = await fixture(t);
  for (const invalid of [null, undefined]) {
    const acquireLease = t.mock.fn(() => invalid);
    await assert.rejects(f.open({ ...f.defaultHost, acquireLease }), {
      code: "INVALID_OWNER_LEASE",
    });
    assert.equal(acquireLease.mock.callCount(), 1);
    const owner = await f.open(f.defaultHost);
    assert.equal(owner.state, "open");
    assert.deepEqual(await owner.shutdown(), { closed: true });
  }
});

test("uncertain custom close retains the process reservation without retrying release", async (t) => {
  const f = await fixture(t);
  const uncertain = new Error("Fixture custom close was not confirmed");
  const close = t.mock.fn(() => {
    throw uncertain;
  });
  // Deliberately stuck on this fixture's unique ID; don't register a teardown retry.
  const owner = await openStewardSession(f.ctx, {
    ...f.defaultHost,
    acquireLease: (id) => ({ ...f.lease(id), close }),
  });
  assert.equal(owner.state, "open");
  await assert.rejects(owner.shutdown(), (error) => error === uncertain);
  assert.deepEqual(await owner.shutdown(), { closed: false });
  await assert.rejects(f.open(f.defaultHost), ownerLocked);
  await assert.rejects(f.open(), ownerLocked);
  assert.deepEqual(f.state.acquired, []);
  assert.equal(close.mock.callCount(), 1);
});

test("the default reservation outlives a shutdown timeout while a child disposes", async (t) => {
  const disposing = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, {
    beforeDispose() {
      disposing.resolve();
      return release.promise;
    },
  });
  const owner = await f.open(f.defaultHost);
  const call = toolCalls(owner, f.ctx);
  await call("agent_spawn", spawn());
  assert.equal((await waitFor(call)).tasks[0].status, "completed");
  try {
    const shortWait = owner.shutdown(0);
    await disposing.promise;
    assert.deepEqual(await shortWait, { closed: false });
    await assert.rejects(f.open(f.defaultHost), ownerLocked);
    await assert.rejects(f.open(), ownerLocked);
    assert.deepEqual(f.state.lifecycle, []);
  } finally {
    release.resolve();
  }
  assert.deepEqual(await owner.shutdown(), { closed: true });
  assert.deepEqual(f.state.lifecycle, ["child disposed"]);
  assert.deepEqual(f.state.acquired, []);
  assert.equal((await f.open(f.defaultHost)).state, "open");
});

test("an unavailable or mismatched lease opens no tools and closes only a transferred lease", async (t) => {
  let probeError;
  const f = await fixture(t, {
    assertHeld() {
      if (probeError) throw probeError;
    },
  });
  const unavailable = new Error("No fixture lease available");
  await assert.rejects(
    f.open({ ...f.host, acquireLease: () => Promise.reject(unavailable) }),
    (error) => error === unavailable,
  );
  assert.deepEqual(f.state.lifecycle, []);
  probeError = unavailable;
  await assert.rejects(f.open(), (error) => error === unavailable);
  assert.deepEqual(f.state.lifecycle, ["lease closed"]);
  probeError = undefined;
  await assert.rejects(f.open({ ...f.host, acquireLease: () => f.lease(randomUUID()) }), {
    code: "OWNER_CONTEXT_MISMATCH",
  });
  assert.deepEqual(f.state.lifecycle, ["lease closed", "lease closed"]);
  assert.deepEqual(f.state.requests, []);
});

test("open rechecks trust after awaiting the lease and closes the acquisition on mismatch", async (t) => {
  const f = await fixture(t);
  const acquired = Promise.withResolvers();
  const opening = f.open({ ...f.host, acquireLease: () => acquired.promise });
  const refused = assert.rejects(opening, { code: "STALE_OWNER_CONTEXT" });
  f.parentSettings.setProjectTrusted(true);
  acquired.resolve(f.lease());
  await refused;
  assert.deepEqual(f.state.lifecycle, ["lease closed"]);
  assert.deepEqual(f.state.requests, []);
});

test("retained parent tools reject observed trust drift even if the decision reverts", async (t) => {
  const f = await fixture(t);
  const owner = await f.open();
  const call = toolCalls(owner, f.ctx);
  assert.deepEqual(await call("agent_list", {}), { agents: [] });
  f.parentSettings.setProjectTrusted(true);
  await assert.rejects(call("agent_spawn", spawn()), toolError("STALE_OWNER_CONTEXT"));
  f.parentSettings.setProjectTrusted(false);
  await assert.rejects(call("agent_list", {}), toolError("STALE_OWNER_CONTEXT"));
  assert.deepEqual(f.state.requests, []);
  assert.deepEqual(await owner.shutdown(), { closed: true });
  assert.deepEqual(f.state.lifecycle, ["lease closed"]);
});

test("retained parent tools cannot use a replacement runner with the same session ID", async (t) => {
  const f = await fixture(t);
  const owner = await f.open();
  const call = toolCalls(owner, f.ctx);
  assert.deepEqual(await call("agent_list", {}), { agents: [] });
  f.teardown();
  const replacement = await f.makeParent();
  assert.equal(replacement.sessionId, f.parent.sessionId);
  await assert.rejects(
    call("agent_spawn", spawn(), replacement.extensionRunner.createContext()),
    toolError("STALE_OWNER_CONTEXT"),
  );
  assert.deepEqual(f.state.requests, []);
  assert.deepEqual(await owner.shutdown(), { closed: true });
});

test("the Owner keeps its YAML snapshot across Runs and holds its lease through delayed teardown", async (t) => {
  const disposing = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, {
    beforeDispose() {
      disposing.resolve();
      return release.promise;
    },
  });
  const owner = await f.open();
  const call = toolCalls(owner, f.ctx);
  const changed = configured
    .replace(instructions, "Changed instructions for another Owner.")
    .replace("tools: []", "tools: [read]")
    .replaceAll(`${provider}/child`, `${provider}/parent`)
    .replace("enabled: true", "enabled: false");
  await writeFile(f.userYaml, changed);
  try {
    await call("agent_spawn", spawn());
    assert.equal((await waitFor(call)).tasks[0].status, "completed");
    await call("agent_run", followUp);
    const second = await waitFor(call);
    assert.equal(second.tasks[0].task, 2);
    assert.equal(second.tasks[0].status, "completed");
    assert.equal(f.state.requests.length, 1, "Reuse the same admitted Agent");
    const [request] = f.state.requests;
    assert.equal(request.instructions, instructions);
    assert.deepEqual(request.tools, ["tell_parent", "ask_parent"]);
    assert.equal(request.model, "child");
    assert.equal(request.childSkills, false);
    assert.deepEqual(f.state.inputs, [spawn().prompt, followUp.prompt]);
    const shortWait = owner.shutdown(0);
    await disposing.promise;
    assert.deepEqual(await shortWait, { closed: false });
    assert.deepEqual(f.state.lifecycle, []);
    await assert.rejects(call("agent_list", {}), toolError("STALE_OWNER_CONTEXT"));
  } finally {
    release.resolve();
  }
  assert.deepEqual(await owner.shutdown(), { closed: true });
  assert.deepEqual(f.state.lifecycle, ["child disposed", "lease closed"]);
  assert.deepEqual(await f.open(), { state: "off" });
  assert.equal(await readFile(f.userYaml, "utf8"), changed);
});

test("Pi's model scope does not limit the models Agents route to", async (t) => {
  const f = await fixture(t);
  // Exclude the child model before open, not just before the first spawn.
  f.scope(f.parentModel);
  const owner = await f.open();
  const call = toolCalls(owner, f.ctx);
  await call("agent_spawn", spawn());
  assert.equal((await waitFor(call)).tasks[0].status, "completed");
  assert.deepEqual(
    f.state.requests.map(({ model }) => model),
    [f.childModel.id],
  );
  // A resident child runs again after the scope changes.
  f.scope(f.parentModel, f.childModel);
  f.scope(f.parentModel);
  await call("agent_run", followUp);
  const second = await waitFor(call);
  assert.equal(second.tasks[0].status, "completed");
  assert.equal(f.state.requests.length, 1);
  assert.deepEqual(await owner.shutdown(), { closed: true });
});

test("handoff refuses a virtual child with the admitted provider and model ID", async (t) => {
  const f = await fixture(t, { virtualChild: true });
  const owner = await f.open();
  const call = toolCalls(owner, f.ctx);
  await call("agent_spawn", spawn());
  assert.equal((await waitFor(call)).tasks[0].status, "failed");
  const [request] = f.state.requests;
  const childModel = f.state.child.model;
  assert.deepEqual([childModel.provider, childModel.id], [request.provider, request.model]);
  assert.equal(childModel.api, "pi-virtual");
  assert.deepEqual(f.state.inputs, []);
  assert.deepEqual(f.state.lifecycle, ["child disposed"]);
  assert.deepEqual(await owner.shutdown(), { closed: true });
  assert.deepEqual(f.state.lifecycle, ["child disposed", "lease closed"]);
});

for (const drift of ["child model", "child active tools"]) {
  test(`a resident child does not run again after ${drift} drifts`, async (t) => {
    const f = await fixture(t);
    const call = toolCalls(await f.open(), f.ctx);
    await call("agent_spawn", spawn());
    assert.equal((await waitFor(call)).tasks[0].status, "completed");
    if (drift === "child model") await f.state.child.setModel(f.parentModel);
    else f.state.child.setActiveToolsByName([]);
    await call("agent_run", followUp);
    const second = await waitFor(call);
    assert.equal(second.tasks[0].task, 2);
    assert.equal(second.tasks[0].status, "failed");
    assert.deepEqual(f.state.inputs, [spawn().prompt]);
    assert.equal(f.state.requests.length, 1, "Do not open a substitute child");
  });
}

test("losing the lease while an earlier input hook waits blocks the initial Run ticket", async (t) => {
  let held = true;
  const input = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, {
    assertHeld() {
      assert(held, "Fixture lease lost");
    },
    input() {
      input.resolve();
      return release.promise;
    },
  });
  const owner = await f.open();
  const call = toolCalls(owner, f.ctx);
  try {
    await call("agent_spawn", spawn());
    await input.promise;
    held = false;
  } finally {
    release.resolve();
  }
  const result = await waitFor(call);
  assert.ok(
    ["delegation_unavailable", "task_issue"].includes(result.reason),
    JSON.stringify(result),
  );
  held = true;
  await assert.rejects(call("agent_spawn", spawn("tern")), toolError("OWNER_INTERNAL_ERROR"));
  assert.equal(f.state.requests.length, 1);
  assert.deepEqual(await owner.shutdown(), { closed: true });
  assert.deepEqual(f.state.inputs, []);
  assert.deepEqual(f.state.lifecycle, ["child disposed", "lease closed"]);
});

test("a role never lists the communication tools every child gets", async (t) => {
  const f = await fixture(t);
  for (const tool of ["tell_parent", "ask_parent"]) {
    await assert.rejects(
      openHearthSession(
        f.ctx,
        { roles: { fixture: { description: "Fixture role", instructions, tools: [tool] } } },
        { openChild: f.host.openChild },
      ),
      (error) => {
        assert.equal(error.code, "INVALID_ROLE_DEFINITION");
        assert.deepEqual(error.details, { key: "fixture" });
        return true;
      },
      tool,
    );
  }
  assert.deepEqual(f.state.requests, [], "no child was prepared");
});

test("an admission reader refuses new work while disabled and keeps the Owner open", async (t) => {
  const f = await fixture(t);
  let admission = { enabled: false, revision: 0 };
  const session = await openHearthSession(
    f.ctx,
    {
      roles: { fixture: { description: "Fixture role", instructions, tools: [] } },
      router: { route: () => ({ provider, model: f.childModel.id, thinking: "off" }) },
      policy: { admission: () => admission },
    },
    { openChild: f.host.openChild },
  );
  const call = toolCalls(session, f.ctx);
  const spawn = () =>
    call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
  try {
    await assert.rejects(spawn(), toolError("DELEGATION_OFF"));
    assert.deepEqual(session.reader.listAgents(), []);
    assert.equal(f.state.requests.length, 0, "no child was prepared");
    admission = { enabled: true, revision: 1 };
    await spawn();
    assert.equal((await waitFor(call)).tasks[0].status, "completed");
  } finally {
    assert.deepEqual(await session.shutdown(1_000), { closed: true });
  }
});

test("stopping active work for a leave settles the Runs and keeps the Owner open", async (t) => {
  let running = Promise.withResolvers();
  const f = await fixture(t, { holdUntilAbort: () => running.resolve() });
  const session = await openHearthSession(
    f.ctx,
    {
      roles: { fixture: { description: "Fixture role", instructions, tools: [] } },
      router: { route: () => ({ provider, model: f.childModel.id, thinking: "off" }) },
    },
    { openChild: f.host.openChild },
  );
  const binding = readSessionBinding(session);
  const call = toolCalls(session, f.ctx);
  // Plain Hearth routing declares no reasoning_difficulty.
  const plain = (agent) => {
    const { reasoning_difficulty: _, ...args } = spawn(agent);
    return args;
  };
  try {
    assert.equal(await binding.stopActiveWork(1_000), true, "nothing to stop");
    await call("agent_spawn", plain("finch"));
    await running.promise;
    assert.equal(binding.hasActiveWork(), true);
    assert.equal(await binding.stopActiveWork(5_000), true);
    assert.equal(binding.hasActiveWork(), false);
    const [finch] = session.reader.listAgents();
    assert.deepEqual([finch.status, finch.stop_reason], ["stopped", "stop_requested"]);
    // The Owner stays open: it admits new work until session_shutdown closes it.
    running = Promise.withResolvers();
    await call("agent_spawn", plain("tern"));
    await running.promise;
    assert.equal(binding.hasActiveWork(), true);
  } finally {
    assert.deepEqual(await session.shutdown(5_000), { closed: true });
  }
});

test("a settled Run whose child cleanup is unconfirmed leaves cleanup unconfirmed", async (t) => {
  const f = await fixture(t);
  const session = await openHearthSession(
    f.ctx,
    {
      roles: { fixture: { description: "Fixture role", instructions, tools: [] } },
      router: { route: () => ({ provider, model: f.childModel.id, thinking: "off" }) },
    },
    {
      openChild: async () => {
        // A partial child the host could not confirm closed.
        throw Object.assign(new Error("Fixture child initialization failed"), {
          code: "CHILD_INITIALIZATION_FAILED",
        });
      },
    },
  );
  const binding = readSessionBinding(session);
  const call = toolCalls(session, f.ctx);
  assert.equal(binding.cleanupUnconfirmed(), false);
  await call("agent_spawn", {
    agent: "finch",
    role: "fixture",
    prompt: "Complete the fixture task.",
    label: "Fixture task",
  });
  assert.equal((await waitFor(call)).tasks[0].status, "failed");
  assert.equal(binding.hasActiveWork(), false, "the Run settled");
  assert.equal(await binding.stopActiveWork(1_000), true, "nothing is left to stop");
  assert.equal(binding.cleanupUnconfirmed(), true, "closing the child is still unconfirmed");
  const closing = await session.shutdown(1_000);
  assert.notEqual(closing.closed, true, "the Owner cannot confirm closure either");
});

test("a route cannot claim a name Hearth or the core owns", async (t) => {
  const f = await fixture(t);
  let fields;
  const session = await openHearthSession(
    f.ctx,
    {
      roles: { fixture: { description: "Fixture role", instructions, tools: [] } },
      router: {
        route: () => ({ provider, model: f.childModel.id, thinking: "off", fields }),
      },
    },
    { openChild: f.host.openChild },
  );
  const call = toolCalls(session, f.ctx);
  try {
    for (const key of ["role", "context_snapshot", "context_mode", "context_bytes"]) {
      fields = { [key]: "forged" };
      await assert.rejects(
        call("agent_spawn", {
          agent: "finch",
          role: "fixture",
          prompt: "Complete the fixture task.",
          label: "Fixture task",
        }),
        toolError("INVALID_AGENT_SPEC"),
        key,
      );
    }
    assert.deepEqual(session.reader.listAgents(), []);
    assert.equal(f.state.requests.length, 0);
  } finally {
    assert.deepEqual(await session.shutdown(1_000), { closed: true });
  }
});

test("onRunAdmitted wakes after submit and resume, not stop or refusal, and isolates observers", async (t) => {
  const started = Promise.withResolvers();
  const hooks = { holdUntilAbort: () => started.resolve() };
  const f = await fixture(t, hooks);
  const order = [];
  const session = await openHearthSession(
    f.ctx,
    {
      roles: { fixture: { description: "Fixture role", instructions, tools: [] } },
      router: { route: () => ({ provider, model: f.childModel.id, thinking: "off" }) },
      observeChild() {
        // Opening starts synchronously in the admission pump. Its next microtask
        // must see the wake queued earlier in the same transition.
        order.push("opening");
        queueMicrotask(() => order.push("after opening"));
      },
      onRunAdmitted() {
        const [view] = session.reader.listAgents();
        order.push(view.run_id);
        if (order.length === 2) throw new Error("display failed");
        return Promise.reject(new Error("late display failure"));
      },
    },
    { openChild: f.host.openChild },
  );
  const call = toolCalls(session, f.ctx);
  try {
    const { reasoning_difficulty: _, ...plain } = spawn();
    await call("agent_spawn", plain);
    await started.promise;
    const [first] = session.reader.listAgents();
    assert.deepEqual(order, ["opening", first.run_id, "after opening"]);
    await assert.rejects(call("agent_run", followUp), toolError("AGENT_BUSY"));
    // Admit steering, then stop before the deferred handoff can enter the SDK.
    const streaming = t.mock.getter(f.state.child, "isStreaming", () => true);
    session.steerRun(first.run_id, "Check the tests first.");
    streaming.mock.restore();
    session.stopRun(first.run_id);
    assert.equal((await waitFor(call)).tasks[0].status, "stopped");
    delete hooks.holdUntilAbort;
    await call("agent_run", followUp);
    const [second] = session.reader.listAgents();
    assert.notEqual(second.run_id, first.run_id);
    assert.equal((await waitFor(call)).tasks[0].status, "completed");
    assert.deepEqual(order, ["opening", first.run_id, "after opening", second.run_id]);
  } finally {
    assert.deepEqual(await session.shutdown(5_000), { closed: true });
  }
});

test("shutdown before the admission microtask suppresses the stale UI wake", async (t) => {
  const f = await fixture(t);
  const onRunAdmitted = t.mock.fn();
  let closing;
  const session = await openHearthSession(
    f.ctx,
    {
      roles: { fixture: { description: "Fixture role", instructions, tools: [] } },
      router: { route: () => ({ provider, model: f.childModel.id, thinking: "off" }) },
      onRunAdmitted,
      observeChild() {
        closing = session.shutdown();
      },
    },
    { openChild: f.host.openChild },
  );
  const { reasoning_difficulty: _, ...plain } = spawn();
  try {
    await assert.rejects(
      toolCalls(session, f.ctx)("agent_spawn", plain),
      toolError("STALE_OWNER_CONTEXT"),
    );
    assert.deepEqual(await closing, { closed: true });
    assert.equal(session.reader.listAgents().length, 1);
    assert.equal(onRunAdmitted.mock.callCount(), 0);
  } finally {
    await session.shutdown();
  }
});

test("an open Hearth session gives supervision a reader, user Stop and Steer, and child observers", async (t) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, {
    input() {
      entered.resolve();
      return release.promise;
    },
  });
  const seen = [];
  const events = [];
  const session = await openHearthSession(
    f.ctx,
    {
      roles: { fixture: { description: "Fixture role", instructions, tools: [] } },
      router: { route: () => ({ provider, model: f.childModel.id, thinking: "off" }) },
      observeChild(child) {
        seen.push(child);
        return {
          extension(pi) {
            pi.on("session_start", () => events.push("child started"));
          },
          beginRun: () => events.push("run began"),
          endRun: (kind) => events.push(`run ended: ${kind}`),
          release: () => events.push("released"),
        };
      },
    },
    { openChild: f.host.openChild },
  );
  const call = toolCalls(session, f.ctx);
  try {
    await call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
    await entered.promise;
    const [view] = session.reader.listAgents();
    assert.equal(view.name, "finch");
    assert.equal(view.status, "running");
    assert.deepEqual([view.spec.role, view.spec.model], ["fixture", f.childModel.id]);
    assert.deepEqual(seen, [
      {
        agentId: view.agent_id,
        name: "finch",
        role: "fixture",
        cwd: f.ctx.cwd,
        tools: ["tell_parent", "ask_parent"],
      },
    ]);
    assert.ok(Object.isFrozen(seen[0]) && Object.isFrozen(seen[0].tools));
    assert.deepEqual(events, ["child started", "run began"]);
    for (const internal of [
      "hasOutstandingCommunication",
      "hasActiveWork",
      "stopActiveWork",
      "cleanupUnconfirmed",
      "drainUsage",
      "returnUsage",
    ])
      assert.equal(internal in session, false, `${internal} stays off OpenHearthSession`);
    // Validation precedes the Owner, whose input gate still holds this Run.
    assert.throws(() => session.steerRun(view.run_id, "  "), { code: "INVALID_MESSAGE" });
    assert.throws(() => session.steerRun(view.run_id, "Check the tests first."), {
      code: "RUN_INPUT_CLOSED",
    });
    const stop = session.stopRun(view.run_id);
    assert.equal(stop.result, "stop_requested");
    assert.equal(stop.already_stopping, false);
    assert.equal(session.stopRun(view.run_id).already_stopping, true);
    release.resolve({ action: "handled" });
    assert.equal((await waitFor(call)).tasks[0].status, "stopped");
    assert.equal(session.reader.view(view.run_id).status, "stopped");
    assert.deepEqual(events, ["child started", "run began", "run ended: aborted"]);
  } finally {
    release.resolve({ action: "handled" });
    assert.deepEqual(await session.shutdown(1_000), { closed: true });
  }
  assert.equal(events.at(-1), "released", "confirmed disposal releases the observer");
  assert.equal(events.filter((event) => event === "released").length, 1);
  assert.deepEqual(f.state.inputs, []);
});

test("a child that fails to open releases its observer once, with no Run hooks", async (t) => {
  const f = await fixture(t);
  const events = [];
  const session = await openHearthSession(
    f.ctx,
    {
      roles: { fixture: { description: "Fixture role", instructions, tools: [] } },
      router: { route: () => ({ provider, model: f.childModel.id, thinking: "off" }) },
      observeChild: () => ({
        extension: () => events.push("installed"),
        beginRun: () => events.push("run began"),
        endRun: () => events.push("run ended"),
        release: () => events.push("released"),
      }),
    },
    {
      openChild: async () => {
        throw new Error("Fixture host refused the child");
      },
    },
  );
  const call = toolCalls(session, f.ctx);
  try {
    await call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
    assert.equal((await waitFor(call)).tasks[0].status, "failed");
    assert.deepEqual(events, ["released"]);
  } finally {
    assert.deepEqual(await session.shutdown(1_000), { closed: true });
  }
  assert.deepEqual(events, ["released"]);
});
