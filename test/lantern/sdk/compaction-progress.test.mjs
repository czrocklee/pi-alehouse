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

  async function fixture(t, producerFirst, producer, ...laterExtensions) {
    const cwd = process.cwd();
    const history = sdk.SessionManager.inMemory(cwd);
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsStore: new ai.InMemoryModelsStore(),
      modelsPath: null,
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    const main = ai.fauxProvider({
      provider: "main",
      models: [
        { id: "chat", reasoning: true },
        { id: "plain", reasoning: false },
        { id: "next", reasoning: true },
      ],
    });
    modelRuntime.registerNativeProvider(main.provider);
    let reader;
    const observer = (pi) => {
      pi.on("session_start", (_, ctx) => {
        reader = createSessionReader(pi, ctx, () => undefined);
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
          ...laterExtensions,
        ],
      },
    });
    const { session } = await sdk.createAgentSessionFromServices({
      services,
      sessionManager: history,
      model: main.getModel("chat"),
      thinkingLevel: "low",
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
    const samples = globalThis[Symbol.for("pi-alehouse:lantern:compaction-history:v1")].compaction;
    const initial = samples.length;
    const append = () =>
      history.appendMessage({ role: "user", content: "test", timestamp: Date.now() });
    append();
    const compact = async (attempt) => {
      append();
      const result = await session.compact(attempt);
      assert.deepEqual(errors, []);
      assert.equal(reader.progress(), undefined);
      return result;
    };
    return { history, main, session, reader, compact, samples: () => samples.slice(initial) };
  }

  for (const producerFirst of [true, false]) {
    const order = `producer ${producerFirst ? "before" : "after"} Lantern`;
    test(`same-text checkpoints with the ${order}`, async (t) => {
      let now = 0;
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
          async ({ signal, preparation, customInstructions: attemptId }, ctx) => {
            if (attemptId === "native") return;
            now += 500;
            const sessionId = history.getSessionId();
            pi.events.emit(channel, { kind: "start", sessionId, signal, attemptId, target });
            await Promise.resolve();
            now += attemptId === "first" ? 2000 : 30000;
            const { summaryModel, progress } = reader.frame(ctx, { context: true });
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
      const { history, main, session, reader, compact, samples } = await fixture(
        t,
        producerFirst,
        producer,
        competitor,
      );
      main.setResponses([
        () => {
          now += 4000;
          return ai.fauxAssistantMessage("same");
        },
      ]);
      for (const attempt of ["first", "second", "replace", "native"]) {
        const result = await compact(attempt);
        assert.equal(result.summary, "same");
        assert.equal(history.getLeafEntry().type, attempt === "native" ? "custom" : "compaction");
      }
      assert.deepEqual(pending, [
        [target.id, "2s"],
        [target.id, "30s"],
        [target.id, "30s"],
      ]);
      const key = JSON.stringify([target.provider, target.id, target.api, target.thinkingLevel]);
      assert.deepEqual(samples(), [
        { modelKey: key, outputTokens: 20, elapsedMs: 2000 },
        { modelKey: key, outputTokens: 30, elapsedMs: 30000 },
        {
          modelKey: JSON.stringify(["main", "chat", main.api, session.thinkingLevel]),
          outputTokens: 1,
          elapsedMs: 4000,
        },
      ]);
    });

    for (const [nativeId, initialLevel, expectedLevel] of [
      ["chat", "low", "high"],
      ["plain", "off", "off"],
    ]) {
      test(`switch to next/high before fallback to ${nativeId} with the ${order}`, async (t) => {
        let now = 0;
        t.mock.method(performance, "now", () => now);
        const producer = (pi) => {
          pi.on("session_before_compact", async ({ signal }, ctx) => {
            const sessionId = ctx.sessionManager.getSessionId();
            const attempt = { signal, sessionId, attemptId: "one" };
            const target = { provider: "main", id: "next", api: main.api, thinkingLevel: "low" };
            pi.events.emit(channel, { ...attempt, kind: "start", target });
            await session.setModel(main.getModel("next"));
            session.setThinkingLevel("high");
            now += 3000;
            pi.events.emit(channel, { ...attempt, kind: "fallback" });
          });
        };
        const { main, session, compact, samples } = await fixture(t, producerFirst, producer);
        if (nativeId !== session.model.id) await session.setModel(main.getModel(nativeId));
        assert.equal(session.thinkingLevel, initialLevel);
        const requests = [];
        main.setResponses([
          (_, options, _state, model) => {
            requests.push([model.id, options.reasoning ?? "off"]);
            now += 4000;
            return ai.fauxAssistantMessage("native");
          },
        ]);
        await compact();
        assert.deepEqual([session.model.id, session.thinkingLevel], ["next", "high"]);
        assert.deepEqual(requests, [[nativeId, expectedLevel]]);
        assert.deepEqual(samples(), [
          {
            modelKey: JSON.stringify(["main", nativeId, main.api, expectedLevel]),
            outputTokens: 2,
            elapsedMs: 4000,
          },
        ]);
      });
    }

    test(`native fallback across selection changes with the ${order}`, async (t) => {
      let now = 0;
      t.mock.method(performance, "now", () => now);
      const labels = [];
      const producer = (pi) => {
        pi.on("session_before_compact", async ({ signal, customInstructions: attemptId }, ctx) => {
          const attempt = { signal, attemptId, sessionId: history.getSessionId() };
          const target = { provider: "main", id: "next", api: main.api, thinkingLevel: "low" };
          pi.events.emit(channel, { ...attempt, kind: "start", target });
          if (attemptId === "model") {
            labels.push(reader.frame(ctx, { context: true }).summaryModel);
            await session.setModel(main.getModel("next"));
            labels.push(reader.frame(ctx, { context: true }).summaryModel);
          }
          now += 3000;
          pi.events.emit(channel, { ...attempt, kind: "fallback" });
        });
      };
      const changeThinkingLevel = (pi) => {
        pi.on("session_before_compact", ({ customInstructions }) => {
          if (customInstructions !== "after-fallback") return;
          assert.equal(reader.progress().percent, 0, "the first fallback trained chat/low");
          session.setThinkingLevel("high");
        });
      };
      const { history, main, session, reader, compact, samples } = await fixture(
        t,
        producerFirst,
        producer,
        changeThinkingLevel,
      );
      const requests = [];
      const respond = (_, options, _state, model) => {
        now += 4000;
        const { duration, percent } = reader.progress();
        requests.push([model.id, options.reasoning, duration, percent]);
        return ai.fauxAssistantMessage("native");
      };
      main.setResponses([respond, respond]);
      await compact("model");
      assert.equal(session.model.id, "next");
      assert.deepEqual(labels, ["next", undefined]);
      const expected = {
        modelKey: JSON.stringify(["main", "chat", main.api, "low"]),
        outputTokens: 2,
        elapsedMs: 4000,
      };
      assert.deepEqual(samples(), [expected]);
      await session.setModel(main.getModel("chat"));
      await compact("after-fallback");
      assert.deepEqual(requests, [
        ["chat", "low", "4s", undefined],
        ["chat", "high", "4s", undefined],
      ]);
      assert.deepEqual(samples(), [expected], "skip samples with an ambiguous thinking level");
    });
  }
});
