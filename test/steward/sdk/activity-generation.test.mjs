// Pinned development SDK + scripted stream only: no live model, user config,
// credentials, network, terminal acceptance or installed-runtime claims.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolateHome } from "../unit/isolated-home.mjs";

await isolateHome("alehouse-activity-");
process.env.PI_OFFLINE = "1";
const { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } =
  await import("@earendil-works/pi-coding-agent");
const { createAssistantMessageEventStream, InMemoryCredentialStore, InMemoryModelsStore } =
  await import("@earendil-works/pi-ai");
const { ChildActivity } =
  await import("../../../dist/packages/steward/runtime/activity-observer.js");
const { longRunFixture } = await import("../../support/long-run-fixture.mjs");
const { renderActivity } = await import("../../../dist/packages/steward/ui/format.js");

const theme = { fg: (_color, text) => text, bold: (text) => text };

test("parallel SDK calls that share a provider ID each count as a tool use", async (t) => {
  const activity = new ChildActivity("/work");
  activity.begin(1);
  const tools = Array.from({ length: 2 }, () => ({
    type: "toolCall",
    id: "same",
    name: "blob",
    arguments: {},
  }));
  let executed = 0;
  const f = await longRunFixture(t, ({ index }) => (index === 1 ? { tools } : { text: "done" }), {
    extensions: [activity.extension],
    toolExecute: async () => {
      executed++;
      return { content: [{ type: "text", text: "ok" }] };
    },
  });
  assert.equal((await f.end(await f.submit())).status, "completed");
  assert.equal(executed, 2);
  assert.equal(activity.snapshot().tool_uses, executed);
});

