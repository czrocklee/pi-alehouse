import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { piVersion } from "../../support/pi-baseline.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const products = ["hearth", "joinery", "lantern", "steward"];
/** Every shape a Pi version label takes in this repository's prose. A label
 * must equal the root devDependency pin; a new label shape extends this list,
 * not the pin. */
const labelShapes = [
  /\bPi (\d+\.\d+\.\d+)/g,
  /\bpi-tui (\d+\.\d+\.\d+)/g,
  /\bPi TUI (\d+\.\d+\.\d+)/g,
  /`@earendil-works\/\*` `(\d+\.\d+\.\d+)`/g,
  /`@earendil-works\/pi-coding-agent` (\d+\.\d+\.\d+)/g,
  /`pi-tui` `(\d+\.\d+\.\d+)`/g,
];
const roots = ["AGENTS.md", "README.md", "docs", "packages", "src", "scripts", "test", "examples"];
const isText = (name) => /\.(md|ts|mjs)$/.test(name);

function textFiles() {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules" && entry.name !== "dist") walk(path);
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
  const devDependencies = JSON.parse(
    readFileSync(join(repo, "package.json"), "utf8"),
  ).devDependencies;
  for (const name of [
    "@earendil-works/pi-ai",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-tui",
  ])
    assert.equal(devDependencies[name], piVersion, `${name} must move in lockstep`);
});

test("product peers name the pinned Pi exactly", () => {
  for (const product of products) {
    const manifest = JSON.parse(
      readFileSync(join(repo, "packages", product, "package.json"), "utf8"),
    );
    for (const [name, range] of Object.entries(manifest.peerDependencies ?? {}))
      if (name.startsWith("@earendil-works/"))
        assert.equal(range, piVersion, `${product} peer ${name}`);
  }
});

test("every Pi version label in the repository names the pinned baseline", () => {
  const stale = [];
  let labels = 0;
  for (const path of textFiles()) {
    const text = readFileSync(path, "utf8");
    for (const shape of labelShapes) {
      let match;
      while ((match = shape.exec(text))) {
        labels++;
        if (match[1] !== piVersion)
          stale.push(`${relative(repo, path)}: ${JSON.stringify(match[0])}`);
      }
    }
  }
  assert.deepEqual(
    stale,
    [],
    "stale Pi version labels: re-sweep them to the root devDependency pin",
  );
  // A rewording that removes every label would silence the shapes above;
  // lowering this floor is a deliberate act, not a side effect.
  assert.ok(
    labels >= 30,
    `only ${labels} labels matched; rewording prose that carries labels must update this floor knowingly`,
  );
});
