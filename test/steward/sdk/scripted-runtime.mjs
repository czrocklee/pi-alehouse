import * as ai from "@earendil-works/pi-ai";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

// The script controls each partial message, including when a retry sees a delta.
export async function scriptedRuntime(api, name, respond) {
  const runtime = await ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(),
    modelsPath: null,
    modelsStore: new ai.InMemoryModelsStore(),
    refreshOnCreate: false,
  });
  let attempts = 0;
  runtime.registerProvider(api, {
    api,
    apiKey: "synthetic-not-a-credential",
    baseUrl: "https://invalid.invalid",
    models: [
      {
        id: "controlled",
        name,
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 32000,
        maxTokens: 1024,
      },
    ],
    streamSimple(model, context) {
      const attempt = ++attempts;
      const stream = ai.createAssistantMessageEventStream();
      const message = {
        role: "assistant",
        api: model.api,
        provider: model.provider,
        model: model.id,
        content: [],
        stopReason: "pending",
        usage: {
          input: 1,
          output: 2,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 3,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 1 },
        },
        timestamp: Date.now(),
      };
      void (async () => {
        stream.push({ type: "start", partial: message });
        try {
          await respond({ attempt, stream, message, context });
          if (message.stopReason === "pending") message.stopReason = "stop";
        } catch (error) {
          message.stopReason = "error";
          message.errorMessage = String(error);
        }
        if (message.stopReason === "error")
          stream.push({ type: "error", reason: "error", error: message });
        else stream.push({ type: "done", reason: message.stopReason, message });
        stream.end();
      })();
      return stream;
    },
  });
  return runtime;
}

export function textDelta(stream, message, text, index = 0) {
  message.content[index] = { type: "text", text };
  stream.push({ type: "text_start", contentIndex: index, partial: message });
  stream.push({ type: "text_delta", contentIndex: index, delta: text, partial: message });
}
