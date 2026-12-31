import assert from "node:assert/strict";
import { appendFileSync, copyFileSync, cpSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  checkJoineryPanels,
  compileJoineryConsumer,
  prepareJoineryConsumer,
} from "../../support/joinery-install.mjs";
import { packLibrary, repo } from "../../support/package-fixture.mjs";

const packageName = "@pi-alehouse/joinery";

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
      "internal/pi-keyboard",
    ].flatMap((name) => [`package/lib/${name}.js`, `package/lib/${name}.d.ts`]),
    ...checkedInternals.map((name) => `package/lib/internal/${name}`),
  ];
  assert.deepEqual([...paths].sort(), expected.sort(), "exact tarball members");
}

test("the private Joinery tarball is a standalone typed ESM library for pinned Pi TUI", async (t) => {
  const { consumer, env, timeout, members } = packLibrary(t, "joinery");
  inspectMembers(members);
  const installDir = join(consumer, "node_modules", packageName);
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

  await t.test("the standalone /format check rejects a runtime-only Pi TUI import", () => {
    const broken = join(dirname(consumer), "broken-format");
    cpSync(consumer, broken, { recursive: true });
    const file = join(broken, "node_modules", packageName, "lib/format.js");
    appendFileSync(file, '\nimport "@earendil-works/pi-tui";\n');
    assert.throws(
      () => prepareJoineryConsumer(broken, env, timeout),
      /ERR_MODULE_NOT_FOUND[^\n]*@earendil-works\/pi-tui[^\n]*joinery\/lib\/format\.js/,
    );
  });

  const fixture = prepareJoineryConsumer(consumer, env, timeout);
  const inferenceFixture = "infer-controls.mts";
  copyFileSync(
    new URL("../../support/joinery-declaration-consumer.mts", import.meta.url),
    join(consumer, inferenceFixture),
  );
  await t.test("NodeNext accepts existing themes and emits portable control types", () => {
    checkJoineryPanels(fixture, "--declaration", inferenceFixture);
    assertPortableControls(consumer);
  });
  await t.test("Bundler accepts existing themes and emits portable control types", () => {
    const output = join(consumer, "declarations-Bundler");
    compileJoineryConsumer(
      fixture,
      "--module",
      "ESNext",
      "--moduleResolution",
      "Bundler",
      "--declaration",
      "--emitDeclarationOnly",
      "--outDir",
      output,
      inferenceFixture,
    );
    assertPortableControls(output);
  });
});

function assertPortableControls(output) {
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
}
