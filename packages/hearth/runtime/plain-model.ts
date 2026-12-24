import { getSupportedThinkingLevels, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRuntime, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { discardNativePromise } from "../core/discard-async-result.ts";

/** Model transport only. The caller pins the child session to this route and
 * its admitted thinking level; this runtime is not a parent session or a tool executor. */
export async function createPlainModelRuntime(
  registry: ExtensionContext["modelRegistry"],
  provider: string,
  modelId: string,
  assertParentCurrent: () => void,
): Promise<ModelRuntime> {
  function checkParent() {
    const result: unknown = assertParentCurrent();
    if (result === undefined) return;
    discardNativePromise(result);
    throw new Error("Plain child parent assertion must be synchronous");
  }

  function physicalModel() {
    const model = registry.find(provider, modelId);
    if (!model || model.provider !== provider || model.id !== modelId || model.api === "pi-virtual")
      throw new Error("Plain child physical model is unavailable");
    return model;
  }

  // Retain real model capabilities (including input limits and thinking level
  // maps), not a synthetic OpenAI-compatible model. Request headers and
  // endpoints (including URL credentials) stay on the parent's transport.
  checkParent();
  const selected = physicalModel();
  const bound = structuredClone({
    provider,
    id: modelId,
    name: selected.name,
    api: selected.api,
    baseUrl: "https://plain-child.invalid",
    type: selected.type,
    input: selected.input,
    inputLimits: selected.inputLimits,
    cost: selected.cost,
    reasoning: selected.reasoning,
    thinkingLevelMap: selected.thinkingLevelMap,
    promptCache: selected.promptCache,
    contextWindow: selected.contextWindow,
    maxTokens: selected.maxTokens,
    samplingParams: selected.samplingParams,
    samplingParamsByThinkingLevel: selected.samplingParamsByThinkingLevel,
    compat: selected.compat,
  });
  const runtime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null, // no models.json; Pi also selects its in-memory catalog store
    refreshOnCreate: false,
  });
  runtime.registerNativeProvider({
    id: provider,
    name: provider,
    getModels: () => [bound],
    auth: {
      apiKey: {
        name: "Parent Pi registry transport",
        async resolve({ signal }) {
          // Keyless on the child. Respect the parent's per-credential model
          // availability filter without requesting its API key or headers.
          const available = await registry.getAvailableOfType("chat", provider, { signal });
          const present = available.some(
            (m) => m.provider === provider && m.id === modelId && m.api === bound.api,
          );
          return present ? { auth: {} } : undefined;
        },
      },
    },
    stream() {
      throw new Error("Plain child requires provider-neutral model requests");
    },
    streamSimple(request, transcript, options) {
      const model = physicalModel();
      if (
        request.provider !== provider ||
        request.id !== modelId ||
        request.api !== bound.api ||
        model.api !== bound.api ||
        !getSupportedThinkingLevels(model).includes(options?.reasoning ?? "off")
      )
        throw new Error("Plain child model or thinking level changed");

      // ModelRuntime already prepared the child's options. Never let child
      // credentials, endpoint configuration or an alternate fetch override
      // the parent registry's request-time authentication and transport.
      const { apiKey: _key, headers: _h, env: _env, fetch: _fetch, ...generation } = options ?? {};
      // Child authentication above can yield. Reassert the original supervisor
      // binding and scope at handoff, not just when the child was opened.
      checkParent();
      return registry.streamSimple(model, transcript, generation);
    },
  });
  // The child's extensions share this runtime. Their provider and model
  // registrations never replace or remove the parent's route.
  for (const method of [
    "registerProvider",
    "registerNativeProvider",
    "unregisterProvider",
    "registerVirtualModel",
    "unregisterVirtualModel",
  ] as const)
    Object.defineProperty(runtime, method, { value: () => undefined });
  return runtime;
}
