import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { DetailPane } from "../../../dist/packages/steward/ui/agent-detail.js";
import { spec } from "../../support/controller-fixture.mjs";

const theme = { fg: (_color, text) => text, bold: (text) => text };

// Real pinned SDK rendering and SGR press/release normalization, with all terminal
// writes discarded. The unframed case is a docked-style layout in fullscreen,
// not a claim that regular-mode Pi forwards terminal-owned mouse input.
function mouseFixture(t, frame, width, { status = "running", freshView } = {}) {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  t.mock.method(performance, "now", () => now);
  const terminal = { columns: width, rows: 40, write() {}, hideCursor() {} };
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  // Keep requestRender's content invalidation; only suppress frame scheduling.
  tui.requestViewRender = () => {};
  const stopped = [],
    clicks = [];
  const view = {
    owner_id: "owner",
    generation: "generation",
    agent_id: "a",
    run_id: "run-a",
    name: "a",
    description: "Mouse confirmation fixture",
    spec: spec,
    status,
    phase: "executing",
    execution_exited: false,
    finalization_pending: false,
    resident: true,
    resumable: false,
    owner_blocked: false,
    pending_updates: 0,
    elapsed_ms: 0,
    turns: 1,
    max_turns: 8,
    cleanup_errors: [],
    discarded_inputs: [],
  };
  const snapshot = (view) => [
    { agent_id: "a", input: { view, live: { active_tools: [], tool_uses: 0, preview: "" } } },
  ];
  const pane = new DetailPane({
    tui,
    theme,
    frame,
    initial: "a",
    done() {},
    onStop: (id) => stopped.push(id),
    snapshot: () => snapshot(view),
    freshSnapshot: freshView && (() => snapshot(freshView(view))),
    transcript: () => undefined,
  });
  const receive = pane.handleMouse.bind(pane);
  pane.handleMouse = (event) => {
    if (event.type === "click") clicks.push(event.clickCount);
    return receive(event);
  };
  if (frame) tui.showOverlay(pane, { anchor: "top-left", row: 0, col: 0, width });
  else tui.setLayoutRoot(pane);
  // Controlled SDK seams: initialize only the fake terminal and synchronously
  // paint frames so every rapid click can see the newly drawn footer.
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
  const locate = (label) => {
    const screen = paint(),
      y = screen.findIndex((line) => line.includes(label));
    assert(y >= 0, `missing ${label}`);
    return { x: visibleWidth(screen[y].slice(0, screen[y].indexOf(label))), y };
  };
  // The normal control is bare `stop`; a confirmation is `confirm stop`.
  const locateNormalStop = () => {
    const screen = paint(),
      y = screen.findIndex((line) => line.includes("stop") && !line.includes("confirm stop"));
    assert(y >= 0, "missing normal Stop");
    const at = screen[y].lastIndexOf("stop");
    return { x: visibleWidth(screen[y].slice(0, at)), y };
  };
  const send = (x, y, release) => {
    const raw = tui.parseSgrMouseEvent(`\x1b[<0;${x + 1};${y + 1}${release ? "m" : "M"}`);
    assert(raw);
    tui.handleMouseEvent(raw);
  };
  const click = (x, y) => {
    send(x, y, false);
    send(x, y, true);
  };
  return {
    tui,
    pane,
    view,
    stopped,
    clicks,
    paint,
    locate,
    locateNormalStop,
    send,
    click,
    advance: (ms) => {
      now += ms;
    },
  };
}

for (const change of ["settled", "reused"]) {
  test(`Stop rechecks the live Run after a confirmation press (${change})`, (t) => {
    let live;
    const h = mouseFixture(t, true, 120, { freshView: (view) => live ?? view });
    h.paint();
    h.pane.handleInput("s");
    const { x, y } = h.locate("confirm stop");
    h.send(x, y, false);
    // The presentation cache still shows run-a when Pi delivers the click.
    live =
      change === "settled"
        ? { ...h.view, status: "completed", execution_exited: true }
        : { ...h.view, run_id: "run-b" };
    h.send(x, y, true);
    assert.deepEqual(h.clicks, [1]);
    assert.deepEqual(h.stopped, []);
    assert(!h.paint().some((line) => line.includes("confirm stop")));

    h.view.run_id = "run-b";
    live = undefined;
    h.tui.requestRender();
    const stop = h.locateNormalStop();
    h.advance(501);
    h.click(stop.x, stop.y);
    const confirm = h.locate("confirm stop");
    h.advance(501);
    h.click(confirm.x, confirm.y);
    assert.deepEqual(h.stopped, ["run-b"]);
  });
}

test("focus loss retires a held Stop confirmation, not the next press", (t) => {
  const h = mouseFixture(t, true, 120);
  h.paint();
  h.pane.handleInput("s");
  const { x, y } = h.locate("confirm stop");
  h.send(x, y, false);
  assert(h.pane.focused);
  h.tui.setFocus(null);
  assert(!h.pane.focused);
  h.tui.setFocus(h.pane);
  h.send(x, y, true);
  assert.deepEqual(h.clicks, [1], "Pi still delivers the trailing click");
  assert.deepEqual(h.stopped, []);
  h.advance(501);
  h.click(x, y);
  assert.deepEqual(h.stopped, ["run-a"]);
});

