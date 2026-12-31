// Run in check-products' private installation, with a fresh Pi directory and project.
import assert from "node:assert/strict";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import * as ai from "@earendil-works/pi-ai";
import * as sdk from "@earendil-works/pi-coding-agent";
import { TuiAltScreen, stripTerminalSequences } from "@earendil-works/pi-tui";
import { controlledProvider } from "./controlled-provider.mjs";

// InteractiveMode passes this reference to widgets. Focus reports reach the renderer behind it.
const { createInteractiveTuiReference } = await import(
  new URL(
    "modes/interactive/tui-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  )
);

assert.equal(process.env.PI_OFFLINE, "1");
const root = join(process.env.HOME, "save");
const agentDir = join(root, "agent");
const cwd = join(root, "project");
assert.equal(sdk.getAgentDir(), agentDir);
assert.equal(process.cwd(), cwd);
const paths = { G: join(agentDir, "alehouse.yaml"), W: join(cwd, ".pi/alehouse.yaml") };
const shown = { G: "~/save/agent/alehouse.yaml", W: "~/save/project/.pi/alehouse.yaml" };
const preset = (name, model) => `      ${name}:
        version: fixture-v1
        slots:
${[1, 2, 3, 4].map((slot) => `          d${slot}: { model: fixture/controlled, effort: off }`).join("\n")}
          d5: { model: ${model}, effort: inherit }
`;
const base = `version: 1
delegation:
  enabled: true # Off is only a session choice
  mode: lead
  models:
    defaultPreset: team
    presets:
${preset("wide", "fixture/original")}`;
const expected = {
  G: `${base}${preset("team", "fixture/controlled")}  roles:
    tester: { description: Check tests, instructions: Report test results., tools: [] }
`,
  W: `${base}ui: { borderLabels: true }\n`,
};
const stamps = {};
function fileStamp(path) {
  const { dev, ino, mtimeNs, ctimeNs } = fs.lstatSync(path, { bigint: true });
  return { dev, ino, mtimeNs, ctimeNs };
}

// An ordinary rewrite of identical bytes must stand out even on a coarse clock.
function armNoWriteCheck(key) {
  fs.utimesSync(paths[key], 0, 0);
  stamps[key] = fileStamp(paths[key]);
  assert.equal(stamps[key].mtimeNs, 0n, paths[key]);
}

fs.mkdirSync(dirname(paths.W));
for (const [key, path] of Object.entries(paths)) {
  fs.writeFileSync(path, expected[key], { flag: "wx" });
  armNoWriteCheck(key);
}

function checkFiles(saved) {
  for (const [key, path] of Object.entries(paths)) {
    assert.equal(fs.readFileSync(path, "utf8"), expected[key], path);
    const current = fileStamp(path);
    if (key === saved) {
      // An in-place save may change this file's timestamps, not its identity.
      assert.equal(current.dev, stamps[key].dev, path);
      assert.equal(current.ino, stamps[key].ino, path);
    } else assert.deepEqual(current, stamps[key], path);
    assert.deepEqual(
      fs.readdirSync(dirname(path)).filter((file) => file.startsWith("alehouse.yaml")),
      ["alehouse.yaml"],
    );
  }
}

function fullscreen() {
  let input;
  let output = "";
  const terminal = {
    columns: 112,
    rows: 40,
    start(onData) {
      input = onData;
    },
    stop() {},
    write(data) {
      output += data;
    },
    showCursor() {},
    hideCursor() {},
  };
  const tui = new TuiAltScreen(terminal, false);
  const editorKeys = [];
  const editor = {
    render: () => [">"],
    invalidate() {},
    getText: () => "",
    setText() {},
    handleInput: (data) => editorKeys.push(data),
  };
  function mount(component) {
    tui.setLayoutRoot(component);
    tui.setFocus(component);
  }
  mount(editor);
  tui.start();
  function select(title, options) {
    return new Promise((resolve) => {
      const close = (answer) => {
        selector.dispose();
        mount(editor);
        resolve(answer);
      };
      const selector = new sdk.ExtensionSelectorComponent(title, options, close, close);
      mount(selector);
    });
  }
  async function paint(...keys) {
    output = "";
    for (const key of keys) input(key);
    tui.renderNow();
    await tick(); // Steward verifies the composed screen after Pi's terminal write.
    return tui.getScreenLines().map(stripTerminalSequences).join("\n");
  }
  return {
    tui,
    terminal,
    select,
    paint,
    input,
    editorKeys,
    written: () => stripTerminalSequences(output),
  };
}

sdk.initTheme("dark", false);
async function withSession(projectTrusted, run) {
  const resizeListeners = process.stdout.listenerCount("resize");
  const provider = controlledProvider(ai);
  const modelRuntime = await sdk.ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(),
    modelsPath: null,
    modelsStore: new ai.InMemoryModelsStore(),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const [parent] = provider.config.models;
  modelRuntime.registerProvider("fixture", {
    ...provider.config,
    models: [parent, { ...parent, id: "user" }, { ...parent, id: "project" }],
  });
  const settingsManager = sdk.SettingsManager.inMemory(
    {
      packages: [join(import.meta.dirname, "node_modules/@pi-alehouse/steward")],
      cacheWarming: "off",
    },
    { projectTrusted },
  );
  const { session, extensionsResult } = await sdk.createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model: modelRuntime.getModel("fixture", "controlled"),
    settingsManager,
    sessionManager: sdk.SessionManager.inMemory(cwd),
  });
  const runner = session.extensionRunner;
  const screen = fullscreen();
  const { tui, paint, select } = screen;
  const reference = createInteractiveTuiReference(() => tui);
  const errors = [];
  const notices = [];
  const theme = runner.getUIContext().theme;
  try {
    assert.deepEqual(extensionsResult.errors, []);
    await session.bindExtensions({
      mode: "tui",
      onError: (error) => errors.push(error),
      uiContext: {
        theme,
        select,
        setWidget(_key, factory) {
          factory?.(reference, theme);
        },
        setStatus() {},
        notify: (message, level) => notices.push({ message, level }),
      },
    });
    function notice(level) {
      assert.equal(notices.length, 1, JSON.stringify(notices));
      const actual = notices.shift();
      assert.equal(actual.level, level, actual.message);
      return actual.message;
    }
    async function toggle() {
      await runner.getShortcuts({}).get("alt+s").handler(runner.createContext());
      return paint();
    }
    async function open() {
      assert.match(await toggle(), /Delegation/);
    }
    await session.prompt("/alehouse-delegation --status tester");
    await run({ ...screen, runner, settingsManager, toggle, open, notice, status: notice("info") });
  } finally {
    try {
      await runner.emit({ type: "session_shutdown", reason: "quit" });
    } finally {
      session.dispose();
      tui.stop({ preserveScreen: true });
    }
  }
  assert.equal(process.stdout.listenerCount("resize"), resizeListeners, "leaked resize listener");
  assert.deepEqual(errors, []);
  assert.deepEqual(notices, []);
  assert.deepEqual(provider.requests, []);
  checkFiles();
}

