import assert from "node:assert/strict";
import test from "node:test";
import { plainTheme as theme } from "../../support/detail-fixture.mjs";
import { isolateHome } from "./isolated-home.mjs";

await isolateHome("alehouse-detail-adaptive-reclaim-");

const { createJiti } = await import("jiti");
const { stripTerminalSequences, visibleWidth } = await import("@earendil-works/pi-tui");
const jiti = createJiti(import.meta.url, { fsCache: false });
const { renderDetailSummary, renderDetailTitle } = await jiti.import(
  "../../../packages/steward/ui/agent-detail-fields.ts",
);
const { live: activity, metricsView, reviewerSpec: config } = await import("./detail-reviewer.mjs");

const ansi = {
  fg: (_color, text) => `\x1b[36m${text}\x1b[39m`,
  bold: (text) => `\x1b[1m${text}\x1b[22m`,
};

const view = (overrides) =>
  metricsView(config(), { agent_cost: { amount: 3.456, partial: false }, ...overrides });
const live = activity();
const row = (overrides = {}, width = 120, paint = theme) =>
  renderDetailSummary({ view: view(overrides), live }, paint, width)[0];
const plain = (text) => stripTerminalSequences(text);
const title = (overrides, width) =>
  stripTerminalSequences(renderDetailTitle({ view: view(overrides), live }, theme, width));

// ---- The dock: a surviving model/effort reclaims cells freed by drops ----

test("the model/effort text reclaims cells freed by a dropped elapsed time", () => {
  // The bare elapsed time drops at 86; the model then grows back into every
  // freed cell, stopping at the full original text rather than at the floor.
  for (const [width, model] of [
    [86, "claude-op…"],
    [85, "claude-o…"],
    [80, "claude-opus…"],
    [72, "claude-opus-5/med…"],
    [58, "claude-opus-5/…"],
  ]) {
    const text = plain(row({}, width));
    assert.ok(visibleWidth(text) <= width, `${width}: fits: ${text}`);
    assert.ok(text.startsWith(`⠋ ${model} · `), `${width}: ${text}`);
    assert.doesNotMatch(text, /1m33s/, `${width}: the elapsed time stays dropped`);
  }
});

test("reclaim never reintroduces a dropped metric or reorders the ladder", () => {
  // Exact rows at each rung: elapsed, then the cache ratio, the Agent's total,
  // the usage pair, cost, routine turns, the model, and finally the clock/context.
  for (const [width, expected] of [
    [87, "⠋ clau… · ↻3/256 ctx ≈59k/500k · ↑80k (75.0%) ↓5.0k $1.23 ($3.46 total) · 1m33s turn 1s"],
    [86, "⠋ claude-op… · ↻3/256 ctx ≈59k/500k · ↑80k (75.0%) ↓5.0k $1.23 ($3.46 total) · turn 1s"],
    [81, "⠋ clau… · ↻3/256 ctx ≈59k/500k · ↑80k (75.0%) ↓5.0k $1.23 ($3.46 total) · turn 1s"],
    [80, "⠋ claude-opus… · ↻3/256 ctx ≈59k/500k · ↑80k ↓5.0k $1.23 ($3.46 total) · turn 1s"],
    [72, "⠋ claude-opus-5/med… · ↻3/256 ctx ≈59k/500k · ↑80k ↓5.0k $1.23 · turn 1s"],
    [58, "⠋ claude-opus-5/… · ↻3/256 ctx ≈59k/500k · $1.23 · turn 1s"],
    [47, "⠋ claude-opus… · ↻3/256 ctx ≈59k/500k · turn 1s"],
    [40, "⠋ clau… · ↻3/256 ctx ≈59k/500k · turn 1s"],
    [39, "⠋ claude-opu… · ctx ≈59k/500k · turn 1s"],
    [32, "⠋ ctx ≈59k/500k · turn 1s"],
  ]) {
    const text = plain(row({}, width));
    assert.ok(visibleWidth(text) <= width, `${width}: fits: ${text}`);
    assert.equal(text, expected, `${width}: ${text}`);
  }
});

test("the trailing clock absorbs its own growth at the end", () => {
  // No reservation follows the clock: a growing tick shortens the model, but
  // never pushes the row over its width or leaves trailing padding.
  for (const [ms, clock] of [
    [59_900, "turn 59s"],
    [60_000, "turn 1m00s"],
    [62_000, "turn 1m02s"],
    [600_000, "turn 10m00s"],
    [6_000_000, "turn 1h40m"],
  ]) {
    const text = plain(row({ turn_elapsed_ms: ms }, 92));
    assert.ok(visibleWidth(text) <= 92, `${ms}: ${text}`);
    assert.ok(text.endsWith(clock), `${ms}: ${text}`);
    assert.ok(text.includes(" ctx ≈59k/500k · "), `${ms}: context stays protected`);
    assert.equal(text, text.trimEnd(), `${ms}: no trailing reservation hole`);
  }
});

