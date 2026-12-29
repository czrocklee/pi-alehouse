import assert from "node:assert/strict";
import { copyFileSync, cpSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { assertHostPeers, stageHostDependencies } from "./host-dependencies.mjs";
import { checkLibraryPackage, inside, repo, run } from "./package-fixture.mjs";

const packageName = "@pi-alehouse/joinery";
const tui = "@earendil-works/pi-tui";
const { devDependencies } = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

function runJoineryConsumer({ consumer, env, timeout }, script) {
  return run(
    process.execPath,
    ["--no-global-search-paths", "--import", "./product-offline-guard.mjs", script],
    consumer,
    env,
    timeout,
  );
}

export function compileJoineryConsumer({ consumer, env, timeout }, ...args) {
  const compiler = realpathSync(join(repo, "node_modules/typescript"));
  const files = run(
    process.execPath,
    [
      "--no-global-search-paths",
      join(compiler, "bin/tsc"),
      "--strict",
      "--noUncheckedIndexedAccess",
      "--exactOptionalPropertyTypes",
      "--target",
      "ES2022",
      "--types",
      "node",
      "--noEmitOnError",
      "--listFiles",
      ...args,
    ],
    consumer,
    env,
    timeout,
  )
    .trimEnd()
    .split("\n")
    .map((file) => realpathSync(resolve(consumer, file)));
  for (const file of files)
    assert(
      inside(consumer, file) || dirname(file) === join(compiler, "lib"),
      `non-consumer compiler input: ${file}`,
    );
  return files;
}

export function prepareJoineryConsumer(consumer, env, timeout) {
  const manifest = checkLibraryPackage(consumer, "joinery");
  assertHostPeers("joinery", manifest);
  assert.deepEqual(manifest.exports, {
    ".": { types: "./lib/index.d.ts", import: "./lib/index.js" },
    "./controls": { types: "./lib/controls.d.ts", import: "./lib/controls.js" },
    "./format": { types: "./lib/format.d.ts", import: "./lib/format.js" },
  });
  const installDir = join(consumer, "node_modules", packageName);
  const fixture = { consumer, env, timeout, installDir, entries: manifest.exports };
  const format = "joinery-format-consumer.mjs";
  for (const file of [format, "product-offline-guard.mjs"])
    copyFileSync(join(repo, "scripts/checks", file), join(consumer, file));

  // Runtime-only dependencies need not appear in the emitted declaration.
  const formatOutput = runJoineryConsumer(fixture, format);
  assert.match(
    formatOutput,
    /^Standalone Joinery \/format without Pi passed$/m,
    "Incomplete Joinery /format check",
  );
  const copied = stageHostDependencies(consumer, { "@types/node": devDependencies["@types/node"] });
  const formatFiles = compileJoineryConsumer(
    fixture,
    "--module",
    "NodeNext",
    "--allowJs",
    "--checkJs",
    "--noEmit",
    format,
  );
  assert(formatFiles.includes(join(installDir, manifest.exports["./format"].types)));
  stageHostDependencies(consumer, { [tui]: devDependencies[tui] }, copied);
  return { ...fixture, formatOutput };
}

export function checkJoineryPanels(fixture, ...demoArgs) {
  const { consumer, installDir, entries } = fixture;
  // Two independent module instances must cooperate on the same Pi renderer.
  const secondConsumer = join(consumer, "other");
  const secondInstall = join(secondConsumer, "node_modules", packageName);
  cpSync(installDir, secondInstall, { recursive: true, force: false, errorOnExist: true });
  writeFileSync(
    join(secondConsumer, "entry.mts"),
    `export * from "${packageName}";\nexport { applyPanelAppearance, panelAppearance } from "${packageName}/controls";\n`,
  );
  copyFileSync(join(import.meta.dirname, "joinery-consumer.mts"), join(consumer, "demo.mts"));
  const files = compileJoineryConsumer(fixture, "--module", "NodeNext", "demo.mts", ...demoArgs);
  // NodeNext can fall back to an adjacent declaration if an explicit types target is broken.
  for (const [subpath, entry] of Object.entries(entries))
    assert(
      files.includes(join(installDir, entry.types)),
      `consumed installed types for ${subpath}`,
    );
  for (const subpath of [".", "./controls"])
    assert(files.includes(join(secondInstall, entries[subpath].types)));

  const output = runJoineryConsumer(fixture, "demo.mjs");
  assert.match(output, /^Installed Joinery:/m, "Joinery fixture did not finish");
  return output;
}
