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
writeFileSync(
  join(agentDir, "settings.json"),
  JSON.stringify({
    packages: plugins.map(productDir),
    extensions: ["-builtin:mcp", "-builtin:llama.cpp", "-builtin:codemode", "-builtin:tool-search"],
    defaultProjectTrust: "never",
    cacheWarming: "off",
  }),
  { flag: "wx" },
);

const yamlPath = join(agentDir, "alehouse.yaml");
const yaml = `version: 1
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
const rpc = new RpcClient({
  cliPath,
  cwd,
  model,
  args: ["--offline", "--no-session", "--no-skills", "--no-mcp", "--no-approve"],
  env: {
    NODE_OPTIONS: `--import=${pathToFileURL(join(import.meta.dirname, "product-offline-guard.mjs"))}`,
  },
});
const events = [];
rpc.onEvent((event) => events.push(event));
try {
  await rpc.start();
  const commands = await rpc.getCommands();
  const commandOwners = {
    alehouse: plugins,
    "alehouse-delegation": ["steward"],
    context: ["lantern"],
    cost: ["lantern"],
    stats: ["lantern"],
  };
  assert.deepEqual(commands.map(({ name }) => name).sort(), Object.keys(commandOwners).sort());
  for (const { name, source, sourceInfo } of commands) {
    assert.equal(source, "extension");
    assert.equal(sourceInfo.origin, "package");
    assert.equal(sourceInfo.scope, "user");
    assert(
      commandOwners[name].some(
        (product) =>
          sourceInfo.path === entries.get(product) && sourceInfo.baseDir === productDir(product),
      ),
      `/${name} must come from an installed package manifest`,
    );
  }
  const before = await rpc.getState();
  assert.equal(`${before.model?.provider}/${before.model?.id}`, model);
  const sessionEntries = await rpc.getEntries();
  assert(!sessionEntries.entries.some(({ customType }) => customType?.startsWith("pi-alehouse:")));

  async function notify(command) {
    const start = events.length;
    // RPC prompt will fall through to the model on an unrecognized command.
    // Only send discovered commands; the process also has a network tripwire.
    const invocation = command.slice(1).split(" ")[0];
    assert(
      commands.some(({ name }) => name === invocation),
      command,
    );
    assert.equal(await rpc.prompt(command), "handled", command);
    const requests = events.slice(start).filter(({ type }) => type === "extension_ui_request");
    assert.equal(requests.length, 1, command);
    assert.equal(requests[0].method, "notify");
    return requests[0].message;
  }
  const menu = await notify("/alehouse");
  assert.deepEqual(
    [...menu.matchAll(/^ {2}(\S+) {2}\S/gm)].map(([, name]) => name),
    ["context", "cost", "delegation", "stats"],
  );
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
  const roles = ["reader", "scout"];
  const off = yaml.replace("enabled: true", "enabled: false");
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
  const footerReport = await notify("/stats footer");
  assert.match(footerReport, /^Lantern settings \|/u);
  assert.match(footerReport, /ui\.footer \(user-only\):/u);
  assert.equal(readFileSync(yamlPath, "utf8"), off);
  const invalid = yaml.replace("defaultPreset: team", "defaultPreset: missing");
  writeFileSync(yamlPath, invalid);
  assert.deepEqual(JSON.parse(await notify("/alehouse-delegation settings --json")), {
    state: "invalid_settings",
  });
  assert.equal(readFileSync(yamlPath, "utf8"), invalid);
  writeFileSync(yamlPath, yaml);
  // The slots deliberately name a provider Pi does not have. This is a
  // local settings projection, not a model availability or authority check.
  const configured = { state: "configured", enabled: true, roles, preset: "team" };
  assert.deepEqual(JSON.parse(await notify("/alehouse-delegation settings --json")), configured);
  assert.deepEqual(JSON.parse(await notify("/alehouse delegation settings --json")), configured);
  assert.deepEqual(await rpc.getEntries(), sessionEntries, "Status does not append history");
  assert.deepEqual(await rpc.getState(), before, "Status does not change the live Pi session");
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
assert.equal(readFileSync(yamlPath, "utf8"), yaml, "Status must leave YAML untouched");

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
try {
  await session.bindExtensions({
    mode: "rpc",
    uiContext: { notify() {} },
    onError: (error) => assert.fail(JSON.stringify(error)),
  });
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
console.log(
  "Installed libraries and Pi manifests passed; saved delegation status and configured parent tool publication (no Run in this check)",
);

const { checkStewardHostConsumer } = await import("./steward-host-consumer.mjs");
await checkStewardHostConsumer({ cwd, agentDir, yamlPath });
