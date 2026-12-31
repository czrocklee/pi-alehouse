// Run only from check-products.mjs with the installed preview consumer.
import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

assert.equal(process.env.PI_OFFLINE, "1");
const agentDir = process.env.PI_CODING_AGENT_DIR;
assert(isAbsolute(agentDir) && !existsSync(join(agentDir, "settings.json")));
await import("./product-offline-guard.mjs");
const { OwnerController } = await import("@pi-alehouse/hearth/core");
const { openHearthSession, bindAgentTools } = await import("@pi-alehouse/hearth");
const { openCenteredPanel, openDockedPanel } = await import("@pi-alehouse/joinery");
const { mountOverlay, panelChrome, shortcutHint } = await import("@pi-alehouse/joinery/controls");
for (const value of [
  OwnerController,
  openHearthSession,
  bindAgentTools,
  openCenteredPanel,
  openDockedPanel,
  mountOverlay,
  shortcutHint,
])
  assert.equal(typeof value, "function", "Public library entry must be usable by a consumer");
assert.equal(typeof panelChrome.layout, "function", "Public panelChrome must be usable");

const modules = join(import.meta.dirname, "node_modules");
const productDir = (name, consumer = import.meta.dirname) =>
  join(consumer, "node_modules/@pi-alehouse", name);
const pluginDirs = (order, consumer) =>
  new Map(order.map((name) => [name, productDir(name, consumer)]));
const readManifest = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
for (const product of ["hearth", "joinery"])
  assert.deepEqual(
    readManifest(productDir(product)).pi?.extensions,
    [],
    `${product} is not a plugin`,
  );
const plugins = ["steward", "lantern"];
function pluginEntry(dir) {
  const manifest = readManifest(dir);
  assert.equal(manifest.pi?.extensions?.length, 1, `Expected one manifest entry for ${dir}`);
  const path = join(dir, manifest.pi.extensions[0]);
  assert(
    path.startsWith(join(dir, "lib") + "/") && realpathSync(path) === path,
    `Expected a physical prebuilt plugin entry for ${dir}`,
  );
  return path;
}
const entries = new Map(plugins.map((name) => [name, pluginEntry(productDir(name))]));
const host = join(modules, "@earendil-works/pi-coding-agent");
const cliPath = join(host, readManifest(host).bin.pi);
const model = "products-fixture/idle";
function writeModels(dir) {
  writeFileSync(
    join(dir, "models.json"),
    JSON.stringify({
      providers: {
        "products-fixture": {
          api: "openai-completions",
          baseUrl: "http://127.0.0.1:0/v1",
          apiKey: "synthetic-not-a-credential",
          models: [{ id: "idle" }],
        },
      },
    }),
    { flag: "wx" },
  );
}
writeModels(agentDir);

const yamlPath = join(agentDir, "alehouse.yaml");
const yaml = `version: 1
ui:
  contextUsage:
    warningAt: 61
    criticalAt: 83
    colors: { normal: text, warning: base09, critical: '#f30' }
  cacheHitRate:
    warningBelow: 97
    criticalBelow: 88
    colors: { normal: cyan, warning: accent, critical: '#aa1122' }
delegation:
  enabled: true
  roles:
    scout:
      description: Scout fixture files
      instructions: Run only the admitted fixture tools.
      tools: [read, bash, web_search]
    reader:
      description: Check fixture files
      instructions: Read only the listed fixture files.
      tools: [read]
  models:
    defaultPreset: team
    rolePresets: { scout: team }
    presets:
      team:
        version: "1"
        slots:
          d1: { model: products-preview/physical, effort: "off" }
${[2, 3, 4, 5].map((slot) => `          d${slot}: { model: unconfigured/model }`).join("\n")}
`;
const {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  RpcClient,
  SessionManager,
  SettingsManager,
} = await import("@earendil-works/pi-coding-agent");
const cwd = process.cwd();

const keptDir = join(process.env.HOME, "fixture-package");
const keptEntry = join(keptDir, "index.mjs");

