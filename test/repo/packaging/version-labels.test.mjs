import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { piVersion } from "../../support/pi-baseline.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const products = ["hearth", "joinery", "lantern", "steward"];
const { dependencies, devDependencies, engines } = JSON.parse(
  readFileSync(join(repo, "package.json"), "utf8"),
);
/** Every shape a Pi version label takes in this repository's prose. A label
 * must equal the root devDependency pin; a new label shape extends this list,
 * not the pin. `\s+` keeps prose wrapped across lines covered. */
const labelShapes = [
  /\bPi\s+(\d+\.\d+(?:\.\d+)?)/g,
  /\bpi-tui\s+(\d+\.\d+(?:\.\d+)?)/g,
  /\bPi TUI\s+(\d+\.\d+(?:\.\d+)?)/g,
  /`@earendil-works\/\*`\s+`(\d+\.\d+\.\d+)`/g,
  /`@earendil-works\/pi-coding-agent`\s+(\d+\.\d+\.\d+)/g,
  /`pi-tui`\s+`(\d+\.\d+\.\d+)`/g,
  /\*\*(\d+\.\d+\.\d+)\*\*/g,
  /blob\/v(\d+\.\d+\.\d+)/g,
];
const roots = [
  "AGENTS.md",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "docs",
  "packages",
  "src",
  "scripts",
  "test",
  "examples",
];
/** `plan` holds dated review records whose labels are facts about the time
 * they were written; retargeting them would falsify that record. */
const skipDirs = new Set(["node_modules", "dist", "plan"]);
const isProse = (name) => /\.(md|ts|mts|mjs)$/.test(name);
const isText = (name) => isProse(name) || /\.(ya?ml|json)$/.test(name);

function textFiles() {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) walk(path);
      } else if (isText(entry.name)) files.push(path);
    }
  };
  for (const root of roots) {
    const path = join(repo, root);
    if (isText(root)) {
      if (existsSync(path)) files.push(path);
    } else walk(path);
  }
  return files;
}

test("the root devDependency is the single Pi pin", () => {
  assert.match(piVersion, /^\d+\.\d+\.\d+$/, "the pin must be a concrete version");
  for (const name of [
    "@earendil-works/pi-ai",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-tui",
  ])
    assert.equal(devDependencies[name], piVersion, `${name} must move in lockstep`);
});

test("the host schema and transcript lexer have matching direct development pins", () => {
  const { packages } = JSON.parse(readFileSync(join(repo, "package-lock.json"), "utf8"));
  for (const [host, name] of [
    ["pi-coding-agent", "typebox"],
    ["pi-tui", "marked"],
  ]) {
    const dependency = packages[`node_modules/@earendil-works/${host}`].dependencies[name];
    assert.match(devDependencies[name], /^\d+\.\d+\.\d+$/);
    assert.equal(devDependencies[name], dependency, `match ${host}'s ${name}`);
    assert.equal(packages[`node_modules/${name}`].version, dependency);
  }
});

test("all products match the supported Node versions and pinned Pi peers", () => {
  assert.match(engines?.node, /\S/, "root manifest must declare Node support");
  for (const product of products) {
    const manifest = JSON.parse(
      readFileSync(join(repo, "packages", product, "package.json"), "utf8"),
    );
    assert.equal(manifest.engines?.node, engines.node, `${product} Node support`);
    for (const [name, range] of Object.entries(manifest.peerDependencies ?? {}))
      if (name.startsWith("@earendil-works/"))
        assert.equal(range, piVersion, `${product} peer ${name}`);
  }
});

test("both plugins and every yaml@ version label use the root dependency", () => {
  assert.match(dependencies.yaml, /^\d+\.\d+\.\d+$/);
  for (const product of ["steward", "lantern"]) {
    const manifest = JSON.parse(
      readFileSync(join(repo, "packages", product, "package.json"), "utf8"),
    );
    assert.equal(manifest.dependencies.yaml, dependencies.yaml, product);
  }
  let labels = 0;
  for (const path of textFiles().filter(isProse)) {
    for (const [, version] of readFileSync(path, "utf8").matchAll(/\byaml@(\d+\.\d+(?:\.\d+)?)/g)) {
      labels++;
      assert.equal(version, dependencies.yaml, relative(repo, path));
    }
  }
  assert.ok(labels > 0, "expected yaml@ version labels");
});

test("every Pi version label in the repository names the pinned baseline", () => {
  const stale = [];
  const shapeCounts = new Map(labelShapes.map((shape) => [shape.source, 0]));
  const covered = new Map();
  const uncovered = [];
  for (const path of textFiles()) {
    const text = readFileSync(path, "utf8");
    for (const shape of labelShapes) {
      let match;
      while ((match = shape.exec(text))) {
        shapeCounts.set(shape.source, shapeCounts.get(shape.source) + 1);
        const ranges = covered.get(path) ?? [];
        ranges.push([match.index, match.index + match[0].length]);
        covered.set(path, ranges);
        if (match[1] !== piVersion)
          stale.push(`${relative(repo, path)}: ${JSON.stringify(match[0])}`);
      }
    }
    // A new label shape must be added while it is still current, not found
    // stale at the next bump: every bare occurrence of the pin in prose sits
    // inside a recognized shape. Manifests and settings legitimately carry
    // bare values and are covered by the peers test instead.
    if (isProse(path)) {
      let index = -1;
      while ((index = text.indexOf(piVersion, index + 1)) !== -1) {
        const inShape = (covered.get(path) ?? []).some(
          ([start, end]) => index >= start && index < end,
        );
        if (!inShape) uncovered.push(`${relative(repo, path)}: bare ${piVersion}`);
      }
    }
  }
  assert.deepEqual(
    stale,
    [],
    "stale Pi version labels: re-sweep them to the root devDependency pin",
  );
  assert.deepEqual(
    uncovered,
    [],
    "Pi version occurrences outside a label shape: add the shape to labelShapes",
  );
  // Every shape must keep at least one label, so a rewording that removes a
  // shape entirely fails here instead of silently narrowing the scan.
  for (const [source, count] of shapeCounts)
    assert.ok(count >= 1, `label shape /${source}/ has no matches left`);
});
