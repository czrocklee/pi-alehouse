// Ajv is only for offline editor-schema checks, never a product dependency.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const require = createRequire(import.meta.url);
const { packages } = JSON.parse(readFileSync(new URL("package-lock.json", root), "utf8"));
function lockedPackage(name, version) {
  const path = Object.keys(packages).find(
    (key) => key.split("node_modules/").at(-1) === name && packages[key].version === version,
  );
  if (!path) throw new Error(`Missing design-test input in lockfile: ${name}@${version}`);
  const dir = fileURLToPath(new URL(path, root));
  const manifest = require(`${dir}/package.json`);
  if (manifest.name !== name || manifest.version !== version)
    throw new Error(`Expected installed design-test input ${name}@${version} at ${path}`);
  return require(dir);
}

export const Ajv = lockedPackage("ajv", "6.15.0");
