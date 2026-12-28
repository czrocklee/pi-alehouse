import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { AgentsPanel } from "../../../dist/packages/steward/ui/agents-panel.js";
import {
  detailBounds,
  detailChromeHits,
  layoutDetailDock,
  overlayDetailMenu,
} from "../../../dist/packages/steward/ui/agent-detail-layout.js";
import { detailEntry, detailView, plainTheme as theme } from "../../support/detail-fixture.mjs";

test("a composer uses its reserved rows without displacing the status or duplicating alerts", () => {
  const { input } = detailEntry(
    detailView("oak", {
      status: "running",
      phase: "executing",
      execution_exited: false,
      user_steered: true,
      pending_updates: 2,
    }),
  );
  const dock = (bodyRows) =>
    layoutDetailDock(input, theme, {
      width: 80,
      bodyRows,
      info: false,
      recentSteer: true,
      allowTray: true,
      spinnerFrame: 0,
    });
  const tiny = dock(2);
  assert.equal(tiny.fixed.length, 1);
  assert.equal(tiny.hiddenNotes, 2);
  assert.deepEqual(detailBounds(12, 2, false, tiny.bands), {
    viewportHeight: 1,
    maxScroll: 11,
    fits: false,
  });
  assert.equal(dock(7).trayRows, 0);
  const tray = dock(8);
  assert.equal(tray.overflowNotes, 1);
  assert.equal(tray.hiddenNotes, 0);
  const composing = (dock) => ({ ...dock.bands, composeRows: dock.trayRows });
  assert.deepEqual(detailBounds(12, 8, false, composing(tray)), {
    viewportHeight: 3,
    maxScroll: 9,
    fits: true,
  });
  assert.equal(detailBounds(12, 8, false, tray.bands).viewportHeight, 5);
  const roomy = dock(14);
  assert.equal(roomy.overflowNotes, 0);
  assert.match(roomy.fixed.join("\n"), /Steer accepted/);
  assert.doesNotMatch(roomy.fixed.join("\n"), /user message admitted/);
  assert.equal(detailBounds(1, 14, false, composing(roomy)).viewportHeight, 3);
  assert.equal(detailBounds(1, 14, true, composing(roomy)).viewportHeight, 8);
});

test("a draft cancelled while reading the transcript leaves no phantom composer rows", (t) => {
  const entry = detailEntry(
    detailView("oak", { status: "running", phase: "executing", execution_exited: false }),
  );
  let cancel = false;
  const pane = new AgentsPanel({
    tui: { terminal: { columns: 100, rows: 24 }, requestRender() {} },
    theme,
    initialAgentId: "oak",
    snapshot: () => [entry],
    transcript: () => ({
      frame() {
        if (cancel) {
          cancel = false;
          pane.handleInput("\x1b");
        }
        return {
          lineCount: 100,
          slice: (start, count) => Array.from({ length: count }, (_, i) => `row ${start + i}`),
        };
      },
    }),
    onSteer: () => assert.fail("cancel must not send"),
    done: () => assert.fail("cancel must not close the pane"),
  });
  t.after(() => pane.dispose());
  const initial = pane.render(100);
  pane.handleInput("m");
  assert.match(pane.render(100).join("\n"), /Steer oak/);
  cancel = true;
  assert.deepEqual(pane.render(100), initial);
});

test("menu geometry replaces underlying targets without editing the reading window", () => {
  const hits = detailChromeHits(
    { text: "", tabs: [{ agent_id: "oak", from: 2, to: 7 }], menu: { from: 20, to: 26 } },
    9,
    2,
    3,
    true,
  );
  assert.deepEqual(hits.at(-1), { kind: "transcript", y: 3, from: 2, to: 14 });
  const page = Object.freeze(["first", "0123456789".repeat(3), "abcdefghij".repeat(3)]);
  const overlay = overlayDetailMenu(
    page,
    {
      from: 24,
      rows: ["  Info", " Tools"].map((row) => row.padStart(30)),
      items: [
        { kind: "info", y: 0, from: 26, to: 30 },
        { kind: "tools", y: 1, from: 25, to: 30 },
      ],
    },
    hits,
    30,
    2,
    4,
  );
  assert.deepEqual(overlay.rows.map(stripTerminalSequences), [
    "first",
    "012345678901234567890123  Info",
    "abcdefghijabcdefghijabcd Tools",
  ]);
  assert.deepEqual(overlay.chrome, [
    { kind: "menu", y: 9, from: 20, to: 26 },
    { kind: "info", y: 5, from: 28, to: 32 },
    { kind: "tools", y: 6, from: 27, to: 32 },
  ]);
  assert.deepEqual(
    hits.map(({ kind }) => kind),
    ["agent", "menu", "transcript"],
  );
});
