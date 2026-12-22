import assert from "node:assert/strict";
import test from "node:test";
import { layoutDelegation } from "../../../dist/packages/steward/ui/delegation-layout.js";

const routing = Object.freeze({
  presets: ["team"],
  preset: "team",
  savedPreset: "team",
  followsDefault: true,
  edited: () => false,
  guideline: () => "Lead the work.",
  slot: () => ({ model: "local/old", effort: "high", changed: { model: false, effort: false } }),
});
const view = Object.freeze({
  routing,
  focus: "models",
  row: 0,
  slotRow: 0,
  current: "lead",
  stops: ["off", "lead"],
  blocking: 0,
  save: true,
  filter: "",
  models: [{ ref: "local/new" }],
  modelCount: 1,
  modelRef: "local/old",
});

test("model selection outlives clipping but only real label cells get targets", () => {
  const clipped = layoutDelegation(view, 8, 1);
  assert.equal(clipped.modelRef, "local/new");
  assert.deepEqual(clipped.paint.rows[0].whole, { kind: "model", ref: "local/new" });
  assert.deepEqual(clipped.paint.rows[0].keys, ["model:team:d5:local/new"]);
  assert.deepEqual(clipped.paint.rows[0].hits, [{ start: 7, end: 8 }]);
  const marker = layoutDelegation(view, 3, 1);
  assert.equal(marker.modelRef, "local/new");
  assert.equal(marker.paint.rows[0].whole, undefined);
  assert.equal(marker.paint.rows[0].keys, undefined);
  const hidden = layoutDelegation(view, 80, 0);
  assert.equal(hidden.modelRef, "local/new");
  assert.deepEqual(hidden.paint.rows, []);
  assert.deepEqual(hidden.rows, []);
});

test("a blocked Off preview changes the guideline, not the mode or painted targets", () => {
  const presets = { ...view, focus: "presets", blocking: 1 };
  const initial = layoutDelegation(presets, 80, 32);
  const preview = layoutDelegation({ ...presets, preview: "off" }, 80, 32);
  const text = ({ rows }) =>
    rows
      .flat()
      .map((span) => (typeof span === "string" ? span : span.text))
      .join("");
  const before = text(initial);
  const during = text(preview);
  assert.match(before, /Lead the work\./);
  assert.doesNotMatch(before, /Can't turn off/);
  assert.match(during, /Can't turn off: 1 unfinished/);
  assert.doesNotMatch(during, /Lead the work\./);
  assert.match(during, /O off/);
  assert.deepEqual(preview.paint, initial.paint);
  assert.equal(preview.paint.mode, "lead");
  assert.equal(preview.paint.rows.length, preview.rows.length);
});