async function editRouting({ status, open, paint }, mode, model) {
  assert.match(status, /Session choice: On · mode: lead/);
  assert.match(status, /tester: team \(default\)/);
  assert.match(status, /^ {2}d5: "fixture\/controlled" · inherit → off$/mu);
  await open();
  await paint(mode === "supervisor" ? "\x1b[C" : "\x1b[D");
  assert.match(await paint("O"), /● Off/);
  await paint("\x1b[A");
  await paint("\r");
  await paint("E");
  await paint("M");
  await paint(...model);
  await paint("\r");
  await paint("\x1b[C");
  await paint("\t");
  checkFiles();
}

async function coverDestination({ tui, paint }, key, sameTurn) {
  const row = tui.getScreenLines().findIndex((line) => line.includes(shown[key]));
  const cover = tui.showOverlay(
    { render: () => ["Covered"], invalidate() {} },
    { row, col: 3, width: 7, nonCapturing: true },
  );
  tui.renderNow();
  const covered = stripTerminalSequences(tui.getScreenLines()[row]);
  assert(covered.includes("Covered") && !covered.includes(shown[key]), covered);
  // Remove the cover either before or after Steward checks the committed frame.
  if (!sameTurn) await tick();
  cover.hide();
  await paint(); // Enter during a pending paint would be refused even without the cover.
}

