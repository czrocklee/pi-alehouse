import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

// Use the real SDK with isolated state and an in-process provider only.
const root = await mkdtemp(join(tmpdir(), "alehouse-child-opener-"));
Object.assign(process.env, {
  HOME: root,
  XDG_CONFIG_HOME: join(root, "config"),
  XDG_CACHE_HOME: join(root, "cache"),
  XDG_DATA_HOME: join(root, "data"),
  XDG_STATE_HOME: join(root, "state"),
  PI_CODING_AGENT_DIR: root,
  PI_OFFLINE: "1",
});
test.after(() => rm(root, { recursive: true, force: true }));
const sdk = await import("@earendil-works/pi-coding-agent");
const ai = await import("@earendil-works/pi-ai");
const jiti = createJiti(import.meta.url, { fsCache: false });
const { openAgentSessionPort } = await jiti.import(
  "../../../packages/hearth/runtime/child-opener.ts",
);
const { SessionInitializationError } = await jiti.import("../../../packages/hearth/core/ports.ts");

const spec = {
  parentSessionId: "fixture-parent",
  agentId: "fixture-agent",
  name: "Fixture",
  role: "fixture",
  instructions: "Use the special instructions for the child fixture.",
  cwd: root,
  projectTrusted: false,
  provider: "child-fixture",
  model: "fixture-model",
  thinking: "off",
  tools: [],
  childSkills: false,
};
const clean = { shutdownExited: true, errors: [] };
const noop = () => undefined;
const callbacks = {
  inputEntered: noop,
  output: noop,
  outputDelta: noop,
  turnStart: noop,
  turnEnd: noop,
  question: () => assert.fail("unexpected question"),
  update: () => assert.fail("unexpected update"),
};

async function fixture(t, options = {}) {
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("fixture network access"));
  const runtime = await sdk.ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(),
    modelsPath: null,
    modelsStore: new ai.InMemoryModelsStore(),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const state = { disposals: 0, requests: [], protection: [], session: undefined };
  runtime.registerProvider(spec.provider, {
    api: spec.provider,
    apiKey: "fixture-not-a-credential",
    baseUrl: "https://invalid.invalid",
    models: [{ id: spec.model, reasoning: options.reasoning ?? false }],
    streamSimple(model, context) {
      state.requests.push(context);
      const first = state.requests.length === 1;
      const stream = ai.createAssistantMessageEventStream();
      const message = {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: first
          ? [
              {
                type: "toolCall",
                id: "call-1",
                name: "tell_parent",
                arguments: { message: "fact" },
              },
            ]
          : [{ type: "text", text: "done" }],
        stopReason: first ? "toolUse" : "stop",
        usage: {
          input: 1,
          output: 1,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 2,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        timestamp: Date.now(),
      };
      stream.push({ type: "start", partial: { ...message, content: [] } });
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
      return stream;
    },
  });
  const actualSessions = [];
  t.after(() => {
    for (const session of actualSessions) session.dispose();
    assert.equal(network.mock.callCount(), 0);
  });
  const open = async (request) => {
    const create = async (manager, gate, bind) => {
      const settings = sdk.SettingsManager.inMemory(
        { compaction: { enabled: false }, cacheWarming: "off" },
        { projectTrusted: request.projectTrusted },
      );
      const protection = (pi) => {
        if (options.input) pi.on("input", options.input);
        pi.on("tool_call", (event, ctx) => {
          state.protection.push([event.toolName, ctx.sessionManager.getSessionId()]);
          options.beforeTool?.(state.session);
        });
      };
      const loader = new sdk.DefaultResourceLoader({
        cwd: request.cwd,
        agentDir: root,
        settingsManager: settings,
        noExtensions: true,
        noSkills: true,
        noThemes: true,
        noContextFiles: true,
        noPromptTemplates: true,
        appendSystemPromptOverride: () => (options.omitInstructions ? [] : [request.instructions]),
        extensionFactories: [protection, ...(gate ? [request.runGate] : [])],
      });
      await loader.reload();
      const { session, extensionsResult } = await sdk.createAgentSession({
        cwd: request.cwd,
        agentDir: root,
        settingsManager: settings,
        sessionManager: manager,
        resourceLoader: loader,
        modelRuntime: runtime,
        model: runtime.getModel(request.provider, request.model),
        tools: [...request.tools],
        thinkingLevel: request.thinking,
        customTools: [...request.communicationTools],
      });
      actualSessions.push(session);
      assert.deepEqual(extensionsResult.errors, []);
      const errors = [];
      if (bind) await session.bindExtensions({ onError: (error) => errors.push(error.error) });
      assert.deepEqual(errors, []);
      return session;
    };
    const manager = sdk.SessionManager.inMemory(request.cwd);
    if (options.wrongRunner) await create(manager, true, true);
    const session = await create(manager, !options.wrongRunner, !options.noStart);
    state.session = session;
    return {
      session,
      assertCurrent: options.assertCurrent ?? noop,
      async dispose() {
        state.disposals++;
        assert.equal(session.isIdle, true);
        await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        actualSessions.splice(actualSessions.indexOf(session), 1);
        session.dispose();
        return options.report ?? clean;
      },
    };
  };
  return { state, open };
}

