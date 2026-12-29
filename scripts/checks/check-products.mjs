// Maintainer smoke for the four private previews.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHearthInstall } from "../../test/support/hearth-install.mjs";
import { assertHostPeers, stageHostDependencies } from "../../test/support/host-dependencies.mjs";
import { checkJoineryPanels, prepareJoineryConsumer } from "../../test/support/joinery-install.mjs";
import { checkLanternInstall } from "../../test/support/lantern-install.mjs";
import { inside } from "../../test/support/package-fixture.mjs";
import {
  assertNoAmbientModules,
  offlineNpmOptions,
  previewEnvironment,
} from "../preview-workspace.mjs";
import {
  assertStewardEntrypoints,
  assertStewardTarball,
  stewardData,
} from "./steward-artifact.mjs";

const childTimeoutMs = 180_000;
const version = "0.1.0-preview.0";
const pi = "@earendil-works/pi-coding-agent";
const repo = realpathSync(fileURLToPath(new URL("../../", import.meta.url)));
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = (path) => join(path, "package.json");
// Both plugins use the root YAML pin; Pi's own dependencies come from the lockfile.
const { dependencies, devDependencies } = readJson(manifest(repo));
const yamlVersion = dependencies.yaml;
// pi-agent-core is not a root devDependency; it is a dependency of the
// pinned Pi, read from the committed lockfile so the script loads without
// node_modules.
const locked = readJson(join(repo, "package-lock.json")).packages;
const lockedPi = locked[`node_modules/${pi}`];
const agentCorePin = lockedPi?.dependencies?.["@earendil-works/pi-agent-core"];
assert(agentCorePin, "pi-agent-core is missing from the locked Pi dependencies");
const hostPins = {
  [pi]: devDependencies[pi],
  "@earendil-works/pi-ai": devDependencies["@earendil-works/pi-ai"],
  "@earendil-works/pi-agent-core": agentCorePin,
  "@earendil-works/pi-tui": devDependencies["@earendil-works/pi-tui"],
  typebox: devDependencies.typebox,
};
const products = {
  hearth: {},
  joinery: {},
  lantern: { "@pi-alehouse/joinery": version, yaml: yamlVersion },
  steward: { "@pi-alehouse/hearth": version, "@pi-alehouse/joinery": version, yaml: yamlVersion },
};
const names = Object.keys(products);
const archiveName = (product) => `pi-alehouse-${product}-${version}.tgz`;
const archives = names.map(archiveName);
const sums = "SHA256SUMS";

function readPlainFile(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    const { size } = stat;
    assert(
      stat.isFile() && stat.nlink === 1 && size > 0 && size <= limit,
      `Expected a nonempty, bounded regular file: ${path}`,
    );
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (count === 0) break;
      offset += count;
    }
    assert.equal(offset, size, `File size changed while reading ${path}`);
    return bytes.subarray(0, size);
  } finally {
    closeSync(fd);
  }
}

// Copy only verified bytes into an absent, private destination. Do not hand npm
// caller-controlled filenames or re-open caller-controlled archives after hashing.
export function snapshotPreviews(raw, snapshot) {
  // Only native lookup follows a symlink before processing a subsequent '..'.
  const input = resolve(raw);
  assert(
    realpathSync.native(raw) === input && lstatSync(input).isDirectory(),
    `Expected a real, canonical preview directory: ${raw}`,
  );
  assert.deepEqual(
    readdirSync(input).sort(),
    [sums, ...archives].sort(),
    "Preview directory inventory",
  );
  const list = readPlainFile(join(input, sums), 8192);
  const expected = new Map();
  for (const line of list.toString("utf8").replace(/\n$/, "").split("\n")) {
    const match = /^([0-9a-f]{64}) {2}(\S+)$/.exec(line);
    assert(
      match && archives.includes(match[2]) && !expected.has(match[2]),
      "SHA256SUMS must list each expected tarball exactly once in packer format",
    );
    expected.set(match[2], match[1]);
  }
  assert.equal(expected.size, archives.length, "Missing tarball checksum");
  const bytes = archives.map((name) => {
    const archive = readPlainFile(join(input, name), 16 * 1024 * 1024);
    assert.equal(
      createHash("sha256").update(archive).digest("hex"),
      expected.get(name),
      `Checksum mismatch: ${name}`,
    );
    return archive;
  });
  mkdirSync(snapshot, { mode: 0o700 });
  for (const [i, name] of archives.entries())
    writeFileSync(join(snapshot, name), bytes[i], { flag: "wx" });
  writeFileSync(join(snapshot, sums), list, { flag: "wx" });
  return new Map(
    archives.map((name, index) => [
      name,
      {
        sha256: expected.get(name),
        integrity: `sha512-${createHash("sha512").update(bytes[index]).digest("base64")}`,
      },
    ]),
  );
}

