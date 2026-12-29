import assert from "node:assert/strict";
import { mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { assertNoAmbientModules } from "../../../scripts/preview-workspace.mjs";
import { checkCoreImports, checkHearthInstall } from "../../support/hearth-install.mjs";
import {
  inside,
  packageConsumer,
  packageEnvironment,
  packageScratch,
  run,
} from "../../support/package-fixture.mjs";

const repo = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const entryStems = ["packages/hearth/index", "packages/hearth/core/index"];

function inspectMembers(paths) {
  const metadata = [
    "package/package.json",
    "package/README.md",
    "package/LICENSE",
    "package/THIRD_PARTY_NOTICES.md",
  ];
  const members = new Set(paths);
  assert.equal(members.size, paths.length, "no duplicate tarball members");
  const entries = entryStems.flatMap((entry) => [
    `package/lib/${entry}.js`,
    `package/lib/${entry}.d.ts`,
  ]);
  for (const path of [...metadata, ...entries])
    assert(members.has(path), `missing artifact member: ${path}`);
  for (const path of members) {
    if (metadata.includes(path)) continue;
    assert.match(path, /^package\/lib\/(?:[\w-]+\/)*[\w-]+\.(?:js|d\.ts|mjs|d\.mts)$/u);
    const counterpart = /\.m?js$/u.test(path)
      ? path.replace(/\.js$/u, ".d.ts").replace(/\.mjs$/u, ".d.mts")
      : path.replace(/\.d\.ts$/u, ".js").replace(/\.d\.mts$/u, ".mjs");
    assert(members.has(counterpart), `missing paired artifact member: ${counterpart}`);
  }
}

test("the import audit requires core files and resolves JSDoc imports to declarations", (t) => {
  const core = packageScratch(t, "hearth-imports");
  assert.throws(() => checkCoreImports(core), /No Hearth core modules/u);
  writeFileSync(
    join(core, "index.js"),
    '/** @import { Row } from "./rows.mjs" */\nexport const id = 1;\n',
  );
  assert.throws(() => checkCoreImports(core), /outside its package closure/u);
  writeFileSync(join(core, "rows.d.mts"), "export type Row = { id: number };\n");
  checkCoreImports(core);
});

test("the private Hearth tarball ships a Pi runtime root and a standalone typed core", async (t) => {
  const tmp = realpathSync(tmpdir());
  const prefix = inside(repo, tmp) ? realpathSync("/tmp") : tmp;
  assert(!inside(repo, prefix), "consumer must be outside the checkout");
  assertNoAmbientModules(prefix);
  const scratch = packageScratch(t, "hearth", prefix);
  const stage = join(scratch, "stage");
  const env = packageEnvironment(scratch);
  mkdirSync(env.HOME);
  const timeout = 120_000;
  const { consumer, pack, install } = packageConsumer(
    scratch,
    env,
    ["--no-audit", "--no-fund"],
    timeout,
  );

  run(process.execPath, ["scripts/stage-package.mjs", "hearth", stage], repo, env, timeout);
  const tarball = pack(stage);
  inspectMembers(run("tar", ["-tzf", tarball], scratch, env, timeout).trimEnd().split("\n"));
  rmSync(stage, { recursive: true });
  install("--omit=dev", tarball);
  checkHearthInstall(consumer, env, timeout);

  const routingVocabulary =
    /\b(?:Difficulty|DelegationSlot|DELEGATION_SLOTS|validDifficulty|difficulty|strength|preset|preset_version|selection_digest|definition_digest|thinking_resolution|effort_source)\b/u;
  function inspectLib(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) {
        inspectLib(file);
      } else if (/\.(?:js|d\.ts)$/u.test(entry.name)) {
        // Scan tokens rather than comments: documentation is not an API or runtime value.
        const scanner = ts.createScanner(
          ts.ScriptTarget.Latest,
          true,
          ts.LanguageVariant.Standard,
          readFileSync(file, "utf8"),
        );
        while (scanner.scan() !== ts.SyntaxKind.EndOfFileToken) {
          assert.doesNotMatch(
            scanner.getTokenText(),
            routingVocabulary,
            `routing vocabulary in ${file}`,
          );
        }
      }
    }
  }
  const lib = join(consumer, "node_modules/@pi-alehouse/hearth/lib");
  inspectLib(lib);

  const core = join(lib, "packages/hearth/core");
  function inject(t, file, code) {
    const path = join(core, file);
    const original = readFileSync(path, "utf8");
    t.after(() => writeFileSync(path, original));
    // A missing host peer could stop root resolution before an appended probe runs.
    writeFileSync(path, `${code}\n${original}`);
  }

  for (const [label, file, code] of [
    ["an uncalled function", "index.js", 'const lazy = () => import("@earendil-works/pi-ai");'],
    ["a declaration", "index.d.ts", 'export type { Model } from "@earendil-works/pi-ai";'],
    [
      "a JSDoc tag",
      "index.js",
      '/** @import { Model } from "@earendil-works/pi-ai" */\nconst x = 1;',
    ],
    ...[
      "import.meta.resolve",
      "(import.meta.resolve)",
      "(import.meta).resolve",
      'import.meta[(("resolve"))]',
    ].map((lookup) => [
      `a lazy lookup via ${lookup}`,
      "index.js",
      `const lazy = () => ${lookup}("@earendil-works/pi-ai");`,
    ]),
  ]) {
    await t.test(`the installed audit rejects a Pi reference in ${label}`, (t) => {
      inject(t, file, code);
      assert.throws(() => checkCoreImports(core), /imports undeclared @earendil-works\/pi-ai/u);
    });
  }

  await t.test("the installed audit rejects malformed syntax", (t) => {
    inject(t, "index.js", "function broken( {");
    assert.throws(() => checkCoreImports(core), /Cannot parse .*index\.js/u);
  });

  const attempt = 'import("@earendil-works/pi-ai").catch(() => {})';
  const runtimeFailure = /Unexpected Hearth core import: @earendil-works\/pi-ai/u;
  const args = ["--no-global-search-paths", "hearth-core-consumer.mjs"];
  const runCore = () => run(process.execPath, args, consumer, env, timeout);
  for (const [when, code] of [
    ["at load", `await ${attempt};`],
    ["after the root check", `process.once("beforeExit", () => ${attempt});`],
  ]) {
    await t.test(`the runtime rejects a caught core import ${when}`, (t) => {
      inject(t, "index.js", code);
      assert.throws(runCore, runtimeFailure);
    });
  }

  await t.test("the runtime root may only be missing host peers", (t) => {
    inject(t, "../index.js", 'import "yaml";');
    assert.throws(runCore, /Unexpected Hearth root import: yaml/u);
  });

  await t.test("core cannot reach the installed runtime by relative path", (t) => {
    inject(t, "index.js", 'await import("../index.js").catch(() => {});');
    assert.throws(() => checkCoreImports(core), /outside its package closure/u);
    assert.throws(runCore, /Unexpected Hearth core import: \.\.\/index\.js/u);
  });
});
