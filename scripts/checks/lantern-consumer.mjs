import "./product-offline-guard.mjs";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const sdkName = "@earendil-works/pi-coding-agent";
const sdkManifest = new URL("../package.json", import.meta.resolve(sdkName));
assert.equal(JSON.parse(readFileSync(sdkManifest, "utf8")).version, process.argv[2]);
const modules = join(process.cwd(), "node_modules");
assert.deepEqual(
  readdirSync(modules)
    .filter((name) => !name.startsWith("."))
    .sort(),
  ["@pi-alehouse", "yaml"],
);
const products = join(modules, "@pi-alehouse");
assert.deepEqual(readdirSync(products).sort(), ["joinery", "lantern"]);
// npm's lockfile need not list a node_modules directory shipped under lib/.
for (const item of readdirSync(products, { recursive: true, withFileTypes: true }))
  assert.notEqual(item.name, "node_modules", `Nested dependencies in ${item.parentPath}`);

// Resolve Joinery's public format entry from the consumer before Pi can supply SDK aliases.
await import(pathToFileURL(join(process.cwd(), "joinery-format-consumer.mjs")));
console.log("Lantern: Joinery /format without Pi passed");

const packageDir = join(products, "lantern");
const entry = join(packageDir, "lib/packages/lantern/index.js");
const recipe = { left: ["model", "context"], right: ["cost", "health"] };
const reordered = { left: ["cost"], right: ["context", "model"] };
const repeatedPart = { left: ["model"], right: ["model"] };
const settingsFile = "alehouse.yaml";
const malformedYaml = Symbol("malformed YAML");

const pathBudget = 512;
const escapedLength = (text) => JSON.stringify(text).replace(/[^ -~]/g, "\\u0000").length - 2;

function longPrefix(mode) {
  // Leave six characters for ASCII in RPC. In print that's only half of
  // the next escaped surrogate pair, which must be omitted whole.
  const fill = Math.max(0, pathBudget - escapedLength(import.meta.dirname + "/") - 6);
  const padding = "𠮷".repeat(Math.floor(fill / 12)) + "-".repeat(fill % 12);
  return padding + (mode === "print" ? "𠮷" : "abcdef");
}

function checkSettingsPath(message, path, pattern) {
  const match = pattern.exec(message);
  assert(match, message);
  const shown = JSON.parse(match[1]);
  assert(match[1].length - 2 <= pathBudget);
  if (!match[2]) return assert.equal(shown, path);

  assert(shown.isWellFormed() && path.startsWith(shown) && shown !== path);
  const next = String.fromCodePoint(path.codePointAt(shown.length));
  assert(escapedLength(shown + next) > pathBudget, "settings path was clipped early");
}

