import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { AgentsPanel } from "../../../dist/packages/steward/ui/agents-panel.js";
import { plainTheme as theme } from "../../support/detail-fixture.mjs";
import { actionView } from "../detail-action-view.mjs";

const CONFIRM = "Ctrl+S stop";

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
  const view = actionView("a", "Mouse confirmation fixture", { status });
  const snapshot = (view) => [
    { agent_id: "a", input: { view, live: { active_tools: [], tool_uses: 0, preview: "" } } },
  ];
  const pane = new AgentsPanel({
    tui,
    theme,
    frame,
    initialAgentId: "a",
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
  // The normal control is `stop`; the prompt's names its key too.
  const locateNormalStop = () => {
    const screen = paint(),
      y = screen.findIndex((line) => line.includes("stop") && !line.includes(CONFIRM));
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
    const { x, y } = h.locate(CONFIRM);
    h.send(x, y, false);
    // The presentation cache still shows run-a when Pi delivers the click.
    live =
      change === "settled"
        ? { ...h.view, status: "completed", execution_exited: true }
        : { ...h.view, run_id: "run-b" };
    h.send(x, y, true);
    assert.deepEqual(h.clicks, [1]);
    assert.deepEqual(h.stopped, []);
    assert(!h.paint().some((line) => line.includes(CONFIRM)));

    h.view.run_id = "run-b";
    live = undefined;
    h.tui.requestRender();
    const stop = h.locateNormalStop();
    h.advance(501);
    h.click(stop.x, stop.y);
    const confirm = h.locate(CONFIRM);
    h.advance(501);
    h.click(confirm.x, confirm.y);
    assert.deepEqual(h.stopped, ["run-b"]);
  });
}

test("focus loss retires a held Stop confirmation, not the next press", (t) => {
  const h = mouseFixture(t, true, 120);
  h.paint();
  h.pane.handleInput("s");
  const { x, y } = h.locate(CONFIRM);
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
        const confirmation = h.locate(CONFIRM);
        assert.equal(confirmation.y, y);
        // Only the last cell of `stop` falls beside the new control.
        const inside = x >= confirmation.x && x < confirmation.x + CONFIRM.length;
        assert.equal(inside, offset < 3);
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
        if (inside)
          assert.deepEqual(
            h.clicks,
            [1, 2, 3],
            "button gestures use SDK component click counts, independent of changed label text",
          );
        h.advance(501);
        h.click(x, y);
        h.paint();
        assert.equal(h.clicks.at(-1), 1);
        assert.deepEqual(
          h.stopped,
          inside ? ["run-a"] : [],
          "a later deliberate single click on the control confirms the original Run",
        );
      });
    }

for (const frame of [false, true])
  for (const status of ["running", "queued"])
    for (const fits of [false, true]) {
      // Stop is offered where its whole 34-column prompt fits (+6 framed). The
      // summary row keeps the live status, so queued shares the boundary.
      const minimum = frame ? 40 : 34;
      const width = minimum - (fits ? 0 : 1);
      test(`SDK footer offers Stop only where its whole prompt fits (frame=${frame}, status=${status}, width=${width})`, (t) => {
        const h = mouseFixture(t, frame, width, { status });
        if (!fits) {
          assert(!h.paint().some((line) => line.includes("stop")));
          h.pane.handleInput("s");
          h.pane.handleInput("\x13");
          assert.deepEqual(h.stopped, []);
          return;
        }
        const initial = h.locateNormalStop();
        h.click(initial.x + "stop".length - 1, initial.y);
        const confirmation = h.locate(CONFIRM);
        assert(h.paint()[confirmation.y].includes("Stop a? · Ctrl+S stop · Esc cancel"));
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
      const confirmation = h.locate(CONFIRM);
      h.advance(elapsed);
      // No intervening SDK render: press/release must reject stale action paint.
      h.click(confirmation.x + CONFIRM.length - 1, confirmation.y);
      assert.deepEqual(h.stopped, elapsed < 10000 ? ["run-a"] : []);
      if (elapsed === 10000) {
        assert(h.paint().some((line) => line.includes("stop") && !line.includes(CONFIRM)));
        h.pane.handleInput("\x13");
        assert.deepEqual(h.stopped, []);
        const fresh = h.locateNormalStop();
        h.advance(501);
        h.click(fresh.x, fresh.y);
        const armed = h.locate(CONFIRM);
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
      lines.some((line) => line.includes("stop") && !line.includes(CONFIRM));
    assert(normalStop(h.paint()), "press alone does not arm");
    h.send(x + 1, y, true);
    assert(normalStop(h.paint()), "a moved release does not arm");
    assert.deepEqual(h.clicks, []);
    assert.deepEqual(h.stopped, []);
    h.advance(501);
    h.click(x, y);
    assert(
      h.paint().some((line) => line.includes(CONFIRM)),
      "a later unmoved gesture still works",
    );
  });

  test(`a double click on Esc cancel leaves the pane open (frame=${frame})`, (t) => {
    const h = mouseFixture(t, frame, 120);
    h.paint();
    h.pane.handleInput("s");
    const { x, y } = h.locate("Esc cancel");
    h.click(x + 1, y);
    assert.equal(h.locate("Esc close").y, y, "one click only cancels");
    h.advance(50);
    h.click(x + 1, y);
    assert(h.pane.isOpen(), "the second click of the same gesture does not close");
    h.advance(501);
    h.click(x + 1, y);
    assert(!h.pane.isOpen(), "a later click on Esc close does");
    assert.deepEqual(h.stopped, []);
  });

  test(`keyboard-armed Stop accepts a deliberate pointer or keyboard confirmation (frame=${frame})`, (t) => {
    const h = mouseFixture(t, frame, 120);
    h.paint();
    h.pane.handleInput("s");
    const { x, y } = h.locate(CONFIRM);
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