test("actual child runs through its gate and protection under its own ID; host disposal runs once", async (t) => {
  const { open, state } = await fixture(t);
  const port = await openAgentSessionPort(spec, open, noop);
  assert.equal(port.session_id, state.session.sessionId);
  assert.notEqual(port.session_id, spec.parentSessionId);
  assert.equal(
    (await state.session.extensionRunner.emitInput("unsolicited", undefined, "extension")).action,
    "handled",
  );
  const updates = [];
  const running = port.run(
    "task prompt",
    { ...callbacks, update: (text) => updates.push(text) },
    { task: 3 },
  );
  await assert.rejects(port.dispose(), /EXECUTION_NOT_EXITED/);
  assert.equal(state.disposals, 0);
  const facts = await running;
  assert.equal(facts.kind, "success");
  assert.equal(facts.output.text, "done");
  assert.deepEqual(updates, ["fact"]);
  assert.deepEqual(state.protection, [["tell_parent", port.session_id]]);
  const transcript = state.requests[0].messages;
  assert(
    JSON.stringify(transcript.filter((message) => message.role === "system")).includes(
      spec.instructions,
    ),
  );
  assert(JSON.stringify(transcript).includes("task prompt"));
  assert(!JSON.stringify(transcript).includes("alehouse-input:"));
  assert.deepEqual(await Promise.all([port.dispose(), port.dispose()]), [clean, clean]);
  assert.equal(state.disposals, 1);
  await assert.rejects(port.run("after disposal", callbacks, { task: 4 }), /SESSION_DISPOSING/);
});

test("host currentness is checked again at the input hook, before any provider work", async (t) => {
  let current = true;
  const { open, state } = await fixture(t, {
    input: () => {
      current = false;
    },
    assertCurrent: () => (current ? undefined : false),
  });
  const port = await openAgentSessionPort(spec, open, noop);
  await assert.rejects(port.run("stale", callbacks, { task: 1 }), /readiness_failed/);
  assert.equal(state.requests.length, 0);
  assert.deepEqual(await port.dispose(), clean);
});

for (const [field, override] of [
  ["thinking level", () => ({ thinkingLevel: "high" })],
  ["model", ({ model }) => ({ model: { ...model, id: "other" } })],
]) {
  test(`a projected request cannot override the admitted ${field} between turns`, async (t) => {
    const { open, state } = await fixture(t, { reasoning: true });
    const port = await openAgentSessionPort(
      { ...spec, thinking: "low" },
      async (request) => {
        const child = await open(request);
        const { agent } = child.session;
        const prepare = agent.prepareRequest;
        agent.prepareRequest = async (...args) => {
          const projection = await prepare(...args);
          return state.requests.length ? { ...projection, ...override(projection) } : projection;
        };
        return child;
      },
      noop,
    );
    try {
      await assert.rejects(
        port.run("two turns", { ...callbacks, update: noop }, { task: 1 }),
        (error) => {
          assert.equal(error.code, "SESSION_UNAVAILABLE");
          assert.match(error.message, new RegExp(`Child ${field} changed`));
          assert.equal(error.usage.total.input, 1, "the first request still counts");
          return true;
        },
      );
      assert.equal(state.session.thinkingLevel, "low");
      assert.equal(state.session.model.id, spec.model);
      assert.equal(state.requests.length, 1, "only the first request reached the provider");
    } finally {
      assert.deepEqual(await port.dispose(), clean);
    }
  });
}

