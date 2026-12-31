// Real footer composition with synthetic SDK data and an in-memory TUI.
// No session files, credentials, real provider calls or terminal interaction.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { withTestFooter } from "../../support/footer-recipe.mjs";
import { stripVTControlCharacters } from "node:util";
import { resolve, join } from "node:path";
import { createJiti } from "jiti";
import { visibleWidth } from "@earendil-works/pi-tui";
import { buildSessionProjection, Theme } from "@earendil-works/pi-coding-agent";
import { APPROVAL_INDICATOR, HEALTH_INDICATOR } from "../../../src/shared/overlay-protocol.mjs";

import { STATS_SOURCE_ATTACH } from "../../../src/shared/stats-protocol.mjs";
import {
  fixtureWorkspace,
  isolateFixtureAgentDir,
  widgetSetter,
} from "../../../scripts/checks/ui-fixture.mjs";

if (process.argv[2] !== "--worker") {
  test("context footer shares SDK totals and pins without provider or credential IO", () => {
    const run = spawnSync(process.execPath, [import.meta.filename, "--worker"], {
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.ifError(run.error);
    assert.equal(run.signal, null, run.stderr);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /PASS: context footer integration/);
  });
} else {
  const runWorker = async () => {
    isolateFixtureAgentDir();
    const root = resolve(import.meta.dirname, "../../..");
    const importStats = async () => {
      const { registerStats } = await createJiti(import.meta.url, { moduleCache: false }).import(
        join(root, "packages/lantern/stats.ts"),
      );
      return { default: (pi) => registerStats(pi) };
    };
    let statsFactory;
    let statsFixture;
    let statsGeneration = 0;
    const importFooter = async () => {
      const j = createJiti(import.meta.url, { moduleCache: false });
      const { registerFooter, registerLanternSettings } = await j.import(
        join(root, "packages/lantern/footer.ts"),
      );
      const { registerMonitoring } = await j.import(join(root, "packages/lantern/monitoring.ts"));
      return {
        default: (pi) =>
          registerLanternSettings(pi, (s) =>
            registerFooter(pi, registerMonitoring(pi), withTestFooter(s)),
          ),
      };
    };
    let { default: extension } = await importFooter();
    let handlers, events, commands;
    // Each call registers a genuinely fresh footer factory. Replacement also tests
    // module re-evaluation, matching the SDK loader's moduleCache:false setting.
    const registerFooterFactory = () => {
      handlers = new Map();
      events = new Map();
      commands = new Map();
      extension({
        on: (name, handler) => subscribe(handlers, name, handler),
        registerCommand: (name, command) => commands.set(name, command),
        events: { on: (name, handler) => subscribe(events, name, handler), emit: broadcast },
      });
    };
    const subscribe = (map, event, handler) => {
      const rows = map.get(event) ?? [];
      rows.push(handler);
      map.set(event, rows);
      return () =>
        map.set(
          event,
          (map.get(event) ?? []).filter((h) => h !== handler),
        );
    };
    let hostIdle = true;
    let hostIdleReads = 0;
    const emit = async (event, payload = {}) => {
      if (event === "session_before_compact") {
        hostIdle = false;
        payload = {
          signal: new AbortController().signal,
          branchEntries: entries.slice(),
          ...payload,
        };
      }
      if (["session_compact", "session_compact_failed", "session_start"].includes(event))
        hostIdle = true;
      for (const handler of [...(handlers.get(event) ?? [])]) await handler(payload, ctx);
    };
    const broadcast = (event, payload) => {
      for (const handler of [...(events.get(event) ?? [])]) handler(payload);
    };
    const notifications = [],
      overlays = [];
    let footer,
      renders = 0,
      totalReads = 0,
      projectionReads = 0;
    const widgets = new Map();
    let currentUsage = { tokens: 357421, contextWindow: 500000, percent: 71.4842 };
    let sessionGeneration = 0;
    let focused;
    const theme = new Theme(
      {
        accent: "#8fb9f1",
        text: "#cbd4df",
        muted: "#7b899c",
        dim: "#3c4859",
        success: "#92bf99",
        warning: "#d7b778",
        error: "#d48e91",
        borderAccent: "#75849a",
        borderMuted: "#475469",
        thinkingXhigh: "#8fb9f1",
      },
      { userMessageBg: "#191e26", selectedBg: "#344254" },
      "truecolor",
      { appearance: "dark" },
    );
    const tui = {
      mode: "fullscreen",
      terminal: { rows: 36, columns: 160 },
      render: () => [],
      requestRender() {
        renders++;
      },
      getFocusedComponent: () => focused,
      get overlayStack() {
        return overlays.filter((item) => item.alive);
      },
      showOverlay(component, options) {
        const item = { component, options, alive: true, preFocus: focused };
        const handle = {
          hide() {
            if (!item.alive) return;
            item.alive = false;
            if (focused === component) focused = item.preFocus;
          },
          focus() {
            if (item.alive && options.visible?.() !== false) focused = component;
          },
          unfocus() {
            if (focused === component) focused = item.preFocus;
          },
          isFocused: () => focused === component,
          isHidden: () => !item.alive,
        };
        item.handle = handle;
        overlays.push(item);
        if (!options.nonCapturing && options.visible?.() !== false) focused = component;
        return handle;
      },
    };
    const usage = {
      input: 100,
      output: 80,
      cacheRead: 2000,
      cacheWrite: 0,
      reasoning: 50,
      totalTokens: 2180,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    const entries = [
      {
        type: "message",
        id: "system",
        parentId: null,
        timestamp: "2026-01-01T00:00:00Z",
        message: {
          role: "system",
          content: "RAW_UNSENT_SYSTEM",
          sections: {},
          toolsAdded: [
            {
              name: "read",
              description: "Read a file",
              parameters: { type: "object", properties: {} },
            },
          ],
          timestamp: 0,
        },
      },
      {
        type: "message",
        id: "user",
        parentId: "system",
        timestamp: "2026-01-01T00:00:01Z",
        message: { role: "user", content: "PRIVATE_USER_BODY", timestamp: 1 },
      },
      {
        type: "message",
        id: "assistant",
        parentId: "user",
        timestamp: "2026-01-01T00:00:02Z",
        message: {
          role: "assistant",
          provider: "synthetic",
          api: "openai-responses",
          model: "fixture-model",
          stopReason: "toolUse",
          content: [
            { type: "text", text: "PRIVATE_ASSISTANT_BODY" },
            {
              type: "thinking",
              thinking: "PRIVATE_REASONING_BODY",
              thinkingSignature: "OPAQUE_NOT_A_REAL_SIGNATURE",
            },
            { type: "toolCall", id: "call", name: "read", arguments: { path: "docs/fixture.md" } },
          ],
          usage,
          timestamp: 2,
        },
      },
      {
        type: "message",
        id: "result",
        parentId: "assistant",
        timestamp: "2026-01-01T00:00:03Z",
        message: {
          role: "toolResult",
          toolCallId: "call",
          toolName: "read",
          content: [{ type: "text", text: "PRIVATE_RESULT_BODY" }],
          details: { password: "PRIVATE_DETAIL" },
          timestamp: 3,
        },
      },
    ];
    const statuses = [
      [APPROVAL_INDICATOR, "approval: manual"],
      [HEALTH_INDICATOR, "●"],
    ];
    const ctx = {
      cwd: fixtureWorkspace(),
      isProjectTrusted: () => true,
      isIdle() {
        hostIdleReads++;
        return hostIdle;
      },
      hasUI: true,
      mode: "tui",
      thinkingLevel: "high",
      model: {
        provider: "synthetic",
        id: "fixture-model",
        api: "openai-responses",
        reasoning: true,
        contextWindow: 500000,
      },
      modelRegistry: {
        isUsingOAuth: () => false,
        getProvider: () => undefined,
        getApiKeyAndHeaders() {
          throw new Error("Context display must never resolve auth");
        },
      },
      getSystemPrompt: () => "RUNTIME_EFFECTIVE_SYSTEM",
      getContextUsage() {
        totalReads++;
        return { ...currentUsage };
      },
      sessionManager: {
        getSessionId: () => `synthetic-context-footer-${sessionGeneration}`,
        getLeafId: () => entries.at(-1)?.id,
        getEntryCount: () => entries.length,
        getEntry: (id) => entries.find((entry) => entry.id === id),
        getEntries: () => entries,
        getBranch: () => entries,
        buildSessionProjection() {
          projectionReads++;
          return buildSessionProjection(entries, entries.at(-1)?.id);
        },
      },
      ui: {
        theme,
        notify(message) {
          notifications.push(message);
        },
        setWidget: widgetSetter(widgets, tui, theme),
        setFooter(factory) {
          footer?.dispose();
          footer = factory?.(tui, theme, {
            getGitBranch: () => "main",
            getExtensionStatuses: () => statuses,
            onBranchChange: () => () => {},
          });
        },
      },
    };
    // Stands in for Pi's editor.
    const editor = { editor: true, getText: () => "", setText() {} };
    focused = editor;
    const originalFetch = globalThis.fetch;
    const originalPerformance = globalThis.performance;
    const originalSetInterval = globalThis.setInterval,
      originalClearInterval = globalThis.clearInterval,
      originalSetTimeout = globalThis.setTimeout,
      originalClearTimeout = globalThis.clearTimeout;
    const timers = new Map();
    let clock = 0;
    globalThis.performance = { now: () => clock };
    const fakeTimer = (callback, milliseconds, once) => {
      const handle = {
        unref() {
          timer.unrefed = true;
        },
      };
      const timer = {
        milliseconds,
        unrefed: false,
        callback() {
          if (once) timers.delete(handle);
          callback();
        },
      };
      timers.set(handle, timer);
      return handle;
    };
    globalThis.setInterval = (callback, milliseconds) => fakeTimer(callback, milliseconds, false);
    globalThis.clearInterval = (handle) => timers.delete(handle);
    globalThis.setTimeout = (callback, milliseconds, ...args) =>
      // Leave deferred overlay remounts on their normal zero-delay task.
      milliseconds === 0
        ? originalSetTimeout(callback, milliseconds, ...args)
        : fakeTimer(() => callback(...args), milliseconds, true);
    globalThis.clearTimeout = (handle) => {
      if (!timers.delete(handle)) originalClearTimeout(handle);
    };
    const scheduledTimer = () => {
      assert.equal(timers.size, 1, "one compaction timer is scheduled");
      return timers.values().next().value;
    };
    const fireTimer = () => scheduledTimer().callback();
    globalThis.fetch = () => {
      throw new Error("Context UI must not fetch");
    };
    const plain = (text) => stripVTControlCharacters(text);
    const paintFooter = (width = 160) => {
      const lines = footer.render(width);
      assert.equal(lines.length, 1);
      assert(visibleWidth(plain(lines[0])) <= width);
      return plain(lines[0]);
    };
    const live = () => overlays.filter((o) => o.alive);
    const paintPanel = (item) => item.component.render(item.options.width).map(plain).join("\n");
    const assertNoProgress = (text) => {
      assert.doesNotMatch(text, /[⠛⠶⣤⣀⢀⠠⠐⠘⠙]|≈\d+%|\d+s\b/);
    };
    const clickContext = () => {
      const line = paintFooter();
      const index = line.indexOf("357k/500k");
      assert(index >= 0, line);
      footer.handleMouse({
        type: "click",
        button: "left",
        x: visibleWidth(line.slice(0, index)) + 1,
        y: 0,
      });
    };
    const previousSummary = {
      preparation: { tokensBefore: 357421, previousSummary: "PREVIOUS_SUMMARY" },
      branchEntries: [
        { type: "compaction", summary: "PREVIOUS_SUMMARY", usage: { output: 9000 } },
        entries.at(-1),
      ],
      reason: "threshold",
    };
    const reportedSummary = (output = 9000) => ({
      fromExtension: false,
      compactionEntry: { type: "compaction", summary: "REPORTED_SUMMARY", usage: { output } },
    });
    const complete = async ({ compactionEntry, fromExtension }, reported = compactionEntry) => {
      // Simulate the save, then restore the same pre-compaction journal for the next scenario.
      entries.push({
        ...compactionEntry,
        id: "saved",
        parentId: entries.at(-1).id,
        fromHook: fromExtension,
      });
      try {
        await emit("session_compact", { fromExtension, compactionEntry: reported });
      } finally {
        entries.pop();
      }
    };
    const replaceFooterFactory = async (reloadModule = false) => {
      const oldHandlers = handlers,
        oldEvents = events,
        oldCommands = commands,
        oldFooter = footer,
        oldTimer = timers.values().next().value;
      await emit("session_shutdown");
      assert.equal(timers.size, 0, "old factory shutdown clears its active timer");
      oldFooter.dispose();
      assert.equal(live().length, 0, "old factory panels are disposed before replacement");
      footer = undefined;
      sessionGeneration++;
      if (reloadModule) {
        const oldExtension = extension;
        ({ default: extension } = await importFooter());
        assert.notEqual(
          extension,
          oldExtension,
          "uncached Jiti import re-evaluates the footer module",
        );
      }
      registerFooterFactory();
      assert.notEqual(handlers, oldHandlers);
      assert.notEqual(events, oldEvents);
      assert.notEqual(commands, oldCommands);
      await emit("session_start");
      assert.notEqual(footer, oldFooter);
      const beforeOldWakeup = renders;
      const beforeOldPoll = hostIdleReads;
      oldTimer?.callback();
      assert.equal(renders, beforeOldWakeup, "a retired factory timer cannot repaint");
      assert.equal(hostIdleReads, beforeOldPoll, "a retired factory timer cannot poll host idle");
      assert.equal(timers.size, 0, "fresh factory inherits no active observation or timer");
      assert.equal(live().length, 0, "fresh factory inherits no pinned UI");
      assertNoProgress(paintFooter());
    };
    // Separate registrations and a headless context exercise Stats' real event
    // binding without adding its UI refresh interval to the footer timer counts.
    const registerStatsFactory = async (reloadModule = false) => {
      if (!statsFactory || reloadModule) {
        const previous = statsFactory;
        ({ default: statsFactory } = await importStats());
        if (previous)
          assert.notEqual(statsFactory, previous, "Stats module is genuinely re-evaluated");
      }
      const bindings = new Map(),
        channels = new Map(),
        registeredCommands = new Map();
      const sessionId = `synthetic-stats-${statsGeneration++}`;
      let retired = false,
        retiredReads = 0,
        uiCalls = 0;
      const context = new Proxy(
        {
          ...ctx,
          hasUI: false,
          mode: "rpc",
          sessionManager: { getSessionId: () => sessionId },
          ui: {
            setStatus: () => uiCalls++,
            setWidget: () => uiCalls++,
            notify: () => uiCalls++,
          },
        },
        {
          get(target, key, receiver) {
            if (retired) {
              retiredReads++;
              throw new Error("Retired Stats context must not be read");
            }
            return Reflect.get(target, key, receiver);
          },
        },
      );
      const send = async (event, payload = {}) => {
        for (const callback of [...(bindings.get(event) ?? [])]) await callback(payload, context);
      };
      const publish = (event, payload) => {
        for (const callback of [...(channels.get(event) ?? [])]) callback(payload);
      };
      statsFactory({
        on: (event, callback) => subscribe(bindings, event, callback),
        registerCommand: (name, command) => registeredCommands.set(name, command),
        events: { on: (event, callback) => subscribe(channels, event, callback), emit: publish },
      });
      const beforeTimers = timers.size;
      await send("session_start");
      assert.equal(timers.size, beforeTimers, "headless Stats owns no refresh timer");
      assert.equal(uiCalls, 0, "headless Stats initialization does not paint UI");
      return {
        context,
        send,
        publish,
        sessionId,
        async shutdown() {
          if (retired) return;
          // Keep callbacks the SDK could already have copied for dispatch. Removing
          // subscriptions alone is insufficient: these old closures must be inert.
          const stale = [...bindings].filter(([name]) => !name.startsWith("session_"));
          const staleChannels = [...channels];
          const beforeShutdownTimers = timers.size;
          await send("session_shutdown");
          assert.equal(timers.size, beforeShutdownTimers, "Stats teardown preserves footer timers");
          assert([...channels.values()].every((rows) => rows.length === 0));
          retired = true;
          const beforeUI = uiCalls;
          for (const [name, callbacks] of stale) {
            const payload =
              name === "message_end"
                ? { message: mainResponse(999999) }
                : { assistantMessageEvent: { type: "text_delta", delta: "STALE" } };
            for (const callback of callbacks) await callback(payload, context);
          }
          for (const [, callbacks] of staleChannels) {
            for (const callback of callbacks) callback({ sessionId, sourceId: "stale-source" });
          }
          await registeredCommands.get("alehouse-stats").handler("", context);
          assert.equal(retiredReads, 0, "old Stats callbacks no longer consult session/context");
          assert.equal(uiCalls, beforeUI, "old Stats callbacks retain no live UI activity");
          assert.equal(
            timers.size,
            beforeShutdownTimers,
            "old Stats callbacks cannot rearm timers",
          );
        },
      };
    };
    const throughputHistory = () =>
      globalThis[Symbol.for("pi-alehouse:lantern:compaction-history:v1")];
    const assertSharedHistoryData = () => {
      const history = throughputHistory();
      assert.deepEqual(Object.keys(history).sort(), ["compaction", "response"]);
      for (const samples of [history.compaction, history.response]) {
        assert(Array.isArray(samples));
        assert(samples.length <= 64, "each source stays globally bounded");
        const counts = new Map();
        for (const sample of samples) {
          assert.deepEqual(
            Object.keys(sample).sort(),
            ["elapsedMs", "modelKey", "outputTokens"],
            "history contains throughput metadata only, never UI/session references",
          );
          assert.equal(typeof sample.modelKey, "string");
          for (const value of [sample.outputTokens, sample.elapsedMs]) {
            assert(typeof value === "number" && Number.isFinite(value) && value > 0);
          }
          counts.set(sample.modelKey, (counts.get(sample.modelKey) ?? 0) + 1);
        }
        assert(
          [...counts.values()].every((count) => count <= 8),
          "each model history stays bounded per source",
        );
      }
    };
    const mainResponse = (output = 100, extra = {}) => ({
      role: "assistant",
      provider: "synthetic",
      api: "openai-responses",
      model: "main-baseline-regression",
      responseModel: "provider-response-alias",
      thinkingLevel: "high",
      stopReason: "stop",
      usage: { ...usage, output },
      ...extra,
    });
    const ordinaryResponse = async (output, elapsedMs, extra = {}) => {
      await statsFixture.send("agent_start");
      await statsFixture.send("turn_start");
      clock += elapsedMs;
      await statsFixture.send("message_end", { message: mainResponse(output, extra) });
      await statsFixture.send("agent_settled");
    };
    try {
      registerFooterFactory();
      await emit("session_start");
      const beforeInitial = projectionReads;
      const reads = totalReads;
      assert.match(paintFooter(), /357k\/500k/);
      assert.equal(totalReads, reads + 1, "first footer paint reads one SDK total");
      for (let frame = 0; frame < 100; frame++) paintFooter();
      assert.equal(totalReads, reads + 1, "idle animation frames reuse the SDK total");
      assert.equal(
        projectionReads,
        beforeInitial,
        "closed context panels do not materialize their tables",
      );
      clickContext();
      assert.equal(live().length, 1, "context click opens exactly the context panel");
      let contextPanel = live()[0];
      assert.equal(focused, editor, "click-to-pin does not take the editor keyboard");
      const beforePanelRead = totalReads;
      const firstPanel = paintPanel(contextPanel);
      assert.equal(totalReads, beforePanelRead, "panel uses its footer frame's captured SDK total");
      assert.match(firstPanel, /Context/);
      assert.match(firstPanel, /357k\s*\/\s*500k/);
      assert.match(firstPanel, /≈|estimate/i);
      assert.doesNotMatch(firstPanel, /PRIVATE_|RAW_UNSENT|RUNTIME_EFFECTIVE|OPAQUE_NOT/);
      const toolsTab = firstPanel.split("\n")[0].indexOf("Tools");
      assert(toolsTab >= 0);
      contextPanel.component.handleMouse({
        type: "click",
        button: "left",
        x: toolsTab,
        y: 0,
        width: contextPanel.options.width,
        height: 9,
      });
      const filtered = paintPanel(contextPanel);
      assert.match(filtered, /357k\s*\/\s*500k/);
      assert.match(filtered, /read/);
      assert.doesNotMatch(
        filtered.split("\n").slice(3, -1).join("\n"),
        /Effective system prompt|User message/,
      );
      assert.equal(focused, editor, "tab clicks keep editor focus and the pinned panel");
      contextPanel.component.handleMouse({
        type: "click",
        button: "left",
        x: 4,
        y: 0,
        width: contextPanel.options.width,
        height: 9,
      });
      paintPanel(contextPanel);
      const cachedReads = projectionReads;
      paintFooter();
      paintPanel(contextPanel);
      paintPanel(contextPanel);
      assert.equal(
        projectionReads,
        cachedReads,
        "idle repaint and width queries reuse one context collection",
      );

      // The Cost panel remains a separate pinned stack member.
      const line = paintFooter();
      const up = line.indexOf("↑");
      assert(up >= 0);
      footer.handleMouse({
        type: "click",
        button: "left",
        x: visibleWidth(line.slice(0, up)) + 1,
        y: 0,
      });
      assert.equal(live().length, 2, "Cost and Context can stay pinned together");
      assert.equal(live()[0], contextPanel);
      for (const item of live()) item.component.render(item.options.width);
      assert.equal(live()[0].options.width, live()[1].options.width, "one shared column width");

      await commands.get("alehouse-context").handler("", ctx);
      assert.equal(
        focused,
        contextPanel.component,
        "slash command focuses the existing context panel",
      );
      assert.equal(live().length, 2, "focus does not duplicate the panel");
      // Pi shows a confirm in the editor's place: it takes the keyboard.
      focused = { render: () => ["Allow?"], invalidate() {}, handleInput() {} };
      assert.equal(contextPanel.options.visible(), false, "context steps aside for the dialog");
      focused = editor;
      assert.equal(contextPanel.options.visible(), true, "and returns after it");
      assert(contextPanel.alive, "in the same mount");

      currentUsage = { tokens: 400123, contextWindow: 500000, percent: 80.0246 };
      await emit("message_end", {});
      assert.match(paintFooter(), /400k\/500k/);
      assert.match(paintPanel(contextPanel), /400k\s*\/\s*500k/);
      assert(projectionReads > cachedReads, "content changes invalidate the collected table");

      // Only compaction-start captures the snapshot; there is no synthetic token decline.
      currentUsage = { tokens: 357421, contextWindow: 500000, percent: 71.4842 };
      await emit("before_agent_start", {
        systemPromptOptions: { forceSystemPrompt: "RUNTIME_EFFECTIVE_SYSTEM" },
      });
      await emit("session_before_compact", {
        preparation: { tokensBefore: 357421 },
        reason: "manual",
      });
      assert.equal(scheduledTimer().milliseconds, 125, "first wakeup targets the 125ms boundary");
      assert(scheduledTimer().unrefed, "animation does not hold the process open");
      const frozenReads = projectionReads;
      // A later projection change before the first paint cannot rewrite the frozen composition.
      entries.push({
        type: "branch_summary",
        id: "post-start",
        parentId: "result",
        timestamp: "2026-01-01T00:00:04Z",
        summary: "POST_START_NOT_IN_FROZEN_SNAPSHOT",
        fromId: "result",
      });
      clock += 10000;
      currentUsage = { tokens: 10000, contextWindow: 500000, percent: 2 };
      const compacting = paintFooter();
      assert.ok(compacting.includes("357k/500k   ::   10s"), compacting);
      fireTimer(); // A delayed initial wakeup realigns at the 10s boundary.
      clock += 124.5;
      const beforeEarlyTick = renders;
      const beforeIdlePoll = hostIdleReads;
      fireTimer();
      assert.equal(renders, beforeEarlyTick, "an early wakeup does not request a repaint");
      assert.equal(hostIdleReads, beforeIdlePoll + 1, "a wakeup polls host idle exactly once");
      assert.equal(scheduledTimer().milliseconds, 1, "retry a fractional remainder after 1ms");
      assert.equal(paintFooter(), compacting, "an early wakeup retains the same painted row");

      for (const [advance, delay, text] of [
        [0.5, 125, "357k/500k   ..   10s"],
        [125, 125, "357k/500k   ..   10s"],
        [267, 108, "357k/500k -    - 10s"],
        [233, 125, "357k/500k ------ 10s"],
        [250, 125, "357k/500k [====] 11s"],
      ]) {
        clock += advance;
        const beforeTick = renders;
        fireTimer();
        assert.equal(renders, beforeTick + 1, "each new frame requests a repaint");
        assert.equal(
          scheduledTimer().milliseconds,
          delay,
          "next wakeup stays on the elapsed phase",
        );
        assert(scheduledTimer().unrefed, "every rearmed timeout remains unref'ed");
        assert.ok(paintFooter().includes(text), `footer paints ${text}`);
      }
      const frozenPanel = paintPanel(contextPanel);
      assert.match(frozenPanel, /█+░+ 357k\/500k · ⠐ 11s/);
      assert.doesNotMatch(frozenPanel.split("\n")[0], /Summary/);
      assert.equal(
        projectionReads,
        frozenReads,
        "composition froze synchronously in the start hook",
      );
      entries.pop();
      currentUsage = { tokens: null, contextWindow: 500000, percent: null };
      const completedTimer = scheduledTimer();
      await emit("session_compact", {});
      assert.equal(timers.size, 0);
      const afterCompletion = renders;
      completedTimer.callback();
      assert.equal(timers.size, 0, "a completed timer cannot rearm");
      assert.equal(renders, afterCompletion, "a completed timer cannot repaint");
      assert.match(paintFooter(), /\?\/500k/);
      assertNoProgress(paintFooter() + paintPanel(contextPanel));
      assert.doesNotMatch(paintPanel(contextPanel), /0\.0%/);

      // A stalled or invalid clock must not spin near a fractional boundary.
      const signal = new AbortController().signal;
      await emit("session_before_compact", { ...previousSummary, signal });
      const cadenceStart = clock;
      clock += 249.5;
      fireTimer();
      assert.equal(scheduledTimer().milliseconds, 1);
      fireTimer();
      assert.equal(scheduledTimer().milliseconds, 125, "a stalled clock backs off");
      clock = NaN;
      fireTimer();
      assert.equal(scheduledTimer().milliseconds, 125, "an unavailable clock backs off");
      clock = cadenceStart + 249;
      fireTimer();
      assert.equal(scheduledTimer().milliseconds, 125, "a regressed clock backs off");
      clock = cadenceStart + 400;
      fireTimer();
      const replacedTimer = scheduledTimer();
      assert.equal(replacedTimer.milliseconds, 100, "clock recovery restores the elapsed phase");
      // Replace the clock on the same compaction, without overlapping two native requests.
      broadcast("pi-alehouse:lantern:compaction-progress:v1", {
        kind: "start",
        sessionId: ctx.sessionManager.getSessionId(),
        signal,
        attemptId: "replacement",
        target: { ...ctx.model, thinkingLevel: ctx.thinkingLevel },
      });
      const replacementTimer = scheduledTimer();
      assert.notEqual(replacementTimer, replacedTimer);
      assert.equal(replacementTimer.milliseconds, 125, "a new start resets the animation epoch");
      const beforeStaleWakeup = renders;
      const beforeStalePoll = hostIdleReads;
      replacedTimer.callback();
      assert.equal(scheduledTimer(), replacementTimer, "stale work cannot replace the new timer");
      assert.equal(renders, beforeStaleWakeup);
      assert.equal(hostIdleReads, beforeStalePoll);
      clock += 250;
      fireTimer();
      const rearmedTimer = scheduledTimer();
      const pollsAfterWakeup = hostIdleReads;
      replacementTimer.callback();
      assert.equal(scheduledTimer(), rearmedTimer, "a consumed callback cannot rearm twice");
      assert.equal(hostIdleReads, pollsAfterWakeup, "a consumed callback cannot double-poll idle");
      await emit("session_compact_failed", { aborted: true });
      assert.equal(timers.size, 0);

      for (const aborted of [true, false]) {
        currentUsage = { tokens: 357421, contextWindow: 500000, percent: 71.4842 };
        await emit("session_before_compact", {
          preparation: { tokensBefore: 357421 },
          reason: "manual",
        });
        clock += 2000;
        assert.equal(timers.size, 1);
        currentUsage = { tokens: 10000, contextWindow: 500000, percent: 2 };
        await emit("session_compact_failed", { aborted });
        assert.equal(timers.size, 0, "active failure/cancel retires the animation timer");
        assert.match(paintFooter(), /10k\/500k ░░░░░░ 2%/);
        assert.match(paintPanel(contextPanel), /10k\/500k 2%/);
        assertNoProgress(paintFooter() + paintPanel(contextPanel));
      }
      // Pinned Pi can report before:first, failed:first, before:second, then
      // become idle without any terminal hook. Recover the line and pinned panel.
      currentUsage = { tokens: 357421, contextWindow: 500000, percent: 71.4842 };
      const samplesBeforeRecovery = throughputHistory().compaction.length;
      const manual = { ...previousSummary, reason: "manual" };
      await emit("session_before_compact", manual);
      await emit("session_compact_failed", { reason: "manual", aborted: true });
      await emit("session_before_compact", manual);
      currentUsage = { tokens: 10000, contextWindow: 500000, percent: 2 };
      clock += 1000;
      fireTimer();
      assert.match(paintFooter(), /357k\/500k/);
      assert.match(paintPanel(contextPanel), /357k\s*\/\s*500k/);
      await emit("agent_settled", { aborted: true });
      assert.equal(timers.size, 1, "agent settlement alone is not compaction completion");
      hostIdle = true;
      clock += 250;
      fireTimer();
      assert.equal(timers.size, 0, "idle retires the orphan animation");
      assert.match(paintFooter(), /10k\/500k ░░░░░░ 2%/);
      assert.match(paintPanel(contextPanel), /10k\/500k 2%/);
      assertNoProgress(paintFooter() + paintPanel(contextPanel));
      // A terminal hook that can no longer be paired with reliable timing can't train.
      await emit("session_compact", reportedSummary());
      assert.equal(throughputHistory().compaction.length, samplesBeforeRecovery);

      await emit("session_before_compact", manual);
      await emit("input", { text: "queued", source: "interactive" });
      assert.equal(timers.size, 1, "busy input does not thaw an ongoing compaction");
      hostIdle = true;
      await emit("input", { text: "new turn", source: "interactive" });
      assert.equal(timers.size, 0, "input preflight sees idle before the new run becomes busy");
      assertNoProgress(paintFooter() + paintPanel(contextPanel));
      await emit("session_compact_failed", { aborted: true }); // Late end before the next case.

      // A new run can begin without input preflight or an idle animation tick.
      // Only its confirmed-idle settlement should retire the orphaned observation.
      currentUsage = { tokens: 357421, contextWindow: 500000, percent: 71.4842 };
      await emit("message_start", { message: mainResponse() });
      assert.equal(focused, editor, "the dialog left the pin passive");
      paintPanel(contextPanel);
      contextPanel.component.handleInput("n");
      assert.doesNotMatch(paintPanel(contextPanel), /replay: observed/);
      await commands.get("alehouse-context").handler("", ctx);
      assert.equal(focused, contextPanel.component);
      paintPanel(contextPanel);
      contextPanel.component.handleInput("n"); // inspect the panel's replay attribution
      assert.match(paintPanel(contextPanel), /replay: observed/);
      await emit("session_before_compact", manual);
      hostIdle = undefined;
      await emit("agent_settled", { aborted: true });
      hostIdle = false;
      await emit("before_agent_start");
      await emit("agent_start");
      await emit("message_start", { message: mainResponse() }); // active request, not a settled route
      currentUsage = { tokens: 10000, contextWindow: 500000, percent: 2 };
      clock += 100; // no timer callback
      assert.ok(paintFooter().includes("357k/500k -    - 0s"));
      const pendingPanel = paintPanel(contextPanel);
      assert.match(pendingPanel, /357k\/500k · ⠛ 0s/);
      assert.equal(timers.size, 1, "unknown settlement and busy start do not thaw the snapshot");
      hostIdle = true;
      await emit("agent_settled", { aborted: true });
      assert.equal(timers.size, 0, "settlement itself cancels the pending refresh");
      const settledFooter = paintFooter(),
        settledPanel = paintPanel(contextPanel);
      assert.match(settledFooter, /10k\/500k/);
      assert.match(settledPanel, /10k\s*\/\s*500k/);
      assert.match(
        settledPanel,
        /replay: selected/,
        "the unfinished request is no longer observed",
      );
      assertNoProgress(settledFooter + settledPanel);
      contextPanel.component.handleInput("\x1b"); // leave the note, keep the context panel pinned
      contextPanel.handle.unfocus();
      assert.equal(focused, editor);
      await emit("session_compact", reportedSummary()); // late, no reliable start remains
      await emit("session_before_compact", previousSummary);
      assert.doesNotMatch(
        paintFooter(),
        /≈\d+%/,
        "orphan recovery did not train the next estimate",
      );
      await emit("session_compact_failed", { aborted: true });

      // Extension-provided summaries are successful, but are not timing samples for this model.
      currentUsage = { tokens: 357421, contextWindow: 500000, percent: 71.4842 };
      for (let i = 0; i < 3; i++) {
        await emit("session_before_compact", {
          preparation: { tokensBefore: 357421 },
          reason: "manual",
        });
        clock += 10000;
        await complete({ ...reportedSummary(), fromExtension: true });
      }
      await emit("session_before_compact", {
        preparation: { tokensBefore: 357421 },
        reason: "manual",
      });
      clock += 5000;
      assert.doesNotMatch(paintFooter(), /≈\d+%/, "extension summaries cannot create a model ETA");
      await emit("session_compact_failed", { aborted: true });
      assert.equal(timers.size, 0);
      // A previous summary sizes the next output, but cannot invent throughput.
      await emit("session_before_compact", previousSummary);
      clock += 138000;
      assert.doesNotMatch(paintFooter(), /≈\d+%/, "prior summary alone cannot create an ETA");
      await emit("session_compact_failed", { aborted: true });
      for (const output of [undefined, 0, -1, NaN]) {
        await emit("session_before_compact", previousSummary);
        clock += 1000;
        const result = reportedSummary(output);
        if (output === undefined) delete result.compactionEntry.usage;
        result.compactionEntry.summary = "UNREPORTED_SUMMARY".repeat(1000);
        await complete(result);
      }
      await emit("session_before_compact", previousSummary);
      clock += 138000;
      assert.doesNotMatch(paintFooter(), /≈\d+%/, "text/invalid usage never trains throughput");
      await emit("session_compact_failed", { aborted: false });

      // Successful native compaction: 9000 / 240s = 37.5 effective output TPS.
      await emit("session_before_compact", { preparation: { tokensBefore: 357421 } });
      const tray = visibleWidth(" ↑2.1k (95.2%) ↓80 $0.000 · manual · ●");
      assert.match(
        paintFooter(tray + 4),
        /^⠛ 0s ↑/,
        "without an estimate, keep the clock when it fits",
      );
      clock += 240000;
      // Pi can report an older entry with identical summary text and different usage.
      await complete(reportedSummary(), reportedSummary(1).compactionEntry);
      assert.equal(timers.size, 0);

      await emit("session_before_compact", previousSummary);
      const regressionStart = clock;
      clock += 124.5;
      assert.ok(
        paintFooter().includes("357k/500k -    - ≈0% 0s"),
        "the trained estimate is visible before regression",
      );
      clock = regressionStart + 124;
      const beforeRegression = renders;
      fireTimer();
      assert.equal(
        renders,
        beforeRegression + 1,
        "a regressed clock repaints without a frame change",
      );
      assert.ok(
        paintFooter().includes("357k/500k -    - 0s"),
        "the same frame immediately drops the unreliable estimate",
      );
      assert.equal(scheduledTimer().milliseconds, 125, "an invalid clock waits a full frame");
      fireTimer();
      assert.equal(renders, beforeRegression + 2, "a stalled wakeup requests only one repaint");
      assert.equal(scheduledTimer().milliseconds, 125, "continued regression keeps the backoff");
      clock = regressionStart + 400;
      fireTimer();
      assert.match(
        paintFooter(),
        /357k\/500k ====== 0s/,
        "clock recovery advances the frame but cannot revive the estimate",
      );
      assert.equal(scheduledTimer().milliseconds, 100, "recovery realigns the next wakeup");
      await emit("session_compact_failed", { aborted: true });

      await emit("session_before_compact", previousSummary);
      const estimateStartedAt = clock;
      assert.match(
        paintFooter(tray + 4),
        /^≈0% {2}↑/,
        "prefer the bare estimate over a clock that fits",
      );
      assert.match(
        paintFooter(tray + 1),
        /^⠛ ↑/,
        "retain the frame if neither estimate nor clock fits",
      );
      clock += 138000;
      assert.match(paintFooter(), /357k\/500k .{6} ≈50% 2m18s/u, "estimated duration is 276s");
      assert.match(
        paintPanel(contextPanel),
        /█+░+ 357k\/500k · \p{Script=Braille} ≈50% 2m18s/u,
        "panel shares the actual-throughput ETA",
      );
      const wideColumns = tui.terminal.columns;
      const clickFooterCell = (x) => footer.handleMouse({ type: "click", button: "left", x, y: 0 });
      const clickProgressEnd = (row, progress) => {
        const start = row.indexOf(progress);
        assert(start >= 0, row);
        clickFooterCell(visibleWidth(row.slice(0, start) + progress) - 1);
      };
      for (const [elapsed, bare, duration] of [
        [262_200, "≈95%", "4m22s"],
        [275_999, "≈99%", "4m35s"],
        [276_000, "≈100%", "4m36s"],
        [278_760, "≈101%", "4m38s"],
        [345_000, "≈125%", "5m45s"],
      ]) {
        clock = estimateStartedAt + elapsed;
        const timing = `${bare} ${duration}`;
        assert.equal(
          paintFooter(tray + 5)
            .split("↑", 1)[0]
            .trimEnd(),
          bare,
        );
        if (elapsed === 276_000)
          assert.match(paintFooter(tray + 7), /^\p{Script=Braille} ≈100% ↑/u);
        tui.terminal.columns = tray + 12; // 99% fits, 100% must compact.
        const narrow = paintFooter(tui.terminal.columns);
        const fitted = elapsed < 276_000 ? timing : bare;
        assert.match(narrow, new RegExp(`\\p{Script=Braille} ${fitted} +↑`, "u"));
        assert.match(narrow, / · manual · ●$/);
        if (elapsed === 276_000) {
          const costPanel = live().find((item) => item !== contextPanel);
          assert(costPanel);
          clickProgressEnd(narrow, fitted);
          assert.deepEqual(live(), [costPanel], "the compact percent's last cell toggles context");

          tui.terminal.columns = tray + 6;
          const bareRow = paintFooter(tui.terminal.columns);
          assert.match(bareRow, /^≈100% {2}↑/);
          clickProgressEnd(bareRow, bare);
          contextPanel = live().find((item) => item !== costPanel);
          assert(contextPanel, "the bare estimate's last cell opens context");
          const firstPadding = visibleWidth(bare);
          clickFooterCell(firstPadding);
          assert.deepEqual(live(), [contextPanel], "the bare estimate's hit ends before padding");
          clickFooterCell(firstPadding); // Restore the separate Cost panel.
          const restoredCost = live().find((item) => item !== contextPanel);
          assert(restoredCost);
          clickFooterCell(0);
          assert.deepEqual(live(), [restoredCost], "the bare estimate's first cell closes context");

          tui.terminal.columns = wideColumns;
          clickProgressEnd(paintFooter(), timing);
          contextPanel = live().find((item) => item !== restoredCost);
          assert(contextPanel, "the widened duration's last cell follows repainted hit geometry");
        }
        tui.terminal.columns = wideColumns;
        assert.match(paintFooter(), new RegExp(`357k/500k .{6} ${timing} +↑`, "u"));
        assert.match(
          paintPanel(contextPanel),
          new RegExp(`357k/500k · \\p{Script=Braille} ${timing}`, "u"),
        );
      }
      await emit("session_compact_failed", { aborted: true });
      assert.equal(timers.size, 0);
      assert.match(paintFooter(), /357k\/500k ████░░ 71%/);
      assert.match(paintPanel(contextPanel), /357k\/500k 71%/);
      assertNoProgress(paintFooter() + paintPanel(contextPanel));

      // Missing usage, failures, and extension results cannot pollute a valid sample.
      for (const outcome of ["unreported", "failed", "extension"]) {
        await emit("session_before_compact", previousSummary);
        clock += 1000;
        if (outcome === "failed") await emit("session_compact_failed", { aborted: false });
        else {
          const result = reportedSummary();
          if (outcome === "unreported") {
            delete result.compactionEntry.usage;
            result.compactionEntry.summary = "UNREPORTED_SUMMARY".repeat(1000);
          } else result.fromExtension = true;
          await complete(result);
        }
        assert.equal(timers.size, 0);
      }
      await emit("session_before_compact", previousSummary);
      clock += 138000;
      assert.match(
        paintFooter(),
        /≈50% 2m18s/,
        "excluded outcomes leave actual throughput unchanged",
      );
      await emit("session_compact_failed", { aborted: true });

      for (const width of [1, 10, 20, 40, 80, 160]) paintFooter(width);

      // Real factory replacement, not another session_start on the original factory:
      // retain completed samples, but drop active timing, frozen totals and panels.
      await emit("session_before_compact", previousSummary);
      clock += 1000;
      currentUsage = { tokens: 10000, contextWindow: 500000, percent: 2 };
      assert.match(paintFooter(), /357k\/500k/, "old factory still owns its frozen total");
      await replaceFooterFactory();
      assert.match(paintFooter(), /10k\/500k/, "replacement does not inherit frozen context");
      currentUsage = { tokens: 357421, contextWindow: 500000, percent: 71.4842 };
      await emit("session_before_compact", previousSummary);
      clock += 138000;
      assert.match(
        paintFooter(),
        /≈50% 2m18s/,
        "completed history survives fresh factory registration",
      );
      await commands.get("alehouse-context").handler("", ctx);
      assert.equal(live().length, 1, "new factory can open its own context panel");
      assert.notEqual(live()[0].component, contextPanel.component);
      await replaceFooterFactory(true);

      // A second requested model has no estimate until its own native sample exists.
      const firstModel = ctx.model;
      ctx.model = { ...firstModel, id: "second-model" };
      await emit("model_select");
      await emit("session_before_compact", previousSummary);
      clock += 276000;
      assert.doesNotMatch(paintFooter(), /≈\d+%/, "another model cannot borrow completed TPS");
      clock += 204000;
      await complete(reportedSummary()); // 9000 / 480s = 18.75 TPS.
      await emit("session_before_compact", previousSummary);
      clock += 276000;
      assert.match(
        paintFooter(),
        /≈50% 4m36s/,
        "slower observed TPS predicts 552s, without a prior clamp",
      );
      await replaceFooterFactory(true);
      for (const [model, halfMs, expected] of [
        [firstModel, 138000, /≈50% 2m18s/],
        [{ ...firstModel, id: "second-model" }, 276000, /≈50% 4m36s/],
      ]) {
        ctx.model = model;
        await emit("model_select");
        await emit("session_before_compact", previousSummary);
        clock += halfMs;
        assert.match(
          paintFooter(),
          expected,
          "repeated replacement preserves isolated model history",
        );
        await emit("session_compact_failed", { aborted: true });
        assert.equal(timers.size, 0);
      }
      for (const [model, thinkingLevel] of [
        [firstModel, "low"],
        [{ ...firstModel, api: "anthropic-messages" }, "high"],
        [{ ...firstModel, api: "pi-virtual" }, "high"],
      ]) {
        ctx.model = model;
        ctx.thinkingLevel = thinkingLevel;
        await emit("model_select");
        await emit("session_before_compact", previousSummary);
        clock += 138000;
        assert.doesNotMatch(
          paintFooter(),
          /≈\d+%/,
          "API/thinking changes and virtual selections are isolated",
        );
        await emit("session_compact_failed", { aborted: true });
      }
      ctx.model = firstModel;
      ctx.thinkingLevel = "high";
      await emit("model_select");
      await emit("session_before_compact", previousSummary);
      clock += 138000;
      assert.match(paintFooter(), /≈50% 2m18s/, "original API/thinking history remains available");
      await emit("session_compact_failed", { aborted: true });

      // Ordinary foreground turns supply the fallback rate before this model has
      // ever compacted. Unequal durations distinguish weighted TPS from either
      // a median or an unweighted mean: (20 + 180) / (1s + 3s) = 50 TPS.
      const mainModel = { ...firstModel, id: "main-baseline-regression" };
      ctx.model = mainModel;
      await emit("model_select");
      statsFixture = await registerStatsFactory();
      for (let pair = 0; pair < 8; pair++) {
        await ordinaryResponse(20, 1000, { stopReason: "toolUse" });
        await ordinaryResponse(180, 3000, { stopReason: "length" });
      }
      const assertHalfEstimate = async (message, halfMs = 103500, expected = /≈50% 1m43s/) => {
        await emit("session_before_compact", previousSummary);
        clock += halfMs;
        assert.match(paintFooter(), expected, message);
        await emit("session_compact_failed", { aborted: true });
        assert.equal(timers.size, 0);
      };
      await assertHalfEstimate(
        "real Stats turns provide weighted50TPS before any native compaction",
      );
      await emit("session_before_compact", { preparation: { tokensBefore: 357421 } });
      clock += 103500;
      assert.doesNotMatch(paintFooter(), /≈\d+%/, "main TPS cannot invent a first summary's size");
      assert.match(paintFooter(), /357k\/500k ------ 1m43s/);
      await emit("session_compact_failed", { aborted: true });

      // Requested identity, not provider-reported aliases or completion-time context.
      for (const [model, thinking] of [
        [{ ...mainModel, id: "provider-response-alias" }, "high"],
        [{ ...mainModel, provider: "another-provider" }, "high"],
        [{ ...mainModel, api: "anthropic-messages" }, "high"],
        [mainModel, "low"],
        [{ ...mainModel, api: "pi-virtual" }, "high"],
      ]) {
        ctx.model = model;
        ctx.thinkingLevel = thinking;
        await emit("model_select");
        await emit("session_before_compact", previousSummary);
        clock += 103500;
        assert.doesNotMatch(paintFooter(), /≈\d+%/, "requested provider/id/API/thinking is exact");
        await emit("session_compact_failed", { aborted: true });
      }
      ctx.model = mainModel;
      ctx.thinkingLevel = "high";
      await emit("model_select");
      const previousMainTail = throughputHistory().response.at(-1);
      await statsFixture.send("agent_start");
      await statsFixture.send("turn_start");
      statsFixture.context.model = { ...mainModel, id: "changed-after-request-start" };
      statsFixture.context.thinkingLevel = "low";
      clock += 1000;
      await statsFixture.send("message_end", { message: mainResponse(20) });
      await statsFixture.send("agent_settled");
      statsFixture.context.model = mainModel;
      statsFixture.context.thinkingLevel = "high";
      const capturedMain = throughputHistory().response.at(-1);
      assert.notEqual(capturedMain, previousMainTail, "successful response emitted one new sample");
      assert.deepEqual(capturedMain, {
        modelKey: JSON.stringify([mainModel.provider, mainModel.id, mainModel.api, "high"]),
        outputTokens: 20,
        elapsedMs: 1000,
      });
      await assertHalfEstimate(
        "request-start identity survives a context change before message_end",
      );

      // Bad responses cannot displace valid main samples. Nor may uncorrelated
      // warming events or attached-source observations enter the throughput pool.
      for (const stopReason of ["error", "aborted", "unknown"]) {
        await ordinaryResponse(999999, 1000, { stopReason });
      }
      for (const output of [0, -1, NaN, Infinity, "1000000"]) {
        await ordinaryResponse(output, 1000);
      }
      await ordinaryResponse(999999, 0);
      await ordinaryResponse(100, 1000, { usage: undefined });
      for (const mismatch of [
        { model: "different-requested-model" },
        { provider: "different-provider" },
        { api: "anthropic-messages" },
        { thinkingLevel: "low" },
        { thinkingLevel: undefined },
      ]) {
        await ordinaryResponse(999999, 1000, mismatch);
      }
      await statsFixture.send("agent_start");
      await statsFixture.send("turn_start");
      clock += 1000;
      await statsFixture.send("agent_settled"); // unfinished request: no reported output
      await statsFixture.send("message_end", { message: mainResponse(999999) });
      await statsFixture.send("before_provider_request");
      clock += 1000;
      await statsFixture.send("message_end", { message: mainResponse(999999) });
      statsFixture.context.model = { ...mainModel, api: "pi-virtual" };
      await ordinaryResponse(999999, 1000, { api: "pi-virtual" });
      statsFixture.context.model = mainModel;
      const source = { sessionId: statsFixture.sessionId, sourceId: "synthetic-source" };
      statsFixture.publish(STATS_SOURCE_ATTACH, source);
      assert(source.sink, "real Stats factory accepts the source attachment");
      source.sink.beginRun();
      source.sink.startActivity();
      source.sink.requestStart(mainModel.id, mainModel.provider);
      clock += 1000;
      source.sink.messageEnd({ ...mainResponse(999999), model: mainModel.id });
      source.sink.settleActivity();
      source.sink.endRun("success");
      await assertHalfEstimate(
        "invalid/error/abort/untimed/missing/virtual/source data stays excluded",
      );

      await statsFixture.shutdown();
      assertSharedHistoryData();
      source.sink.beginRun();
      source.sink.startActivity();
      source.sink.requestStart(mainModel.id, mainModel.provider);
      clock += 1000;
      source.sink.messageEnd(mainResponse(999999));
      source.sink.endRun("success");
      await replaceFooterFactory(true);
      statsFixture = await registerStatsFactory(true);
      await assertHalfEstimate(
        "numeric history survives replacement of BOTH real extension modules",
      );

      // Freeze the display estimate at compaction START. New ordinary turns during
      // compaction replace the ordinary-turn samples with 100 TPS, without rewriting
      // this ETA.
      await emit("session_before_compact", previousSummary);
      clock += 103500;
      assert.match(paintFooter(), /≈50% 1m43s/);
      for (let sample = 0; sample < 8; sample++) await ordinaryResponse(100, 1000);
      assert.equal(timers.size, 1, "main observations create no extra compaction/Stats timers");
      assert.match(paintFooter(), /≈53% 1m51s/, "active207s estimate is frozen despite main100TPS");
      clock += 248500; // total native compaction time:360000ms, output9000=>25TPS
      assert.ok(
        paintFooter().includes("357k/500k   ::   ≈173% 6m00s"),
        "the frozen estimate continues past 100%",
      );
      await complete(reportedSummary());
      assert.equal(timers.size, 0);
      // The native completion is kept apart from ordinary turns and takes over:
      // 9000 tokens / 360s = 25 TPS gives a 414s estimate, not the 100 TPS turns.
      const ofModel = (samples) =>
        samples.filter((sample) => sample.modelKey === capturedMain.modelKey);
      assert.deepEqual(ofModel(throughputHistory().compaction), [
        { modelKey: capturedMain.modelKey, outputTokens: 9000, elapsedMs: 360000 },
      ]);
      assert.equal(ofModel(throughputHistory().response).length, 8);
      await assertHalfEstimate(
        "a native compaction sample replaces the ordinary-turn fallback",
        207000,
        /≈50% 3m27s/,
      );
      await statsFixture.shutdown();
      await replaceFooterFactory(true);
      statsFixture = await registerStatsFactory(true);
      await assertHalfEstimate("both sources survive module replacement", 207000, /≈50% 3m27s/);
      // Frequent ordinary turns can neither evict nor dilute the compaction sample.
      for (let sample = 0; sample < 72; sample++) await ordinaryResponse(100, 1000);
      assert.equal(ofModel(throughputHistory().compaction).length, 1);
      await assertHalfEstimate(
        "newer ordinary responses leave the native compaction rate in charge",
        207000,
        /≈50% 3m27s/,
      );
      await statsFixture.shutdown();
      assertSharedHistoryData();
      statsFixture = undefined;

      await emit("session_shutdown");
      assert(
        !live().some((item) => item.component === contextPanel.component),
        "session shutdown retires context overlays",
      );
      ctx.ui.setFooter(undefined);
      assert.equal(live().length, 0);
      tui.mode = "regular";
      sessionGeneration++;
      registerFooterFactory();
      await emit("session_start");
      await commands.get("alehouse-context").handler("", ctx);
      assert.equal(
        live().length,
        0,
        "regular mode never draws a floating context panel into scrollback",
      );
      assert.match(notifications.at(-1), /Context/);
      assert.match(notifications.at(-1), /fullscreen/);

      assert.match(paintFooter(), /357k\/500k/); // Commit a Context consumer in this new TUI.
      await emit("session_before_compact", manual);
      const disposedTimer = scheduledTimer();
      ctx.ui.setFooter(undefined);
      assert.equal(
        scheduledTimer(),
        disposedTimer,
        "footer displacement does not retire session timing",
      );
      await emit("session_shutdown");
      assert.equal(timers.size, 0, "session shutdown cancels its active timer");
      const beforeDisposedWakeup = renders;
      disposedTimer.callback();
      assert.equal(timers.size, 0, "a retired timer cannot rearm");
      assert.equal(renders, beforeDisposedWakeup, "a retired timer cannot repaint");
      assert.equal(widgets.size, 0);

      // RPC receives notifications but has no widget or footer timer. Bind a fresh
      // extension factory as Pi does when replacing a session.
      ctx.mode = "rpc";
      sessionGeneration++;
      registerFooterFactory();
      await emit("session_start");
      assert.equal(widgets.size, 0);
      assert.equal(footer, undefined);
      currentUsage = { tokens: 357421, contextWindow: 500000, percent: 71.4842 };
      await emit("session_before_compact", manual);
      assert.equal(timers.size, 0);
      currentUsage = { tokens: 10000, contextWindow: 500000, percent: 2 };
      await commands.get("alehouse-context").handler("", ctx);
      assert.match(notifications.at(-1), /357k\s*\/\s*500k/);
      hostIdle = true;
      await commands.get("alehouse-context").handler("", ctx);
      assert.match(notifications.at(-1), /10k\s*\/\s*500k/);
      assert(renders > 0);
      console.log("PASS: context footer integration (synthetic, no model/network)");
    } finally {
      await statsFixture?.shutdown();
      await emit("session_shutdown");
      footer?.dispose();
      globalThis.fetch = originalFetch;
      globalThis.performance = originalPerformance;
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
      globalThis.setTimeout = originalSetTimeout;
      globalThis.clearTimeout = originalClearTimeout;
    }
  };
  await runWorker();
}
