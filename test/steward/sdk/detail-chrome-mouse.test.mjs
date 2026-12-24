import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";

// Direct source import: this regression must not depend on a build.
const jiti = createJiti(import.meta.url, { fsCache: false });
const { DetailPane } = await jiti.import("../../../packages/steward/ui/agent-detail.ts");
const { applyPanelAppearance, panelAppearance } = await jiti.import(
  "../../../packages/joinery/controls.ts",
);
const { createInteractiveTuiReference } = await import(
  new URL(
    "modes/interactive/tui-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);

const theme = { fg: (_color, text) => text, bold: (text) => text };
const config = {
  provider: "fixture",
  model: "controlled",
  thinking: "off",
  role: "worker",
  difficulty: 3,
  cwd: "/tmp",
};
const live = { active_tools: [], tool_uses: 0, preview: "" };
const view = (agent_id, extra = {}) => ({
  owner_id: "owner",
  generation: "generation",
  agent_id,
  run_id: `run-${agent_id}`,
  name: agent_id,
  task: 1,
  description: `Task ${agent_id}`,
  spec: config,
  status: "running",
  phase: "executing",
  execution_exited: false,
  finalization_pending: false,
  resident: true,
  resumable: false,
  owner_blocked: false,
  pending_updates: 0,
  elapsed_ms: 1000,
  turns: 1,
  max_turns: 80,
  cleanup_errors: [],
  discarded_inputs: [],
  ...extra,
});

// Real pinned SDK rendering and SGR press/release normalization, with all
// terminal writes discarded. The unframed case is a docked-style layout root,
// not a claim that regular-mode Pi forwards terminal-owned mouse input.
function chromeFixture(
  t,
  {
    frame = true,
    width = 120,
    count = 4,
    name = "peer",
    transcript = false,
    visible,
    steer,
    offset = () => 0,
    reference = false,
  } = {},
) {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(performance, "now", () => now);
  const terminal = { columns: width, rows: 40, write() {}, hideCursor() {} };
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  // Keep requestRender's content invalidation; only suppress frame scheduling.
  tui.requestViewRender = () => {};
  const selections = [],
    clicks = [],
    stopped = [],
    steered = [];
  const views = Array.from({ length: count }, (_, i) => view(`${name}${i}`));
  const entries = views.map((v) => ({ agent_id: v.agent_id, input: { view: v, live } }));
  let fresh = entries;
  const rows = transcript
    ? {
        frame: () => ({
          lineCount: 200,
          slice: (start, take) =>
            Array.from({ length: Math.min(take, 200 - start) }, (_, i) => `ROW${start + i}`),
        }),
      }
    : undefined;
  const pane = new DetailPane({
    tui: reference ? createInteractiveTuiReference(() => tui) : tui,
    theme,
    frame,
    initial: `${name}0`,
    done() {},
    snapshot: () => entries,
    freshSnapshot: () => (typeof fresh === "function" ? fresh() : fresh),
    onSelect: (id) => selections.push(id),
    onStop: (id) => stopped.push(id),
    onSteer: steer ? (id, text) => (steered.push([id, text]), true) : undefined,
    transcript: () => rows,
    visible,
  });
  const receive = pane.handleMouse.bind(pane);
  pane.handleMouse = (event) => {
    if (event.type === "click") clicks.push(event.clickCount);
    return receive(event);
  };
  if (frame) {
    const handle = tui.showOverlay(pane, {
      anchor: "top-left",
      get row() {
        return offset();
      },
      col: 0,
      width,
    });
    pane.attachBackdrop(handle);
  } else tui.setLayoutRoot(pane);
  // Controlled SDK seams: initialize only the fake terminal and synchronously
  // paint frames so every rapid gesture can see the newly drawn chrome.
  tui.beforeTerminalStart();
  t.after(() => {
    pane.dispose();
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
  });
  const paint = () => {
    tui.doRender();
    return tui.getScreenLines().map(stripTerminalSequences);
  };
  const locate = (label, screen = paint()) => {
    const y = screen.findIndex((line) => line.includes(label));
    assert.ok(y >= 0, `missing ${label}`);
    return { x: visibleWidth(screen[y].slice(0, screen[y].indexOf(label))), y };
  };
  // The normal control is `stop`; the prompt's names its key too.
  const locateNormalStop = (screen = paint()) => {
    const y = screen.findIndex((line) => line.includes("stop") && !line.includes("Ctrl+S stop"));
    assert.ok(y >= 0, "missing normal Stop");
    const at = screen[y].lastIndexOf("stop");
    return { x: visibleWidth(screen[y].slice(0, at)), y };
  };
  const send = (x, y, release) => {
    const raw = tui.parseSgrMouseEvent(`\x1b[<0;${x + 1};${y + 1}${release ? "m" : "M"}`);
    assert(raw);
    tui.handleMouseEvent(raw);
  };
  // Held-button motion: an SGR drag with the left button down.
  const drag = (x, y) => {
    const raw = tui.parseSgrMouseEvent(`\x1b[<32;${x + 1};${y + 1}M`);
    assert(raw);
    tui.handleMouseEvent(raw);
  };
  const click = (x, y) => {
    send(x, y, false);
    send(x, y, true);
  };
  return {
    pane,
    tui,
    terminal,
    selections,
    clicks,
    stopped,
    steered,
    entries,
    setFresh: (entries) => {
      fresh = entries;
    },
    paint,
    locate,
    locateNormalStop,
    send,
    drag,
    click,
    advance: (ms) => {
      now += ms;
    },
  };
}

for (const esc of ["\x1b", "\x1b[27u"])
  test(`Esc after Alt+[ and a Stop click keeps the draft (${JSON.stringify(esc)})`, (t) => {
    const h = chromeFixture(t, { steer: true });
    const key = (data) => h.tui.handleTerminalInput(data);
    h.paint();
    key("m");
    key("draft");
    key("\x1b[");
    const stop = h.locateNormalStop();
    h.click(stop.x, stop.y);
    h.locate("Esc cancel");
    key(esc);
    h.locate("› draft");
    h.locate("Esc discard");
    assert.deepEqual(h.stopped, []);
    assert.deepEqual(h.steered, []);
    key(esc);
    h.locate("Esc close");
  });

for (const [digit, send] of [
  [false, "click"],
  [true, "click"],
  [true, "Enter"],
])
  test(`${send} after a timed-out prefix cannot turn a late paste into keys (digit=${digit})`, (t) => {
    const h = chromeFixture(t, { steer: true });
    h.paint();
    const key = (data) => h.tui.handleTerminalInput(data);
    key("m");
    key("draft");
    key("\x1b[");
    if (digit) key("2");
    h.advance(501);
    const { x, y } = h.locate("Enter send");
    if (send === "Enter") key("\r");
    else h.click(x, y);
    const expected = digit ? [] : [["run-peer0", "draft"]];
    assert.deepEqual(h.steered, expected);
    h.advance(490);
    h.paint();
    key(digit ? "00~" : "200~");
    h.advance(15); // Past the opening marker's deadline, but the paste just started.
    for (const chunk of ["s", "\x13", "\r", "\x1b", "\x1b[201~"]) {
      h.paint();
      key(chunk);
    }
    assert.deepEqual(h.stopped, []);
    assert.deepEqual(h.steered, expected);
    h.locate(digit ? "› draft2" : "Esc close");
  });

test("a steady paste keeps Enter as data even after half a second", (t) => {
  const h = chromeFixture(t, { steer: true });
  const key = (data) => h.tui.handleTerminalInput(data);
  h.paint();
  key("m");
  key("draft");
  key("\x1b[200~");
  for (const chunk of [" ", " "]) {
    h.advance(300);
    key(chunk);
  }
  h.paint();
  key("\r");
  assert.deepEqual(h.steered, []);
  key("tail\x1b[201~");
  h.locate("Enter send");
  key("\r");
  assert.deepEqual(h.steered, [["run-peer0", "draft   tail"]]);
});

test("switching Agents during a steady paste cannot turn its tail into Stop", (t) => {
  const h = chromeFixture(t, { steer: true });
  const key = (data) => h.tui.handleTerminalInput(data);
  h.paint();
  key("m");
  key("\x1b[200~text");
  const { x, y } = h.locate("peer1");
  h.click(x, y);
  assert.deepEqual(h.selections, ["peer1"]);
  for (const chunk of [" ", "s", "\x13"]) {
    h.advance(300);
    h.paint();
    key(chunk);
  }
  key("\x1b[201~");
  assert.deepEqual(h.stopped, []);
  h.paint();
  key("s");
  h.locate("Ctrl+S stop");
  key("\x13");
  assert.deepEqual(h.stopped, ["run-peer1"]);
});

test("Esc cancels an action that replaced a painted menu in the same input batch", (t) => {
  const h = chromeFixture(t, { steer: true, transcript: true });
  const key = (data) => h.tui.handleTerminalInput(data);
  const menu = () => {
    h.paint();
    key(".");
    h.locate("Expand tools");
  };
  menu();
  for (const data of ["m", "n", "o", "\x1b", "\r"]) key(data);
  assert.deepEqual(h.steered, []);
  h.locate("Esc close");

  menu();
  key("s");
  key("\x1b");
  h.locate("Esc close");
  key("\x13");
  assert.deepEqual(h.stopped, []);

  menu();
  key("i");
  key("\x1b");
  h.locate("Esc close");
  h.locate("ROW");
});

for (const [width, label, next] of [
  [76, "peer2", "peer4"],
  [68, "+6", "peer3"],
]) {
  test(`repeated clicks on ${label} cannot follow a shifting Agent strip`, (t) => {
    const h = chromeFixture(t, { width, count: 8, steer: true });
    const { x, y } = h.locate(label);
    const cell = x + label.length - 1;
    h.click(cell, y);
    assert.deepEqual(h.selections, ["peer2"]);
    for (let i = 0; i < 2; i++) {
      h.paint();
      h.advance(50);
      h.click(cell, y);
    }
    assert.deepEqual(h.clicks, [1, 2, 3]);
    assert.deepEqual(h.selections, ["peer2"]);
    h.advance(501);
    h.click(cell, y);
    assert.deepEqual(h.selections, ["peer2", next], "a new click selects the replacement tab");
  });
}

function stopWithDraft(t) {
  const h = chromeFixture(t, { width: 46, steer: true });
  h.paint();
  h.pane.handleInput("m");
  h.pane.handleInput("draft");
  const stop = h.locateNormalStop();
  h.click(stop.x, stop.y);
  return h;
}

for (const borderLabels of [true, false]) {
  for (const [label, offset, replacement, stops] of [
    ["Esc cancel", 0, "peer3", []],
    ["Ctrl+S stop", 4, "peer2", ["run-peer0"]],
  ]) {
    test(`double-clicking ${label} keeps the draft on its Agent (borderLabels=${borderLabels})`, (t) => {
      const previous = panelAppearance();
      t.after(() => applyPanelAppearance(previous));
      applyPanelAppearance({ borderLabels });
      const h = stopWithDraft(t);
      const { x, y } = h.locate(label);
      h.click(x + offset, y);
      h.locate("Esc discard");
      h.advance(50);
      h.click(x + offset, y);
      assert.deepEqual(h.clicks, [1, 1, 2]);
      assert.deepEqual(h.selections, []);
      assert.deepEqual(h.stopped, stops);
      assert.deepEqual(h.steered, []);
      h.locate("› draft");
      h.advance(501);
      h.click(x + offset, y);
      assert.deepEqual(h.selections, [replacement]);
    });
  }
}

test("three clicks on Stop keep the draft when only the last sees the new tabs", (t) => {
  const h = stopWithDraft(t);
  const { x, y } = h.locate("Ctrl+S stop");
  h.click(x + 4, y);
  h.advance(300);
  h.click(x + 4, y);
  h.locate("Esc discard");
  h.advance(300);
  h.click(x + 4, y);
  assert.deepEqual(h.stopped, ["run-peer0"]);
  assert.deepEqual(h.selections, []);
  assert.deepEqual(h.clicks, [1, 1, 2, 3]);
  h.locate("› draft");
});

test("a double click cannot open the menu revealed by confirming Stop", (t) => {
  const h = chromeFixture(t, { width: 44, count: 8, steer: true, transcript: true });
  h.paint();
  h.pane.handleInput("s");
  const { x, y } = h.locate("Ctrl+S stop");
  h.click(x, y);
  assert.deepEqual(h.stopped, ["run-peer0"]);
  h.paint();
  h.advance(50);
  h.click(x, y);
  assert.deepEqual(h.clicks, [1, 2]);
  h.locate("Esc close");
  h.advance(501);
  h.click(x, y);
  h.locate("Expand tools");
});

test("a double click that dismisses the menu cannot switch Agents", (t) => {
  const h = chromeFixture(t);
  const { x, y } = h.locate("peer1");
  h.click(x, y);
  h.pane.handleInput("h");
  h.paint();
  h.pane.handleInput(".");
  h.locate("Expand tools");
  h.advance(501);
  h.click(x, y);
  h.locate("Esc close");
  h.advance(50);
  h.click(x, y);
  assert.deepEqual(h.clicks, [1, 1, 2]);
  assert.deepEqual(h.selections, ["peer1", "peer0"]);
});

for (const replaced of [false, true]) {
  test(`a cancelled tab press can retry only the same Agent (replaced=${replaced})`, (t) => {
    const h = chromeFixture(t);
    const { x, y } = h.locate("peer1");
    h.send(x, y, false);
    h.pane.handleInput("t");
    if (replaced) h.entries.splice(1, 1);
    assert.deepEqual(h.locate(replaced ? "peer2" : "peer1"), { x, y });
    h.send(x, y, true);
    assert.deepEqual(h.selections, []);
    h.advance(50);
    h.click(x, y);
    assert.deepEqual(h.clicks, [1, 2]);
    assert.deepEqual(h.selections, replaced ? [] : ["peer1"]);
  });
}

for (const frame of [false, true]) {
  test(`rapid tab clicks navigate once per click through the SDK (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame });
    for (const expected of ["peer1", "peer2", "peer3"]) {
      // Repaint and relocate: activating a control can rearrange the strip.
      const tab = h.locate(expected);
      h.click(tab.x, tab.y);
      h.paint();
      assert.deepEqual(h.selections.slice(-1), [expected]);
      h.advance(50);
    }
    assert.deepEqual(h.selections, ["peer1", "peer2", "peer3"]);
    assert.deepEqual(
      h.clicks,
      [1, 1, 1],
      "each click on another tab is a component-counted click, never SDK text selection",
    );
  });

  test(`a visible peer tab click selects that Agent (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame });
    const last = h.locate("peer3");
    h.click(last.x, last.y);
    h.paint();
    assert.deepEqual(h.selections, ["peer3"]);
    const tab = h.locate("peer2");
    h.click(tab.x, tab.y);
    assert.deepEqual(h.selections, ["peer3", "peer2"]);
    assert.deepEqual(h.clicks, [1, 1]);
  });

  test(`a chrome press claims without activating; a drag away never activates (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame });
    const tab = h.locate("peer1");
    h.send(tab.x, tab.y, false);
    assert.deepEqual(h.selections, [], "press alone never navigates");
    h.drag(tab.x + 6, tab.y - 2);
    h.send(tab.x + 6, tab.y - 2, true);
    assert.deepEqual(h.selections, [], "a moved release never activates");
    assert.deepEqual(h.clicks, []);
    assert.equal(h.tui.hasActiveSelection(), false, "claiming the press starts no selection");
    const fresh = h.locate("peer1");
    h.click(fresh.x, fresh.y);
    assert.deepEqual(h.selections, ["peer1"], "a later unmoved gesture still navigates");
  });

  test(`stale terminal geometry voids painted chrome hits (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame });
    const tab = h.locate("peer1");
    h.terminal.columns = 100; // Resize without an intervening repaint.
    h.click(tab.x, tab.y);
    assert.deepEqual(h.selections, [], "the old paint's hit is void after a resize");
    const fresh = h.locate("peer1");
    h.click(fresh.x, fresh.y);
    assert.deepEqual(h.selections, ["peer1"], "a fresh paint restores the control");
  });

  test(`rapid Stop clicks still only arm; chrome claiming never confirms (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame });
    const stop = h.locateNormalStop();
    h.click(stop.x, stop.y);
    const confirmation = h.locate("Ctrl+S stop");
    assert.equal(confirmation.y, stop.y);
    assert.deepEqual(h.stopped, [], "the initial click only arms confirmation");
    for (let repeat = 0; repeat < 2; repeat++) {
      h.advance(50);
      h.click(stop.x, stop.y);
      h.paint();
    }
    assert.deepEqual(h.stopped, [], "double and triple clicks never confirm");
    assert.deepEqual(h.clicks, [1, 2, 3]);
    h.advance(501);
    const armed = h.locate("Ctrl+S stop");
    h.click(armed.x, armed.y);
    assert.deepEqual(h.stopped, ["run-peer0"]);
  });
}

for (const frame of [false, true]) {
  test(`a tab release cannot select the Agent repainted under it (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame });
    const old = h.locate("peer2");
    h.send(old.x, old.y, false);
    h.entries.splice(1, 1);
    assert.deepEqual(h.locate("peer3"), old, "the old cell now names a different Agent");
    h.send(old.x, old.y, true);
    assert.deepEqual(h.selections, []);
    const peer = h.locate("peer2");
    h.send(peer.x, peer.y, false);
    h.paint();
    h.send(peer.x, peer.y, true);
    assert.deepEqual(h.selections, ["peer2"], "a stable repaint still permits navigation");
  });

  test(`Message press cannot open a replacement Run's draft (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame, steer: true });
    const old = h.locate("message");
    h.send(old.x, old.y, false);
    h.entries[0].input.view = view("peer0", { run_id: "replacement", task: 2 });
    assert.deepEqual(h.locate("message"), old, "the replacement has the same Message cell");
    h.send(old.x, old.y, true);
    assert(!h.paint().some((line) => line.includes("message this Agent")));
    h.pane.handleInput("hello");
    h.pane.handleInput("\r");
    assert.deepEqual(h.steered, [], "a stale gesture cannot initiate a message to the replacement");

    h.advance(501);
    const fresh = h.locate("message");
    h.send(fresh.x, fresh.y, false);
    h.paint();
    h.send(fresh.x, fresh.y, true);
    assert(h.paint().some((line) => line.includes("message this Agent")));
    h.pane.handleInput("hello");
    assert.deepEqual(h.steered, [], "the gesture opens a draft, never sends");
    h.pane.handleInput("\r");
    assert.deepEqual(h.steered, [["replacement", "hello"]]);
  });

  test(`a draft survives an unpainted and then painted width shrink (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame, steer: true });
    h.paint();
    h.pane.handleInput("m");
    h.pane.handleInput("hold me");
    assert(h.paint().some((line) => line.includes("hold me")));
    h.terminal.columns = 7;
    h.pane.handleInput("\r");
    assert.deepEqual(h.steered, [], "live width must block Enter before repaint");
    h.tui.requestRender();
    h.paint();
    h.pane.handleInput("\r");
    assert.deepEqual(h.steered, [], "too-narrow paint must still block Enter");
    h.terminal.columns = 120;
    h.tui.requestRender();
    assert(
      h.paint().some((line) => line.includes("hold me")),
      "draft text was retained",
    );
    h.pane.handleInput("\r");
    assert.deepEqual(h.steered, [["run-peer0", "hold me"]]);
  });
}

