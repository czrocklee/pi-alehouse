// The docked Delegation panel as a whole, at every width it opens in.
import assert from "node:assert/strict";
import test from "node:test";
import { applyPanelAppearance, panelAppearance } from "../../../packages/joinery/controls.ts";
import { closeApproval, showApproval } from "../../support/approval-ui.mjs";
import { panelHost } from "../../support/panel-host.mjs";
import { assertPanelRules, edgeLabel } from "../../support/panel-rules.mjs";

const RIGHT = "\x1b[C";
const ESC = "\x1b";

function open(t, { borderLabels = true, ...options } = {}) {
  const previous = panelAppearance();
  applyPanelAppearance({ borderLabels });
  t.after(() => applyPanelAppearance(previous));
  const f = panelHost(t, { save: { plan: () => assert.fail("nothing was saved") }, ...options });
  assert(f.panels.openDelegation(f.ctx));
  /** The panel's own rows. */
  const box = () => {
    const screen = f.paint();
    const top = screen.findIndex((row) => row.includes("╭"));
    const bottom = screen.findLastIndex((row) => row.includes("╰"));
    assert(top >= 0 && bottom > top, screen.join("\n"));
    const from = screen[top].indexOf("╭");
    return screen.slice(top, bottom + 1).map((row) => row.slice(from));
  };
  /** Send a key once the last change is on screen: only painted rows take edits. */
  const input = (data) => {
    f.paint();
    f.input(data);
  };
  return { ...f, box, input };
}

for (const borderLabels of [true, false])
  test(`every area follows the panel rules at every width (border labels=${borderLabels})`, (t) => {
    const f = open(t, { borderLabels });
    const states = [
      ["presets", ""],
      ["a changed mode", RIGHT],
      ["a note", "\r"],
      ["slots", "e"],
      ["a changed slot", RIGHT],
      ["the model picker", "m"],
    ];
    for (const [name, key] of states) {
      f.terminal.columns = 100;
      if (key) f.input(key);
      for (const focused of [true, false]) {
        const panel = f.focus();
        if (!focused) f.tui.setFocus(f.mode.editor);
        for (let columns = 34; columns <= 100; columns++) {
          f.terminal.columns = columns;
          const width = Math.min(columns, 84);
          const where = `${name}, focused=${focused}, ${columns} columns`;
          const rows = f.box();
          assertPanelRules(rows, { width, borderLabels, focused, where });
          assert.match(rows.join("\n"), /Delegation/u, where);
        }
        if (!focused) {
          assert.equal(f.panels.requestDelegation("command"), undefined);
          assert.equal(f.focus(), panel, "the command refocused the same pin");
        }
      }
    }
  });

test("a note takes the guideline's place, so the frame does not move", (t) => {
  const f = open(t);
  f.input(RIGHT);
  const before = f.box();
  assert.match(before.join("\n"), /▎ Supervise the work: /);
  f.input("\r");
  const noted = f.box();
  assert.match(noted.join("\n"), /▎ New Agents in roles without a role preset use team\./);
  assert.doesNotMatch(noted.join("\n"), /Supervise the work/);
  assert.equal(noted.length, before.length);
  f.input("e");
  assert.match(f.box().join("\n"), /▎ Supervise the work: /, "until the next key");
});

test("previewing a mode keeps the slider live while a reset note displaces a slot", (t) => {
  const f = open(t, { manualPaint: true });
  f.terminal.rows = 10;
  f.input("e");
  f.input(RIGHT);
  f.input("r");
  assert(f.shows("team d5 is back to its settings."));
  const stop = f.at("○ Supervisor");
  f.mouse(stop, "M");
  assert.deepEqual(f.at("◉ Supervisor"), stop);
  f.mouse(stop, "m");
  assert(f.shows("● Supervisor"));
});

test("model page keys step by the visible list height, including after a resize", (t) => {
  const models = Array.from({ length: 40 }, (_, index) => ({ ref: `p/m${index + 1}`, levels: [] }));
  const f = open(t, { models: () => models });
  f.input("e");
  f.input("m");
  assert(f.shows("1–5 of 40"));
  f.input("\x1b[6~"); // Page Down
  assert(f.shows("▸ p/m6 "));
  f.terminal.rows = 8;
  assert(f.shows("5–7 of 40"));
  f.input("\x1b[1;2B"); // Shift+Down
  assert(f.shows("▸ p/m9 "));
  f.input("\x1b[5~"); // Page Up
  assert(f.shows("▸ p/m6 "));
  f.input("\x1b[1;2A"); // Shift+Up
  assert(f.shows("▸ p/m3 "));
});

test("saving is offered only once a choice differs from the settings", (t) => {
  const f = open(t);
  const keys = () => edgeLabel(f.box(), "bottom", true);
  assert.doesNotMatch(keys(), /save/);
  f.input("o");
  assert.doesNotMatch(keys(), /save/, "On and Off are never saved");
  f.input("o");
  f.input(RIGHT);
  assert.match(keys(), /G\/W save as default · Esc close/);
  f.input("\x1b[D");
  assert.doesNotMatch(keys(), /save/);
  f.input("e");
  assert.doesNotMatch(keys(), /· reset|save/);
  f.input(RIGHT);
  assert.match(keys(), /· reset · .*G\/W save as default/);
  f.input("r");
  assert.doesNotMatch(keys(), /· reset|save/);
});

