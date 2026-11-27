#!/usr/bin/env bash
# Inspect a full Home Manager generation; never build or activate it.
set -euo pipefail
usage() {
  printf '%s\n' "Usage: $0 HM_GENERATION [HOST_PI_EXECUTABLE]" \
    'Requires an already-built Nix Home Manager generation with programs.alehouse.enable = true,' \
    'programs.alehouse.ordinaryPi.enable = true, and declarative programs.alehouse.permissions and programs.alehouse.presets.' \
    'Uses a compatible host Pi npm executable (pi on PATH if omitted). No user config fallback, activation, or model calls.'
}
if [[ $# -eq 1 && "$1" == --help ]]; then
  usage
  exit 0
fi
if [[ $# -lt 1 || $# -gt 2 ]]; then
  usage >&2
  exit 2
fi
scripts="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
pi_executable="${2:-$(command -v pi || true)}"
node --input-type=module - "$scripts" "$1" "$pi_executable" <<'JS'
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, readdirSync, copyFileSync, writeFileSync, symlinkSync, rmSync, existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
const [scripts, generationArg, hostArgument] = process.argv.slice(2);
const generation = realpathSync(generationArg);
assert(generation.startsWith("/nix/store/"), "Expected an already-built Nix Home Manager generation");
const resources = join(generation, "home-files/.pi/agent");
function requireStoreFile(path, requirement) {
  let target;
  try {
    target = realpathSync(path);
  } catch (error) {
    if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
  }
  assert(target?.startsWith("/nix/store/") && statSync(target).isFile(),
    `Full generation check requires ${requirement}: expected a store file at ${path}`);
  return target;
}
const ordinaryPi = "programs.alehouse.ordinaryPi.enable = true";
const selectorPath = requireStoreFile(join(resources, "managed-permissions.json"), ordinaryPi);
const presets = requireStoreFile(join(resources, "alehouse-presets.json"), "declarative programs.alehouse.presets");
const permissions = requireStoreFile(join(resources, "extensions/pi-permission-system/config.json"), "declarative programs.alehouse.permissions");
const activate = readFileSync(requireStoreFile(join(generation, "activate"), "a Home Manager activation script"), "utf8");
// Match the activation command emitted by hm-module.nix, not unrelated bootstrap paths.
const store = String.raw`/nix/store/[0-9abcdfghijklmnpqrsvwxyz]{32}-[^\s/"']+`;
const migrationCommand = new RegExp(
  String.raw`^[ \t]*run[ \t]+${store}/bin/node[ \t]+(${store}/migrate-settings\.mjs)[ \t]+"\$settings"[ \t]+(${store}/bootstrap\.ts)[ \t]*$`,
  "gm",
);
const migrations = [...activate.matchAll(migrationCommand)];
assert.equal(migrations.length, 1, `Full generation check requires ${ordinaryPi} with one Alehouse settings migration in activation text`);
const [, migrationPath, bootstrapPath] = migrations[0];
assert.equal(dirname(migrationPath), dirname(bootstrapPath), "Activation must migrate settings with the sibling bootstrap source");
const bootstrap = requireStoreFile(bootstrapPath, ordinaryPi);
assert.equal(requireStoreFile(migrationPath, ordinaryPi), join(dirname(bootstrap), "migrate-settings.mjs"),
  "Activation and the regression probe must use the same migration script");
const launcher = realpathSync(join(generation, "home-path/bin/pi-alehouse"));
assert(launcher.startsWith("/nix/store/"), "Launcher must be store-owned");
assert.equal(realpathSync(join(generation, "home-path/bin/alehouse")), launcher, "alehouse must be the same launcher");
const root = join(dirname(dirname(launcher)), "lib/node_modules/pi-alehouse");
const generated = join(root, "generated");
const manifest = JSON.parse(readFileSync(join(root, "package.json")));
assert.equal(manifest.name, "pi-alehouse");
assert.deepEqual(manifest.pi.extensions, [], "Ordinary Pi must not autoload delegation");
const selector = JSON.parse(readFileSync(selectorPath));
assert.equal(selector.version, 1);
assert.equal(selector.entryPoint, join(generated, "authority/index.ts"));
assert(readFileSync(bootstrap, "utf8").startsWith("// pi-managed-permissions-bootstrap v1\n"));
assert.notEqual(dirname(bootstrap), dirname(selector.entryPoint));
const { verifyRuntime, verifyAgentResources } = await import(pathToFileURL(join(root, "bin/runtime-support.mjs")));
verifyRuntime(root);
verifyAgentResources(resources, root);
for (const name of ["editor", "researcher", "Explore", "Plan", "general-purpose"]) {
  assert.equal(
    realpathSync(join(resources, "agents", `${name}.md`)),
    join(generated, "agents", `${name}.md`),
  );
}
const policyExtensions = ["status-footer", "approval-mode", "stats", "terminal-title-status", "ui-prompt-queue", "static-safety-guard", "policy-grep"];
for (const name of policyExtensions) {
  // Shims, not symlinks: Pi resolves an entry's relative imports from its ~/.pi path.
  assert.equal(
    readFileSync(requireStoreFile(join(resources, "extensions", `${name}.ts`), ordinaryPi), "utf8"),
    `export { default } from "${join(generated, "extensions", `${name}.ts`)}";\n`,
  );
}
assert(!existsSync(join(resources, "extensions/luna-auto-approval.ts")), "The retired Luna judge must not be installed");
// Use the product's parser, not a second schema implementation in Nix tests.
assert(hostArgument, "Pi not found on PATH; pass HOST_PI_EXECUTABLE explicitly");
const piExecutable = resolve(hostArgument);
let piRoot = dirname(realpathSync(piExecutable));
while (!existsSync(join(piRoot, "package.json"))) {
  assert.notEqual(dirname(piRoot), piRoot, "Host Pi must resolve inside its npm package");
  piRoot = dirname(piRoot);
}
assert.equal(JSON.parse(readFileSync(join(piRoot, "package.json"))).name, "@earendil-works/pi-coding-agent");
const require = createRequire(join(piRoot, "package.json"));
const { createJiti } = require("jiti");
const jiti = createJiti(import.meta.url, { fsCache: false });
const { PresetRouter } = await jiti.import(join(root, "src/orchestration/routing.ts"));
new PresetRouter(presets);
const { loadUnifiedConfig } = await jiti.import(join(generated, "authority/vendor/src/config/config-loader.ts"));
const { issues } = loadUnifiedConfig(permissions);
assert(issues.length === 0, `Invalid installed permission config: ${issues.join("\n")}`);
// No private host SDK/TypeBox copies may ship in the production dependency tree.
function inspect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    assert(!/\/node_modules\/(?:@earendil-works\/pi-(?:ai|agent-core|coding-agent|tui)|typebox)$/.test(path), `Bundled host runtime: ${path}`);
    if (entry.isDirectory()) inspect(path);
  }
}
inspect(join(root, "node_modules"));
{
  // Load the installed entries from their generation paths, as ordinary Pi does.
  const scratch = mkdtempSync(join(tmpdir(), "pi-extension-load-check-"));
  try {
    // Pi 1.6.1 requires a selected model even for get_state. Supply a local
    // descriptor, not a real provider or inherited auth. No prompt is sent.
    const agent = join(scratch, "agent");
    const provider = "alehouse-fixture", model = "controlled";
    mkdirSync(agent, { mode: 0o700 });
    writeFileSync(join(agent, "models.json"), JSON.stringify({ providers: {
      [provider]: {
        api: "openai-completions", baseUrl: "http://127.0.0.1:0/v1", apiKey: "fixture-not-a-credential",
        models: [{ id: model }],
      },
    } }), { mode: 0o600, flag: "wx" });
    const request = { type: "get_state", id: "load-check" };
    const { stdout, stderr, error, status, signal } = spawnSync(piExecutable, ["--no-extensions", ...policyExtensions.flatMap((name) => ["-e", join(resources, "extensions", `${name}.ts`)]), "--mode", "rpc", "--no-session", "--model", `${provider}/${model}`], {
      // EOF starts normal shutdown. At the deadline, SIGTERM would only ask Pi to dispose again.
      cwd: scratch, encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL", input: `${JSON.stringify(request)}\n`,
      env: { PATH: process.env.PATH, HOME: scratch, XDG_CONFIG_HOME: join(scratch, ".config"),
        PI_CODING_AGENT_DIR: agent, PI_OFFLINE: "1", PI_TELEMETRY: "0", JITI_FS_CACHE: "0" } });
    assert(!/Failed to load extension/.test(`${stdout ?? ""}\n${stderr ?? ""}`),
      `Ordinary Pi could not load policy extensions:\n${stderr || stdout}`);
    assert(!error && status === 0 && signal === null,
      `Ordinary Pi RPC probe did not exit cleanly: ${error ?? signal ?? `exit ${status}`}\n${stderr ?? ""}`);
    let answered = false;
    for (const [index, line] of (stdout ?? "").split(/\r?\n/).entries()) {
      if (!line.trim()) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch (cause) {
        throw new Error(`Ordinary Pi produced invalid RPC JSONL at stdout line ${index + 1}`, { cause });
      }
      assert(message?.type !== "extension_error",
        `Ordinary Pi could not load policy extensions:\n${line}`);
      if (message?.type === "response" && message.id === request.id && message.command === request.type) {
        assert(message.success === true, `Ordinary Pi ${request.type} failed: ${message.error ?? "expected success: true"}`);
        assert(message.data?.model?.provider === provider && message.data.model.id === model,
          `Ordinary Pi ${request.type} did not report the synthetic model ${provider}/${model}`);
        answered = true;
      }
    }
    assert(answered, `Ordinary Pi did not answer after loading policy extensions:\n${stderr ?? ""}`);
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
const scratch = mkdtempSync(join(tmpdir(), "pi-deployment-check-"));
try {
  const agent = join(scratch, "agent");
  mkdirSync(join(agent, "agents"), { recursive: true });
  mkdirSync(join(agent, "extensions/pi-permission-system"), { recursive: true });
  for (const name of ["editor", "researcher", "Explore", "Plan", "general-purpose"]) copyFileSync(join(resources, "agents", `${name}.md`), join(agent, "agents", `${name}.md`));
  copyFileSync(presets, join(agent, "alehouse-presets.json"));
  copyFileSync(permissions, join(agent, "extensions/pi-permission-system/config.json"));
  const record = join(scratch, "launch.json"), host = join(scratch, "record-host.mjs");
  writeFileSync(host, `#!${process.execPath}\nimport { writeFileSync } from "node:fs"; writeFileSync(process.env.RECORD, JSON.stringify({ argv: process.argv.slice(2), permission: process.env.PI_ALEHOUSE_PERMISSION_ROOT, policy: process.env.PI_ALEHOUSE_POLICY_ROOT, jev: process.env.PI_JEV_APPROVAL_MODE }));\n`, { mode: 0o700 });
  // Even a regressed override lookup must never find the real credentialed CLI.
  symlinkSync(host, join(scratch, "pi"));
  const probe = spawnSync(launcher, ["--mode", "rpc", "--no-session"], { encoding: "utf8", timeout: 30_000,
    env: { PATH: scratch, HOME: scratch, PI_CODING_AGENT_DIR: agent, PI_ALEHOUSE_PI: host, RECORD: record, PI_TELEMETRY: "0" } });
  assert.equal(probe.status, 0, probe.stderr || String(probe.error));
  const launch = JSON.parse(readFileSync(record));
  assert.deepEqual(launch, { argv: ["--no-extensions", "-e", join(root, "src/composition.ts"), "--mode", "rpc", "--no-session"], permission: join(generated, "authority"), policy: join(generated, "extensions"), jev: "enforce-subagents" });
  console.log("PASS: generation selector/bootstrap, exact runtime workers/UI, installed preset schema, host-only SDK, and store launcher composition (recording host; no models)");
} finally { rmSync(scratch, { recursive: true, force: true }); }
const check = spawnSync(process.execPath, [join(scripts, "check-pi-permission-bootstrap.mjs"), piExecutable, resources, bootstrap, join(root, "node_modules/@gotgenes/pi-permission-system")], {
  stdio: "inherit", timeout: 180_000, killSignal: "SIGKILL",
  env: { PATH: process.env.PATH, PI_OFFLINE: "1", PI_TELEMETRY: "0", JITI_FS_CACHE: "0" },
});
assert.equal(check.status, 0, `Bootstrap regression check failed: ${check.error ?? check.signal ?? check.status}`);
console.log(`PASS: Nix deployment checks for ${generation}; no activation or model calls`);
JS