test("tab click revalidates the painted Agent against the fresh roster", (t) => {
  const h = chromeFixture(t);
  const peer = h.locate("peer2");
  h.setFresh(h.entries.filter((entry) => entry.agent_id !== "peer2"));
  h.click(peer.x, peer.y);
  assert.deepEqual(
    h.selections,
    [],
    "a retained paint is not evidence that the Agent still exists",
  );
});

test("a native selection release cannot click a newly painted Detail tab", (t) => {
  const h = chromeFixture(t, { frame: false, reference: true });
  const peer = h.locate("peer1");
  const others = h.entries.splice(1);
  h.tui.requestRender();
  assert(!h.paint()[peer.y].includes("peer1"));
  h.send(peer.x, peer.y, false);
  h.entries.push(...others);
  assert.deepEqual(h.locate("peer1"), peer);
  h.send(peer.x, peer.y, true);
  assert.deepEqual(h.clicks, [1], "Pi delivered a text-selection synthetic click");
  assert.deepEqual(h.selections, [], "the press was not on a tab");
});

test("a captured tab click cannot use the offset of a pane that moved", (t) => {
  let row = 0;
  const h = chromeFixture(t, { offset: () => row });
  const old = h.locate("peer1");
  h.send(old.x, old.y, false);
  row++;
  const moved = h.locate("peer1");
  assert.deepEqual(moved, { x: old.x, y: old.y + 1 });
  h.send(old.x, old.y, true);
  assert.deepEqual(h.clicks, [1], "Pi kept the old press transform on release");
  assert.deepEqual(h.selections, []);
  h.click(moved.x, moved.y);
  assert.deepEqual(h.selections, ["peer1"]);
});

