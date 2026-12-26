import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { offlineSdkSuite } from "../../support/offline-sdk.mjs";

await offlineSdkSuite(import.meta.filename, "Lantern compaction attribution", async () => {
  const sdk = await import("@earendil-works/pi-coding-agent");
  const ai = await import("@earendil-works/pi-ai");
  const { createSessionReader } = await createJiti(import.meta.url).import(
    "../../../packages/lantern/session-monitor.ts",
  );
  const channel = "pi-alehouse:lantern:compaction-progress:v1";
  const marker = "pi-alehouse:lantern:compaction-attempt:v1";
  for (const producerFirst of [true, false]) {
    test(`same-text checkpoints with the producer ${producerFirst ? "before" : "after"} Lantern`, async (t) => {
      const cwd = process.cwd();
      const history = sdk.SessionManager.inMemory(cwd);
      const sessionId = history.getSessionId();
      const modelRuntime = await sdk.ModelRuntime.create({
        credentials: new ai.InMemoryCredentialStore(),
        modelsStore: new ai.InMemoryModelsStore(),
        modelsPath: null,
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      const main = ai.fauxProvider({ provider: "main", models: [{ id: "chat" }] });
      modelRuntime.registerNativeProvider(main.provider);
      let reader,
        now = 0;
      t.mock.method(performance, "now", () => now);
      const target = {
        provider: "other",
        id: `brief-${producerFirst}`,
        api: "fixture",
        thinkingLevel: "low",
      };
      const pending = [];
      const producer = (pi) => {
        pi.on(
          "session_before_compact",
          async ({ signal, preparation, customInstructions: attemptId }) => {
            if (attemptId === "native") return;
            now += 500;
            pi.events.emit(channel, { kind: "start", sessionId, signal, attemptId, target });
            await Promise.resolve();
            now += attemptId === "first" ? 2000 : 30000;
            const { summaryModel, progress } = reader.frame(
              { sessionManager: history },
              { context: true },
            );
            pending.push([summaryModel, progress?.duration]);
            const { firstKeptEntryId, tokensBefore } = preparation;
            return {
              compaction: {
                summary: "same",
                firstKeptEntryId,
                tokensBefore,
                usage: { output: attemptId === "first" ? 20 : 30 },
                details: { [marker]: attemptId },
              },
            };
          },
        );
      };
      const observer = (pi) => {
        pi.on("session_start", (_, ctx) => {
          reader = createSessionReader(pi, ctx, () => undefined);
        });
      };
      const competitor = (pi) => {
        pi.on("session_before_compact", ({ customInstructions, preparation }) => {
          if (customInstructions !== "replace") return;
          const { usage, details } = sdk.getLatestCompactionEntry(history.getBranch());
          const { firstKeptEntryId, tokensBefore } = preparation;
          return {
            compaction: { summary: "same", firstKeptEntryId, tokensBefore, usage, details },
          };
        });
      };
      const reminder = (pi) => {
        pi.on("session_compact", ({ fromExtension }) => {
          if (!fromExtension) pi.appendEntry("note", {});
        });
      };
      const services = await sdk.createAgentSessionServices({
        cwd,
        agentDir: process.env.PI_CODING_AGENT_DIR,
        modelRuntime,
        settingsManager: sdk.SettingsManager.inMemory({
          cacheWarming: "off",
          retry: { enabled: false },
          compaction: { enabled: false, keepRecentTokens: 1 },
        }),
        resourceLoaderOptions: {
          noSkills: true,
          noExtensions: true,
          noThemes: true,
          noContextFiles: true,
          noPromptTemplates: true,
          extensionFactories: [
            reminder,
            ...(producerFirst ? [producer, observer] : [observer, producer]),
            competitor,
          ],
        },
      });
      const { session } = await sdk.createAgentSessionFromServices({
        services,
        sessionManager: history,
        model: main.getModel(),
        tools: [],
      });
      t.after(() => {
        reader?.dispose();
        session.dispose();
      });
      const errors = [];
      await session.bindExtensions({
        mode: "tui",
        uiContext: {},
        onError: (error) => errors.push(error),
      });
      const samples =
        globalThis[Symbol.for("pi-alehouse:lantern:compaction-history:v1")].compaction;
      const initial = samples.length;
      const append = () =>
        history.appendMessage({ role: "user", content: "test", timestamp: Date.now() });
      append();
      main.setResponses([
        () => {
          now += 4000;
          return ai.fauxAssistantMessage("same");
        },
      ]);
      for (const attempt of ["first", "second", "replace", "native"]) {
        append();
        const result = await session.compact(attempt);
        assert.equal(result.summary, "same");
        assert.equal(history.getLeafEntry().type, attempt === "native" ? "custom" : "compaction");
        assert.equal(reader.progress(), undefined);
        assert.deepEqual(errors, []);
      }
      assert.deepEqual(pending, [
        [target.id, "2s"],
        [target.id, "30s"],
        [target.id, "30s"],
      ]);
      const key = JSON.stringify([target.provider, target.id, target.api, target.thinkingLevel]);
      assert.deepEqual(samples.slice(initial), [
        { modelKey: key, outputTokens: 20, elapsedMs: 2000 },
        { modelKey: key, outputTokens: 30, elapsedMs: 30000 },
        {
          modelKey: JSON.stringify(["main", "chat", main.getModel().api, session.thinkingLevel]),
          outputTokens: 1,
          elapsedMs: 4000,
        },
      ]);
    });
  }
});