const nextTick = () => new Promise((resolve) => setImmediate(resolve));
test(
  "SDK preserves child payloads and Run badges across dispatches while retiring response previews",
  { timeout: 10000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "alehouse-activity-generation-"));
    let childSession;
    t.after(async () => {
      try {
        childSession?.dispose();
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    });
    const network = t.mock.method(globalThis, "fetch", () => {
      assert.fail("scripted preview test attempted network IO");
    });
    const activity = new ChildActivity(root);
    const observed = [],
      errors = [],
      attachments = [],
      replacements = [],
      sent = [];
    let mode = "fast";
    const runtime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new InMemoryModelsStore(),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    runtime.registerProvider("activity-fixture", {
      api: "activity-fixture",
      apiKey: "synthetic-not-a-credential",
      baseUrl: "https://invalid.invalid",
      models: [
        {
          id: "controlled",
          name: "Controlled preview",
          reasoning: true,
          input: ["text"],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          contextWindow: 32000,
          maxTokens: 1024,
        },
      ],
      streamSimple(model, _context, options) {
        const stream = createAssistantMessageEventStream();
        const message = {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [],
          stopReason: "pending",
          timestamp: Date.now(),
          usage: {
            input: 1,
            output: 2,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 3,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        const script = async () => {
          const payload = await options.onPayload({ input: "fixture" }, model);
          sent.push({ payload, badges: activity.snapshot().badges });
          stream.push({ type: "start", partial: message });
          const thinking = { type: "thinking", thinking: "" };
          message.content.push(thinking);
          stream.push({ type: "thinking_start", contentIndex: 0, partial: message });
          await nextTick();
          for (const delta of ["## **Inspecting", " lifecycle**", "\nNext thought"]) {
            thinking.thinking += delta;
            stream.push({ type: "thinking_delta", contentIndex: 0, delta, partial: message });
            await nextTick();
          }
          stream.push({
            type: "thinking_end",
            contentIndex: 0,
            content: thinking.thinking,
            partial: message,
          });
          const text = { type: "text", text: "" };
          message.content.push(text);
          stream.push({ type: "text_start", contentIndex: 1, partial: message });
          await nextTick();
          for (const delta of ["running npm test", "\nFinal answer"]) {
            text.text += delta;
            stream.push({ type: "text_delta", contentIndex: 1, delta, partial: message });
            await nextTick();
          }
          stream.push({ type: "text_end", contentIndex: 1, content: text.text, partial: message });
          message.stopReason = "stop";
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
        };
        script().catch((error) => {
          message.stopReason = "error";
          message.errorMessage = String(error);
          stream.push({ type: "error", reason: "error", error: message });
          stream.end();
        });
        return stream;
      },
    });
    const settings = SettingsManager.inMemory({
      cacheWarming: "off",
      compaction: { enabled: false },
      retry: { enabled: false },
    });
    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir: root,
      settingsManager: settings,
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noPromptTemplates: true,
      agentsFilesOverride: () => ({ agentsFiles: [] }),
      systemPromptOverride: () => "Only answer the synthetic fixture.",
      extensionFactories: [
        (pi) => {
          pi.on("before_provider_request", ({ payload }, ctx) => {
            const channel = "pi-alehouse:steward:run-badge:v1";
            const badge = { sessionId: ctx.sessionManager.getSessionId(), key: "fast" };
            pi.events.emit(channel, Object.freeze({ ...badge }));
            pi.events.emit(channel, {
              ...badge,
              get key() {
                throw new Error("invalid badge must not cause an extension error");
              },
            });
            pi.events.emit(channel, badge);
            attachments.push({ setter: typeof badge.setIcon, before: activity.snapshot().badges });
            badge.setIcon?.(mode === "fast" ? "⚡⚡" : null);
            const replacement = { ...payload, mode };
            replacements.push(replacement);
            return replacement;
          });
        },
        activity.extension,
        (pi) => {
          pi.on("message_update", (event) => {
            const snapshot = activity.snapshot();
            observed.push({
              type: event.assistantMessageEvent.type,
              snapshot,
              line: renderActivity(snapshot.active_tools, snapshot, theme, 120),
            });
          });
        },
      ],
    });
    await loader.reload();
    const { session } = await createAgentSession({
      cwd: root,
      agentDir: root,
      settingsManager: settings,
      sessionManager: SessionManager.inMemory(root),
      resourceLoader: loader,
      modelRuntime: runtime,
      model: runtime.getModel("activity-fixture", "controlled"),
      tools: [],
    });
    childSession = session;
    await session.bindExtensions({ onError: (error) => errors.push(error) });
    activity.begin(1);
    await session.prompt("Synthetic task");
    assert.deepEqual(errors, []);
    assert(
      observed.some(
        (event) =>
          event.snapshot.channel === "thinking" && event.line === "thinking: Inspecting lifecycle",
      ),
    );
    assert(observed.some((event) => event.line === "thinking: Next thought"));
    assert(observed.some((event) => event.line === "replying…"));
    assert(observed.some((event) => event.line === "replying: running npm test"));
    assert(
      observed.some(
        (event) => event.snapshot.channel === "text" && event.line === "replying: Final answer",
      ),
    );
    assert.deepEqual(activity.snapshot(), {
      active_tools: [],
      tool_uses: 0,
      preview: "",
      badges: ["⚡⚡"],
    });
    assert.equal(activity.inFlight(), undefined);
    const assistant = session.messages.filter((message) => message.role === "assistant").at(-1);
    assert.equal(
      assistant.content[0].thinking,
      "## **Inspecting lifecycle**\nNext thought",
      "native transcript is not simplified",
    );
    assert.equal(assistant.content[1].text, "running npm test\nFinal answer");

    mode = "normal";
    await session.prompt("Continue the same task");
    assert.deepEqual(errors, []);
    assert.deepEqual(attachments, [
      { setter: "function", before: undefined },
      { setter: "function", before: ["⚡⚡"] },
    ]);
    assert.deepEqual(sent, [
      { payload: { input: "fixture", mode: "fast" }, badges: ["⚡⚡"] },
      { payload: { input: "fixture", mode: "normal" }, badges: undefined },
    ]);
    assert.equal(sent[0].payload, replacements[0]);
    assert.equal(sent[1].payload, replacements[1]);
    assert.equal(network.mock.callCount(), 0);
  },
);
