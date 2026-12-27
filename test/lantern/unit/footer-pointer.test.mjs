import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { withTestFooter } from "../../support/footer-recipe.mjs";
import { stripVTControlCharacters as plain } from "node:util";
import { createJiti } from "jiti";
import { Container, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import {
  fixtureWorkspace,
  isolateFixtureAgentDir,
  widgetSetter,
} from "../../../scripts/checks/ui-fixture.mjs";
import {
  FOOTER_INDICATOR_CLICK_EVENT,
  HEALTH_INDICATOR,
} from "../../../src/shared/overlay-protocol.mjs";

isolateFixtureAgentDir("synthetic/footer");
const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
const { registerFooter, registerLanternSettings } = await jiti.import(
  "../../../packages/lantern/footer.ts",
);
const { registerMonitoring } = await jiti.import("../../../packages/lantern/monitoring.ts");
const { registerStats } = await jiti.import("../../../packages/lantern/stats.ts");
const statusFooter = (pi) =>
  registerLanternSettings(pi, (settings) => {
    registerFooter(pi, registerMonitoring(pi), withTestFooter(settings));
  });
// Pinned development Pi: exercise its actual footer Container/viewport and
// stable renderer proxy while keeping the terminal, extension bus and session inert.
const piEntry = import.meta.resolve("@earendil-works/pi-coding-agent");
const { createChatViewport } = await import(
  new URL("./modes/interactive/chat-viewport.js", piEntry)
);
const { createInteractiveTuiReference } = await import(
  new URL("./modes/interactive/tui-renderer.js", piEntry)
);
const theme = { fg: (_color, text) => text, bg: (_color, text) => text, bold: (text) => text };
const component = (...lines) => ({ invalidate() {}, render: () => lines });
const handled = { handled: true };

function mount(t, { native = true, stats = false } = {}) {
  const terminal = { columns: 120, rows: 32, write() {}, hideCursor() {} };
  const clipboard = [];
  const input = new EventEmitter();
  const events = new EventEmitter();
  const subscribe = (emitter) => (event, handler) => {
    emitter.on(event, handler);
    return () => emitter.off(event, handler);
  };
  const dock = new Container();
  const empty = component();
  const renderers = [];
  const fakeOverlays = new Set();
  const structural = {
    mode: "fullscreen",
    terminal,
    render: () => [],
    requestRender() {},
    showOverlay(view) {
      fakeOverlays.add(view);
      return {
        hide: () => fakeOverlays.delete(view),
        isHidden: () => !fakeOverlays.has(view),
        isFocused: () => false,
      };
    },
  };
  function makeRenderer() {
    const tui = new TuiAltScreen(terminal, false, undefined, {
      copyOnSelect: false,
      copySelection: async (value) => {
        clipboard.push(value);
        return true;
      },
    });
    // Keep actual invalidation and painting, but run frames at explicit points.
    tui.requestViewRender = () => {};
    tui.setLayoutRoot(
      createChatViewport({
        document: component("transcript", "transcript line just above the editor"),
        pendingMessages: empty,
        status: empty,
        editor: component("editor", "editor middle", "editor bottom"),
        widgetsBelow: empty,
        footer: dock,
      }).root,
    );
    tui.beforeTerminalStart();
    renderers.push(tui);
    return tui;
  }
  let tui = native ? makeRenderer() : structural;
  const host = native ? createInteractiveTuiReference(() => tui) : tui;
  const hits = [];
  events.on(FOOTER_INDICATOR_CLICK_EVENT, (click) => {
    hits.push(click.key);
    if (click.key === "claimed") click.handled = true;
  });
  const pi = {
    on: subscribe(input),
    registerCommand() {},
    events: { on: subscribe(events), emit: events.emit.bind(events) },
  };
  const statuses = new Map([
    ["ordinary", "free status"],
    ["claimed", "claimed status"],
  ]);
  let session = 1;
  let footer;
  const ctx = {
    cwd: fixtureWorkspace(),
    mode: "tui",
    hasUI: true,
    isProjectTrusted: () => true,
    getContextUsage: () => ({ tokens: 50, contextWindow: 1000, percent: 5 }),
    getSystemPrompt: () => "synthetic",
    sessionManager: {
      getSessionId: () => `footer-${session}`,
      getEntries: () => [],
      getBranch: () => [],
    },
    ui: {
      theme,
      notify() {},
      setStatus(key, value) {
        if (value === undefined) statuses.delete(key);
        else statuses.set(key, value);
      },
      setWidget: widgetSetter(new Map(), host, theme),
      setFooter(factory) {
        // As in Pi, retire the preceding footer before installing its successor.
        // Keep the reference below to exercise late calls to a retired component.
        footer?.dispose();
        footer = factory?.(host, theme, {
          onBranchChange: () => () => {},
          getGitBranch: () => undefined,
          getExtensionStatuses: () => statuses,
        });
        dock.clear();
        if (footer) {
          dock.addChild(footer);
          footers.push(footer);
        }
        tui.requestRender();
      },
    },
  };
  const footers = [];
  const start = () => {
    if (stats) registerStats(pi);
    statusFooter(pi);
    input.emit("session_start", {}, ctx);
  };
  start();
  t.after(() => {
    input.emit("session_shutdown", {}, ctx);
    for (const mounted of footers.reverse()) mounted.dispose();
    for (const renderer of renderers) {
      renderer.stopped = true;
      renderer.cancelRenderTimer();
      renderer.beforeTerminalStop({});
      renderer.afterTerminalStop({ preserveScreen: true });
    }
  });

  const paint = () => {
    if (!native) return footer.render(terminal.columns).map(plain);
    tui.doRender();
    return tui.getScreenLines().map(plain);
  };
  const find = (label) => {
    const lines = paint();
    const y = lines.findIndex((line) => line.includes(label));
    assert(y >= 0, `expected ${JSON.stringify(label)} in the viewport: ${lines.join("\n")}`);
    return { x: visibleWidth(lines[y].slice(0, lines[y].indexOf(label))), y };
  };
  const send = ({ x, y }, button = 0, release = false) =>
    tui.handleTerminalInput(`\x1b[<${button};${x + 1};${y + 1}${release ? "m" : "M"}`);
  const click = (at, button = 0) => {
    send(at, button);
    send(at, button, true);
  };
  return {
    terminal,
    clipboard,
    dock,
    statuses,
    hits,
    paint,
    find,
    send,
    click,
    get tui() {
      return tui;
    },
    get footer() {
      return footer;
    },
    get overlays() {
      return native ? tui.overlayStack.length : fakeOverlays.size;
    },
    replaceSession() {
      ctx.ui.setFooter(undefined);
      input.emit("session_shutdown", {}, ctx);
      input.removeAllListeners();
      session++;
      start();
    },
    replaceRenderer() {
      tui = makeRenderer();
    },
  };
}

test("Pi footer activates one local action; Stats and other status claims prevent Cost", (t) => {
  const h = mount(t, { stats: true });
  const health = h.find("○");
  const releaseClick = {
    type: "click",
    button: "left",
    x: health.x,
    y: 0,
    screenX: health.x,
    screenY: health.y,
    width: h.terminal.columns,
  };
  assert.equal(h.footer.handleMouse(releaseClick), undefined, "unpaired native click");
  h.send(health);
  assert.equal(h.tui.selectionPressActive, true, "Pi still handles the original press");
  assert.equal(h.tui.mouseCapture, undefined);
  assert.equal(h.tui.mousePressTarget, undefined);
  assert.deepEqual(h.hits, []);
  assert.equal(h.overlays, 0);
  h.paint(); // A stationary hold survives a repaint of the same geometry.
  h.send(health, 0, true);
  assert.equal(h.footer.handleMouse(releaseClick), undefined, "a released hold cannot run twice");
  assert.deepEqual(h.hits, [HEALTH_INDICATOR]);
  assert.equal(h.overlays, 1);
  assert(h.paint().some((line) => line.includes("Stats")));
  h.click(health);
  assert.deepEqual(h.hits, [HEALTH_INDICATOR, HEALTH_INDICATOR], "the footer unpins Stats");
  assert.equal(h.overlays, 0, "unpinning Stats does not open Cost");

  h.click(h.find("claimed status"));
  assert.deepEqual(h.hits.slice(2), ["claimed"]);
  assert.equal(h.overlays, 0);
  h.click(h.find("free status"));
  assert.deepEqual(h.hits.slice(3), ["ordinary"]);
  assert(h.paint().some((line) => line.includes("─ Usage · estimated cost ")));
  h.click(h.find("↑"));
  assert.equal(h.overlays, 0, "Cost figures toggle the same panel");
  h.click(h.find("~/synthetic/footer"));
  assert.equal(h.overlays, 1, "ordinary footer background retains the Cost fallback");
  h.click(h.find("~/synthetic/footer"), 2);
  assert.equal(h.overlays, 1, "right mouse does not activate");
  h.tui.resetTextSelection();
  h.click(h.find("~/synthetic/footer"));
  assert.equal(h.overlays, 0);
  h.click(h.find("50/1.0k"));
  assert(h.paint().some((line) => /Context/.test(line)));
  assert.deepEqual(
    h.hits.slice(3),
    ["ordinary"],
    "Context does not claim a status or fall through",
  );
});

test("Pi owns selection even when a drag starts on a clickable status or returns to it", async (t) => {
  const h = mount(t, { stats: true });
  const health = h.find("○");
  const ordinary = h.find("free status");
  h.send(health);
  h.send(ordinary, 32);
  h.send(ordinary, 0, true);
  assert.equal(h.tui.hasActiveSelection(), true);
  assert.equal(await h.tui.copyActiveSelectionToClipboard(), true);
  assert.match(h.clipboard[0], /free status.*○/);
  assert.deepEqual(h.hits, []);

  h.send(health);
  h.send(ordinary, 32);
  h.send(health, 32);
  h.send(health, 0, true);
  assert.deepEqual(h.hits, []);
  assert.equal(h.overlays, 0);

  // A fresh native press anywhere else invalidates the old footer hold. A
  // release over the footer cannot turn a transcript gesture into an action.
  h.send(ordinary);
  h.send(h.find("transcript line"));
  h.send(ordinary, 0, true);
  assert.deepEqual(h.hits, []);
  assert.equal(h.overlays, 0);
});

const changes = {
  "width away/back": (h) => {
    h.terminal.columns -= 12;
    h.tui.requestRender();
    h.paint();
    h.terminal.columns += 12;
  },
  "height away/back with local repaints": (h) => {
    h.terminal.rows -= 3;
    h.tui.requestRender();
    h.paint();
    h.terminal.rows += 3;
  },
  "status removal away/back": (h) => {
    h.statuses.delete("ordinary");
    h.tui.requestRender();
    assert(!h.paint().some((line) => line.includes("free status")));
    h.statuses.delete("claimed");
    h.statuses.set("ordinary", "free status");
    h.statuses.set("claimed", "claimed status");
  },
  "same text reassigned to a different status and back": (h, start) => {
    h.statuses.delete("ordinary");
    h.statuses.set("reassigned", "free status");
    // Keep both value and footprint identical; only the target key changes.
    h.statuses.delete("claimed");
    h.statuses.set("claimed", "claimed status");
    h.tui.requestRender();
    assert.deepEqual(h.find("free status"), start);
    h.statuses.delete("reassigned");
    h.statuses.delete("claimed");
    h.statuses.set("ordinary", "free status");
    h.statuses.set("claimed", "claimed status");
  },
};
for (const [name, change] of Object.entries(changes)) {
  test(`Pi cancels a held footer target on ${name}`, (t) => {
    const h = mount(t);
    const at = h.find("free status");
    h.send(at);
    change(h, at);
    h.tui.requestRender();
    assert.deepEqual(h.find("free status"), at);
    h.send(at, 0, true);
    assert.deepEqual(h.hits, []);
    assert.equal(h.overlays, 0);
    h.tui.resetTextSelection();
    h.click(at);
    assert.deepEqual(h.hits, ["ordinary"]);
    assert.equal(h.overlays, 1);
  });
}

test("Pi cannot activate a reflowed footer at the old screen cell", (t) => {
  const h = mount(t);
  const at = h.find("free status");
  h.send(at);
  const extra = component("another dock row");
  h.dock.addChild(extra);
  h.tui.requestRender();
  assert.notEqual(h.find("free status").y, at.y);
  h.send(at, 0, true);
  assert.deepEqual(h.hits, []);
  // An outside press is not the footer's even if the footer is routed the
  // release and Pi's selection click after coming back under that cell.
  h.tui.resetTextSelection();
  h.dock.removeChild(extra);
  h.tui.invalidate();
  h.dock.removeChild(h.footer);
  h.tui.requestRender();
  assert(!h.paint().some((line) => line.includes("free status")));
  h.send(at);
  h.dock.addChild(h.footer);
  h.tui.requestRender();
  assert.deepEqual(h.find("free status"), at);
  h.send(at, 0, true);
  assert.deepEqual(h.hits, []);
  assert.equal(h.overlays, 0);
});

test("Pi session, renderer and disposed mounts cannot deliver an old hold", (t) => {
  const h = mount(t);
  const at = h.find("free status");
  h.send(at);
  h.replaceSession();
  assert.deepEqual(h.find("free status"), at);
  h.send(at, 0, true);
  assert.deepEqual(h.hits, []);
  h.tui.resetTextSelection();
  h.send(at);
  h.footer.dispose();
  h.send(at, 0, true);
  assert.deepEqual(h.hits, []);
  h.replaceSession();
  h.paint();
  h.tui.resetTextSelection();
  h.send(at);
  const previousRenderer = h.tui;
  h.replaceRenderer();
  h.paint();
  previousRenderer.handleTerminalInput(`\x1b[<0;${at.x + 1};${at.y + 1}m`);
  h.send(at, 0, true);
  assert.deepEqual(h.hits, []);
  h.click(at);
  assert.deepEqual(h.hits, ["ordinary"]);
  assert.equal(h.overlays, 1);
});

test("structural hosts retain click-only local dispatch without reviving observed stale presses", (t) => {
  const h = mount(t, { native: false });
  const send = (type, x, y = 0, button = "left") => h.footer.handleMouse({ type, button, x, y });
  assert.equal(send("click", 0), undefined, "cannot activate before a paint");
  const { x } = h.find("free status");
  assert.equal(send("click", x, 1), undefined);
  assert.equal(send("click", x, 0, "middle"), undefined);
  assert.equal(send("click", h.terminal.columns), undefined);
  h.terminal.columns++;
  assert.equal(send("click", x), undefined, "a resize without a new paint retires old hits");
  h.terminal.columns--;
  assert.deepEqual(send("click", h.find("claimed status").x), handled);
  assert.equal(h.overlays, 0);
  assert.deepEqual(send("click", x), handled);
  assert.equal(h.overlays, 1);
  assert.deepEqual(send("click", x), handled);
  assert.equal(h.overlays, 0);
  assert.equal(send("press", x), undefined);
  h.statuses.delete("ordinary");
  h.paint();
  h.statuses.set("ordinary", "free status");
  h.statuses.delete("claimed");
  h.statuses.set("claimed", "claimed status");
  assert.equal(h.find("free status").x, x);
  assert.equal(send("release", x), undefined);
  assert.equal(send("click", x), undefined);
  assert.deepEqual(h.hits, ["claimed", "ordinary", "ordinary"]);
  assert.deepEqual(send("click", x), handled, "new click-only dispatch remains supported");
  h.footer.dispose();
  assert.equal(send("click", x), undefined);
});