function checkRegistrations(commands, installed, hostCommand, hostPath) {
  const duplicate = hostCommand === "alehouse-stats";
  const expected = [];
  const steward = installed.has("steward") && pluginEntry(installed.get("steward"));
  if (steward) expected.push(["alehouse-delegation", steward]);
  if (installed.has("lantern")) {
    const lantern = pluginEntry(installed.get("lantern"));
    expected.push(
      ["alehouse-context", lantern],
      ["alehouse-cost", lantern],
      [duplicate ? "alehouse-stats:2" : "alehouse-stats", lantern],
    );
  }
  if (installed.has("fixture")) expected.push(["fixture-kept", keptEntry]);
  if (hostCommand) expected.push([duplicate ? "alehouse-stats:1" : hostCommand, hostPath]);
  assert.deepEqual(
    commands.map(({ name, sourceInfo }) => [name, sourceInfo.path]).sort(),
    expected.sort(),
    `Command names and owners for ${[...installed.keys()].join(", ")} (host: ${hostCommand ?? "none"})`,
  );
  for (const { source, sourceInfo, description } of commands) {
    assert.equal(source, "extension");
    if (sourceInfo.path === hostPath) continue;
    assert.equal(sourceInfo.origin, "package");
    assert.equal(sourceInfo.scope, "user");
    if (sourceInfo.path === keptEntry) {
      assert.equal(sourceInfo.baseDir, keptDir);
      continue;
    }
    const product = sourceInfo.path === steward ? "steward" : "lantern";
    assert.equal(sourceInfo.baseDir, installed.get(product));
    assert.match(description, product === "steward" ? /\bSteward\b/u : /\bLantern\b/u);
  }
}

function pluginSettings(installed) {
  return {
    packages: [...installed.values()],
    extensions: ["-builtin:mcp", "-builtin:llama.cpp", "-builtin:codemode", "-builtin:tool-search"],
    defaultProjectTrust: "never",
    cacheWarming: "off",
  };
}

async function inspectInPi(installed, inspect, { hostCommand, dir = agentDir } = {}) {
  const settingsPath = join(dir, "settings.json");
  const settings = pluginSettings(installed);
  writeFileSync(settingsPath, JSON.stringify(settings));
  const args = ["--offline", "--no-session", "--no-skills", "--no-mcp", "--no-approve"];
  let hostPath;
  if (hostCommand) {
    hostPath = join(import.meta.dirname, `host-${hostCommand}.mjs`);
    writeFileSync(
      hostPath,
      `export default function host(pi) {
        pi.registerCommand("${hostCommand}", {
          handler: async (args, ctx) => ctx.ui.notify("host ${hostCommand}:" + args, "info"),
        });
      }`,
      { flag: "wx" },
    );
    args.push("-e", hostPath);
  }
  const rpc = new RpcClient({
    cliPath,
    cwd,
    model,
    args,
    env: {
      PI_CODING_AGENT_DIR: dir,
      NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "product-offline-guard.mjs"))}`,
    },
  });
  const events = [];
  rpc.onEvent((event) => events.push(event));
  let result;
  try {
    await rpc.start();
    const commands = await rpc.getCommands();
    checkRegistrations(commands, installed, hostCommand, hostPath);
    const before = await rpc.getState();
    assert.equal(`${before.model?.provider}/${before.model?.id}`, model);
    const sessionEntries = await rpc.getEntries();
    assert(
      !sessionEntries.entries.some(({ customType }) => customType?.startsWith("pi-alehouse:")),
    );

    async function notify(command, level = "info") {
      const start = events.length;
      // An unrecognized prompt falls through to the model. Only send discovered
      // commands; the process also has a network tripwire.
      const invocation = command.slice(1).split(" ")[0];
      assert(
        commands.some(({ name }) => name === invocation),
        command,
      );
      assert.equal(await rpc.prompt(command), "handled", command);
      const requests = events.slice(start).filter(({ type }) => type === "extension_ui_request");
      assert.equal(requests.length, 1, command);
      assert.equal(requests[0].method, "notify", command);
      assert.equal(requests[0].notifyType, level, command);
      return requests[0].message;
    }
    result = await inspect(notify, commands);
    assert.deepEqual(await rpc.getEntries(), sessionEntries, "Inspection appended history");
    assert.deepEqual(await rpc.getState(), before, "Inspection changed the live Pi session");
    assert.deepEqual(
      events.filter(({ type }) =>
        /^(extension_error|agent_start|turn_start|message_start|tool_execution_start)$/.test(type),
      ),
      [],
    );
  } finally {
    await rpc.stop();
  }
  assert.equal(rpc.getStderr().trim(), "", "Pi must not report startup or runtime diagnostics");
  assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")), settings);
  checkYamlUnchanged(dir);
  return result;
}

function checkYamlUnchanged(dir) {
  assert.equal(
    lstatSync(join(cwd, ".pi/alehouse.yaml"), { throwIfNoEntry: false }),
    undefined,
    "Unexpected workspace YAML",
  );
  assert.equal(readFileSync(join(dir, "alehouse.yaml"), "utf8"), yaml, "User YAML changed");
}

function checkUsageReport(report) {
  const lines = report.split("\n");
  assert(
    lines.includes(
      'ui.contextUsage (user-only): warningAt: 61 (user), criticalAt: 83 (user), colors.normal: text (user), colors.warning: base09 (user), colors.critical: "#f30" (user)',
    ),
    report,
  );
  assert(
    lines.includes(
      'ui.cacheHitRate (user-only): warningBelow: 97 (user), criticalBelow: 88 (user), colors.normal: cyan (user), colors.warning: accent (user), colors.critical: "#aa1122" (user)',
    ),
    report,
  );
}

const roles = ["reader", "scout"];
async function reports(notify) {
  const delegation = await notify("/alehouse-delegation settings --json");
  // Even an explicit route equal to the default must survive inspection.
  // The unknown provider and the unavailable scout tool do not filter saved roles.
  assert.deepEqual(JSON.parse(delegation), {
    state: "configured",
    enabled: true,
    roles,
    preset: "team",
    rolePresets: { scout: "team" },
  });
  for (const [name, actions] of [
    ["stats", "close|footer"],
    ["context", "close"],
    ["cost", "close"],
    ["delegation", "on|off|<preset>|--status [ROLE]|settings [--json]"],
  ]) {
    const help = await notify(`/alehouse-${name} --help`);
    assert.equal(help.split("\n")[0], `Usage: /alehouse-${name} [${actions}]`);
    assert.doesNotMatch(
      help,
      /(?:^|[\s(`"'])\/(?:alehouse|stats|context|cost|delegation)(?![\w/-]|\.\w)/u,
    );
  }
  const footer = await notify("/alehouse-stats footer");
  assert.match(footer, /^Lantern settings \|/u);
  assert.match(footer, /ui\.footer \(user-only\):/u);
  checkUsageReport(footer);
  return { delegation, footer };
}

