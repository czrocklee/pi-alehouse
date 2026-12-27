import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import {
  panelAppearance,
  onPanelAppearanceChange,
  panelChrome,
  applyPanelAppearance,
} from "../../../packages/joinery/controls.ts";
import { isolateFixtureAgentDir, widgetSetter } from "../../../scripts/checks/ui-fixture.mjs";

isolateFixtureAgentDir();
const { ExtensionRunner, SessionManager, createEventBus } =
  await import("@earendil-works/pi-coding-agent");
const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
const { createExtensionRuntime, loadExtensionFromFactory } = await import(
  new URL("core/extensions/loader.js", sdk).href
);
const jiti = createJiti(import.meta.url, { fsCache: false });
const { registerStats } = await jiti.import("../../../packages/lantern/stats.ts");
const { registerMonitoring } = await jiti.import("../../../packages/lantern/monitoring.ts");

const width = 80;
const theme = { fg: (_role, text) => text, bg: (_role, text) => text, bold: String };

function ambient(t, initial) {
  const previous = panelAppearance().borderLabels;
  applyPanelAppearance({ borderLabels: initial });
  t.after(() => applyPanelAppearance({ borderLabels: previous }));
}

test("Joinery's scoped chrome agrees with close and text geometry without changing the shared panel appearance", (t) => {
  ambient(t, false);
  const changed = t.mock.fn();
  t.after(onPanelAppearanceChange(changed));

  for (const [labels, labelY, rows] of [
    [true, 0, 1],
    [false, 1, 3],
    [true, 0, 1],
  ]) {
    const title = panelChrome.titleRows(theme, width, "Title", {
      closable: true,
      borderLabels: labels,
    });
    const hit = panelChrome.closeHit(width, labels);
    const chrome = panelChrome.layout({ framed: true }, labels);
    assert.equal(title.length, rows);
    assert.equal(chrome.top.labelY, labelY);
    assert.equal(chrome.bodyY, rows);
    assert.equal(chrome.rows, 2 * rows);
    assert.equal(hit.y, labelY);
    assert.equal(title[hit.y][hit.x], "✕");
    assert.equal(panelChrome.textRect(width, 12, undefined, labels).y, rows);
    assert.equal(panelChrome.textRect(width, 12, undefined, labels).height, 12 - 2 * rows);
    assert.equal(panelChrome.textRect(width, 12, { bottom: 1 }, labels).height, 11 - rows);
    assert.equal(panelAppearance().borderLabels, false);
  }
  assert.equal(panelChrome.closeHit(width).y, 1);
  assert.equal(changed.mock.callCount(), 0);
});

async function viewHost(t, manager) {
  const runtime = createExtensionRuntime();
  runtime.getThinkingLevel = () => "off";
  const cwd = "/synthetic/lantern-labels";
  const extension = await loadExtensionFromFactory(
    (pi) => {
      registerStats(pi);
      registerMonitoring(pi);
    },
    cwd,
    createEventBus(),
    runtime,
  );
  const runner = new ExtensionRunner([extension], runtime, cwd, manager, {});
  const errors = [];
  runner.onError((error) => errors.push(error));
  const overlays = new Map();
  const widgets = new Map();
  const tui = {
    mode: "fullscreen",
    terminal: { columns: 120, rows: 48 },
    requestRender: t.mock.fn(),
    showOverlay(view, options) {
      let focused = false;
      overlays.set(view, options);
      return {
        hide: () => overlays.delete(view),
        focus: () => {
          focused = true;
        },
        isFocused: () => focused,
      };
    },
  };
  runner.getContextUsageFn = () => ({ tokens: 100, contextWindow: 1000, percent: 10 });
  runner.setUIContext(
    {
      theme,
      setWidget: widgetSetter(widgets, tui, theme),
      setStatus() {},
      notify() {},
    },
    "tui",
  );
  t.after(async () => {
    await runner.emit({ type: "session_shutdown", reason: "quit" });
    assert.deepEqual(errors, []);
    assert.equal(overlays.size, 0);
  });
  const start = () => runner.emit({ type: "session_start", reason: "startup" });
  await start();
  return {
    tui,
    overlays,
    start,
    async open(panel) {
      const name = `alehouse-${panel}`;
      const command = runner.getCommand(name);
      assert.ok(command, `/${name} registered`);
      await command.handler("", runner.createCommandContext());
      assert.equal(overlays.size, 1, `/${name} mounted one overlay`);
      return [...overlays.keys()][0];
    },
  };
}

