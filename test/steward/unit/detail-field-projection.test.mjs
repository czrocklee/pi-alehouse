import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import {
  detailEntry,
  detailView,
  runningDetailView,
  plainTheme as theme,
} from "../../support/detail-fixture.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });
const { getDetailAttentionNotes, renderDetailAttention, renderDetailInfo, renderDetailSummary } =
  await jiti.import("../../../packages/steward/ui/agent-detail-fields.ts");
const { renderComposeFooter, renderDetailFooter } = await jiti.import(
  "../../../packages/steward/ui/agent-detail-controls.ts",
);
const { wrapPlainText } = await jiti.import("../../../packages/steward/ui/text.ts");

test("Info, attention and tab hits project the same unanswered Run without consuming updates", () => {
  const view = detailView("a", {
    name: "\x1b[31m艾\x1b[0m",
    status: "needs_input",
    has_question: true,
    question_id: "q_current",
    outcome: { question: "Which\nbranch?" },
    pending_updates: 2,
  });
  const current = detailEntry(view);
  const entries = [current, detailEntry(detailView("b", { user_steered: true }))];
  const before = structuredClone(entries);
  const { input } = current;
  const notes = getDetailAttentionNotes(input);
  assert.deepEqual(
    notes.map((note) => note.key),
    ["asked", "pending-updates"],
  );
  assert.deepEqual(renderDetailAttention(input, theme, 32, { maxRows: 1 }), [
    "? asked: Which bran… · +1 · info",
  ]);
  assert.deepEqual(renderDetailSummary(input, theme, 48), [
    "? needs answer · model/high · ↻1/80 · 1.0s",
  ]);
  const questionWidths = [];
  const info = renderDetailInfo(input, theme, 64, (value, width) => {
    if (value === view.outcome.question) questionWidths.push(width);
    return wrapPlainText(value, width);
  });
  assert.deepEqual(questionWidths, [52]);
  assert.match(info.join("\n"), /^ {2}asked {5}Which\n {12}branch\?$/m);

  const footer = (width) =>
    renderDetailFooter({
      entries,
      selected: current.agent_id,
      view,
      width,
      theme,
      spinnerFrame: 0,
      framed: true,
      x: 3,
      below: 0,
      available: false,
      confirming: false,
      hiddenNotes: notes.length,
    });
  const wide = footer(32);
  // The peer's admitted steer is informational. Only the selected tab is marked.
  assert.equal(wide.text, "? 艾 !  ✓ b ────────── Esc close");
  assert.deepEqual(wide.tabs[0], { agent_id: "a", from: 3, to: 10 });
  assert.equal(wide.action, undefined);
  const tiny = footer(9);
  assert.equal(tiny.text, "? ! ─ Esc");
  assert.deepEqual(tiny.tabs, [{ agent_id: "a", from: 3, to: 7 }]);
  assert.deepEqual(entries, before);
  assert.deepEqual(getDetailAttentionNotes(input), notes);
});

test("a finishing Run shows the question before an answer token exists", () => {
  const { input } = detailEntry(
    detailView("a", {
      status: "running",
      phase: "finalizing",
      finalization_pending: true,
      has_question: false,
      outcome: { status: "needs_input", question: "Which branch?" },
    }),
  );
  assert.match(renderDetailSummary(input, theme, 80)[0], /finishing/);
  assert.match(renderDetailAttention(input, theme, 80)[0], /asked: Which branch\?/);
});

test("Info does not report a turn-limit stop before the child exits", () => {
  const { input } = detailEntry(
    runningDetailView("a", { status: "stopping", stop_reason: "hard_budget", limit_reached: true }),
  );
  assert.match(renderDetailInfo(input, theme, 80).join("\n"), /limit\s+turn limit reached/);
});

test("narrow Info wraps the full question and cleanup diagnostic inside the pane", () => {
  const question = "Which branch? ABCDEFGHIJKLMNO";
  const cleanup = "未完成清理 👩‍💻 workspace-abcdefghijkl";
  const { input } = detailEntry(
    detailView("a", {
      status: "needs_input",
      outcome: { question },
      cleanup_errors: [cleanup],
    }),
  );
  for (const width of [12, 13, 16, 19, 20]) {
    const rows = renderDetailInfo(input, theme, width);
    assert(rows.every((row) => visibleWidth(row) <= width));
    const content = rows.join("").replaceAll(" ", "");
    for (const value of [question, cleanup])
      assert(content.includes(value.replaceAll(" ", "")), `${width}: ${rows.join("\n")}`);
  }
});

test("compose paints the caller's draft once in the remaining cells, even after input closes", () => {
  for (const [sendable, room, hint] of [
    [true, 19, "Enter send · Esc discard"],
    [false, 19, "! no input · Esc discard"],
  ]) {
    const calls = [];
    const { text: row } = renderComposeFooter({
      width: 48,
      hiddenNotes: 2,
      sendable,
      theme,
      input: (width) => {
        calls.push(width);
        return "draft".padEnd(width);
      },
    });
    assert.deepEqual(calls, [room]);
    assert.equal(row, `!2 ${"draft".padEnd(room)}  ${hint}`);
  }
});
