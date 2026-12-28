import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { visibleWidth } from "@earendil-works/pi-tui";
import { plainTheme as theme, runningDetailView, sgrTheme } from "../../support/detail-fixture.mjs";

// Direct source import: this regression must not depend on a build.
const jiti = createJiti(import.meta.url, { fsCache: false });
const { AgentsPanel } = await jiti.import("../../../packages/steward/ui/agents-panel.ts");

const { renderDetailFooter } = await jiti.import(
  "../../../packages/steward/ui/agent-detail-controls.ts",
);
const { detailChromeHits, overlayDetailMenu } = await jiti.import(
  "../../../packages/steward/ui/agent-detail-layout.ts",
);
const { renderDetailActionsMenu } = await jiti.import(
  "../../../packages/steward/ui/agent-detail-actions-menu.ts",
);

const config = {
  provider: "fixture",
  model: "controlled",
  thinking: "off",
  difficulty: 3,
  cwd: "/tmp",
};
const live = { active_tools: [], tool_uses: 0, preview: "" };
const entries = ["p0", "p1", "p2"].map((id) => ({
  agent_id: id,
  input: { view: runningDetailView(id, { description: `Task ${id}`, spec: config }), live },
}));

const footer = (overrides = {}) =>
  renderDetailFooter({
    width: 120,
    entries,
    selected: "p0",
    below: 5,
    view: entries[0].input.view,
    available: true,
    confirming: false,
    messaging: true,
    menu: true,
    showRunsEntry: true,
    spinnerFrame: 0,
    theme,
    framed: false,
    x: 0,
    ...overrides,
  });

test("Runs hits cover the inline footer hint, then only the popup row while open", () => {
  assert.ok(footer({ theme: sgrTheme }).text.includes("\x1b[1mr\x1b[22muns"));
  for (const [framed, borderLabels, x] of [
    [false, false, 0],
    [true, false, 2],
    [true, true, 3],
    [true, true, 7],
  ]) {
    const edge = footer({ framed, borderLabels, x });
    assert.equal(edge.tabs[0].from, x);
    const at = edge.text.indexOf("runs");
    assert.ok(at >= 0);
    const from = x + visibleWidth(edge.text.slice(0, at));
    const hits = detailChromeHits(edge, 10, 2, 1, false, "pane");
    assert.deepEqual(
      hits.find((hit) => hit.kind === "runs"),
      { kind: "runs", y: 10, from, to: from + 4 },
    );
    const menu = renderDetailActionsMenu({
      width: 40,
      height: 6,
      info: false,
      toolsExpanded: false,
      showRunsEntry: true,
      selected: 2,
      theme,
    });
    const { rows, chrome } = overlayDetailMenu(Array(6).fill(""), menu, hits, 40, 2, 1);
    const y = rows.findIndex((row) => row.includes("▸ Runs"));
    assert.ok(y >= 0);
    const start = 2 + visibleWidth(rows[y].slice(0, rows[y].indexOf("▸ Runs")));
    assert.deepEqual(
      chrome.filter((hit) => hit.kind === "runs"),
      [{ kind: "runs", y: y + 1, from: start, to: start + 6 }],
    );
  }
});

test("Runs yields to the existing footer and to modes that own the keys", () => {
  for (const mode of ["composing", "confirming", "resizing"]) {
    const edge = footer({ [mode]: true });
    assert.equal(edge.runsEntryRange, undefined, mode);
    assert.doesNotMatch(edge.text, /\bruns\b/, mode);
  }
  const full = footer();
  const width = full.tabs.at(-1).to + visibleWidth(full.text) - full.tail.from;
  assert.deepEqual(footer({ width }), footer({ width, showRunsEntry: false }));
  assert.ok(
    footer({ width: width + 1 }).runsEntryRange,
    "one gap column fits all the tabs and hints",
  );
});

function fixture(t, { width = 120, visible } = {}) {
  const tui = { terminal: { columns: width, rows: 40 }, requestRender() {} };
  const selections = [];
  const pane = new AgentsPanel({
    tui,
    theme,
    initialAgentId: "p0",
    done() {},
    snapshot: () => entries,
    onSelect: (id) => selections.push(id),
    transcript: () => undefined,
    visible,
  });
  t.after(() => pane.dispose());
  const paint = (w = tui.terminal.columns) => pane.render(w);
  const locate = (label, lines = paint()) => {
    const y = lines.findIndex((line) => line.includes(label));
    assert.ok(y >= 0, `missing ${label}`);
    return { x: visibleWidth(lines[y].slice(0, lines[y].indexOf(label))), y };
  };
  const press = (x, y) => pane.handleMouse({ type: "press", button: "left", x, y });
  const click = (x, y) => pane.handleMouse({ type: "click", button: "left", x, y });
  return { pane, tui, selections, paint, locate, press, click };
}

test("a painted chrome press is claimed; only the click activates", (t) => {
  const h = fixture(t);
  const tab = h.locate("p1");
  assert.deepEqual(h.press(tab.x, tab.y), { handled: true });
  assert.deepEqual(h.selections, [], "press alone never navigates");
  assert.deepEqual(h.click(tab.x, tab.y), { handled: true });
  assert.deepEqual(h.selections, ["p1"]);
  // The next click navigates again: activation is per click.
  const next = h.locate("p2");
  h.click(next.x, next.y);
  assert.deepEqual(h.selections, ["p1", "p2"]);
});

test("presses over the body keep ordinary selection behavior", (t) => {
  const h = fixture(t);
  h.paint();
  assert.equal(h.press(2, 2), undefined, "a non-control press is not claimed");
  assert.equal(h.click(2, 2), undefined, "a non-control click is not claimed");
  assert.deepEqual(h.selections, []);
});

test("stale geometry voids painted chrome hits", (t) => {
  const h = fixture(t);
  const tab = h.locate("p1");
  h.tui.terminal.columns = 100; // Resize without an intervening repaint.
  assert.equal(h.press(tab.x, tab.y), undefined);
  assert.equal(h.click(tab.x, tab.y), undefined);
  assert.deepEqual(h.selections, []);
  const fresh = h.locate("p1");
  assert.deepEqual(h.click(fresh.x, fresh.y), { handled: true });
  assert.deepEqual(h.selections, ["p1"]);
});

test("a mid-gesture page transition voids the painted chrome target", (t) => {
  const h = fixture(t);
  const tab = h.locate("p1");
  assert.deepEqual(h.press(tab.x, tab.y), { handled: true });
  h.pane.handleInput("i"); // The page flips before the release.
  assert.equal(h.click(tab.x, tab.y), undefined);
  assert.deepEqual(h.selections, []);
  const fresh = h.locate("p1");
  assert.deepEqual(h.click(fresh.x, fresh.y), { handled: true });
  assert.deepEqual(h.selections, ["p1"]);
});

test("a hidden pane never claims or activates chrome", (t) => {
  let shown = true;
  const h = fixture(t, { visible: () => shown });
  const tab = h.locate("p1");
  shown = false; // Permission yield hides the mounted pane without disposing it.
  assert.equal(h.press(tab.x, tab.y), undefined);
  assert.equal(h.click(tab.x, tab.y), undefined);
  assert.deepEqual(h.selections, []);
  shown = true;
  const fresh = h.locate("p1");
  assert.deepEqual(h.click(fresh.x, fresh.y), { handled: true });
  assert.deepEqual(h.selections, ["p1"]);
});
