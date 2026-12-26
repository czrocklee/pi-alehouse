import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DefaultResourceLoader,
  ExtensionRunner,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const body = "Hello from an independent Pi extension.";
const summary = `Joinery example: ${body}`;

function typecheckExample(scratch, example, joinery) {
  // The SDK types are only visible to this nested consumer, not the runtime fixture.
  const consumer = join(scratch, "typecheck");
  const modules = join(consumer, "node_modules", "@earendil-works");
  const hostModules = realpathSync(join(repo, "node_modules"));
  const sdk = realpathSync(join(hostModules, "@earendil-works/pi-coding-agent"));
  const plugin = join(consumer, "joinery-panel.ts");
  mkdirSync(modules, { recursive: true });
  symlinkSync(sdk, join(modules, "pi-coding-agent"), "dir");
  copyFileSync(example, plugin);

  // Bundler mode checks the host declarations without NodeNext's JSON attribute errors.
  const result = spawnSync(
    process.execPath,
    [
      join(hostModules, "typescript/bin/tsc"),
      "--noEmit",
      "--strict",
      "--module",
      "ESNext",
      "--moduleResolution",
      "Bundler",
      "--target",
      "ES2023",
      "--types",
      "node",
      "--typeRoots",
      join(hostModules, "@types"),
      "--listFiles",
      plugin,
    ],
    { cwd: consumer, encoding: "utf8", timeout: 120_000 },
  );
  // Compiler diagnostics precede the file list; avoid dumping the SDK closure on failure.
  assert.equal(
    result.status,
    0,
    result.error?.message ?? (result.stdout + result.stderr).slice(0, 4096),
  );
  const files = result.stdout
    .trimEnd()
    .split("\n")
    .map((file) => realpathSync(file));
  assert(files.includes(join(joinery, "lib/index.d.ts")), "staged Joinery types");
  assert(
    files.some((file) => file.startsWith(`${sdk}${sep}`)),
    "pinned Pi SDK types",
  );
  for (const file of files) {
    assert(
      file === plugin ||
        file.startsWith(`${joinery}${sep}`) ||
        file.startsWith(`${hostModules}${sep}`),
      `unexpected compiler input: ${file}`,
    );
  }
}

