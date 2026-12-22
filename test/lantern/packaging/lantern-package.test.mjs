import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { piVersion } from "../../support/pi-baseline.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const fixtureMode = "--lantern-sdk-fixture";
const aiName = "@earendil-works/pi-ai";
const sdkName = "@earendil-works/pi-coding-agent";
const tuiName = "@earendil-works/pi-tui";
const lanternName = "@pi-alehouse/lantern";
const joineryName = "@pi-alehouse/joinery";
const hostPeers = [aiName, sdkName, tuiName];
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const recipe = { left: ["model", "context"], right: ["cost", "health"] };
const reordered = { left: ["cost"], right: ["context", "model"] };
const settingsFile = "alehouse.yaml";
const yamlVersion = readJson(join(repo, "package.json")).dependencies.yaml;
const invalidFooter = Symbol("invalid footer");

function run(command, args, cwd, env) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: 30_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, `${command} ${args.join(" ")}\n${result.stdout}${result.stderr}`);
  return result.stdout;
}

async function observeInPi(
  packageDir,
  entry,
  mode,
  configuredFooter,
  {
    fromSettings = false,
    projectTrusted = false,
    labelsWorkspace = false,
    costTemplate = false,
  } = {},
) {
  // This subprocess has a scratch cwd/HOME and no inherited provider credentials.
  // No prompt or provider is invoked; make unintended fetches observable as well.
  let fetches = 0;
  globalThis.fetch = () => {
    fetches++;
    throw new Error("Lantern packaging fixture attempted network I/O");
  };
  const sdkVersion = readJson(new URL("../package.json", import.meta.resolve(sdkName))).version;
  assert.equal(sdkVersion, readJson(join(repo, "package.json")).devDependencies[sdkName]);
  const { InMemoryCredentialStore } = await import(aiName);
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
      : configuredFooter === invalidFooter
        ? "version: 1\nui: [\n"
        : `version: 1\nui:\n  footer: ${JSON.stringify(configuredFooter)}\n${fromSettings ? "  borderLabels: true\n" : ""}`;
  if (userYaml !== undefined) writeFileSync(userSettings, userYaml);
  else assert(!existsSync(userSettings));
  const warns = configuredFooter === invalidFooter || (projectTrusted && !labelsWorkspace);
  const configuredRecipe =
    !warns && (configuredFooter === recipe || configuredFooter === reordered);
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
    writeFileSync(join(agentDir, "prompts/cost.md"), "Installed host template: $1\n");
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
  const builtinFooter = component("Built-in fixture footer");
  const columns = 120;
  let tui;
  let footerSlot;
  let paint;
  let click;
  let footer;
  const footerRequests = [];
  let branchReads = 0;
  let branchWatches = 0;
  if (mode === "tui") {
    const { Container, TuiAltScreen, stripTerminalSequences, visibleWidth } = await import(tuiName);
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
        editor: empty,
        footer: footerSlot,
      }).root,
    );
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
      costTemplate ? ["alehouse", "context", "stats"] : ["alehouse", "context", "cost", "stats"],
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
        ["cost"],
      );
      await command("alehouse", "--help");
      assert.match(notices[0].message, /^ {2}stats {2}/mu);
      assert.doesNotMatch(notices[0].message, /^ {2}cost {2}/mu);
      await runner.emit({ type: "session_shutdown", reason: "quit" });
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpectedUI, []);
      assert.equal(fetches, 0);
      return;
    }
    const showStats = () => command("stats");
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
        const screen = paint();
        const row = screen.split("\n").at(-1);
        assert.doesNotMatch(screen, /Built-in fixture footer|omitted-branch/u);
        assert(!row.includes(cwd), "the recipe omits the workspace location");
        if (configuredFooter === recipe) {
          assert.match(row, /^fixture-model · \d+\/1\.0k.*\s{2,}↑.*↓6.*\$0\.125 · ●$/u);
          click("●");
          assert.match(paint(), /\bStats\b/u, "the right health control opens Stats");
          await showStats();
          assert.equal(tui.hasOverlay(), false);
        } else {
          assert.match(row, /^↑.*↓6.*\$0\.125\s{2,}\d+\/1\.0k.* · fixture-model$/u);
          assert.doesNotMatch(row, /●/u, "the alternate recipe omits health");
        }
        click("/1.0k");
        assert.match(paint(), /\bContext\b/u, "the painted context control opens Context");
        click("↑");
        assert.match(
          paint(),
          /\bcost by model\b/iu,
          "the painted cost control opens the Cost panel",
        );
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
      assert.equal(tui.hasOverlay(), false, "a second /stats closes Stats");
      await command("context");
      const contextScreen = paint();
      assert.match(contextScreen, /\bContext\b/iu);
      if (fromSettings) assertPanelLabel(contextScreen, /\bContext\b/u);
      for (const [name, open, close] of [
        ["cost", "", "close"],
        ["alehouse", "cost", "cost close"],
      ]) {
        await command(name, open);
        assert.match(paint(), /\bcost by model\b/iu);
        assert.match(paint(), /\bfixture-model\b[^\n]*\b0\.125\b/u);
        await command(name, close);
        assert.doesNotMatch(paint(), /\bcost by model\b/iu);
        assert.match(paint(), /\bContext\b/iu, "closing Cost leaves Context open");
      }
      await command("cost");
      await runner.emit({ type: "session_shutdown", reason: "quit" });
      assert.equal(widgets.size, 0, "session shutdown releases the widget host");
      await command("context");
      await command("cost");
      assert.equal(tui.hasOverlay(), false, "session shutdown retires standalone panels");
      if (warns) {
        assert.equal(notices.length, 1, "invalid settings warn once and do not mount a footer");
        assert.equal(notices[0].level, "warning");
        assert.match(notices[0].message, /alehouse\.yaml/u);
        if (projectTrusted) assert.match(notices[0].message, /workspace.*ui\.footer.*user-only/u);
      } else assert.deepEqual(notices, [], "fullscreen commands paint panels, not notifications");
      assert.deepEqual(errors, []);
      assert.deepEqual(unexpectedUI, []);
      assert.deepEqual(footerRequests.filter(Boolean), configuredRecipe ? [true] : []);
      assert.equal(branchReads, 0, "recipes that omit location must not read the branch");
      assert.equal(branchWatches, 0, "recipes that omit location must not watch the branch");
      assert.equal(fetches, 0);
      return;
    }

    await command("stats", "footer");
    assert.equal(notices.length, 1, "/stats footer inspects saved settings via notify");
    if (configuredFooter === invalidFooter) {
      assert.equal(notices[0].level, "error");
      assert.match(
        notices[0].message,
        /^Invalid alehouse\.yaml: user settings at line \d+, column \d+\./u,
      );
    } else {
      assert.equal(notices[0].level, "info");
      assert.match(notices[0].message, /^Lantern settings \|/u);
      assert(notices[0].message.includes(JSON.stringify(userSettings)));
      assert.match(notices[0].message, /ui\.footer/u);
      assert.match(notices[0].message, /ui\.borderLabels/u);
      assert.match(notices[0].message, /new interactive (?:Pi )?session/iu);
    }
    notices.length = 0;

    await command("context");
    await command("cost");
    assert.equal(notices.length, 2);
    assert(notices.every(({ level }) => level === "info"));
    assert.match(notices[0].message, /^Context · main session/u);
    assert.match(notices[1].message, /^Cost by model/u);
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
    assert.deepEqual(health, ["dim:●", "accent:●", "dim:●"]);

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
    assert.match(notices[0].message, /^Stats · main session, since opening/u);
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
      assert.match(message, /^Stats · main session \+ sources, since opening/u);
      assert.match(message, /Tools[^\n]*\b37\s*ms\b[^\n]*\b83\s*ms\b/u);
      assert.match(
        message,
        /Total connections: 1\. Reconnecting the same source ID counts again\./u,
      );
    }

    await runner.emit({ type: "session_shutdown", reason: "quit" });
    assert.deepEqual(health, ["dim:●", "accent:●", "dim:●", "accent:●", "dim:●", undefined]);
    assert.equal(runner.hasHandlers("tool_execution_end"), false);
    assert.equal(attach(), undefined);
    await runner.emit({ type: "agent_start" });
    await showStats();
    assert.equal(health.length, 6, "retired observations must not paint a status");
    assert.equal(notices.length, 3, "retired observations must not open a summary");
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedUI, [], "plain non-TUI Pi uses only status and notifications");
    assert.equal(fetches, 0);
  } finally {
    footer?.dispose?.();
    session.dispose();
    tui?.stop({ preserveScreen: true });
    if (userYaml === undefined) assert(!existsSync(userSettings));
    else assert.equal(readFileSync(userSettings, "utf8"), userYaml);
  }
}

