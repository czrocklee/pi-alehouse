import { execFileSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { stewardData } from "../checks/steward-artifact.mjs";

if (process.argv.length > 2) {
  console.error("Usage: node scripts/build/index.mjs");
  process.exit(1);
}

const packageRoot = fileURLToPath(new URL("../../", import.meta.url));

function copyCheckedLeaves(sourceDir, compiled) {
  const destination = join(compiled, sourceDir);
  mkdirSync(destination, { recursive: true });
  for (const entry of readdirSync(join(packageRoot, sourceDir), { withFileTypes: true })) {
    if (!entry.isFile()) {
      throw new Error(`Unexpected source alias: ${sourceDir}/${entry.name}`);
    }
    if (entry.name.endsWith(".mjs") || entry.name.endsWith(".d.mts")) {
      copyFileSync(
        join(packageRoot, sourceDir, entry.name),
        join(destination, entry.name),
        constants.COPYFILE_EXCL,
      );
    }
  }
}

// Deterministic and offline. Publish disposable compiler output into dist/ only
// after source compilation and leaf checks succeed; never mutate installs.
const scratch = mkdtempSync(join(packageRoot, ".build-"));
try {
  const compiled = join(scratch, "dist");
  execFileSync(
    process.execPath,
    [
      join(packageRoot, "node_modules/typescript/bin/tsc"),
      "-p",
      join(packageRoot, "tsconfig.json"),
      "--outDir",
      compiled,
    ],
    { stdio: "inherit" },
  );
  copyCheckedLeaves("src/shared", compiled);
  // Keep Joinery's JS leaves and checked declarations next to its compiled controls.
  copyCheckedLeaves("packages/joinery/internal", compiled);
  for (const [file] of stewardData) {
    const destination = join(compiled, file);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(join(packageRoot, file), destination, constants.COPYFILE_EXCL);
  }
  const dist = join(packageRoot, "dist");
  if (lstatSync(dist, { throwIfNoEntry: false })) {
    renameSync(dist, join(scratch, "previous-dist"));
  }
  renameSync(compiled, dist);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
