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
  keyboard: true,
  row: 0,
  slotRow: 0,
  current: "lead",
  stops: ["off", "lead"],
  blocking: 0,
  filter: "",
  models: [{ ref: "local/new" }],
  modelCount: 1,
  modelRef: "local/old",
});

const spanText = (span) => (typeof span === "string" ? span : span.text);

function assertStyle({ rows, paint }, label, color, { bold, key } = {}) {
  for (const [index, row] of rows.entries()) {
    if (!Array.isArray(row) || (key && !paint.rows[index].keys?.includes(key))) continue;
    const start = row.map(spanText).join("").indexOf(label);
    if (start < 0) continue;
    const spans = row.flatMap((span) => Array(spanText(span).length).fill(span));
    for (let i = 0; i < label.length; i++) {
      if (label[i] === " ") continue;
      const span = spans[start + i];
      assert.equal(span.color, color, `${label} color at ${i}`);
      if (bold !== undefined) assert.equal(span.bold === true, bold, `${label} weight at ${i}`);
    }
    return;
  }
  assert.fail(`missing ${label}${key ? ` on ${key}` : ""}`);
}

test("current mode and preset keep their marks without keyboard emphasis", () => {
  for (const [width, mode] of [
    [80, "● Lead"],
    [12, "Lead"],
  ]) {
    const presets = { ...view, focus: "presets", routing: { ...routing, edited: () => true } };
    const active = layoutDelegation(presets, width, 32);
    const idle = layoutDelegation({ ...presets, keyboard: false }, width, 32);
    assert.deepEqual(idle.paint, active.paint);
    const key = "preset:team";
    assertStyle(active, mode, "accent", { key: "mode", bold: true });
    assertStyle(idle, mode, undefined, { key: "mode", bold: true });
    assertStyle(active, "team", "accent", { key, bold: true });
    assertStyle(idle, "team", undefined, { key });
    assertStyle(active, "●", "accent", { key });
    assertStyle(idle, "●", undefined, { key });
    assertStyle(idle, "*", "accent", { key });
    if (width === 80) {
      assertStyle(active, "▎", "accent");
      assertStyle(idle, "▎", "dim");
      assertStyle(idle, "changed", "accent");
    }
    const off = layoutDelegation({ ...presets, current: "off", keyboard: false }, width, 32);
    assertStyle(off, width === 80 ? "● Off" : "Off", "warning", { key: "mode", bold: true });
  }
});

test("keyboard focus on a different preset is distinct from the current preset", () => {
  const presets = { ...view, focus: "presets", routing: { ...routing, presets: ["solo", "team"] } };
  const active = layoutDelegation(presets, 80, 32);
  const key = "preset:team";
  assertStyle(active, "solo", "accent", { key: "preset:solo", bold: true });
  assertStyle(active, "team", "accent", { key, bold: false });
  const idle = layoutDelegation({ ...presets, keyboard: false }, 80, 32);
  assertStyle(idle, "team", undefined, { key });
  assertStyle(idle, "●", undefined, { key });
});

test("the model picker keeps the current model mark without claiming focus", () => {
  const picker = { ...view, models: [{ ref: "local/old" }] };
  const active = layoutDelegation(picker, 80, 32);
  const idle = layoutDelegation({ ...picker, keyboard: false }, 80, 32);
  const key = "model:team:d5:local/old";
  assertStyle(active, "●", "accent", { key });
  assertStyle(idle, "●", undefined, { key });
  assert.deepEqual(idle.paint, active.paint);
});

test("preview and feedback keep their colors without the keyboard", () => {
  const idle = { ...view, keyboard: false, stops: ["off", "lead", "assist"] };
  const preview = layoutDelegation({ ...idle, preview: "assist" }, 80, 32);
  assertStyle(preview, "◉ Assist", "accent");
  assertStyle(preview, "▎", "accent");
  const blocked = layoutDelegation({ ...idle, preview: "off", blocking: 1 }, 80, 32);
  assertStyle(blocked, "◉ Off", "warning");
  assertStyle(blocked, "▎", "warning");
  const note = { text: "Saved", tone: "success" };
  assertStyle(layoutDelegation({ ...idle, note }, 80, 32), "▎", "success");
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
  const text = ({ rows }) => rows.flat().map(spanText).join("");
  const before = text(initial);
  const during = text(preview);
  assert.match(before, /Lead the work\./);
  assert.doesNotMatch(before, /Cannot turn off/);
  assert.match(during, /Cannot turn off: 1 unfinished/);
  assert.doesNotMatch(during, /Lead the work\./);
  assert.deepEqual(preview.paint, initial.paint);
  assert.equal(preview.paint.mode, "lead");
  assert.equal(preview.paint.rows.length, preview.rows.length);
});
