import { writeFileSync } from "node:fs";
import { join } from "node:path";

// Start from an allowlist, not the caller's npm, Pi or shell configuration.
export function previewEnvironment(scratch) {
  const home = join(scratch, "home");
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: home,
    TMPDIR: join(scratch, "tmp"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    // Do not let an npm shim bootstrap itself over the network either.
    COREPACK_ENABLE_NETWORK: "0",
  };
}

/** Prepare once per scratch directory. Reuse these flags for pack and install. */
export function offlineNpmOptions(scratch) {
  const user = join(scratch, "user.npmrc");
  const global = join(scratch, "global.npmrc");
  for (const file of [user, global]) writeFileSync(file, "", { flag: "wx" });
  return [
    "--offline",
    "--ignore-scripts",
    "--workspaces=false",
    "--no-update-notifier",
    "--userconfig",
    user,
    "--globalconfig",
    global,
    "--cache",
    join(scratch, "npm-cache"),
  ];
}
