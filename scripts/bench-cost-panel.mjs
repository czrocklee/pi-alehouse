// Offline source benchmark for the fullscreen Cost panel.
// The checkout needs source and the pinned node_modules, not generated files.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const args = process.argv.slice(2);
const usage =
  "Usage: node scripts/bench-cost-panel.mjs [--check] [--compare <baseline>] [checkout]";
if (args.length === 1 && args[0] === "--help") {
  console.log(usage);
  process.exit(0);
}
const check = args[0] === "--check";
if (check) args.shift();
const compare = args[0] === "--compare";
if (compare) args.shift();
if (
  (compare ? args.length < 1 || args.length > 2 : args.length > 1) ||
  args.some((path) => !path || path.startsWith("-"))
) {
  console.error(usage);
  process.exit(2);
}
globalThis.fetch = () => {
  throw new Error("The Cost panel benchmark must not make network requests");
};

async function load(root) {
  const jiti = createJiti(import.meta.url, { fsCache: false });
  const source = (path) => jiti.import(resolve(root, "packages", path));
  const { createMonitorPanels } = await source("lantern/monitor-panels.ts");
  const view = await source("lantern/cost-view.ts");
  const { usageReader } = await source("lantern/session-usage.ts");
  const { applyPanelAppearance } = await source("joinery/controls.ts");
  const require = createRequire(resolve(root, "packages/lantern/cost-view.ts"));
  const tuiVersion = require("@earendil-works/pi-tui/package.json").version;
  return { view, createMonitorPanels, usageReader, applyPanelAppearance, tuiVersion };
}

const baseline = compare ? await load(resolve(args.shift())) : undefined;
const current = await load(resolve(args[0] ?? fileURLToPath(new URL("..", import.meta.url))));
if (baseline) assert.equal(current.tuiVersion, baseline.tuiVersion, "Pi TUI versions differ");
const DOCK_BOTTOM_ROWS = 1;

const theme = {
  fg: (color, text) =>
    `\x1b[${color === "accent" ? 36 : color === "warning" ? 33 : 90}m${text}\x1b[0m`,
  bold: (text) => `\x1b[1m${text}\x1b[0m`,
};
const cases = [
  { name: "wide-stable", modelRows: 6, columns: 120, rows: 36, labels: true, updates: false },
  // The widest row contributes to preferred width but is below the dock fold.
  { name: "wide-updating", modelRows: 18, columns: 120, rows: 24, labels: true, updates: true },
  { name: "tight-stable", modelRows: 18, columns: 45, rows: 24, labels: false, updates: false },
  { name: "tight-updating", modelRows: 18, columns: 45, rows: 24, labels: false, updates: true },
];
const warmup = 1_500;
const frames = compare ? 600 : 2_000;
const samples = compare ? 13 : 7;
const on = () => () => {};
function fixture(
  { view, createMonitorPanels, usageReader, applyPanelAppearance },
  { name, modelRows, columns, rows, labels, updates },
) {
  const { createCostFramePainter, costTable, costWidth, costChromeRows } = view;
  // Build this checkout's native Cost input outside the timed paint loop.
  const usageVariants = Array.from({ length: updates ? 16 : 1 }, (_v, variant) => {
    const entries = Array.from({ length: modelRows }, (_row, index) => ({
      type: "usage",
      id: String(index),
      provider: "fixture",
      model:
        name === "wide-updating" && index === modelRows - 1
          ? "longest-model-at-the-viewport-boundary"
          : `${index % 2 === 0 ? "model" : "模型"}-${index}-long-identifier`,
      usage: {
        input: 12753 * (index + 1) + 100 * variant,
        output: 723 * (index + 1) + variant,
        cacheRead: 48932 * (index + 1),
        cacheWrite: 200 * (index + 1),
        cost: { total: (modelRows - index) * 0.124 + variant * 0.003 },
      },
    }));
    return usageReader()({ manager: { getEntries: () => entries } });
  });
  let bill = usageVariants[0];
  let overlay;
  const tui = {
    mode: "fullscreen",
    terminal: { rows, columns },
    requestRender() {},
    showOverlay(component, options) {
      overlay = { component, options };
      return { hide() {}, isFocused: () => false };
    },
  };
  applyPanelAppearance({ borderLabels: labels });
  const panels = createMonitorPanels({
    pi: { events: { on }, on },
    ctx: { hasUI: true, ui: {} },
    tui,
    theme,
    usage: () => bill,
    isCurrent: () => true,
  });
  panels.toggleCost();
  const { component, options } = overlay;
  const paint = (variant) => {
    bill = variant;
    // Same visibility -> width -> render -> width sequence as Pi's compositor.
    if (!options.visible()) throw new Error(`${name}: panel must be visible`);
    const lines = component.render(Math.min(columns, options.width));
    void options.width;
    return lines;
  };
  // A fresh painter catches stale frames, not mistakes shared by both layouts.
  // Keep comparison, serialization and hashing out of timings.
  const snapshots = usageVariants.map((variant, index) => {
    const budget = rows - costChromeRows();
    const width = Math.min(columns, costWidth(costTable(variant, budget)));
    const table = costTable(variant, budget - DOCK_BOTTOM_ROWS);
    if (name === "wide-updating") assert(width > costWidth(table), "width fixture lost its edge");
    const expected = createCostFramePainter().paint(table, theme, width);
    const actual = paint(variant);
    assert.deepEqual(actual, expected, `${name}: rendered rows differ for variant ${index}`);
    return JSON.stringify(actual);
  });
  assert.equal(new Set(snapshots).size, usageVariants.length, `${name}: indistinct fixtures`);
  // Keep the painter hot across the last-to-first transition and consecutive identical bills.
  for (const [index, variant] of usageVariants.entries()) {
    const verify = (step) =>
      assert.equal(
        JSON.stringify(paint(variant)),
        snapshots[index],
        `${name}: ${step} variant ${index} differs`,
      );
    if (updates) verify("replayed");
    verify("repeated");
  }
  const frameSha256 = createHash("sha256").update(snapshots.join("\n")).digest("hex");
  return {
    frameSha256,
    ms: [],
    cpuMs: [],
    paintBatch(count) {
      for (let index = 0; index < count; index++)
        paint(usageVariants[index % usageVariants.length]);
    },
    dispose() {
      panels.dispose();
      applyPanelAppearance({ borderLabels: true });
    },
  };
}

