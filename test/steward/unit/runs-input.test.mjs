import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { AgentsPanel } from "../../../dist/packages/steward/ui/agents-panel.js";
import {
  detailEntry,
  detailView,
  plainTheme as theme,
  runningDetailView,
} from "../../support/detail-fixture.mjs";

const enter = "\r",
  esc = "\x1b",
  confirm = "\x13";

function fixture(
  t,
  {
    centered = false,
    initialAgentId = "oak",
    runs = [
      detailView("oak", { description: "Diagnose" }),
      detailView("pine"),
      runningDetailView("oak", { task: 2, run_id: "oak-2", description: "Repair" }),
    ],
  } = {},
) {
  const view = (id) => runs.find((run) => run.run_id === id);
  const reader = {
    identity: runs[0],
    listRuns: () => runs.slice(),
    view,
    getResult: (id) => ({ snapshot: view(id), text: `Output for ${id}` }),
  };
  const snapshot = () => {
    const oak = runs.findLast((run) => run.agent_id === "oak");
    return oak ? [detailEntry(oak)] : [];
  };
  const stops = [],
    messages = [];
  const pane = new AgentsPanel({
    tui: { terminal: { columns: 120, rows: 40 }, requestRender() {} },
    theme,
    initialAgentId,
    frame: centered,
    centeredResize: centered,
    snapshot,
    freshSnapshot: snapshot,
    runsSource: { reader },
    transcript: () => undefined,
    done() {},
    onStop: (id) => stops.push(id),
    onSteer: (id, text) => {
      messages.push([id, text]);
      return true;
    },
  });
  t.after(() => pane.dispose());
  const paint = () => pane.render(120).map(stripTerminalSequences);
  const key = (data) => {
    pane.handleInput(data);
    return paint();
  };
  const mouse = (type, at) => pane.handleMouse({ type, button: "left", ...at });
  paint();
  return { pane, key, paint, mouse, reader, runs, stops, messages };
}

function cell(lines, label, y = lines.findIndex((line) => line.includes(label))) {
  const index = lines[y]?.indexOf(label) ?? -1;
  assert.ok(index >= 0, `Missing ${label} on row ${y}`);
  return { x: visibleWidth(lines[y].slice(0, index)), y };
}

test(". more reaches Runs as the third action", (t) => {
  const { key, paint } = fixture(t);
  assert.match(paint().at(-1), /\. more/);
  assert.match(key(".").join("\n"), /▸ Info/);
  assert.match(key("\t").join("\n"), /▸ Expand tools/);
  assert.match(key("\t").join("\n"), /▸ Runs/);
  assert.match(key(enter)[0], /^Runs/);
});

test("R retires an armed Stop even after returning to the same Agent", (t) => {
  const { key, stops } = fixture(t);
  assert.match(key("s").at(-1), /Ctrl\+S stop/);
  assert.match(key("R")[0], /^Runs/);
  const footer = key(esc).at(-1);
  assert.match(footer, /\bstop\b/);
  assert.doesNotMatch(footer, /Ctrl\+S stop/);
  key(confirm);
  assert.deepEqual(stops, []);
  key("s");
  key(confirm);
  assert.deepEqual(stops, ["oak-2"]);
});

test("a draft receives r and R as text", (t) => {
  const { key, messages } = fixture(t);
  key("m");
  key("r");
  key("R");
  key(enter);
  assert.deepEqual(messages, [["oak-2", "rR"]]);
});

