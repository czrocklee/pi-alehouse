#!/usr/bin/env node
// Check the shared and Joinery JS/declaration pairs and standalone plugin
// TypeScript entries without emitting anything or filtering diagnostics.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
if (args.length > 1 || args[0]?.startsWith("-") || args[0] === "") {
  console.error("Usage: node scripts/checks/check-pi-types.mjs [checkout]");
  process.exit(1);
}
const cwd = resolve(args[0] ?? ".");
const tsc = join(cwd, "node_modules/typescript/bin/tsc");
if (!existsSync(tsc))
  throw new Error("Missing checkout-local TypeScript compiler. Run npm ci first.");
const run = (...args) => execFileSync(process.execPath, args, { cwd, stdio: "inherit" });
run("test/support/shared-library-types.mjs");
// Lantern is independently staged outside the root tsconfig build.
run(tsc, "-p", "packages/lantern/tsconfig.json", "--noEmit");
