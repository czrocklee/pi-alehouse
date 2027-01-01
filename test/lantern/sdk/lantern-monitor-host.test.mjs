// Pi's pinned extension runner, widget/footer lifecycle and renderer switch,
// with an inert terminal and in-memory journal. No host startup or provider.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import test from "node:test";
import {
  Box,
  Container,
  Editor,
  indexedColor,
  rgbColor,
  StdinBuffer,
  stripTerminalSequences,
  TuiAltScreen,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { fixtureWorkspace, isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";
import {
  FOOTER_INDICATOR_CLICK_EVENT,
  HEALTH_INDICATOR,
} from "../../../src/shared/overlay-protocol.mjs";
import { APPROVAL_UI_EVENT } from "../../../src/shared/ui-prompt-observer.mjs";
import { STATS_SOURCE_ATTACH } from "../../../src/shared/stats-protocol.mjs";

const agentDir = isolateFixtureAgentDir("lantern");
const { createEventBus, ExtensionRunner, getAgentDir, initTheme, InteractiveMode, SessionManager } =
  await import("@earendil-works/pi-coding-agent");
assert.equal(getAgentDir(), agentDir);
const defaultCwd = fixtureWorkspace();
const footerLocation = "~/lantern"; // Same visible path even under a long private TMPDIR.
const settingsName = "alehouse.yaml";
const settingsPath = join(agentDir, settingsName);
const example =
  "version: 1\nui:\n  footer:\n    left: [model, context]\n    right: [cost, health]\n";
const disabled = "version: 1\nui: { footer: false }\n";
const privateInput = "SYNTHETIC_PRIVATE_YAML";
const malformed = `version: 1\nui: { footer: [${privateInput}\n`;
function configure(t, yaml) {
  writeFileSync(settingsPath, yaml, { flag: "wx" });
  t.after(() => unlinkSync(settingsPath));
}

const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
const sdkModule = (path) => import(new URL(path, sdk).href);
const { createExtensionRuntime, loadExtensionFromFactory } = await sdkModule(
  "core/extensions/loader.js",
);
const { createInteractiveTuiReference } = await sdkModule("modes/interactive/tui-renderer.js");
const { createChatViewport } = await sdkModule("modes/interactive/chat-viewport.js");
const jiti = createJiti(import.meta.url, { fsCache: false });
const { default: lantern } = await jiti.import("../../../packages/lantern/index.ts");
const { joinDock, stackedOverlayOptions } = await jiti.import(
  "../../../packages/joinery/controls.ts",
);
const MONITOR_WIDGET = "lantern-monitor-host";
const tick = () => new Promise((resolve) => setImmediate(resolve));
const plain = stripTerminalSequences;
const component = (...lines) => ({ invalidate() {}, render: () => lines });
globalThis.fetch = () => assert.fail("LAN/provider IO is forbidden in this fixture");
initTheme("dark", false);

async function newRunner({
  tag = "original",
  tokens = 250,
  cwd = defaultCwd,
  projectTrusted = false,
  empty = false,
} = {}) {
  const manager = SessionManager.inMemory(cwd);
  if (!empty)
    manager.appendMessage({
      role: "assistant",
      api: "openai-responses",
      provider: "synthetic",
      model: tag,
      content: [{ type: "text", text: "SYNTHETIC_PRIVATE_BODY" }],
      usage: {
        input: tokens,
        output: 20,
        cacheRead: 80,
        cacheWrite: 0,
        totalTokens: tokens + 100,
        cost: { input: 0.1, output: 0.025, cacheRead: 0, cacheWrite: 0, total: 0.125 },
      },
      stopReason: "stop",
      timestamp: 1,
    });
  const runtime = createExtensionRuntime();
  runtime.getThinkingLevel = () => "off";
  runtime.getSessionName = () => manager.getSessionName();
  const events = createEventBus();
  const extension = await loadExtensionFromFactory(lantern, cwd, events, runtime);
  const runner = new ExtensionRunner([extension], runtime, cwd, manager, {});
  // This renderer-only fixture has no AgentSession or prompt templates.
  runtime.getCommands = () =>
    runner.getRegisteredCommands().map(({ invocationName }) => ({
      name: invocationName,
      source: "extension",
    }));
  runner.getModel = () => ({
    id: tag,
    provider: "synthetic",
    api: "openai-responses",
    contextWindow: 1000,
  });
  runner.getContextUsageFn = () => ({ tokens, contextWindow: 1000, percent: tokens / 10 });
  runner.isProjectTrustedFn = () => projectTrusted;
  const errors = [];
  runner.onError((error) => errors.push(error));
  return { runner, errors, events };
}

function command(runner, panel, args = "") {
  return piCommand(runner, `alehouse-${panel}`, args);
}

function piCommand(runner, name, args = "") {
  const spec = runner.getCommand(name);
  assert.ok(spec, `/${name} is registered`);
  return spec.handler(args, runner.createCommandContext());
}

const start = (runner, reason = "startup") => runner.emit({ type: "session_start", reason });
const shutdown = (runner, reason = "quit") => runner.emit({ type: "session_shutdown", reason });
const beforeCompact = (runner) =>
  runner.emit({
    type: "session_before_compact",
    preparation: {},
    branchEntries: runner.sessionManager.getBranch(),
    reason: "manual",
    signal: new AbortController().signal,
  });
const compactFailed = (runner) =>
  runner.emit({ type: "session_compact_failed", aborted: false, reason: "manual" });
const compactGlyph = /[⠛⠶⣤⣀⢀⠠⠐⠘⠙]/u;

function animationClock(t, renderer) {
  let elapsed = 0;
  const renders = t.mock.method(renderer, "requestRender", () => {}).mock;
  t.mock.method(performance, "now", () => elapsed);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  return (milliseconds = 125) => {
    renders.resetCalls();
    for (let ms = 0; ms < milliseconds; ms += 125) {
      const step = Math.min(125, milliseconds - ms);
      elapsed += step;
      t.mock.timers.tick(step);
    }
    return renders.callCount();
  };
}

const stop = (renderer) => renderer.stop({ preserveScreen: true });

function inertHost(t) {
  const titles = [];
  const terminal = {
    columns: 120,
    rows: 32,
    start() {},
    stop() {},
    write() {},
    setTitle: (title) => titles.push(title),
    hideCursor() {},
    showCursor() {},
  };
  const builtInFooter = component("Built-in fixture footer");
  const editor = {
    ...component("Fixture editor"),
    handleInput() {},
    getText: () => "",
    setText() {},
  };
  const notices = [];
  const statuses = new Map();
  const footerWrites = [];
  const host = Object.assign(Object.create(InteractiveMode.prototype), {
    options: { tuiMode: "fullscreen" },
    runtimeHost: {
      session: {
        settingsManager: {
          getFullscreenCopyOnSelect: () => false,
          getFullscreenWheelScrollLines: () => "auto",
          getShowTerminalProgress: () => false,
        },
      },
    },
    editor,
    editorContainer: new Container(),
    widgetContainerAbove: new Container(),
    widgetContainerBelow: new Container(),
    extensionWidgetsAbove: new Map(),
    extensionWidgetsBelow: new Map(),
    extensionDialogs: [],
    extensionTerminalInputSubscriptions: new Set(),
    footer: builtInFooter,
    footerContainer: new Container(),
    setExtensionFooter(factory) {
      footerWrites.push(factory);
      InteractiveMode.prototype.setExtensionFooter.call(this, factory);
    },
    footerDataProvider: {
      getGitBranch: () => undefined,
      getExtensionStatuses: () => statuses,
      onBranchChange: () => () => {},
      setExtensionStatus(key, value) {
        if (value === undefined) statuses.delete(key);
        else statuses.set(key, value);
      },
    },
    showExtensionNotify: (message, level) => notices.push({ message, level }),
    themeController: { rebindTui() {} },
    programStatus: { setBlocked() {} },
  });
  host.renderer = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  host.ui = createInteractiveTuiReference(() => host.renderer);
  const document = component("Synthetic transcript"),
    pending = new Container(),
    status = new Container();
  host.editorContainer.addChild(editor);
  host.footerContainer.addChild(builtInFooter);
  host.renderWidgets();
  host.fullscreenLayoutRoot = createChatViewport({
    document,
    pendingMessages: pending,
    status,
    widgetsAbove: host.widgetContainerAbove,
    editor: host.editorContainer,
    widgetsBelow: host.widgetContainerBelow,
    footer: host.footerContainer,
  }).root;
  host.mountInteractiveTui(host.renderer, [
    document,
    pending,
    status,
    host.widgetContainerAbove,
    host.editorContainer,
    host.widgetContainerBelow,
    host.footerContainer,
  ]);
  host.ui.setFocus(editor);
  host.ui.start();
  t.after(() => {
    host.clearExtensionTerminalInputListeners();
    host.setExtensionFooter(undefined);
    host.clearExtensionWidgets();
    stop(host.renderer);
  });
  const paintOnce = () => {
    host.renderer.renderNow();
    return host.renderer.getScreenLines().map(plain);
  };
  const text = () => {
    // The docked panels measure height bottom-up, settling over paints.
    for (let pass = 0; pass < 3; pass++) host.renderer.renderNow();
    return paintOnce();
  };
  const click = (needle) => {
    const lines = text();
    const y = lines.findIndex((line) => line.includes(needle));
    assert.ok(y >= 0, `could not find ${needle} in fullscreen`);
    const x = visibleWidth(lines[y].slice(0, lines[y].indexOf(needle)));
    terminalInput(`\x1b[<0;${x + 1};${y + 1}M`);
    terminalInput(`\x1b[<0;${x + 1};${y + 1}m`);
  };
  const footerLine = () => text().at(-1);
  const terminalInput = (text) => host.renderer.handleTerminalInput(text);
  const widget = () =>
    host.extensionWidgetsAbove.get(MONITOR_WIDGET) ??
    host.extensionWidgetsBelow.get(MONITOR_WIDGET);
  return {
    host,
    document,
    paintOnce,
    text,
    click,
    terminalInput,
    footerLine,
    notices,
    widget,
    editor,
    footerWrites,
    titles,
  };
}

async function tuiRunner(t, options) {
  const f = inertHost(t);
  const { runner, errors, events } = await newRunner(options);
  runner.setUIContext(f.host.createExtensionUIContext(), "tui");
  t.after(() => shutdown(runner));
  return { f, runner, errors, events };
}

function assertSummary(notice, pattern, details, reason) {
  assert.equal(notice.level, "info");
  assert.match(notice.message, pattern);
  assert.match(notice.message, details);
  if (reason) assert.match(notice.message, reason);
  assert.doesNotMatch(notice.message, /SYNTHETIC_PRIVATE_BODY/);
  assert.equal(plain(notice.message), notice.message, "summary is plain text");
}

async function assertMonitoring(runner, f) {
  await command(runner, "stats");
  assert.match(f.text().join("\n"), /\bStats\b/);
  await tick(); // A new column width can require a first paint before focus.
  assert.equal(f.host.ui.getFocusedComponent(), f.host.renderer.overlayStack.at(-1).component);
  await command(runner, "stats");
  await command(runner, "cost");
  await command(runner, "context");
  const screen = f.text().join("\n");
  assert.match(screen, /[─│] {1,2}Usage · estimated cost /);
  assert.match(screen, /\bContext\b/);
  await tick();
  assert.equal(f.host.renderer.overlayStack.length, 2);
}

if (process.argv[2] === "--rpc-fixture") {
  // Actual RPC adapters write notifications to stdout and exit on stdin EOF.
  // The command-only session refuses all prompt strings not admitted by this fixture.
  const { runRpcMode } = await sdkModule("modes/rpc/rpc-mode.js");
  writeFileSync(settingsPath, malformed, { flag: "wx" });
  const { runner } = await newRunner();
  let trustReads = 0;
  runner.isProjectTrustedFn = () => {
    trustReads++;
    return true;
  };
  const noop = () => () => {};
  const mountCalls = [];
  let contextReads = 0;
  let commands = Promise.resolve();
  await runRpcMode({
    setRebindSession() {},
    async dispose() {
      await shutdown(runner);
      assert.deepEqual(mountCalls, [], "RPC never calls the footer or widget ceding/mount APIs");
      assert.equal(trustReads, 0, "RPC does not sample settings trust");
    },
    session: {
      subscribe: noop,
      agent: { subscribe: noop },
      async bindExtensions({ uiContext, mode, onError }) {
        assert.equal(mode, "rpc");
        runner.setUIContext(
          {
            ...uiContext,
            // Pi's RPC adapter silently ignores these factories. Check actual
            // calls, not just messages that survived the adapter.
            setFooter: () => mountCalls.push("footer"),
            setWidget: () => mountCalls.push("widget"),
          },
          mode,
        );
        assert.equal(runner.createContext().hasUI, true);
        runner.onError(onError);
        await start(runner);
      },
      prompt(message, { preflightResult }) {
        // RPC can receive the next request while this fixture awaits injected hooks.
        commands = commands.then(async () => {
          assert.ok(["/alehouse-context", "/alehouse-cost", "/alehouse-stats"].includes(message));
          if (message === "/alehouse-context") {
            if (contextReads++ === 0) {
              runner.isIdleFn = () => false;
              await beforeCompact(runner);
              runner.getContextUsageFn = () => ({
                tokens: 125,
                contextWindow: 1000,
                percent: 12.5,
              });
            } else await compactFailed(runner);
          }
          await piCommand(runner, message.slice(1));
          preflightResult("handled");
        });
        return commands;
      },
    },
  });
} else {
  test.describe("Native monitoring and settings", () => {
    test("does no Context projection or occupancy reads on headless compaction", async (t) => {
      const { runner, errors } = await newRunner();
      const manager = runner.sessionManager;
      for (let index = 0; index < 6_000; index++) manager.appendCustomEntry("fixture", index);
      const reads = [
        ...["buildSessionProjection", "getEntries"].map((key) => t.mock.method(manager, key)),
        t.mock.method(runner, "getContextUsageFn"),
      ];
      assert.equal(runner.createContext().mode, "print");
      assert.equal(runner.createContext().hasUI, false);
      t.after(() => shutdown(runner));
      await start(runner);
      await beforeCompact(runner);
      await compactFailed(runner);
      for (const read of reads) assert.equal(read.mock.callCount(), 0, read.name);
      assert.deepEqual(errors, []);
    });

    test("mounts the configured footer and inspects later edits without applying them", async (t) => {
      configure(t, example);
      const f = inertHost(t);
      const { runner, errors } = await newRunner();
      runner.setUIContext(f.host.createExtensionUIContext(), "tui");
      t.after(() => shutdown(runner));
      await start(runner);
      assert.equal(f.footerWrites.length, 1);
      assert.ok(f.host.customFooter);
      const row = f.footerLine();
      assert.match(row, /^original .*250\/1\.0k.*↑330.*○\s*$/);
      assert.ok(!row.includes(footerLocation));
      assert.doesNotMatch(row, /Built-in fixture footer/);
      f.click("↑330");
      assert.match(f.text().join("\n"), /─ Usage · estimated cost /);
      f.click("250/1.0k");
      const live = f.text();
      assert.match(live.join("\n"), /─ Context /);
      assert.equal(f.host.renderer.overlayStack.length, 2);
      assert.deepEqual(f.notices, []);

      writeFileSync(settingsPath, "version: 1\nui: { footer: false, borderLabels: false }\n");
      await command(runner, "stats", "footer");
      assert.equal(f.notices.length, 1);
      assert.match(f.notices[0].message, /false \(user; no Lantern footer\)/);
      assert.match(f.notices[0].message, /false \(user; inset\)/);
      assert.equal(f.footerWrites.length, 1, "inspection leaves the footer slot alone");
      assert.deepEqual(f.text(), live, "the recipe and label placement are still the startup ones");
      assert.deepEqual(errors, []);
    });

    test("moves controls across sides and claims each foreign status at most once", async (t) => {
      configure(
        t,
        'version: 1\nui:\n  footer:\n    left: [health, otherStatuses, model]\n    right: ["status:build", context]\n',
      );
      const f = inertHost(t);
      const { runner, errors, events } = await newRunner();
      const ui = f.host.createExtensionUIContext();
      runner.setUIContext(ui, "tui");
      t.after(() => shutdown(runner));
      ui.setStatus("build", "Build OK");
      ui.setStatus("tests", "Foreign tests");
      const clicks = [];
      events.on(FOOTER_INDICATOR_CLICK_EVENT, (click) => {
        clicks.push([click.key, click.handled]);
        if (click.key === "build") click.handled = true;
      });
      await start(runner);
      const row = f.footerLine();
      assert.match(row, /^○ .*Foreign tests.*original\s+Build OK.*250\/1\.0k/);
      assert.equal(row.split("Build OK").length, 2, "otherStatuses excludes explicit status keys");
      assert.doesNotMatch(row, /↑|↓|\$0\.125/);
      for (const label of ["Build OK", "Foreign tests", "original"]) {
        f.click(label);
        assert.equal(f.host.renderer.hasOverlayEntries, false, `${label} cannot open hidden Cost`);
      }
      assert.deepEqual(clicks, [
        ["build", false],
        ["tests", false],
      ]);
      f.click("○");
      assert.match(f.text().join("\n"), /\bStats\b/);
      assert.equal(f.host.renderer.getFocusedComponent(), f.editor);
      const [stats] = f.host.renderer.overlayStack;
      await command(runner, "stats");
      assert.equal(f.host.renderer.getFocusedComponent(), stats.component);
      f.terminalInput("\x1b");
      assert.equal(f.host.renderer.hasOverlayEntries, false);
      f.click("250/1.0k");
      assert.equal(f.host.renderer.overlayStack.length, 1);
      assert.match(f.text().join("\n"), /\bContext\b/);
      await command(runner, "cost");
      assert.equal(f.host.renderer.overlayStack.length, 2, "Cost remains available by command");
      assert.match(f.text().join("\n"), /─ Usage · estimated cost /);
      assert.deepEqual(f.notices, []);
      assert.deepEqual(errors, []);
    });

    for (const [condition, yaml, diagnostic] of [
      ["an explicit false footer", disabled],
      ["malformed YAML", malformed, /user settings at line \d+, column \d+/],
      [
        "an unknown root field",
        `${example}theme: {name: dark}\n`,
        /user settings at line 6, column 1/,
      ],
      [
        "an unknown bare part",
        "version: 1\nui: { footer: { left: [model, build], right: [health] } }\n",
        /ui\.footer/,
      ],
    ])
      test(`preserves a foreign footer with ${condition}`, async (t) => {
        configure(t, yaml);
        const f = inertHost(t);
        const { runner, errors } = await newRunner();
        const ui = f.host.createExtensionUIContext();
        const foreign = component("Foreign fixture footer");
        ui.setFooter(() => foreign);
        runner.setUIContext(ui, "tui");
        t.after(() => shutdown(runner));
        await start(runner);
        assert.equal(f.host.customFooter, foreign);
        assert.equal(f.footerWrites.length, 1, "no install or clear was attempted");
        assert.match(f.footerLine(), /Foreign fixture footer/);
        await assertMonitoring(runner, f);
        assert.equal(f.notices.length, diagnostic ? 1 : 0);
        if (diagnostic) {
          assert.equal(f.notices[0].level, "warning");
          assert.match(f.notices[0].message, /alehouse\.yaml/);
          assert.match(f.notices[0].message, diagnostic);
          assert.ok(!f.notices[0].message.includes(privateInput));
          assert.ok(!f.notices[0].message.includes(agentDir));
        }
        await start(runner, "new");
        await shutdown(runner);
        assert.equal(f.host.customFooter, foreign);
        assert.equal(f.footerWrites.length, 1, "neither restart nor shutdown touches the slot");
        assert.equal(f.notices.length, diagnostic ? 1 : 0, "a bad file is reported only once");
        assert.equal(readFileSync(settingsPath, "utf8"), yaml);
        assert.deepEqual(errors, []);
      });

    test("keeps Pi's footer when YAML is missing or omits ui.footer", async (t) => {
      const f = inertHost(t);
      const { runner, errors } = await newRunner();
      runner.setUIContext(f.host.createExtensionUIContext(), "tui");
      t.after(() => shutdown(runner));
      for (const reason of ["startup", "new"]) {
        if (reason === "new") configure(t, "version: 1\nui: { borderLabels: false }\n");
        await start(runner, reason);
        assert.deepEqual(f.footerWrites, [], "no install or clear was attempted");
        assert.equal(f.host.customFooter, undefined);
        assert.match(f.footerLine(), /Built-in fixture footer/);
        await assertMonitoring(runner, f);
      }
      assert.deepEqual(f.notices, []);
      assert.deepEqual(errors, []);
    });

    test("gates workspace YAML by each native session's own trust", async (t) => {
      configure(t, example);
      const cwd = join(defaultCwd, "workspace-trust");
      mkdirSync(join(cwd, ".pi"), { recursive: true });
      writeFileSync(join(cwd, ".pi", settingsName), disabled, { flag: "wx" });
      const withheld = inertHost(t);
      const admitted = inertHost(t);
      const first = await newRunner({ cwd, tag: "withheld", projectTrusted: false });
      const second = await newRunner({ cwd, tag: "admitted", projectTrusted: true });
      assert.notEqual(
        first.runner.sessionManager.getSessionId(),
        second.runner.sessionManager.getSessionId(),
      );
      first.runner.setUIContext(withheld.host.createExtensionUIContext(), "tui");
      second.runner.setUIContext(admitted.host.createExtensionUIContext(), "tui");
      t.after(() => shutdown(first.runner));
      t.after(() => shutdown(second.runner));
      await start(first.runner);
      await start(second.runner);
      assert.match(withheld.footerLine(), /^withheld .*250\/1\.0k.*↑330/);
      assert.equal(withheld.footerWrites.length, 1);
      assert.deepEqual(withheld.notices, []);
      assert.match(admitted.footerLine(), /Built-in fixture footer/);
      assert.deepEqual(
        admitted.footerWrites,
        [],
        "illegal trusted workspace footer blocks mounting the user recipe",
      );
      assert.equal(admitted.notices.length, 1);
      assert.equal(admitted.notices[0].level, "warning");
      assert.match(admitted.notices[0].message, /workspace.*ui\.footer/);
      await assertMonitoring(first.runner, withheld);
      await assertMonitoring(second.runner, admitted);
      assert.match(withheld.text().join("\n"), /│ withheld/);
      assert.doesNotMatch(withheld.text().join("\n"), /│ admitted/);
      assert.match(admitted.text().join("\n"), /│ admitted/);
      assert.doesNotMatch(admitted.text().join("\n"), /│ withheld/);
      assert.deepEqual(first.errors, []);
      assert.deepEqual(second.errors, []);
    });

    test("restores Pi's footer on reconfiguration and can mount again", async (t) => {
      configure(t, example);
      const f = inertHost(t);
      const { runner, errors } = await newRunner();
      runner.setUIContext(f.host.createExtensionUIContext(), "tui");
      t.after(() => shutdown(runner));
      await start(runner);
      assert.ok(f.host.customFooter);
      for (const yaml of [disabled, malformed]) {
        const previous = f.host.customFooter;
        const writes = f.footerWrites.length;
        writeFileSync(settingsPath, yaml);
        assert.match(f.footerLine(), /^original .*250\/1\.0k.*↑330/);
        assert.equal(f.host.customFooter, previous, "painting uses the session startup snapshot");
        await start(runner, "new");
        assert.equal(f.host.customFooter, undefined);
        assert.match(f.footerLine(), /Built-in fixture footer/);
        assert.deepEqual(
          f.footerWrites.slice(writes),
          [undefined],
          "only the owned slot is cleared",
        );
        await assertMonitoring(runner, f);
        writeFileSync(settingsPath, example);
        await start(runner, "new");
        assert.ok(f.host.customFooter);
        assert.notEqual(f.host.customFooter, previous);
        assert.equal(f.footerWrites.length, writes + 2);
        assert.match(f.footerLine(), /^original .*250\/1\.0k.*↑330/);
        assert.equal(f.host.renderer.hasOverlayEntries, false);
      }
      assert.deepEqual(
        f.notices.map(({ level }) => level),
        ["warning"],
      );
      assert.deepEqual(errors, []);
    });

    test("can paint statuses without reading omitted fields", async (t) => {
      configure(t, 'version: 1\nui: { footer: { left: [health], right: ["status:build"] } }\n');
      const f = inertHost(t);
      const { runner, errors } = await newRunner();
      const ui = f.host.createExtensionUIContext();
      runner.setUIContext(ui, "tui");
      t.after(() => shutdown(runner));
      ui.setStatus("build", "Build OK");
      const reads = [
        ...["getEntries", "getEntryCount", "getLeafId", "getBranch"].map((key) =>
          t.mock.method(runner.sessionManager, key),
        ),
        t.mock.method(runner, "getContextUsageFn"),
        t.mock.method(f.host.footerDataProvider, "getGitBranch"),
        t.mock.method(f.host.footerDataProvider, "onBranchChange"),
      ];
      await start(runner);
      assert.match(f.footerLine(), /^○\s+Build OK\s*$/);
      for (const read of reads) assert.equal(read.mock.callCount(), 0, read.name);
      await assertMonitoring(runner, f);
      assert.deepEqual(errors, []);
    });

    test("never reads footer settings or mounts panels in print mode", async (t) => {
      configure(t, malformed);
      const f = inertHost(t);
      const { runner, errors } = await newRunner();
      const trust = t.mock.method(runner, "isProjectTrustedFn");
      // Even if a headless bridge supplies UI callbacks, the mode is not TUI.
      runner.setUIContext(f.host.createExtensionUIContext(), "print");
      t.after(() => shutdown(runner));
      await start(runner);
      assert.deepEqual(f.notices, [], "no diagnostic from the malformed YAML");
      for (const name of ["context", "cost", "stats"]) await command(runner, name);
      assert.equal(f.host.extensionWidgetsAbove.size, 0);
      assert.equal(f.host.extensionWidgetsBelow.size, 0);
      assert.equal(f.host.renderer.hasOverlayEntries, false);
      await shutdown(runner);
      assert.deepEqual(f.footerWrites, []);
      assert.deepEqual(
        f.notices.map(({ level }) => level),
        ["info", "info", "info"],
      );
      assert.equal(trust.mock.callCount(), 0, "print does not sample settings trust");
      assert.deepEqual(errors, []);
    });
  });

  for (const outcome of ["success", "failure"])
    test(`Context opens mid-compaction with frozen composition, then thaws on ${outcome}`, async (t) => {
      const f = inertHost(t);
      const { runner, errors } = await newRunner();
      runner.setUIContext(f.host.createExtensionUIContext(), "tui");
      const manager = runner.sessionManager;
      const firstKept = manager.appendMessage({ role: "user", content: "Retained", timestamp: 2 });
      runner.isIdleFn = () => false;
      t.after(() => shutdown(runner));
      await start(runner);
      assert.equal(f.host.customFooter, undefined);
      assert.equal(f.host.renderer.hasOverlayEntries, false);
      f.text();
      const advance = animationClock(t, f.host.renderer);
      await beforeCompact(runner);
      assert.equal(advance(750), 0, "a closed standalone Context requests no animation frames");

      // Pi appends the summary before notifying extensions of success. For a
      // failed attempt, use an independent branch change to test the thaw.
      const entryId =
        outcome === "success"
          ? manager.appendCompaction("Fixture compacted branch", firstKept, 250)
          : manager.branchWithSummary(firstKept, "Fixture alternate branch");
      const summary = outcome === "success" ? /Compaction summary/ : /Branch summary/;
      const summaryRole = outcome === "success" ? "compactionSummary" : "branchSummary";
      assert.ok(
        manager.buildSessionProjection().messages.some((message) => message.role === summaryRole),
        "Pi already sees a summary on the changed branch",
      );
      runner.getContextUsageFn = () => ({ tokens: 125, contextWindow: 1000, percent: 12.5 });
      const reprojection = t.mock.method(manager, "buildSessionProjection").mock;
      await command(runner, "context");
      const frozen = f.text().join("\n");
      assert.match(frozen, /█+░+ 250\/1\.0k · ⣀ 0s/u);
      assert.doesNotMatch(frozen, summary);
      assert.equal(
        reprojection.callCount(),
        0,
        "mid-compaction paint does not read the changed branch",
      );
      assert.equal(advance(), 1, "a mid-compaction panel becomes an animation consumer");
      assert.match(f.text().join("\n"), /250\/1\.0k.*⢀ 0s/u);

      if (outcome === "failure") {
        f.host.ui.terminal.rows = 4;
        const hidden = f.text().join("\n");
        assert.doesNotMatch(hidden, /\bContext\b/u);
        assert.doesNotMatch(hidden, compactGlyph);
        assert.equal(advance(750), 0, "a still-pinned but off-screen panel cannot animate");
        f.host.ui.terminal.rows = 32;
        assert.match(f.text().join("\n"), /250\/1\.0k.*⠛ 1s/u);
        assert.equal(
          advance(),
          1,
          "the revealed panel resumes animation without resetting elapsed time",
        );
        await compactFailed(runner);
      } else {
        await runner.emit({
          type: "session_compact",
          compactionEntry: manager.getEntry(entryId),
          fromExtension: false,
          reason: "manual",
        });
      }
      const thawed = f.text().join("\n");
      assert.match(thawed, /125\/1\.0k/u);
      assert.match(thawed, summary);
      assert.doesNotMatch(thawed, compactGlyph);
      assert.equal(advance(750), 0, "settlement retires the animation");
      assert.deepEqual(errors, []);
    });

  test("only complete cover above the native Context progress span stops animation", async (t) => {
    const f = inertHost(t);
    const { runner, errors } = await newRunner();
    runner.isIdleFn = () => false;
    runner.setUIContext(f.host.createExtensionUIContext(), "tui");
    t.after(() => shutdown(runner));
    await start(runner);
    f.text();
    const advance = animationClock(t, f.host.renderer);
    await beforeCompact(runner);
    // This cover is below the later noncapturing Context pin in paint order.
    const backdrop = f.host.renderer.showOverlay(
      component(...Array(f.host.ui.terminal.rows).fill("Backdrop")),
      { anchor: "top-left", width: "100%", nonCapturing: true },
    );
    t.after(() => backdrop.hide());
    await command(runner, "context");
    const initial = f.text();
    assert.match(initial.join("\n"), /⠛ 0s/u);
    for (let hold = 1; hold <= 2; hold++) {
      assert.equal(advance(), 1, "the opening hold still requests each frame");
      assert.match(f.text().join("\n"), /⠛ 0s/u);
    }
    assert.equal(advance(), 1, "a painted overlay underneath Context does not conceal it");
    const frame = f.text();
    const row = frame.findIndex((line) => line.includes("⠶ 0s"));
    assert.ok(row >= 0);
    const col = visibleWidth(frame[row].split("⠶", 1)[0]);
    const width = visibleWidth("⠶ 0s");
    const cover = (offset) =>
      f.host.renderer.showOverlay(component("X"), {
        row,
        col: col + offset,
        width: width - offset,
        nonCapturing: true,
      });
    const partial = cover(1);
    t.after(() => partial.hide());
    assert.match(f.text()[row], /⠶X/u);
    assert.equal(advance(), 1, "an uncovered spinner cell keeps the animation live");
    assert.match(f.text()[row], /⣤X/u);
    partial.hide();

    const opaque = cover(0);
    t.after(() => opaque.hide());
    const covered = f.text().join("\n");
    assert.match(covered, /\bContext\b/u, "the pin is otherwise still visible");
    assert.match(f.text()[row], /X/u);
    assert.doesNotMatch(covered, compactGlyph);
    assert.equal(advance(1000), 0, "higher cells cover the entire progress span");
    opaque.hide();
    assert.match(
      f.paintOnce().join("\n"),
      /⠙ 1s/u,
      "the first uncovered paint has current elapsed time",
    );
    assert.equal(advance(), 1, "the first uncovered paint rearms animation");
    assert.match(f.text()[row], /⠛ 1s/u);
    assert.deepEqual(errors, []);
  });

  test("a native footer animates its painted Context, not an omitted or displaced part", async (t) => {
    configure(t, 'version: 1\nui: { footer: { left: [context], right: ["status:build"] } }\n');
    const f = inertHost(t);
    const { runner, errors } = await newRunner();
    runner.isIdleFn = () => false;
    const ui = f.host.createExtensionUIContext();
    runner.setUIContext(ui, "tui");
    t.after(() => shutdown(runner));
    await start(runner);
    const status = "Fixture build done";
    ui.setStatus("build", status);
    assert.match(f.footerLine(), /250\/1\.0k/u);
    const advance = animationClock(t, f.host.renderer);
    await beforeCompact(runner);
    runner.getContextUsageFn = () => ({ tokens: 125, contextWindow: 1000, percent: 12.5 });
    const expectedFooter = (progress) =>
      `250/1.0k ${progress}`.padEnd(f.host.ui.terminal.columns - status.length) + status;
    assert.equal(f.footerLine().trimEnd(), expectedFooter("-    - 0s"));
    assert.equal(advance(), 1);
    assert.equal(f.footerLine().trimEnd(), expectedFooter("--  -- 0s"));

    f.host.ui.terminal.columns = status.length + 1 + visibleWidth("250/1.0k ⠛ 0s");
    assert.equal(f.footerLine().trimEnd(), expectedFooter("⠛ 0s"));
    assert.equal(advance(), 1);
    assert.equal(f.footerLine().trimEnd(), expectedFooter("⠛ 0s"));
    assert.equal(advance(), 1);
    assert.equal(f.footerLine().trimEnd(), expectedFooter("⠶ 0s"));

    f.host.ui.terminal.columns = status.length + 1;
    assert.equal(f.footerLine().trim(), status);
    assert.equal(advance(875), 0, "the layout omitted Context");
    f.host.ui.terminal.columns = 120;
    assert.equal(f.footerLine().trimEnd(), expectedFooter("  ::   1s"));
    assert.equal(advance(), 1, "restored footer geometry starts animation again");
    assert.equal(f.footerLine().trimEnd(), expectedFooter("  ..   1s"));
    const cover = f.host.renderer.showOverlay(
      component(...Array(f.host.ui.terminal.rows).fill("FULL COVER")),
      { anchor: "top-left", width: "100%", nonCapturing: true },
    );
    t.after(() => cover.hide());
    assert.match(f.footerLine(), /^FULL COVER\s*$/u);
    assert.equal(advance(1000), 0, "whole-viewport cover conceals footer progress");
    cover.hide();
    assert.equal(f.paintOnce().at(-1).trimEnd(), expectedFooter(">====< 2s"));
    assert.equal(advance(), 1, "the first uncovered footer paint resumes animation");
    assert.equal(f.footerLine().trimEnd(), expectedFooter(" >==<  2s"));
    ui.setFooter(() => component("Replacement fixture footer"));
    assert.match(f.footerLine(), /Replacement fixture footer/u);
    assert.equal(advance(750), 0, "the displaced footer has no timer-driven renders");
    await compactFailed(runner);
    assert.deepEqual(errors, []);
  });

  test("Cost and a width-responsive lower dock settle even when the widest model no longer fits", async (t) => {
    const { f, runner, errors } = await tuiRunner(t);
    const manager = runner.sessionManager;
    const sample = manager.getEntries()[0].message;
    for (const model of ["a", "b", "c", "d", "z".repeat(72)])
      manager.appendMessage({ ...sample, model });
    await start(runner);
    const { renderer } = f.host;
    renderer.terminal.rows = 28; // Leave 23 rows above Pi's input area for the two docks.
    const lower = joinDock(renderer);
    const handle = renderer.showOverlay(
      {
        invalidate() {},
        render(width) {
          const height = width >= 90 ? 13 : 2;
          lower.measure(height);
          return Array(height).fill("Lower dock");
        },
      },
      stackedOverlayOptions(lower, { width: 84, nonCapturing: true }),
    );
    t.after(() => {
      handle.hide();
      lower.leave();
    });
    const renders = t.mock.method(renderer, "requestRender", () => {}).mock;
    await command(runner, "cost");
    f.text();
    renders.resetCalls();
    const screen = f.paintOnce().join("\n");
    assert.equal(renders.callCount(), 0, "no more height-driven redraws");
    const [bottom, cost] = renderer.renderedOverlayLayouts;
    assert.ok(bottom.width >= 90);
    assert.equal(bottom.width, cost.width);
    assert.match(screen, /\+\d+ more/);
    assert.deepEqual(errors, []);
  });

  for (const footer of ["built-in", "custom"]) {
    test(`a passive Cost pin leaves the whole draft visible above the ${footer} footer`, async (t) => {
      const custom = footer === "custom";
      if (custom) configure(t, example);
      const { f, runner, errors } = await tuiRunner(t, { empty: custom });
      const { renderer } = f.host;
      renderer.terminal.columns = 40;
      renderer.terminal.rows = 18;
      const editor = new Editor(renderer, { borderColor: (text) => text, selectList: {} });
      f.host.editorContainer.clear();
      f.host.editorContainer.addChild(editor);
      renderer.setFocus(editor);
      await start(runner);
      const bottom = f.paintOnce().at(-1).trimEnd();
      assert.match(bottom, custom ? /250\/1\.0k.*\$0\.000/ : /Built-in fixture footer/);
      await command(runner, "cost");
      const draft = "next question\nwhich model read the fixture?\nhow much did it cost?";
      f.terminalInput(`\x1b[200~${draft}\x1b[201~`);
      for (const rows of [18, 9, 18]) {
        renderer.terminal.rows = rows;
        const lines = f.paintOnce().map((line) => line.trimEnd());
        const screen = lines.join("\n");
        assert.ok(renderer.getFocusedComponent() === editor);
        assert.equal(editor.getText(), draft);
        assert.equal(renderer.overlayStack.length, 1);
        assert.equal(screen.includes("Usage"), rows === 18);
        if (custom && rows === 18) assert.match(screen, /No usage yet\./u);
        assert.ok(screen.includes(draft), screen);
        assert.equal(lines.at(-1), bottom);
      }
      assert.deepEqual(errors, []);
    });
  }

  test("/alehouse-cost close unpins without a mouse, including off-screen, and allows regular mode", async (t) => {
    const { f, runner, errors } = await tuiRunner(t);
    await start(runner);
    f.paintOnce(); // Establish the native footer bounds before checking pin visibility.
    const cost = (arg) => command(runner, "cost", arg);
    await cost("close");
    for (const pinned of [false, true]) {
      if (pinned) {
        await cost();
        await cost();
        assert.equal(f.host.renderer.overlayStack.length, 1);
        assert.match(f.text().join("\n"), /─ Usage · estimated cost /);
      }
      const [overlay] = f.host.renderer.overlayStack;
      for (const arg of ["--help", "clsoe", "close extra"]) {
        await cost(arg);
        assert.equal(f.notices.length, 1);
        const { message } = f.notices.pop();
        assert.match(message, /^Usage: \/alehouse-cost \[close\]/);
        assert.doesNotMatch(message, /^Usage · estimated cost\n|Total:/);
        assert.equal(f.host.renderer.overlayStack.length, Number(pinned));
        assert.equal(f.host.renderer.overlayStack[0], overlay);
        assert.equal(f.host.ui.getFocusedComponent(), f.editor);
      }
    }
    await cost("close");
    assert.equal(f.host.renderer.hasOverlayEntries, false);
    f.host.ui.terminal.rows = 3;
    f.paintOnce();
    await command(runner, "cost");
    assert.equal(f.host.renderer.hasOverlayEntries, true);
    assert.match(f.notices.pop().message, /pinned but needs more free rows/);
    await command(runner, "cost", " close ");
    assert.equal(f.host.renderer.hasOverlayEntries, false);
    f.host.ui.terminal.rows = 32;
    assert.equal(f.host.switchTuiMode("regular"), true);
    await command(runner, "cost", "close");
    assert.deepEqual(f.notices, [], "close never opens a text summary");
    assert.deepEqual(errors, []);
  });

  for (const name of ["stats", "context"])
    test(`/alehouse-${name} close unpins even off-screen; help and typos leave the pin alone`, async (t) => {
      const { f, runner, errors } = await tuiRunner(t);
      await start(runner);
      const { renderer } = f.host;
      const usage =
        name === "stats"
          ? "Usage: /alehouse-stats [close|footer]"
          : "Usage: /alehouse-context [close]";
      const run = (arg) => command(runner, name, arg);
      await run("close");
      assert.equal(renderer.hasOverlayEntries, false);
      for (const rows of [3, 32]) {
        renderer.terminal.rows = rows;
        f.paintOnce();
        await run("");
        const [pin] = renderer.overlayStack;
        assert.ok(pin);
        if (rows === 3) {
          const { message } = f.notices.pop();
          assert.match(message, /pinned but needs at least/);
          assert.match(message, /picker.*close/u);
          assert.doesNotMatch(
            message,
            /\/(?:alehouse-)?(stats|context) close/u,
            "Pi may suffix the command",
          );
        }
        const owner = rows === 3 ? f.editor : pin.component;
        for (const arg of ["--help", "clsoe", "close extra"]) {
          await run(arg);
          assert.equal(f.notices.pop()?.message.split("\n")[0], usage);
          assert.equal(renderer.overlayStack.length, 1);
          assert.equal(renderer.overlayStack[0], pin);
          assert.equal(renderer.getFocusedComponent(), owner);
        }
        await run(" close ");
        assert.equal(renderer.hasOverlayEntries, false);
        assert.equal(renderer.getFocusedComponent(), f.editor);
        assert.equal(f.host.extensionTerminalInputSubscriptions.size, 0);
      }
      assert.equal(f.host.switchTuiMode("regular"), true);
      await command(runner, name, "close");
      assert.deepEqual(f.notices, [], "close never opens a text summary");
      assert.deepEqual(errors, []);
    });

  test("Cost rolls back a native overlay insertion failure and can pin again", async (t) => {
    const { f, runner, errors } = await tuiRunner(t);
    await start(runner);
    f.paintOnce(); // The layout refresh succeeds; only insertion fails.
    const { renderer } = f.host;
    const failure = new Error("hideCursor failed");
    t.mock.method(
      renderer.terminal,
      "hideCursor",
      () => {
        throw failure;
      },
      { times: 1 },
    );
    await assert.rejects(command(runner, "cost"), (error) => error === failure);
    assert.equal(renderer.hasOverlayEntries, false);
    assert.equal(renderer.getFocusedComponent(), f.editor);
    await command(runner, "cost");
    assert.equal(renderer.overlayStack.length, 1);
    assert.match(f.text().join("\n"), /─ Usage · estimated cost /);
    await command(runner, "cost", "close");
    assert.equal(renderer.hasOverlayEntries, false);
    assert.deepEqual(errors, []);
  });

  test("regular /alehouse-cost, fullscreen /alehouse-cost and the footer agree on unknown and partial Pi-accounted costs", async (t) => {
    configure(t, "version: 1\nui: { footer: { left: [cost], right: [] } }\n");
    const { f, runner, errors, events } = await tuiRunner(t, { empty: true });
    const manager = runner.sessionManager;
    const metrics = (input, cost) => ({ input, output: 0, cacheRead: 0, cacheWrite: 0, cost });
    let id = 0;
    const tool = (input, cost, metadata = {}) => {
      manager.appendMessage({
        role: "toolResult",
        toolCallId: `synthetic-${++id}`,
        toolName: "fixture",
        isError: false,
        content: [],
        timestamp: id,
        usage: {
          ...metrics(input, { ...metrics(0, 0), total: cost }),
          totalTokens: input,
          ...metadata,
        },
      });
    };
    tool(0, 0, { alehousePartial: ["cost"] });
    for (const budget of [undefined, 0]) {
      tool(0, budget, {
        alehouseModels: [{ model: "fixture/tiny-overclaim", ...metrics(0, 5e-10) }],
      });
    }
    await start(runner);
    assert.match(f.footerLine(), /\$\?/);
    assert.equal(f.host.switchTuiMode("regular"), true);
    await command(runner, "cost");
    assertSummary(f.notices.at(-1), /^Usage · estimated cost\n/, /tools: ↑0 .* \$\?/);
    assert.doesNotMatch(f.notices.at(-1).message, /\$0\.000|tiny-overclaim|Nothing recorded/);

    // An older split may have only row-level partial flags; these describe the
    // bill, not which model was unpriced. A zero-valued partial row still matters.
    tool(10, 0.09375, {
      alehouseModels: [
        { model: "fixture/known-part", ...metrics(10, 0.09375), partial: ["cost"] },
        { model: "fixture/\x1b[32munpriced\x1b[0m\n\u202esample", ...metrics(0, 0) },
      ],
    });
    tool(5, 0, {
      alehousePartial: "cost", // Invalid annotation is not a marker.
      alehouseModels: [{ model: "fixture/free", ...metrics(5, 0), partial: [null, "cache_read"] }],
    });
    tool(2, -1, { alehouseModels: [{ model: "fixture/bad-split", ...metrics(90, 1) }] });
    tool(3, 0.125, { alehouseModels: [{ model: "fixture/overclaimed", ...metrics(50, 1) }] });
    const attachment = { sessionId: manager.getSessionId(), sourceId: "unbilled-residue" };
    events.emit(STATS_SOURCE_ATTACH, attachment);
    assert.ok(attachment.sink);
    attachment.sink.beginRun();
    attachment.sink.startActivity();
    // One observation overlaps an actual journal charge and one has no journal
    // counterpart. Neither is an additional source of tokens or cost.
    for (const [model, output, total] of [
      ["known-part", 0, 0.09375],
      ["residue-model", 9999, 99],
    ]) {
      attachment.sink.requestStart(model, "fixture");
      attachment.sink.messageEnd({
        role: "assistant",
        provider: "fixture",
        model,
        stopReason: "stop",
        usage: { output, cost: { total } },
      });
    }
    attachment.sink.endRun("success");
    attachment.sink.dispose();

    await command(runner, "cost");
    const notice = f.notices.at(-1);
    assertSummary(notice, /^Usage · estimated cost\n/, /Total: ↑20\+\? ↓0 ≥\$0\.218/);
    assert.match(notice.message, /fixture\/known-part: ↑10 .*≥\$0\.093/);
    assert.match(notice.message, /fixture\/unpriced sample: ↑0 .*\$\?/);
    assert.match(notice.message, /fixture\/free: ↑5.* \$0\.000/);
    assert.match(notice.message, /tools: ↑5.*≥\$0\.125/);
    assert.doesNotMatch(notice.message, /residue|bad-split|overclaimed/);

    assert.equal(f.host.switchTuiMode("fullscreen"), true);
    await command(runner, "cost");
    const screen = f.text().join("\n");
    assert.match(screen, /│ Total +20\+\? +\? +0 +≥\$0\.218 │/);
    assert.match(screen, /│ known-part +10 +0\.0% +0 +≥\$0\.093 │/);
    assert.match(screen, /│ unpriced sample +0 +\? +0 +\? │/);
    assert.match(screen, /│ free +5\+\? +\? +0 +\$0\.000 │/);
    assert.doesNotMatch(screen, /residue|bad-split|overclaimed|tiny-overclaim/);
    assert.match(f.footerLine(), /↑20\+\? ↓0 ≥\$0\.218/);
    assert.deepEqual(errors, []);
  });

  for (const [cache, context, cacheFg, contextFg] of [
    [
      "warningBelow: 24, criticalBelow: 20, colors: {normal: accent}",
      "colors: {normal: muted}",
      "accent",
      "muted",
    ],
    [
      "colors: {critical: yellow}",
      "colors: {normal: '#89DCEB'}",
      indexedColor(3),
      rgbColor(137, 220, 235),
    ],
    [
      "criticalBelow: 24, colors: {warning: orange}",
      "warningAt: 20, criticalAt: 25, colors: {critical: base0F}",
      indexedColor(16),
      indexedColor(17),
    ],
  ]) {
    for (const withFooter of [true, false]) {
      const mode = withFooter ? "with" : "without";
      test(`one user snapshot colors Cost and Context ${mode} a footer after an edit: ${cache}, ${context}`, async (t) => {
        const base = withFooter ? example : "version: 1\nui:\n";
        configure(t, base + `  cacheHitRate: { ${cache} }\n  contextUsage: { ${context} }\n`);
        const { f, runner, errors } = await tuiRunner(t);
        await start(runner);
        writeFileSync(settingsPath, example);
        const theme = runner.createCommandContext().ui.theme;
        await command(runner, "cost");
        await command(runner, "context");
        f.text();
        const lines = f.host.renderer.getScreenLines();
        const pins = lines.slice(0, -1);
        const footer = lines.at(-1);
        const check = (row, fg, text) =>
          assert(
            row?.includes(theme.style(text, { fg })),
            `${JSON.stringify(fg)}: ${text}\n${JSON.stringify(row)}`,
          );
        const cost = pins.find((row) => plain(row).includes("original"));
        const contextUsage = pins.find((row) => plain(row).includes("250/1.0k"));
        check(cost, cacheFg, "  24.2%");
        check(contextUsage, contextFg, "25%");
        if (withFooter) {
          check(footer, cacheFg, "(24.2%)");
          check(footer, contextFg, "250/1.0k ██░░░░ 25%");
        } else {
          assert.deepEqual(f.footerWrites, []);
          assert.match(plain(footer), /Built-in fixture footer/);
        }
        assert.deepEqual(errors, []);
      });
    }
  }

  test("standalone Lantern resolves a relative Pi agent directory against process cwd", async (t) => {
    configure(t, example);
    const relativeAgentDir = relative(process.cwd(), agentDir);
    // Stay deep enough that a leading ../ in the override cannot make both
    // process cwd and the session cwd resolve to the same directory.
    const workspace = join(agentDir, ...Array(relativeAgentDir.split(sep).length).fill("project"));
    mkdirSync(workspace, { recursive: true });
    assert.notEqual(resolve(workspace, relativeAgentDir), agentDir);
    const previous = process.env.PI_CODING_AGENT_DIR;
    assert.equal(previous, agentDir);
    process.env.PI_CODING_AGENT_DIR = relativeAgentDir;
    t.after(() => {
      process.env.PI_CODING_AGENT_DIR = previous;
    });
    assert.equal(getAgentDir(), relativeAgentDir);

    const f = inertHost(t);
    const { runner, errors } = await newRunner({ cwd: workspace });
    runner.setUIContext(f.host.createExtensionUIContext(), "tui");
    t.after(() => shutdown(runner));
    await start(runner);
    assert.equal(f.footerWrites.length, 1);
    assert.match(f.footerLine(), /^original .*250\/1\.0k.*↑330.*○\s*$/);
    assert.deepEqual(f.notices, []);
    assert.deepEqual(errors, []);
  });

  test("standalone Lantern keeps only its monitoring widget without a user footer", async (t) => {
    const workspace = join(agentDir, "..", "workspace");
    mkdirSync(join(workspace, ".pi"), { recursive: true });
    writeFileSync(join(workspace, ".pi", settingsName), malformed, { flag: "wx" });
    const f = inertHost(t);
    const { runner, errors } = await newRunner({ cwd: workspace });
    runner.setUIContext(f.host.createExtensionUIContext(), "tui");
    t.after(() => shutdown(runner));
    await start(runner);
    assert.ok(f.widget(), "the independent monitoring host is mounted");
    assert.deepEqual(f.widget().render(120), []);
    assert.equal(f.host.customFooter, undefined);
    assert.deepEqual(f.footerWrites, []);
    f.text(); // Establish the built-in footer's height before keyboard inspection.
    await command(runner, "stats");
    assert.match(f.text().join("\n"), /\bStats\b/);
    await command(runner, "stats");
    await command(runner, "cost");
    assert.equal(f.host.ui.getFocusedComponent(), f.editor, "Cost is a passive pin");
    await command(runner, "context");
    const lines = f.text().join("\n");
    assert.match(lines, /─ Usage · estimated cost /);
    assert.match(lines, /│ original\s+330\s+24\.2%\s+20\s+\$0\.125 │/);
    assert.match(lines, /Context/);
    assert.match(lines, /250\s*\/\s*1\.0k/);
    assert.match(lines, /Built-in fixture footer/);
    await tick();
    assert.equal(f.host.ui.getFocusedComponent(), f.host.renderer.overlayStack[1].component);
    assert.equal(f.host.renderer.overlayStack.length, 2);
    await command(runner, "cost");
    await command(runner, "context");
    assert.equal(
      f.host.renderer.overlayStack.length,
      2,
      "explicit inspection does not duplicate or toggle pins",
    );
    await shutdown(runner);
    assert.equal(f.widget(), undefined);
    assert.equal(f.host.renderer.hasOverlayEntries, false);
    assert.equal(f.host.ui.getFocusedComponent(), f.editor);
    await command(runner, "context");
    await command(runner, "cost");
    assert.deepEqual(f.notices, []);
    assert.equal(f.host.renderer.hasOverlayEntries, false, "retired commands cannot remount pins");
    assert.deepEqual(errors, []);
  });

  test("replacing the Stats widget retires only its dashboard", async (t) => {
    const f = inertHost(t);
    const { runner, errors } = await newRunner();
    const ui = f.host.createExtensionUIContext();
    runner.setUIContext(ui, "tui");
    t.after(() => shutdown(runner));
    await start(runner);
    const monitor = f.widget();
    const statsKey = "stats-host";
    const statsWidget = () => f.host.extensionWidgetsAbove.get(statsKey);
    assert.ok(monitor);
    assert.ok(statsWidget());
    f.text();
    await command(runner, "stats");
    assert.match(f.text().join("\n"), /\bStats\b/);

    const foreign = component("Foreign fixture widget");
    ui.setWidget(statsKey, () => foreign);
    assert.equal(statsWidget(), foreign);
    assert.equal(f.host.renderer.hasOverlayEntries, false, "displacement closes Stats");
    await command(runner, "stats");
    assert.equal(f.host.renderer.hasOverlayEntries, false, "/alehouse-stats cannot reuse the host");
    assert.equal(f.notices.length, 1);
    assertSummary(
      f.notices[0],
      /^Stats · main session\n/,
      /Use fullscreen Pi to see the full panel\.$/,
    );

    assert.equal(f.widget(), monitor);
    await command(runner, "cost");
    await command(runner, "context");
    const lines = f.text().join("\n");
    assert.match(lines, /─ Usage · estimated cost /);
    assert.match(lines, /Context/);
    assert.equal(f.host.renderer.overlayStack.length, 2);
    assert.equal(f.notices.length, 1, "Context and Cost still open as panels");

    await shutdown(runner);
    assert.equal(statsWidget(), foreign, "Stats must not remove its replacement");
    assert.equal(f.widget(), undefined);
    assert.equal(f.host.renderer.hasOverlayEntries, false);
    assert.deepEqual(errors, []);
  });

  test("a displaced footer yields its slot but leaves monitoring intact", async (t) => {
    configure(t, example);
    const f = inertHost(t);
    const { runner, errors } = await newRunner();
    const ui = f.host.createExtensionUIContext();
    runner.setUIContext(ui, "tui");
    t.after(() => shutdown(runner));
    await start(runner);
    const hostWidget = f.widget();
    assert.ok(hostWidget);
    assert.ok(f.host.customFooter);
    assert.equal(f.footerWrites.length, 1);
    f.click("↑");
    f.click("250/1.0k");
    const pins = f.host.renderer.overlayStack.map(({ component }) => component);
    assert.equal(pins.length, 2, "both original footer click paths reach the monitor");
    const foreign = component("Replacement fixture footer");
    ui.setFooter(() => foreign);
    assert.equal(f.widget(), hostWidget);
    assert.deepEqual(
      f.host.renderer.overlayStack.map(({ component }) => component),
      pins,
    );
    await assertMonitoring(runner, f);
    assert.equal(f.host.ui.getFocusedComponent(), pins[1]);
    assert.match(f.footerLine(), /Replacement fixture footer/);

    // The same extension instance cannot reclaim the slot on a session event.
    await start(runner, "new");
    assert.equal(f.host.customFooter, foreign);
    assert.equal(f.footerWrites.length, 2);
    assert.equal(f.host.renderer.hasOverlayEntries, false, "new sessions inherit no pins");
    await assertMonitoring(runner, f);
    assert.deepEqual(f.notices, []);
    // Pi's replacement hook can clear widgets before the old SDK shutdown.
    f.host.clearExtensionWidgets();
    assert.equal(f.host.renderer.hasOverlayEntries, false);
    await shutdown(runner, "new");
    assert.equal(f.host.customFooter, foreign);
    assert.equal(f.footerWrites.length, 2, "shutdown leaves the foreign slot alone");

    // A fresh SDK runtime is created after Pi itself resets its extension UI.
    ui.setFooter(undefined);
    const replacement = await newRunner({ tag: "replacement", tokens: 375 });
    replacement.runner.setUIContext(ui, "tui");
    t.after(() => shutdown(replacement.runner));
    await start(replacement.runner, "new");
    assert.ok(f.widget());
    assert.notEqual(f.widget(), hostWidget);
    assert.equal(f.host.renderer.hasOverlayEntries, false);
    await command(runner, "cost");
    assert.equal(
      f.host.renderer.hasOverlayEntries,
      false,
      "retired invocation cannot take over the new host",
    );
    await assertMonitoring(replacement.runner, f);
    const updated = f.text().join("\n");
    assert.match(updated, /│ replacement\s+455\s+17\.6%\s+20\s+\$0\.125 │/);
    assert.match(updated, /375\s*\/\s*1\.0k/);
    assert.doesNotMatch(updated, /│ original/);
    assert.deepEqual(errors, []);
    assert.deepEqual(replacement.errors, []);
  });

  test("Stats, Context and Cost share one column and close independently", async (t) => {
    configure(t, example);
    const { f, runner, errors } = await tuiRunner(t);
    await start(runner);
    f.click("↑");
    f.click("○");
    f.click("250/1.0k");
    const { renderer } = f.host;
    const frame = () => {
      const lines = f.text();
      const positions = renderer.renderedOverlayLayouts
        .map(({ row, col, width, height }) => ({ row, col, width, height }))
        .sort((a, b) => a.row - b.row);
      return { lines, positions };
    };
    const { lines, positions } = frame();
    const [context, stats, cost] = positions;
    assert.equal(renderer.getFocusedComponent(), f.editor);
    assert.equal(context.col, stats.col);
    assert.equal(cost.col, stats.col);
    assert.equal(stats.col + stats.width, renderer.terminal.columns);
    assert.equal(context.row + context.height, stats.row);
    assert.equal(stats.row + stats.height, cost.row);
    assert.equal(cost.row + cost.height, lines.indexOf("Fixture editor") - 1); // Pi's spacer.
    assert.match(lines[stats.row], /Stats · main session/);
    await command(runner, "stats");
    assert.equal(renderer.overlayStack.length, 3);
    f.terminalInput("3");
    assert.match(f.text().join("\n"), /Tool +Calls/);
    f.terminalInput("\x1b");
    assert.deepEqual(frame().positions, [{ ...context, row: context.row + stats.height }, cost]);
    assert.equal(renderer.getFocusedComponent(), f.editor);
    assert.deepEqual(f.notices, []);
    assert.deepEqual(errors, []);
  });

  for (const first of ["context", "stats"]) {
    const second = first === "context" ? "stats" : "context";
    for (const scenario of ["room", "typing", "resize", "close lower"])
      test(`/alehouse-${second} waits for /alehouse-${first} to paint (${scenario})`, async (t) => {
        configure(t, example);
        const { f, runner, errors } = await tuiRunner(t);
        await start(runner);
        const { renderer } = f.host;
        renderer.terminal.rows = scenario === "room" ? 40 : 14; // Nine free rows fit either pin, not both.
        f.text();
        await command(runner, first);
        await command(runner, second);
        const [lower, upper] = renderer.overlayStack;
        assert.equal(renderer.getFocusedComponent(), lower.component);
        if (scenario === "typing") {
          const input = t.mock.method(lower.component, "handleInput").mock;
          f.terminalInput("z");
          assert.equal(input.calls.at(-1)?.arguments[0], "z");
        }
        if (scenario !== "room") {
          // Free room after the first measurement, before a second layout
          // can tell the upper dock that it didn't fit.
          f.paintOnce();
          await Promise.resolve();
          assert.ok(!upper.bounds?.height);
          if (scenario === "close lower") await command(runner, first, "close");
          else renderer.terminal.rows = 40;
        }
        f.text();
        await tick();
        assert.ok(upper.bounds?.height);
        const owner = scenario === "typing" ? lower : upper;
        assert.equal(renderer.getFocusedComponent(), owner.component);
        assert.equal(f.host.extensionTerminalInputSubscriptions.size, 0);
        assert.deepEqual(f.notices, []);
        assert.deepEqual(errors, []);
      });
  }

  for (const exit of [
    "Escape",
    "✕",
    "/alehouse-stats close",
    "/alehouse-stats",
    "after another popup",
    "after transcript search",
  ])
    test(`Stats returns the keyboard to the editor selected after pinning (${exit})`, async (t) => {
      configure(t, example);
      const { f, runner, errors } = await tuiRunner(t);
      const { renderer } = f.host;
      const keys = [];
      f.editor.handleMouse = ({ type }) =>
        type === "click" ? { handled: true, focus: true } : undefined;
      f.editor.handleInput = (data) => keys.push(data);
      await start(runner);
      f.text();
      await command(runner, "context");
      f.click("○");
      const [context, stats] = renderer.overlayStack;
      assert.equal(renderer.getFocusedComponent(), context.component, "pinning is passive");
      f.click("Fixture editor");
      assert.equal(renderer.getFocusedComponent(), f.editor);
      await command(runner, "stats");
      assert.equal(renderer.getFocusedComponent(), stats.component);
      if (exit.startsWith("after")) {
        if (exit === "after another popup") {
          const popup = renderer.showOverlay(component("Temporary"));
          assert.ok(popup.isFocused());
          popup.hide();
        } else {
          f.terminalInput("\x1b[102;6u"); // Ctrl+Shift+F
          assert.ok(renderer.activeSearch?.overlay.isFocused());
          f.terminalInput("\x1b");
        }
        f.terminalInput("2");
        assert.deepEqual(keys.splice(0), ["2"], "the next key belongs to chat, not Stats");
        assert.match(f.text().join("\n"), /Stats · main session/);
        await tick();
        assert.ok(renderer.getFocusedComponent() === f.editor);
        f.host.defaultEditor = f.editor;
        runner.getUIContext().setEditorComponent(() => ({ ...f.editor }));
        f.editor.handleInput = () => assert.fail("the previous editor is detached");
        await command(runner, "stats");
        assert.ok(renderer.getFocusedComponent() === stats.component);
        f.terminalInput("\x1b");
      } else if (exit === "Escape") f.terminalInput("\x1b");
      else if (exit === "✕") f.click("✕");
      else await command(runner, "stats", exit === "/alehouse-stats" ? "" : "close");
      assert.deepEqual(renderer.overlayStack, [context]);
      f.terminalInput("z");
      assert.deepEqual(keys, ["z"]);
      assert.ok(renderer.getFocusedComponent() === f.host.editor);
      assert.deepEqual(errors, []);
    });

  for (const name of ["stats", "context"]) {
    for (const [scenario, exit = "Escape"] of [
      ["immediate"],
      ["delayed"],
      ["removed popup"],
      ["immediate", "close under popup"],
      ["dialog"],
      ["swap during dialog"],
      ["swap during dialog", "close under popup"],
      ["swap during dialog", "hide both docks"],
    ])
      test(`/alehouse-${name} never routes input to a replaced editor (${scenario}, ${exit})`, async (t) => {
        configure(t, example);
        const { f, runner, errors } = await tuiRunner(t);
        const { renderer } = f.host;
        const keys = [];
        f.host.defaultEditor = f.editor;
        f.editor.handleInput = (data) => keys.push(["old", data]);
        const replacement = {
          ...component("Replacement editor"),
          handleInput: (data) => keys.push(["new", data]),
          getText: () => "",
          setText() {},
        };
        const ui = runner.getUIContext();
        await start(runner);
        f.click(name === "stats" ? "○" : "250/1.0k");
        const [pin] = renderer.overlayStack;
        assert.equal(renderer.getFocusedComponent(), f.editor);
        const swapInDialog = scenario === "swap during dialog";
        if (!swapInDialog) ui.setEditorComponent(() => replacement);
        if (scenario === "delayed") renderer.terminal.rows = 3;
        f.text();
        let popup;
        if (scenario === "removed popup") {
          popup = renderer.showOverlay(component("Popup"), { nonCapturing: true, width: 15 });
          popup.focus();
          assert.ok(popup.isFocused());
        }
        await command(runner, name);
        if (scenario === "delayed") {
          assert.equal(renderer.getFocusedComponent(), replacement);
          renderer.terminal.rows = 32;
          f.text();
          await tick();
        }
        assert.equal(renderer.getFocusedComponent(), pin.component);
        popup?.hide();
        if (scenario === "dialog" || swapInDialog) {
          const answer = ui.confirm("Fixture question?", "Continue?");
          assert.match(f.text().join("\n"), /Fixture question\?/);
          if (swapInDialog) ui.setEditorComponent(() => replacement);
          f.terminalInput("\r");
          assert.equal(await answer, true);
          f.text();
          await tick();
          f.terminalInput("x");
          assert.deepEqual(keys.splice(0), [["new", "x"]], "the returning pin is passive");
          assert.ok(renderer.getFocusedComponent() === replacement);
          await command(runner, name);
          assert.equal(renderer.getFocusedComponent(), pin.component);
        }
        assert.equal(renderer.isComponentMounted(f.editor), false);
        assert.equal(renderer.isComponentMounted(replacement), true);
        if (exit === "hide both docks") {
          const sibling = name === "stats" ? "context" : "stats";
          await command(runner, sibling);
          f.text();
          assert.equal(renderer.getFocusedComponent(), renderer.overlayStack[1].component);
          renderer.terminal.rows = 3;
          f.text();
          await command(runner, sibling, "close");
        } else if (exit === "close under popup") {
          const covering = renderer.showOverlay(component("Still active"));
          await command(runner, name, "close");
          assert.ok(covering.isFocused(), "closing a pin leaves a newer owner alone");
          covering.hide();
        } else f.terminalInput("\x1b");
        f.terminalInput("z");
        assert.deepEqual(keys, [["new", "z"]]);
        assert.equal(renderer.getFocusedComponent(), replacement);
        assert.deepEqual(errors, []);
      });

    for (const scenario of ["direct", "second pin", "failed reveal paint"])
      test(`/alehouse-${name} returns focus to the popup it displaced (${scenario})`, async (t) => {
        configure(t, example);
        const { f, runner, errors } = await tuiRunner(t);
        const { renderer } = f.host;
        const keys = [];
        renderer.terminal.rows = 60;
        await start(runner);
        f.click(name === "stats" ? "○" : "250/1.0k");
        if (scenario === "second pin") f.click(name === "stats" ? "250/1.0k" : "○");
        f.text();
        const [pin] = renderer.overlayStack;
        const popup = renderer.showOverlay(
          { ...component("Popup"), handleInput: (data) => keys.push(data) },
          { nonCapturing: true, width: 15 },
        );
        t.after(() => popup.hide());
        popup.focus();
        if (scenario === "failed reveal paint") {
          renderer.terminal.rows = 3;
          f.text();
        }
        await command(runner, name);
        if (scenario === "failed reveal paint") {
          assert.ok(popup.isFocused());
          assert.equal(f.host.extensionTerminalInputSubscriptions.size, 1);
          const render = renderer.requestRender.bind(renderer);
          let failed = false;
          t.mock.method(renderer, "requestRender", (...args) => {
            if (!failed && renderer.getFocusedComponent() === pin.component) {
              failed = true;
              throw new Error("focus repaint failed");
            }
            return render(...args);
          });
          renderer.terminal.rows = 60;
          f.text();
          await tick();
          assert.ok(failed);
          assert.equal(f.host.extensionTerminalInputSubscriptions.size, 0);
        } else if (scenario === "second pin") {
          await command(runner, name === "stats" ? "context" : "stats");
          f.text();
          assert.equal(renderer.getFocusedComponent(), renderer.overlayStack[1].component);
          f.terminalInput("\x1b");
        }
        assert.equal(renderer.getFocusedComponent(), pin.component);
        f.terminalInput("\x1b");
        f.terminalInput("z");
        assert.deepEqual(keys, ["z"]);
        assert.ok(popup.isFocused());
        assert.deepEqual(errors, []);
      });
  }

  for (const name of ["context", "stats"])
    test(`a /alehouse-${name} pin waits for the first native base frame before acquiring focus`, async (t) => {
      const f = inertHost(t);
      const { runner, errors } = await newRunner();
      runner.setUIContext(f.host.createExtensionUIContext(), "tui");
      t.after(() => shutdown(runner));
      await start(runner);
      const renderer = f.host.renderer;
      t.mock.method(renderer, "requestRender", () => {});
      renderer.setLayoutRoot(f.host.fullscreenLayoutRoot); // No matching layout has been painted.
      await command(runner, name);
      assert.equal(renderer.getFocusedComponent(), f.editor);
      const title = name === "stats" ? /^Stats/ : /^Context/;
      assertSummary(
        f.notices[0],
        title,
        name === "stats" ? /Approval wait/ : /250\/1\.0k/,
        /needs at least \d+ free rows/,
      );
      assert.match(f.text().join("\n"), new RegExp(`\\b${name}\\b`, "i"));
      await tick();
      assert.notEqual(renderer.getFocusedComponent(), f.editor, "the painted pin can take focus");
      assert.deepEqual(errors, []);
    });

  for (const [name, interruption] of [
    ["stats", "typing"],
    ["stats", "an open SDK dialog"],
    ["stats", "a closed SDK dialog"],
    ["stats", "a closed approval"],
    ["stats", "a closed Pi search"],
    ["context", "a closed SDK dialog"],
    ["context", "a closed approval"],
    ["context", "a closed Pi search"],
  ])
    test(`/alehouse-${name} cannot take delayed focus after ${interruption}`, async (t) => {
      const { f, runner, errors, events } = await tuiRunner(t);
      await start(runner);
      const renderer = f.host.renderer;
      renderer.terminal.rows = 3; // Below the minimum even if Pi clips the footer away.
      f.paintOnce();
      await command(runner, name);
      assert.equal(renderer.getFocusedComponent(), f.editor);
      assert.match(f.notices[0].message, /needs at least \d+ free rows/);
      assert.equal(f.host.extensionTerminalInputSubscriptions.size, 1);
      if (interruption === "typing") f.terminalInput("x");
      else if (interruption === "a closed Pi search") {
        f.terminalInput("\x1b[102;6u"); // Ctrl+Shift+F
        f.terminalInput("\x1b[27u");
      } else if (interruption === "a closed approval") {
        const sessionId = runner.sessionManager.getSessionId();
        for (const phase of ["open", "close"])
          events.emit(APPROVAL_UI_EVENT, { sessionId, requestId: "brief", phase });
      } else {
        await runner.emit({ type: "ui_prompt_start" });
        if (interruption === "a closed SDK dialog") await runner.emit({ type: "ui_prompt_end" });
      }
      // Pi keeps search keys to itself, so that request is refused on reveal instead.
      if (interruption !== "a closed Pi search")
        assert.equal(f.host.extensionTerminalInputSubscriptions.size, 0, "cancelled before reveal");
      renderer.terminal.rows = 32;
      assert.match(f.text().join("\n"), name === "stats" ? /Stats · main session/ : /Context/);
      await tick();
      assert.ok(renderer.getFocusedComponent() === f.editor, "the editor keeps the keyboard");
      if (interruption === "an open SDK dialog") await runner.emit({ type: "ui_prompt_end" });
      await command(runner, name);
      assert.equal(renderer.getFocusedComponent(), renderer.overlayStack[0].component);
      assert.deepEqual(errors, []);
    });

  for (const name of ["stats", "context"]) {
    test(`/alehouse-${name} keeps its first request through terminal reports, not popup reuse`, async (t) => {
      const { f, runner, renderer } = await paintedRunner(t);
      renderer.terminal.rows = 3;
      f.paintOnce();
      await command(runner, name);
      f.terminalInput("\x1b[13;1:3u");
      f.terminalInput("\x1b[<35;2;3M");
      f.terminalInput("\x1b[6;16;8t");
      assert.equal(f.host.extensionTerminalInputSubscriptions.size, 1);
      renderer.terminal.rows = 32;
      f.text();
      await tick();
      assert.ok(renderer.getFocusedComponent() === renderer.overlayStack[0].component);
      await command(runner, name, "close");

      renderer.terminal.rows = 3;
      f.paintOnce();
      await command(runner, name);
      assert.equal(f.host.extensionTerminalInputSubscriptions.size, 1);
      const popup = renderer.showOverlay(f.editor, { width: 20 });
      t.after(() => popup.hide());
      renderer.terminal.rows = 32;
      f.text();
      await tick();
      assert.equal(f.host.extensionTerminalInputSubscriptions.size, 0);
      const keys = t.mock.method(f.editor, "handleInput").mock;
      f.terminalInput("2");
      assert.ok(popup.isFocused(), "same owner, now in a capturing popup");
      assert.deepEqual(
        keys.calls.map((call) => call.arguments),
        [["2"]],
      );
    });

    test(`a refused /alehouse-${name} retry retires the old delayed request`, async (t) => {
      const { f, runner, renderer } = await paintedRunner(t);
      renderer.terminal.rows = 3;
      f.paintOnce();
      await command(runner, name);
      assert.equal(f.host.extensionTerminalInputSubscriptions.size, 1);
      const popup = renderer.showOverlay(component("Popup"));
      await command(runner, name);
      assert.match(f.notices.at(-1).message, /keyboard/);
      assert.ok(popup.isFocused());
      popup.hide();
      renderer.terminal.rows = 32;
      assert.match(f.text().join("\n"), name === "stats" ? /Stats/ : /Context/);
      await tick();
      assert.ok(renderer.getFocusedComponent() === f.editor);
      assert.equal(f.host.extensionTerminalInputSubscriptions.size, 0);
    });

    test(`clicking the draft after /alehouse-${name} keeps the next key in the editor`, async (t) => {
      const { f, runner, renderer } = await paintedRunner(t);
      const editor = new Editor(renderer, { borderColor: (text) => text, selectList: {} });
      editor.setText("draft");
      f.host.editorContainer.clear();
      f.host.editorContainer.addChild(editor);
      renderer.setFocus(editor);
      await command(runner, name);
      assert.ok(renderer.getFocusedComponent() === renderer.overlayStack[0].component);
      f.click("draft");
      assert.ok(renderer.getFocusedComponent() === editor);
      f.terminalInput("2");
      assert.match(editor.getText(), /2/);
      assert.ok(renderer.getFocusedComponent() === editor);
    });
  }

  test("the Stats clock refreshes a visible pin without rerendering the transcript", async (t) => {
    const { f, runner, errors } = await tuiRunner(t);
    let now = 0;
    t.mock.method(performance, "now", () => now);
    t.mock.timers.enable({ apis: ["setInterval"] });
    await start(runner);
    const { renderer, footerDataProvider } = f.host;
    const transcript = t.mock.method(f.document, "render").mock;
    const renders = t.mock.method(renderer, "requestViewRender", () => {}).mock;
    const requests = () => {
      renders.resetCalls();
      now += 3000;
      t.mock.timers.tick(3000);
      return renders.callCount();
    };
    renderer.terminal.rows = 3;
    f.paintOnce();
    await command(runner, "stats");
    f.paintOnce();
    assert.equal(requests(), 0);
    await runner.emit({ type: "agent_start" });
    assert.equal(plain(footerDataProvider.getExtensionStatuses().get(HEALTH_INDICATOR)), "●");
    renderer.terminal.rows = 32;
    assert.match(f.text().join("\n"), /Stats · main session/);
    await tick();
    assert.match(f.paintOnce().join("\n"), /open 3s/u);
    assert.ok(transcript.callCount() > 0);
    transcript.resetCalls();
    assert.equal(requests(), 3);
    renderer.doRender(); // Unlike renderNow(), preserve the requested invalidation scope.
    assert.match(renderer.getScreenLines().map(plain).join("\n"), /open 6s/u);
    assert.equal(transcript.callCount(), 0);
    renderer.terminal.rows = 3;
    assert.doesNotMatch(f.text().join("\n"), /Stats · main session/);
    assert.equal(requests(), 0);
    assert.deepEqual(errors, []);
  });

  for (const report of ["SDK prompt", "approval"])
    test(`Cost and Context still open and close while a reported ${report} leaves the editor focused`, async (t) => {
      configure(t, example);
      const { f, runner, renderer, errors, events } = await paintedRunner(t);
      if (report === "SDK prompt") await runner.emit({ type: "ui_prompt_start" });
      else
        events.emit(APPROVAL_UI_EVENT, {
          sessionId: runner.sessionManager.getSessionId(),
          requestId: "never-closed",
          phase: "open",
        });
      for (const name of ["cost", "context"]) {
        await command(runner, name);
        assert.equal(renderer.overlayStack.length, 1, `/alehouse-${name} pins`);
        f.click("✕");
        assert.equal(renderer.overlayStack.length, 0, `✕ closes ${name}`);
      }
      f.click("$");
      assert.equal(renderer.overlayStack.length, 1, "the footer pins Cost");
      assert.deepEqual(f.notices, []);
      await command(runner, "stats");
      assert.equal(renderer.overlayStack.length, 1, "Stats waits");
      assert.match(f.notices[0].message, /Answer the open dialog/);
      assert.deepEqual(errors, []);
    });

  for (const dialog of ["SDK prompt", "approval", "inline dialog"]) {
    for (const timing of ["while held", "before open", "until after close"]) {
      test(`footer health ignores interrupted clicks (${dialog}, ${timing})`, async (t) => {
        let now = Date.now();
        t.mock.method(Date, "now", () => now);
        configure(t, example);
        const { f, runner, errors, events } = await tuiRunner(t);
        await start(runner);
        const { renderer } = f.host;
        const approval = (phase, sessionId = runner.sessionManager.getSessionId()) =>
          events.emit(APPROVAL_UI_EVENT, { sessionId, requestId: "brief", phase });
        const notify = (phase) => {
          if (dialog === "approval") return approval(phase);
          if (dialog === "SDK prompt")
            return runner.emit({ type: phase === "open" ? "ui_prompt_start" : "ui_prompt_end" });
          renderer.setFocus(phase === "open" ? component("Inline question") : f.editor);
          if (phase === "open") f.paintOnce(); // No SDK event: the footer observes this paint.
        };
        f.click("○");
        assert.match(f.text().join("\n"), /Stats · main session/);
        const pin = renderer.overlayStack[0].component;
        now += 501;
        if (timing !== "before open") await notify("open");
        const footer = f.footerLine().trimEnd();
        assert.ok(footer.endsWith(dialog === "approval" && timing !== "before open" ? "?" : "○"));
        const mouse = (action) =>
          f.terminalInput(`\x1b[<0;${visibleWidth(footer)};${renderer.terminal.rows}${action}`);
        mouse("M");
        if (timing === "before open") await notify("open");
        if (timing !== "while held") await notify("close");
        mouse("m");
        if (timing === "while held") await notify("close");
        assert.equal(renderer.getFocusedComponent(), f.editor);
        assert.equal(renderer.overlayStack.length, 1, "neither unpin Stats nor fall back to Cost");
        assert.equal(renderer.overlayStack[0].component, pin);
        assert.deepEqual(f.notices, []);

        now += 501;
        assert.equal(visibleWidth(f.footerLine().trimEnd()), visibleWidth(footer));
        mouse("M");
        approval("open", "another-session");
        approval("close", "another-session");
        mouse("m");
        assert.equal(renderer.overlayStack.length, 0, "a fresh health click still unpins Stats");
        assert.deepEqual(errors, []);
      });
    }
  }

  async function paintedRunner(t) {
    const fixture = await tuiRunner(t);
    await start(fixture.runner);
    fixture.f.paintOnce();
    return { ...fixture, renderer: fixture.f.host.renderer };
  }

  function onNextWidgetPaint(ui, run) {
    let first = true;
    ui.setWidget("fixture-interruption", (tui) => ({
      invalidate() {},
      render() {
        if (first) {
          first = false;
          run(tui);
        }
        return [];
      },
    }));
  }

  test("a passive Box must take focus before its field can hand off to Stats", async (t) => {
    const { f, runner, renderer } = await paintedRunner(t);
    const field = new Editor(renderer, { borderColor: (text) => text, selectList: {} });
    const box = new Box();
    box.addChild(field);
    const popup = renderer.showOverlay(box, { nonCapturing: true, width: 20 });
    t.after(() => popup.hide());
    renderer.setFocus(field);
    await command(runner, "stats");
    f.terminalInput("z");
    assert.equal(field.getText(), "z");
    assert.equal(renderer.overlayStack.length, 1);

    const other = new Container();
    other.addChild(field);
    const capture = renderer.showOverlay(other, { width: 20 });
    popup.focus();
    renderer.setFocus(field);
    await command(runner, "stats");
    f.terminalInput("y");
    assert.equal(field.getText(), "zy", "a visible capture still shares the field");
    assert.equal(renderer.overlayStack.length, 2);
    capture.hide();
    await command(runner, "stats");
    assert.equal(renderer.overlayStack.length, 2);
    assert.ok(renderer.getFocusedComponent() === renderer.overlayStack[1].component);
  });

  test("a passive mirror cannot turn an inline selector into a Stats handoff", async (t) => {
    const { f, runner, renderer } = await paintedRunner(t);
    const abort = new AbortController();
    const dialog = runner.getUIContext().select("Choose", ["Continue"], { signal: abort.signal });
    const selector = renderer.getFocusedComponent();
    const mirror = renderer.showOverlay(selector, { nonCapturing: true });
    try {
      await command(runner, "stats");
      assert.equal(renderer.overlayStack.length, 1);
      assert.match(f.notices[0].message, /Answer the open dialog/);
      assert.ok(renderer.getFocusedComponent() === selector);
    } finally {
      mirror.hide();
      abort.abort();
      await dialog;
    }
    const box = new Box();
    box.addChild(f.editor);
    const preview = renderer.showOverlay(box, { nonCapturing: true });
    t.after(() => preview.hide());
    await command(runner, "stats");
    assert.ok(renderer.getFocusedComponent() === renderer.overlayStack[1].component);
  });

  for (const [name, title, details] of [
    ["stats", "Stats · main session", /Approval wait/u],
    ["context", "Context", /250\/1\.0k/u],
    ["cost", "Usage · estimated cost", /synthetic\/original.+\$0\.125/u],
  ]) {
    const summaryTitle = new RegExp(`^${title}\n`, "u");
    function assertOpened(f) {
      const { renderer } = f.host;
      const first = f.paintOnce().join("\n");
      assert.ok(first.includes(title), `first frame missing ${title}`);
      assert.equal(renderer.overlayStack.length, 1);
      const expected = name === "cost" ? f.editor : renderer.overlayStack[0].component;
      assert.ok(renderer.getFocusedComponent() === expected, `wrong focus after /alehouse-${name}`);
    }

    test(`/alehouse-${name} measures room after the editor clears its completion menu`, async (t) => {
      const { f, runner, errors } = await tuiRunner(t);
      await start(runner);
      f.host.renderer.terminal.rows = 14;
      f.editor.render = () => [`/alehouse-${name}`, ...Array(8).fill("completion")];
      assert.match(f.paintOnce().join("\n"), /completion/);
      // Pi submits a streaming command before the next scheduled paint.
      f.editor.render = () => [""];
      await command(runner, name);
      assertOpened(f);
      assert.deepEqual(f.notices, []);
      assert.deepEqual(errors, []);
    });

    for (const when of ["before open", "during refresh", "before retry"]) {
      test(`/alehouse-${name} leaves an Editor popup opened ${when} in control`, async (t) => {
        const { f, runner, errors, renderer } = await paintedRunner(t);
        if (when === "before retry") {
          await command(runner, name);
          assertOpened(f);
          renderer.setFocus(f.editor);
        }
        const pins = [...renderer.overlayStack];
        // At this size even the passive Cost pin would cover the centered prompt.
        Object.assign(renderer.terminal, { columns: 36, rows: 14 });
        f.paintOnce();
        const field = new Editor(renderer, { borderColor: (text) => text, selectList: {} });
        field.setText("Popup: type here");
        let popup;
        const open = () => {
          popup = renderer.showOverlay(field, { width: 22 });
        };
        if (when === "during refresh") onNextWidgetPaint(runner.getUIContext(), open);
        else open();
        t.after(() => popup?.hide());
        await command(runner, name);
        assert.ok(popup?.isFocused(), "the popup keeps the keyboard");
        f.terminalInput("z");
        assert.equal(field.getText(), "Popup: type herez");
        assert.match(f.paintOnce().join("\n"), /Popup: type herez/u);
        await tick();
        assert.ok(popup.isFocused());
        assert.equal(f.notices.length, 1);
        assertSummary(f.notices[0], summaryTitle, details, /keyboard/u);
        popup.hide();
        assert.deepEqual(renderer.overlayStack, pins, "existing pins stay, no new pin opens");
        assert.ok(renderer.getFocusedComponent() === f.editor);
        assert.deepEqual(errors, []);
      });
    }

    for (const kind of ["nested", "reused", "opaque"]) {
      test(`/alehouse-${name} leaves a popup's ${kind} Editor uncovered`, async (t) => {
        const { f, runner, errors, renderer } = await paintedRunner(t);
        const field = new Editor(renderer, { borderColor: (text) => text, selectList: {} });
        let root = field;
        if (kind === "nested") {
          root = new Container();
          root.addChild(field);
        } else if (kind === "opaque") {
          root = { invalidate() {}, render: (width) => field.render(width) };
        } else {
          const old = renderer.showOverlay(field, { nonCapturing: true });
          old.setHidden(true);
          t.after(() => old.hide());
        }
        const popup = renderer.showOverlay(root, { width: 22 });
        t.after(() => popup.hide());
        renderer.setFocus(field);
        const before = renderer.overlayStack.length;
        await command(runner, name);
        f.terminalInput("z");
        assert.equal(field.getText(), "z");
        assert.equal(renderer.overlayStack.length, before, "no pin over the field");
        assertSummary(f.notices[0], summaryTitle, details, /keyboard/u);
        assert.deepEqual(errors, []);
      });
    }

    for (const mirror of ["Box", "root"]) {
      test(`${name} ignores a passive ${mirror} mirror of a popup field`, async (t) => {
        configure(t, example);
        const { f, runner, renderer } = await paintedRunner(t);
        const field = new Editor(renderer, { borderColor: (text) => text, selectList: {} });
        const capture = new Container();
        capture.addChild(field);
        const opaque = { invalidate() {}, render: (width) => field.render(width) };
        const popup = renderer.showOverlay(mirror === "Box" ? capture : opaque, { width: 20 });
        t.after(() => popup.hide());
        renderer.setFocus(field);
        const preview = new Box();
        preview.addChild(field);
        const passive = renderer.showOverlay(mirror === "Box" ? preview : field, {
          nonCapturing: true,
          width: 20,
          anchor: "top-left",
        });
        t.after(() => passive.hide());
        assert.ok(renderer.getFocusedComponent() === field);
        f.click(name === "stats" ? "○" : name === "context" ? "250/1.0k" : "↑330");
        assert.equal(renderer.overlayStack.length, 2, "no pin from the footer");
        await command(runner, name);
        f.terminalInput("z");
        assert.equal(field.getText(), "z");
        assert.equal(renderer.overlayStack.length, 2, "no pin from the command");
        assertSummary(f.notices[0], summaryTitle, details, /keyboard/u);
      });
    }

    test(`${name} ignores footer and panel clicks while a popup owns the keyboard`, async (t) => {
      configure(t, example);
      const { f, runner, renderer, errors } = await paintedRunner(t);
      let now = Date.now();
      t.mock.method(Date, "now", () => now);
      const footer = name === "stats" ? "○" : name === "context" ? "250/1.0k" : "↑330";
      const field = new Editor(renderer, { borderColor: (text) => text, selectList: {} });
      const root = new Box();
      root.addChild(field);
      const popup = renderer.showOverlay(root, { width: 16, anchor: "top-left" });
      t.after(() => popup.hide());
      renderer.setFocus(field);
      f.click(footer);
      assert.equal(renderer.overlayStack.length, 1, "the footer did not open a pin");
      now += 501; // A fresh press, not Pi's text selection double-click.
      const line = f.footerLine();
      const x = visibleWidth(line.slice(0, line.indexOf(footer))) + 1;
      const mouse = `\x1b[<0;${x};${renderer.terminal.rows}`;
      f.terminalInput(`${mouse}M`);
      popup.setHidden(true);
      renderer.setFocus(f.editor);
      assert.ok(renderer.getFocusedComponent() === f.editor);
      f.terminalInput(`${mouse}m`);
      assert.equal(renderer.overlayStack.length, 1, "a press begun under the popup stays inert");
      now += 501;
      f.click(footer);
      assert.equal(renderer.overlayStack.length, 2);
      const pin = renderer.overlayStack[1];
      popup.setHidden(false);
      renderer.setFocus(field);
      now += 501;
      f.click(footer);
      assert.ok(renderer.overlayStack.includes(pin), "the footer did not unpin the view");
      f.click("✕");
      assert.ok(renderer.overlayStack.includes(pin), "the pinned close control did not act");
      f.terminalInput("z");
      assert.equal(field.getText(), "z");
      assert.deepEqual(f.notices, []);
      await command(runner, name, "close");
      assert.equal(renderer.overlayStack.length, 1, "explicit close is still available");
      assert.deepEqual(errors, []);
    });

    test(`/alehouse-${name} observes even an approval that ended during the refresh`, async (t) => {
      const { f, runner, renderer, events } = await paintedRunner(t);
      const sessionId = runner.sessionManager.getSessionId();
      onNextWidgetPaint(runner.getUIContext(), () => {
        for (const phase of ["open", "close"])
          events.emit(APPROVAL_UI_EVENT, { sessionId, requestId: "brief", phase });
      });
      await command(runner, name);
      assert.equal(renderer.hasOverlayEntries, false);
      assert.ok(renderer.getFocusedComponent() === f.editor);
      assertSummary(f.notices[0], summaryTitle, details, /try again/iu);
      await command(runner, name);
      assertOpened(f);
    });

    test(`/alehouse-${name} abandons a pin interrupted during native mount`, async (t) => {
      const { f, runner, renderer, errors } = await paintedRunner(t);
      const field = new Editor(renderer, { borderColor: (text) => text, selectList: {} });
      const show = renderer.showOverlay.bind(renderer);
      let popup;
      t.mock.method(
        renderer,
        "showOverlay",
        (...args) => {
          const handle = show(...args);
          popup = show(field, { width: 20 });
          return handle;
        },
        { times: 1 },
      );
      t.after(() => popup?.hide());
      await command(runner, name);
      f.terminalInput("z");
      assert.equal(field.getText(), "z");
      assert.ok(popup.isFocused());
      assert.equal(renderer.overlayStack.length, 1);
      assertSummary(f.notices[0], summaryTitle, details, /keyboard/u);
      assert.deepEqual(errors, []);
    });

    test(`/alehouse-${name} shares a synchronous open with a reentrant widget`, async (t) => {
      const { f, runner, errors, renderer } = await paintedRunner(t);
      const frames = t.mock.method(renderer, "renderNow").mock;
      let nested;
      onNextWidgetPaint(runner.getUIContext(), () => {
        nested = command(runner, name);
      });
      await command(runner, name);
      assert.ok(nested);
      await nested;
      assert.equal(frames.callCount(), 1, "the nested command must not repaint recursively");
      assertOpened(f);
      assert.deepEqual(f.notices, []);
      assert.deepEqual(errors, []);
    });

    for (const pinned of [false, true]) {
      test(`/alehouse-${name} close during refresh wins over ${pinned ? "retry" : "open"}`, async (t) => {
        const { f, runner, errors, renderer } = await paintedRunner(t);
        if (pinned) {
          await command(runner, name);
          assertOpened(f);
          renderer.setFocus(f.editor);
        }
        let close;
        onNextWidgetPaint(runner.getUIContext(), () => {
          close = command(runner, name, "close");
        });
        await command(runner, name);
        assert.ok(close);
        await close;
        await tick();
        assert.equal(renderer.hasOverlayEntries, false);
        assert.ok(renderer.getFocusedComponent() === f.editor);
        await command(runner, name);
        assertOpened(f);
        assert.deepEqual(f.notices, []);
        assert.deepEqual(errors, []);
      });
    }

    test(`/alehouse-${name} cannot follow the same widget to a new renderer`, async (t) => {
      const { f, runner, errors, renderer: previous } = await paintedRunner(t);
      onNextWidgetPaint(runner.getUIContext(), () => {
        f.host.switchTuiMode("regular");
        f.host.switchTuiMode("fullscreen");
      });
      await command(runner, name);
      const { renderer } = f.host;
      assert.notEqual(renderer, previous);
      assert.equal(renderer.mode, "fullscreen");
      f.paintOnce();
      await tick();
      assert.equal(previous.hasOverlayEntries || renderer.hasOverlayEntries, false);
      assert.ok(renderer.getFocusedComponent() === f.editor);
      await command(runner, name);
      assertOpened(f);
      assert.deepEqual(f.notices, []);
      assert.deepEqual(errors, []);
    });

    test(`/alehouse-${name} observes a late paint rejection without waiting or reopening`, async (t) => {
      const { f, runner, errors, renderer } = await paintedRunner(t);
      const paint = renderer.renderNow.bind(renderer);
      const late = Promise.withResolvers();
      const hook = t.mock.method(
        renderer,
        "renderNow",
        () => {
          paint();
          return late.promise;
        },
        { times: 1 },
      );
      const opening = command(runner, name);
      assert.equal(hook.mock.callCount(), 1);
      assertOpened(f);
      await command(runner, name, "close");
      late.reject(new Error("SYNTHETIC_PRIVATE_BODY"));
      await opening;
      await tick();
      assert.equal(renderer.hasOverlayEntries, false);
      assert.ok(renderer.getFocusedComponent() === f.editor);
      assert.deepEqual(f.notices, []);
      assert.deepEqual(errors, []);
    });

    for (const failure of ["paint", "getFocusedComponent", "valueOf"]) {
      test(`/alehouse-${name} gives a safe summary after a failed command refresh (${failure})`, async (t) => {
        const { f, runner, errors, renderer } = await paintedRunner(t);
        const fail = () => {
          throw new Error("SYNTHETIC_PRIVATE_BODY");
        };
        if (failure === "paint") onNextWidgetPaint(runner.getUIContext(), fail);
        else t.mock.method(renderer, failure, fail, { times: 1 });
        await command(runner, name);
        assert.equal(renderer.hasOverlayEntries, false);
        assert.ok(renderer.getFocusedComponent() === f.editor);
        assert.equal(f.notices.length, 1);
        assertSummary(f.notices[0], summaryTitle, details, /Could not refresh.*Try again\.$/u);
        await command(runner, name);
        assertOpened(f);
        assert.equal(f.notices.length, 1, "the successful retry needs no fallback");
        assert.deepEqual(errors, []);
      });
    }

    test(`/alehouse-${name} stays silent if a failed command refresh displaced its host`, async (t) => {
      const { f, runner, errors, renderer } = await paintedRunner(t);
      const ui = runner.getUIContext();
      const key = name === "stats" ? "stats-host" : MONITOR_WIDGET;
      const replacement = component("Replacement");
      onNextWidgetPaint(ui, () => {
        ui.setWidget(key, () => replacement);
        throw new Error("SYNTHETIC_PRIVATE_BODY");
      });
      await command(runner, name);
      assert.equal(f.host.extensionWidgetsAbove.get(key), replacement);
      assert.equal(renderer.hasOverlayEntries, false);
      assert.deepEqual(f.notices, []);
      assert.deepEqual(errors, []);
    });
  }

  test("Cost waits behind an inline dialog opened during command refresh", async (t) => {
    const { f, runner, errors, renderer } = await paintedRunner(t);
    const ui = runner.getUIContext();
    const abort = new AbortController();
    let dialog;
    onNextWidgetPaint(ui, () => {
      dialog = ui.select("Fixture dialog", ["Continue"], { signal: abort.signal });
    });
    try {
      await command(runner, "cost");
      const screen = f.text().join("\n");
      assert.match(screen, /Fixture dialog/u);
      assert.doesNotMatch(screen, /Usage/u);
      assert.equal(renderer.overlayStack.length, 1);
      assert.ok(renderer.getFocusedComponent() === f.host.extensionDialogs.at(-1).component);
      assert.equal(f.notices.length, 1);
      assertSummary(
        f.notices[0],
        /^Usage · estimated cost\n/u,
        /synthetic\/original.+\$0\.125/u,
        /pinned.*open dialog/u,
      );
    } finally {
      abort.abort();
      await dialog;
    }
    assert.match(f.text().join("\n"), /Usage · estimated cost/u);
    assert.ok(renderer.getFocusedComponent() === f.editor);
    assert.deepEqual(errors, []);
  });

  for (const interruption of ["inline dialog", "approval"]) {
    test(`Stats gives a summary when a widget opens an ${interruption} during command refresh`, async (t) => {
      const { f, runner, errors, events, renderer } = await paintedRunner(t);
      const ui = runner.getUIContext();
      const sessionId = runner.sessionManager.getSessionId();
      const approval = (phase) =>
        events.emit(APPROVAL_UI_EVENT, { sessionId, requestId: "during-refresh", phase });
      const abort = new AbortController();
      let dialog;
      onNextWidgetPaint(ui, () => {
        if (interruption === "approval") approval("open");
        else dialog = ui.select("Fixture dialog", ["Continue"], { signal: abort.signal });
      });
      try {
        await command(runner, "stats");
        const owner = dialog ? f.host.extensionDialogs.at(-1).component : f.editor;
        assert.ok(renderer.getFocusedComponent() === owner);
        assert.equal(renderer.hasOverlayEntries, false, "Stats must not pin behind the dialog");
        assert.equal(f.notices.length, 1);
        assertSummary(
          f.notices[0],
          /^Stats · main session\n/u,
          /Approval wait/u,
          /Answer the open dialog to see the full panel\.$/u,
        );
      } finally {
        if (dialog) {
          abort.abort();
          await dialog;
        } else approval("close");
      }
      f.paintOnce();
      await tick();
      assert.equal(renderer.hasOverlayEntries, false);
      assert.ok(renderer.getFocusedComponent() === f.editor);
      assert.deepEqual(errors, []);
    });
  }

  for (const initiallyOpen of [false, true]) {
    test(`native dialog priority before the SDK report with Stats ${initiallyOpen ? "open" : "closed"}`, async (t) => {
      configure(t, example);
      const f = inertHost(t);
      const { runner, errors, events } = await newRunner();
      runner.setUIContext(f.host.createExtensionUIContext(), "tui");
      t.after(() => shutdown(runner));
      await start(runner);
      f.text();
      if (initiallyOpen) await command(runner, "stats");
      const renderer = f.host.renderer;
      const overlays = () => renderer.overlayStack.map(({ component }) => component);
      const before = overlays();
      assert.equal(before.length, initiallyOpen ? 1 : 0);
      const clicks = [];
      t.after(events.on(FOOTER_INDICATOR_CLICK_EVENT, (click) => clicks.push(click)));
      const emitted = t.mock.method(runner, "emit").mock;
      const reported = () =>
        emitted.calls.some(({ arguments: [event] }) => event.type === "ui_prompt_start");

      const abort = new AbortController();
      const dialog = runner
        .getUIContext()
        .select("Fixture dialog", ["Continue"], { signal: abort.signal });
      t.after(async () => {
        abort.abort();
        await dialog;
      });
      const dialogFocus = f.host.extensionDialogs.at(-1).component;
      assert.equal(renderer.getFocusedComponent(), dialogFocus);

      // Stay in the same turn: Pi has focused the inline selector, but its
      // queued SDK notification has not reached the runner yet.
      f.click("○");
      assert.equal(reported(), false);
      assert.equal(clicks.length, 1, "the native press reaches the footer indicator listener");
      assert.equal(clicks[0].handled, true);
      assert.deepEqual(overlays(), before, "the footer neither opens nor dismisses Stats");
      assert.deepEqual(f.notices, [], "the footer stays quiet");
      const request = command(runner, "stats");
      assert.equal(reported(), false);
      assert.deepEqual(overlays(), before, "/alehouse-stats leaves overlays unchanged");
      assert.equal(renderer.getFocusedComponent(), dialogFocus);
      assert.deepEqual(renderer.renderedOverlayLayouts, [], "no overlay covers the native dialog");
      await request;
      assert.equal(f.notices.length, 1);
      assertSummary(
        f.notices[0],
        /^Stats · main session\n/u,
        /Answer the open dialog to see the full panel\.$/u,
      );

      abort.abort();
      await dialog;
      f.text();
      await tick();
      assert.equal(reported(), true, "Pi did deliver its queued notification");
      assert.equal(renderer.renderedOverlayLayouts.length, before.length);
      assert.ok(renderer.getFocusedComponent() === f.editor);
      if (initiallyOpen) {
        await command(runner, "stats");
        assert.equal(renderer.getFocusedComponent(), before[0]);
        await command(runner, "stats");
      } else f.click("○");
      assert.equal(overlays().length, initiallyOpen ? 0 : 1, "Stats toggles normally again");
      assert.deepEqual(errors, []);
    });
  }

  // A bare ESC waits for a timeout in Pi's input buffer. CSI-u keeps Escape
  // in the same batch as Enter, before Pi's next-tick render can run.
  const escape = "\x1b[27u";
  const enterUp = "\x1b[13;1:3u";
  for (const [when, batch, expected, setup] of [
    ["before Context returns (z)", ["\r", "z"], ["z"]],
    ["before Context returns (Escape)", ["\r", escape], [escape]],
    ["before Context returns (editor already focused)", ["\r", "z"], ["z"], "editor"],
    ["before Context returns (Enter release then z)", ["\r", enterUp, "z"], ["z"], "dialog"],
    ["after Context returns (key releases only)", ["\r", enterUp, enterUp], []],
    ["after Context returns", ["\r"], []],
  ]) {
    test(`keyboard ownership after confirmation: ${when}`, async (t) => {
      const { f, runner, errors } = await tuiRunner(t);
      await start(runner);
      const { renderer } = f.host;
      const input = new StdinBuffer();
      input.on("data", (data) => renderer.handleTerminalInput(data));
      t.after(() => input.destroy());
      const keys = [];
      t.mock.method(f.editor, "handleInput", (data) => keys.push(data));
      f.paintOnce();
      if (setup === "dialog") {
        // The dock's opening focus is a detached dialog, not the current editor.
        const first = runner.getUIContext().confirm("Earlier fixture?", "Continue?");
        await command(runner, "context");
        f.paintOnce();
        input.process("\r");
        assert.equal(await first, true);
        await tick();
      }
      await command(runner, "context");
      assert.match(f.paintOnce().join("\n"), /\bContext\b/);
      const [context] = renderer.overlayStack;
      assert.equal(renderer.getFocusedComponent(), context.component);
      // Returning to the editor first leaves Pi's restore eligible rather than blocked.
      if (setup === "editor") renderer.setFocus(f.editor);
      const answer = runner.getUIContext().confirm("Confirm fixture?", "Continue?");
      const dialog = f.paintOnce().join("\n");
      assert.match(dialog, /Confirm fixture\?/);
      assert.doesNotMatch(dialog, /\bContext\b/);

      const intercepted = [];
      t.after(renderer.addInputListener((data) => void intercepted.push(data)));
      input.process(batch.join(""));
      assert.deepEqual(intercepted, batch, "Pi listeners see each event once");
      assert.deepEqual(keys, expected);
      assert.equal(await answer, true);
      await tick(); // Let Pi paint normally; do not force a frame or replay the key.
      assert.match(renderer.getScreenLines().map(plain).join("\n"), /\bContext\b/);
      assert.ok(renderer.getFocusedComponent() === f.editor);
      if (!expected.length) {
        await command(runner, "context");
        assert.ok(renderer.getFocusedComponent() === context.component);
        input.process(escape);
        assert.equal(renderer.hasOverlayEntries, false, "a visible Context handles Escape");
      }
      assert.deepEqual(keys, expected, "no delayed replay");
      assert.deepEqual(errors, []);
    });
  }

  async function checkContextDialogPin(t, duringRefresh) {
    const { f, runner, errors } = await tuiRunner(t);
    await start(runner);
    f.text();
    const renderer = f.host.renderer;
    const ui = runner.getUIContext();
    const abort = new AbortController();
    let dialog, dialogFocus;
    const ask = () => {
      dialog = ui.select("Fixture dialog", ["Continue"], { signal: abort.signal });
      dialogFocus = f.host.extensionDialogs.at(-1).component;
      assert.ok(renderer.getFocusedComponent() === dialogFocus);
      assert.equal(renderer.isComponentMounted(dialogFocus), true);
    };
    t.after(async () => {
      abort.abort();
      await dialog;
    });
    if (duringRefresh) onNextWidgetPaint(ui, ask);
    else ask();
    await command(runner, "context");
    assert.ok(dialogFocus);
    const [context] = renderer.overlayStack;
    assert.ok(context, "Context is pinned while the dialog has focus");
    assert.equal(f.notices.length, 1);
    assertSummary(f.notices[0], /^Context\n/u, /250\/1\.0k/u, /pinned.*open dialog/u);
    assert.equal(renderer.getFocusedComponent(), dialogFocus);
    assert.doesNotMatch(f.text().join("\n"), /\bContext\b/);

    abort.abort();
    await dialog;
    assert.equal(renderer.isComponentMounted(dialogFocus), false);
    assert.match(f.text().join("\n"), /\bContext\b/);
    await tick();
    assert.equal(renderer.getFocusedComponent(), f.editor, "Context reveals as a passive pin");
    f.click("Context");
    assert.equal(renderer.getFocusedComponent(), f.editor, "a Context click remains passive");
    await command(runner, "context");
    assert.equal(
      renderer.getFocusedComponent(),
      context.component,
      "explicit inspection focuses it",
    );

    const editorInput = t.mock.method(f.editor, "handleInput").mock;
    renderer.handleTerminalInput("\x1b");
    assert.equal(renderer.hasOverlayEntries, false, "Escape closes Context");
    renderer.handleTerminalInput("e");
    assert.deepEqual(
      editorInput.calls.map(({ arguments: args }) => args),
      [["e"]],
    );
    assert.equal(renderer.getFocusedComponent(), f.editor);
    assert.deepEqual(errors, []);
  }
  test("Context pinned under a native dialog returns the next key to the editor after closing", (t) =>
    checkContextDialogPin(t, false));
  test("Context pins passively when an inline dialog opens during command refresh", (t) =>
    checkContextDialogPin(t, true));

  async function checkPinFocus(t, origin) {
    const f = inertHost(t);
    const { runner, errors } = await newRunner();
    runner.setUIContext(f.host.createExtensionUIContext(), "tui");
    await start(runner);
    t.after(() => shutdown(runner));
    f.text(); // Pi has painted its base layout by the time the user can open a pin.
    await command(runner, "context");
    const renderer = f.host.renderer;
    assert.equal(renderer.overlayStack.length, 1);
    const context = renderer.overlayStack[0].component;
    assert.equal(renderer.getFocusedComponent(), context, "Context takes focus");
    await command(runner, "cost");
    const rows = (screen) => [
      screen.findIndex((line) => line.includes("Context")),
      screen.findIndex((line) => line.includes("─ Usage · estimated cost ")),
    ];
    const [contextRow, costRow] = rows(f.text());
    assert.ok(costRow >= 0 && contextRow > costRow, "Context starts in the lower slot");
    assert.equal(renderer.overlayStack.length, 2);
    assert.equal(renderer.getFocusedComponent(), context, "Cost leaves Context focused");
    if (origin === "editor") {
      renderer.setFocus(f.editor);
      assert.equal(renderer.getFocusedComponent(), f.editor);
    }

    const abort = new AbortController();
    const dialog = runner
      .getUIContext()
      .select("Fixture dialog", ["Continue"], { signal: abort.signal });
    t.after(async () => {
      abort.abort();
      await dialog;
    });
    await tick();
    f.text();
    assert.equal(renderer.overlayStack.length, 2, "both pins stay mounted");
    assert.deepEqual(renderer.renderedOverlayLayouts, [], "and step aside for the dialog");
    const dialogFocus = renderer.getFocusedComponent();
    assert.equal(dialogFocus, f.host.extensionDialogs.at(-1).component);
    await command(runner, "context");
    await command(runner, "cost");
    assert.equal(renderer.getFocusedComponent(), dialogFocus, "the dialog keeps the keyboard");
    assert.deepEqual(renderer.renderedOverlayLayouts, [], "commands cannot cover the dialog");
    assertSummary(f.notices[0], /^Context/, /250\/1\.0k/, /dialog/i);
    assertSummary(
      f.notices[1],
      /^Usage · estimated cost\n/,
      /synthetic\/original.+\$0\.125/,
      /dialog/i,
    );
    assert.equal(
      f.host.switchTuiMode("regular"),
      false,
      "Pi refuses a mode switch while the pins are mounted",
    );

    abort.abort();
    await dialog;
    assert.deepEqual(rows(f.text()), [contextRow, costRow], "both return in their places");
    await tick();
    assert.ok(renderer.getFocusedComponent() === f.editor, "the pins return without focus");
    assert.deepEqual(errors, []);
  }
  for (const origin of ["Context", "editor"])
    test(`a native dialog interrupts ${origin}; both pins return in place without focus`, (t) =>
      checkPinFocus(t, origin));

  test("RPC ignores malformed footer settings and sends only local non-modal summaries", () => {
    const prompts = [
      "/alehouse-context",
      "/alehouse-context",
      "/alehouse-cost",
      "/alehouse-stats",
    ].map((message, id) => JSON.stringify({ type: "prompt", id: String(id), message }));
    const child = spawnSync(process.execPath, [import.meta.filename, "--rpc-fixture"], {
      input: `${prompts.join("\n")}\n`,
      encoding: "utf8",
      timeout: 10_000,
    });
    assert.ifError(child.error);
    assert.equal(child.status, 0, child.stderr);
    const results = child.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(
      results.some(({ type }) => type === "extension_error"),
      false,
      child.stdout,
    );
    assert.deepEqual(
      results.filter(({ type }) => type === "response").map(({ id, success }) => [id, success]),
      [
        ["0", true],
        ["1", true],
        ["2", true],
        ["3", true],
      ],
    );
    const notifications = results.filter(({ type }) => type === "extension_ui_request");
    assert.deepEqual(
      notifications.filter(({ method }) => method !== "setStatus").map(({ method }) => method),
      ["notify", "notify", "notify", "notify"],
      "monitoring uses no RPC widget or dialog requests",
    );
    const summaries = notifications
      .filter(({ method }) => method === "notify")
      .map(({ message, notifyType }) => ({ message, level: notifyType }));
    assertSummary(summaries[0], /^Context/, /250\/1\.0k/, /fullscreen/i);
    assertSummary(summaries[1], /^Context/, /125\/1\.0k/, /fullscreen/i);
    assertSummary(summaries[2], /^Usage · estimated cost\n/, /synthetic\/original.+\$0\.125/);
    assertSummary(
      summaries[3],
      /^Stats · main session\n/,
      /Use fullscreen Pi to see the full panel\.$/,
    );
  });
}
