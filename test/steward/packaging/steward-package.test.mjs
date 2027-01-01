import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { basename, dirname, join, relative, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import {
  assertStewardEntrypoints,
  assertStewardTarball,
  stewardFiles,
} from "../../../scripts/checks/steward-artifact.mjs";
import { assertHostPeers, stageHostDependencies } from "../../support/host-dependencies.mjs";
import {
  inside,
  offlineNpm,
  packageConsumer,
  packageEnvironment,
  packageScratch,
  run,
} from "../../support/package-fixture.mjs";
import { onPiLine } from "../../support/pi-jsonl.mjs";
import { checkSettingsFiles, guideExample } from "../../support/steward-guide.mjs";

const repo = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
const hostPackages = ["@earendil-works/pi-coding-agent", "@earendil-works/pi-ai", "typebox"];
const standalonePreviews = ["hearth", "joinery", "steward"];
const nameOf = (preview) => `@pi-alehouse/${preview}`;
const manifestPath = (dir) => join(dir, "package.json");
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

async function bundledPiDelegation(launcher, cwd, env, args, session = ["--no-session"]) {
  const child = spawn(
    launcher,
    [
      "--offline",
      "--mode",
      "rpc",
      ...session,
      "--no-skills",
      "--no-mcp",
      "--no-approve",
      "--model",
      "steward-rpc-fixture/idle",
    ],
    { cwd, env },
  );
  const closed = once(child, "close");
  const deadline = setTimeout(() => child.kill("SIGKILL"), 25_000);
  let stderr = "";
  let ioError;
  const records = [];
  const listRequest = { type: "get_commands", id: "steward-commands" };
  const delegationName = "alehouse-delegation";
  const statusRequest = {
    type: "prompt",
    id: "steward-status",
    message: `/${delegationName} ${args}`.trimEnd(),
  };
  const send = (request) => child.stdin.write(JSON.stringify(request) + "\n");
  const extensionErrors = () =>
    records.filter((record) => record.type === "extension_error" || record.notifyType === "error");
  let commands;
  let statusStart;
  let statusResponse;
  child.stderr.setEncoding("utf8").on("data", (text) => {
    stderr += text;
  });
  child.stdin.on("error", (error) => {
    ioError ??= error;
  });
  onPiLine(child.stdout, (line) => {
    try {
      const record = JSON.parse(line);
      records.push(record);
      if (record.type !== "response") return;
      if (record.id === listRequest.id) {
        assert.equal(record.command, listRequest.type);
        assert.equal(record.success, true, JSON.stringify(record));
        assert.deepEqual(extensionErrors(), []);
        assert.equal(commands, undefined, "one response to get_commands");
        commands = record.data.commands
          .filter(({ source }) => source === "extension")
          .map(({ name }) => name);
        assert.deepEqual(commands, [delegationName]);
        statusStart = records.length;
        send(statusRequest);
      } else if (record.id === statusRequest.id) {
        statusResponse = record;
        child.stdin.end();
      }
    } catch (error) {
      ioError ??= error;
      child.stdin.end();
    }
  });
  send(listRequest);
  try {
    const [status, signal] = await closed;
    assert.equal(
      status,
      0,
      `bundled Pi exited ${status ?? signal}\n${stderr}\n${JSON.stringify(records)}`,
    );
    assert.ifError(ioError);
    assert.equal(stderr.trim(), "", "bundled Pi must not report startup or shutdown errors");
    assert.deepEqual(extensionErrors(), []);
    assert.equal(statusResponse?.command, statusRequest.type, "missing status response");
    assert.equal(statusResponse.success, true, JSON.stringify(statusResponse));
    assert.equal(statusResponse.data.disposition, "handled", "not a model prompt");
    assert.deepEqual(
      records.filter(({ type }) => ["agent_start", "turn_start", "message_start"].includes(type)),
      [],
      "a delegation command must not start a model turn",
    );
    const notices = records
      .slice(statusStart, records.indexOf(statusResponse))
      .filter(({ type, method }) => type === "extension_ui_request" && method === "notify");
    assert.equal(notices.length, 1, JSON.stringify(notices));
    assert.equal(notices[0].notifyType, "info");
    return notices[0].message;
  } finally {
    clearTimeout(deadline);
  }
}

function assertNoHostPackages(directory) {
  const fromSteward = createRequire(manifestPath(directory));
  for (const name of [...hostPackages, "@earendil-works/pi-agent-core", "@earendil-works/pi-tui"]) {
    assert(
      !fromSteward.resolve.paths(name).some((path) => existsSync(manifestPath(join(path, name)))),
      `${name} must be a host-provided module, not independently resolvable by ${directory}`,
    );
  }
}

function standaloneStewardMembers(stage) {
  // Inspect the default stage before packing; npm must not hide extra files.
  const topLevel = [...new Set(stewardFiles.map((path) => path.split("/")[0]))].sort();
  assert.deepEqual(readdirSync(stage).sort(), topLevel);
  const files = readdirSync(stage, { recursive: true, withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return [];
    const path = relative(stage, join(entry.parentPath, entry.name));
    assert(entry.isFile(), `unexpected standalone Steward stage entry ${path}`);
    return [path];
  });
  assert.deepEqual(files.sort(), stewardFiles, "only the plugin and host closures ship");
}

/** The names a declaration file exports, and the modules it re-exports from. */
function exportsOf(file) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const names = [];
  const from = [];
  for (const node of source.statements) {
    if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier))
        from.push(node.moduleSpecifier.text);
      if (node.exportClause && ts.isNamedExports(node.exportClause))
        names.push(...node.exportClause.elements.map((element) => element.name.text));
    } else if (
      ts.canHaveModifiers(node) &&
      ts.getModifiers(node)?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) &&
      node.name
    )
      names.push(node.name.text);
  }
  return { names: names.sort(), from };
}

