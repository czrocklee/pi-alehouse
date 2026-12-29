import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";
import {
  assertNoAmbientModules,
  offlineNpmOptions,
  previewEnvironment,
} from "../../scripts/preview-workspace.mjs";

export const repo = realpathSync(join(import.meta.dirname, "../.."));

export function inside(directory, file) {
  const path = relative(directory, file);
  return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

export function run(command, args, cwd, env, timeout = 30_000) {
  const result = spawnSync(command, args, { cwd, env, encoding: "utf8", timeout });
  assert.equal(
    result.status,
    0,
    `${command} ${args.join(" ")}\n${result.error ?? ""}\n${result.stdout}${result.stderr}`,
  );
  assert.ifError(result.error);
  return result.stdout;
}

export function packageScratch(t, product, prefix = tmpdir()) {
  const temporary = mkdtempSync(join(prefix, `alehouse-${product}-package-`));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  return realpathSync(temporary);
}

export function packageEnvironment(scratch) {
  const env = previewEnvironment(scratch);
  return {
    ...env,
    PI_CODING_AGENT_DIR: join(env.HOME, "agent"),
    PI_OFFLINE: "1",
    TMPDIR: scratch,
  };
}

export function offlineNpm(scratch, env, cwd = scratch, timeout) {
  const options = offlineNpmOptions(scratch);
  const npm = process.env.npm_execpath;
  return (command, ...args) =>
    run(
      npm ? process.execPath : "npm",
      [...(npm ? [npm] : []), command, ...options, ...args],
      cwd,
      env,
      timeout,
    );
}

export function packageConsumer(scratch, env, flags = [], timeout) {
  const consumer = join(scratch, "consumer");
  mkdirSync(consumer);
  writeFileSync(join(consumer, "package.json"), '{"private":true,"type":"module"}\n');
  const npm = offlineNpm(scratch, env, consumer, timeout);
  function packMany(...stages) {
    const packed = JSON.parse(
      npm("pack", ...flags, "--json", "--pack-destination", scratch, ...stages),
    );
    assert.equal(packed.length, stages.length);
    assert.equal(new Set(packed.map(({ filename }) => filename)).size, stages.length);
    return stages.map((stage) => {
      const { name, version } = JSON.parse(readFileSync(join(stage, "package.json"), "utf8"));
      const archive = packed.find((item) => item.name === name && item.version === version);
      assert(archive, `npm pack did not report ${name}@${version}`);
      const { filename } = archive;
      assert.equal(basename(filename), filename);
      assert.equal(filename, `${name.replace(/^@/u, "").replace("/", "-")}-${version}.tgz`);
      return join(scratch, filename);
    });
  }
  return {
    consumer,
    packMany,
    pack: (stage) => packMany(stage)[0],
    install: (...args) => npm("install", ...flags, ...args),
  };
}

// Source packaging builds its own archive. The product gate instead supplies a
// verified one; both check the same isolated install before adding host inputs.
export function packLibrary(t, product) {
  const tmp = realpathSync(tmpdir());
  const prefix = inside(repo, tmp) ? realpathSync("/tmp") : tmp;
  assert(!inside(repo, prefix), "consumer must be outside the checkout");
  assertNoAmbientModules(prefix);
  const scratch = packageScratch(t, product, prefix);
  const stage = join(scratch, "stage");
  const env = packageEnvironment(scratch);
  mkdirSync(env.PI_CODING_AGENT_DIR, { recursive: true });
  const timeout = 120_000;
  const { consumer, pack, install } = packageConsumer(
    scratch,
    env,
    ["--no-audit", "--no-fund"],
    timeout,
  );
  run(process.execPath, ["scripts/stage-package.mjs", product, stage], repo, env, timeout);
  const tarball = pack(stage);
  const members = run("tar", ["-tzf", tarball], scratch, env, timeout).trimEnd().split("\n");
  rmSync(stage, { recursive: true });
  install("--omit=dev", tarball);
  return { consumer, env, timeout, members };
}

export function checkLibraryPackage(consumer, product) {
  const name = `@pi-alehouse/${product}`;
  const modules = join(consumer, "node_modules");
  const directory = join(modules, name);
  assert.equal(realpathSync(directory), directory, "installed from the tarball, not a link");
  const { packages } = JSON.parse(readFileSync(join(consumer, "package-lock.json"), "utf8"));
  assert.deepEqual(Object.keys(packages).sort(), ["", `node_modules/${name}`]);
  assert.deepEqual(
    readdirSync(modules).filter((entry) => !entry.startsWith(".")),
    ["@pi-alehouse"],
  );
  assert.deepEqual(readdirSync(join(modules, "@pi-alehouse")), [product]);
  for (const item of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    assert.notEqual(item.name, "node_modules", `Nested dependencies in ${item.parentPath}`);
    assert(!item.isSymbolicLink(), `Unexpected link: ${join(item.parentPath, item.name)}`);
  }
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  assert.equal(manifest.name, name);
  assert.equal(manifest.version, "0.1.0-preview.0");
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
    assert(!Object.hasOwn(manifest, key), `unexpected manifest field: ${key}`);
  return manifest;
}