const median = (values) => values.toSorted((a, b) => a - b)[values.length >> 1];

function time({ paintBatch, ms, cpuMs }) {
  const cpu = process.threadCpuUsage();
  const start = performance.now();
  paintBatch(frames);
  const elapsed = performance.now() - start;
  const { user, system } = process.threadCpuUsage(cpu);
  ms.push(elapsed);
  cpuMs.push((user + system) / 1_000);
}

function timings({ ms, cpuMs }) {
  return { ms, medianMs: median(ms), cpuMs, medianCpuMs: median(cpuMs) };
}

function measure(workload) {
  const runs = [];
  try {
    for (const checkout of baseline ? [baseline, current] : [current]) {
      runs.push(fixture(checkout, workload));
    }
    const after = runs.at(-1);
    const before = baseline && runs[0];
    const result = { name: workload.name, frameSha256: after.frameSha256 };
    if (before)
      assert.equal(after.frameSha256, before.frameSha256, `${workload.name}: frames differ`);
    if (check) return result;
    for (const run of runs) run.paintBatch(warmup);
    for (let sample = 0; sample < samples; sample++) {
      for (const run of runs) time(run);
      runs.reverse();
    }
    if (before) {
      result.baseline = timings(before);
      result.medianCpuSavingsPercent = median(
        after.cpuMs.map((ms, i) => 100 * (1 - ms / before.cpuMs[i])),
      );
    }
    return { ...result, ...timings(after) };
  } finally {
    for (const run of runs) run.dispose();
  }
}

console.log(
  JSON.stringify(
    {
      scope: "offline synthetic fullscreen Cost panel; not end-to-end latency",
      node: process.version,
      piTui: current.tuiVersion,
      ...(compare && { paired: true }),
      platform: process.platform,
      arch: process.arch,
      cpu: cpus()[0]?.model,
      ...(check ? { check: true } : { warmup, frames, samples }),
      cases: cases.map(measure),
    },
    null,
    2,
  ),
);
