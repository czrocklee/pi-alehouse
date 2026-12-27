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

  async function fixture(t, producerFirst, producer, { later, hideEntryCount, loadOnReload } = {}) {
    const historyKey = Symbol.for("pi-alehouse:lantern:compaction-history:v1");
    delete globalThis[historyKey];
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
    const view = hideEntryCount && Object.create(history, { getEntryCount: { value: undefined } });
    const observer = (pi) => {
      pi.on("session_start", ({ reason }, ctx) => {
        if (loadOnReload && reason !== "reload") return;
        const host = view ? Object.create(ctx, { sessionManager: { value: view } }) : ctx;
        reader = createSessionReader(pi, host, () => undefined, reason);
      });
      pi.on("session_shutdown", () => reader?.dispose());
    };
    let early;
    const reminder = (pi) => {
      early = pi;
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
          ...(later ? [later] : []),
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
    const errors = [];
    t.after(() => {
      reader?.dispose();
      session.dispose();
      assert.deepEqual(errors, []);
    });
    await session.bindExtensions({
      mode: "tui",
      uiContext: {},
      onError: (error) => errors.push(error),
    });
    const samples = () => globalThis[historyKey].compaction.slice();
    const append = () =>
      history.appendMessage({ role: "user", content: "test", timestamp: Date.now() });
    append();
    const direct = async (attempt) => {
      const result = await session.compact(attempt);
      assert.deepEqual(errors, []);
      assert.equal(reader.progress(), undefined);
      return result;
    };
    return {
      history,
      main,
      session,
      get reader() {
        return reader;
      },
      early,
      append,
      direct,
      compact(attempt) {
        append();
        return direct(attempt);
      },
      samples,
    };
  }

  function nativeResponses(t, f, count) {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const requests = [];
    const estimates = [];
    const respond = (_, options, _state, model) => {
      now += 4000;
      requests.push([model.id, options.reasoning]);
      estimates.push(f.reader.progress()?.percent > 0);
      return ai.fauxAssistantMessage("native");
    };
    f.main.setResponses(Array(count).fill(respond));
    return { requests, estimates };
  }

  function nativeSample(main, id, thinkingLevel = "low") {
    return {
      modelKey: JSON.stringify(["main", id, main.api, thinkingLevel]),
      outputTokens: 2,
      elapsedMs: 4000,
    };
  }

  function announce(pi, { signal, customInstructions: attemptId = "one" }, ctx) {
    const attempt = { signal, attemptId, sessionId: ctx.sessionManager.getSessionId() };
    const target = { provider: "main", id: "next", api: ctx.model.api, thinkingLevel: "low" };
    pi.events.emit(channel, { ...attempt, kind: "start", target });
    return () => pi.events.emit(channel, { ...attempt, kind: "fallback" });
  }

  for (const fallback of [false, true]) {
    const path = fallback ? "fallback" : "native compaction";
    test(`delayed thinking level notifications during ${path}`, async (t) => {
      let now = 0;
      t.mock.method(performance, "now", () => now);
      const gate = Promise.withResolvers();
      t.after(() => gate.resolve());
      const pending = [];
      const producer = (pi) => {
        pi.on("thinking_level_select", ({ level }) => {
          pending.push(level);
          return gate.promise;
        });
        if (!fallback) return;
        pi.on("session_before_compact", (event, ctx) => {
          const handBack = announce(pi, event, ctx);
          handBack();
          session.setThinkingLevel("high");
        });
      };
      const later = (pi) => {
        if (!fallback) pi.on("session_before_compact", () => session.setThinkingLevel("high"));
      };
      const { main, session, compact, samples } = await fixture(t, true, producer, { later });
      const requests = [];
      main.setResponses([
        (_, options, _state, model) => {
          requests.push([model.id, options.reasoning]);
          if (!fallback) session.setThinkingLevel("low");
          now += 4000;
          return ai.fauxAssistantMessage("native");
        },
      ]);
      await compact();
      assert.deepEqual(requests, [["chat", "high"]]);
      assert.deepEqual(pending, fallback ? ["high"] : ["high", "low"]);
      assert.equal(session.thinkingLevel, fallback ? "high" : "low");
      assert.deepEqual(samples(), []);
    });
  }

  test("restoring the thinking level after saving keeps the native estimate and sample", async (t) => {
    const f = await fixture(t, true, () => {});
    const { session, main, early, history } = f;
    session.setThinkingLevel("high");
    const { requests } = nativeResponses(t, f, 2);
    await f.compact();
    const restored = [];
    early.on("session_compact", () => {
      // The same summary text can make Pi report the first checkpoint again.
      const saved = history.getBranch().filter((entry) => entry.type === "compaction");
      session.setThinkingLevel("low");
      restored.push([saved.length, history.getLeafEntry().type, f.reader.progress()?.percent > 0]);
    });
    await f.compact();
    assert.deepEqual(requests, Array(2).fill(["chat", "high"]));
    assert.deepEqual(restored, [[2, "thinking_level_change", true]]);
    assert.deepEqual(f.samples(), Array(2).fill(nativeSample(main, "chat", "high")));
  });

  test("a non-reasoning native model ignores a later switch to high reasoning", async (t) => {
    const later = (pi) => {
      pi.on("session_before_compact", async ({ customInstructions }) => {
        if (customInstructions !== "switch") return;
        await session.setModel(main.getModel("chat"));
        session.setThinkingLevel("high");
      });
    };
    const f = await fixture(t, false, later);
    const { session, main } = f;
    await session.setModel(main.getModel("plain"));
    const { requests, estimates } = nativeResponses(t, f, 2);
    await f.compact();
    await f.compact("switch");
    assert.deepEqual([session.model.id, session.thinkingLevel], ["chat", "high"]);
    assert.deepEqual(requests, Array(2).fill(["plain", undefined]));
    assert.deepEqual(estimates, [false, true]);
    assert.deepEqual(f.samples(), Array(2).fill(nativeSample(main, "plain", "off")));
  });

  for (const [field, destination, sibling] of [
    ["model", "child"],
    ["model", "prepared leaf"],
    ["thinking level", "child"],
    ["thinking level", "child", true],
  ]) {
    const suffix = sibling ? " after an unrelated checkpoint" : "";
    test(`concurrent navigation to the ${destination} hides a ${field} change${suffix}`, async (t) => {
      let now = 0;
      t.mock.method(performance, "now", () => now);
      const navigate = Promise.withResolvers();
      const notify = Promise.withResolvers();
      t.after(() => notify.resolve());
      let navigation;
      const producer = (pi) => {
        pi.on("thinking_level_select", () => notify.promise);
        pi.on("session_before_compact", async (event, ctx) => {
          if (field === "model") await session.setModel(main.getModel("next"));
          else {
            const handBack = announce(pi, event, ctx);
            handBack();
            if (sibling) {
              const { firstKeptEntryId, tokensBefore } = event.preparation;
              history.appendCompaction("native", firstKeptEntryId, tokensBefore, {}, true);
            }
            session.setThinkingLevel("high");
          }
          navigate.resolve();
          await navigation;
        });
      };
      const f = await fixture(t, true, producer);
      const { main, history, session, early, append, samples } = f;
      await session.setModel(main.getModel("chat"));
      append();
      const bookmark = history.appendCustomEntry("bookmark");
      // Selecting a user message restores its parent, even if that was already the leaf.
      const child = destination === "child" ? history.appendCustomEntry("child") : append();
      await session.navigateTree(bookmark);
      early.on("session_before_tree", () => navigate.promise);
      const requests = [];
      main.setResponses([
        (_, options, _state, model) => {
          requests.push([model.id, options.reasoning, history.getLeafId()]);
          now += 4000;
          return ai.fauxAssistantMessage("native");
        },
      ]);
      // Both operations pass Pi's idle check before either finishes preparing.
      const compaction = f.direct();
      navigation = session.navigateTree(child);
      await compaction;
      const leaf = destination === "child" ? child : bookmark;
      assert.deepEqual(requests, [["chat", field === "model" ? "low" : "high", leaf]]);
      assert.deepEqual(samples(), []);
    });
  }

  test("returning to an old model entry is not a new selection during compaction", async (t) => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const f = await fixture(t, true, () => {});
    const { main, history, session, early, append, samples } = f;
    append();
    const bookmark = history.appendCustomEntry("bookmark");
    await session.setModel(main.getModel("next"));
    const selection = history.getLeafId();
    assert.equal(history.getLeafEntry().type, "model_change");
    await session.navigateTree(bookmark);
    const prepared = Promise.withResolvers();
    early.on("session_before_tree", () => prepared.promise);
    early.on("session_before_compact", async () => {
      prepared.resolve();
      await navigation;
    });
    main.setResponses([
      (_, _options, _state, model) => {
        assert.equal(history.getLeafId(), selection);
        assert.equal(model.id, "next");
        now += 4000;
        return ai.fauxAssistantMessage("native");
      },
    ]);
    const pending = f.direct();
    const navigation = session.navigateTree(selection);
    await pending;
    assert.deepEqual(samples(), [nativeSample(main, "next")]);
  });

  test("returning to a competing native save cannot hide the actual checkpoint", async (t) => {
    let other;
    const later = (pi) => {
      pi.on("session_before_compact", ({ preparation, branchEntries }) => {
        const { firstKeptEntryId, tokensBefore } = preparation;
        other = history.appendCompaction("native", firstKeptEntryId, tokensBefore, {}, false, {
          output: 80,
        });
        session.setThinkingLevel("high");
        history.branch(branchEntries.at(-1).id);
      });
    };
    const f = await fixture(t, false, later);
    const { session, history, early } = f;
    const { requests } = nativeResponses(t, f, 1);
    early.on("session_compact", () => history.branch(other));
    const result = await f.compact();
    assert.deepEqual(requests, [["chat", "high"]]);
    assert.equal(result.usage.output, 2);
    assert.equal(history.getLeafEntry().usage.output, 80);
    assert.deepEqual(f.samples(), []);
  });

  async function staleCheckpoint(t, hideEntryCount) {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const f = await fixture(t, true, () => {}, { hideEntryCount });
    const { main, history, session, early, append, samples } = f;
    const kept = append();
    const bookmark = history.appendCustomEntry("bookmark");
    const old = history.appendCompaction("same", kept, 10, {}, false, { output: 80 });
    await session.navigateTree(bookmark);
    const saved = Promise.withResolvers();
    early.on("session_before_tree", () => saved.promise);
    early.on("session_compact", async () => {
      saved.resolve();
      await navigation;
    });
    main.setResponses([
      () => {
        now += 4000;
        return ai.fauxAssistantMessage("same");
      },
    ]);
    const pending = f.direct();
    const navigation = session.navigateTree(old);
    const result = await pending;
    assert.equal(result.usage.output, 1);
    assert.equal(history.getLeafId(), old);
    assert.deepEqual(samples(), []);
  }

  test("navigation after saving cannot substitute an older checkpoint below the same leaf", (t) =>
    staleCheckpoint(t, false));
  test("without getEntryCount, navigation after saving still cannot substitute an older checkpoint", (t) =>
    staleCheckpoint(t, true));

  test("direct compaction after tree navigation estimates and learns on the live model", async (t) => {
    const f = await fixture(t, true, () => {});
    const { history, main, session, append, compact, samples } = f;
    const { requests, estimates } = nativeResponses(t, f, 3);
    await compact();
    for (const reload of [false, true]) {
      await session.setModel(main.getModel("next"));
      append();
      const bookmark = history.appendCustomEntry("bookmark");
      await session.setModel(main.getModel("chat"));
      await session.navigateTree(bookmark);
      if (reload) {
        const previous = f.reader;
        await session.reload();
        assert.notEqual(f.reader, previous);
      }
      assert.equal(history.getLeafId(), bookmark);
      assert.equal(session.isIdle, true);
      await f.direct();
    }
    assert.deepEqual(requests, Array(3).fill(["chat", "low"]));
    assert.deepEqual(estimates, [false, true, true]);
    assert.deepEqual(samples(), Array(3).fill(nativeSample(main, "chat")));
  });

  test("first loading Lantern on reload recognizes a prior tree selection", async (t) => {
    const f = await fixture(t, true, () => {}, { loadOnReload: true });
    const { session, history, main } = f;
    f.append();
    const bookmark = history.appendCustomEntry("bookmark");
    await session.setModel(main.getModel("next"));
    await session.navigateTree(bookmark);
    assert.equal(f.reader, undefined);
    await session.reload();
    assert.equal(history.getLeafId(), bookmark);
    const { requests } = nativeResponses(t, f, 1);
    await f.direct();
    assert.deepEqual(requests, [["next", "low"]]);
    assert.deepEqual(f.samples(), [nativeSample(main, "next")]);
  });

  for (const revisit of [true, false]) {
    const path = revisit ? "a P-Q-P detour" : "a first visit to an ancestor";
    test(`direct compaction after ${path} still learns on the live model`, async (t) => {
      const f = await fixture(t, true, () => {});
      const { history, main, session, append, direct, samples } = f;
      const { requests, estimates } = nativeResponses(t, f, 3);
      await f.compact();
      await session.setModel(main.getModel("next"));
      append();
      const p = history.appendCustomEntry("P");
      const q = history.appendCustomEntry("Q");
      await session.setModel(main.getModel("chat"));
      const visit = async (leaf) => {
        await session.navigateTree(leaf);
        assert.equal(history.getLeafId(), leaf);
      };
      if (revisit) await visit(p);
      await direct();
      if (revisit) await visit(q);
      await visit(p);
      await direct();
      assert.deepEqual(requests, Array(3).fill(["chat", "low"]));
      assert.deepEqual(estimates, [false, true, true]);
      assert.deepEqual(samples(), Array(3).fill(nativeSample(main, "chat")));
    });
  }

  test("an older bookmark outside the previous compaction stays eligible after a switch", async (t) => {
    const f = await fixture(t, true, () => {});
    const { history, main, session, samples } = f;
    const { requests } = nativeResponses(t, f, 2);
    f.append();
    const bookmark = history.appendCustomEntry("bookmark");
    await session.setModel(main.getModel("next"));
    await f.direct();
    await session.setModel(main.getModel("chat"));
    await session.navigateTree(bookmark);
    await f.direct();
    assert.deepEqual(requests, [
      ["next", "low"],
      ["chat", "low"],
    ]);
    assert.deepEqual(samples(), [nativeSample(main, "next"), nativeSample(main, "chat")]);
  });

  async function compactInTree(t, modelId) {
    const producer = (pi) => {
      pi.on(
        "session_tree",
        (_event, ctx) =>
          new Promise((resolve, reject) => ctx.compact({ onComplete: resolve, onError: reject })),
      );
    };
    const f = await fixture(t, true, producer);
    const { main, session, history, samples } = f;
    const { requests } = nativeResponses(t, f, 1);
    f.append();
    const bookmark = history.appendCustomEntry("bookmark");
    // Reselecting the same model writes an entry without emitting model_select.
    await session.setModel(main.getModel(modelId));
    assert.equal(history.getLeafEntry().type, "model_change");
    await session.navigateTree(bookmark);
    assert.equal(f.reader.progress(), undefined);
    assert.deepEqual(requests, [[modelId, "low"]]);
    assert.deepEqual(samples(), [nativeSample(main, modelId)]);
  }

  test("an earlier session_tree handler compacts on the live model", (t) =>
    compactInTree(t, "next"));
  test("an earlier session_tree handler can compact after a silent model reselection", (t) =>
    compactInTree(t, "chat"));

  test("a model change before the first announcement can match stale branch history", async (t) => {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const prepared = [];
    const producer = (pi) => {
      pi.on("session_before_compact", async (event, ctx) => {
        const prior = event.branchEntries.findLast((entry) => entry.type === "model_change");
        prepared.push([prior.modelId, ctx.model.id]);
        await session.setModel(main.getModel("chat"));
        const handBack = announce(pi, event, ctx);
        handBack();
      });
    };
    const { main, history, session, compact, samples } = await fixture(t, true, producer);
    await session.setModel(main.getModel("chat"));
    const bookmark = history.appendCustomEntry("bookmark");
    await session.setModel(main.getModel("next"));
    await session.navigateTree(bookmark);
    const requests = [];
    main.setResponses([
      (_, options, _state, model) => {
        requests.push([model.id, options.reasoning]);
        now += 4000;
        return ai.fauxAssistantMessage("native");
      },
    ]);
    await compact();
    assert.deepEqual(prepared, [["chat", "next"]]);
    assert.deepEqual(requests, [["next", "low"]]);
    assert.deepEqual(samples(), []);
  });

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
        { later: competitor },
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
        const release = Promise.withResolvers();
        const delivered = Promise.withResolvers();
        t.after(() => release.resolve());
        let held = false;
        const producer = (pi) => {
          pi.on("session_before_compact", async (event, ctx) => {
            pi.appendEntry("note", {});
            const handBack = announce(pi, event, ctx);
            await session.setModel(main.getModel("next"));
            session.setThinkingLevel("high");
            now += 3000;
            handBack();
          });
        };
        const later = (pi) => {
          pi.on("thinking_level_select", ({ level }) => {
            if (level !== "high") return;
            held = false;
            delivered.resolve();
          });
        };
        const { main, session, early, compact, samples } = await fixture(
          t,
          producerFirst,
          producer,
          { later },
        );
        early.on("thinking_level_select", ({ level }) => {
          if (level !== "high") return;
          held = true;
          return release.promise;
        });
        if (nativeId !== session.model.id) await session.setModel(main.getModel(nativeId));
        assert.equal(session.thinkingLevel, initialLevel);
        const requests = [];
        main.setResponses([
          async (_, options, _state, model) => {
            // The selection predates fallback even if its notification arrives during dispatch.
            assert.equal(held, true);
            release.resolve();
            await delivered.promise;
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
        pi.on("session_before_compact", async (event, ctx) => {
          const handBack = announce(pi, event, ctx);
          if (event.customInstructions === "model") {
            labels.push(reader.frame(ctx, { context: true }).summaryModel);
            await session.setModel(main.getModel("next"));
            labels.push(reader.frame(ctx, { context: true }).summaryModel);
          }
          now += 3000;
          handBack();
        });
      };
      const changeThinkingLevel = (pi) => {
        pi.on("session_before_compact", ({ customInstructions }) => {
          if (customInstructions !== "after-fallback") return;
          assert.equal(reader.progress().percent, 0, "the first fallback trained chat/low");
          session.setThinkingLevel("high");
        });
      };
      const { main, session, reader, compact, samples } = await fixture(
        t,
        producerFirst,
        producer,
        { later: changeThinkingLevel },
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

  async function finishDuringC(session, pending, summary) {
    const c = session.compact("C");
    assert.equal((await Promise.race([pending, c])).summary, summary);
    // Pi 1.10.0 can lose C's controller when the previous compaction finishes.
    await Promise.allSettled([c]);
  }

  for (const aborted of ["pending", "incoming"]) {
    test(`overlap still counts when the ${aborted} hook signal is aborted`, async (t) => {
      let now = 0;
      t.mock.method(performance, "now", () => now);
      const abortA = aborted === "pending";
      const aSeen = Promise.withResolvers();
      const bStarted = Promise.withResolvers();
      const cStarted = Promise.withResolvers();
      const signals = [];
      const later = (pi) => {
        pi.on("session_before_compact", async ({ customInstructions, signal }) => {
          signals.push(signal);
          if (customInstructions === "A") {
            aSeen.resolve();
            if (!abortA) return cStarted.promise;
            await new Promise((resolve) =>
              signal.addEventListener("abort", resolve, { once: true }),
            );
          }
          if (signal.aborted) return { cancel: true };
        });
      };
      const { main, session, early, compact, samples } = await fixture(t, false, later);
      if (abortA) {
        // Let B dispatch before Lantern receives A's failure.
        early.on("session_compact_failed", () => bStarted.promise);
      } else {
        early.on("session_before_compact", async ({ customInstructions }) => {
          if (customInstructions !== "B") return;
          await aSeen.promise;
          session.abortCompaction();
        });
      }
      const requests = [];
      const original = async (_, _options, _state, model) => {
        requests.push(model.id);
        bStarted.resolve();
        await cStarted.promise;
        now += 100;
        return ai.fauxAssistantMessage("original");
      };
      const next = async (_, _options, _state, model) => {
        requests.push(model.id);
        cStarted.resolve();
        await pending;
        return ai.fauxAssistantMessage("C");
      };
      main.setResponses(abortA ? [original, next] : [next, original]);
      const a = compact("A");
      if (abortA) await Promise.race([aSeen.promise, a]);
      const b = compact("B");
      const pending = abortA ? b : a;
      await assert.rejects(Promise.race([a, b]), /cancelled/);
      assert.deepEqual(
        signals.map((signal) => signal.aborted),
        [abortA, !abortA],
      );
      assert.equal(session.isIdle, true);
      await session.setModel(main.getModel("next"));
      now = 9000;
      await finishDuringC(session, pending, "original");
      assert.deepEqual(requests, abortA ? ["chat", "next"] : ["next", "chat"]);
      assert.deepEqual(samples(), []);
    });
  }

  async function hiddenHook(t, revisit, variant) {
    const notes = variant === "notes";
    const interpose = variant === "interpose";
    const reload = variant === "reload";
    const bStarted = Promise.withResolvers();
    const cStarted = Promise.withResolvers();
    const releaseB = () => {
      cStarted.resolve();
      return b;
    };
    const prepared = {};
    let beforeB;
    const producer = (pi) => {
      pi.on("session_before_compact", async ({ customInstructions, branchEntries }) => {
        prepared[customInstructions] = branchEntries.at(-1).id;
        if (customInstructions === "A") {
          if (notes) {
            pi.appendEntry("before-B", {});
            beforeB = history.getLeafId();
          }
          await bStarted.promise;
          if (notes) pi.appendEntry("after-B", {});
        }
        if (customInstructions === "B") {
          bStarted.resolve();
          await cStarted.promise;
        }
        if (customInstructions === "C" && !reload) await releaseB();
      });
    };
    // On reload, let the replacement observer start C's clock before the
    // old runner resumes dispatching B's original before-event.
    const later = (pi) => {
      pi.on("session_before_compact", async ({ customInstructions }) => {
        if (customInstructions === "C") await releaseB();
      });
    };
    const f = await fixture(t, true, producer, { later: reload ? later : undefined });
    const { history, main, session, append, samples } = f;
    const completed = interpose ? ["chat", "next"] : ["chat"];
    const { requests } = nativeResponses(t, f, completed.length + 1);
    append();
    const bookmark = history.appendCustomEntry("bookmark");
    history.appendCustomEntry("side");
    let b;
    const overlap = async () => {
      const a = f.direct("A");
      b = session.compact("B");
      assert.equal((await Promise.race([a, b])).summary, "native");
    };
    if (variant === "tree") {
      await session.setModel(main.getModel("next"));
      await session.setModel(main.getModel("chat"));
      f.early.on("session_tree", overlap);
    }
    await session.navigateTree(bookmark);
    if (variant !== "tree") await overlap();
    assert.equal(session.isIdle, true);
    assert.equal(prepared.A, bookmark);
    assert.equal(prepared.B, notes ? beforeB : bookmark);
    if (notes) assert.notEqual(prepared.B, prepared.A);
    if (reload) await session.reload();
    await session.setModel(main.getModel("next"));
    if (interpose) await f.compact("D");
    const expected = completed.map((id) => nativeSample(main, id));
    assert.deepEqual(samples(), expected);
    if (revisit) await session.navigateTree(prepared.B);
    assert.equal(session.model.id, "next");
    append();
    await finishDuringC(session, b, "native");
    assert.deepEqual(
      requests,
      [...completed, "chat"].map((id) => [id, "low"]),
    );
    assert.deepEqual(samples(), expected);
  }

  test("a hook held across reload cannot train the replacement observer's clock", (t) =>
    hiddenHook(t, false, "reload"));
  test("an earlier session_tree handler can leave B pending at an older bookmark", (t) =>
    hiddenHook(t, false, "tree"));
  test("idle after A cannot hide a model change while B waits in an earlier hook", (t) =>
    hiddenHook(t, false));
  test("revisiting A's prepared leaf while B waits cannot reset B's model check", (t) =>
    hiddenHook(t, true));

  for (const revisit of [false, true]) {
    const path = revisit ? "revisiting B's leaf" : "staying on A's branch";
    test(`notes before and after B cannot hide a model change when ${path}`, (t) =>
      hiddenHook(t, revisit, "notes"));
    test(`completing D while B waits cannot reset B's model check when ${path}`, (t) =>
      hiddenHook(t, revisit, "interpose"));
  }

  test("a later failure handler can start B before Pi clears A's controller again", async (t) => {
    const held = Promise.withResolvers();
    const release = Promise.withResolvers();
    let b;
    const producer = (pi) => {
      pi.on("session_before_compact", async ({ customInstructions }) => {
        if (customInstructions === "B") {
          held.resolve();
          await release.promise;
        } else if (customInstructions === "C") {
          release.resolve();
          await b;
        }
      });
    };
    const later = (pi) => {
      pi.on("session_before_compact", ({ customInstructions }) => {
        if (customInstructions === "A") return { cancel: true };
      });
      pi.on("session_compact_failed", async () => {
        f.append();
        b = f.session.compact("B");
        await held.promise;
      });
    };
    const f = await fixture(t, true, producer, { later });
    const { requests } = nativeResponses(t, f, 1);
    await assert.rejects(f.compact("A"), /cancelled/);
    assert.equal(f.session.isIdle, true);
    await f.session.setModel(f.main.getModel("next"));
    f.append();
    await finishDuringC(f.session, b, "native");
    assert.deepEqual(requests, [["chat", "low"]]);
    assert.deepEqual(f.samples(), []);
  });

  async function observedOverlap(t, reload, hideEntryCount = false) {
    let now = 0;
    t.mock.method(performance, "now", () => now);
    const producer = (pi) => {
      pi.on("session_before_compact", (event, ctx) => {
        if (reload || event.customInstructions !== "B") return;
        const handBack = announce(pi, event, ctx);
        now = 9000;
        handBack();
      });
    };
    const f = await fixture(t, false, producer, { hideEntryCount });
    const { main, session, reader, append, compact, samples } = f;
    const bStarted = Promise.withResolvers();
    const cStarted = Promise.withResolvers();
    const clocks = [];
    const requests = [];
    main.setResponses([
      async (_, _options, _state, model) => {
        requests.push(model.id);
        await bStarted.promise;
        now = 10000;
        clocks.push(reader.progress()?.duration);
        return ai.fauxAssistantMessage("summary from A");
      },
      async (_, _options, _state, model) => {
        requests.push(model.id);
        bStarted.resolve();
        await cStarted.promise;
        now = 12000;
        clocks.push(f.reader.progress()?.duration);
        return ai.fauxAssistantMessage("B");
      },
      async (_, _options, _state, model) => {
        requests.push(model.id);
        cStarted.resolve();
        await b;
        return ai.fauxAssistantMessage("C");
      },
    ]);
    const a = compact("A");
    const b = compact("B");
    assert.equal((await Promise.race([a, b])).summary, "summary from A");
    assert.equal(session.isIdle, true);
    if (reload) {
      await session.reload();
      assert.notEqual(f.reader, reader);
      await session.setModel(main.getModel("next"));
    }
    append();
    await finishDuringC(session, b, "B");
    assert.deepEqual(requests, ["chat", "chat", reload ? "next" : "chat"]);
    if (!reload) assert.deepEqual(clocks, ["1s", "2s"], "A finishes on B's clock and B on C's");
    assert.deepEqual(samples(), []);
  }

  test("overlapping compactions skip native samples even after Pi reports idle", (t) =>
    observedOverlap(t, false));
  test("a late native result cannot train the new model across session.reload()", (t) =>
    observedOverlap(t, true));
  test("reload preserves overlap evidence without getEntryCount", (t) =>
    observedOverlap(t, true, true));
});