function run(label, command, args, cwd, env) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout: childTimeoutMs });
  if (result.status !== 0 || result.error)
    throw new Error(
      `${label} failed (${result.error?.message ?? result.signal ?? result.status})\n${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd(),
    );
  if (result.stderr?.trim()) process.stderr.write(result.stderr);
  return result.stdout;
}

function prepareInstall(scratch, env) {
  const options = offlineNpmOptions(scratch);
  const npm = (cwd, verb, flags, ...args) =>
    run(
      `Offline npm ${verb}`,
      "npm",
      [verb, ...flags, "--no-audit", "--no-fund", "--prefix", cwd, ...args],
      cwd,
      env,
    );
  // Supply the third-party YAML pin once; the product archives are not repacked.
  const yaml = join(repo, "node_modules/yaml");
  assert.equal(realpathSync(yaml), yaml, "YAML must be a physical development dependency");
  assert.equal(readJson(manifest(yaml)).version, yamlVersion);
  assert.equal(locked["node_modules/yaml"]?.version, yamlVersion);
  npm(scratch, "pack", options, "--json", "--pack-destination", scratch, yaml);
  return (consumer, snapshot, selected) => {
    const archives = selected.map((name) => join(snapshot, archiveName(name)));
    writeFileSync(manifest(consumer), '{"private":true,"type":"module"}\n', { flag: "wx" });
    // Library-only installs get an empty cache and normal peer resolution.
    if (!selected.some((name) => products[name].yaml))
      return npm(consumer, "install", offlineNpmOptions(consumer), "--omit=dev", ...archives);
    const yamlTarball = join(scratch, `yaml-${yamlVersion}.tgz`);
    npm(consumer, "install", options, "--legacy-peer-deps", "--omit=dev", yamlTarball, ...archives);
  };
}

// Check a verified snapshot once, before any of its archives reach npm.
function checkManifests(snapshot, selected, cwd, env, { candidate }) {
  for (const product of selected) {
    const tarball = join(snapshot, archiveName(product));
    const pkg = JSON.parse(
      run(
        `Reading ${archiveName(product)}`,
        "tar",
        ["-xOzf", tarball, "package/package.json"],
        cwd,
        env,
      ),
    );
    assert.equal(pkg.name, `@pi-alehouse/${product}`);
    assert.equal(pkg.version, version);
    assert.equal(pkg.private, true);
    assert.equal(pkg.scripts, undefined, `${pkg.name} must not ship lifecycle hooks`);
    assert.deepEqual(pkg.dependencies ?? {}, products[product], `${pkg.name} dependencies`);
    if (product === "steward") assertStewardEntrypoints(pkg);
    if (candidate) assertHostPeers(product, pkg);
    for (const field of ["optionalDependencies", "bundleDependencies", "bundledDependencies"])
      assert.equal(pkg[field], undefined, `${pkg.name} must not declare ${field}`);
  }
}

function installPreviews(install, consumer, { snapshot, digests }, selected) {
  mkdirSync(consumer);
  install(consumer, snapshot, selected);
  const installed = readJson(join(consumer, "package-lock.json")).packages;
  for (const product of names) {
    const key = `node_modules/@pi-alehouse/${product}`;
    const name = archiveName(product);
    const resolution = installed[key];
    if (!selected.includes(product)) {
      assert(!resolution && !existsSync(join(consumer, key)), `Unexpected installation: ${key}`);
      continue;
    }
    assert(
      resolution && !resolution.link && resolution.resolved.startsWith("file:"),
      `Expected a physical npm install of ${name}`,
    );
    assert.equal(resolve(consumer, resolution.resolved.slice(5)), join(snapshot, name));
    assert.equal(resolution.integrity, digests.get(name).integrity, name);
    assert.equal(realpathSync(join(consumer, key)), join(consumer, key));
  }
}

export function productCheckPlan(args) {
  const delegation = args[0] === "--plugin-delegation";
  const upgrade = args[0] === "--upgrade-from";
  const paths = delegation || upgrade ? args.slice(1) : args;
  if (
    (upgrade ? paths.length !== 2 : paths.length > 1) ||
    paths.some((path) => !path || path.startsWith("-"))
  )
    throw new Error(
      "Usage: check-products.mjs [--plugin-delegation] [<previews>] | --upgrade-from <previous> <previews>",
    );
  const switchSources = delegation ? [] : ["candidate"];
  if (upgrade) switchSources.push("previous");
  return {
    previews: paths.at(-1),
    upgradeFrom: upgrade ? paths[0] : undefined,
    delegation,
    switchSources,
  };
}

function checkProducts(args) {
  const { previews, upgradeFrom, delegation, switchSources } = productCheckPlan(args);
  const temp = realpathSync(tmpdir());
  assert(!inside(repo, temp), "Use TMPDIR outside the checkout");
  assertNoAmbientModules(temp);
  const scratch = mkdtempSync(join(temp, "alehouse-products-"));
  try {
    const base = previewEnvironment(scratch);
    const consumer = join(scratch, "consumer");
    const workspace = join(scratch, "workspace");
    const path = (base.PATH || "/usr/bin:/bin")
      .split(delimiter)
      .filter((item) => isAbsolute(item) && !inside(repo, resolve(item)));
    const env = {
      ...base,
      PATH: [dirname(process.execPath), ...path].join(delimiter),
      PI_CODING_AGENT_DIR: join(base.HOME, "agent"),
      PI_OFFLINE: "1",
    };
    for (const dir of [env.PI_CODING_AGENT_DIR, workspace, env.TMPDIR])
      mkdirSync(dir, { recursive: true });
    const input = previews ?? join(scratch, "packed");
    if (!previews)
      run(
        "Packing previews once",
        process.execPath,
        [join(repo, "scripts/pack-previews.mjs"), input],
        scratch,
        env,
      );
    function verifiedBuild(path, snapshot) {
      return { snapshot, digests: snapshotPreviews(path, snapshot) };
    }
    const candidate = verifiedBuild(input, join(scratch, "verified"));
    const previous = upgradeFrom && verifiedBuild(upgradeFrom, join(scratch, "previous"));
    if (previous)
      assert.notDeepEqual(
        previous.digests,
        candidate.digests,
        "Cannot check an upgrade with identical preview archives",
      );

    // The earlier build has its own source inventory. Always check this build's
    // exact closure, including in paired runs, before installing either set.
    const steward = join(candidate.snapshot, archiveName("steward"));
    assertStewardTarball(run("Listing Steward tarball", "tar", ["-tzf", steward], scratch, env));
    const selected = delegation ? ["hearth", "joinery", "steward"] : names;
    checkManifests(candidate.snapshot, selected, scratch, env, { candidate: true });
    if (previous) checkManifests(previous.snapshot, names, scratch, env, { candidate: false });
    const install = prepareInstall(scratch, env);
    installPreviews(install, consumer, candidate, selected);
    const mismatches = [];
    for (const [file, member] of stewardData) {
      const installed = readFileSync(join(consumer, "node_modules/@pi-alehouse/steward", member));
      if (!installed.equals(readFileSync(join(repo, file)))) mismatches.push(member);
    }
    assert(
      !mismatches.length,
      `Installed Steward data differs from source: ${mismatches.join(", ")}`,
    );

    if (!delegation) {
      const hearth = join(scratch, "hearth-consumer");
      installPreviews(install, hearth, candidate, ["hearth"]);
      process.stdout.write(checkHearthInstall(hearth, env, childTimeoutMs));

      const joinery = join(scratch, "joinery-consumer");
      installPreviews(install, joinery, candidate, ["joinery"]);
      const panels = prepareJoineryConsumer(joinery, env, childTimeoutMs);
      process.stdout.write(panels.formatOutput);
      process.stdout.write(checkJoineryPanels(panels));

      // Neither the other products nor Pi's own dependencies should satisfy plugin imports.
      const standalone = join(scratch, "lantern-consumer");
      const host = join(scratch, "lantern-host");
      mkdirSync(host);
      installPreviews(install, standalone, candidate, ["joinery", "lantern"]);
      stageHostDependencies(host, hostPins);
      process.stdout.write(checkLanternInstall(standalone, host, env, childTimeoutMs));
    }

    const builds = { candidate, previous };
    const switchConsumers = switchSources.map((source) => {
      const dir = join(scratch, `${source}-consumer`);
      installPreviews(install, dir, builds[source], names);
      return dir;
    });
    if (previous)
      for (const [name, { sha256 }] of previous.digests)
        console.log(`previous: ${sha256}  ${name}`);

    const copied = stageHostDependencies(consumer, hostPins);
    const guard = "product-offline-guard.mjs";
    copyFileSync(join(import.meta.dirname, guard), join(consumer, guard));
    const smoke = join(consumer, "product-smoke.mjs");
    if (!delegation) copyFileSync(join(import.meta.dirname, "product-smoke.mjs"), smoke);
    const fixture = delegation ? "steward-plugin-consumer.mjs" : "steward-host-consumer.mjs";
    const support = [
      fixture,
      "controlled-provider.mjs",
      delegation ? "pi-jsonl.mjs" : "delegated-usage-consumer.mjs",
    ];
    for (const file of support)
      copyFileSync(join(repo, "test/support", file), join(consumer, file));
    const label = delegation ? "Steward plugin delegation" : "Installed Pi product smoke";
    const stdout = run(
      label,
      process.execPath,
      [delegation ? join(consumer, fixture) : smoke, ...switchConsumers],
      workspace,
      env,
    );
    if (delegation)
      assert.match(stdout, /^Installed Steward plugin:/m, "Incomplete CLI delegation check");
    else {
      assert.match(stdout, /^Pi plugin replacement and removal passed$/m);
      if (previous) assert.match(stdout, /^Pi plugin upgrade and removal passed$/m);
      assert.match(stdout, /^Installed Steward \+ Lantern:/m, "Missing delegated usage check");
    }
    for (const [name, { sha256 }] of candidate.digests) console.log(`${sha256}  ${name}`);
    process.stdout.write(stdout);
    if (delegation) {
      for (const [scenario, marker] of [
        ["runs", /^Installed Steward Runs:/m],
        ["save", /^Installed Steward fullscreen saves:/m],
      ]) {
        const script = `steward-${scenario}-consumer.mjs`;
        copyFileSync(join(import.meta.dirname, script), join(consumer, script));
        const agent = join(env.HOME, scenario, "agent");
        const project = join(env.HOME, scenario, "project");
        mkdirSync(agent, { recursive: true });
        mkdirSync(project);
        const output = run(
          `Installed Steward ${scenario}`,
          process.execPath,
          ["--import", join(consumer, guard), join(consumer, script)],
          project,
          { ...env, PI_CODING_AGENT_DIR: agent },
        );
        assert.match(output, marker, `Incomplete Steward ${scenario} check`);
        process.stdout.write(output);
      }
    } else {
      // Verify the Node types pin and stage any missing compile-only inputs after runtime.
      stageHostDependencies(consumer, { "@types/node": devDependencies["@types/node"] }, copied);
      const types = run(
        "Installed Steward host declarations",
        process.execPath,
        [join(repo, "test/support/steward-host-types.mjs")],
        consumer,
        env,
      );
      assert.match(
        types,
        /^Installed Hearth and Steward host types,/m,
        "Incomplete host type check",
      );
      process.stdout.write(types);
    }
    console.log(`${label} passed on Pi ${hostPins[pi]} (Node ${process.versions.node})`);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    checkProducts(process.argv.slice(2));
  } catch (error) {
    console.error(`check-products: ${error.message}`);
    process.exitCode = 1;
  }
}
