import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";

import { offlineSdkSuite } from "../../support/offline-sdk.mjs";

await offlineSdkSuite(import.meta.filename, "Steward plugin entry", registerCases);

async function registerCases() {
  const sdk = await import("@earendil-works/pi-coding-agent");
  const ai = await import("@earendil-works/pi-ai");
  const { createJiti } = await import("jiti");
  const source = createJiti(import.meta.url, { fsCache: false });
  const { default: steward } = await source.import("../../../packages/steward/index.ts");
  const { SessionRouting } = await source.import(
    "../../../packages/steward/runtime/session-routing.ts",
  );
  const cwd = process.cwd();
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const userYaml = join(agentDir, "alehouse.yaml");
  const provider = "plugin-entry-fixture";
  const instructions = "Use these literal fixture instructions.";
  const configured = `version: 1
delegation:
  enabled: true
  childSkills: false
  roles:
    fixture:
      description: Fixture role
      instructions: ${instructions}
      tools: [read]
  models:
    defaultPreset: team
    presets:
      team:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: ${provider}/child, effort: off }`).join("\n")}
`;
  const off = configured.replace("enabled: true", "enabled: false");
  const wide = configured.replace(
    "    presets:\n",
    `    presets:
      wide:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: ${provider}/scout-child, effort: off }`).join("\n")}
`,
  );
  const presetEntry = "pi-alehouse:steward:session-preset:v1";
  function checkNoRoutesNotice(notice) {
    assert.match(notice, /No role passed the tool check at startup/u);
    assert.match(notice, /If .*picker.*Steward.*--status/u);
    assert.doesNotMatch(notice, /\/alehouse-delegation/u);
    assert.match(notice, /\/new\b/u);
  }
  /** Off retains the mode and preset the session would use when turned on. */
  const choiceIn = (text) => {
    const [, choice, mode, preset] =
      /^Delegation · this session\n\nSession choice: (On|Off) · mode: (\S+)\ndefault preset: (\S+)\npresets: .+\n\n.+ Use fullscreen Pi to see the full panel\.$/u.exec(
        text,
      ) ?? assert.fail(text);
    return `${choice === "Off" ? "off " : ""}${mode}/${preset}`;
  };
  const unexpected = (operation) => () => assert.fail(`Unexpected ${operation}`);
  const pressAltS = ({ extensionRunner }) =>
    extensionRunner.getShortcuts({}).get("alt+s").handler(extensionRunner.createContext());
  function completions({ extensionRunner }) {
    const command = extensionRunner.getCommand("alehouse-delegation");
    return (prefix) => command.getArgumentCompletions(prefix).map(({ value }) => value);
  }

  const settings = () =>
    sdk.SettingsManager.inMemory(
      { cacheWarming: "off", compaction: { enabled: false }, retry: { enabled: false } },
      { projectTrusted: false },
    );

  async function fixture(
    t,
    {
      yaml = configured,
      noTools,
      sessionManager = sdk.SessionManager.inMemory(cwd),
      plugin = steward,
      notify,
      setWidget,
      custom,
      usage,
      holdResponses = false,
      streamChild,
    } = {},
  ) {
    await writeFile(userYaml, yaml);
    const network = t.mock.method(globalThis, "fetch", unexpected("fetch"));
    const notices = [];
    const errors = [];
    const requests = [];
    const firstRequest = Promise.withResolvers();
    const responses = Promise.withResolvers();
    if (!holdResponses) responses.resolve();
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new ai.InMemoryModelsStore(),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    modelRuntime.registerProvider(provider, {
      api: provider,
      apiKey: "synthetic-not-a-credential",
      baseUrl: "https://invalid.invalid",
      models: [{ id: "parent" }, { id: "child", contextWindow: 100_000 }, { id: "scout-child" }],
      streamSimple(model, context, options) {
        firstRequest.resolve(model.id);
        requests.push({
          model: model.id,
          system: ai.getCurrentSystemPrompt(context.messages),
          tools: ai.getCurrentTools(context.messages).map(({ name }) => name),
        });
        if (streamChild) return streamChild(model, context, options);
        const stream = ai.createAssistantMessageEventStream();
        const message = {
          role: "assistant",
          api: model.api,
          provider: model.provider,
          model: model.id,
          content: [{ type: "text", text: "Fixture result." }],
          stopReason: "stop",
          timestamp: Date.now(),
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            ...usage,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        };
        void responses.promise.then(() => {
          stream.push({ type: "start", partial: message });
          stream.push({ type: "done", reason: "stop", message });
          stream.end();
        });
        return stream;
      },
    });
    const settingsManager = settings();
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noThemes: true,
      noContextFiles: true,
      noPromptTemplates: true,
      extensionFactories: [plugin],
    });
    await resourceLoader.reload();
    const { session: parent, extensionsResult } = await sdk.createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      model: modelRuntime.getModel(provider, "parent"),
      settingsManager,
      resourceLoader,
      sessionManager,
      ...(noTools === undefined ? {} : { noTools }),
    });
    t.after(async () => {
      responses.resolve();
      try {
        await parent.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      } finally {
        parent.dispose();
      }
      assert.deepEqual(errors, []);
      assert.equal(network.mock.callCount(), 0);
    });
    assert.deepEqual(extensionsResult.errors, []);
    await parent.bindExtensions({
      mode: setWidget ? "tui" : "rpc",
      uiContext: { notify: notify ?? ((message) => notices.push(message)), setWidget, custom },
      onError: (error) => errors.push(error),
    });
    return {
      parent,
      notices,
      requests,
      firstRequest: firstRequest.promise,
      release: responses.resolve,
      async status() {
        assert.deepEqual(notices, []);
        const dispositions = [];
        await parent.prompt("/alehouse-delegation settings --json", {
          preflightResult: (value) => dispositions.push(value),
        });
        assert.deepEqual(dispositions, ["handled"]);
        assert.equal(notices.length, 1);
        return JSON.parse(notices.pop());
      },
      async call(name, args = {}, id = "fixture-call") {
        const tool = parent.getToolDefinition(name);
        assert(tool, `Missing tool: ${name}`);
        const ctx = parent.extensionRunner.createToolContext(id, undefined);
        const result = await tool.execute(id, args, undefined, undefined, ctx);
        return JSON.parse(result.content[0].text);
      },
    };
  }

  test("invalid ui warns once at startup and does not disable configured delegation", async (t) => {
    const notices = [];
    const { parent } = await fixture(t, {
      yaml: `${configured}ui: { contextUsages: PRIVATE-BAD, beerMugs: true }\n`,
      notify: (...args) => notices.push(args),
      setWidget() {},
    });
    const reason = "user settings: ui: unknown field";
    assert.deepEqual(notices.splice(0), [
      [
        `Invalid alehouse.yaml: ${reason}; using defaults for ui.contextUsage and ui.cacheHitRate`,
        "warning",
      ],
    ]);
    assert(parent.getActiveToolNames().includes("agent_spawn"));
    await parent.prompt("/alehouse-delegation settings", { preflightResult: () => {} });
    const [[report, level]] = notices;
    assert.equal(level, "error");
    assert.equal(report.split(reason).length, 2);
    assert.doesNotMatch(report, /PRIVATE-BAD|contextUsages|ui\.beerMugs: invalid/);
  });

  test("late startup and command notification failures cannot undo a switch to Off", async (t) => {
    const late = Promise.withResolvers();
    const notify = t.mock.fn(async () => late.promise);
    const { parent } = await fixture(t, {
      notify,
      setWidget(_key, factory) {
        if (factory) throw new Error("widget unavailable");
      },
    });
    assert.match(notify.mock.calls[0].arguments[0], /delegation continues/);
    await pressAltS(parent);
    const [notice] = notify.mock.calls[1].arguments;
    assert.match(notice, /Delegation panel is unavailable/u);
    assert.doesNotMatch(notice, /not open|\/new\b/u);
    assert(parent.getActiveToolNames().includes("agent_spawn"));
    await parent.prompt("/alehouse-delegation", { preflightResult: () => {} });
    const [summary] = notify.mock.calls[2].arguments;
    assert.match(summary, /Session choice: On/u);
    assert.match(summary, /Delegation panel is unavailable/u);
    assert.doesNotMatch(summary, /Use fullscreen/u);
    await parent.prompt("/alehouse-delegation off", { preflightResult: () => {} });
    assert.match(notify.mock.calls[3].arguments[0], /Delegation is off/);
    late.reject(new Error("UI closed"));
    await nextTurn();
    assert(!parent.getActiveToolNames().some((name) => name.startsWith("agent_")));
  });

  test("a popup interrupting the fullscreen command leaves one actionable summary", async (t) => {
    const popup = {};
    let focus = { getText() {}, setText() {} };
    const tui = {
      mode: "fullscreen",
      getFocusedComponent: () => focus,
      getScreenLines: () => ["editor"],
      overlayStack: [],
      renderNow() {
        this.overlayStack.push({ component: popup });
        focus = popup;
      },
      requestRender() {},
    };
    const { parent, notices } = await fixture(t, {
      setWidget(key, factory) {
        if (key === "alehouse-panel-host") factory?.(tui);
      },
    });
    await parent.prompt("/alehouse-delegation", { preflightResult: () => {} });
    assert.ok(focus === popup);
    const summary = onlyNotice(notices);
    assert.match(summary, /Session choice: On/u);
    assert.match(summary, /keyboard.*try again/iu);
    assert.doesNotMatch(summary, /Use fullscreen/u);
  });

  test("a custom UI can reject a routing repaint after delegation changes", async (t) => {
    const late = Promise.withResolvers();
    const requestRender = t.mock.fn(() => late.promise);
    const { parent } = await fixture(t, {
      yaml: off,
      setWidget(key, factory) {
        if (key === "alehouse-panel-host") factory?.({ requestRender });
      },
    });
    await parent.prompt("/alehouse-delegation on", { preflightResult: () => {} });
    assert.equal(requestRender.mock.callCount(), 1);
    late.reject(new Error("display retired"));
    await nextTurn();
    assert(parent.getActiveToolNames().includes("agent_spawn"));
  });

  test("waiting spawns paint running and queued work once per burst before any tool returns", async (t) => {
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const theme = { fg: (_color, text) => text, bold: (text) => text };
    const frames = [];
    let component;
    const tui = {
      mode: "fullscreen",
      terminal: { columns: 120, rows: 40 },
      requestRender: () => frames.push(component.render(120).join("\n")),
    };
    const f = await fixture(t, {
      yaml: `${configured}  capacity: { concurrencyPerProvider: 1 }\n`,
      holdResponses: true,
      setWidget(key, factory) {
        if (factory && key === "alehouse-agents") {
          component = factory(tui, theme);
          tui.requestRender();
        }
      },
    });
    assert.deepEqual(frames, []);
    const spawn = (agent) =>
      f.call(
        "agent_spawn",
        {
          agent,
          role: "fixture",
          reasoning_difficulty: 1,
          prompt: "Wait for release.",
          label: `Held ${agent}`,
          wait: true,
        },
        `spawn-${agent}`,
      );
    const pending = [];
    const admit = async (...names) => {
      pending.push(...names.map(spawn));
      // Let Hearth admit the batch, then flush the refresh without advancing animation.
      assert.equal(await Promise.race([...pending, nextTurn()]), undefined, "spawn returned early");
      t.mock.timers.tick(0);
      assert.equal(frames.length, 1, "one paint per admission burst");
      return frames.shift();
    };
    try {
      const running = await admit("finch");
      assert.match(running, /▹1/);
      assert.match(running, /finch.*Held finch/);
      assert.equal(await Promise.race([f.firstRequest, ...pending]), "child");
      assert.match(await admit("robin"), /◦ 1 queued/);
      assert.match(await admit("wren", "jay"), /◦ 3 queued/);
      assert.equal(f.requests.length, 1, "no queued child has started");
    } finally {
      f.release();
      await Promise.all(pending);
    }
  });

  test("the widget and Alt+A retain the Owner's usage colors after inspecting edited YAML", async (t) => {
    const { styleText } = await import("@earendil-works/pi-tui");
    const { plainTheme } = await import("../../support/detail-fixture.mjs");
    sdk.initTheme("dark", false);
    t.mock.timers.enable({ apis: ["setInterval", "setTimeout"] });
    const theme = {
      ...plainTheme,
      style: (text, options) => styleText(text, options, "truecolor"),
    };
    const tui = { mode: "regular", terminal: { columns: 120, rows: 40 }, requestRender() {} };
    let widget, detail;
    const f = await fixture(t, {
      yaml: `${configured}ui:
  contextUsage: {warningAt: 50, colors: {warning: cyan}}
  cacheHitRate: {warningBelow: 80, criticalBelow: 75, colors: {normal: orange}}
`,
      usage: { input: 10_000, cacheRead: 40_000, totalTokens: 50_000 },
      setWidget(key, factory) {
        if (key === "alehouse-agents") widget = factory?.(tui, theme);
      },
      async custom(factory) {
        const pane = factory(tui, theme, undefined, () => {});
        detail = pane.render(120).join("\n");
      },
    });
    await writeFile(userYaml, configured);
    await f.parent.prompt("/alehouse-delegation settings", { preflightResult: () => {} });
    const report = f.notices.pop();
    assert.match(report, /warningAt: 70 \(default\)/);
    assert.match(report, /warningBelow: 95 \(default\)/);

    const result = await f.call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      reasoning_difficulty: 1,
      prompt: "Report usage.",
      label: "Usage",
      wait: true,
    });
    assert.equal(result.tasks[0].status, "completed");
    t.mock.timers.tick(0);
    const [heading, row] = widget.render(120);
    assert.equal(heading, "○ Subagents · ✓1");
    assert.ok(row.includes("\x1b[38;5;6m50%\x1b[39m"), row);
    await f.parent.extensionRunner.getShortcuts({}).get("alt+a").handler();
    assert.deepEqual(f.notices, []);
    assert.ok(detail.includes("\x1b[38;5;6mctx ≈50k/100k\x1b[39m"), detail);
    assert.ok(detail.includes("\x1b[38;5;16m(80.0%)\x1b[39m"), detail);
  });

  test("a real child Run resets live tool counts on reuse but retains its Agent transcript", async (t) => {
    const { controlledProvider } = await import("../../support/controlled-provider.mjs");
    const { SubagentsWidget } = await source.import(
      "../../../packages/steward/ui/subagents-widget.ts",
    );
    const { ChildActivityRegistry } = await source.import(
      "../../../packages/steward/runtime/activity-observer.ts",
    );
    // Observe the plugin's own widget; do not install a second observer or start activity by hand.
    const ui = t.mock.method(SubagentsWidget.prototype, "setUi");
    const tracked = t.mock.method(ChildActivityRegistry.prototype, "track");
    const child = controlledProvider(ai);
    const resume = Promise.withResolvers();
    child.respond(async () => {
      const turn = child.requests.length;
      if (turn === 3) await resume.promise;
      if (turn !== 1 && turn !== 3) return { text: "Read complete." };
      return {
        tools: [
          { type: "toolCall", id: `read-${turn}`, name: "read", arguments: { path: userYaml } },
        ],
      };
    });
    const f = await fixture(t, { setWidget() {}, streamChild: child.config.streamSimple });
    const widget = ui.mock.calls[0].this;
    const detail = () => widget.presentationAgents()[0];
    const reads = () =>
      detail()
        .entries()
        .filter(({ message }) => message?.role === "toolResult" && !message.isError)
        .map(({ message }) => message.toolCallId);
    const agent = "finch";
    const first = await f.call("agent_spawn", {
      agent,
      role: "fixture",
      reasoning_difficulty: 1,
      prompt: "Read the fixture settings.",
      label: "Read settings",
      wait: true,
    });
    assert.equal(first.tasks[0].status, "completed");
    const activity = tracked.mock.calls[0].result;
    assert.equal(activity.task, 1);
    assert.equal(detail().live.tool_uses, 1);
    assert.deepEqual(reads(), ["read-1"]);

    const started = child.requested();
    const next = f.call(
      "agent_run",
      { agent, prompt: "Read again.", continues: "its earlier read", label: "Reread", wait: true },
      "reuse",
    );
    try {
      await Promise.race([started, next.then(unexpected("early agent_run return"))]);
      assert.equal(detail().view.task, 2);
      assert.equal(activity.task, 2, "Hearth begins the same task Steward projects");
      assert.equal(detail().view.status, "running");
      assert.equal(detail().live.tool_uses, 0);
      assert.deepEqual(reads(), ["read-1"]);
    } finally {
      resume.resolve();
      await next;
    }
    assert.equal(detail().view.status, "completed");
    assert.equal(detail().live.tool_uses, 1, "task #2's own activity is visible, not masked");
    assert.deepEqual(reads(), ["read-1", "read-3"]);
  });

  test("Pi with noTools: all keeps saved status without exposing parent tools", async (t) => {
    const f = await fixture(t, { noTools: "all" });
    assert.deepEqual(f.parent.getActiveToolNames(), [], "respect the parent SDK tool exclusion");
    // The role needs read, which Pi withheld: no Owner opens and nothing publishes.
    checkNoRoutesNotice(f.notices.shift());
    const complete = completions(f.parent);
    assert.deepEqual(complete(""), ["settings", "--status"]);
    assert.deepEqual(complete("--status "), ["--status fixture", "--status --help"]);
    assert.deepEqual(complete("--status x"), []);
    const expected = { state: "configured", enabled: true, roles: ["fixture"], preset: "team" };
    assert.deepEqual(await f.status(), expected);
    assert.deepEqual(f.requests, []);
  });

  test("saved Off stays quiet when no role can run, and turning it on says why", async (t) => {
    const notices = [];
    const f = await fixture(t, {
      yaml: off,
      noTools: "all",
      notify: (...args) => notices.push(args),
    });
    assert.deepEqual(notices, []);
    await f.parent.prompt("/alehouse-delegation on", { preflightResult: () => {} });
    await pressAltS(f.parent);
    assert.equal(notices.length, 2);
    const [[message, level], [shortcut, shortcutLevel]] = notices.splice(0);
    assert.match(message, /tool check at startup\. Run \/alehouse-delegation --status/u);
    checkNoRoutesNotice(shortcut);
    assert.equal(level, "warning");
    assert.equal(shortcutLevel, level);
    await f.parent.prompt("/alehouse-delegation --status fixture", { preflightResult: () => {} });
    const [[report]] = notices;
    assert.match(report, /Closed · no role passed/u);
    assert.match(report, /fixture: read \(not registered\)/u);
    assert.doesNotMatch(report, /Roles that passed|Slot preview|delegation on/u);
    assert.deepEqual(f.parent.getActiveToolNames(), []);
    assert.deepEqual(f.requests, []);
  });

  test("saved Off opens the Owner with its tools hidden until the session turns it on", async (t) => {
    const yaml = off.replace("delegation:\n", "delegation:\n  mode: manual\n");
    const f = await fixture(t, { yaml });
    const command = async (text) => {
      await f.parent.prompt(text, { preflightResult: () => {} });
      return f.notices.splice(0);
    };
    const parentTools = () =>
      f.parent.getActiveToolNames().filter((name) => name.startsWith("agent_"));
    assert.deepEqual(f.notices, []);
    assert.deepEqual(parentTools(), []);
    assert.deepEqual(await command("/alehouse-delegation"), [
      [
        "Delegation · this session",
        "",
        "Session choice: Off · mode: manual",
        "default preset: team",
        "presets: team",
        "",
        "Change it with /alehouse-delegation on, off or a preset name. Use fullscreen Pi to see the full panel.",
      ].join("\n"),
    ]);
    const [status] = await command("/alehouse-delegation --status");
    assert.match(status, /^Session choice: Off · mode: manual$/mu);
    assert.deepEqual(parentTools(), []);
    assert.deepEqual(await command("/alehouse-delegation on"), [
      "Delegation is on for this session.",
    ]);
    assert(parentTools().includes("agent_spawn"));
    assert.deepEqual(await command("/alehouse-delegation on"), [
      "Delegation is already on in this session.",
    ]);
    await f.call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      reasoning_difficulty: 1,
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
    const waited = await f.call("agent_wait", { agents: ["finch"], timeout_sec: 1 });
    assert.equal(waited.tasks[0].status, "completed");
    // Nothing was saved: the file still starts sessions Off.
    assert.equal(await readFile(userYaml, "utf8"), yaml);
    assert.equal((await f.status()).enabled, false);
  });

  test("configured plugin entry keeps its startup snapshot while status inspects saved YAML", async (t) => {
    const f = await fixture(t);
    assert.deepEqual(f.notices, []);
    assert(f.parent.getActiveToolNames().includes("agent_spawn"));

    // Status inspects current saved files, while the open Owner keeps its startup snapshot.
    await writeFile(userYaml, off.replace(instructions, "New on-disk instructions."));
    assert.deepEqual(await f.status(), {
      state: "configured",
      enabled: false,
      roles: ["fixture"],
      preset: "team",
    });

    await f.call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      reasoning_difficulty: 1,
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
    const waited = await f.call("agent_wait", { agents: ["finch"], timeout_sec: 1 });
    assert.equal(waited.tasks[0].status, "completed");
    assert.equal(f.requests.length, 1);
    assert.equal(f.requests[0].model, "child");
    assert(f.requests[0].system.includes(instructions));
    assert.deepEqual(f.requests[0].tools.sort(), ["ask_parent", "read", "tell_parent"]);
    assert.deepEqual(await f.call("agent_kill", { agent: "finch" }), {
      agent: "finch",
      agent_status: "released",
      label: "Fixture task",
    });
  });

  test("each role routes through its own preset, else the default", async (t) => {
    const scoutInstructions = "Scout the fixture quickly.";
    const roles = `  roles:
    fixture:
      description: Fixture role
      instructions: ${instructions}
      tools: [read]
    scout:
      description: Scout role
      instructions: ${scoutInstructions}
      tools: [read]
    reviewer:
      description: Reviewer role
      instructions: Review the fixture.
      tools: [read]
`;
    const yaml = configured.replace(/ {2}roles:\n[\s\S]*?(?= {2}models:)/, roles).replace(
      "    presets:\n",
      `    rolePresets: { scout: cheap }
    presets:
      cheap:
        version: cheap-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: ${provider}/scout-child, effort: off }`).join("\n")}
`,
    );
    const f = await fixture(t, { yaml });
    assert.deepEqual(f.notices, []);
    assert.deepEqual(await f.status(), {
      state: "configured",
      enabled: true,
      roles: ["fixture", "reviewer", "scout"],
      preset: "team",
      rolePresets: { scout: "cheap" },
    });
    const spawn = f.parent.getToolDefinition("agent_spawn");
    assert.deepEqual(spawn.parameters.properties.role.enum, ["fixture", "scout", "reviewer"]);
    for (const [agent, role] of [
      ["finch", "fixture"],
      ["wren", "scout"],
    ])
      await f.call(
        "agent_spawn",
        {
          agent,
          role,
          reasoning_difficulty: 2,
          prompt: "Complete the fixture task.",
          label: `Fixture ${role}`,
        },
        `spawn-${agent}`,
      );
    const waited = await f.call("agent_wait", { agents: ["finch", "wren"], timeout_sec: 1 });
    assert.deepEqual(
      waited.tasks.map(({ status }) => status),
      ["completed", "completed"],
    );
    const byModel = Object.fromEntries(f.requests.map((request) => [request.model, request]));
    assert.deepEqual(Object.keys(byModel).sort(), ["child", "scout-child"]);
    assert(byModel.child.system.includes(instructions));
    assert(byModel["scout-child"].system.includes(scoutInstructions));

    // Without a default, every role needs its own preset.
    await writeFile(userYaml, yaml.replace("    defaultPreset: team\n", ""));
    assert.deepEqual(await f.status(), { state: "invalid_settings" });
    await writeFile(
      userYaml,
      yaml
        .replace("    defaultPreset: team\n", "")
        .replace("rolePresets: {", "rolePresets: { fixture: team, reviewer: team,"),
    );
    assert.deepEqual(await f.status(), {
      state: "configured",
      enabled: true,
      roles: ["fixture", "reviewer", "scout"],
      rolePresets: { fixture: "team", reviewer: "team", scout: "cheap" },
    });
    // A choice for an undefined role makes the saved settings invalid.
    await writeFile(userYaml, yaml.replace("scout: cheap", "ghost: cheap"));
    assert.deepEqual(await f.status(), { state: "invalid_settings" });
  });

  test("/alehouse-delegation routes new Agents and refuses Off while work is unfinished", async (t) => {
    const f = await fixture(t, { yaml: wide, holdResponses: true });
    const command = async (text) => {
      const dispositions = [];
      await f.parent.prompt(text, { preflightResult: (value) => dispositions.push(value) });
      assert.deepEqual(dispositions, ["handled"]);
      return f.notices.splice(0);
    };
    let calls = 0;
    const spawn = (agent) =>
      f.call(
        "agent_spawn",
        {
          agent,
          role: "fixture",
          reasoning_difficulty: 1,
          prompt: "Complete the fixture task.",
          label: "Fixture task",
        },
        `spawn-${++calls}`,
      );
    const parentTools = () =>
      f.parent.getActiveToolNames().filter((name) => name.startsWith("agent_"));
    assert(parentTools().includes("agent_spawn"));

    assert.deepEqual(await command("/alehouse-delegation wide"), [
      "New Agents in roles without a role preset use wide for this session.",
    ]);
    await spawn("finch");
    const [refused] = await command("/alehouse-delegation off");
    assert.match(refused, /^Cannot turn off: [1-9]\d* unfinished/);
    assert.match(refused, /\(agent_answer\) or release the Agent \(agent_kill\)\.$/);
    assert(parentTools().includes("agent_spawn"));
    f.release();
    const waited = await f.call("agent_wait", { agents: ["finch"], timeout_sec: 1 }, "wait-finch");
    assert.equal(waited.tasks[0].status, "completed");
    assert.deepEqual(
      f.requests.map(({ model }) => model),
      ["scout-child"],
    );

    assert.deepEqual(await command("/alehouse-delegation off"), [
      "Delegation is off: the agent_* tools are hidden until you turn it on.",
    ]);
    assert.deepEqual(parentTools(), []);
    await assert.rejects(spawn("robin"), /Parent tools unavailable/);

    // Choosing a preset does not turn delegation back on.
    assert.deepEqual(await command("/alehouse-delegation team"), [
      "New Agents in roles without a role preset use team once delegation is on.",
    ]);
    assert.deepEqual(parentTools(), []);
    assert.deepEqual(await command("/alehouse-delegation on"), [
      "Delegation is on for this session.",
    ]);
    assert(parentTools().includes("agent_spawn"));
    await spawn("robin");
    const robin = await f.call("agent_wait", { agents: ["robin"], timeout_sec: 1 }, "wait-robin");
    assert.equal(robin.tasks[0].status, "completed");
    const reuse = await f.call(
      "agent_run",
      {
        agent: "finch",
        prompt: "Continue.",
        continues: "its first task",
        label: "Reuse",
        wait: true,
      },
      "reuse-finch",
    );
    assert.equal(reuse.tasks[0].status, "completed");
    assert.deepEqual(
      f.requests.map(({ model }) => model),
      ["scout-child", "child", "scout-child"],
      "changing the preset routes robin but does not reroute finch",
    );

    assert.match(
      (await command("/alehouse-delegation nope"))[0],
      /No preset named nope. Presets: wide, team\./,
    );
    const [summary] = await command("/alehouse-delegation");
    assert.equal(choiceIn(summary), "lead/team");
    assert.match(summary, /\npresets: wide, team\n/);
    // Only the session preset changed: settings still reads the file's default.
    assert.equal(await readFile(userYaml, "utf8"), wide);
    assert.equal((await f.status()).preset, "team");
  });

  async function handoffFixture(
    t,
    {
      yaml = configured,
      extensionFactories = [],
      sessionManager = sdk.SessionManager.inMemory(cwd),
    } = {},
  ) {
    await writeFile(userYaml, yaml);
    const network = t.mock.method(globalThis, "fetch", unexpected("fetch"));
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new ai.InMemoryModelsStore(),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    modelRuntime.registerProvider(provider, {
      api: provider,
      apiKey: "synthetic-not-a-credential",
      baseUrl: "https://invalid.invalid",
      models: [{ id: "parent" }, { id: "child" }, { id: "scout-child" }],
      streamSimple: unexpected("model request"),
    });
    // A user's own /clear in another extension, as the Steward contract describes it.
    const clear = (pi) =>
      pi.registerCommand("clear", {
        description: "Start a new session",
        handler: async (_args, ctx) => {
          const handoff = globalThis[Symbol.for("pi-alehouse:steward:session-handoff:v1")];
          await (handoff ? handoff.newSession(ctx) : ctx.newSession());
        },
      });
    const settingsManager = settings();
    const notices = [];
    const errors = [];
    const runtime = await sdk.createAgentSessionRuntime(
      async ({ cwd: at, agentDir: dir, sessionManager, sessionStartEvent }) => {
        const services = await sdk.createAgentSessionServices({
          cwd: at,
          agentDir: dir,
          settingsManager,
          modelRuntime,
          resourceLoaderOptions: {
            noExtensions: true,
            noSkills: true,
            noThemes: true,
            noContextFiles: true,
            noPromptTemplates: true,
            extensionFactories: [steward, clear, ...extensionFactories],
          },
        });
        const result = await sdk.createAgentSessionFromServices({
          services,
          sessionManager,
          sessionStartEvent,
          model: modelRuntime.getModel(provider, "parent"),
        });
        return { ...result, services, diagnostics: services.diagnostics };
      },
      { cwd, agentDir, sessionManager },
    );
    const bind = (session) =>
      session.bindExtensions({
        mode: "rpc",
        uiContext: { notify: (message, level) => notices.push([message, level]) },
        onError: (error) => errors.push(error),
        commandContextActions: {
          waitForIdle: async () => {},
          newSession: (options) => runtime.newSession(options),
          fork: unexpected("fork"),
          navigateTree: unexpected("navigateTree"),
          switchSession: unexpected("switchSession"),
          reload: unexpected("reload"),
        },
      });
    runtime.setRebindSession(bind);
    await bind(runtime.session);
    t.after(async () => {
      await runtime.dispose();
      assert.deepEqual(errors, []);
      assert.equal(network.mock.callCount(), 0);
    });
    const command = async (text) => {
      const dispositions = [];
      await runtime.session.prompt(text, {
        preflightResult: (value) => dispositions.push(value),
      });
      assert.deepEqual(dispositions, ["handled"]);
      return notices.splice(0);
    };
    const status = async () => choiceIn((await command("/alehouse-delegation"))[0][0]);
    return { runtime, notices, command, status };
  }

  test("quoting a numeric preset version fixes saved settings but only a new session can use the roles", async (t) => {
    const repaired = off.replace("version: fixture-v1", "version: '1'");
    const f = await handoffFixture(t, { yaml: repaired.replace("version: '1'", "version: 1") });
    await checkSettingsRecovery(f, repaired, instructions, /expected a string.*version: '1'/u);
  });

  function onlyNotice(notices) {
    assert.equal(notices.length, 1);
    return notices[0];
  }

  async function checkSettingsRecovery(f, repaired, secret, reason) {
    const { runtime, notices, command, status } = f;
    const [startup, startupLevel] = onlyNotice(notices.splice(0));
    assert.equal(startupLevel, "warning");
    assert.match(startup, /If .*picker.*Steward.*"settings"/u);
    assert.doesNotMatch(startup, /\/alehouse-delegation/u);
    const [diagnostic] = onlyNotice(await command("/alehouse-delegation settings"));
    assert.match(diagnostic, reason);
    assert(!diagnostic.includes(secret));
    await writeFile(userYaml, repaired);
    const [saved] = onlyNotice(await command("/alehouse-delegation settings --json"));
    assert.equal(JSON.parse(saved).state, "configured");
    const [current] = onlyNotice(await command("/alehouse-delegation --status"));

    const [closed, level] = onlyNotice(await command("/alehouse-delegation on"));
    assert.equal(level, "warning");
    assert.match(closed, /\/alehouse-delegation settings\b/u);
    await pressAltS(runtime.session);
    const [shortcut, shortcutLevel] = onlyNotice(notices.splice(0));
    assert.equal(shortcutLevel, level);
    assert.doesNotMatch(shortcut, /\/alehouse-delegation/u);
    for (const message of [startup, current, closed, shortcut]) {
      assert.match(message, /could not read or validate delegation settings at startup/u);
      assert.match(message, /\/new\b/u);
      assert.doesNotMatch(message, /No roles/u);
      assert(!message.includes(secret));
    }
    const active = () => runtime.session.getActiveToolNames().includes("agent_spawn");
    assert.equal(active(), false);
    await runtime.newSession();
    assert.equal(await status(), "off lead/team");
    await command("/alehouse-delegation on");
    assert.equal(active(), true);
    assert.equal(await readFile(userYaml, "utf8"), repaired);
  }

  test("the active Delegation summary keeps Pi's suffix for a duplicate command", async (t) => {
    const { command } = await handoffFixture(t, {
      extensionFactories: [
        (pi) => pi.registerCommand("alehouse-delegation", { handler: unexpected("peer command") }),
      ],
    });
    const [[summary]] = await command("/alehouse-delegation:1");
    assert.equal(choiceIn(summary), "lead/team");
    assert.match(summary, /\/alehouse-delegation:1 on, off\b/u);
    const [[report]] = await command("/alehouse-delegation:1 --status");
    assert.match(report, /\/alehouse-delegation:1 --status ROLE/u);
    assert.match(report, /\/alehouse-delegation:1 settings/u);
  });

  test("opening an Owner needs no late Pi registrations and leaves the session reusable", async (t) => {
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    const first = await fixture(t, {
      sessionManager,
      plugin(pi) {
        steward(pi);
        t.mock.method(pi, "on", unexpected("registration after extension load"));
      },
    });
    assert(first.parent.getActiveToolNames().includes("agent_spawn"));
    await first.parent.extensionRunner.emit({ type: "session_shutdown", reason: "resume" });
    const next = await fixture(t, { sessionManager });
    assert.deepEqual(next.notices, [], "no previous Owner still holds this session");
    assert(next.parent.getActiveToolNames().includes("agent_spawn"));
    assert.deepEqual(first.notices, []);
  });

  test("failed preset setup releases the Owner before reporting the open failure", async (t) => {
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    t.mock.method(
      SessionRouting.prototype,
      "subscribe",
      () => {
        throw new Error("fixture subscribe failure");
      },
      { times: 1 },
    );
    const first = await fixture(t, { sessionManager });
    assert.deepEqual(first.notices.splice(0), ["Delegation could not open for this session."]);
    await first.parent.prompt("/alehouse-delegation on", { preflightResult: () => {} });
    assert.match(first.notices[0], /Delegation is not open in this session/u);
    assert.doesNotMatch(first.notices[0], /at startup|\/new\b/u, "not a settings failure");
    assert(!first.parent.getActiveToolNames().includes("agent_spawn"));
    const next = await fixture(t, { sessionManager });
    assert.deepEqual(next.notices, []);
    assert(next.parent.getActiveToolNames().includes("agent_spawn"));
  });

  test("a failing routing unsubscribe cannot prevent Owner shutdown", async (t) => {
    const { subscribe } = SessionRouting.prototype;
    const failCleanup = t.mock.fn(() => {
      throw new Error("fixture unsubscribe failure");
    });
    t.mock.method(
      SessionRouting.prototype,
      "subscribe",
      function (listener) {
        const unsubscribe = subscribe.call(this, listener);
        return () => {
          unsubscribe();
          failCleanup();
        };
      },
      { times: 1 },
    );
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    const first = await fixture(t, { sessionManager, yaml: wide });
    await first.parent.prompt("/alehouse-delegation wide");
    await first.parent.extensionRunner.emit({ type: "session_shutdown", reason: "resume" });
    assert.equal(failCleanup.mock.callCount(), 1);
    const next = await fixture(t, { sessionManager, yaml: wide });
    assert.deepEqual(next.notices, [], "the old Owner released its claim");
    assert(next.parent.getActiveToolNames().includes("agent_spawn"));
    await next.parent.prompt("/alehouse-delegation");
    assert.equal(choiceIn(next.notices.pop()), "lead/wide");
  });

  test("history selects a current preset, never On/Off, mode or a slot's model", async (t) => {
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    sessionManager.appendCustomEntry(presetEntry, {
      sessionId: sessionManager.getSessionId(),
      preset: "wide",
      enabled: true,
      mode: "manual",
      slots: { wide: { d1: { model: `${provider}/child` } } },
    });
    const f = await fixture(t, {
      yaml: wide.replace("enabled: true", "enabled: false"),
      sessionManager,
    });
    assert(!f.parent.getActiveToolNames().includes("agent_spawn"));
    await f.parent.prompt("/alehouse-delegation on");
    await f.parent.prompt("/alehouse-delegation");
    assert.equal(choiceIn(f.notices.at(-1)), "lead/wide");
    await f.call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      reasoning_difficulty: 1,
      prompt: "Complete the fixture task.",
      label: "Fixture task",
    });
    await f.call("agent_wait", { agents: ["finch"], timeout_sec: 1 });
    assert.deepEqual(
      f.requests.map(({ model }) => model),
      ["scout-child"],
    );
  });

  test("a removed preset masks older choices and falls back to the current default", async (t) => {
    const sessionManager = sdk.SessionManager.inMemory(cwd);
    const sessionId = sessionManager.getSessionId();
    sessionManager.appendCustomEntry(presetEntry, { sessionId, preset: "wide" });
    sessionManager.appendCustomEntry(presetEntry, { sessionId, preset: "removed" });
    const { status } = await handoffFixture(t, { yaml: wide, sessionManager });
    assert.equal(await status(), "lead/team");
  });

  test("resume restores the active branch's preset without replaying other choices or appending history", async (t) => {
    const manager = sdk.SessionManager.create(cwd, process.env.PI_CODING_AGENT_SESSION_DIR);
    manager.appendMessage({ role: "user", content: "Fixture", timestamp: Date.now() });
    const file = manager.getSessionFile();
    const sessionId = manager.getSessionId();
    const { runtime, command, status } = await handoffFixture(t, {
      yaml: wide,
      sessionManager: manager,
    });
    const records = () =>
      runtime.session.sessionManager
        .getEntries()
        .filter((entry) => entry.customType === presetEntry);
    assert.deepEqual(records(), []);
    await command("/alehouse-delegation wide");
    await command("/alehouse-delegation wide");
    await command("/alehouse-delegation off");
    assert.deepEqual(
      records().map((entry) => entry.data),
      [{ sessionId, preset: "wide" }],
    );
    await runtime.newSession();
    assert.equal(await status(), "lead/team");
    await runtime.switchSession(file);
    assert.equal(await status(), "lead/wide");
    await command("/alehouse-delegation team");
    const [selected, reset] = records();
    assert.deepEqual(reset.data, { sessionId, preset: null });
    await runtime.newSession();
    await runtime.switchSession(file);
    assert.equal(await status(), "lead/team");
    await runtime.session.navigateTree(selected.id);
    assert.equal(await status(), "lead/wide");
    await runtime.session.navigateTree(reset.id);
    assert.equal(await status(), "lead/team");
    assert.equal(records().length, 2, "no writes on resume or tree navigation");
    assert.equal(await readFile(userYaml, "utf8"), wide);
  });

  test("a /clear through Steward's session handoff keeps unsaved choices; a plain new session does not", async (t) => {
    const { runtime, notices, command, status } = await handoffFixture(t, { yaml: wide });
    const first = runtime.session.sessionManager.getSessionId();
    assert.equal(await status(), "lead/team");
    await command("/alehouse-delegation wide");
    await command("/alehouse-delegation off");
    assert.deepEqual(await command("/clear"), [
      ["Kept the previous session's delegation choices: off.", "info"],
    ]);
    assert.notEqual(runtime.session.sessionManager.getSessionId(), first);
    assert.equal(await status(), "off lead/wide");
    await command("/alehouse-delegation on");
    assert.equal(await status(), "lead/wide", "the default preset came too");
    const next = runtime.session.sessionManager;
    assert.deepEqual(
      next
        .getBranch()
        .filter((entry) => entry.customType === presetEntry)
        .map((entry) => entry.data),
      [{ sessionId: next.getSessionId(), preset: "wide" }],
    );

    // Pi's own new session starts from the file, and so does /clear with nothing changed.
    await runtime.newSession();
    assert.deepEqual(notices.splice(0), []);
    assert.equal(await status(), "lead/team");
    assert.deepEqual(await command("/clear"), []);
    assert.equal(await status(), "lead/team");
    assert.equal(await readFile(userYaml, "utf8"), wide, "no YAML change");
  });

  const notKept = [
    "The previous session's delegation choices were not kept: delegation did not open in this session.",
    "warning",
  ];

  test("/clear reports lost choices once and a YAML syntax repair takes effect only in a new session", async (t) => {
    const f = await handoffFixture(t);
    const { runtime, notices, command, status } = f;
    const first = runtime.session.sessionManager.getSessionId();
    await command("/alehouse-delegation off");
    assert.equal(await status(), "off lead/team");
    await writeFile(userYaml, "version: 1\ndelegation: [PRIVATE_INPUT\n");

    const [couldNotOpen, ...handoff] = await command("/clear");
    assert.doesNotMatch(couldNotOpen[0], /PRIVATE_INPUT/u);
    assert.match(couldNotOpen[0], /could not read or validate delegation settings at startup/u);
    assert.equal(couldNotOpen[1], "warning");
    assert.deepEqual(handoff, [notKept]);
    assert.notEqual(runtime.session.sessionManager.getSessionId(), first);
    assert(!runtime.session.getActiveToolNames().some((name) => name.startsWith("agent_")));

    // A normal start with the same failure still reports it, but has no handoff to warn about.
    await runtime.newSession();
    assert.deepEqual(notices, [couldNotOpen]);
    await checkSettingsRecovery(f, off, "PRIVATE_INPUT", /^Invalid alehouse\.yaml: user settings/u);
  });

  test("/clear warns once when an explicit host reserves the new session", async (t) => {
    const { reserveParentForHost } = await source.import("../../../packages/hearth/index.ts");
    let reserveNext = false;
    const { runtime, command, status } = await handoffFixture(t, {
      extensionFactories: [
        (pi) =>
          pi.on("session_start", (_event, ctx) => {
            if (reserveNext) {
              reserveNext = false;
              reserveParentForHost(ctx);
            }
          }),
      ],
    });
    const first = runtime.session.sessionManager.getSessionId();
    await command("/alehouse-delegation off");
    assert.equal(await status(), "off lead/team");
    reserveNext = true;

    assert.deepEqual(await command("/clear"), [
      notKept,
      [
        "A delegation host reserved this session but did not open; plugin delegation stays off.",
        "warning",
      ],
    ]);
    assert.notEqual(runtime.session.sessionManager.getSessionId(), first);
    assert(!runtime.session.getActiveToolNames().some((name) => name.startsWith("agent_")));

    assert.deepEqual(await command("/clear"), []);
    assert.equal(await status(), "lead/team", "the failed handoff does not carry again");
  });

  const withHelper = (tool) =>
    wide.replace(
      "  models:\n",
      `    helper:
      description: Helper role
      instructions: Help with the fixture.
      tools: [${tool}]
  models:
    rolePresets: { fixture: wide }
`,
    );

  test("/clear drops a preset override when the only role following it is filtered out", async (t) => {
    const yaml = withHelper("read");
    const { command, status } = await handoffFixture(t, { yaml });
    await command("/alehouse-delegation wide");
    assert.equal(await status(), "lead/wide");
    await command("/alehouse-delegation off");
    await writeFile(userYaml, withHelper("missing_fixture_tool"));
    const notices = await command("/clear");
    const [[summary]] = await command("/alehouse-delegation");
    assert.match(summary, /Session choice: Off · mode: lead/u);
    assert.match(summary, /Every role in this session uses its own role preset/);

    await writeFile(userYaml, yaml);
    await command("/clear");
    assert.equal(await status(), "off lead/team", "the switch survives both handoffs");
    await command("/alehouse-delegation on");
    assert.equal(await status(), "lead/team", "the discarded override cannot return");
    assert.equal(notices.length, 1);
    assert.match(notices[0][0], /default preset wide/);
    assert.equal(notices[0][1], "warning");
  });

  test("--status distinguishes the startup offer from a withdrawn parent tool group", async (t) => {
    const { parent, notices, requests } = await fixture(t);
    const active = parent.getActiveToolNames();
    assert(active.includes("agent_wait") && active.includes("agent_spawn"));
    parent.setActiveToolsByName(active.filter((name) => name !== "agent_wait"));
    await parent.extensionRunner.emit({ type: "before_agent_start", prompt: "", images: [] });
    const withdrawn = parent.getActiveToolNames();
    assert(!withdrawn.some((name) => name.startsWith("agent_")));

    const before = notices.length;
    await parent.prompt("/alehouse-delegation --status", { preflightResult: () => {} });
    assert.equal(notices.length, before + 1);
    const report = notices[before];
    assert.match(report, /Session choice: On\b/u);
    assert.match(report, /Roles that passed the startup tool check:/u);
    assert.match(report, /fixture: team \(default\)/u);
    assert.match(report, /Current agent_\* tool activation is not checked\./u);
    assert.deepEqual(parent.getActiveToolNames(), withdrawn);
    assert.deepEqual(requests, []);
  });

  test("--status reports the current offer and preset choices, not a later settings file", async (t) => {
    const yaml = withHelper("read")
      .replace(
        "  models:\n",
        `    blocked:
      description: Hidden role
      instructions: PRIVATE_INPUT
      tools: [read, missing_one, missing_two, missing_three, missing_four]
  models:
`,
      )
      .replaceAll("wide", "status");
    const { command, runtime } = await handoffFixture(t, { yaml });
    const session = runtime.session;
    const report = async (arg = "", level = "info") => {
      const notices = await command(`/alehouse-delegation --status${arg}`);
      assert.equal(notices.length, 1);
      assert.equal(notices[0][1], level);
      return notices[0][0];
    };
    const before = await report();
    assert.match(before, /fixture: status \(role preset\)/u);
    assert.match(before, /helper: team \(default\)/u);
    assert.match(before, /blocked: missing_one \(not registered\), .*\+1 more/u);
    assert.doesNotMatch(before, /PRIVATE_INPUT|missing_four|Slot preview/u);
    assert.match(await report(" fixture"), /d1: "plugin-entry-fixture\/scout-child" · off → off/u);
    assert.match(await report(" helper"), /d1: "plugin-entry-fixture\/child" · off → off/u);
    await command("/alehouse-delegation status");
    await command("/alehouse-delegation off");
    await writeFile(userYaml, "version: 1\n");
    const [[saved]] = await command("/alehouse-delegation settings --json");
    assert.equal(JSON.parse(saved).state, "no_roles");
    const entries = session.sessionManager.getEntries();
    const after = await report();
    assert.match(after, /Session choice: Off · mode: lead/u);
    assert.match(after, /fixture: status \(role preset\)/u);
    assert.match(after, /helper: status \(default\)/u);
    const blocked = await report(" blocked");
    assert.match(blocked, /missing_four \(not registered\)/u);
    assert.doesNotMatch(blocked, /PRIVATE_INPUT|Slot preview|helper:|fixture:|read \(/u);
    const preview = await report(" helper");
    assert.equal(preview.match(/"plugin-entry-fixture\/scout-child" · off → off/gu)?.length, 5);
    assert.doesNotMatch(preview, /missing_one|fixture:|PRIVATE_INPUT/u);
    const unknown = await report(" UNKNOWN_INPUT", "warning");
    assert.match(unknown, /^No such role in this session\./u);
    assert.doesNotMatch(unknown, /UNKNOWN_INPUT/u);
    assert.match(await report(" helper extra", "warning"), /^Usage: .* --status/u);
    assert.deepEqual(session.sessionManager.getEntries(), entries);
    assert(!session.getActiveToolNames().includes("agent_spawn"));
    assert.equal(await readFile(userYaml, "utf8"), "version: 1\n");
  });

  for (const [tool, presets] of [
    ["read", ["wide", "team"]],
    ["missing_fixture_tool", []],
  ]) {
    test(`/alehouse-delegation completes presets only for offered roles following the default (${tool})`, async (t) => {
      const { parent } = await fixture(t, { yaml: withHelper(tool) });
      const complete = completions(parent);
      assert.deepEqual(complete(""), ["settings", "--status", "on", "off", ...presets]);
      assert.deepEqual(complete("--status "), [
        "--status fixture",
        "--status helper",
        "--status --help",
      ]);
      assert.deepEqual(complete("--status h"), ["--status helper"]);
      assert.deepEqual(complete("--status --h"), ["--status --help"]);
      assert.deepEqual(
        complete("w"),
        presets.filter((name) => name.startsWith("w")),
      );
      assert.deepEqual(complete("settings --j"), ["settings --json"]);
    });
  }

  test("/alehouse-delegation on resumes when every role has its own preset", async (t) => {
    const f = await fixture(t, {
      yaml: wide.replace("    presets:\n", "    rolePresets: { fixture: wide }\n    presets:\n"),
    });
    const command = async (text) => {
      await f.parent.prompt(text, { preflightResult: () => {} });
      return f.notices.splice(0);
    };
    const [summary] = await command("/alehouse-delegation");
    assert.match(summary, /Every role in this session uses its own role preset/);
    assert.match(summary, /Change it with \/alehouse-delegation on or off\./);
    assert.doesNotMatch(summary, /default preset:|or a preset name/);
    assert.deepEqual(await command("/alehouse-delegation team"), [
      "Every role in this session uses its own role preset; the default changes no route.",
    ]);
    assert.deepEqual(await command("/alehouse-delegation off"), [
      "Delegation is off: the agent_* tools are hidden until you turn it on.",
    ]);
    assert.deepEqual(await command("/alehouse-delegation team"), [
      "Every role in this session uses its own role preset; the default changes no route.",
    ]);
    assert(!f.parent.getActiveToolNames().includes("agent_spawn"));
    assert.deepEqual(await command("/alehouse-delegation on"), [
      "Delegation is on for this session.",
    ]);
    assert(f.parent.getActiveToolNames().includes("agent_spawn"));
  });

  test("a role preset can run without any default preset", async (t) => {
    const f = await fixture(t, {
      yaml: wide
        .replace("      wide:", "      alternate:")
        .replace("defaultPreset: team", "rolePresets: { fixture: team }"),
    });
    assert.equal((await f.status()).preset, undefined);
    const result = await f.call("agent_spawn", {
      agent: "finch",
      role: "fixture",
      reasoning_difficulty: 2,
      prompt: "Use this role's preset.",
      label: "Role preset",
      wait: true,
    });
    assert.equal(result.tasks[0].status, "completed");
    assert.deepEqual(
      f.requests.map(({ model }) => model),
      ["child"],
    );
  });

  test("settings reports text layers, redacts unsafe parse input, and withholds untrusted workspace", async (t) => {
    const f = await fixture(t, { yaml: "version: 1\n" });
    const report = async () => {
      const dispositions = [];
      await f.parent.prompt("/alehouse-delegation settings", {
        preflightResult: (value) => dispositions.push(value),
      });
      assert.deepEqual(dispositions, ["handled"]);
      return onlyNotice(f.notices.splice(0));
    };
    const none = { state: "no_roles", enabled: false, roles: [] };
    assert.deepEqual(await f.status(), none);
    // A workspace may not declare roles: read, this file would be invalid.
    const workspace = join(cwd, ".pi");
    await mkdir(workspace, { recursive: true });
    t.after(() => rm(workspace, { recursive: true, force: true }));
    await writeFile(join(workspace, "alehouse.yaml"), configured);
    assert.deepEqual(await f.status(), none);

    const emptyReport = await report();
    assert.match(emptyReport, /^Delegation settings \|/u);
    assert.match(emptyReport, /User YAML: present; Workspace YAML: withheld \(project trust\)/u);
    assert.match(emptyReport, /enabled: false \(default\)/u);
    assert.match(emptyReport, /mode: lead \(default\)/u);
    assert.match(emptyReport, /modes: manual, lead, supervisor \(default\)/u);
    assert.match(emptyReport, /roles: none \(user-only\)/u);
    const paths = emptyReport.split("\n").slice(-3);
    assert.match(paths[0], /^Configuration guide: ".*\/delegation\.md"$/u);
    assert.match(paths[1], /^JSON Schema: ".*\/alehouse\.schema\.json"$/u);
    assert.equal(JSON.parse(/^User settings: (.+)$/u.exec(paths[2])[1]), userYaml);
    assert.match(emptyReport, /ui\.beerMugs: false \(default; arrows\)/u);

    // Rich valid user YAML: report names source layers without dumping role instructions.
    const rich = `${configured}  capacity:\n    concurrencyPerProvider: 6\n    byProvider: { "local\\nsecret": 2 }\nui:\n  beerMugs: true\n  cacheHitRate: {warningBelow: 95, colors: {normal: cyan}}\n`;
    await writeFile(userYaml, rich);
    const richReport = await report();
    assert.match(richReport, /enabled: true \(user\)/u);
    assert.match(richReport, /mode: lead \(default\)/u);
    assert.match(richReport, /childSkills: false \(user\)/u);
    assert.match(richReport, /roles: fixture \(user-only\)/u);
    assert.match(richReport, /defaultPreset: "team" \(user\)/u);
    assert.match(richReport, /presets: "team" \(user\)/u);
    assert.match(richReport, /concurrencyPerProvider: 6 \(user\)/u);
    assert.match(richReport, /"local\\nsecret"=2 \(user\)/u);
    assert.match(richReport, /ui\.beerMugs: true \(user; mugs\)/u);
    assert.match(
      richReport,
      /ui\.cacheHitRate .*warningBelow: 95 \(user\), criticalBelow: 90 \(default\), colors\.normal: cyan \(user\), colors\.warning: warning \(default\), colors\.critical: error \(default\)/u,
    );
    assert(!richReport.includes(instructions), "report must not dump role instructions");
    assert.equal(await readFile(userYaml, "utf8"), rich);

    // Malformed YAML: line/column only, never echo private input values.
    const secret = "PRIVATE_DO_NOT_ECHO";
    await writeFile(userYaml, `version: 1\ndelegation: [${secret}\n`);
    const parseErr = await report();
    assert.match(parseErr, /^Invalid alehouse\.yaml: user settings at line \d+, column \d+\./u);
    assert(!parseErr.includes(secret));
    const suffix = [
      "If you edit alehouse.yaml, start a new session (/new in the TUI) to load the changes.",
      ...paths,
    ];
    assert.deepEqual(parseErr.split("\n").slice(1).filter(Boolean), suffix);
    assert.equal(await readFile(userYaml, "utf8"), `version: 1\ndelegation: [${secret}\n`);

    // Only preset versions are strings. Keep the fix near the paths, below long usage rows.
    const numeric = configured.replace("version: fixture-v1", "version: 913427");
    await writeFile(userYaml, numeric);
    assert.deepEqual(await f.status(), { state: "invalid_settings" });
    const invalid = await report();
    const tail = invalid.split("\n").filter(Boolean).slice(-5);
    assert.match(
      tail[0],
      /delegation\.models\.presets\.\*\.version: expected a string.*version: '1'/u,
    );
    assert.deepEqual(tail.slice(1), suffix);
    assert.doesNotMatch(invalid, /913427|UTF-16/u);
    assert(!invalid.includes(instructions));
    await writeFile(userYaml, configured.replace("version: 1", "version: '1'"));
    const envelope = await report();
    assert.match(envelope, /^Invalid alehouse\.yaml:/u);
    assert.doesNotMatch(envelope, /version: '1'|preset version/u);

    // Invalid validator value: fixed field + reason, never echo input values.
    await writeFile(userYaml, `version: 1\ndelegation:\n  mode: ${secret}\n`);
    const fieldErr = await report();
    assert.match(
      fieldErr,
      /delegation: invalid \(user settings: delegation\.mode: invalid or reserved mode name\)/u,
    );
    assert(!fieldErr.includes(secret));
    assert.deepEqual(fieldErr.split("\n").slice(-3), paths);

    // A user's modes: names and source, never their guideline text.
    await writeFile(
      userYaml,
      `version: 1\ndelegation:\n  mode: pair\n  modes:\n    solo: { guideline: ${secret} }\n    pair: { guideline: Work alongside Agents. }\n`,
    );
    const modesReport = await report();
    assert.match(modesReport, /mode: pair \(user\)/u);
    assert.match(modesReport, /modes: solo, pair \(user\)/u);
    assert(!modesReport.includes(secret));
    await writeFile(
      userYaml,
      `version: 1\ndelegation:\n  modes:\n    solo: { guideline: Work alone. }\n`,
    );
    const unnamed = await report();
    assert.match(
      unnamed,
      /delegation: invalid \(effective: delegation\.mode: does not name a defined mode; choose one, or define it under delegation\.modes\)/u,
    );
  });
}