function namedImportsFrom(file, specifier) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  return source.statements.flatMap((node) => {
    if (
      !ts.isImportDeclaration(node) ||
      !ts.isStringLiteral(node.moduleSpecifier) ||
      node.moduleSpecifier.text !== specifier
    )
      return [];
    const bindings = node.importClause?.namedBindings;
    assert(
      bindings && ts.isNamedImports(bindings),
      `${file}: expected named imports from ${specifier}`,
    );
    return bindings.elements.map((element) => (element.propertyName ?? element.name).text);
  });
}

function installedPreview(consumer, { preview, tarball, members }, packages) {
  const name = nameOf(preview);
  const path = `node_modules/${name}`;
  const directory = join(consumer, path);
  assert.equal(realpathSync(directory), directory);
  const manifest = readJson(manifestPath(directory));
  const { resolved, version, integrity, link } = packages[path];
  assert(!link && resolved.startsWith("file:"), `${name} must resolve from its actual tarball`);
  assert.equal(resolve(consumer, resolved.slice(5)), tarball);
  assert.equal(version, manifest.version);
  assert.equal(
    integrity,
    `sha512-${createHash("sha512").update(readFileSync(tarball)).digest("base64")}`,
  );
  assert.equal(manifest.name, name);
  assert.equal(manifest.private, true, "local validation is not release acceptance");
  assert.equal(manifest.type, "module");
  assert.equal(manifest.scripts, undefined, `${name} must not ship lifecycle hooks`);
  for (const { import: entry, types } of Object.values(manifest.exports ?? {}))
    for (const path of [entry, types]) assert(members.includes(`package/${path.slice(2)}`), path);
  return manifest;
}

