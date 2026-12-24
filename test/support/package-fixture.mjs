import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative, sep } from "node:path";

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
  const home = join(scratch, "home");
  return {
    PATH: process.env.PATH,
    HOME: home,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    PI_CODING_AGENT_DIR: join(home, "agent"),
    PI_OFFLINE: "1",
    TMPDIR: scratch,
  };
}

export function offlineNpm(scratch, env, cwd = scratch, timeout) {
  const userConfig = join(scratch, "user.npmrc");
  const globalConfig = join(scratch, "global.npmrc");
  writeFileSync(userConfig, "");
  writeFileSync(globalConfig, "");
  const npm = process.env.npm_execpath;
  return (command, ...args) =>
    run(
      npm ? process.execPath : "npm",
      [
        ...(npm ? [npm] : []),
        command,
        "--ignore-scripts",
        "--offline",
        "--no-update-notifier",
        "--workspaces=false",
        "--userconfig",
        userConfig,
        "--globalconfig",
        globalConfig,
        "--cache",
        join(scratch, "npm-cache"),
        ...args,
      ],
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
  return {
    consumer,
    pack(stage) {
      const [{ filename }] = JSON.parse(
        npm("pack", ...flags, "--json", "--pack-destination", scratch, stage),
      );
      assert.equal(basename(filename), filename);
      return join(scratch, filename);
    },
    install: (...args) => npm("install", ...flags, ...args),
  };
}
