import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const child = join(import.meta.dirname, "offline-sdk-child.mjs");

// A caller's environment cannot opt into running destructive fixtures in place.
export function offlineSdkSuite(file, name, registerCases, timeout = 30_000) {
  if (process.argv[1] === child) {
    assert.equal(process.argv[2], file);
    return registerCases();
  }
  test(`${name} with the offline pinned SDK`, (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "alehouse-sdk-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = (name) => {
      const path = join(root, name);
      mkdirSync(path);
      return path;
    };
    const result = spawnSync(process.execPath, [child, file], {
      cwd: dir("workspace"),
      env: {
        HOME: dir("home"),
        PATH: dir("empty-path"),
        XDG_CONFIG_HOME: dir("config"),
        XDG_CACHE_HOME: dir("cache"),
        XDG_DATA_HOME: dir("data"),
        XDG_STATE_HOME: dir("state"),
        XDG_RUNTIME_DIR: dir("runtime"),
        TMPDIR: dir("tmp"),
        PI_CODING_AGENT_DIR: dir("agent"),
        PI_CODING_AGENT_SESSION_DIR: dir("sessions"),
        PI_OFFLINE: "1",
      },
      encoding: "utf8",
      timeout,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}
