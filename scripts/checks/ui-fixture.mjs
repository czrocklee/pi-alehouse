import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let workspace;

// Use once per process-isolated fixture, before loading extensions or themes.
export function isolateFixtureAgentDir(name = "project") {
  const root = mkdtempSync(join(realpathSync.native(tmpdir()), "alehouse-ui-fixture-"));
  const home = join(root, "home");
  const agentDir = join(root, "agent");
  workspace = join(home, name);
  mkdirSync(workspace, { recursive: true });
  mkdirSync(agentDir);
  Object.assign(process.env, {
    HOME: home,
    PI_CODING_AGENT_DIR: agentDir,
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    XDG_STATE_HOME: join(home, ".local", "state"),
  });
  process.once("exit", () => rmSync(root, { recursive: true, force: true }));
  return agentDir;
}

export function fixtureWorkspace() {
  assert(workspace, "Isolate fixture paths before creating a UI context");
  return workspace;
}

// Like Pi, mounting a same-key widget disposes the old component first. Passing
// undefined clears that key, and does not call a factory or touch the footer.
export function widgetSetter(widgets, tui, theme) {
  return (key, content) => {
    widgets.get(key)?.dispose?.();
    widgets.delete(key);
    if (content !== undefined)
      widgets.set(key, typeof content === "function" ? content(tui, theme) : content);
  };
}

// Settings startup and inspection need lifecycle dispatch, not a synthetic TUI.
export function createUiFixture(mode) {
  const handlers = new Map();
  const commands = new Map();
  const listeners = new Map();
  const ctx = {
    mode,
    hasUI: mode === "tui" || mode === "rpc",
    isIdle: () => true,
    isProjectTrusted: () => true,
    cwd: fixtureWorkspace(),
    ui: {
      notify: (message, level) => assert.fail(`Unexpected ${level} notification: ${message}`),
    },
  };
  const pi = {
    on(event, handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {
        const index = list.indexOf(handler);
        if (index >= 0) list.splice(index, 1);
      };
    },
    registerCommand: (name, command) => commands.set(name, command),
    events: {
      on(event, handler) {
        const list = listeners.get(event) ?? new Set();
        list.add(handler);
        listeners.set(event, list);
        return () => list.delete(handler);
      },
      emit(event, value) {
        for (const handler of listeners.get(event) ?? []) handler(value);
      },
    },
  };
  return {
    pi,
    ctx,
    commands,
    async emit(event) {
      for (const handler of [...(handlers.get(event) ?? [])]) await handler({}, ctx);
    },
  };
}