function checkStatus(report, scoutBlockers) {
  assert.match(report, /^Delegation · this session$/mu);
  assert.match(report, /Session choice: On · mode: lead/u);
  assert.match(report, /Current agent_\* tool activation is not checked\./u);
  const rows = report
    .split("\n")
    .filter((line) => line.includes("startup tool check") || line.startsWith("  "));
  assert.equal(rows.length, 4, report);
  assert.match(rows[0], /^Roles that passed\b/u);
  assert.equal(rows[1], "  reader: team (default)");
  assert.match(rows[2], /^Not offered\b/u);
  assert.equal(rows[3], `  scout: ${scoutBlockers}`);
}

const candidate = pluginDirs(plugins);
const first = await inspectInPi(candidate, async (notify) => {
  // No Owner is open here, so there is no session choice to make.
  function checkClosed(message) {
    assert.match(message, /not open in this session/u);
    assert.match(message, /No roles were configured at startup/u);
    assert.match(message, /\/alehouse-delegation settings\b/u);
    assert.match(message, /new session.*\/new in the TUI/u);
  }
  checkClosed(await notify("/alehouse-delegation off"));
  assert.deepEqual(JSON.parse(await notify("/alehouse-delegation settings --json")), {
    state: "no_roles",
    enabled: false,
    roles: [],
  });
  checkClosed(await notify("/alehouse-delegation --status"));
  assert(!existsSync(yamlPath), "Empty settings inspection must not seed settings");

  // Fresh settings inspection must see user-authored settings in the same already-open Pi.
  const off = yaml
    .replace("enabled: true", "enabled: false")
    .replace("    rolePresets: { scout: team }\n", "");
  writeFileSync(yamlPath, off, { flag: "wx" });
  assert.deepEqual(JSON.parse(await notify("/alehouse-delegation settings --json")), {
    state: "configured",
    enabled: false,
    roles,
    preset: "team",
  });
  const textReport = await notify("/alehouse-delegation settings");
  assert.match(textReport, /^Delegation settings \|/u);
  assert.match(textReport, /enabled: false \(user\)/u);
  assert.match(textReport, /roles: reader, scout \(user-only\)/u);
  const docs = join(productDir("steward"), "lib/docs/reference/settings");
  const locations = [
    ...textReport.matchAll(/^(Configuration guide|JSON Schema|User settings): (.+)$/gmu),
  ];
  assert.deepEqual(
    locations.map(([, label, path]) => [label, JSON.parse(path)]),
    [
      ["Configuration guide", join(docs, "delegation.md")],
      ["JSON Schema", join(docs, "alehouse.schema.json")],
      ["User settings", yamlPath],
    ],
  );
  checkUsageReport(textReport);
  assert.equal(readFileSync(yamlPath, "utf8"), off);
  const invalid = yaml.replace("defaultPreset: team", "defaultPreset: missing");
  writeFileSync(yamlPath, invalid);
  assert.deepEqual(JSON.parse(await notify("/alehouse-delegation settings --json", "error")), {
    state: "invalid_settings",
  });
  assert.equal(readFileSync(yamlPath, "utf8"), invalid);
  writeFileSync(yamlPath, yaml);
  const saved = await reports(notify);
  checkClosed(await notify("/alehouse-delegation --status"));
  checkClosed(await notify("/alehouse-delegation on"));
  assert.match(
    await notify("/alehouse-delegation"),
    /Delegation is not open/,
    "Fresh inspection must not open an Owner in the no-roles session",
  );
  return saved;
});
// New RPC processes, same installation and saved settings. This time a configured
// session must return the same reports with the plugin order reversed.
const reversed = pluginDirs(plugins.toReversed());
await inspectInPi(reversed, async (notify) => {
  assert.deepEqual(await reports(notify), first);
  checkStatus(await notify("/alehouse-delegation --status"), "web_search (not registered)");
});
await inspectInPi(
  candidate,
  async (notify) => {
    assert.equal(await notify("/alehouse"), "host alehouse:");
    assert.equal(await notify("/alehouse host-only"), "host alehouse:host-only");
    assert.equal(await notify("/alehouse-delegation settings --json"), first.delegation);
    assert.equal(await notify("/alehouse-stats footer"), first.footer);
  },
  { hostCommand: "alehouse" },
);
await inspectInPi(
  candidate,
  async (notify) => {
    assert.equal(await notify("/alehouse-stats:1 footer"), "host alehouse-stats:footer");
    assert.match(await notify("/alehouse-stats:2 --help"), /^Usage: \/alehouse-stats:2 /u);
    assert.equal(await notify("/alehouse-stats:2 footer"), first.footer);
  },
  { hostCommand: "alehouse-stats" },
);

