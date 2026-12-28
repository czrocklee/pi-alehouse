import assert from "node:assert/strict";
import test from "node:test";
import { CURSOR_MARKER, visibleWidth } from "@earendil-works/pi-tui";
import { AgentsPanel } from "../../../dist/packages/steward/ui/agents-panel.js";
import {
  detailEntry,
  detailView,
  plainTheme as theme,
  runningDetailView,
} from "../../support/detail-fixture.mjs";

function fixture(t, { centered = false, afterSnapshot, duringSlice } = {}) {
  const runs = [runningDetailView("oak")];
  const reader = {
    identity: runs[0],
    listRuns: () => runs.slice(),
    view: (id) => runs.find((run) => run.run_id === id),
  };
  const messages = [];
  let duringFrame;
  const transcript = {
    frame() {
      const callback = duringFrame;
      duringFrame = undefined;
      callback?.();
      return {
        lineCount: 1,
        slice() {
          duringSlice?.();
          return ["Transcript"];
        },
      };
    },
  };
  const pane = new AgentsPanel({
    tui: { terminal: { columns: 120, rows: 40 }, requestRender() {} },
    theme,
    initialAgentId: "oak",
    frame: centered,
    centeredResize: centered,
    runsSource: { reader },
    snapshot: () => {
      const latest = new Map(runs.map((run) => [run.agent_id, run]));
      const entries = [...latest.values()].filter((run) => run.resident).map(detailEntry);
      afterSnapshot?.();
      return entries;
    },
    transcript: () => transcript,
    onSteer: (id, text) => {
      messages.push([id, text]);
      return true;
    },
    onStop: () => assert.fail("unexpected Stop"),
    done() {},
  });
  t.after(() => pane.dispose());
  const paint = (callback) => {
    duringFrame = callback;
    return pane.render(120);
  };
  const reuse = () => {
    const { task, run_id } = runs.pop();
    runs.push(
      detailView("oak", { task, run_id }),
      runningDetailView("oak", { task: task + 1, run_id: `oak-${task + 1}` }),
    );
  };
  return { pane, paint, reuse, runs, messages };
}

function nestedPaint(t) {
  const h = fixture(t);
  assert.match(h.paint()[0], /oak.*#1/);
  let inner;
  const outer = h.paint(() => {
    h.reuse();
    inner = h.paint();
  });
  assert.deepEqual(outer, [], "the interrupted #1 frame must not replace #2");
  assert.match(inner[0], /oak.*#2/);
  assert.match(inner.at(-1), /message.*stop/);
  return h;
}

test("R follows the nested Agent paint, not the interrupted or newest Run", (t) => {
  const { pane, paint, reuse } = nestedPaint(t);
  reuse();
  pane.handleInput("R");
  assert.match(paint().join("\n"), /▸.*oak #2/);
});

for (const [key, name] of [
  ["k", "scroll"],
  ["\r", "unhandled Enter"],
]) {
  test(`R after ${name} in the same batch follows the displayed, now released Run`, (t) => {
    const { pane, paint, runs } = fixture(t);
    runs.push(runningDetailView("pine"));
    assert.match(paint()[0], /oak.*#1/);
    runs[0] = detailView("oak", { resident: false });
    pane.handleInput(key);
    pane.handleInput("R");
    assert.match(paint().join("\n"), /▸.*oak #1/);
  });
}

test("Runs is clickable on the painted footer when a transcript slice cancels the draft", (t) => {
  let cancel = false;
  const { pane, paint } = fixture(t, {
    duringSlice() {
      if (!cancel) return;
      cancel = false;
      pane.handleInput("\x1b");
    },
  });
  paint();
  pane.handleInput("M");
  assert.match(paint().at(-3), /Steer oak/);
  cancel = true;
  const lines = paint();
  const footer = lines.at(-1);
  assert.match(footer, /runs.*message/);
  const x = visibleWidth(footer.slice(0, footer.indexOf("runs")));
  pane.handleMouse({ type: "click", button: "left", x, y: lines.length - 1 });
  assert.match(paint()[0], /^Runs/);
});

test("an interrupted roster read cannot fall back from the Agent just painted", (t) => {
  let admit = false;
  const { pane, paint, runs } = fixture(t, {
    afterSnapshot() {
      if (!admit) return;
      admit = false;
      runs.push(runningDetailView("pine"));
      pane.activate("pine");
      assert.match(paint()[0], /pine.*#1/);
    },
  });
  assert.match(paint()[0], /oak.*#1/);
  admit = true;
  assert.deepEqual(paint(), []);
  pane.handleInput("R");
  assert.match(paint().join("\n"), /▸.*pine #1/);
});

test("M can still message the Run painted by a nested transcript render", (t) => {
  const { pane, paint, messages } = nestedPaint(t);
  pane.handleInput("M");
  assert.match(paint().join("\n"), /Steer oak #2/);
  pane.handleInput("hello");
  pane.handleInput("\r");
  assert.deepEqual(messages, [["oak-2", "hello"]]);
});

test("a centered draft loses its hardware cursor in the frame that loses focus", (t) => {
  const { pane, paint } = fixture(t, { centered: true });
  pane.focused = true;
  paint();
  pane.handleInput("m");
  pane.handleInput("keep me");
  assert.ok(paint().join("\n").includes(CURSOR_MARKER));
  const blurred = paint(() => {
    pane.focused = false;
  }).join("\n");
  assert.equal(pane.focused, false);
  assert.match(blurred, /keep me/);
  assert.ok(!blurred.includes(CURSOR_MARKER));
});

test("invalidate preserves the displayed Run for R across Agent reuse", (t) => {
  const { pane, paint, reuse } = fixture(t);
  assert.match(paint()[0], /oak.*#1/);
  reuse();
  pane.invalidate();
  pane.handleInput("R");
  assert.match(paint().join("\n"), /▸.*oak #1/);
});

for (const [key, prompt] of [
  ["S", /Ctrl\+S stop/],
  ["M", /Steer oak/],
]) {
  test(`invalidate keeps ${key} inactive until repaint, even across Agent reuse`, (t) => {
    const { pane, paint, reuse } = fixture(t);
    assert.match(paint().at(-1), /message.*stop/);
    pane.invalidate();
    pane.handleInput(key);
    assert.doesNotMatch(paint().join("\n"), prompt);
    reuse();
    pane.invalidate();
    pane.handleInput(key);
    assert.doesNotMatch(paint().join("\n"), prompt);
    pane.handleInput(key);
    assert.match(paint().join("\n"), prompt);
  });
}

test("selecting a different Agent before repaint retires the previous Runs anchor", (t) => {
  const { pane, paint, runs } = fixture(t);
  runs.unshift(runningDetailView("pine"));
  assert.match(paint()[0], /oak.*#1/);
  pane.activate("pine");
  pane.handleInput("R");
  assert.match(paint().join("\n"), /▸.*pine #1/);
});