test("SDK tool selection drift refuses both reuse and an already started tool call", async (t) => {
  await t.test("before a Run", async (sub) => {
    const { open, state } = await fixture(sub);
    const port = await openAgentSessionPort(spec, open, noop);
    state.session.setActiveToolsByName([]);
    await assert.rejects(port.run("stale tools", callbacks, { task: 1 }), /active tools changed/);
    assert.equal(state.requests.length, 0);
    await port.dispose();
  });
  await t.test("inside the host tool hook", async (sub) => {
    const { open, state } = await fixture(sub, {
      beforeTool: (session) => session.setActiveToolsByName([]),
    });
    const port = await openAgentSessionPort(spec, open, noop);
    let updates = 0;
    await assert.rejects(
      port.run("stale tools", { ...callbacks, update: () => ++updates }, { task: 1 }),
      /active tools changed/,
    );
    assert.deepEqual(state.protection, [["tell_parent", port.session_id]]);
    assert.equal(updates, 0);
    await port.dispose();
  });
});

test("refuses unstarted and wrong-runner gates, or missing instructions, after host cleanup", async (t) => {
  for (const [options, message] of [
    [{ noStart: true }, /Run gate did not start/],
    [{ wrongRunner: true }, /Run gate did not start/],
    [{ omitInstructions: true }, /role instructions missing/],
  ]) {
    await t.test(String(message), async (sub) => {
      const { open, state } = await fixture(sub, options);
      const release = sub.mock.fn();
      await assert.rejects(openAgentSessionPort(spec, open, noop, { release }), message);
      assert.equal(release.mock.callCount(), 1);
      assert.equal(state.disposals, 1);
      assert.equal(state.requests.length, 0);
    });
  }
});

test("rejects async assertions and preserves both causes of an uncertain handoff", async (t) => {
  let adopted = false;
  await assert.rejects(
    openAgentSessionPort(
      spec,
      () => assert.fail("opened with stale parent"),
      () => ({
        then() {
          adopted = true;
        },
      }),
    ),
    /parent assertion.*synchronous undefined/,
  );
  assert.equal(adopted, false);
  const { open, state } = await fixture(t, {
    assertCurrent: async () => {
      throw new Error("async assertion must not be awaited");
    },
    report: { shutdownExited: false, errors: ["host cleanup uncertain"] },
  });
  const release = t.mock.fn();
  await assert.rejects(openAgentSessionPort(spec, open, noop, { release }), (error) => {
    assert(error instanceof SessionInitializationError);
    assert.match(error.errors[0].message, /child assertion.*synchronous undefined/);
    assert.match(error.errors[1].message, /host cleanup uncertain/);
    return true;
  });
  assert.equal(state.disposals, 1);
  assert.equal(release.mock.callCount(), 1, "a failed handoff ends observation, not ownership");
  const original = new SessionInitializationError(
    new Error("open failed"),
    new Error("host exit unknown"),
  );
  await assert.rejects(
    openAgentSessionPort(
      spec,
      async () => {
        throw original;
      },
      noop,
    ),
    (error) => error === original,
  );
});