const themePath = join(productDir("joinery"), "themes/alehouse-base16-terminal.json");
// Pi's CLI installs this validator; the SDK loader alone accepts missing color tokens.
const { validateThemeJson } = await import(
  pathToFileURL(join(host, "dist/modes/interactive/theme/theme-schema.js"))
);
validateThemeJson(themePath, JSON.parse(readFileSync(themePath, "utf8")));
const themeLoader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager: SettingsManager.inMemory({ themes: [themePath] }),
});
await themeLoader.reload();
const { themes, diagnostics } = themeLoader.getThemes();
assert.deepEqual(diagnostics, []);
assert.equal(themes.length, 1);
const [theme] = themes;
assert.equal(theme.name, "alehouse-base16-terminal");
assert.equal(theme.sourcePath, themePath);
assert.equal(theme.fg("warning", "x"), "\x1b[38;5;3mx\x1b[39m");
assert.equal(theme.fg("dim", "x"), "\x1b[38;5;20mx\x1b[39m");
assert.equal(theme.fg("thinkingXhigh", "x"), "\x1b[38;5;16mx\x1b[39m");
assert.equal(theme.fg("thinkingMax", "x"), "\x1b[38;5;17mx\x1b[39m");
assert.equal(theme.bg("selectedBg", "x"), "\x1b[48;5;19mx\x1b[49m");

