import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repo = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const packageName = "@pi-alehouse/joinery";
const tuiName = "@earendil-works/pi-tui";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifestPath = (dir) => join(dir, "package.json");
const compilationTimeout = 120_000;

function run(command, args, cwd, env, timeout = 30_000) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout });
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(" ")}\n${result.error ?? ""}\n${result.stdout}${result.stderr}`,
  );
  return result.stdout;
}

function inside(directory, file) {
  const path = relative(directory, file);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

const checkedInternals = [
  "centered-dismiss",
  "centered-resize",
  "dock",
  "overlay-mount",
  "panel-chrome",
  "panel-close-control",
  "panel-close-hover",
  "panel-frame",
  "panel-text-selection",
  "selection-geometry",
  "shortcut-hint",
  "tui-renderer-identity",
].flatMap((name) => [`${name}.mjs`, `${name}.d.mts`]);

function inspectMembers(paths) {
  const expected = [
    "package/package.json",
    "package/README.md",
    "package/LICENSE",
    ...[
      "index",
      "controls",
      "dialog-guard",
      "dock-focus",
      "internal/centered-panel",
      "internal/panel-chrome-surface",
    ].flatMap((name) => [`package/lib/${name}.js`, `package/lib/${name}.d.ts`]),
    ...checkedInternals.map((name) => `package/lib/internal/${name}`),
  ];
  assert.deepEqual([...paths].sort(), expected.sort(), "exact tarball members");
}

function inspectManifest(manifest, tuiVersion) {
  assert.equal(manifest.name, packageName);
  assert.equal(manifest.type, "module");
  assert.equal(manifest.private, true, "validation is not release acceptance");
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
    assert.equal(Object.hasOwn(manifest, key), false, `unexpected manifest field ${key}`);
  assert.deepEqual(manifest.peerDependencies, { [tuiName]: tuiVersion });
  assert.deepEqual(manifest.peerDependenciesMeta, { [tuiName]: { optional: true } });
  assert.deepEqual(Object.keys(manifest.exports).sort(), [".", "./controls"]);
  for (const entry of Object.values(manifest.exports))
    assert.deepEqual(Object.keys(entry).sort(), ["import", "types"]);
  return manifest.exports;
}

function supplyHost(consumer, tuiVersion) {
  const modules = join(repo, "node_modules");
  const host = readJson(manifestPath(join(modules, tuiName)));
  assert.equal(host.version, tuiVersion, "use the repository's pinned development TUI");
  const nodeTypes = readJson(manifestPath(join(modules, "@types/node")));
  // Seed just the local host TUI and the compiler's Node declarations, not the
  // entire checkout dependency tree. All resolution stays within the consumer.
  const support = [
    tuiName,
    ...Object.keys(host.dependencies),
    "@types/node",
    ...Object.keys(nodeTypes.dependencies),
  ];
  for (const name of support) {
    cpSync(join(modules, name), join(consumer, "node_modules", name), {
      recursive: true,
      dereference: true,
    });
  }
}

test("the private Joinery tarball is a standalone typed ESM library for pinned Pi TUI", async (t) => {
  const temporary = mkdtempSync(join(tmpdir(), "alehouse-joinery-package-"));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const scratch = realpathSync(temporary);
  const stage = join(scratch, "stage");
  const consumer = join(scratch, "consumer");
  const home = join(scratch, "home");
  const userConfig = join(scratch, "user.npmrc");
  const globalConfig = join(scratch, "global.npmrc");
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
    npm_config_offline: "true",
  };
  mkdirSync(env.PI_CODING_AGENT_DIR, { recursive: true });
  mkdirSync(consumer);
  writeFileSync(userConfig, "");
  writeFileSync(globalConfig, "");
  writeFileSync(manifestPath(consumer), '{"private":true,"type":"module"}\n');

  run(
    process.execPath,
    ["scripts/stage-package.mjs", "joinery", stage],
    repo,
    env,
    compilationTimeout,
  );
  const npm = process.env.npm_execpath;
  const runNpm = (command, args) =>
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
      consumer,
      env,
    );
  const [{ filename }] = JSON.parse(
    runNpm("pack", ["--json", "--pack-destination", scratch, stage]),
  );
  assert.equal(basename(filename), filename);
  const tarball = join(scratch, filename);
  const paths = run("tar", ["-tzf", tarball], scratch, env).trimEnd().split("\n");
  inspectMembers(paths);

  runNpm("install", ["--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund", tarball]);
  const secondConsumer = join(consumer, "other");
  const secondInstall = join(secondConsumer, "node_modules", packageName);
  mkdirSync(secondInstall, { recursive: true });
  run("tar", ["-xzf", tarball, "--strip-components=1", "-C", secondInstall], scratch, env);
  // Only the tarball copies are available to the fixture; the compiler never
  // sees the staging directory or declarations generated in the checkout.
  rmSync(stage, { recursive: true });
  const installDir = join(consumer, "node_modules", packageName);
  const tuiVersion = readJson(manifestPath(repo)).devDependencies[tuiName];
  const exports = inspectManifest(readJson(manifestPath(installDir)), tuiVersion);
  for (const name of checkedInternals) {
    assert.deepEqual(
      readFileSync(join(installDir, "lib/internal", name)),
      readFileSync(join(repo, "packages/joinery/internal", name)),
      `packed internal ${name} matches source bytes`,
    );
  }
  supplyHost(consumer, tuiVersion);
  copyFileSync(
    new URL("../../support/joinery-consumer.mts", import.meta.url),
    join(consumer, "demo.mts"),
  );
  writeFileSync(
    join(secondConsumer, "entry.mts"),
    `export * from "${packageName}";\nexport { applyPanelAppearance, panelAppearance } from "${packageName}/controls";\n`,
  );

  const compiler = realpathSync(join(repo, "node_modules/typescript"));
  const strictOptions = [
    join(compiler, "bin/tsc"),
    "--strict",
    "--noUncheckedIndexedAccess",
    "--exactOptionalPropertyTypes",
    "--target",
    "ES2022",
    "--types",
    "node",
    "--noEmitOnError",
  ];
  const files = run(
    process.execPath,
    [...strictOptions, "--module", "NodeNext", "--listFiles", join(consumer, "demo.mts")],
    consumer,
    env,
    compilationTimeout,
  )
    .trimEnd()
    .split("\n")
    .map((file) => realpathSync(file));
  // NodeNext can fall back to an adjacent declaration if an explicit types target is broken.
  for (const [subpath, entry] of Object.entries(exports)) {
    assert(
      files.includes(join(installDir, entry.types)),
      `consumed installed types for ${subpath}`,
    );
  }
  assert(files.includes(join(secondInstall, exports["."].types)));
  for (const file of files) {
    assert(
      inside(consumer, file) || inside(join(compiler, "lib"), file),
      `non-consumer compiler input: ${file}`,
    );
  }
  run(process.execPath, ["demo.mjs"], consumer, env);

  const inferenceFixture = "infer-controls.mts";
  copyFileSync(
    new URL("../../support/joinery-declaration-consumer.mts", import.meta.url),
    join(consumer, inferenceFixture),
  );
  for (const [mode, moduleOptions] of [
    ["NodeNext", ["--module", "NodeNext"]],
    ["Bundler", ["--module", "ESNext", "--moduleResolution", "Bundler"]],
  ]) {
    await t.test(`${mode} emits portable declarations for inferred control results`, () => {
      const output = join(consumer, `declarations-${mode}`);
      run(
        process.execPath,
        [
          ...strictOptions,
          ...moduleOptions,
          "--declaration",
          "--emitDeclarationOnly",
          "--outDir",
          output,
          inferenceFixture,
        ],
        consumer,
        env,
        compilationTimeout,
      );
      const declaration = readFileSync(join(output, "infer-controls.d.mts"), "utf8");
      for (const type of [
        "PanelTextSelection",
        "PanelCloseControl",
        "ChromeLayout",
        "StackedOverlayOptions",
      ]) {
        assert.ok(
          declaration.includes(`import("${packageName}/controls").${type}`),
          `expected a public reference to ${type} in:\n${declaration}`,
        );
      }
    });
  }
});
