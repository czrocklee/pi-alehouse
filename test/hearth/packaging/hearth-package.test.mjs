import assert from "node:assert/strict";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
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
import { piVersion } from "../../support/pi-baseline.mjs";

const repo = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const packageName = "@pi-alehouse/hearth";
const version = "0.1.0-preview.0";
const entryStems = ["packages/hearth/index", "packages/hearth/core/index"];
const hostPeers = {
  "@earendil-works/pi-ai": piVersion,
  "@earendil-works/pi-coding-agent": piVersion,
  typebox: JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).devDependencies.typebox,
};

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

test("the private Hearth tarball ships a Pi runtime root and a standalone typed core", (t) => {
  const tmp = realpathSync(tmpdir());
  const prefix = inside(repo, tmp) ? realpathSync("/tmp") : tmp;
  assert(!inside(repo, prefix), "consumer must be outside the checkout");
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
  install("--no-save", "--package-lock=false", tarball);

  const modules = join(consumer, "node_modules");
  const installDir = join(modules, packageName);
  assert.equal(
    realpathSync(installDir),
    installDir,
    "installed from the tarball, not a source link",
  );
  assert.deepEqual(
    readdirSync(modules).filter((entry) => !entry.startsWith(".")),
    ["@pi-alehouse"],
  );
  assert.deepEqual(readdirSync(join(modules, "@pi-alehouse")), ["hearth"]);
  const manifest = JSON.parse(readFileSync(join(installDir, "package.json"), "utf8"));
  assert.equal(manifest.name, packageName);
  assert.equal(manifest.version, version);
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
  // The runtime uses the host's Pi; npm must never install a second copy.
  assert.deepEqual(manifest.peerDependencies, hostPeers);
  assert.deepEqual(
    manifest.peerDependenciesMeta,
    Object.fromEntries(Object.keys(hostPeers).map((name) => [name, { optional: true }])),
  );
  assert.deepEqual(manifest.exports, {
    ".": { types: `./lib/${entryStems[0]}.d.ts`, import: `./lib/${entryStems[0]}.js` },
    "./core": { types: `./lib/${entryStems[1]}.d.ts`, import: `./lib/${entryStems[1]}.js` },
  });

  copyFileSync(
    new URL("../../support/hearth-consumer.mts", import.meta.url),
    join(consumer, "demo.mts"),
  );
  writeFileSync(
    join(consumer, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2022",
        module: "NodeNext",
        strict: true,
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
        noEmitOnError: true,
        types: [],
      },
      files: ["demo.mts"],
    }),
  );
  const compiler = realpathSync(join(repo, "node_modules/typescript"));
  const ts = createRequire(import.meta.url)(compiler);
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
  inspectLib(join(installDir, "lib"));
  const inputs = run(
    process.execPath,
    [join(compiler, "bin/tsc"), "--listFiles"],
    consumer,
    env,
    timeout,
  )
    .trimEnd()
    .split("\n")
    .map((input) => realpathSync(input));
  assert(
    inputs.includes(join(installDir, `lib/${entryStems[1]}.d.ts`)),
    "consumed the installed core declaration",
  );
  for (const input of inputs)
    assert(
      inside(consumer, input) || inside(join(compiler, "lib"), input),
      `non-consumer declaration or source: ${input}`,
    );

  // Refuse any non-Node resolution outside the consumer, including a package
  // found in an ancestor node_modules directory by Node's fallback search.
  run(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `
    import assert from "node:assert/strict";
    import { realpathSync } from "node:fs";
    import { registerHooks } from "node:module";
    import { sep } from "node:path";
    import { fileURLToPath } from "node:url";
    const consumer = realpathSync(process.cwd()) + sep;
    registerHooks({ resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      if (!resolved.url.startsWith("node:")) {
        assert(realpathSync(fileURLToPath(resolved.url)).startsWith(consumer), resolved.url);
      }
      return resolved;
    }});
    await import("./demo.mjs");
    // The runtime root needs the host's Pi, which this consumer does not have.
    await assert.rejects(import("${packageName}"), { code: "ERR_MODULE_NOT_FOUND" });
    const core = await import("${packageName}/core");
    const ledger = {
      total: { input: 13, output: 16, cache_read: 22, cache_write: 0, cost: 0.75 },
      partial: ["cache_write"],
      byModel: {
        "local/first": { input: 13, output: 16, cache_read: 22, cache_write: 0, cost: 0.75 },
      },
    };
    assert.equal(core.reported(ledger, "cost"), 0.75);
    assert.equal(core.reported(ledger, "cache_write"), undefined);
    assert.equal(core.reported(undefined, "input"), undefined);
    assert.deepEqual(core.boundedOutput("hello", 64), {
      text: "hello",
      total_chars: 5,
      truncated: false,
    });
    for (const removed of [
      "OutputBuffer",
      "describeResult",
      "isId",
      "addToLedger",
      "normalizeLedger",
      "normalizeUsage",
      "USAGE_COMPONENTS",
      "DEFAULT_OWNER_LIMITS",
      "packIndependentCommunication",
    ]) {
      assert.equal(core[removed], undefined, \`internal helper \${removed} must not leak from /core\`);
    }
    for (const subpath of [
      "model-tools",
      "lib/packages/hearth/core/owner-controller.js",
      "lib/packages/hearth/runtime/session.js",
      "core/model-tools.ts",
    ]) {
      await assert.rejects(import("${packageName}/" + subpath), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" });
    }
  `,
    ],
    consumer,
    env,
    timeout,
  );
});