// A fresh startup now admits the configured YAML. Compare status with publication.
// This parent keeps only read active, so a child can get "reader"'s tools but
// not "scout"'s (bash, web_search): agent_spawn withholds "scout".
const settingsManager = SettingsManager.create(cwd, agentDir);
const resourceLoader = new DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager,
  noSkills: true,
});
await resourceLoader.reload();
assert.deepEqual(resourceLoader.getThemes(), { themes: [], diagnostics: [] });
const loaded = resourceLoader.getExtensions();
assert.deepEqual(loaded.errors, []);
assert.deepEqual(loaded.warnings, []);
assert.deepEqual(
  loaded.extensions.map(({ resolvedPath }) => resolvedPath).sort(),
  [...entries.values()].sort(),
);
const modelRuntime = await ModelRuntime.create({
  allowModelNetwork: false,
  refreshOnCreate: false,
  modelsPath: null,
  authPath: join(agentDir, "sdk-auth.json"),
});
let modelCalls = 0;
function rejectModelCall() {
  modelCalls++;
  throw new Error("Status must not call a model");
}
modelRuntime.registerProvider("products-preview", {
  api: "products-preview",
  apiKey: "synthetic-not-a-credential",
  baseUrl: "http://127.0.0.1:0/v1",
  models: [{ id: "physical" }],
  streamSimple: rejectModelCall,
});
const { session } = await createAgentSession({
  cwd,
  agentDir,
  settingsManager,
  resourceLoader,
  modelRuntime,
  sessionManager: SessionManager.inMemory(cwd),
  tools: ["read", "agent_*"],
});
const extensionErrors = [];
const notifications = [];
assert.equal(typeof session.agent.streamFunction, "function");
session.agent.streamFunction = rejectModelCall;
try {
  await session.bindExtensions({
    mode: "rpc",
    uiContext: { notify: (message, level) => notifications.push({ message, level }) },
    onError: (error) => extensionErrors.push(error),
  });
  assert.deepEqual(extensionErrors, []);
  const allTools = session.getAllTools();
  const pluginTools = allTools.filter(({ sourceInfo }) => sourceInfo?.source !== "builtin");
  const expected = [
    "agent_answer",
    "agent_kill",
    "agent_list",
    "agent_read",
    "agent_run",
    "agent_send",
    "agent_spawn",
    "agent_stop",
    "agent_wait",
  ].sort();
  assert.deepEqual(pluginTools.map(({ name }) => name).sort(), expected);
  assert(pluginTools.every(({ sourceInfo }) => sourceInfo.path === entries.get("steward")));
  assert.deepEqual(session.getActiveToolNames().sort(), ["read", ...expected].sort());
  const spawn = pluginTools.find(({ name }) => name === "agent_spawn");
  assert.deepEqual(spawn.parameters.properties.role.enum, ["reader"]);

  const command = session.extensionRunner.getCommand("alehouse-delegation");
  assert.equal(command?.sourceInfo.path, entries.get("steward"));
  async function status(suffix = "") {
    const before = notifications.length;
    const dispositions = [];
    await session.prompt(`/alehouse-delegation --status${suffix}`, {
      preflightResult: (result) => dispositions.push(result),
    });
    assert.deepEqual(dispositions, ["handled"]);
    assert.equal(notifications.length, before + 1);
    assert.equal(notifications[before].level, "info");
    return notifications[before].message;
  }
  const bash = allTools.some(({ name }) => name === "bash") ? "inactive" : "not registered";
  const publication = () =>
    JSON.stringify(session.getAllTools().map(({ name, parameters }) => ({ name, parameters })));
  const published = publication();
  const journal = session.sessionManager.getEntries();
  assert.deepEqual(session.messages, []);
  checkStatus(await status(), `bash (${bash}), web_search (not registered)`);
  const reader = await status(" reader");
  assert.match(reader, /^ {2}d1: "products-preview\/physical" · off → off$/mu);
  assert.match(reader, /^ {2}d2: "unconfigured\/model" · inherit → no unique model in registry$/mu);
  assert.deepEqual(session.getActiveToolNames().sort(), ["read", ...expected].sort());
  assert.equal(publication(), published);
  assert.deepEqual(session.sessionManager.getEntries(), journal);
  assert.deepEqual(session.messages, []);
  assert.equal(modelCalls, 0);
} finally {
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  session.dispose();
}
assert.deepEqual(extensionErrors, [], "No extension errors during shutdown");
console.log(
  "Installed libraries and Pi manifests passed; both plugin orders, command collisions and configured parent tool publication (no Run during inspection)",
);