async function observeInPi(
  mode,
  configuredFooter,
  {
    fromSettings = false,
    projectTrusted = false,
    labelsWorkspace = false,
    costTemplate = false,
    warning,
  } = {},
) {
  const { InMemoryCredentialStore } = await import("@earendil-works/pi-ai");
  const {
    createAgentSession,
    createEventBus,
    DefaultResourceLoader,
    ModelRuntime,
    SessionManager,
    SettingsManager,
  } = await import(sdkName);
  const cwd = labelsWorkspace ? join(process.cwd(), "labels-workspace") : process.cwd();
  // Each session has its own Pi agent directory. The project YAML cannot opt in.
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const userSettings = join(agentDir, settingsFile);
  const userYaml =
    configuredFooter === undefined
      ? undefined
      : configuredFooter === malformedYaml
        ? "version: 1\nui: [\n"
        : `version: 1\nui:\n  footer: ${JSON.stringify(configuredFooter)}\n${fromSettings ? "  borderLabels: true\n" : ""}`;
  if (userYaml !== undefined) writeFileSync(userSettings, userYaml);
  else assert(!existsSync(userSettings));
  const configuredRecipe =
    !warning && (configuredFooter === recipe || configuredFooter === reordered);
  // Exercise both documented user files together in one TUI case. Other cases
  // load the same package through Pi's explicit extension path.
  if (fromSettings)
    writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ packages: [packageDir] }));
  const settingsManager = fromSettings
    ? SettingsManager.create(cwd, agentDir, { projectTrusted })
    : SettingsManager.inMemory({}, { projectTrusted });
  if (fromSettings) assert.deepEqual(settingsManager.getPackages(), [packageDir]);
  if (costTemplate) {
    mkdirSync(join(agentDir, "prompts"));
    writeFileSync(join(agentDir, "prompts/alehouse-cost.md"), "Installed host template: $1\n");
  }
  const eventBus = createEventBus();
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    eventBus,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: !costTemplate,
    noContextFiles: true,
    ...(fromSettings ? {} : { noExtensions: true, additionalExtensionPaths: [packageDir] }),
  });
  await resourceLoader.reload();
  const loaded = resourceLoader.getExtensions();
  assert.deepEqual(loaded.errors, []);
  assert.deepEqual(loaded.warnings, []);
  assert.deepEqual(
    loaded.extensions.map(({ resolvedPath }) => resolvedPath),
    [entry],
  );

  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const originalStream = modelRuntime.streamSimple;
  modelRuntime.registerProvider("fixture-provider", {
    api: "openai-completions",
    baseUrl: "http://127.0.0.1:0/v1",
    apiKey: "fixture-not-a-credential",
    models: [{ id: "fixture-model", contextWindow: 1000 }],
  });
  const model = modelRuntime.getModel("fixture-provider", "fixture-model");
  assert(model);
  const sessionManager = SessionManager.inMemory(cwd);
  sessionManager.appendMessage({
    role: "assistant",
    api: "openai-completions",
    provider: "fixture-provider",
    model: "fixture-model",
    content: [{ type: "text", text: "Synthetic journal entry; no prompt sent." }],
    stopReason: "stop",
    usage: {
      input: 17,
      output: 6,
      cacheRead: 2,
      cacheWrite: 0,
      totalTokens: 25,
      cost: { total: 0.125 },
    },
    timestamp: 0,
  });
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    resourceLoader,
    settingsManager,
    modelRuntime,
    model,
    sessionManager,
    tools: [],
  });
  const runner = session.extensionRunner;
  const errors = [];
  const health = [];
  const notices = [];
  const unexpectedUI = [];
  const widgets = new Map();
  const statuses = new Map();
  const noop = () => {};
  const component = (...lines) => ({ render: () => lines, invalidate: noop });
  const columns = 120;
  const draft = "Fixture editor".padEnd(columns - 4, " ") + "tail";
  // Joinery distinguishes Pi's editor from a focused dialog by getText and setText.
  const editor = {
    ...component(draft),
    handleInput: noop,
    getText: () => "",
    setText: noop,
  };
  const builtinFooter = component("Built-in fixture footer");
  let tui;
  let footerSlot;
  let paint;
  let click;
  let footer;
  const footerRequests = [];
  let branchReads = 0;
  let branchWatches = 0;
  if (mode === "tui") {
    const { Container, TuiAltScreen, stripTerminalSequences, visibleWidth } =
      await import("@earendil-works/pi-tui");
    const { createChatViewport } = await import(
      new URL("modes/interactive/chat-viewport.js", import.meta.resolve(sdkName)).href
    );
    tui = new TuiAltScreen(
      {
        columns,
        rows: 36,
        kittyProtocolActive: false,
        start: noop,
        stop: noop,
        drainInput: async () => {},
        write: noop,
        moveBy: noop,
        hideCursor: noop,
        showCursor: noop,
        clearLine: noop,
        clearFromCursor: noop,
        clearScreen: noop,
        setTitle: noop,
        setProgress: noop,
        setProgramStatus: noop,
      },
      false,
      undefined,
      { copyOnSelect: false },
    );
    footerSlot = new Container();
    footerSlot.addChild(builtinFooter);
    const document = component("Pi transcript");
    const empty = component();
    tui.setLayoutRoot(
      createChatViewport({
        document,
        pendingMessages: empty,
        status: empty,
        editor,
        footer: footerSlot,
      }).root,
    );
    tui.setFocus(editor);
    const screen = () => {
      // Pins measure bottom-up and settle over successive paints.
      for (let pass = 0; pass < 4; pass++) tui.renderNow();
      return tui.getScreenLines().map(stripTerminalSequences);
    };
    paint = () => screen().join("\n");
    const footerRow = () => {
      const lines = screen();
      assert.equal(lines.length, tui.terminal.rows);
      return lines.at(-1);
    };
    click = (needle) => {
      const row = footerRow();
      assert(row.includes(needle), `missing ${needle} in ${row}`);
      const x = visibleWidth(row.slice(0, row.indexOf(needle))) + 1;
      const y = tui.terminal.rows;
      tui.handleTerminalInput(`\x1b[<0;${x};${y}M`);
      tui.handleTerminalInput(`\x1b[<0;${x};${y}m`);
    };
    tui.start();
  }
  try {
    const theme = tui
      ? { fg: (_color, text) => text, bold: (text) => text, style: (text) => text }
      : { fg: (color, text) => `${color}:${text}` };
    await session.bindExtensions({
      mode,
      onError: (error) => errors.push(error),
      // Use Pi's real lifecycle and renderer with a synthetic terminal, or a
      // notification sink in RPC. A widget may lend the renderer, not paint a footer.
      uiContext: {
        theme,
        setStatus(key, status) {
          if (key === "session-health") health.push(status);
          if (status === undefined) statuses.delete(key);
          else statuses.set(key, status);
        },
        notify: (message, level) => notices.push({ message, level }),
        setFooter(factory) {
          if (!tui) {
            unexpectedUI.push("footer");
            return;
          }
          footerRequests.push(!!factory);
          footer?.dispose?.();
          footerSlot.clear();
          if (factory) {
            footer = factory(tui, theme, {
              getGitBranch() {
                branchReads++;
                return "omitted-branch";
              },
              getExtensionStatuses: () => statuses,
              onBranchChange() {
                branchWatches++;
                return noop;
              },
            });
          } else footer = undefined;
          footerSlot.addChild(footer ?? builtinFooter);
          tui.requestRender();
        },
        setWidget(key, factory) {
          if (!tui) {
            unexpectedUI.push("widget");
            return;
          }
          widgets.get(key)?.dispose?.();
          widgets.delete(key);
          if (factory) {
            const widget = factory(tui, theme);
            assert.deepEqual(
              widget.render(columns),
              [],
              "host widgets must not paint a footer row",
            );
            widgets.set(key, widget);
          }
        },
        custom: async () => {
          unexpectedUI.push("custom");
        },
      },
    });
    assert.deepEqual(
      runner
        .getRegisteredCommands()
        .map(({ invocationName }) => invocationName)
        .sort(),
      costTemplate
        ? ["alehouse-context", "alehouse-stats"]
        : ["alehouse-context", "alehouse-cost", "alehouse-stats"],
    );
    assert.deepEqual(runner.getAllRegisteredTools(), []);
    assert.equal(
      modelRuntime.streamSimple,
      originalStream,
      "no account observer wraps the runtime",
    );
    for (const symbol of [
      "pi-alehouse:quota-observer:v1",
      "@gotgenes/pi-permission-system:session-services",
    ])
      assert.equal(globalThis[Symbol.for(symbol)], undefined, symbol);
    const command = (name, args = "") =>
      runner.getCommand(name).handler(args, runner.createCommandContext());
    if (costTemplate) {
      assert.deepEqual(
        resourceLoader.getPrompts().prompts.map(({ name }) => name),
        ["alehouse-cost"],
      );
      await runner.emit({ type: "session_shutdown", reason: "quit" });
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpectedUI, []);
      return;
    }
    const showStats = () => command("alehouse-stats");
    function assertPanelLabel(screen, title) {
      const lines = screen.split("\n");
      const top = lines.findIndex((line) => line.includes("╭"));
      assert(top >= 0, `expected ${title} frame on screen\n${screen}`);
      if (labelsWorkspace && projectTrusted) {
        assert.match(lines[top], /╭─+╮/u, `${title} has an uninterrupted Inset top rule`);
        assert.match(lines[top + 1], title, `${title} is painted inside the frame`);
        assert.match(lines[top + 1], /✕/u);
      } else {
        assert.match(lines[top], title, `${title} is Inlaid on the top rule`);
        assert.match(lines[top], /✕/u);
      }
    }

    if (tui) {
      assert.equal(tui.hasOverlay(), false, "no panel is open before a command");
      assert.deepEqual(footerRequests, configuredRecipe ? [true] : [], "only a recipe mounts once");
      if (configuredRecipe) {
        async function checkPinFocus(panel) {
          assert.equal(tui.getFocusedComponent(), editor, `pinning ${panel} preserves focus`);
          // Joinery defers reveal callbacks until after layout.
          await tick();
          assert.equal(tui.getFocusedComponent(), editor, `revealing ${panel} preserves focus`);
        }
        const screen = paint();
        const row = screen.split("\n").at(-1);
        assert.doesNotMatch(screen, /Built-in fixture footer|omitted-branch/u);
        assert(!row.includes(cwd), "the recipe omits the workspace location");
        if (configuredFooter === recipe) {
          assert.match(row, /^fixture-model · \d+\/1\.0k.*\s{2,}↑.*↓6.*\$0\.125 · ○$/u);
          click("○");
          assert.match(paint(), /\bStats\b/u, "the right health control opens Stats");
          await checkPinFocus("Stats");
          await showStats();
          assert.equal(
            tui.getFocusedComponent(),
            tui.overlayStack.at(-1).component,
            "/alehouse-stats focuses the pin",
          );
          assert.match(paint(), /Esc close/u);
          click("○");
          assert.equal(tui.hasOverlay(), false);
        } else {
          assert.match(row, /^↑.*↓6.*\$0\.125\s{2,}\d+\/1\.0k.* · fixture-model$/u);
          assert.doesNotMatch(row, /[●○]/u, "the alternate recipe omits health");
        }
        const controller = new AbortController();
        const signal = controller.signal;
        await runner.emit({
          type: "session_before_compact",
          preparation: {},
          signal,
          branchEntries: sessionManager.getBranch(),
        });
        const start = {
          kind: "start",
          signal,
          attemptId: "summary-request",
          target: { provider: "fixture", id: "brief", api: "fixture-api", thinkingLevel: "off" },
        };
        const channel = "pi-alehouse:lantern:compaction-progress:v1";
        eventBus.emit(channel, { ...start, sessionId: "other" });
        assert.doesNotMatch(paint(), /→ brief/u);
        eventBus.emit(channel, { ...start, sessionId: sessionManager.getSessionId() });
        assert.match(paint(), /→ brief/u);
        controller.abort();
        assert.doesNotMatch(paint(), /→ brief/u);
        click("/1.0k");
        assert.match(paint(), /\bContext\b/u, "the painted context control opens Context");
        await checkPinFocus("Context");
        click("↑");
        assert.match(
          paint(),
          /[─│] {1,2}Usage · estimated cost /u,
          "the painted cost control opens the Cost panel",
        );
        await checkPinFocus("Cost");
        click("/1.0k");
        click("↑");
        assert.equal(tui.hasOverlay(), false, "both painted controls toggle closed");
      } else {
        assert.match(paint(), /Built-in fixture footer/u, "without opt-in Pi retains its footer");
      }
      await showStats();
      const statsScreen = paint();
      assert.match(statsScreen, /\bStats\b/u);
      if (fromSettings) assertPanelLabel(statsScreen, /\bStats\b/u);
      await showStats();
      assert.equal(tui.hasOverlay(), false, "a second /alehouse-stats closes Stats");
      await command("alehouse-context");
      const contextScreen = paint();
      assert.match(contextScreen, /\bContext\b/iu);
      if (fromSettings) assertPanelLabel(contextScreen, /\bContext\b/u);
      await command("alehouse-cost");
      const pinned = paint();
      assert.match(pinned, /[─│] {1,2}Usage · estimated cost /u);
      assert(pinned.includes(draft), "the shared column must not cover the editor");
      assert.match(pinned, /Model +↑ +CHR +↓ +Cost/u);
      assert.match(pinned, /\bfixture-model\b[^\n]*\$0\.125\b/u);
      await command("alehouse-cost", "close");
      const closed = paint();
      assert.doesNotMatch(closed, /[─│] {1,2}Usage · estimated cost /u);
      assert.match(closed, /\bContext\b/iu, "closing Cost leaves Context open");
      await command("alehouse-cost");
      await runner.emit({ type: "session_shutdown", reason: "quit" });
      assert.equal(widgets.size, 0, "session shutdown releases the widget host");
      await command("alehouse-context");
      await command("alehouse-cost");
      assert.equal(tui.hasOverlay(), false, "session shutdown retires standalone panels");
      if (warning) {
        assert.equal(notices.length, 1, "invalid settings warn once and do not mount a footer");
        assert.equal(notices[0].level, "warning");
        assert.match(notices[0].message, /alehouse\.yaml/u);
        assert.match(notices[0].message, warning);
      } else assert.deepEqual(notices, [], "fullscreen commands paint panels, not notifications");
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpectedUI, []);
      assert.deepEqual(
        footerRequests,
        configuredRecipe ? [true] : [],
        "commands and shutdown leave the footer slot alone",
      );
      assert.equal(branchReads, 0, "recipes that omit location must not read the branch");
      assert.equal(branchWatches, 0, "recipes that omit location must not watch the branch");
      return;
    }

    await command("alehouse-stats", "footer");
    assert.equal(notices.length, 1, "/alehouse-stats footer inspects saved settings via notify");
    const [{ message, level }] = notices;
    if (configuredFooter === malformedYaml) {
      assert.equal(level, "error");
      assert.match(message, /^Invalid alehouse\.yaml: user settings at line \d+, column \d+\./u);
      checkSettingsPath(
        message,
        userSettings,
        /^User settings file ("[ -~]*")( \(clipped\))?\.$/mu,
      );
    } else {
      assert.equal(level, configuredFooter === repeatedPart ? "error" : "info");
      if (configuredFooter === repeatedPart)
        assert.match(message, /Invalid: user settings: ui\.footer:/u);
      assert.match(message, /^Lantern settings \|/u);
      assert.match(message, /ui\.footer/u);
      assert.match(message, /ui\.borderLabels/u);
      assert.match(message, /new interactive (?:Pi )?session/iu);
      checkSettingsPath(
        message,
        userSettings,
        /^Edit ("[ -~]*")( \(clipped\))? to change saved user settings/mu,
      );
    }
    notices.length = 0;

    await command("alehouse-context");
    await command("alehouse-cost");
    assert.equal(notices.length, 2);
    assert(notices.every(({ level }) => level === "info"));
    assert.match(notices[0].message, /^Context\n/u);
    assert.match(notices[1].message, /^Usage · estimated cost\n/u);
    assert.match(notices[1].message, /fixture-provider\/fixture-model:[^\n]*\$0\.125/u);
    notices.length = 0;

    await runner.emit({ type: "agent_start" });
    await runner.emit({
      type: "tool_execution_start",
      toolCallId: "synthetic-call",
      toolName: "synthetic-tool",
      args: {},
    });
    await runner.emit({
      type: "tool_execution_end",
      toolCallId: "synthetic-call",
      toolName: "synthetic-tool",
      result: { content: [], details: {} },
      isError: false,
      durationMs: 37,
    });
    await runner.emit({ type: "agent_settled", aborted: false });
    assert.deepEqual(health, ["dim:○", "accent:●", "dim:○"]);

    // Act as a generic producer over Pi's event bus using the literal v1
    // protocol. The installed preview has neither Hearth nor Steward.
    const sessionId = session.sessionManager.getSessionId();
    // A request without both identity fields gets no sink.
    for (const request of [{ sessionId }, { sourceId: "generic" }]) {
      eventBus.emit("pi-alehouse:lantern:stats-source-attach:v1", request);
      assert.equal(Object.hasOwn(request, "sink"), false);
    }
    await showStats();
    assert.equal(notices.length, 1);
    assert.equal(notices[0].level, "info");
    assert.match(notices[0].message, /^Stats · main session\n/u);
    assert.doesNotMatch(notices[0].message, /\bsources?\b/iu);
    assert.match(notices[0].message, /Tools[^\n]*\b37\s*ms\b/u);

    const attach = () => {
      const request = { sessionId, sourceId: "generic" };
      eventBus.emit("pi-alehouse:lantern:stats-source-attach:v1", request);
      return request.sink;
    };
    const sink = attach();
    assert.ok(sink);
    assert.equal(attach(), sink);
    sink.beginRun();
    sink.startActivity();
    sink.toolStart("generic-call", "generic-tool");
    sink.toolEnd("generic-call", false, 83);
    sink.endRun("success");
    await showStats();
    sink.dispose();
    await showStats();
    assert.equal(notices.length, 3);
    for (const { message } of notices.slice(1)) {
      assert.match(message, /^Stats · main session \+ sources\n/u);
      assert.match(message, /Tools[^\n]*\b37\s*ms\b[^\n]*\b83\s*ms\b/u);
      assert.match(
        message,
        /Total connections: 1\. Reconnecting the same source ID counts again\./u,
      );
    }

    await runner.emit({ type: "session_shutdown", reason: "quit" });
    assert.deepEqual(health, ["dim:○", "accent:●", "dim:○", "accent:●", "dim:○", undefined]);
    assert.equal(runner.hasHandlers("tool_execution_end"), false);
    assert.equal(attach(), undefined);
    await runner.emit({ type: "agent_start" });
    await showStats();
    assert.equal(health.length, 6, "retired observations must not paint a status");
    assert.equal(notices.length, 3, "retired observations must not open a summary");
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedUI, [], "plain non-TUI Pi uses only status and notifications");
  } finally {
    footer?.dispose?.();
    session.dispose();
    tui?.stop({ preserveScreen: true });
    if (userYaml === undefined) assert(!existsSync(userSettings));
    else assert.equal(readFileSync(userSettings, "utf8"), userYaml);
  }
}