test("a model list that changes under a held button never applies another model", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const model = (ref) => ({ ref, levels: ["off", "low", "high"] });
  const all = ["local/d5", "local/other", "local/third"].map(model);
  let models = all;
  const f = open(t, { models: () => models });
  const reopen = () => {
    models = all;
    f.input("m");
    assert.match(f.box().join("\n"), /▸ local\/d5/);
  };
  f.input("e");
  reopen();
  const use = f.at("Enter use");
  f.mouse(use, "M");
  models = all.slice(1);
  assert.match(f.box().join("\n"), /▸ local\/other/, "the next model has the cursor");
  assert.deepEqual(f.at("Enter use"), use);
  f.mouse(use, "m");
  assert.match(f.box().join("\n"), /filter:/, "the picker stays open");
  f.input(ESC);
  assert.match(f.box().join("\n"), /d5 +local\/d5/, "the slot keeps its model");
  reopen();
  f.input("\x1b[B");
  assert.deepEqual(f.at("Enter use"), use);
  f.click(use);
  assert(f.shows("filter:"), "Pi still counts a repeat on the old model's hint");
  now += 501;
  f.click(use);
  assert.match(f.box().join("\n"), /d5 +local\/other/, "a fresh click uses the new model");
});

for (const borderLabels of [true, false]) {
  for (const [columns, hint, offset, underneath] of [
    [100, "Esc back", 0, "reset"],
    [78, "Enter use", 8, "reset"],
    [55, "Enter use", 8, "W"],
  ]) {
    const size = `${columns} columns, border labels=${borderLabels}`;
    const interruptions =
      hint === "Esc back"
        ? ["none"]
        : [
            "none",
            "key",
            "wheel",
            "approval",
            "interrupted press",
            "blocked",
            "blocked before paint",
          ];
    for (const interruption of interruptions)
      test(`repeating ${hint} skips ${underneath} (${size}, interruption: ${interruption})`, (t) => {
        let now = 10_000;
        t.mock.method(Date, "now", () => now);
        const plan = t.mock.fn(() => {
          throw new Error("fixture stops before save review");
        });
        const f = open(t, {
          borderLabels,
          manualPaint: true,
          save: { plan },
          models: () =>
            ["local/d5", "local/other"].map((ref) => ({ ref, levels: ["off", "low", "high"] })),
        });
        f.terminal.columns = columns;
        f.input("e");
        f.input("m");
        f.input("\x1b[B");
        if (hint === "Esc back") {
          f.input("\r");
          f.input("m");
        }
        const [x, y] = f.at(hint);
        const point = [x + offset, y];
        const mouse = t.mock.method(f.overlays.at(-1).component, "handleMouse");
        if (interruption === "interrupted press") {
          f.mouse(point, "M");
          showApproval(f.bus, "fixture");
          closeApproval(f.bus, "fixture");
          f.mouse(point, "m");
          assert(f.shows("Enter use"));
          f.input("\r");
        } else if (interruption.startsWith("blocked")) {
          f.input("\r");
          assert(f.shows("d5  local/other*"));
          showApproval(f.bus, "fixture");
          if (interruption === "blocked") f.paint();
          f.click(point);
          closeApproval(f.bus, "fixture");
        } else {
          f.click(point);
          assert(f.shows("d5  local/other*"));
          if (interruption === "key") f.input("x");
          if (interruption === "wheel") f.mouse(point, "M", 64);
          if (interruption === "approval") {
            showApproval(f.bus, "fixture");
            closeApproval(f.bus, "fixture");
          }
        }
        assert(f.shows("d5  local/other*"));
        for (const count of [2, 3]) {
          now += 50;
          f.click(point);
          assert.equal(plan.mock.callCount(), 0, `click ${count} planned a save`);
          assert(f.shows("d5  local/other*"), `click ${count} reset the slot`);
        }
        now += 501;
        f.click(point);
        assert.deepEqual(
          mouse.mock.calls.flatMap(({ arguments: [e] }) =>
            e.type === "click" ? [e.clickCount] : [],
          ),
          [1, 2, 3, 1],
        );
        if (underneath === "W")
          assert.deepEqual(
            plan.mock.calls.map((call) => call.arguments),
            [["workspace"]],
          );
        else assert(f.shows("d5  local/d5"));
      });
  }
}

test("a repeated reset cannot reset a different slot with the same hint", (t) => {
  t.mock.method(Date, "now", () => 1_000);
  const f = open(t, { manualPaint: true });
  f.terminal.columns = 100;
  for (const key of ["e", RIGHT, "4", RIGHT, "3", RIGHT, "5"]) f.input(key);
  const reset = f.at("reset · Tab");
  f.click(reset);
  assert(f.shows("team d5 is back to its settings"));
  for (const slot of ["4", "3"]) {
    f.input(slot);
    assert.deepEqual(f.at("reset · Tab"), reset);
    f.click(reset);
    assert(f.shows("reset · Tab"), `the repeat reset d${slot}`);
  }
  f.click(reset);
  assert(f.shows("team d3 is back to its settings"));
});

test("Esc leaves the model picker for its slot before it closes the panel", (t) => {
  const f = open(t);
  f.input("e");
  f.input("2");
  f.input("m");
  assert.match(f.box().join("\n"), /Model · team d2/);
  assert.match(edgeLabel(f.box(), "bottom", true), /Esc back/);
  f.click(f.at("Esc back"));
  assert.match(f.box().join("\n"), /▸ d2/);
  f.input("m");
  f.input(ESC);
  assert.match(f.box().join("\n"), /▸ d2/);
  f.input(ESC);
  assert.equal(f.shows("Delegation"), false);
});
