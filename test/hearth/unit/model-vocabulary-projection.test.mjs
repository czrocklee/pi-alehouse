import assert from "node:assert/strict";
import test from "node:test";
import { errorReply, taskReply } from "../../../dist/packages/hearth/tools/replies.js";

test("error projection keeps codes, parameters and caller path bytes unchanged", () => {
  // Codes and parameter keys pass through; path text is never rewritten.
  for (const [code, key] of [
    ["INVALID_PARAMETERS", "after.1"],
    ["AGENT_NOT_FOUND", "agent"],
    ["INVALID_CURSOR", "cursor"],
  ]) {
    const path = "src/agent/after.1/cursor/src";
    const diagnostic = "Do not rewrite this path: src/agent.";
    const details = Object.freeze({ key, requested: path, path, resolution: diagnostic });
    const projected = errorReply(Object.freeze({ code, details })).error;
    assert.equal(projected.code, code);
    assert.equal(projected.parameter, key);
    assert.equal(projected.path, path);
    assert.equal(projected.requested, path);
    assert.equal(projected.resolution, diagnostic);
  }
  assert.deepEqual(
    errorReply({ code: "FIXTURE", details: { reason: "diagnostic", resolution: "unchanged" } }),
    { error: { code: "FIXTURE", reason: "diagnostic", resolution: "unchanged" } },
    "nested error.reason is not the observation or task outcome namespace",
  );
});

test("defensive typed answer-error projection preserves the public answer field", () => {
  // Synthetic helper coverage: the raw schema rejects invalid model text first.
  const answer = errorReply({
    code: "INVALID_ANSWER",
    details: { key: "answer", resolution: "Answer this question." },
  }).error;
  assert.equal(answer.parameter, "answer");
  assert.equal(answer.resolution, "Answer this question.");
});

test("independent task replies share terminal causes and project user provenance without rewriting it", () => {
  const view = {
    name: "pine",
    task: 1,
    description: "Review local source",
    status: "failed",
    phase: "settled",
    execution_exited: true,
    resumable: true,
    stop_source: "user",
    outcome: { status: "failed", reason: "output_limit", limit_reached: false },
  };
  const row = taskReply(view, () => "pine");
  assert.equal(row.outcome_reason, "output_limit");
  assert.equal(row.stopped_by, "user");
  assert.equal(Object.hasOwn(row, "reason"), false);
  assert.equal(Object.hasOwn(row, "stop_source"), false);
  assert.equal(view.stop_source, "user");
  assert.equal(view.outcome.reason, "output_limit");
  const finishing = taskReply(
    { ...view, status: "running", phase: "finalizing", finalization_pending: true },
    () => "pine",
  );
  assert.equal(finishing.status, "finishing");
  assert.equal(finishing.outcome_reason, undefined);
  const unknown = taskReply(
    { ...view, outcome: { ...view.outcome, reason: "future-cause" } },
    () => "pine",
  );
  assert.equal(unknown.outcome_reason, "other");
});
