// Maintainer smoke for the four private previews.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  copyFileSync,
  cpSync,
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
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assertHearthPeers, checkHearthInstall } from "../../test/support/hearth-install.mjs";
import { checkLanternInstall } from "../../test/support/lantern-install.mjs";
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
const inside = (parent, path) => path === parent || path.startsWith(parent + sep);
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const manifest = (path) => join(path, "package.json");
// Both plugins use the root YAML pin; Pi's own dependencies come from the lockfile.
const { dependencies, devDependencies } = readJson(manifest(repo));
const yamlVersion = dependencies.yaml;
// pi-agent-core is not a root devDependency; it is a dependency of the
// pinned Pi, read from the committed lockfile so the script loads without
// node_modules.
const lockedPi = readJson(join(repo, "package-lock.json")).packages[`node_modules/${pi}`];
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

// Copy only the requested lock-matched closure, preserving nested versions.
// Do not copy the full development node_modules, a prior trial, or symlink
// anything back to the checkout.
function stageDependencies(consumer, locked, pins, copied) {
  const modules = join(repo, "node_modules");
  function copyPackage(source, name) {
    if (copied.has(source)) return;
    const { version, dependencies, optionalDependencies, peerDependencies, peerDependenciesMeta } =
      readJson(manifest(source));
    assert(
      !name.startsWith("@pi-alehouse/") &&
        !["pi-web-access", "@gotgenes/pi-permission-system"].includes(name),
      `Unexpected host dependency: ${name}`,
    );
    assert.equal(realpathSync(source), source, `Not a physical development dependency: ${source}`);
    const key = relative(repo, source);
    assert(
      locked[key] && !locked[key].link && locked[key].version === version,
      `Not a locked development dependency: ${key} (run npm ci --ignore-scripts)`,
    );
    copied.add(source);
    // Plugin installs supply root YAML; a separate Pi host starts empty.
    const target = join(consumer, key);
    if (key === "node_modules/yaml" && existsSync(target)) {
      assert.equal(readJson(manifest(target)).version, version);
    } else {
      cpSync(source, target, {
        recursive: true,
        force: false,
        errorOnExist: true,
        filter(path) {
          if (path === join(source, "node_modules")) return false;
          assert(!lstatSync(path).isSymbolicLink(), `Unexpected dependency symlink: ${path}`);
          return true;
        },
      });
    }
    const fromSource = createRequire(manifest(source));
    const searchPaths = fromSource.resolve.paths("alehouse-product-dependency");
    for (const dep of Object.keys({
      ...dependencies,
      ...optionalDependencies,
      ...peerDependencies,
    })) {
      const installed = searchPaths
        .map((path) => join(path, dep))
        .find((path) => inside(modules, path) && existsSync(manifest(path)));
      if (installed) copyPackage(installed, dep);
      else
        assert(
          Object.hasOwn(optionalDependencies ?? {}, dep) || peerDependenciesMeta?.[dep]?.optional,
          `Missing ${dep} for ${key} (run npm ci --ignore-scripts)`,
        );
    }
  }
  for (const [name, pin] of Object.entries(pins)) {
    const source = join(modules, name);
    assert.equal(readJson(manifest(source)).version, pin, `Pin for ${name}`);
    copyPackage(source, name);
  }
}

function prepareInstall(scratch, env, locked) {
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
  npm(scratch, "pack", options, "--pack-destination", scratch, yaml);
  return (consumer, hearthOnly, ...archives) => {
    writeFileSync(manifest(consumer), '{"private":true,"type":"module"}\n', { flag: "wx" });
    // Hearth alone gets an empty cache and normal peer resolution, not the plugins' YAML.
    if (hearthOnly)
      return npm(consumer, "install", offlineNpmOptions(consumer), "--omit=dev", ...archives);
    const yamlTarball = join(scratch, `yaml-${yamlVersion}.tgz`);
    npm(consumer, "install", options, "--legacy-peer-deps", "--omit=dev", yamlTarball, ...archives);
  };
}