const { checkDelegatedUsage } = await import("./delegated-usage-consumer.mjs");
const delegatedOrders = [];
for (const installed of [candidate, reversed]) {
  const settings = SettingsManager.inMemory(pluginSettings(installed), { projectTrusted: false });
  delegatedOrders.push(await checkDelegatedUsage({ cwd, agentDir, settingsManager: settings }));
  checkYamlUnchanged(agentDir);
}

const { checkStewardHostConsumer } = await import("./steward-host-consumer.mjs");
await checkStewardHostConsumer({ cwd, agentDir, yamlPath });

// Switch only package paths between fresh Pi processes. A working unrelated
// command distinguishes removal from a profile that failed to load at all.
const [replacement, previous] = process.argv.slice(2);
mkdirSync(keptDir);
writeFileSync(
  join(keptDir, "package.json"),
  JSON.stringify({ pi: { extensions: ["./index.mjs"] } }),
);
writeFileSync(
  keptEntry,
  `export default function fixture(pi) {
  pi.registerCommand("fixture-kept", {
    handler: async (_args, ctx) => ctx.ui.notify("still here", "info"),
  });
}`,
);
async function checkSwitch(kind, initial) {
  assert(isAbsolute(initial) && realpathSync(initial) !== import.meta.dirname);
  const switchDir = join(process.env.HOME, `${kind}-agent`);
  mkdirSync(switchDir);
  writeModels(switchDir);
  writeFileSync(join(switchDir, "alehouse.yaml"), yaml, { flag: "wx" });
  const loadedRoots = [];
  async function restart(installed) {
    const packages = new Map(installed).set("fixture", keptDir);
    return inspectInPi(
      packages,
      async (notify, commands) => {
        assert.equal(await notify("/fixture-kept"), "still here");
        const owner = (name) =>
          commands.find((command) => command.name === name)?.sourceInfo.baseDir;
        const steward = owner("alehouse-delegation");
        const lantern = owner("alehouse-stats");
        loadedRoots.push([steward, lantern]);
        if (steward) {
          const saved = await notify("/alehouse-delegation settings --json");
          assert.deepEqual(JSON.parse(saved), JSON.parse(first.delegation));
          const beforeSwitch = steward !== productDir("steward");
          if (beforeSwitch) {
            // Only CI pins a particular earlier build. Other pairs may have identical commands.
            const help = await notify("/alehouse-delegation --help");
            console.log(`Before ${kind}: ${help.split("\n")[0]}`);
          }
          if (!beforeSwitch || kind === "replacement") {
            checkStatus(
              await notify("/alehouse-delegation --status"),
              "web_search (not registered)",
            );
          }
        }
        if (lantern) {
          const footer = await notify("/alehouse-stats footer");
          checkUsageReport(footer);
          return footer;
        }
      },
      { dir: switchDir },
    );
  }
  await restart(pluginDirs(plugins, initial));
  const footer = await restart(candidate);
  assert.equal(await restart(pluginDirs(["lantern"])), footer);
  await restart(new Map());

  // Check the sequence independently of the package lists used to start Pi.
  const prior = join(initial, "node_modules/@pi-alehouse");
  assert.deepEqual(loadedRoots, [
    [join(prior, "steward"), join(prior, "lantern")],
    [productDir("steward"), productDir("lantern")],
    [undefined, productDir("lantern")],
    [undefined, undefined],
  ]);
  console.log(`Pi plugin ${kind} and removal passed`);
}

await checkSwitch("replacement", replacement);
if (previous) {
  assert.notEqual(realpathSync(previous), realpathSync(replacement));
  await checkSwitch("upgrade", previous);
}

const forward = [...entries.values()];
assert.deepEqual(delegatedOrders, [forward, forward.toReversed()], "Delegated plugin load orders");
// Keep the required marker last so an early process.exit(0) cannot pass the smoke check.
console.log(
  "Installed Steward + Lantern: released child Stats, one subagent charge and session Cost passed in both plugin orders",
);
