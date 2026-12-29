// Scripted, in-process provider shared by checkout and packed consumers. No
// dependency on either checkout or installed Alehouse; callers supply host AI.
export function controlledProvider(ai) {
  const requests = [];
  let next = async () => ({ text: "fixture-result" });
  let waiting;
  const config = {
    baseUrl: "https://invalid.invalid/never-used",
    apiKey: "fixture-not-a-credential",
    api: "alehouse-fixture",
    models: [
      {
        id: "controlled",
        name: "P0 controlled IO",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: 128000,
        maxTokens: 4096,
      },
    ],
    streamSimple(model, context, options) {
      const stream = ai.createAssistantMessageEventStream();
      const request = {
        model,
        context: structuredClone({
          systemPrompt: ai.getCurrentSystemPrompt(context.messages),
          messages: context.messages,
          tools: ai
            .getCurrentTools(context.messages)
            .map(({ name, description, parameters }) => ({ name, description, parameters })),
        }),
        signal: options?.signal,
        maxTokens: options?.maxTokens,
      };
      requests.push(request);
      const respond = next;
      waiting?.(request);
      waiting = undefined;
      void (async () => {
        const output = {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 1,
            output: 1,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 2,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: "pending",
          timestamp: Date.now(),
        };
        stream.push({ type: "start", partial: output });
        try {
          const response = await respond(request);
          if (response.usage !== undefined) output.usage = response.usage;
          if (response.responseModel !== undefined) output.responseModel = response.responseModel;
          output.content = response.tools
            ? [
                ...(response.text === undefined ? [] : [{ type: "text", text: response.text }]),
                ...response.tools,
              ]
            : [{ type: "text", text: response.text ?? "fixture-result" }];
          output.stopReason = response.reason ?? (response.tools ? "toolUse" : "stop");
          output.errorMessage = response.error;
          if (output.stopReason === "error" || output.stopReason === "aborted") {
            stream.push({ type: "error", reason: output.stopReason, error: output });
          } else {
            stream.push({ type: "done", reason: output.stopReason, message: output });
          }
        } catch (error) {
          output.stopReason = options?.signal?.aborted ? "aborted" : "error";
          output.errorMessage = String(error);
          stream.push({ type: "error", reason: output.stopReason, error: output });
        } finally {
          stream.end();
        }
      })();
      return stream;
    },
  };
  return {
    config,
    requests,
    respond: (fn) => {
      next = fn;
    },
    requested: () =>
      new Promise((resolve) => {
        waiting = resolve;
      }),
  };
}