for (const frame of [false, true])
  for (const width of [80, 120])
    for (let offset = 0; offset < "stop".length; offset++) {
      test(`rapid clicks cannot confirm Stop through the SDK (frame=${frame}, width=${width}, offset=${offset})`, (t) => {
        const h = mouseFixture(t, frame, width),
          initial = h.locateNormalStop();
        const x = initial.x + offset,
          y = initial.y;
        h.click(x, y);
        assert.deepEqual(h.stopped, [], "the initial click only arms confirmation");
        const confirmation = h.locate("confirm stop");
        assert.equal(confirmation.y, y);
        assert(
          x >= confirmation.x && x < confirmation.x + "confirm stop".length,
          "the original click lies in the new action",
        );
        h.advance(50);
        h.click(x, y);
        h.paint();
        assert.deepEqual(
          h.stopped,
          [],
          "a double-click must not stop the task, even with an intervening repaint",
        );
        h.advance(50);
        h.click(x, y);
        h.paint();
        assert.deepEqual(h.stopped, [], "a triple-click must not confirm either");
        assert.deepEqual(
          h.clicks,
          [1, 2, 3],
          "button gestures use SDK component click counts, independent of changed label text",
        );
        h.advance(501);
        h.click(x, y);
        h.paint();
        assert.deepEqual(h.clicks, [1, 2, 3, 1]);
        assert.deepEqual(
          h.stopped,
          ["run-a"],
          "a later deliberate single click confirms the original Run",
        );
      });
    }

for (const frame of [false, true])
  for (const status of ["running", "queued"])
    for (const fits of [false, true]) {
      // Only the 48-column confirmation is reserved (+6 framed): the title row,
      // not the footer, keeps the live status, so queued shares the boundary.
      const minimum = frame ? 54 : 48;
      const width = minimum - (fits ? 0 : 1);
      test(`SDK footer honors the complete best-effort hint boundary (frame=${frame}, status=${status}, width=${width})`, (t) => {
        const h = mouseFixture(t, frame, width, { status });
        if (!fits) {
          assert(!h.paint().some((line) => line.includes("stop") || line.includes("confirm stop")));
          h.pane.handleInput("s");
          h.pane.handleInput("\x13");
          assert.deepEqual(h.stopped, []);
          return;
        }
        const initial = h.locateNormalStop();
        assert.equal(initial.x + "stop".length, width - (frame ? 3 : 0));
        h.click(initial.x + "stop".length - 1, initial.y);
        const confirmation = h.locate("confirm stop");
        assert.equal(confirmation.x + "confirm stop".length, width - (frame ? 3 : 0));
        assert(
          h.paint()[confirmation.y].includes("best-effort · Ctrl+S · Esc cancel · confirm stop"),
        );
        h.advance(501);
        h.click(confirmation.x, confirmation.y);
        assert.deepEqual(h.stopped, ["run-a"]);
      });
    }

for (const frame of [false, true])
  for (const elapsed of [9999, 10000]) {
    test(`real SDK gesture cannot execute an expired unpainted confirmation (frame=${frame}, elapsed=${elapsed})`, (t) => {
      const h = mouseFixture(t, frame, 120),
        initial = h.locateNormalStop();
      h.click(initial.x, initial.y);
      const confirmation = h.locate("confirm stop");
      h.advance(elapsed);
      // No intervening SDK render: press/release must reject stale action paint.
      h.click(confirmation.x + "confirm stop".length - 1, confirmation.y);
      assert.deepEqual(h.stopped, elapsed < 10000 ? ["run-a"] : []);
      if (elapsed === 10000) {
        assert(h.paint().some((line) => line.includes("stop") && !line.includes("confirm stop")));
        h.pane.handleInput("\x13");
        assert.deepEqual(h.stopped, []);
        const fresh = h.locateNormalStop();
        h.advance(501);
        h.click(fresh.x, fresh.y);
        const armed = h.locate("confirm stop");
        h.advance(501);
        h.click(armed.x, armed.y);
        assert.deepEqual(
          h.stopped,
          ["run-a"],
          "only fresh painted gestures restore cancellation intent",
        );
      }
    });
  }

for (const frame of [false, true]) {
  test(`a held or moved Stop press does not arm confirmation (frame=${frame})`, (t) => {
    const h = mouseFixture(t, frame, 120),
      { x, y } = h.locateNormalStop();
    assert.equal(
      h.pane.handleMouse({ type: "press", button: "left", x: x - 1, y }),
      undefined,
      "text beside the button retains ordinary selection behavior",
    );
    h.send(x, y, false);
    const normalStop = (lines) =>
      lines.some((line) => line.includes("stop") && !line.includes("confirm stop"));
    assert(normalStop(h.paint()), "press alone does not arm");
    h.send(x + 1, y, true);
    assert(normalStop(h.paint()), "a moved release does not arm");
    assert.deepEqual(h.clicks, []);
    assert.deepEqual(h.stopped, []);
    h.advance(501);
    h.click(x, y);
    assert(
      h.paint().some((line) => line.includes("confirm stop")),
      "a later unmoved gesture still works",
    );
  });

  test(`keyboard-armed Stop accepts a deliberate pointer or keyboard confirmation (frame=${frame})`, (t) => {
    const h = mouseFixture(t, frame, 120);
    h.paint();
    h.pane.handleInput("s");
    const { x, y } = h.locate("confirm stop");
    h.click(x, y);
    assert.deepEqual(h.stopped, ["run-a"]);
    h.paint();
    h.pane.handleInput("s");
    h.paint();
    h.pane.handleInput("\x13");
    assert.deepEqual(
      h.stopped,
      ["run-a", "run-a"],
      "Ctrl+S remains a separate explicit confirmation",
    );
  });
}