test("the Joinery example typechecks and loads as an independent Pi extension", async (t) => {
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "alehouse-joinery-example-")));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const modules = join(scratch, "node_modules");
  const agentDir = join(scratch, "agent");
  mkdirSync(agentDir);
  mkdirSync(join(modules, "@pi-alehouse"), { recursive: true });
  mkdirSync(join(modules, "@earendil-works"));
  // The packing lane inspects the tarball. Here install the same stage directly
  // and supply only Pi's actual host TUI peer to the runtime fixture.
  const joinery = join(modules, "@pi-alehouse/joinery");
  execFileSync(process.execPath, [join(repo, "scripts/stage-package.mjs"), "joinery", joinery], {
    cwd: scratch,
    env: { HOME: scratch, TMPDIR: scratch, PI_OFFLINE: "1" },
    timeout: 120_000,
  });
  const peer = "@earendil-works/pi-tui";
  symlinkSync(realpathSync(join(repo, "node_modules", peer)), join(modules, peer), "dir");
  const example = join(scratch, "joinery-panel.ts");
  copyFileSync(join(repo, "examples/joinery-panel.ts"), example);
  typecheckExample(scratch, example, joinery);

  const loader = new DefaultResourceLoader({
    cwd: scratch,
    agentDir,
    settingsManager: SettingsManager.inMemory(),
    additionalExtensionPaths: [example],
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    noPromptTemplates: true,
    noContextFiles: true,
  });
  await loader.reload();
  const { extensions, runtime, errors } = loader.getExtensions();
  assert.deepEqual(errors, []);
  const runner = new ExtensionRunner(
    extensions,
    runtime,
    scratch,
    SessionManager.inMemory(scratch),
    {},
  );
  assert.deepEqual(runner.getExtensionPaths(), [example]);
  assert.deepEqual(runner.getAllRegisteredTools(), []);
  assert.deepEqual(
    runner.getRegisteredCommands().map(({ name }) => name),
    ["joinery-panel"],
  );
  const command = runner.getCommand("joinery-panel");
  const runCommand = () => command.handler("", runner.createCommandContext());
  const start = () => runner.emit({ type: "session_start", reason: "startup" });
  const shutdown = () => runner.emit({ type: "session_shutdown", reason: "quit" });
  const handlerErrors = [];
  runner.onError((error) => handlerErrors.push(error));

  // Exercise the real fullscreen renderer without starting a physical terminal or model.
  const terminal = { columns: 80, rows: 24, write() {}, hideCursor() {} };
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  // Stands in for Pi's editor, which has the keyboard by default.
  const root = { render: () => [], invalidate() {}, getText: () => "", setText() {} };
  tui.setLayoutRoot(root);
  tui.setFocus(root);
  tui.requestRender = () => {};
  tui.requestImmediateRender = () => {};
  tui.beforeTerminalStart();
  t.after(() => {
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
  });
  const theme = { fg: (_role, text) => text, bold: (text) => text };
  const widgets = new Map();
  const notifications = [];
  const regular = { mode: "regular" };
  let renderer = regular;
  // Like Pi's stable TUI reference, keep the same host across renderer switches.
  const host = new Proxy(
    {},
    {
      get(_target, key) {
        const value = Reflect.get(renderer, key);
        return typeof value === "function" ? value.bind(renderer) : value;
      },
    },
  );
  let lastFactory;
  const ui = {
    setWidget(key, factory) {
      if (factory) {
        lastFactory = factory;
        widgets.set(key, factory(host, theme));
      } else widgets.delete(key);
    },
    notify: (...notification) => notifications.push(notification),
    setFooter: t.mock.fn(),
    setStatus: t.mock.fn(),
  };
  runner.setUIContext(ui, "tui");
  await start();
  assert.deepEqual(
    [...widgets.values()].map((widget) => widget.render(80)),
    [[]],
  );
  await runCommand();
  assert.deepEqual(notifications, [[summary, "info"]]);
  renderer = tui;
  await runCommand();
  assert.equal(tui.hasOverlay(), true, "the factory's regular host is now fullscreen");
  tui.doRender();
  const screen = tui.getScreenLines().map(stripTerminalSequences).join("\n");
  assert(screen.includes(body));
  assert(screen.includes("Press Esc to close."), "a styled row paints its text");
  tui.handleTerminalInput("\x1b");
  assert.equal(tui.hasOverlay(), false, "the key advertised in the panel closes it");
  await runCommand();
  assert.equal(tui.hasOverlay(), true, "the command reopens a panel dismissed by Escape");
  await runCommand();
  assert.equal(tui.hasOverlay(), false, "the command toggles an open panel closed");
  renderer = regular;
  await runCommand();
  assert.equal(notifications.length, 2, "switching back to regular restores the summary");
  renderer = tui;
  await runCommand();
  assert.equal(tui.hasOverlay(), true, "switching back to fullscreen restores the panel");
  await shutdown();
  assert.equal(tui.hasOverlay(), false);
  assert.equal(tui.getFocusedComponent(), root);
  assert.equal(widgets.size, 0);

  const staleFactory = lastFactory;
  staleFactory(tui, theme);
  await runCommand();
  assert.equal(tui.hasOverlay(), false, "a late widget factory cannot restore a retired host");
  renderer = regular;
  await start();
  staleFactory(tui, theme);
  await runCommand();
  assert.equal(tui.hasOverlay(), false, "the previous session's factory cannot replace a new host");
  await shutdown();

  runner.setUIContext(ui, "rpc");
  await start();
  assert.equal(widgets.size, 0);
  await runCommand();
  await shutdown();
  assert.deepEqual(
    notifications,
    Array.from({ length: 5 }, () => [summary, "info"]),
  );
  assert.equal(ui.setFooter.mock.callCount(), 0);
  assert.equal(ui.setStatus.mock.callCount(), 0);

  runner.setUIContext(undefined, "print");
  const stderr = t.mock.method(console, "error", () => {});
  await start();
  await runCommand();
  await shutdown();
  assert.deepEqual(
    stderr.mock.calls.map(({ arguments: args }) => args),
    [[summary]],
  );
  assert.deepEqual(handlerErrors, []);
});