test("CJK, emoji and ANSI reclaim terminal cells without splitting graphemes", () => {
  for (const [model, width, expected] of [
    ["測試模型", 97, "測試模型/medium"],
    ["測試模型", 78, "測試模型/…"],
    ["測試模型", 74, "測試…"],
    ["👩‍💻👩‍💻👩‍💻", 97, "👩‍💻👩‍💻👩‍💻/medium"],
    ["👩‍💻👩‍💻👩‍💻", 78, "👩‍💻👩‍💻👩‍💻/me…"],
    ["👩‍💻👩‍💻👩‍💻", 74, "👩‍💻👩‍💻…"],
  ]) {
    const overrides = { spec: config({ model }) };
    const text = plain(row(overrides, width));
    assert.ok(visibleWidth(text) <= width, `${model} ${width}: ${text}`);
    assert.ok(text.startsWith(`⠋ ${expected} · `), `${model} ${width}: ${text}`);
    assert.doesNotMatch(text, /\p{Cc}/u, `${model} ${width}: no raw control reaches the dock`);
    // ANSI paint must measure by terminal cells, not escape bytes.
    assert.equal(
      plain(row(overrides, width, ansi)),
      text,
      `${model} ${width}: ANSI paint keeps the same cells`,
    );
  }
});

test("a shortened model keeps its floor, and a full model is never padded to it", () => {
  for (const width of [92, 87, 82, 81, 73, 59, 49, 40, 33]) {
    const model = plain(row({}, width)).split(" · ")[0].slice(2);
    assert.ok(visibleWidth(model) >= 5, `${width}: shortened model ${JSON.stringify(model)}`);
  }
  // A full model shorter than the floor stays whole and unpadded.
  const short = plain(row({ spec: config({ model: "m", thinking: "" }) }, 92));
  assert.match(short, /^⠋ m · /, short);
  assert.ok(visibleWidth(short) <= 92, short);
  // Reclaim stops at the full original text instead of padding to the row.
  const full = plain(row({ spec: config({ model: "m", thinking: "medium" }) }, 92));
  assert.match(full, /^⠋ m\/medium · /, full);
  assert.doesNotMatch(full, /total 1m/, full);
  assert.ok(visibleWidth(full) <= 92, full);
  assert.equal(full, full.trimEnd(), "no trailing padding");
});

// ---- The title: an untagged name keeps the tagged name floor ----

test("an untagged name keeps the tagged name floor at the task boundary", () => {
  // Ada needs three cells, so 15/16 cells fall back to the whole name plus cue;
  // the task returns at 17 rather than surviving beside a lone ellipsis.
  for (const width of [15, 16]) {
    const text = title({ name: "Ada", task: 1 }, width);
    assert.ok(visibleWidth(text) <= width, `${width}: ${text}`);
    assert.equal(text, "Ada · #1", `${width}: ${text}`);
    assert.doesNotMatch(text, /Review/, `${width}: the task yields before a lone ellipsis`);
  }
  assert.equal(title({ name: "Ada", task: 1 }, 17), "Ada · #1 Review …");
  // The run-id fallback cue is wider, so the same boundary shifts by its cells.
  assert.equal(title({ name: "Ada", task: NaN }, 20), "Ada · r-8f3a");
  assert.equal(title({ name: "Ada", task: NaN }, 21), "Ada · r-8f3a Review …");
});

test("the untagged task candidate respects each name's own floor, cue and width", () => {
  for (const name of ["Ada", "Alexandra-the-long-nickname", "艾达", "👩‍💻"]) {
    const floor = Math.min(3, visibleWidth(name));
    for (let width = 6; width <= 60; width++) {
      const text = title({ name, task: 1 }, width);
      assert.ok(visibleWidth(text) <= width, `${name} ${width}: ${text}`);
      assert.doesNotMatch(text, /[\p{Cc}\p{Bidi_Control}]/u, `${name} ${width}: controls`);
      assert.doesNotMatch(
        text,
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/,
        `${name} ${width}: split surrogate`,
      );
      assert.doesNotMatch(text, /\u200d(?:…|$)/, `${name} ${width}: dangling ZWJ`);
      if (width >= 5) assert.match(text, /#1/, `${name} ${width}: whole cue`);
      // A task candidate is identity + cue + task. Its identity must keep the
      // same floor as the tagged candidate.
      const head = /^(.*?) · #1 (?=\S)/.exec(text)?.[1];
      if (head && text.includes("Review"))
        assert.ok(
          visibleWidth(head) >= floor,
          `${name} ${width}: identity ${JSON.stringify(head)} keeps fewer than ${floor} cells`,
        );
    }
  }
});
