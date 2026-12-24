// Offline source benchmark: node scripts/bench-cost-panel.mjs [--check] [checkout]
// The checkout needs source and the pinned node_modules, not generated files.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createJiti } from "jiti";

const args = process.argv.slice(2);
const usage = "Usage: node scripts/bench-cost-panel.mjs [--check] [checkout]";
if (args.length === 1 && args[0] === "--help") {
  console.log(usage);
  process.exit(0);
}
const check = args[0] === "--check";
if (check) args.shift();
if (args.length > 1 || args[0]?.startsWith("-") || args[0] === "") {
  console.error(usage);
  process.exit(2);
}
const root = resolve(args[0] ?? fileURLToPath(new URL("..", import.meta.url)));
const viewPath = resolve(root, "packages/lantern/cost-view.ts");
const tuiVersion = createRequire(viewPath)("@earendil-works/pi-tui/package.json").version;
globalThis.fetch = () => {
  throw new Error("The Cost panel benchmark must not make network requests");
};
const jiti = createJiti(import.meta.url, { fsCache: false });
const { createMonitorPanels } = await jiti.import(
  resolve(root, "packages/lantern/monitor-panels.ts"),
);
const { createCostFramePainter, costTable, costWidth, costChromeRows } =
  await jiti.import(viewPath);
const { usageReader } = await jiti.import(resolve(root, "packages/lantern/session-usage.ts"));
const costFrame = (table, rowTheme, width) =>
  createCostFramePainter().paint(table, rowTheme, width);
const { applyPanelAppearance } = await jiti.import(resolve(root, "packages/joinery/controls.ts"));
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
const frames = 2_000;
const samples = 7;
const on = () => () => {};
function measure({ name, modelRows, columns, rows, labels, updates }) {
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
  try {
    panels.toggleCost();
    const { component, options } = overlay;
    const paint = (variant) => {
      bill = variant;
      // Same visibility -> width -> render -> width sequence as Pi's compositor.
      assert(options.visible(), `${name}: panel must be visible`);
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
      const expected = costFrame(table, theme, width);
      const actual = paint(variant);
      assert.deepEqual(actual, expected, `${name}: rendered rows differ for variant ${index}`);
      return JSON.stringify(actual);
    });
    assert.equal(new Set(snapshots).size, usageVariants.length, `${name}: indistinct fixtures`);
    const frameSha256 = createHash("sha256").update(snapshots.join("\n")).digest("hex");
    if (check) return { name, frameSha256 };
    const run = (count) => {
      for (let index = 0; index < count; index++)
        paint(usageVariants[index % usageVariants.length]);
    };
    run(warmup);
    const ms = [];
    for (let sample = 0; sample < samples; sample++) {
      const start = performance.now();
      run(frames);
      ms.push(performance.now() - start);
    }
    return { name, ms, medianMs: [...ms].sort((a, b) => a - b)[samples >> 1], frameSha256 };
  } finally {
    panels.dispose();
    applyPanelAppearance({ borderLabels: true });
  }
}

console.log(
  JSON.stringify(
    {
      scope: "offline synthetic fullscreen Cost panel; not end-to-end latency",
      node: process.version,
      piTui: tuiVersion,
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