test("a structural host can click Message with full coordinates and a partial overlay handle", (t) => {
  const terminal = { columns: 120, rows: 40 };
  const entry = { agent_id: "peer0", input: { view: view("peer0"), live } };
  const sent = [];
  const pane = new DetailPane({
    tui: { mode: "fullscreen", terminal, requestRender() {} },
    theme,
    frame: true,
    initial: "peer0",
    done() {},
    snapshot: () => [entry],
    onSteer: (id, text) => (sent.push([id, text]), true),
    transcript: () => undefined,
  });
  t.after(() => pane.dispose());
  pane.attachBackdrop({ setHidden() {} });
  const lines = pane.render(110).map(stripTerminalSequences);
  const y = lines.findIndex((line) => line.includes("message"));
  assert(y >= 0);
  const x = visibleWidth(lines[y].slice(0, lines[y].indexOf("message")));
  assert.deepEqual(
    pane.handleMouse({
      type: "click",
      button: "left",
      x,
      y,
      screenX: x + 5,
      screenY: y + 2,
      width: 110,
      height: lines.length,
      clickCount: 1,
      shift: false,
      alt: false,
      ctrl: false,
    }),
    { handled: true },
  );
  pane.handleInput("structural draft");
  pane.handleInput("\r");
  assert.deepEqual(sent, [["run-peer0", "structural draft"]]);
});

