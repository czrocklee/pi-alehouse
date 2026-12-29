import assert from "node:assert/strict";
import { copyFileSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { moduleEdges } from "../../scripts/checks/package-imports.mjs";
import { inside, run } from "./package-fixture.mjs";
import { piVersion } from "./pi-baseline.mjs";

const repo = join(import.meta.dirname, "../..");
const packageName = "@pi-alehouse/hearth";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const hostPeers = {
  "@earendil-works/pi-ai": piVersion,
  "@earendil-works/pi-coding-agent": piVersion,
  typebox: readJson(join(repo, "package.json")).devDependencies.typebox,
};

export function assertHearthPeers(manifest) {
  assert.deepEqual(manifest.peerDependencies, hostPeers, "Hearth host peers");
  assert.deepEqual(
    manifest.peerDependenciesMeta,
    Object.fromEntries(Object.keys(hostPeers).map((name) => [name, { optional: true }])),
    "Hearth host peers must be optional for /core",
  );
}

function checkPackage(consumer) {
  const modules = join(consumer, "node_modules");
  const installDir = join(modules, packageName);
  assert.equal(
    realpathSync(installDir),
    installDir,
    "installed from the tarball, not a source link",
  );
  const { packages } = readJson(join(consumer, "package-lock.json"));
  assert.deepEqual(Object.keys(packages).sort(), ["", `node_modules/${packageName}`]);
  assert.deepEqual(
    readdirSync(modules).filter((entry) => !entry.startsWith(".")),
    ["@pi-alehouse"],
  );
  assert.deepEqual(readdirSync(join(modules, "@pi-alehouse")), ["hearth"]);
  for (const item of readdirSync(installDir, { recursive: true, withFileTypes: true }))
    assert.notEqual(item.name, "node_modules", `Nested dependencies in ${item.parentPath}`);

  const manifest = readJson(join(installDir, "package.json"));
  assert.equal(manifest.name, packageName);
  assert.equal(manifest.version, "0.1.0-preview.0");
  assert.equal(manifest.type, "module");
  assert.equal(manifest.private, true);
  assert.deepEqual(manifest.pi, { extensions: [] });
  for (const key of [
    "bin",
    "scripts",
    "dependencies",
    "devDependencies",
    "optionalDependencies",
    "bundleDependencies",
    "bundledDependencies",
  ])
    assert(!Object.hasOwn(manifest, key), `unexpected manifest field: ${key}`);
  assertHearthPeers(manifest);
  const root = "./lib/packages/hearth";
  assert.deepEqual(manifest.exports, {
    ".": { types: `${root}/index.d.ts`, import: `${root}/index.js` },
    "./core": { types: `${root}/core/index.d.ts`, import: `${root}/core/index.js` },
  });
  return join(installDir, root, "core");
}

// Runtime hooks only observe paths taken by the demo. Check lazy imports too.
export function checkCoreImports(core) {
  const modules = new Set();
  for (const entry of readdirSync(core, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const file = join(entry.parentPath, entry.name);
    assert(entry.isFile() && /\.(?:m?js|d\.m?ts)$/u.test(file), `Unexpected core file: ${file}`);
    modules.add(file);
  }
  assert(modules.size > 0, `No Hearth core modules in ${core}`);
  for (const file of modules) moduleEdges(file, readFileSync(file), modules, core + sep);
}

export function checkHearthInstall(consumer, env, timeout) {
  const core = checkPackage(consumer);
  checkCoreImports(core);
  const demo = join(consumer, "demo.mts");
  copyFileSync(join(import.meta.dirname, "hearth-consumer.mts"), demo);
  writeFileSync(
    join(consumer, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        noUncheckedSideEffectImports: true,
        noEmitOnError: true,
        types: [],
      },
      files: ["demo.mts"],
    }),
  );
  const compiler = realpathSync(join(repo, "node_modules/typescript"));
  const inputs = run(
    process.execPath,
    ["--no-global-search-paths", join(compiler, "bin/tsc"), "--listFiles"],
    consumer,
    env,
    timeout,
  )
    .trimEnd()
    .split("\n")
    .map((input) => realpathSync(input));
  assert(inputs.includes(join(core, "index.d.ts")), "consumed the installed core declaration");
  for (const input of inputs)
    assert(
      input === demo ||
        (inside(core, input) && /\.d\.m?ts$/u.test(input)) ||
        dirname(input) === join(compiler, "lib"),
      `Unexpected Hearth core compiler input: ${input}`,
    );

  for (const file of ["hearth-core-consumer.mjs", "product-offline-guard.mjs"])
    copyFileSync(join(repo, "scripts/checks", file), join(consumer, file));
  const output = run(
    process.execPath,
    ["--no-global-search-paths", "hearth-core-consumer.mjs"],
    consumer,
    env,
    timeout,
  );
  assert.match(output, /^Installed Hearth core without Pi:/m, "Hearth fixture did not finish");
  return output;
}
