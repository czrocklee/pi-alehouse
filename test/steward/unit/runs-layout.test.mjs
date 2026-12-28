import assert from "node:assert/strict";
import test from "node:test";
import { visibleWidth } from "@earendil-works/pi-tui";
import { renderRunsTable, renderRunTitle } from "../../../dist/packages/steward/ui/runs-layout.js";
import { detailView, plainTheme as theme } from "../../support/detail-fixture.mjs";

const runs = ["integration-checker-east", "integration-checker-west"].map((name) =>
  detailView(name, { task: 123, description: "Review" }),
);

test("Runs keeps full 24-character Agent names when they fit", () => {
  const { rows } = renderRunsTable(runs, runs[0], 120, theme, 0);
  for (const [i, run] of runs.entries()) assert.ok(rows[i].includes(`${run.name} #123`));
});

test("narrow Runs distinguish matching prefixes without losing the task number or label", () => {
  const { rows } = renderRunsTable(runs, runs[0], 28, theme, 0);
  for (const row of rows) {
    assert.ok(visibleWidth(row) <= 28, row);
    assert.match(row, / #123 +Review/);
  }
  assert.match(rows[0], /east #123/);
  assert.match(rows[1], /west #123/);
});

test("Runs drops figures before clipping a task that fits", () => {
  const run = detailView("oak", { description: "Check parser on Windows" });
  const { rows } = renderRunsTable([run], run, 42, theme, 0);
  assert.ok(visibleWidth(rows[0]) <= 42);
  assert.match(rows[0], /oak #1 +Check parser on Windows/);
});

test("narrow rows and Run titles expose the distinguishing middle of matching names", () => {
  const peers = ["a", "b"].map((id) =>
    detailView(`integration-${id}-validation`, { description: "Probe" }),
  );
  const { rows } = renderRunsTable(peers, peers[0], 20, theme, 0);
  for (const [i, run] of peers.entries()) {
    const title = renderRunTitle(run, 20, theme, peers);
    for (const line of [rows[i], title]) {
      assert.ok(visibleWidth(line) <= 20, line);
      assert.match(line, i === 0 ? /\ba\b.* #1/ : /\bb\b.* #1/);
    }
  }
});