test("a fresh snapshot cannot replace Message paint reentrantly and admit the old gesture", (t) => {
  const h = chromeFixture(t, { steer: true });
  const message = h.locate("message");
  const first = h.entries[0];
  h.setFresh(() => {
    h.entries[0] = { ...first, input: { view: view("peer0", { run_id: "replacement" }), live } };
    h.paint();
    return [first];
  });
  h.click(message.x, message.y);
  assert(!h.paint().some((line) => line.includes("message this Agent")));
  h.advance(501);
  h.setFresh(h.entries);
  h.click(message.x, message.y);
  assert(h.paint().some((line) => line.includes("message this Agent")));
  h.pane.handleInput("for the replacement");
  h.pane.handleInput("\r");
  assert.deepEqual(h.steered, [["replacement", "for the replacement"]]);
});

test("a hidden pane never activates chrome from a stale paint", (t) => {
  let shown = true;
  const h = chromeFixture(t, { frame: true, visible: () => shown });
  const tab = h.locate("peer1");
  shown = false; // Permission yield hides the mounted pane without disposing it.
  h.click(tab.x, tab.y);
  assert.deepEqual(h.selections, []);
  shown = true;
  const fresh = h.locate("peer1", h.paint());
  h.click(fresh.x, fresh.y);
  assert.deepEqual(h.selections, ["peer1"]);
});