async function checkSave(key, mode, model) {
  await withSession(true, async (host) => {
    const { paint, terminal, notice, settingsManager } = host;
    await editRouting(host, mode, model);

    const override = "Workspace settings still decide: mode, default preset, wide.";
    const changes = [
      shown[key],
      `mode: lead → ${mode}`,
      "default preset: team → wide",
      `wide d5: fixture/original → ${model}`,
      "wide d5 effort: inherit → off",
      ...(key === "G" ? [override] : []),
    ];
    async function checkReview(data, hint) {
      const frame = await paint(data);
      const rows = frame.split("\n");
      const top = rows.findIndex((line) => line.includes("Save delegation settings"));
      const bottom = rows.findIndex((line) => hint.test(line));
      assert(top >= 0 && bottom > top, frame);
      assert.match(host.written(), hint);
      const body = rows.slice(top + 1, bottom).map((line) => {
        const cells = /│ (.*) │/u.exec(line);
        assert(cells, line);
        return cells[1].trimEnd();
      });
      assert.deepEqual(body.filter(Boolean), changes);
      checkFiles();
    }
    const review = () => checkReview(key, /Tab choose Save · Enter\/Esc cancel/);
    const selected = /Tab back · Enter save · Esc cancel/;
    const unseen = /whole review was not on screen/i;
    const interrupted = /interrupted.*press G or W/i;
    async function selectSave() {
      await review();
      await checkReview("\t", selected);
    }
    async function cancel(...keys) {
      assert.doesNotMatch(await paint(...keys), /Save delegation settings/);
      checkFiles();
    }
    async function refuse(reason, ...keys) {
      await cancel(...keys);
      assert.match(notice("warning"), reason);
    }

    await review();
    await cancel("\r");
    await selectSave();
    // Kitty repeats of Tab and Enter must neither change the selection nor confirm it.
    for (const repeat of ["\x1b[9;1:2u", "\x1b[13;1:2u"]) {
      const frame = await paint(repeat);
      checkFiles();
      assert.match(frame, selected);
    }
    await cancel("\x1b");
    await review();
    await refuse(unseen, "\t", "\r"); // No selected frame yet.
    await selectSave();
    host.tui.renderNow(); // The previous proof cannot authorize an identical pending frame.
    await refuse(unseen, "\r");
    await selectSave();
    await refuse(interrupted, "\x1b[O", "\x1b[I", "\r");

    await selectSave();
    const width = terminal.columns;
    terminal.columns--;
    await refuse(/terminal resized/i, "\r");
    // No current frame proves the dock fits when the resized review closes.
    // The editor receives the first key. Request the dock again at 41 columns.
    await paint(key);
    assert.deepEqual(host.editorKeys, [key]);
    checkFiles();
    assert.doesNotMatch(await host.toggle(), /Delegation/);
    terminal.columns = 41;
    await host.open();
    await refuse(unseen, key);
    terminal.columns = width;
    await paint();

    for (const sameTurn of [true, false]) {
      await selectSave();
      await coverDestination(host, key, sameTurn);
      await refuse(unseen, "\r");
    }

    await selectSave();
    const answer = host.runner.getUIContext().select("Interrupt review", ["Dismiss"]);
    assert.match(await paint(), /Interrupt review/);
    host.input("\x1b");
    assert.equal(await answer, undefined);
    await refuse(interrupted, "\r");
    // The selector returns focus to the editor. Reopen the dock for keyboard input.
    assert.doesNotMatch(await host.toggle(), /Delegation/);
    await host.open();
    checkFiles();

    const stale = /settings files changed.*review it again/i;
    for (const [layer, path] of Object.entries(paths)) {
      // Change only the comment's case, keeping inode, byte length and mtime fixed.
      await selectSave();
      const edited = expected[layer].replace(/# [Oo]ff/, (text) =>
        text === "# Off" ? "# off" : "# Off",
      );
      assert.notEqual(edited, expected[layer]);
      fs.writeFileSync(path, edited);
      expected[layer] = edited;
      armNoWriteCheck(layer);
      await refuse(stale, "\r");

      await selectSave();
      const append = "# external edit\n";
      fs.appendFileSync(path, append);
      expected[layer] += append;
      armNoWriteCheck(layer);
      await refuse(stale, "\r");
    }
    await selectSave();
    const replacement = `${paths[key]}.new`;
    fs.writeFileSync(replacement, expected[key], { flag: "wx" });
    fs.renameSync(replacement, paths[key]);
    armNoWriteCheck(key);
    await refuse(/is not the file you reviewed.*review it again/i, "\r");
    if (key === "W") {
      await selectSave();
      settingsManager.setProjectTrusted(false);
      await refuse(/needs a trusted project/i, "\r");
      settingsManager.setProjectTrusted(true);
    }

    await selectSave();
    const saved = await paint("\r");
    assert.doesNotMatch(saved, /Save delegation settings/);
    assert.match(saved, /● Off/);
    assert.equal(notice("info"), `Saved to ${shown[key]}.${key === "G" ? ` ${override}` : ""}`);
    expected[key] = expected[key]
      .replace("mode: lead", `mode: ${mode}`)
      .replace("defaultPreset: team", "defaultPreset: wide")
      .replace("fixture/original, effort: inherit", `${model}, effort: off`);
    checkFiles(key);
    armNoWriteCheck(key);
  });
}

function checkSaved(status, mode, model) {
  assert(status.includes(`Session choice: On · mode: ${mode}`), status);
  assert.match(status, /tester: wide \(default\)/);
  assert(status.split("\n").includes(`  d5: "${model}" · off → off`), status);
}

// Distinct routes make it visible if a fresh Owner reads the wrong layer.
await checkSave("G", "supervisor", "fixture/user");
await withSession(false, async ({ status, open, paint, notice }) => {
  checkSaved(status, "supervisor", "fixture/user");
  await open();
  await paint("\x1b[D");
  assert.doesNotMatch(await paint("W"), /Save delegation settings/);
  assert.match(notice("warning"), /needs Pi to trust it/);
});
await checkSave("W", "manual", "fixture/project");
await withSession(true, async ({ status, open, paint, notice, tui }) => {
  checkSaved(status, "manual", "fixture/project");
  Object.defineProperty(tui, "handleViewportInput", { value: tui.handleViewportInput });
  await open();
  await paint("\x1b[C");
  for (const key of ["G", "W"]) {
    assert.doesNotMatch(await paint(key), /Save delegation settings/);
    assert.equal(
      notice("warning"),
      `Not saved: Terminal focus cannot be observed. Edit ${shown[key]} directly.`,
    );
  }
});
console.log(
  "Installed Steward fullscreen saves: Alt+S, G and W reviews, interruptions, stale settings, trust and fresh session routes (scripted Pi TUI)",
);
