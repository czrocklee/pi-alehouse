import assert from "node:assert/strict";
import test from "node:test";
import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";

const { layoutFooterTray } = await createJiti(import.meta.url, { fsCache: false }).import(
  "../../../packages/lantern/footer-tray.ts",
);

test("shorten only declared alternatives before omitting whole left-hand items", () => {
  const cells = Object.freeze([
    Object.freeze({ key: "tokens", text: "12k (50%)", compact: "12k" }),
    Object.freeze({ key: "label", text: "Research", gap: " " }),
    Object.freeze({ key: "mode", text: "SAFE" }),
  ]);
  const row = (columns) => stripTerminalSequences(layoutFooterTray(columns, cells).text);
  assert.equal(row(25), "12k (50%) Research · SAFE");
  assert.equal(row(24), "12k Research · SAFE");
  assert.equal(row(19), "12k Research · SAFE");
  assert.equal(row(18), "Research · SAFE");
  assert.equal(row(14), "SAFE");
  assert.equal(row(3), "");
  assert.equal(row(25), "12k (50%) Research · SAFE");
});

test("hits exclude separators and retain both cells of a styled wide glyph", () => {
  const text = "\x1b[32m外\x1b[39m";
  assert.deepEqual(
    layoutFooterTray(12, [
      { text, key: "build" },
      { text: "●", key: "busy" },
    ]),
    {
      text: `${text} · ●`,
      start: 6,
      hits: [
        { x: 6, width: 2, key: "build" },
        { x: 11, width: 1, key: "busy" },
      ],
    },
  );
  const empty = "\x1b[32m\x1b[39m";
  const blank = layoutFooterTray(10, [{ text: empty, key: "empty-style" }, { text: "●" }]);
  assert.equal(blank.text, `${empty} · ●`);
  assert.deepEqual(blank.hits, [{ x: 9, width: 1, key: undefined }]);
});

test("tray labels cannot borrow a separator cell or overflow via ANSI inside a grapheme", () => {
  const items = [
    { key: "a", text: "🇨" },
    { key: "b", text: "🇳", gap: "" }, // Unsupported JS gap cannot fuse two items into one flag.
    { key: "orphan", text: "🏿hi" },
    { key: "split-style", text: "❤\x1b[31m\uFE0FZ\x1b[0m" },
  ];
  assert.equal(stripTerminalSequences(layoutFooterTray(30, items).text), "🇨 · 🇳 · ❤️Z");
  for (let width = 0; width <= 30; width++) {
    const { text, start, hits } = layoutFooterTray(width, items);
    assert.equal(start + visibleWidth(text), width);
    assert.ok(start >= 0);
    for (const hit of hits)
      assert.ok(hit.width > 0 && hit.x >= start && hit.x + hit.width <= width);
  }
  assert.deepEqual(layoutFooterTray(2, items), { text: "", start: 2, hits: [] });
  for (const width of [NaN, Infinity, -1, 2 ** 54]) {
    assert.deepEqual(layoutFooterTray(width, items), { text: "", start: 0, hits: [] });
  }
});
