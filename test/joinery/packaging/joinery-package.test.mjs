import assert from "node:assert/strict";
import {
  copyFileSync,
  cpSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  inside,
  packageConsumer,
  packageEnvironment,
  packageScratch,
  run,
} from "../../support/package-fixture.mjs";

const repo = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const packageName = "@pi-alehouse/joinery";
const tuiName = "@earendil-works/pi-tui";
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifestPath = (dir) => join(dir, "package.json");
const compilationTimeout = 120_000;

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
    "package/themes/alehouse-base16-terminal.json",
    ...[
      "index",
      "controls",
      "dialog-guard",
      "dock-focus",
      "format",
      "internal/centered-panel",
      "internal/click-targets",
      "internal/panel-chrome-surface",
      "internal/panel-parts",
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
  assert.deepEqual(Object.keys(manifest.exports).sort(), [".", "./controls", "./format"]);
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
  const scratch = packageScratch(t, "joinery");
  const stage = join(scratch, "stage");
  const env = { ...packageEnvironment(scratch), npm_config_offline: "true" };
  mkdirSync(env.PI_CODING_AGENT_DIR, { recursive: true });
  const { consumer, pack, install } = packageConsumer(scratch, env);

  run(
    process.execPath,
    ["scripts/stage-package.mjs", "joinery", stage],
    repo,
    env,
    compilationTimeout,
  );
  const tarball = pack(stage);
  const paths = run("tar", ["-tzf", tarball], scratch, env).trimEnd().split("\n");
  inspectMembers(paths);

  install("--omit=dev", "--legacy-peer-deps", "--no-audit", "--no-fund", tarball);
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
  assert.deepEqual(
    readFileSync(join(installDir, "themes/alehouse-base16-terminal.json")),
    readFileSync(join(repo, "packages/joinery/themes/alehouse-base16-terminal.json")),
    "the optional Pi theme matches the reviewed JSON",
  );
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
    await t.test(`${mode} accepts existing themes and emits portable control types`, () => {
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