test("a Runs row press cannot survive a keyboard round trip through Agent Detail at the same cell", (t) => {
  const { key, paint, mouse } = fixture(t);
  const at = cell(key("R"), "pine #1");
  assert.deepEqual(mouse("press", at), { handled: true });
  assert.match(key(esc)[0], /oak.*#2 Repair/);
  assert.deepEqual(cell(key("R"), "pine #1"), at);
  mouse("release", at);
  mouse("click", at);
  assert.match(paint()[0], /^Runs/);
  mouse("press", at);
  mouse("release", at);
  mouse("click", at);
  assert.match(paint().join("\n"), /Output for run-pine/);
});

function interruptNextRead(t, reader, method, interrupt) {
  const read = reader[method];
  t.mock.method(
    reader,
    method,
    (...args) => {
      const snapshot = read(...args);
      interrupt();
      return snapshot;
    },
    { times: 1 },
  );
}

for (const method of ["view", "listRuns"]) {
  test(`Left during ${method} keeps the earlier Run's title and result together`, (t) => {
    const { pane, key, paint, reader } = fixture(t, {
      runs: [
        detailView("oak", { description: "Diagnose" }),
        detailView("oak", { task: 2, run_id: "oak-2", description: "Repair" }),
      ],
    });
    assert.match(key("R").join("\n"), /▸.*oak #2.*Repair/);
    const results = t.mock.method(reader, "getResult");
    let inner;
    interruptNextRead(t, reader, method, () => {
      pane.handleInput("\x1b[D");
      if (method === "listRuns") inner = paint();
    });
    const assertFirstRun = (lines) => {
      assert.match(lines[0], /Run · oak #1.*Diagnose/);
      assert.match(lines.join("\n"), /Output for run-oak/);
      assert.doesNotMatch(lines.join("\n"), /Output for oak-2/);
    };
    const outer = key(enter);
    if (method === "listRuns") assertFirstRun(inner);
    assertFirstRun(paint());
    assertFirstRun(paint());
    if (outer.length) assertFirstRun(outer);
    assert.deepEqual(
      results.mock.calls.map(({ arguments: [id] }) => id),
      ["run-oak"],
    );
  });
}

test("Down during a list refresh keeps the newly selected row for Enter", (t) => {
  const { pane, key, paint, reader } = fixture(t);
  assert.match(key("R").join("\n"), /▸.*oak #2/);
  interruptNextRead(t, reader, "listRuns", () => pane.handleInput("\x1b[B"));
  paint();
  assert.match(paint().join("\n"), /▸.*pine #1/);
  assert.match(key(enter).join("\n"), /Run · pine #1[\s\S]*Output for run-pine/);
});

test("an Agent opened during a direct Runs read keeps its frame and controls", (t) => {
  const { pane, key, paint, mouse, reader, runs } = fixture(t, {
    initialAgentId: "",
    runs: [detailView("pine", { resident: false })],
  });
  assert.match(paint().at(-1), /Esc close/);
  let inner;
  const read = reader.getResult;
  t.mock.method(reader, "getResult", (id) => {
    runs.push(runningDetailView("oak", { description: "Repair" }));
    pane.activate("oak");
    inner = paint();
    return read(id);
  });
  assert.deepEqual(key(enter), [], "the interrupted Run cannot replace the Agent paint");
  assert.match(inner[0], /oak.*#1 Repair/);
  const at = cell(inner, "message", inner.length - 1);
  mouse("click", at);
  assert.match(paint().join("\n"), /Steer oak/);
});

test("teardown during a result read cannot publish a retired Owner's text", (t) => {
  const open = (generation) =>
    fixture(t, {
      initialAgentId: "",
      runs: [detailView("oak", { generation, resident: false })],
    });
  const old = open("previous");
  let fresh;
  t.mock.method(old.reader, "getResult", () => {
    old.pane.dispose();
    fresh = open("current");
    fresh.key(enter);
    return { snapshot: old.runs[0], text: "Previous evidence" };
  });
  assert.deepEqual(old.key(enter), []);
  assert.deepEqual(old.paint(), []);
  assert.match(fresh.paint().join("\n"), /Output for run-oak/);
});

test("a Runs footer press cannot cross reuse of the same Agent at the same cell", (t) => {
  const { mouse, runs, paint } = fixture(t, {
    runs: [detailView("oak", { description: "Diagnose" })],
  });
  const before = paint();
  assert.match(before[0], /oak.*#1 Diagnose/);
  const at = cell(before, "runs", before.length - 1);
  assert.deepEqual(mouse("press", at), { handled: true });
  runs.push(detailView("oak", { task: 2, run_id: "oak-2", description: "Repair" }));
  const after = paint();
  assert.match(after[0], /oak.*#2 Repair/);
  assert.deepEqual(cell(after, "runs", after.length - 1), at);
  mouse("release", at);
  mouse("click", at);
  assert.match(paint()[0], /oak.*#2 Repair/);
  mouse("press", at);
  mouse("release", at);
  mouse("click", at);
  assert.match(paint()[0], /^Runs/);
});

for (const detail of [false, true]) {
  test(`F2 hides the Runs ${detail ? "detail" : "list"} controls until resize ends`, (t) => {
    const { key } = fixture(t, { centered: true });
    const list = key("r");
    const before = detail ? key(enter) : list;
    const control = detail ? /#1.*#2.*info/ : /choose.*Enter open/;
    assert.match(before.at(-1), control);
    const resizing = key("\x1bOQ");
    assert.match(resizing[0], /Resize/);
    assert.doesNotMatch(resizing.at(-1), /↑↓|choose|Enter open|Esc back|#\d|←→|scroll|info/);
    assert.match(key(esc).at(-1), control);
  });
}

test("a new admission between press and click cannot redirect the gesture", (t) => {
  const { key, mouse, runs, paint } = fixture(t);
  const at = cell(key("r"), "oak #2");
  assert.deepEqual(mouse("press", at), { handled: true });
  runs.push(detailView("elm"));
  assert.match(paint()[at.y], /elm #1/);
  mouse("click", at);
  assert.match(paint()[0], /^Runs/);
  mouse("press", at);
  mouse("click", at);
  assert.match(paint().join("\n"), /Output for run-elm/);
});

for (const [label, keys, back] of [
  ["End then Up", ["\x1b[F", "\x1b[A"], 1],
  ["End then PageUp", ["\x1b[F", "\x1b[5~"], "page"],
  ["Down past the end then Up", ["\x1b[B", "\x1b[B", "\x1b[A"], 1],
]) {
  test(`${label} before repaint respects the end of the entire result`, (t) => {
    const { pane, reader, key, paint } = fixture(t, {
      initialAgentId: "",
      runs: [detailView("oak")],
    });
    const rows = Array.from({ length: 100 }, (_, i) => `Line ${i}`);
    const reads = [];
    reader.getResult = (id, { cursor }) => {
      reads.push(cursor);
      return {
        snapshot: reader.view(id),
        text: cursor ? rows.slice(50).join("\n") : rows.slice(0, 50).join("\n") + "\n",
        next_cursor: cursor ? undefined : "tail",
      };
    };
    const page = key(enter).filter((line) => line.startsWith("Line ")).length;
    assert.ok(page > 1 && page < 50);
    assert.deepEqual(reads, [undefined]);
    if (keys[0] !== "\x1b[F") assert.match(key("\x1b[F").join("\n"), /Line 99/);
    for (const input of keys) pane.handleInput(input);
    const last = rows.at(-1 - (back === "page" ? page : back));
    assert.equal(
      paint()
        .filter((line) => line.startsWith("Line "))
        .at(-1)
        .trim(),
      last,
    );
    assert.deepEqual(reads, [undefined, "tail"]);
  });
}

test("pending Info scroll survives switching to Result before repaint without scrolling it", (t) => {
  const description = Array.from({ length: 60 }, (_, i) => `Info line ${i}`).join("\n");
  const { key, pane, paint } = fixture(t, {
    initialAgentId: "",
    runs: [detailView("oak", { description })],
  });
  const result = key(enter);
  key("I");
  const end = key("\x1b[F");
  const oneBack = key("\x1b[A");
  assert.notDeepEqual(oneBack, end);
  key("\x1b[H");
  for (const input of ["\x1b[F", "\x1b[A", "I"]) pane.handleInput(input);
  assert.deepEqual(paint(), result);
  assert.deepEqual(key("I"), oneBack);
});

test("a cancelled arrow press cannot start a repeat on the new Runs selection", (t) => {
  const { key, mouse, paint } = fixture(t);
  const list = key("r");
  const down = cell(list, "↓ choose");
  mouse("press", down);
  assert.match(key("j").join("\n"), /▸.*pine #1/);
  mouse("release", down);
  mouse("click", down);
  mouse("press", down);
  mouse("release", down);
  mouse("click", { ...down, clickCount: 2 });
  assert.match(paint().join("\n"), /▸.*pine #1/);
  mouse("click", down);
  assert.match(paint().join("\n"), /▸.*oak #1/);
});

test("a second click cannot follow the Info hint into the Result hint", (t) => {
  const text = "line\n".repeat(60);
  const run = detailView("oak", { description: text });
  const { key, mouse, paint, reader } = fixture(t, { initialAgentId: "", runs: [run] });
  reader.getResult = () => ({ snapshot: run, text });
  const lines = key(enter);
  const at = cell(lines, "info", lines.length - 1);
  mouse("click", at);
  const info = paint();
  const result = cell(info, "result", info.length - 1);
  assert.equal(at.y, result.y);
  assert.ok(at.x >= result.x && at.x < result.x + "result".length);
  mouse("click", { ...at, clickCount: 2 });
  assert.match(paint().at(-1), /I result/);
  mouse("click", at);
  assert.match(paint().at(-1), /info/);
});

test("task tabs click through the selected Agent's Runs, skipping interleaved peers", (t) => {
  const { key, mouse, paint } = fixture(t);
  key("r");
  let lines = key(enter);
  assert.match(lines[0], /Run · oak #2/);
  for (const [task, id] of [
    [1, "run-oak"],
    [2, "oak-2"],
  ]) {
    mouse("click", cell(lines, `#${task}`, lines.length - 1));
    lines = paint();
    assert.ok(lines.join("\n").includes(`Output for ${id}`), `Expected result for ${id}`);
  }
});
