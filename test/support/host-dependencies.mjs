import assert from "node:assert/strict";
import { cpSync, existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { inside, repo } from "./package-fixture.mjs";

const modules = join(repo, "node_modules");
const manifest = (dir) => join(dir, "package.json");
const readPackage = (dir) => JSON.parse(readFileSync(manifest(dir), "utf8"));
const locked = JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8")).packages;

const { devDependencies } = readPackage(repo);
const pi = ["@earendil-works/pi-ai", "@earendil-works/pi-coding-agent"];
const tui = "@earendil-works/pi-tui";
const peers = {
  hearth: [...pi, "typebox"],
  joinery: [tui],
  lantern: [...pi, tui],
  steward: [...pi, tui, "typebox"],
};

export function assertHostPeers(product, manifest) {
  const names = peers[product];
  assert.deepEqual(
    manifest.peerDependencies,
    Object.fromEntries(names.map((name) => [name, devDependencies[name]])),
    `${product} host peers`,
  );
  assert.deepEqual(
    manifest.peerDependenciesMeta,
    Object.fromEntries(names.map((name) => [name, { optional: true }])),
    `${product} host peers must be optional`,
  );
}

// Copy only the requested lock-matched closure, preserving nested versions.
// A consumer can add compile-only inputs after its runtime checks.
export function stageHostDependencies(consumer, pins, copied = new Set()) {
  function copyPackage(source, name) {
    if (copied.has(source)) return;
    const pkg = readPackage(source);
    assert.equal(pkg.name, name, `Unexpected package at ${source}`);
    assert(
      !name.startsWith("@pi-alehouse/") &&
        !["pi-web-access", "@gotgenes/pi-permission-system"].includes(name),
      `Unexpected host dependency: ${name}`,
    );
    assert.equal(realpathSync(source), source, `Not a physical development dependency: ${source}`);
    const key = relative(repo, source);
    assert(
      locked[key] && !locked[key].link && locked[key].version === pkg.version,
      `Not a locked development dependency: ${key} (run npm ci --ignore-scripts)`,
    );
    copied.add(source);
    // Plugin installs supply root YAML; a separate Pi host starts empty.
    const target = join(consumer, key);
    if (key === "node_modules/yaml" && existsSync(target)) {
      assert.equal(readPackage(target).version, pkg.version);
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
    // A dependency may share a name with a builtin, for which paths() returns null.
    const searchPaths = createRequire(manifest(source)).resolve.paths(
      "alehouse-product-dependency",
    );
    for (const dep of Object.keys({
      ...pkg.dependencies,
      ...pkg.optionalDependencies,
      ...pkg.peerDependencies,
    })) {
      const installed = searchPaths
        .map((path) => join(path, dep))
        .find((path) => inside(modules, path) && existsSync(manifest(path)));
      if (installed) copyPackage(installed, dep);
      else
        assert(
          Object.hasOwn(pkg.optionalDependencies ?? {}, dep) ||
            pkg.peerDependenciesMeta?.[dep]?.optional,
          `Missing ${dep} for ${key} (run npm ci --ignore-scripts)`,
        );
    }
  }
  for (const [name, pin] of Object.entries(pins)) {
    const source = join(modules, name);
    assert.equal(readPackage(source).version, pin, `Pin for ${name}`);
    copyPackage(source, name);
  }
  return copied;
}
