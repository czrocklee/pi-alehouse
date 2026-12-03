import assert from "node:assert/strict";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { DetailPane } from "../../../dist/packages/steward/ui/agent-detail.js";
import { renderRetainedRunResult } from "../../../dist/packages/steward/ui/agent-detail-fields.js";
import { spec } from "../../support/controller-fixture.mjs";

initTheme(undefined, false);
const theme = { fg: (_color, text) => text, bold: (text) => text };

test("Agent Info never reuses a cached result across Owner or generation changes", (t) => {
  let view = {
    owner_id: "initial-owner",
    generation: "initial-generation",
    agent_id: "same-agent",
    run_id: "same-run",
    task: 1,
    name: "otter",
    description: "Controlled task",
    spec: spec,
    status: "completed",
    phase: "settled",
    execution_exited: true,
    cleanup_errors: [],
    discarded_inputs: [],
    result_ref: { scope: "owner_memory", run_id: "same-run" },
  };
  const live = { active_tools: [], tool_uses: 0, preview: "" };
  const read = t.mock.fn(({ owner_id, generation }) =>
    generation === "initial-generation"
      ? { text: `Result from ${owner_id}`, moreRetained: false, retentionTruncated: false }
      : undefined,
  );
  const pane = new DetailPane({
    initial: view.agent_id,
    tui: { terminal: { columns: 140, rows: 60 }, requestRender() {} },
    theme,
    snapshot: () => [{ agent_id: view.agent_id, input: { view, live } }],
    transcript: () => undefined,
    readRetainedResult: read,
    done() {},
  });
  t.after(() => pane.dispose());
  const paint = () => pane.render(130).join("\n");
  assert.match(paint(), /No transcript available/);
  pane.handleInput("i");
  assert.match(paint(), /Result from initial-owner/);
  view = { ...view, owner_id: "replacement-owner" };
  assert.match(paint(), /Result from replacement-owner/);
  assert.doesNotMatch(paint(), /Result from initial-owner/);
  view = { ...view, generation: "replacement-generation" };
  assert.match(paint(), /Retained result unavailable/);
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
