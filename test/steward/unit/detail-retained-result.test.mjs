import assert from "node:assert/strict";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { AgentsPanel } from "../../../dist/packages/steward/ui/agents-panel.js";
import { renderRetainedRunResult } from "../../../dist/packages/steward/ui/agent-detail-fields.js";
import { detailEntry, detailView, plainTheme as theme } from "../../support/detail-fixture.mjs";

initTheme(undefined, false);

const settledView = (id, run_id = `run-${id}`) =>
  detailView(id, {
    owner_id: "initial-owner",
    generation: "initial-generation",
    run_id,
    result_ref: { scope: "owner_memory", run_id },
  });

test("Agent Info never reuses a cached result across Owner or generation changes", (t) => {
  let view = settledView("same-agent", "same-run");
  const read = t.mock.fn(({ owner_id, generation }) =>
    generation === "initial-generation"
      ? { text: `Result from ${owner_id}`, moreRetained: false, retentionTruncated: false }
      : undefined,
  );
  const pane = new AgentsPanel({
    initialAgentId: view.agent_id,
    tui: { terminal: { columns: 140, rows: 60 }, requestRender() {} },
    theme,
    snapshot: () => [detailEntry(view)],
    transcript: () => undefined,
    readRetainedResult: read,
    done() {},
  });
  t.after(() => pane.dispose());
  const paint = () => pane.render(130).join("\n");
  assert.match(paint(), /The transcript is unavailable\./);
  pane.handleInput("i");
  assert.match(paint(), /Result from initial-owner/);
  view = { ...view, owner_id: "replacement-owner" };
  assert.match(paint(), /Result from replacement-owner/);
  assert.doesNotMatch(paint(), /Result from initial-owner/);
  view = { ...view, generation: "replacement-generation" };
  assert.match(paint(), /The retained result is unavailable\./);
  assert.doesNotMatch(paint(), /Result from replacement-owner/);
  paint();
  const identity = { agent_id: "same-agent", run_id: "same-run" };
  assert.deepEqual(
    read.mock.calls.map(({ arguments: [target] }) => target),
    [
      { ...identity, owner_id: "initial-owner", generation: "initial-generation" },
      { ...identity, owner_id: "replacement-owner", generation: "initial-generation" },
      { ...identity, owner_id: "replacement-owner", generation: "replacement-generation" },
    ],
  );
});

function infoPane(t, duringRead, { frame, visible, requestRender = () => {} } = {}) {
  const entries = [settledView("otter"), settledView("fox")].map(detailEntry);
  const pane = new AgentsPanel({
    initialAgentId: "otter",
    tui: { terminal: { columns: 140, rows: 60 }, requestRender },
    theme,
    frame,
    visible,
    snapshot: () => entries,
    transcript: () => undefined,
    readRetainedResult() {
      duringRead(pane);
      return { text: "Retained text", moreRetained: false, retentionTruncated: false };
    },
    done() {},
  });
  t.after(() => pane.dispose());
  return pane;
}

test("selecting another Agent during a retained read cancels the old Info frame and hits", (t) => {
  const pane = infoPane(t, (pane) => pane.activate("fox"));
  pane.handleInput("i");
  const outer = pane.render(130);
  // Docked Info's ← Transcript link starts immediately below the title.
  const hit = pane.handleMouse({ type: "click", button: "left", x: 0, y: 1, width: 130 });
  assert.deepEqual({ rows: outer.length, hit }, { rows: 0, hit: undefined });
  const fresh = pane.render(130);
  assert.match(fresh[0], /fox/);
  assert.match(fresh.join("\n"), /The transcript is unavailable\./);
});

for (const selected of ["otter", "fox"]) {
  test(`a retained read cannot overwrite a newer paint's tabs with ${selected} selected`, (t) => {
    let inner;
    const pane = infoPane(t, (pane) => {
      if (selected === "fox") pane.activate("fox");
      inner = pane.render(100);
    });
    pane.handleInput("i");
    assert.deepEqual(pane.render(130), []);
    assert.ok(inner[0].includes(selected));
    const other = selected === "fox" ? "otter" : "fox";
    const footer = inner.at(-1);
    assert.ok(footer.includes(other));
    const x = visibleWidth(footer.slice(0, footer.indexOf(other)));
    pane.handleMouse({ type: "click", button: "left", x, y: inner.length - 1, width: 100 });
    assert.ok(pane.render(100)[0].includes(other));
  });
}

test("a nested Info paint gets a refresh when the retained result arrives", (t) => {
  let requested = false;
  const pane = infoPane(
    t,
    (pane) => {
      pane.render(100);
      requested = false;
    },
    {
      requestRender() {
        requested = true;
      },
    },
  );
  pane.handleInput("i");
  assert.deepEqual(pane.render(130), []);
  assert.ok(requested);
  assert.match(pane.render(100).join("\n"), /Retained text/);
});

test("hiding during a retained read retires the previous frame's close control", (t) => {
  let visible = true;
  const pane = infoPane(
    t,
    () => {
      visible = false;
    },
    { frame: true, visible: () => visible },
  );
  const before = pane.render(130);
  const y = before.findIndex((line) => line.includes("✕"));
  assert.ok(y >= 0);
  const x = visibleWidth(before[y].slice(0, before[y].indexOf("✕")));
  pane.handleInput("i");
  assert.deepEqual(pane.render(130), []);
  visible = true;
  for (const type of ["press", "release", "click"])
    pane.handleMouse({ type, button: "left", x, y, width: 130 });
  assert.ok(pane.isOpen());
});

test("disposing during a retained read cancels the frame", (t) => {
  const pane = infoPane(t, (pane) => pane.dispose());
  pane.handleInput("i");
  assert.deepEqual(pane.render(130), []);
});

test("retained result display strips terminal protocols and labels local clipping separately", () => {
  const rows = renderRetainedRunResult(
    { text: "ab👩‍🔬".repeat(80), moreRetained: false, retentionTruncated: false },
    theme,
    20,
  );
  assert(rows.every((row) => visibleWidth(row) <= 20));
  assert.match(rows.slice(0, 2).join(" "), /Retained result · preview clipped/);
  assert.equal(rows.length, 2 + 12);
  const retained = renderRetainedRunResult(
    {
      text: "\x1b[31mshort\x1b]unfinished-protocol",
      moreRetained: false,
      retentionTruncated: true,
    },
    theme,
    60,
  );
  assert.deepEqual(retained, ["Retained result · Owner retention truncated", "short"]);
});