function packageFixture(t) {
  const scratch = packageScratch(t, "steward");
  assert(!inside(repo, scratch), "the standalone test requires TMPDIR outside the checkout");
  const env = {
    ...packageEnvironment(scratch),
    npm_config_offline: "true",
    npm_config_update_notifier: "false",
    COREPACK_ENABLE_NETWORK: "0",
  };
  mkdirSync(env.PI_CODING_AGENT_DIR, { recursive: true });
  const { consumer, pack, packMany, install } = packageConsumer(scratch, env, [
    "--legacy-peer-deps",
    "--no-audit",
    "--no-fund",
  ]);
  const stagePreview = (preview) => {
    const stage = join(scratch, preview);
    run(
      process.execPath,
      [join(repo, "scripts/stage-package.mjs"), preview, stage],
      consumer,
      env,
      120_000,
    );
    if (preview === "steward") standaloneStewardMembers(stage);
    assert.equal(readJson(manifestPath(stage)).name, nameOf(preview));
    return stage;
  };
  const inspectPreview = (preview, tarball) => {
    const listing = run("tar", ["-tzf", tarball], consumer, env);
    if (preview === "steward") assertStewardTarball(listing);
    const members = listing.trimEnd().split("\n");
    assert.equal(new Set(members).size, members.length, `duplicate tarball members in ${preview}`);
    for (const file of ["package.json", "LICENSE"])
      assert(members.includes(`package/${file}`), `missing ${file} in ${preview}`);
    for (const path of members) {
      assert(path.startsWith("package/"), path);
      assert.doesNotMatch(path, /\/(?:node_modules|test|\.\.?|\.git)\//u);
    }
    rmSync(join(scratch, preview), { recursive: true });
    return { preview, tarball, members };
  };

  // Supply the one registry dependency from the locked dev install. npm itself
  // installs the actual product tarballs, with an empty cache and no scripts.
  const yaml = join(repo, "node_modules/yaml");
  const entry = readJson(join(repo, "package-lock.json")).packages["node_modules/yaml"];
  assert(!entry.dev && !entry.peer && !entry.link);
  assert.equal(realpathSync(yaml), yaml);
  assert.equal(entry.version, readJson(manifestPath(repo)).dependencies.yaml);
  assert.equal(readJson(manifestPath(yaml)).name, "yaml");
  const [yamlTarball, ...tarballs] = packMany(yaml, ...standalonePreviews.map(stagePreview));
  const standalone = standalonePreviews.map((preview, i) => inspectPreview(preview, tarballs[i]));
  return {
    consumer,
    env,
    install,
    yamlEntry: entry,
    yamlTarball,
    standalone,
    packLantern: () => inspectPreview("lantern", pack(stagePreview("lantern"))),
  };
}

test("the stager rejects unknown products, flags and invalid arity without creating output", (t) => {
  const temporary = packageScratch(t, "stage-args");
  const target = join(temporary, "stage");
  for (const args of [
    [],
    ["steward"],
    ["steward", ""],
    ["steward", "-x"],
    ["-x", target],
    ["unknown", target],
    ["constructor", target],
    ["steward", target, "extra"],
  ]) {
    const result = spawnSync(process.execPath, [join(repo, "scripts/stage-package.mjs"), ...args], {
      cwd: temporary,
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(
      result.stderr,
      /Usage: node scripts\/stage-package\.mjs <hearth\|joinery\|lantern\|steward> <new-output-directory>/u,
    );
    assert.deepEqual(readdirSync(temporary), []);
  }
});

test("staging refuses an existing directory without merging files", (t) => {
  const target = packageScratch(t, "occupied-stage");
  const marker = join(target, "README.md");
  writeFileSync(marker, "existing");
  const result = spawnSync(
    process.execPath,
    [join(repo, "scripts/stage-package.mjs"), "steward", target],
    { encoding: "utf8" },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /EEXIST/);
  assert.deepEqual(readdirSync(target), ["README.md"]);
  assert.equal(readFileSync(marker, "utf8"), "existing");
});

test("Steward preview archives", async (t) => {
  const fixture = packageFixture(t);
  await t.test(
    "installed Steward reports settings, restores the preset and supplies host types",
    (t) => checkInstalledSteward(t, fixture),
  );
  await checkProductGate(t, [...fixture.standalone, fixture.packLantern()]);
});

async function checkInstalledSteward(t, fixture) {
  const { consumer, env, install, yamlEntry, yamlTarball, standalone } = fixture;
  const home = env.HOME;
  const host = packageScratch(t, "steward-host");
  const { devDependencies } = readJson(manifestPath(repo));
  const peers = [...hostPackages, "@types/node"];
  stageHostDependencies(
    host,
    Object.fromEntries(peers.map((name) => [name, devDependencies[name]])),
  );
  install("--omit=dev", yamlTarball, ...standalone.map(({ tarball }) => tarball));
  const { packages } = readJson(join(consumer, "package-lock.json"));
  const productPaths = standalonePreviews.map((preview) => `node_modules/${nameOf(preview)}`);
  assert.deepEqual(
    Object.keys(packages).sort(),
    ["", "node_modules/yaml", ...productPaths].sort(),
    "exactly one Hearth, Joinery and Steward; no host peers or extra installs",
  );
  assert.equal(packages["node_modules/yaml"].version, yamlEntry.version);
  for (const [bin, file] of Object.entries(yamlEntry.bin ?? {}))
    assert.equal(
      realpathSync(join(consumer, "node_modules/.bin", bin)),
      join(consumer, "node_modules/yaml", file),
    );

  const manifests = {};
  for (const artifact of standalone) {
    const { preview, members } = artifact;
    const manifest = installedPreview(consumer, artifact, packages);
    assertHostPeers(preview, manifest);
    if (preview === "steward") {
      assertStewardEntrypoints(manifest);
    } else {
      for (const path of members) {
        if (preview === "joinery" && path === "package/themes/alehouse-base16-terminal.json")
          continue;
        assert.match(
          path,
          /^package\/(?:LICENSE|README\.md|THIRD_PARTY_NOTICES\.md|package\.json|lib\/(?:[\w-]+\/)*[\w-]+\.(?:js|d\.ts|mjs|d\.mts))$/u,
        );
      }
    }
    manifests[preview] = manifest;
  }
  assert.deepEqual(manifests.hearth.pi, { extensions: [] });
  assert.equal(manifests.hearth.dependencies, undefined);
  assert.deepEqual(Object.keys(manifests.hearth.exports), [".", "./core"]);
  assert.deepEqual(manifests.joinery.pi, { extensions: [] });
  assert.equal(manifests.joinery.dependencies, undefined);
  assert.deepEqual(manifests.steward.dependencies, {
    [nameOf("hearth")]: manifests.hearth.version,
    [nameOf("joinery")]: manifests.joinery.version,
    yaml: yamlEntry.version,
  });
  assert.deepEqual(Object.keys(manifests.steward.exports), [".", "./host"]);
  // Its settings reader checks opened files through /proc/self/fd.
  assert.deepEqual(manifests.steward.os, ["linux"]);
  // Import Hearth's core independently of the host prefix. It must not depend on Pi.
  run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import assert from 'node:assert/strict';
    import { boundedOutput } from '@pi-alehouse/hearth/core';
    assert.deepEqual(boundedOutput('hearth', 3), { text: 'hea', total_chars: 6, truncated: true });`,
    ],
    consumer,
    env,
  );
  const name = nameOf("steward");
  const directory = join(consumer, "node_modules", name);
  assertNoHostPackages(directory);
  const entries = [
    [name, "lib/packages/steward/index"],
    [`${name}/host`, "lib/packages/steward/host"],
  ];
  run(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import assert from 'node:assert/strict';
       import { fileURLToPath } from 'node:url';
       import { join } from 'node:path';
       for (const [specifier, stem] of ${JSON.stringify(entries)})
         assert.equal(fileURLToPath(import.meta.resolve(specifier)), join(${JSON.stringify(directory)}, stem + '.js'));
       for (const leaf of ['host', 'router', 'runtime/resolve-route', 'runtime/delegation-settings'])
         assert.throws(() => import.meta.resolve('${name}/lib/packages/steward/' + leaf + '.js'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });`,
    ],
    consumer,
    env,
  );
  const tsOptions = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  };
  for (const [specifier, stem] of entries) {
    const { resolvedModule } = ts.resolveModuleName(
      specifier,
      join(consumer, "probe.mts"),
      tsOptions,
      ts.sys,
      undefined,
      undefined,
      ts.ModuleKind.ESNext,
    );
    assert.equal(resolvedModule?.resolvedFileName, join(directory, `${stem}.d.ts`));
  }
  const hearth = nameOf("hearth");
  for (const [file, specifier, binding] of [
    ["host.d.ts", hearth, "HearthHost"],
    ["router.d.ts", hearth, "HearthRouter"],
  ])
    assert(
      namedImportsFrom(join(directory, "lib/packages/steward", file), specifier).includes(binding),
      file,
    );
  // Hosts import Hearth's names from Hearth; /host adds only Steward's own.
  const hostEntry = exportsOf(join(directory, "lib/packages/steward/host.d.ts"));
  assert.deepEqual(hostEntry.names, [
    "StewardSession",
    "createStewardRouter",
    "openStewardSession",
  ]);
  assert(!hostEntry.from.includes(hearth), "host.d.ts re-exports nothing from Hearth");
  const fromSteward = createRequire(manifestPath(directory));
  assert(inside(join(consumer, "node_modules/yaml"), realpathSync(fromSteward.resolve("yaml"))));
  // One hoisted Joinery (see the lockfile keys) serves the plugin's controls import.
  assert(existsSync(join(consumer, "node_modules", nameOf("joinery"), "lib/controls.js")));
  assert.throws(() => fromSteward.resolve("pi-web-access"), { code: "MODULE_NOT_FOUND" });
  assert(!Object.hasOwn(manifests.steward, "bin"));
  assert(!existsSync(join(consumer, "node_modules/.bin/pi-steward")));

  const cwd = join(home, "ordinary-project");
  mkdirSync(cwd);
  writeFileSync(
    join(env.PI_CODING_AGENT_DIR, "models.json"),
    JSON.stringify({
      providers: {
        "steward-rpc-fixture": {
          api: "openai-completions",
          baseUrl: "http://127.0.0.1:0/v1",
          apiKey: "fixture-not-a-credential",
          models: [{ id: "idle" }],
        },
      },
    }),
    { flag: "wx" },
  );
  writeFileSync(
    join(env.PI_CODING_AGENT_DIR, "settings.json"),
    JSON.stringify({
      packages: [directory],
      extensions: [
        "-builtin:mcp",
        "-builtin:llama.cpp",
        "-builtin:codemode",
        "-builtin:tool-search",
      ],
      defaultProjectTrust: "never",
      cacheWarming: "off",
    }) + "\n",
    { flag: "wx" },
  );
  const pinnedPi = join(host, "node_modules", hostPackages[0], "dist/bundle/cli.js");
  const yamlPath = join(env.PI_CODING_AGENT_DIR, "alehouse.yaml");
  await checkOfflineSetup(pinnedPi, cwd, env, directory, yamlPath);
  const yamlBytes = Buffer.from(
    [
      "version: 1",
      "delegation:",
      "  enabled: true",
      "  roles:",
      "    reader:",
      "      description: Read fixture files",
      "      instructions: Read only the listed files.",
      "      tools: [read]",
      "  models:",
      "    defaultPreset: team",
      "    presets:",
      ...["team", "wide"].flatMap((name) => [
        `      ${name}:`,
        '        version: "1"',
        "        slots:",
        ...[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: unconfigured/model }`),
      ]),
      "",
    ].join("\n"),
  );
  writeFileSync(yamlPath, yamlBytes, { flag: "wx" });
  const status = JSON.parse(await bundledPiDelegation(pinnedPi, cwd, env, "settings --json"));
  assert.deepEqual(status, {
    state: "configured",
    enabled: true,
    roles: ["reader"],
    preset: "team",
  });
  assert.deepEqual(readFileSync(yamlPath), yamlBytes);
  await checkContinue(pinnedPi, cwd, home, env);
  assert.deepEqual(readFileSync(yamlPath), yamlBytes);
  await checkInstalledTypes(t, consumer, host, env);
}

async function checkProductGate(t, artifacts) {
  // Mutate a fresh extraction, never the installation used by the CLI or host checks.
  function previewSet(scratch, name, changed, mutate) {
    const env = packageEnvironment(scratch);
    const previews = join(scratch, name);
    mkdirSync(previews);
    for (const { preview, tarball } of artifacts) {
      if (preview !== changed) {
        cpSync(tarball, join(previews, basename(tarball)));
        continue;
      }
      const copy = join(scratch, preview);
      mkdirSync(copy);
      run("tar", ["-xzf", tarball, "--strip-components=1", "-C", copy], scratch, env);
      mutate(copy);
      offlineNpm(scratch, env)("pack", "--pack-destination", previews, copy);
    }
    const sums = run("sha256sum", readdirSync(previews), previews, env);
    writeFileSync(join(previews, "SHA256SUMS"), sums);
    return previews;
  }

  function rejectPreviews(scratch, ...args) {
    const script = join(repo, "scripts/checks/check-products.mjs");
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: scratch,
      env: packageEnvironment(scratch),
      encoding: "utf8",
      timeout: 180_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    return result.stderr;
  }

  await t.test("the product gate rejects stale Steward data even with fresh checksums", (t) => {
    const scratch = packageScratch(t, "stale-steward");
    // Change only bytes, not the inventory or the meaning of the YAML and JSON.
    const data = [
      "lib/packages/steward/defaults.yaml",
      "lib/docs/reference/settings/delegation.md",
      "lib/docs/reference/settings/alehouse.schema.json",
    ];
    const candidate = previewSet(scratch, "candidate", "steward", (copy) => {
      for (const member of data) appendFileSync(join(copy, member), "\n");
    });
    const stderr = rejectPreviews(scratch, candidate);
    const mismatch = /^check-products: Installed Steward data differs from source: (.+)$/mu.exec(
      stderr,
    );
    assert.ok(mismatch, stderr);
    assert.deepEqual(mismatch[1].split(", ").sort(), data.sort());
  });

  const previous = previewSet(packageScratch(t, "clean-previews"), "previous");
  for (const [product, fault, member, injection, diagnostic] of [
    [
      "hearth",
      "a lazy Pi import in the candidate core",
      "lib/packages/hearth/core/index.js",
      'const lazy = () => import("@earendil-works/pi-ai");',
      /core\/index\.js imports undeclared @earendil-works\/pi-ai/u,
    ],
    [
      "joinery",
      "a broken candidate Joinery declaration with a working runtime",
      "lib/controls.d.ts",
      "export type Broken = MissingJoineryType;",
      /controls\.d\.ts[^\n]*TS2304[^\n]*MissingJoineryType/u,
    ],
  ]) {
    await t.test(`the paired gate rejects ${fault}`, (t) => {
      const scratch = packageScratch(t, `candidate-${product}`);
      const candidate = previewSet(scratch, "candidate", product, (copy) => {
        appendFileSync(join(copy, member), `\n${injection}\n`);
      });
      assert.match(rejectPreviews(scratch, "--upgrade-from", previous, candidate), diagnostic);
    });
  }
}

async function checkOfflineSetup(pinnedPi, cwd, env, directory, yamlPath) {
  const workspacePath = join(cwd, ".pi/alehouse.yaml");
  assert(!existsSync(yamlPath));
  assert(!existsSync(workspacePath));
  const report = await bundledPiDelegation(pinnedPi, cwd, env, "settings");
  assert(!existsSync(yamlPath), "inspection must not seed user settings");
  assert(!existsSync(workspacePath), "inspection must not seed workspace settings");
  assert.match(report, /^roles: none\b/mu);
  assert.doesNotMatch(report, /^ +ROLE_NAME:/mu);
  const guide = checkSettingsFiles(report, join(directory, "lib"), yamlPath);
  const { template, status } = guideExample(guide);
  const filled = template
    .replaceAll("ROLE_NAME", "summarizer")
    .replaceAll("MODEL_ID", "steward-rpc-fixture/idle");
  writeFileSync(yamlPath, filled, { flag: "wx" });
  const actual = await bundledPiDelegation(pinnedPi, cwd, env, "settings --json");
  assert.deepEqual(JSON.parse(actual), status);
  assert.match(await bundledPiDelegation(pinnedPi, cwd, env, "on"), /on for this session/u);
  assert.equal(readFileSync(yamlPath, "utf8"), filled);
  rmSync(yamlPath);
}

async function checkInstalledTypes(t, consumer, host, env) {
  // Only after the standalone CLI checks, give the isolated SDK host a copy
  // of the npm install. Faults below never touch the archives or checkout.
  const modules = join(host, "node_modules");
  for (const name of ["@pi-alehouse", "yaml"])
    cpSync(join(consumer, "node_modules", name), join(modules, name), {
      recursive: true,
      force: false,
      errorOnExist: true,
    });
  const steward = join(modules, nameOf("steward"));
  const hostTypes = join(steward, "lib/packages/steward/host.d.ts");
  const script = join(repo, "test/support/steward-host-types.mjs");
  function verify(expectedExit) {
    const result = spawnSync(process.execPath, [script], {
      cwd: host,
      env,
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, expectedExit, result.stdout + result.stderr);
    return result;
  }
  await t.test("the strict consumer compiles the host, handoffs and Run badge producer", () => {
    verify(0);
  });

  const guide = join(steward, "README.md");
  function mutate(t, path, change) {
    const original = readFileSync(path, "utf8");
    const changed = change(original);
    assert.notEqual(changed, original, `No mutation in ${path}`);
    t.after(() => writeFileSync(path, original));
    writeFileSync(path, changed);
  }

  // These checks stop before TypeScript reports diagnostics, so exercise each alone.
  await t.test("a second guide example cannot silently replace the handoff under test", (t) => {
    mutate(t, guide, (text) => `${text}\n${text}`);
    assert.match(verify(1).stderr, /Expected one TypeScript handoff example/);
  });
  await t.test("an adjacent declaration cannot mask a missing /host types target", (t) => {
    mutate(t, manifestPath(steward), (source) => {
      const pkg = JSON.parse(source);
      pkg.exports["./host"].types = "./lib/missing.d.ts";
      return JSON.stringify(pkg);
    });
    assert.match(
      verify(1).stderr,
      /Did not consume installed steward \.\/host declaration: .*missing\.d\.ts/,
    );
  });
  await t.test("installed declarations cannot pull in types from the consumer root", (t) => {
    const external = join(host, "outside.d.ts");
    writeFileSync(external, "export {};", { flag: "wx" });
    mutate(
      t,
      hostTypes,
      (source) => `/// <reference path="${relative(dirname(hostTypes), external)}" />\n${source}`,
    );
    assert.match(verify(1).stderr, /Unexpected compiler input: .*outside\.d\.ts/);
  });

  await t.test("a single Run badge type error fails the installed type check", (t) => {
    mutate(t, guide, (text) =>
      text.replace("ctx.sessionManager.getSessionId()", "ctx.sessionManager.getSessionId(1)"),
    );
    const { stderr } = verify(1);
    assert.match(stderr, /run-badge\.mts[^\n]*TS2554[^\n]*Expected 0 arguments, but got 1/);
    assert.equal(stderr.match(/error TS\d+:/g)?.length, 1, stderr);
  });

  await t.test("one compile reports each plugin, host and handoff type error", (t) => {
    mutate(
      t,
      hostTypes,
      (source) =>
        source
          .replace("host: HearthHost", "host: unknown")
          .replace(/tools: readonly .+\[\];/u, "tools: readonly string[];") +
        "\nexport type Broken = MissingType;\n",
    );
    mutate(t, join(steward, "lib/packages/steward/runtime/session-handoff.d.ts"), (source) =>
      source.replace("cancelled: boolean", "cancelled: string"),
    );
    mutate(t, join(steward, "lib/packages/steward/index.d.ts"), (source) =>
      source.replace("pi: ExtensionAPI", "pi: any"),
    );
    const { stderr } = verify(1);
    assert.match(stderr, /steward-host-consumer\.mts[^\n]*TS2578/);
    assert.match(stderr, /host\.d\.ts[^\n]*TS2304[^\n]*MissingType/);
    assert.match(stderr, /steward-host-consumer\.mts[^\n]*TS2322[^\n]*false[^\n]*true/);
    assert.match(stderr, /steward-host-consumer\.mts[^\n]*TS2345[^\n]*string/);
    assert.match(stderr, /handoff-guide\.mts[^\n]*TS2322/);
    assert.match(stderr, /handoff-contract\.mts[^\n]*TS2322/);
  });
}

async function checkContinue(pinnedPi, cwd, home, env) {
  // Real CLI restarts, no model requests. A user message makes the fixture a
  // persisted conversation even before the first delegation command.
  const sessions = join(home, "sessions");
  mkdirSync(sessions);
  const timestamp = new Date().toISOString();
  const id = "steward-continue";
  const file = join(sessions, `${timestamp.replace(/[:.]/g, "-")}_${id}.jsonl`);
  const entries = [
    { type: "session", version: 3, id, timestamp, cwd },
    {
      type: "message",
      id: "abba1234",
      parentId: null,
      timestamp,
      message: { role: "user", content: "Offline fixture", timestamp: Date.now() },
    },
  ];
  writeFileSync(file, entries.map((entry) => JSON.stringify(entry) + "\n").join(""));
  const run = (args, session = ["-c"]) =>
    bundledPiDelegation(
      pinnedPi,
      cwd,
      { ...env, PI_CODING_AGENT_SESSION_DIR: sessions },
      args,
      session,
    );
  assert.match(await run("wide"), /use wide for this session/);
  const selected = readFileSync(file, "utf8");
  const entry = JSON.parse(selected.trimEnd().split("\n").at(-1));
  assert.equal(entry.type, "custom");
  assert.equal(entry.customType, "pi-alehouse:steward:session-preset:v1");
  assert.deepEqual(entry.data, { sessionId: id, preset: "wide" });
  assert.match(await run(""), /\nSession choice: On · mode: lead\ndefault preset: wide\n/);
  assert.equal(JSON.parse(await run("settings --json")).preset, "team");
  assert.equal(readFileSync(file, "utf8"), selected, "resume and inspection append nothing");
  assert.match(
    await run("", ["--fork", file]),
    /\nSession choice: On · mode: lead\ndefault preset: team\n/,
  );
}
