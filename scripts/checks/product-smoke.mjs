// Run only from check-products.mjs with the installed preview consumer.
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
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
const { formatCost } = await import("@pi-alehouse/joinery/format");
assert.equal(formatCost(1.005, { digits: 3, partial: true }), "≥$1.005");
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
const productDir = (name) => join(modules, "@pi-alehouse", name);
const readManifest = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
for (const product of ["hearth", "joinery"])
  assert.deepEqual(
    readManifest(productDir(product)).pi?.extensions,
    [],
    `${product} is not a plugin`,
  );
const plugins = ["steward", "lantern"];
const entries = new Map(
  plugins.map((name) => {
    const dir = productDir(name);
    const manifest = readManifest(dir);
    assert.equal(manifest.pi?.extensions?.length, 1, `Expected one manifest entry for ${name}`);
    const path = join(dir, manifest.pi.extensions[0]);
    assert(
      path.startsWith(join(dir, "lib") + "/") && realpathSync(path) === path,
      `Expected a physical prebuilt plugin entry for ${name}`,
    );
    return [name, path];
  }),
);
const host = join(modules, "@earendil-works/pi-coding-agent");
const cliPath = join(host, readManifest(host).bin.pi);
const model = "products-fixture/idle";
writeFileSync(
  join(agentDir, "models.json"),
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
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: unconfigured/model }`).join("\n")}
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
// Load order decides who owns the root. Pi's registration order is not menu order.
function checkRegistrations(commands, order, hostCommand, hostPath) {
  const expected = [];
  if (hostCommand) expected.push([hostCommand === "stats" ? "stats:1" : "alehouse", hostPath]);
  for (const product of order) {
    const names = product === "steward" ? ["alehouse-delegation"] : ["stats", "context", "cost"];
    if (product === order[0] && hostCommand !== "alehouse") names.push("alehouse");
    for (const name of names)
      expected.push([name === hostCommand ? `${name}:2` : name, entries.get(product)]);
  }
  assert.deepEqual(
    commands.map(({ name, sourceInfo }) => [name, sourceInfo.path]).sort(),
    expected.sort(),
    `Command names and owners in ${order.join(" then ")} order (host: ${hostCommand ?? "none"})`,
  );
  for (const { source, sourceInfo } of commands) {
    assert.equal(source, "extension");
    if (sourceInfo.path === hostPath) continue;
    assert.equal(sourceInfo.origin, "package");
    assert.equal(sourceInfo.scope, "user");
    const product = order.find((name) => entries.get(name) === sourceInfo.path);
    assert.equal(sourceInfo.baseDir, productDir(product));
  }
}

async function inspectInPi(order, inspect, hostCommand) {
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({
      packages: order.map(productDir),
      extensions: [
        "-builtin:mcp",
        "-builtin:llama.cpp",
        "-builtin:codemode",
        "-builtin:tool-search",
      ],
      defaultProjectTrust: "never",
      cacheWarming: "off",
    }),
  );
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
      NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "product-offline-guard.mjs"))}`,
    },
  });
  const events = [];
  rpc.onEvent((event) => events.push(event));
  let result;
  try {
    await rpc.start();
    const commands = await rpc.getCommands();
    checkRegistrations(commands, order, hostCommand, hostPath);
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
    result = await inspect(notify);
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
  assert.equal(readFileSync(yamlPath, "utf8"), yaml, "Inspection must leave YAML untouched");
  return result;
}

async function menuFor(notify, expected) {
  const menu = await notify("/alehouse");
  const [usage, ...rows] = menu.split("\n");
  assert.equal(usage, "Usage: /alehouse <subcommand> [arguments]");
  assert.deepEqual(
    rows.map((row) => /^ {2}(\S+) {2}\S/.exec(row)?.[1]),
    expected,
  );
  return menu;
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
  const menu = await menuFor(notify, ["context", "cost", "delegation", "stats"]);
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
  assert.equal(await notify("/alehouse delegation settings --json"), delegation);
  const footer = await notify("/stats footer");
  assert.match(footer, /^Lantern settings \|/u);
  assert.match(footer, /ui\.footer \(user-only\):/u);
  checkUsageReport(footer);
  assert.equal(await notify("/alehouse stats footer"), footer);
  return { menu, delegation, footer };
}

const first = await inspectInPi(plugins, async (notify) => {
  // No Owner is open here, so there is no session choice to make.
  assert.equal(
    await notify("/alehouse-delegation off"),
    "Delegation is not open in this session; run /alehouse-delegation settings for its settings.",
  );
  assert.deepEqual(JSON.parse(await notify("/alehouse-delegation settings --json")), {
    state: "no_roles",
    enabled: false,
    roles: [],
  });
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
  assert.match(
    await notify("/alehouse delegation"),
    /Delegation is not open/,
    "Fresh inspection must not open an Owner in the no-roles session",
  );
  return saved;
});
// New RPC processes, same installation and saved settings. This time a configured
// session must return the very same menu and reports, with Lantern owning the root.
assert.deepEqual(await inspectInPi(plugins.toReversed(), reports), first);
await inspectInPi(
  plugins,
  async (notify) => {
    assert.equal(await notify("/alehouse"), "host alehouse:");
    assert.equal(await notify("/alehouse stats footer"), "host alehouse:stats footer");
    assert.equal(await notify("/alehouse-delegation settings --json"), first.delegation);
    assert.equal(await notify("/stats footer"), first.footer);
  },
  "alehouse",
);
await inspectInPi(
  plugins,
  async (notify) => {
    const menu = await menuFor(notify, ["context", "cost", "delegation"]);
    assert.equal(
      await notify("/alehouse stats footer", "warning"),
      `Unknown or unavailable Alehouse subcommand.\n${menu}`,
    );
    assert.equal(await notify("/stats:1 footer"), "host stats:footer");
    assert.equal(await notify("/stats:2 footer"), first.footer);
    assert.equal(await notify("/alehouse delegation settings --json"), first.delegation);
  },
  "stats",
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

// A fresh startup now admits the configured YAML. Inspect publication only.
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
try {
  await session.bindExtensions({
    mode: "rpc",
    uiContext: { notify() {} },
    onError: (error) => extensionErrors.push(error),
  });
  assert.deepEqual(extensionErrors, []);
  const pluginTools = session
    .getAllTools()
    .filter(({ sourceInfo }) => sourceInfo?.source !== "builtin");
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
} finally {
  await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
  session.dispose();
}
assert.deepEqual(extensionErrors, [], "No extension errors during shutdown");
console.log(
  "Installed libraries and Pi manifests passed; both plugin orders, command collisions and configured parent tool publication (no Run in this check)",
);

const { checkStewardHostConsumer } = await import("./steward-host-consumer.mjs");
await checkStewardHostConsumer({ cwd, agentDir, yamlPath });