function installPreviews(install, consumer, snapshot, digests, env, selected) {
  const hearthOnly = selected.length === 1 && selected[0] === "hearth";
  // Allow only the known preview dependency edges before npm sees the inputs.
  for (const product of selected) {
    const tarball = join(snapshot, archiveName(product));
    const pkg = JSON.parse(
      run(
        `Reading ${archiveName(product)}`,
        "tar",
        ["-xOzf", tarball, "package/package.json"],
        consumer,
        env,
      ),
    );
    assert.equal(pkg.name, `@pi-alehouse/${product}`);
    assert.equal(pkg.version, version);
    assert.equal(pkg.private, true);
    assert.equal(pkg.scripts, undefined, `${pkg.name} must not ship lifecycle hooks`);
    assert.deepEqual(pkg.dependencies ?? {}, products[product], `${pkg.name} dependencies`);
    if (product === "steward") assertStewardEntrypoints(pkg);
    if (hearthOnly) assertHearthPeers(pkg);
    for (const field of ["optionalDependencies", "bundleDependencies", "bundledDependencies"])
      assert.equal(pkg[field], undefined, `${pkg.name} must not declare ${field}`);
  }
  install(consumer, hearthOnly, ...selected.map((name) => join(snapshot, archiveName(name))));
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

function checkProducts(args) {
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
    for (const dir of [env.PI_CODING_AGENT_DIR, consumer, workspace, env.TMPDIR])
      mkdirSync(dir, { recursive: true });
    const input = paths.at(-1) ?? join(scratch, "packed");
    if (!paths.length)
      run(
        "Packing previews once",
        process.execPath,
        [join(repo, "scripts/pack-previews.mjs"), input],
        scratch,
        env,
      );
    const snapshot = join(scratch, "verified");
    const digests = snapshotPreviews(input, snapshot);
    const initial = upgrade ? join(scratch, "previous") : snapshot;
    const before = upgrade ? snapshotPreviews(paths[0], initial) : digests;
    if (upgrade)
      assert.notDeepEqual(
        before,
        digests,
        "Cannot check an upgrade with identical preview archives",
      );

    // The earlier build has its own source inventory. Always check this build's
    // exact closure, including in paired runs, before installing either set.
    const steward = join(snapshot, archiveName("steward"));
    assertStewardTarball(run("Listing Steward tarball", "tar", ["-tzf", steward], consumer, env));
    const locked = readJson(join(repo, "package-lock.json")).packages;
    const install = prepareInstall(scratch, env, locked);
    const selected = delegation ? ["hearth", "joinery", "steward"] : names;
    installPreviews(install, consumer, snapshot, digests, env, selected);
    const mismatches = [];
    for (const [file, member] of stewardData) {
      const installed = readFileSync(join(consumer, "node_modules/@pi-alehouse/steward", member));
      if (!installed.equals(readFileSync(join(repo, file)))) mismatches.push(member);
    }
    assert(
      !mismatches.length,
      `Installed Steward data differs from source: ${mismatches.join(", ")}`,
    );

    const first = join(scratch, "first-consumer");
    if (!delegation) {
      const hearth = join(scratch, "hearth-consumer");
      mkdirSync(hearth);
      installPreviews(install, hearth, snapshot, digests, env, ["hearth"]);
      process.stdout.write(checkHearthInstall(hearth, env, childTimeoutMs));

      // Neither the other products nor Pi's own dependencies should satisfy plugin imports.
      const standalone = join(scratch, "lantern-consumer");
      const host = join(scratch, "lantern-host");
      mkdirSync(standalone);
      mkdirSync(host);
      installPreviews(install, standalone, snapshot, digests, env, ["joinery", "lantern"]);
      stageDependencies(host, locked, hostPins, new Set());
      process.stdout.write(checkLanternInstall(standalone, host, env, childTimeoutMs));

      mkdirSync(first);
      installPreviews(install, first, initial, before, env, names);
      if (upgrade)
        for (const [name, { sha256 }] of before) console.log(`previous: ${sha256}  ${name}`);
    }
    const copied = new Set();
    stageDependencies(consumer, locked, hostPins, copied);
    for (const file of ["product-smoke.mjs", "product-offline-guard.mjs"])
      copyFileSync(join(import.meta.dirname, file), join(consumer, file));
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
      delegation ? [join(consumer, fixture)] : [join(consumer, "product-smoke.mjs"), first],
      workspace,
      env,
    );
    if (!delegation)
      assert.match(stdout, /^Installed Steward \+ Lantern:/m, "Missing delegated usage check");
    for (const [name, { sha256 }] of digests) console.log(`${sha256}  ${name}`);
    process.stdout.write(stdout);
    if (delegation) {
      for (const scenario of ["runs", "save"]) {
        const script = `steward-${scenario}-consumer.mjs`;
        copyFileSync(join(import.meta.dirname, script), join(consumer, script));
        const agent = join(env.HOME, scenario, "agent");
        const project = join(env.HOME, scenario, "project");
        mkdirSync(agent, { recursive: true });
        mkdirSync(project);
        const output = run(
          `Installed Steward ${scenario}`,
          process.execPath,
          ["--import", join(consumer, "product-offline-guard.mjs"), join(consumer, script)],
          project,
          { ...env, PI_CODING_AGENT_DIR: agent },
        );
        process.stdout.write(output);
      }
    } else {
      console.log(
        `Pi plugin ${upgrade ? "upgrade between builds" : "same-build replacement"} and removal passed`,
      );
      // Verify the Node types pin and stage any missing compile-only inputs after runtime.
      stageDependencies(
        consumer,
        locked,
        { "@types/node": devDependencies["@types/node"] },
        copied,
      );
      const types = run(
        "Installed Steward host declarations",
        process.execPath,
        [join(repo, "test/support/steward-host-types.mjs")],
        consumer,
        env,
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