for (const [mode, footer, { longPath, ...options } = {}] of [
  ["rpc", undefined],
  ["rpc", undefined, { fromSettings: true, costTemplate: true }],
  ["tui", undefined],
  ["tui", false],
  ["tui", malformedYaml, { warning: /user settings at line \d+, column \d+/u }],
  ["tui", repeatedPart, { warning: /user settings: ui\.footer:.*distinct parts/u }],
  // Same user true and workspace false; only Pi's trust decision changes.
  ["tui", recipe, { fromSettings: true, labelsWorkspace: true }],
  ["tui", recipe, { fromSettings: true, projectTrusted: true, labelsWorkspace: true }],
  ["tui", reordered],
  ["tui", recipe, { projectTrusted: true, warning: /workspace.*ui\.footer.*user-only/u }],
  ["rpc", repeatedPart, { longPath: true }],
  ["rpc", malformedYaml],
  ["rpc", malformedYaml, { longPath: true }],
  ["print", malformedYaml, { longPath: true }],
]) {
  const prefix = longPath ? longPrefix(mode) : "fixture 预览-";
  process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(import.meta.dirname, prefix));
  await observeInPi(mode, footer, options);
}
console.log(
  "Installed Lantern without Hearth or Steward: Stats, Context, Cost and optional footer passed",
);