if (process.argv[2] === fixtureMode) {
  const [packageDir, entry] = process.argv.slice(3);
  const agentBase = process.env.PI_CODING_AGENT_DIR;
  for (const [mode, footer, options] of [
    ["rpc", undefined],
    ["rpc", undefined, { fromSettings: true, costTemplate: true }],
    ["tui", undefined],
    ["tui", false],
    ["tui", invalidFooter],
    // Same user true and workspace false; only Pi's trust decision changes.
    ["tui", recipe, { fromSettings: true, labelsWorkspace: true }],
    ["tui", recipe, { fromSettings: true, projectTrusted: true, labelsWorkspace: true }],
    ["tui", reordered],
    ["tui", recipe, { projectTrusted: true }],
    ["rpc", invalidFooter],
    ["print", invalidFooter],
  ]) {
    process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(agentBase, "fixture-"));
    await observeInPi(packageDir, entry, mode, footer, options);
  }
} else {
  test("the Lantern and Joinery tarballs provide inspection and an optional footer in offline Pi", (t) => {
    const temporary = mkdtempSync(join(tmpdir(), "alehouse-lantern-package-"));
    t.after(() => rmSync(temporary, { recursive: true, force: true }));
    const scratch = realpathSync(temporary);
    const stage = join(scratch, "lantern");
    const joineryStage = join(scratch, "joinery");
    const modules = join(scratch, "node_modules");
    const home = join(scratch, "home");
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      XDG_STATE_HOME: join(home, ".local", "state"),
      PI_CODING_AGENT_DIR: join(home, "agent"),
      PI_OFFLINE: "1",
      TMPDIR: scratch,
      COREPACK_ENABLE_NETWORK: "0",
      npm_config_offline: "true",
    };
    mkdirSync(home);
    mkdirSync(env.PI_CODING_AGENT_DIR);
    mkdirSync(join(scratch, ".pi"));
    const workspace = join(scratch, ".pi", settingsFile);
    const workspaceYaml = "version: 1\nui:\n  footer: { left: [location], right: [] }\n";
    writeFileSync(workspace, workspaceYaml);
    const labelsPi = join(scratch, "labels-workspace", ".pi");
    mkdirSync(labelsPi, { recursive: true });
    const labelsFile = join(labelsPi, settingsFile);
    // Steward's beer-mug field is not Lantern's: it must not veto the valid Inset placement.
    const labelsYaml = "version: 1\nui:\n  borderLabels: false\n  beerMugs: not-a-boolean\n";
    writeFileSync(labelsFile, labelsYaml);
    run(process.execPath, ["scripts/stage-package.mjs", "lantern", stage], repo, env);
    run(process.execPath, ["scripts/stage-package.mjs", "joinery", joineryStage], repo, env);

    const userConfig = join(scratch, "user.npmrc");
    const globalConfig = join(scratch, "global.npmrc");
    writeFileSync(userConfig, "");
    writeFileSync(globalConfig, "");
    // Keep npm's project prefix out of any enclosing checkout, even if its
    // TMPDIR is inside one. Pack the stage as a local path, not a registry spec.
    writeFileSync(join(scratch, "package.json"), '{"private":true}\n');
    const npm = process.env.npm_execpath;
    const localNpm = (command, ...args) =>
      run(
        npm ? process.execPath : "npm",
        [
          ...(npm ? [npm] : []),
          command,
          "--ignore-scripts",
          "--offline",
          "--no-update-notifier",
          "--workspaces=false",
          "--userconfig",
          userConfig,
          "--globalconfig",
          globalConfig,
          "--cache",
          join(scratch, "npm-cache"),
          ...args,
        ],
        scratch,
        env,
      );
    const yamlSource = join(repo, "node_modules/yaml");
    assert.equal(readJson(join(yamlSource, "package.json")).version, yamlVersion);
    const packed = JSON.parse(
      localNpm("pack", "--json", "--pack-destination", scratch, stage, joineryStage, yamlSource),
    );
    function archiveFor(name) {
      const archive = packed.find((item) => item.name === name);
      assert(archive, `expected tarball for ${name}`);
      assert.equal(basename(archive.filename), archive.filename);
      return join(scratch, archive.filename);
    }
    const tarball = archiveFor(lanternName);
    rmSync(stage, { recursive: true });
    rmSync(joineryStage, { recursive: true });
    localNpm(
      "install",
      "--omit=dev",
      "--legacy-peer-deps",
      "--no-audit",
      "--no-fund",
      tarball,
      archiveFor(joineryName),
      archiveFor("yaml"),
    );
    const { packages } = readJson(join(scratch, "package-lock.json"));
    assert.deepEqual(Object.keys(packages).sort(), [
      "",
      `node_modules/${joineryName}`,
      `node_modules/${lanternName}`,
      "node_modules/yaml",
    ]);
    assert.equal(packages["node_modules/yaml"].version, yamlVersion);
    assert.equal(packages["node_modules/yaml"].resolved, `file:yaml-${yamlVersion}.tgz`);
    const packageDir = join(modules, lanternName);
    const fromLantern = createRequire(join(packageDir, "lib/src/settings/document.js"));
    assert.equal(realpathSync(fromLantern.resolve("yaml")), join(modules, "yaml/dist/index.js"));
    const joineryDir = join(modules, joineryName);
    const paths = run("tar", ["-tzf", tarball], scratch, env).trimEnd().split("\n");
    assert.deepEqual(
      paths.sort(),
      [
        "package/LICENSE",
        "package/README.md",
        "package/package.json",
        "package/lib/src/commands/entry.js",
        ...["document", "fields", "layers", "report", "ui"].map(
          (name) => `package/lib/src/settings/${name}.js`,
        ),
        ...["footer", "footer-recipe"].map(
          (name) => `package/lib/packages/lantern/settings/${name}.js`,
        ),
        ...[
          "compaction-animation",
          "compaction-host-idle",
          "compaction-progress",
          "context-rows",
          "context-stats",
          "context-view",
          "cost-view",
          "footer-bottom",
          "footer-layout",
          "footer-tray",
          "footer",
          "index",
          "monitor-panels",
          "monitoring",
          "session-monitor",
          "settings",
          "settings-report",
          "session-usage",
          "session-stats",
          "source-stats",
          "stats",
          "stats-model-projection",
          "stats-rows",
          "stats-view",
        ].map((name) => `package/lib/packages/lantern/${name}.js`),
        ...[
          "overlay-protocol",
          "settings-files",
          "stats-protocol",
          "token-format",
          "ui-prompt-observer",
          "usage-attribution",
          "usage-figures",
        ].map((name) => `package/lib/src/shared/${name}.mjs`),
      ].sort(),
    );

    // Inspect literal imports in the installed package. No relative edge
    // escapes the tarball, and there is no import of integrated account,
    // policy or delegation code from the host or the checkout.
    const external = new Set([
      ...hostPeers,
      `${joineryName}/controls`,
      "node:util",
      "node:fs",
      "node:path",
      "yaml",
    ]);
    for (const path of paths.filter((path) => /\.[cm]?js$/u.test(path))) {
      const source = readFileSync(join(packageDir, path.slice("package/".length)), "utf8");
      for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
        const target = fileName.startsWith(".") && posix.join(posix.dirname(path), fileName);
        assert(
          paths.includes(target) || external.has(fileName),
          `${path} imports ${fileName} outside the standalone Lantern closure`,
        );
      }
    }

    // Only the preview tarballs and YAML were installed. Supply peers from the same
    // pinned host runtime that loads the extension, not a second npm copy.
    mkdirSync(join(modules, "@earendil-works"));
    for (const name of hostPeers)
      symlinkSync(realpathSync(join(repo, "node_modules", name)), join(modules, name));
    const manifest = readJson(join(packageDir, "package.json"));
    const joinery = readJson(join(joineryDir, "package.json"));
    assert.equal(manifest.name, lanternName);
    assert.deepEqual(manifest.dependencies, {
      [joineryName]: "0.1.0-preview.0",
      yaml: yamlVersion,
    });
    assert.equal(manifest.dependencies[joineryName], joinery.version);
    for (const name of ["footer", "stats-view", "context-view", "monitor-panels", "cost-view"])
      assert.match(
        readFileSync(join(packageDir, `lib/packages/lantern/${name}.js`), "utf8"),
        /\bfrom\s+["']@pi-alehouse\/joinery\/controls["']/u,
        name,
      );
    assert.equal(manifest.private, true, "staging is not release acceptance");
    for (const key of [
      "bin",
      "scripts",
      "devDependencies",
      "optionalDependencies",
      "bundleDependencies",
      "bundledDependencies",
    ])
      assert.equal(Object.hasOwn(manifest, key), false, `unexpected manifest field ${key}`);
    assert.deepEqual(
      manifest.peerDependencies,
      Object.fromEntries(hostPeers.map((name) => [name, piVersion])),
    );
    // Its settings reader checks opened files through /proc/self/fd.
    assert.deepEqual(manifest.os, ["linux"]);
    assert.deepEqual(
      manifest.peerDependenciesMeta,
      Object.fromEntries(hostPeers.map((name) => [name, { optional: true }])),
    );
    const compiledEntry = "lib/packages/lantern/index.js";
    assert.deepEqual(manifest.pi.extensions, [`./${compiledEntry}`]);
    assert(paths.includes(`package/${compiledEntry}`), "extension entry must ship");
    const entry = join(packageDir, compiledEntry);

    run(
      process.execPath,
      [fileURLToPath(import.meta.url), fixtureMode, packageDir, entry],
      scratch,
      env,
    );
    assert.equal(readFileSync(workspace, "utf8"), workspaceYaml);
    assert.equal(readFileSync(labelsFile, "utf8"), labelsYaml);
  });
}
