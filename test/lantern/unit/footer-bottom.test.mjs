import assert from "node:assert/strict";
import test from "node:test";
import { TuiMainScreen } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";

const { bindBottomFooter } = await createJiti(import.meta.url, { fsCache: false }).import(
  "../../../packages/lantern/footer-bottom.ts",
);

const noop = () => {};
const makeTerminal = () => ({
  columns: 80,
  rows: 12,
  kittyProtocolActive: false,
  start: noop,
  stop: noop,
  drainInput: async () => {},
  write: noop,
  moveBy: noop,
  hideCursor: noop,
  showCursor: noop,
  clearLine: noop,
  clearFromCursor: noop,
  clearScreen: noop,
  setTitle: noop,
  setProgress: noop,
  setProgramStatus: noop,
});

test("bindBottomFooter pads a short regular-mode screen and restores render on dispose", () => {
  const terminal = makeTerminal();
  const regular = new TuiMainScreen(terminal);
  const originalRender = regular.render;
  const binding = bindBottomFooter(regular);
  try {
    assert.notEqual(regular.render, originalRender, "wraps regular renderer");
    regular.addChild({ invalidate: noop, render: () => ["transcript"] });
    regular.addChild({
      invalidate: noop,
      render() {
        binding.painted("footer");
        return ["footer"];
      },
    });
    const lines = regular.render(terminal.columns);
    assert.equal(lines.length, terminal.rows);
    assert.equal(lines.at(-1), "footer");
    binding.invalidate();
  } finally {
    binding.dispose();
  }
  assert.equal(regular.render, originalRender, "disposal restores original render");
});

test("bindBottomFooter does not rewrap a renderer taken over by foreign render code", () => {
  const terminal = makeTerminal();
  const regular = new TuiMainScreen(terminal);
  let active = bindBottomFooter(regular);
  regular.addChild({ invalidate: noop, render: () => ["transcript"] });
  regular.addChild({
    invalidate: noop,
    render() {
      active.painted("footer");
      return ["footer"];
    },
  });
  assert.equal(regular.render(terminal.columns).length, terminal.rows);
  const coveredRender = regular.render;
  const foreignRender = (width) => coveredRender.call(regular, width);
  regular.render = foreignRender;
  active.dispose();
  try {
    active = bindBottomFooter(regular);
    assert.equal(regular.render, foreignRender, "must not rewrap foreign takeover");
    assert.deepEqual(regular.render(terminal.columns), ["transcript", "footer"]);
  } finally {
    active.dispose();
  }
});
