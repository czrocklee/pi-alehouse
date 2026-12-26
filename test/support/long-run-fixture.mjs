import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as sdk from "@earendil-works/pi-coding-agent";
import * as ai from "@earendil-works/pi-ai";
import { disposeChildSession } from "./child-disposal.mjs";
import { OwnerController } from "../../dist/packages/hearth/core/owner-controller.js";
import { hearthView } from "./memory-lease.mjs";
import {
  ChildRunGate,
  PiAgentSessionAdapter,
} from "../../dist/packages/hearth/runtime/agent-session.js";

export const usage = (cost) => ({
  input: 10,
  output: 10,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 20,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: cost },
});
export async function longRunFixture(
  t,
  respond,
  {
    window = 8192,
    provider = "alehouse-long-run",
    modelId = "controlled",
    retry = false,
    controllerOptions = {},
    beforeCreateSession,
    extensions = [],
    tools = ["blob"],
    toolExecute,
  } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "alehouse-long-run-"));
  const requests = [],
    events = [],
    gate = new ChildRunGate();
  const runtime = await sdk.ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(),
    modelsPath: null,
    modelsStorePath: join(root, "models.json"),
  });
  runtime.registerProvider(provider, {
    api: "alehouse-long-run",
    apiKey: "synthetic-not-a-credential",
    baseUrl: "https://invalid.invalid",
    models: [
      {
        id: modelId,
        name: "Controlled long run",
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: window,
        maxTokens: 1024,
      },
    ],
    streamSimple(model, context, options) {
      const stream = ai.createAssistantMessageEventStream();
      const summary = ai
        .getCurrentSystemPrompt(context.messages)
        .startsWith("You are a context summarization assistant.");
      const request = {
        summary,
        context: structuredClone(context),
        signal: options?.signal,
        index: requests.filter((r) => r.summary === summary).length + 1,
      };
      requests.push(request);
      void (async () => {
        const message = {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [],
          stopReason: "pending",
          usage: usage(summary ? 0.5 : 1),
          timestamp: Date.now(),
        };
        stream.push({ type: "start", partial: message });
        try {
          const result = await respond(request);
          if (result.deltas) {
            const part = { type: "text", text: "" };
            message.content = [part];
            stream.push({ type: "text_start", contentIndex: 0, partial: message });
            for (const delta of result.deltas) {
              part.text += delta;
              stream.push({ type: "text_delta", contentIndex: 0, delta, partial: message });
            }
            stream.push({
              type: "text_end",
              contentIndex: 0,
              content: part.text,
              partial: message,
            });
          }
          message.content = result.tools ?? [{ type: "text", text: result.text ?? "SUMMARY" }];
          message.stopReason = result.reason ?? (result.tools ? "toolUse" : "stop");
          message.errorMessage = result.error;
          if (result.usage) message.usage = result.usage;
        } catch (error) {
          message.stopReason = request.signal?.aborted ? "aborted" : "error";
          message.errorMessage = String(error);
        }
        if (["error", "aborted"].includes(message.stopReason))
          stream.push({ type: "error", reason: message.stopReason, error: message });
        else stream.push({ type: "done", reason: message.stopReason, message });
        stream.end();
      })();
      return stream;
    },
  });
  const settings = sdk.SettingsManager.inMemory({
    compaction: { enabled: true, reserveTokens: 1024, keepRecentTokens: 512 },
    retry: {
      enabled: retry,
      maxRetries: 1,
      baseDelayMs: 1,
      maxAgentDelayMs: 1,
      provider: { maxRetries: 0 },
    },
  });
  const parent = sdk.SessionManager.create(root, root),
    manager = sdk.SessionManager.create(root, root);
  parent.appendMessage({ role: "user", content: "fixture parent", timestamp: Date.now() });
  parent.appendMessage({
    role: "assistant",
    api: "alehouse-long-run",
    provider: "alehouse-long-run",
    model: "controlled",
    content: [{ type: "text", text: "parent" }],
    stopReason: "stop",
    usage: usage(0),
    timestamp: Date.now(),
  });
  const loader = new sdk.DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager: settings,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }),
    systemPromptOverride: () => "Only execute the fixture task.",
    extensionFactories: [...extensions, gate.extension],
  });
  await loader.reload();
  const { session } = await sdk.createAgentSession({
    cwd: root,
    agentDir: root,
    resourceLoader: loader,
    settingsManager: settings,
    sessionManager: manager,
    modelRuntime: runtime,
    model: runtime.getModel(provider, modelId),
    tools,
    customTools: [
      {
        name: "blob",
        description: "Return deterministic fixture text",
        parameters: { type: "object", properties: {} },
        execute:
          toolExecute ?? (async () => ({ content: [{ type: "text", text: "z".repeat(40000) }] })),
      },
    ],
  });
  await session.bindExtensions({});
  session.subscribe((event) => events.push(event));
  // Tests install spies before admission on this single SDK port.
  const parentBus = { emit() {} };
  const port = new PiAgentSessionAdapter({
    session,
    dispose: () => disposeChildSession(session, parentBus),
    gate,
    readiness() {},
  });
  const controller = await OwnerController.open({
    describeSpec: hearthView,
    owner: {
      owner_id: parent.getSessionId(),
      generation: randomUUID(),
      assertHeld() {},
      close() {},
    },
    createSession: async () => {
      await beforeCreateSession?.();
      return port;
    },
    ...controllerOptions,
  });
  t.after(async () => {
    const stopped = await controller.shutdown(2000);
    assert.equal(stopped.closed, true, "fixture must confirm shutdown");
    await rm(root, { recursive: true, force: true });
  });
  const task = (prompt = "Call blob, then finish.") => ({
    prompt,
    description: "controlled long task",
    spec: {
      provider,
      model: modelId,
      thinking: "off",
      role: "long-run-fixture",
      difficulty: 3,
      cwd: root,
    },
  });
  const submit = (request = task()) => controller.submit(randomUUID(), request);
  const end = async (run) => {
    const waited = await controller.waitForRuns([run.run_id], { mode: "all", timeout_ms: 3000 });
    assert.equal(waited, "ready");
    return controller.view(run.run_id);
  };
  return {
    parent,
    session,
    manager,
    controller,
    port,
    gate,
    requests,
    events,
    submit,
    end,
    task,
  };
}
export const blob = {
  tools: [{ type: "toolCall", id: "large-output", name: "blob", arguments: {} }],
};
