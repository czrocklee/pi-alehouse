import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { controlledProvider } from "../../support/controlled-provider.mjs";

async function checkTransport() {
  const ai = await import("@earendil-works/pi-ai");
  const { ModelRuntime, ModelRegistry } = await import("@earendil-works/pi-coding-agent");
  const { createPlainModelRuntime } =
    await import("../../../packages/hearth/runtime/plain-model.ts");
  const parent = await ModelRuntime.create({
    modelsPath: null,
    credentials: new ai.InMemoryCredentialStore(),
    refreshOnCreate: false,
  });
  let handoffs = 0;
  let holdAvailability;
  class ObservedRegistry extends ModelRegistry {
    async getAvailableOfType(...args) {
      const models = await super.getAvailableOfType(...args);
      if (holdAvailability) await holdAvailability();
      return models;
    }
    streamSimple(...args) {
      handoffs++;
      return super.streamSimple(...args);
    }
  }
  const registry = new ObservedRegistry(parent);
  let current = true;
  const assertParentCurrent = () => {
    if (!current) throw new Error("Fixture parent binding retired");
  };
  const provider = "plain-script";
  const modelId = "worker";
  const script = controlledProvider(ai);
  const [template] = script.config.models;
  const details = {
    ...template,
    reasoning: true,
    thinkingLevelMap: { high: null, medium: "fixture-medium" },
    input: ["text", "image"],
    cost: { ...template.cost, output: 7 },
  };
  const endpoint = "https://fixture:unused@parent.invalid/script";
  registry.registerProvider(provider, {
    ...script.config,
    baseUrl: endpoint,
    models: [modelId, "other"].map((id) => ({ ...details, id })),
    headers: { "x-fixture": "parent" },
    streamSimple(model, transcript, options) {
      assert.equal(model.baseUrl, endpoint);
      assert.equal(options.apiKey, script.config.apiKey);
      assert.equal(options.headers["x-fixture"], "parent");
      assert.equal(options.env?.fixture, undefined);
      assert.equal(options.reasoning, "medium");
      assert.equal(options.maxTokens, 83);
      return script.config.streamSimple(model, transcript, options);
    },
  });
  const originalProvider = registry.getRegisteredProviderConfig(provider);
  registry.registerVirtualModel({
    provider: "virtual-fixture",
    id: "router",
    name: "Router",
    route: () => assert.fail("unexpected reroute"),
  });
  await assert.rejects(
    createPlainModelRuntime(registry, "virtual-fixture", "router", assertParentCurrent),
    /physical model/,
  );
  await assert.rejects(
    createPlainModelRuntime(registry, provider, "missing", assertParentCurrent),
    /physical model/,
  );

  // A rejected async assertion must neither mask the refusal nor escape the subprocess.
  await assert.rejects(
    createPlainModelRuntime(registry, provider, modelId, () =>
      Object.defineProperty(Promise.reject(new Error("async assertion")), "catch", {
        get: () => assert.fail("must not read a shadowed Promise method"),
      }),
    ),
    { message: "Plain child parent assertion must be synchronous" },
  );

  const child = await createPlainModelRuntime(registry, provider, modelId, assertParentCurrent);
  assert(child instanceof ModelRuntime && child !== parent);
  assert.deepEqual(await child.listCredentials(), []);
  const model = child.getModel(provider, modelId);
  assert.equal(model.baseUrl, "https://plain-child.invalid");
  assert(!Object.hasOwn(model, "headers"));
  const canonical = registry.find(provider, modelId);
  for (const [key, value] of Object.entries(canonical)) {
    if (key !== "headers" && key !== "baseUrl") assert.deepEqual(model[key], value);
  }
  assert.notEqual(model.thinkingLevelMap, canonical.thinkingLevelMap);
  assert.equal(child.getModel(provider, "other"), undefined);
  const ctx = {
    systemPrompt: "Only read",
    tools: [{ name: "read", description: "Fixture declaration", parameters: { type: "object" } }],
    messages: [{ role: "user", content: "Read the fixture", timestamp: 1 }],
  };
  script.respond(() => ({ text: "scripted response" }));
  const result = await child.completeSimple(model, ctx, {
    maxTokens: 83,
    reasoning: "medium",
    apiKey: "not-the-parent-key",
    headers: { "x-fixture": "child" },
    env: { fixture: "override" },
  });
  assert.equal(result.stopReason, "stop", result.errorMessage);
  assert.equal(result.model, modelId);
  assert.equal(result.provider, provider);
  assert.equal(result.api, script.config.api);
  assert.equal(result.usage.totalTokens, 2);
  assert.deepEqual(result.content, [{ type: "text", text: "scripted response" }]);
  const [request] = script.requests;
  assert.equal(request.context.systemPrompt, ctx.systemPrompt);
  assert.deepEqual(request.context.tools, ctx.tools);
  assert.deepEqual(request.context.messages.at(-1), ctx.messages[0]);
  for (const [selection, effort] of [
    [model, "high"],
    [registry.find(provider, "other"), "medium"],
  ]) {
    const refused = await child.completeSimple(selection, ctx, { reasoning: effort });
    assert.equal(refused.stopReason, "error");
    assert.match(refused.errorMessage, /model or thinking level changed/);
  }
  assert.equal(registry.getRegisteredProviderConfig(provider), originalProvider);
  assert(registry.find(provider, "other"));
  // Keep the provider, model and effort valid. Retire only the supervisor
  // while the child's asynchronous credential availability check is pending.
  const checkingAuth = Promise.withResolvers();
  const resumeAuth = Promise.withResolvers();
  holdAvailability = () => {
    checkingAuth.resolve();
    return resumeAuth.promise;
  };
  const pending = child.completeSimple(model, ctx, { reasoning: "medium", maxTokens: 83 });
  await checkingAuth.promise;
  current = false;
  resumeAuth.resolve();
  const retired = await pending;
  assert.equal(retired.stopReason, "error");
  assert.match(retired.errorMessage, /Fixture parent binding retired/);
  assert.equal(handoffs, 1, "No new request entered the parent registry");

  // Isolate loss of the provider from the stale supervisor tested above.
  current = true;
  holdAvailability = undefined;
  registry.unregisterProvider(provider);
  assert.equal(registry.find(provider, modelId), undefined);
  assert.equal((await child.completeSimple(model, ctx)).stopReason, "error");
  assert.equal(handoffs, 1, "a removed provider cannot receive a request");
  assert.equal(script.requests.length, 1);
}

if (process.argv[2] === "--scripted-transport") {
  await checkTransport();
} else {
  test("plain child delegates one physical model's transport to the real parent registry", async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "hearth-plain-model-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    execFileSync(process.execPath, [import.meta.filename, "--scripted-transport"], {
      cwd: dir,
      timeout: 30_000,
      env: {
        PATH: "",
        HOME: dir,
        TMPDIR: dir,
        PI_OFFLINE: "1",
        PI_CODING_AGENT_DIR: join(dir, "agent"),
        XDG_CONFIG_HOME: join(dir, "config"),
        XDG_CACHE_HOME: join(dir, "cache"),
        XDG_DATA_HOME: join(dir, "data"),
        XDG_STATE_HOME: join(dir, "state"),
        XDG_RUNTIME_DIR: join(dir, "run"),
      },
    });
  });
}