const titles = {
  stats: /Stats · main session/u,
  context: /Context/u,
  cost: /^(?:╭─|│) Usage · estimated cost /u,
};
function paint(view, name, labels) {
  const lines = view.render(width).map(stripTerminalSequences);
  const hit = panelChrome.closeHit(width, labels);
  assert.match(lines[hit.y], titles[name]);
  assert.equal(lines[hit.y][hit.x], "✕", `${name}, ${labels}: ${lines[hit.y]}`);
  assert.notEqual(lines[1 - hit.y][hit.x], "✕");
  return { lines, hit };
}

function click(view, height, x, y) {
  view.handleMouse({ type: "click", button: "left", width, height, x, y });
}

function expectClose(host, view, name, labels) {
  const { lines, hit } = paint(view, name, labels);
  click(view, lines.length, hit.x, 1 - hit.y);
  assert.ok(host.overlays.has(view), `${name}: wrong label row must not close`);
  click(view, lines.length, hit.x, hit.y);
  assert.ok(!host.overlays.has(view), `${name}: painted close affordance must close`);
}

test("every Lantern panel follows the shared appearance live, in each runner", async (t) => {
  ambient(t, true);
  const changed = t.mock.fn();
  t.after(onPanelAppearanceChange(changed));
  // Same journal identity, independent Pi runners: one process-wide appearance.
  const manager = SessionManager.inMemory("/synthetic/lantern-labels");
  const hosts = [await viewHost(t, manager), await viewHost(t, manager)];

  for (const name of Object.keys(titles)) {
    applyPanelAppearance({ borderLabels: true });
    const views = [];
    for (const host of hosts) views.push(await host.open(name));
    for (const view of views) paint(view, name, true);
    const draws = hosts.map(({ tui }) => tui.requestRender.mock.callCount());
    const before = changed.mock.callCount();
    applyPanelAppearance({ borderLabels: false });
    assert.equal(changed.mock.callCount(), before + 1);
    hosts.forEach(({ tui }, i) =>
      assert.ok(tui.requestRender.mock.callCount() > draws[i], `${name}: repaint requested`),
    );
    for (const view of views) paint(view, name, false);
    if (name === "stats") {
      const { lines } = paint(views[0], name, false);
      assert.match(lines[1], /Overview {2}Models {2}Tools/u);
      click(views[0], lines.length, lines[1].indexOf("Models"), 1);
      assert.match(paint(views[0], name, false).lines[3], /Model +Req/u);
      assert.match(paint(views[1], name, false).lines[3], /Time +Main/u);
    }
    hosts.forEach((host, i) => expectClose(host, views[i], name, false));
  }
});

test("Lantern dock visibility uses the current chrome row budget", async (t) => {
  ambient(t, true);
  const host = await viewHost(t, SessionManager.inMemory("/synthetic/lantern-labels"));
  for (const [name, rows] of [
    ["stats", 5],
    ["context", 9],
    ["cost", 5],
  ]) {
    // Room for the inlaid dock, but not for the inset dock's extra title rows.
    host.tui.terminal.rows = rows;
    applyPanelAppearance({ borderLabels: false });
    const dock = await host.open(name);
    assert.equal(host.overlays.get(dock).visible(), false, `${name}: inset waits`);
    applyPanelAppearance({ borderLabels: true });
    assert.equal(host.overlays.get(dock).visible(), true, `${name}: inlaid fits`);
    applyPanelAppearance({ borderLabels: false });
    host.tui.terminal.rows = 48;
    assert.equal(host.overlays.get(dock).visible(), true, `${name}: inset fits after resize`);
    expectClose(host, dock, name, false);
  }
});