test("a mid-gesture page transition voids the painted chrome target", (t) => {
  const h = chromeFixture(t, { frame: false, transcript: true });
  const tab = h.locate("peer1");
  h.send(tab.x, tab.y, false); // The press is claimed by the current paint.
  h.pane.handleInput("i"); // The page flips before the release.
  h.send(tab.x, tab.y, true);
  assert.deepEqual(h.selections, [], "the released click finds no live chrome paint");
  const fresh = h.locate("peer1", h.paint());
  h.click(fresh.x, fresh.y);
  assert.deepEqual(h.selections, ["peer1"]);
});

test("plain transcript presses keep ordinary SDK text selection", (t) => {
  const h = chromeFixture(t, { frame: true, transcript: true });
  // Locate the actual text cells: the framed pane has a width-dependent
  // gutter, and starting in that gutter intentionally starts no selection.
  const { x, y } = h.locate("ROW");
  h.send(x, y, false);
  h.drag(x, y + 2);
  h.send(x, y + 2, true);
  assert.equal(h.tui.hasActiveSelection(), true, "a transcript drag still selects text");
  assert.deepEqual(h.selections, []);
  assert.deepEqual(h.clicks, []);
});

test("a framed transcript gutter press never starts a whole-screen selection", (t) => {
  const h = chromeFixture(t, { frame: true, transcript: true });
  const { x, y } = h.locate("ROW");
  assert.ok(x > 1, "the framed transcript has a gutter before its text");
  h.send(x - 1, y, false);
  h.drag(x, y + 2);
  h.send(x, y + 2, true);
  assert.equal(h.tui.hasActiveSelection(), false, "gutter presses are not text-body presses");
  assert.deepEqual(h.selections, []);
  assert.deepEqual(h.clicks, []);
});

