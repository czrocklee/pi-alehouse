import assert from "node:assert/strict";
import { copyFileSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { moduleEdges } from "../../scripts/checks/package-imports.mjs";
import { assertHostPeers } from "./host-dependencies.mjs";
import { checkLibraryPackage, inside, repo, run } from "./package-fixture.mjs";

const packageName = "@pi-alehouse/hearth";

function checkPackage(consumer) {
  const manifest = checkLibraryPackage(consumer, "hearth");
  assertHostPeers("hearth", manifest);
  const root = "./lib/packages/hearth";
  assert.deepEqual(manifest.exports, {
    ".": { types: `${root}/index.d.ts`, import: `${root}/index.js` },
    "./core": { types: `${root}/core/index.d.ts`, import: `${root}/core/index.js` },
  });
  return join(consumer, "node_modules", packageName, root, "core");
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
