import assert from "node:assert/strict";
import { mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, posix } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { assertNoAmbientModules } from "../../../scripts/preview-workspace.mjs";
import { checkLanternInstall } from "../../support/lantern-install.mjs";
import {
  offlineNpm,
  packageEnvironment,
  packageScratch,
  run,
} from "../../support/package-fixture.mjs";
import { piVersion } from "../../support/pi-baseline.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const lanternName = "@pi-alehouse/lantern";
const joineryName = "@pi-alehouse/joinery";
const hostPeers = [
  "@earendil-works/pi-ai",
  "@earendil-works/pi-coding-agent",
  "@earendil-works/pi-tui",
];
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const yamlVersion = readJson(join(repo, "package.json")).dependencies.yaml;

test("the Lantern and Joinery tarballs provide inspection and an optional footer in offline Pi", (t) => {
  const scratch = packageScratch(t, "lantern");
  assertNoAmbientModules(dirname(scratch));
  const stage = join(scratch, "lantern");
  const joineryStage = join(scratch, "joinery");
  const modules = join(scratch, "node_modules");
  const env = {
    ...packageEnvironment(scratch),
    COREPACK_ENABLE_NETWORK: "0",
    npm_config_offline: "true",
  };
  mkdirSync(env.HOME);
  run(process.execPath, ["scripts/stage-package.mjs", "lantern", stage], repo, env);
  run(process.execPath, ["scripts/stage-package.mjs", "joinery", joineryStage], repo, env);

  // Keep npm's project prefix here even under an enclosing package.json.
  writeFileSync(join(scratch, "package.json"), '{"private":true}\n');
  const localNpm = offlineNpm(scratch, env);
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
        "compaction-evidence",
        "compaction-host-idle",
        "compaction-progress",
        "compaction-protocol",
        "context-rows",
        "context-stats",
        "context-view",
        "cost-view",
        "footer-bottom",
        "footer-layout",
        "footer-tray",
        "footer",
        "index",
        "monitor-dock",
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
        "ui-prompt-observer",
        "usage-attribution",
        "usage-figures",
      ].map((name) => `package/lib/src/shared/${name}.mjs`),
    ].sort(),
  );

  // Inspect literal imports in the installed package. No relative edge
  // escapes the tarball, and there is no import of integrated account,
  // policy or delegation code from the host or the checkout.
  const controls = `${joineryName}/controls`;
  const external = new Set([
    ...hostPeers,
    controls,
    `${joineryName}/format`,
    "node:util",
    "node:fs",
    "node:path",
    "yaml",
  ]);
  let importsControls = false;
  for (const path of paths.filter((path) => /\.[cm]?js$/u.test(path))) {
    const source = readFileSync(join(packageDir, path.slice("package/".length)), "utf8");
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      importsControls ||= fileName === controls;
      const target = fileName.startsWith(".") && posix.join(posix.dirname(path), fileName);
      assert(
        paths.includes(target) || external.has(fileName),
        `${path} imports ${fileName} outside the standalone Lantern closure`,
      );
    }
  }

  assert(importsControls, `installed Lantern must import ${controls}`);

  const manifest = readJson(join(packageDir, "package.json"));
  const joinery = readJson(join(joineryDir, "package.json"));
  assert.equal(manifest.name, lanternName);
  assert.deepEqual(manifest.dependencies, {
    [joineryName]: "0.1.0-preview.0",
    yaml: yamlVersion,
  });
  assert.equal(manifest.dependencies[joineryName], joinery.version);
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

  const host = packageScratch(t, "lantern-host");
  const peers = join(host, "node_modules");
  mkdirSync(join(peers, "@earendil-works"), { recursive: true });
  for (const name of hostPeers)
    symlinkSync(realpathSync(join(repo, "node_modules", name)), join(peers, name));
  checkLanternInstall(scratch, host, env);
});