for (const frame of [false, true]) {
  test(`footer menu routes Info, tools and the tail through SDK clicks (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame, transcript: true });
    let screen = h.paint();
    assert.ok(
      screen.some((line) => /ROW\d+/.test(line)),
      "transcript body is shown",
    );
    const height = h.pane.render(120).length;
    const bodyY = screen.findIndex((line) => /ROW\d+/.test(line));

    // The footer's . more opens the compact actions menu over the bottom of the
    // viewport: no pane row and no scroll position changes.
    const trigger = h.locate(". more");
    h.click(trigger.x, trigger.y);
    screen = h.paint();
    assert.equal(h.pane.render(120).length, height, "the menu costs no pane row");
    assert.equal(
      screen.findIndex((line) => /ROW\d+/.test(line)),
      bodyY,
      "opening the menu does not scroll the body",
    );
    assert.ok(
      screen.some((line) => line.includes("Expand tools")),
      "the menu lists the tools toggle",
    );

    const tools = h.locate("Expand tools");
    h.click(tools.x, tools.y);
    screen = h.paint();
    assert.ok(
      screen.some((line) => /ROW\d+/.test(line)),
      "toggling tools keeps the body",
    );
    assert.ok(
      !screen.some((line) => line.includes("Expand tools")),
      "activating an item closes the menu",
    );

    const reopen = h.locate(". more");
    h.click(reopen.x, reopen.y);
    assert.ok(
      h.paint().some((line) => line.includes("Collapse tools")),
      "the menu follows the expansion state",
    );
    const collapse = h.locate("Collapse tools");
    h.click(collapse.x, collapse.y);
    assert.ok(
      h.paint().some((line) => /ROW\d+/.test(line)),
      "collapsing keeps the body",
    );

    const infoTrigger = h.locate(". more");
    h.click(infoTrigger.x, infoTrigger.y);
    const info = h.locate("Info");
    h.click(info.x, info.y);
    assert.ok(!h.paint().some((line) => /ROW\d+/.test(line)), "Info replaces the transcript body");
    const back = h.locate("← Transcript");
    h.click(back.x, back.y);
    assert.ok(
      h.paint().some((line) => /ROW\d+/.test(line)),
      "the page-local ← Transcript restores the body",
    );

    h.pane.handleInput("\x1b[A"); // Scroll one row away from the live tail.
    screen = h.paint();
    const tailY = screen.findIndex((line) => /↓\s*\d+\s*more/.test(line));
    assert.ok(tailY >= 0, "the tail cue appears after scrolling away");
    const tailX = visibleWidth(screen[tailY].slice(0, screen[tailY].indexOf("↓")));
    h.click(tailX, tailY);
    assert.ok(
      !h.paint().some((line) => /↓\s*\d+\s*more/.test(line)),
      "the tail click jumps back and resumes following",
    );
  });
}

for (const frame of [false, true]) {
  test(`the actions menu closes before the pane and needs painted geometry (frame=${frame})`, (t) => {
    const h = chromeFixture(t, { frame, transcript: true });
    h.paint();
    h.pane.handleInput(".");
    assert.ok(
      h.paint().some((line) => line.includes("Expand tools")),
      "'.' opens the compact menu",
    );
    h.pane.handleInput(".");
    assert.ok(!h.paint().some((line) => line.includes("Expand tools")), "'.' closes it again");
    h.pane.handleInput(".");
    h.pane.handleInput("\x1b");
    assert.ok(
      !h.paint().some((line) => line.includes("Expand tools")),
      "Esc closes the menu first",
    );
    assert.equal(h.pane.isOpen(), true, "the pane stays open");
    h.pane.handleInput("\x1b");
    assert.equal(h.pane.isOpen(), false, "the next Esc closes the pane");
  });
}

test("a stale terminal geometry cannot open the actions menu", (t) => {
  const h = chromeFixture(t, { frame: false, transcript: true });
  h.paint();
  h.terminal.rows = 20; // Resize without an intervening repaint.
  h.pane.handleInput(".");
  assert.ok(
    !h.paint().some((line) => line.includes("Expand tools")),
    "the old paint's menu is void after a resize",
  );
  h.pane.handleInput(".");
  assert.ok(
    h.paint().some((line) => line.includes("Expand tools")),
    "a fresh paint restores the menu",
  );
});

test("a menu press claims without opening; a moved release never opens it", (t) => {
  const h = chromeFixture(t, { frame: false, transcript: true });
  h.paint();
  const trigger = h.locate(". more");
  h.send(trigger.x, trigger.y, false);
  assert.ok(
    !h.paint().some((line) => line.includes("Expand tools")),
    "press alone never opens the menu",
  );
  h.drag(2, 2);
  h.send(2, 2, true);
  assert.ok(
    !h.paint().some((line) => line.includes("Expand tools")),
    "a moved release never opens the menu",
  );
  const fresh = h.locate(". more");
  h.click(fresh.x, fresh.y);
  assert.ok(
    h.paint().some((line) => line.includes("Expand tools")),
    "an unmoved click opens the menu",
  );
});

for (const [rows, boxed] of [
  [10, false],
  [40, true],
]) {
  test(`the actions menu uses ${boxed ? "four rounded rows" : "two rows"} at ${rows}-row terminals`, (t) => {
    const h = chromeFixture(t, { frame: false, transcript: true });
    h.terminal.rows = rows;
    h.paint();
    h.pane.handleInput(".");
    const screen = h.paint();
    assert.ok(
      screen.some((line) => line.includes("Expand tools")),
      "the menu is painted",
    );
    assert.equal(
      screen.some((line) => line.includes("╭")),
      boxed,
      boxed ? "room for the rounded box" : "a short viewport stays borderless",
    );
    assert.equal(
      screen.some((line) => line.includes("╰")),
      boxed,
      "the box closes only when it opened",
    );
  });
}

test("a clickable +N summary selects the next hidden Agent", (t) => {
  const h = chromeFixture(t, { frame: false, width: 40, count: 8, name: "nick" });
  const screen = h.paint();
  const y = screen.findIndex((line) => /\+\d+/.test(line));
  assert.ok(y >= 0, "a clipped strip summarizes hidden peers");
  const token = /\+\d+/.exec(screen[y]);
  assert.ok(token);
  const x = visibleWidth(screen[y].slice(0, token.index));
  h.click(x, y);
  assert.equal(h.selections.length, 1);
  const selected = h.selections[0];
  assert.match(selected, /^nick\d+$/);
  assert.notEqual(selected, "nick0");
  assert.ok(
    h.paint().some((line) => line.includes(selected)),
    "the newly selected Agent's tab is shown",
  );
});