test("a child observer sees events, input origins and live renderers until confirmed disposal", async (t) => {
  const { open } = await fixture(t);
  const order = [];
  const origins = [];
  let lookup;
  const receivers = [];
  const observer = {
    extension(pi) {
      receivers.push(this);
      pi.on("tool_execution_start", (event) => order.push(`observer:${event.toolName}`));
    },
    recordInput(message, origin) {
      receivers.push(this);
      origins.push([message.role, origin]);
    },
    bindToolRenderers(next) {
      receivers.push(this);
      lookup = next;
      return () => order.push("unbind");
    },
    beginRun() {
      receivers.push(this);
      order.push("begin");
    },
    endRun(kind) {
      receivers.push(this);
      order.push(`end:${kind}`);
    },
    release() {
      receivers.push(this);
      order.push("release");
    },
  };
  const port = await openAgentSessionPort(spec, open, noop, observer);
  assert.equal(typeof lookup, "function");
  assert.equal(lookup("agent_spawn"), undefined, "parent tool names never resolve");
  const running = port.run("task prompt", { ...callbacks, update: noop }, { task: 1 });
  await assert.rejects(port.dispose(), /EXECUTION_NOT_EXITED/);
  assert(
    !order.includes("unbind") && !order.includes("release"),
    "a refused disposal keeps the live view",
  );
  assert.equal((await running).kind, "success");
  const ran = ["begin", "observer:tell_parent", "end:success"];
  assert.deepEqual(order, ran);
  assert.deepEqual(origins[0], ["user", "parent"]);
  assert.deepEqual(await Promise.all([port.dispose(), port.dispose()]), [clean, clean]);
  assert.deepEqual(order, [...ran, "unbind", "release"]);
  assert.ok(receivers.length >= 6 && receivers.every((receiver) => receiver === observer));
});

for (const [name, report] of [
  [
    "exit not confirmed",
    { shutdownExited: false, errors: ["Child SDK user Bash exit not confirmed"] },
  ],
  ["cleanup failed", { shutdownExited: true, errors: ["host cleanup failed"] }],
])
  test(`unconfirmed disposal keeps the child observer: ${name}`, async (t) => {
    const { open } = await fixture(t, { report });
    const order = [];
    const port = await openAgentSessionPort(spec, open, noop, {
      bindToolRenderers: () => () => order.push("unbind"),
      release: () => order.push("release"),
    });
    assert.equal(
      (await port.run("task prompt", { ...callbacks, update: noop }, { task: 1 })).kind,
      "success",
    );
    assert.deepEqual(await port.dispose(), report);
    assert.deepEqual(await port.dispose(), report, "disposal is not retried");
    assert.deepEqual(order, [], "an Agent whose cleanup is uncertain keeps its live view");
  });

test("async observer rejection never escapes a child input or renderer binding", async (t) => {
  const { open } = await fixture(t);
  const seen = [];
  const port = await openAgentSessionPort(spec, open, noop, {
    async recordInput(_message, origin) {
      seen.push(origin);
      throw new Error("input observer rejected");
    },
    async bindToolRenderers() {
      seen.push("bind");
      throw new Error("binding rejected");
    },
    beginRun(task) {
      seen.push(task);
    },
  });
  const facts = await port.run("task prompt", { ...callbacks, update: noop }, { task: 3 });
  assert.equal(facts.kind, "success");
  assert.deepEqual(seen.slice(0, 3), ["bind", 3, "parent"]);
  assert.deepEqual(await port.dispose(), clean);
});

test("a throwing child observer loses its view without blocking the child", async (t) => {
  const { open } = await fixture(t);
  const fail = () => {
    throw new Error("observer failure");
  };
  const observer = {
    extension: t.mock.fn(fail),
    recordInput: t.mock.fn(fail),
    bindToolRenderers: t.mock.fn(fail),
  };
  const port = await openAgentSessionPort(spec, open, noop, observer);
  const facts = await port.run("task prompt", { ...callbacks, update: noop }, { task: 1 });
  assert.equal(facts.kind, "success");
  assert.deepEqual(await port.dispose(), clean);
  for (const [name, hook] of Object.entries(observer)) assert.ok(hook.mock.callCount(), name);
});
