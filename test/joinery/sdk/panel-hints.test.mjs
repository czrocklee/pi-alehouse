// Key hints on the edges of the factory panels, through Pi's compositor.
import assert from "node:assert/strict";
import test from "node:test";
import { TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { openCenteredPanel, openDockedPanel } from "../../../packages/joinery/index.ts";
import { applyPanelAppearance } from "../../../packages/joinery/controls.ts";
import { assertPanelRules } from "../../support/panel-rules.mjs";
import { assertAnsiStyle } from "../../support/panel-style.mjs";
import { plainTheme, startPanelScreen, testTerminal } from "./terminal.mjs";

const ESC = "\x1b";
const F2 = "\x1bOQ";

function fixture(t, { borderLabels, columns, rows, copySelection } = {}) {
  const { terminal, key, mouse, press, release, click } = testTerminal(columns, rows);
  const tui = new TuiAltScreen(terminal, false, undefined, {
    copyOnSelect: !!copySelection,
    copySelection,
  });
  const { root, paint } = startPanelScreen(t, tui, terminal, borderLabels);
  const at = (text) => {
    const screen = paint();
    const y = screen.findIndex((row) => row.includes(text));
    assert(y >= 0, `${text} is on screen:\n${screen.join("\n")}`);
    return [visibleWidth(screen[y].slice(0, screen[y].indexOf(text))), y];
  };
  return {
    tui,
    root,
    paint,
    at,
    key,
    mouse,
    press,
    release,
    click,
    /** The panel's own rows. */
    box() {
      const screen = paint();
      const top = screen.findIndex((row) => /[╭╔]/u.test(row));
      const bottom = screen.findLastIndex((row) => /[╰╚]/u.test(row));
      const from = screen[top].search(/[╭╔]/u);
      const to = screen[top].search(/[╮╗]/u) + 1;
      return screen.slice(top, bottom + 1).map((row) => row.slice(from, to));
    },
  };
}

function open(t, f, { docked = true, theme = plainTheme, ...options } = {}) {
  const done = [];
  const errors = [];
  const act = (name) => (rows) => done.push(`${name} ${rows}`);
  const panel = (docked ? openDockedPanel : openCenteredPanel)(f.tui, theme, {
    title: "Hints",
    width: 60,
    renderBody: () => ["alpha", "bravo"],
    hints: () => [
      { key: "↑↓", label: "choose", role: "move" },
      { key: "e", label: "edit", action: act("edit") },
      {
        key: "G",
        label: "save as default",
        role: "main",
        action: act("user"),
        also: { key: "W", action: act("workspace") },
      },
    ],
    onClose: () => done.push("close"),
    onError: (error) => errors.push(error.message),
    ...options,
  });
  t.after(() => panel.close());
  return { panel, done, errors };
}

for (const borderLabels of [true, false])
  for (const docked of [true, false])
    test(`hints can be clicked as their keys (docked=${docked}, border labels=${borderLabels})`, (t) => {
      const f = fixture(t, { borderLabels });
      const { done } = open(t, f, { docked });
      const [x, y] = f.at("↑↓ choose · edit · G/W save as default · Esc close");
      assertPanelRules(f.box(), { width: 60, borderLabels, focused: true, where: "hints" });
      const cell = (text) => f.at(text);
      f.click(cell("edit"));
      const [keys, row] = cell("G/W");
      f.click([keys, row]);
      f.click([keys + 2, row]);
      assert.deepEqual(done, ["edit 2", "user 2", "workspace 2"]);
      // Neither a hint without an action, a separator nor a shared label acts.
      for (const point of [[x, y], [x + 10, y], [keys + 1, row], cell("save as")]) f.click(point);
      assert.equal(done.length, 3);
      f.click(cell("Esc close"));
      assert.deepEqual(done.slice(3), ["close"]);
    });

test("a title-only dock keeps its bold accent when the editor takes the keyboard", (t) => {
  const f = fixture(t);
  open(t, f, {
    width: 8,
    title: "Ω",
    theme: {
      fg: (role, text) => (role === "accent" ? `\x1b[36m${text}\x1b[39m` : text),
      bold: (text) => `\x1b[1m${text}\x1b[22m`,
    },
  });
  for (const focused of [true, false]) {
    if (!focused) f.tui.setFocus(f.root);
    const [, y] = f.at("Ω");
    assert.doesNotMatch(f.paint().join("\n"), /╭|alpha|Esc close/u);
    assertAnsiStyle(f.tui.getScreenLines()[y], "Ω", [1, 36]);
  }
});

test("a dock without the keyboard shows only what needs attention, on a quiet edge", (t) => {
  const f = fixture(t);
  const colored = [];
  const focusSeen = [];
  let partial = false;
  const { done } = open(t, f, {
    theme: {
      style: (text, { fg }) => (colored.push([fg, text]), text),
      fg: (color, text) => (colored.push([color, text]), text),
      bold: (text) => text,
    },
    renderBody: (_width, _rows, focused) => (focusSeen.push(focused), ["alpha"]),
    hints: () => [
      { key: "↑↓", label: "scroll", role: "move" },
      { key: "N", label: "notes", attention: partial, action: () => done.push("notes") },
    ],
  });
  assert.match(f.box().at(-1), /^╰─ ↑↓ scroll · notes · Esc close ─+╯$/u);
  assert(colored.some(([color]) => color === "borderAccent"));
  assert(!colored.some(([color]) => color === "border"));
  const height = f.box().length;

  f.tui.setFocus(f.root);
  colored.length = 0;
  assert.match(f.box().at(-1), /^╰─+╯$/u);
  assert.equal(f.box().length, height, "losing the keyboard does not move the frame");
  assert(!colored.some(([color]) => color === "borderAccent"), "both edges are quiet");
  assert(
    colored.some(([color]) => color === "border"),
    "the passive dock keeps its corners",
  );
  assert.deepEqual([focusSeen[0], focusSeen.at(-1)], [true, false]);

  partial = true;
  assert.match(f.box().at(-1), /^╰─ ! notes ─+╯$/u);
  f.click(f.at("! notes"));
  assert.deepEqual(done, ["notes"]);
  assert.match(f.box().at(-1), /Esc close/, "a click also brings the keyboard");
});

for (const interruption of ["key", "dialog", "dialog between paints"]) {
  test(`a ${interruption} cancels a passive dock's attention hint`, (t) => {
    const f = fixture(t);
    const { done } = open(t, f, {
      hints: () => [{ label: "notes", attention: true, action: () => done.push("notes") }],
    });
    f.paint();
    const keys = [];
    open(t, f, { handleInput: (data) => keys.push(data) });
    if (interruption === "dialog") f.tui.setFocus(f.root);
    const owner = f.tui.getFocusedComponent();
    const point = f.at("! notes");
    f.press(point);
    if (interruption === "key") {
      f.key("x");
      assert.deepEqual(keys, ["x"]);
    } else {
      const dialog = f.tui.showOverlay({ render: () => ["Allow?"], invalidate() {} });
      if (interruption === "dialog") f.paint();
      dialog.hide();
    }
    f.paint();
    f.release(point);
    assert.deepEqual(done, []);
    assert.equal(f.tui.getFocusedComponent(), owner);
    f.click(point);
    assert.deepEqual(done, ["notes"], "a fresh press still works");
  });
}

for (const capturing of [true, false]) {
  const kind = capturing ? "capturing" : "non-capturing";
  const effect = capturing ? "cancels" : "preserves";
  test(`a ${kind} overlay between frames ${effect} a passive dock's held hint`, (t) => {
    const f = fixture(t, { rows: 3 });
    const { done } = open(t, f, {
      hints: () => [{ label: "notes", attention: true, action: () => done.push("notes") }],
    });
    f.paint();
    f.tui.terminal.rows = 24;
    const point = f.at("! notes");
    assert.equal(f.tui.getFocusedComponent(), f.root, "the dock revealed passively");
    f.press(point);
    const overlay = f.tui.showOverlay(
      { render: () => ["Allow?"], invalidate() {} },
      { nonCapturing: !capturing },
    );
    assert.equal(overlay.isFocused(), capturing);
    overlay.hide();
    assert.equal(f.tui.getFocusedComponent(), f.root);
    f.paint();
    f.release(point);
    assert.deepEqual(done, capturing ? [] : ["notes"]);
    assert.equal(f.tui.getFocusedComponent() === f.root, capturing);
    if (capturing) {
      f.click(point);
      assert.deepEqual(done, ["notes"], "a fresh press still works");
    }
  });
}

test("Esc leaves the caller's layer first, and a double click never closes behind it", (t) => {
  t.mock.method(Date, "now", () => 1_000);
  const f = fixture(t);
  let layer = "list";
  const { done } = open(t, f, {
    hints: undefined,
    renderBody: () => [layer],
    back: () => (layer === "list" ? undefined : () => (layer = "list")),
  });
  layer = "picker";
  f.click(f.at("Esc back"));
  assert.equal(layer, "list");
  const point = f.at("Esc close");
  f.click(point);
  assert.deepEqual(done, [], "the second click of one gesture does not close");
  layer = "picker";
  f.paint();
  f.key(ESC);
  assert.equal(layer, "list");
  f.key(ESC);
  assert.deepEqual(done, ["close"]);
});

test("a click acts only on the hint that was pressed, while it is still there", (t) => {
  let now = 1_000;
  t.mock.method(Date, "now", () => now);
  const f = fixture(t);
  const done = [];
  let hints = [{ key: "O", label: "off", action: () => done.push("off") }];
  open(t, f, { hints: () => hints });
  const point = f.at("off");
  f.press(point);
  hints = [{ key: "O", label: "on", action: () => done.push("on") }];
  f.paint();
  f.release(point);
  assert.deepEqual(done, [], "another hint took its place");
  f.click(point);
  assert.deepEqual(done, [], "the repeat cannot turn it on either");
  now += 501;
  f.click(f.at("on"));
  assert.deepEqual(done, ["on"]);
  // Released elsewhere: nothing.
  const [x, y] = f.at("on");
  f.press([x, y]);
  f.release([x, y - 1]);
  assert.deepEqual(done, ["on"]);
  f.press([x, y]);
  f.key("x");
  f.release([x, y]);
  assert.deepEqual(done, ["on"], "a key ends the press");
});

test("a hint repainted under a held button still does what it said at the press", (t) => {
  const f = fixture(t);
  const done = [];
  let model = "opus";
  open(t, f, {
    hints: () => {
      const painted = model;
      return [{ key: "Enter", label: "use", action: () => done.push(painted) }];
    },
  });
  const point = f.at("use");
  f.press(point);
  model = "haiku";
  f.paint();
  f.release(point);
  assert.deepEqual(done, ["opus"]);
});

test("a native text click does not replace the first component click", (t) => {
  t.mock.method(Date, "now", () => 1_000);
  const f = fixture(t);
  const { done } = open(t, f);
  const edit = f.at("edit");
  f.click(edit);
  f.click(f.at("alpha"));
  f.click(edit);
  f.click(edit);
  assert.deepEqual(done, ["edit 2", "edit 2", "edit 2"]);
});

for (const button of [1, 2])
  test(`a blocked press with button ${button} is still Pi's first component click`, (t) => {
    t.mock.method(Date, "now", () => 1_000);
    const f = fixture(t);
    const { panel, done } = open(t, f);
    const point = f.at("edit");
    panel.setInputBlocked(true);
    f.mouse(point, "M", button);
    f.mouse(point, "m", button);
    panel.setInputBlocked(false);
    f.click(point);
    f.click(point);
    assert.deepEqual(done, []);
    f.click(point);
    assert.deepEqual(done, ["edit 2"]);
  });

test("a dialog between the press and the release of a hint ends the click", (t) => {
  const f = fixture(t);
  const { panel, done } = open(t, f);
  const point = f.at("edit");
  f.press(point);
  const dialog = f.tui.showOverlay({ render: () => ["Allow?"], invalidate() {}, handleInput() {} });
  f.paint();
  dialog.hide();
  panel.focus?.();
  f.paint();
  f.release(point);
  assert.deepEqual(done, []);
  f.click(f.at("edit"));
  assert.deepEqual(done, ["edit 2"]);
});

for (const docked of [true, false])
  test(`a host dialog blocks gestures without taking Pi focus (docked=${docked})`, (t) => {
    const f = fixture(t);
    const events = [];
    const { panel, done } = open(t, f, {
      docked,
      handlePointer({ type }) {
        events.push(type);
        return true;
      },
      handleInput: (key) => events.push(key),
    });
    const body = f.at("alpha");
    const edit = f.at("edit");
    const points = [body, edit, f.at("Esc close"), f.at("✕")];
    // A span may start and end in the same frame, with no intervening input.
    f.press(edit);
    panel.setInputBlocked(true);
    panel.setInputBlocked(false);
    f.release(edit);
    assert.deepEqual(done, []);
    if (!docked) points.push([1, 1]); // backdrop
    for (const point of points) {
      f.press(point);
      panel.setInputBlocked(true);
      assert.deepEqual(events, ["press", "cancel"], "cancel a held preview immediately");
      f.key("e");
      f.key(ESC);
      f.release(point);
      f.paint();
      f.press(point);
      panel.setInputBlocked(false);
      f.release(point);
      f.paint();
    }
    assert.deepEqual(done, []);
    assert.deepEqual(events, ["press", "cancel"]);
    f.click(edit);
    assert.deepEqual(done, ["edit 2"]);
    f.click(docked ? f.at("✕") : [1, 1]);
    assert.deepEqual(done, ["edit 2", "close"]);
  });

test("only an actual interruption or resumption requests another paint", (t) => {
  const f = fixture(t);
  const { panel } = open(t, f);
  f.paint();
  const render = t.mock.method(f.tui, "requestRender");
  panel.setInputBlocked(true);
  panel.setInputBlocked(true);
  assert.equal(render.mock.callCount(), 1);
  panel.setInputBlocked(false);
  panel.setInputBlocked(false);
  assert.equal(render.mock.callCount(), 2);
  panel.close();
  const closed = render.mock.callCount();
  panel.setInputBlocked(true);
  panel.setInputBlocked(false);
  assert.equal(render.mock.callCount(), closed);
});

test("a blocked dock leaves a drag from the conversation to Pi, including its release", (t) => {
  const copied = [];
  const f = fixture(t, {
    async copySelection(text) {
      copied.push(text);
      return true;
    },
  });
  const { panel } = open(t, f);
  panel.setInputBlocked(true);
  const [x, y] = f.at("alpha");
  f.press([2, y]);
  f.key(`${ESC}[<32;${x + 3};${y + 1}M`);
  f.release([x + 2, y]);
  assert.equal(copied.length, 1);
  assert.match(copied[0], /^\.+.*alp/u);
  assert.equal(f.tui.selectionPressActive, false);
});

test("blocking ends a panel's own selection and prevents focus until explicitly requested", (t) => {
  const f = fixture(t);
  const { panel } = open(t, f);
  const [x, y] = f.at("alpha");
  f.press([x, y]);
  f.release([x + 3, y]);
  assert(f.tui.hasActiveSelection());
  panel.setInputBlocked(true);
  assert(!f.tui.hasActiveSelection());
  f.tui.setFocus(f.root);
  panel.focus();
  assert.equal(f.tui.getFocusedComponent(), f.root);
  panel.setInputBlocked(false);
  assert.equal(f.tui.getFocusedComponent(), f.root);
  panel.focus();
  assert.notEqual(f.tui.getFocusedComponent(), f.root);
});

test("blocking undoes a pending resize and hides controls that cannot act", (t) => {
  const f = fixture(t);
  const { panel } = open(t, f, { docked: false });
  const width = visibleWidth(f.box()[0]);
  f.key(F2);
  f.key("Z");
  assert(visibleWidth(f.box()[0]) > width);
  panel.setInputBlocked(true);
  const box = f.box();
  assert.equal(visibleWidth(box[0]), width);
  assert.doesNotMatch(box.join("\n"), /Esc|edit|Resize|✕|□/u);
  panel.setInputBlocked(false);
  assert(f.at("Esc close"));
});

test("only fresh close gestures can act during a close-only interruption", (t) => {
  const f = fixture(t);
  const { panel, done } = open(t, f, {
    allowCloseWhileBlocked: true,
    closeKey: "alt+s",
    back: () => () => done.push("back"),
  });
  const cross = f.at("✕");
  const edit = f.at("edit");
  f.press(cross);
  panel.setInputBlocked(true);
  f.release(cross);
  f.click(edit); // An ordinary hint from before the blocked paint is already inert.
  assert.deepEqual(done, []);
  assert.doesNotMatch(f.box().at(-1), /back|edit|save/);
  f.press(f.at("Esc close"));
  panel.setInputBlocked(false);
  f.release(f.at("Esc back"));
  assert.deepEqual(done, []);
  panel.setInputBlocked(true);
  f.press(f.at("✕"));
  panel.setInputBlocked(false);
  f.release(cross);
  assert.deepEqual(done, []);
  panel.setInputBlocked(true);
  f.key(ESC);
  assert.deepEqual(done, ["close"]);
});

for (const control of ["✕", "Esc close"])
  test(`a second host dialog interrupts a held ${control} even while blocked`, (t) => {
    let now = 1_000;
    t.mock.method(Date, "now", () => now);
    const f = fixture(t);
    const { panel, done } = open(t, f, { allowCloseWhileBlocked: true });
    panel.setInputBlocked(true);
    const point = f.at(control);
    f.press(point);
    panel.setInputBlocked(true);
    f.release(point);
    assert.deepEqual(done, []);
    now += 501; // A fresh click, not the second click of a double click.
    f.click(f.at(control));
    assert.deepEqual(done, ["close"]);
  });

for (const docked of [false, true])
  test(`Esc belongs to the painted layer, even when another layer also says back (docked=${docked})`, (t) => {
    let now = 1_000;
    t.mock.method(Date, "now", () => now);
    const f = fixture(t);
    let layer = "models";
    const left = [];
    const { done } = open(t, f, {
      docked,
      hints: undefined,
      renderBody: () => [layer ?? "list"],
      back() {
        const name = layer;
        return name && { name, run: () => left.push(name) };
      },
    });
    const point = f.at("Esc back");
    f.press(point);
    layer = "roles";
    f.paint();
    f.release(point);
    assert.deepEqual(left, [], "the release is on a different layer");
    now += 501;
    f.press(point);
    layer = "presets";
    f.release(point);
    f.key(ESC);
    assert.deepEqual(left, [], "neither input leaves an unpainted replacement");
    now += 501;
    f.press(f.at("Esc back"));
    f.paint();
    f.release(point);
    assert.deepEqual(left, ["presets"], "a new closure for the same layer still works");
    f.paint();
    layer = undefined;
    f.key(ESC);
    assert.deepEqual(done, [], "a layer that ended by itself leaves the panel open");
    assert(f.at("Esc close"));
    layer = "models";
    f.key(ESC);
    assert.deepEqual(left, ["presets"], "a painted close cannot dismiss a new back layer");
    f.paint();
    f.key(ESC);
    assert.deepEqual(left, ["presets", "models"]);
  });

for (const footer of [undefined, "status", ""])
  test(`Escape checks the painted layer independently of footer ${JSON.stringify(footer)}`, (t) => {
    const f = fixture(t);
    const left = [];
    let layer = "A";
    open(t, f, {
      footer,
      renderBody: () => [layer],
      back: () => ({
        name: layer,
        run: () => {
          left.push(layer);
          layer = "B";
        },
      }),
    });
    f.paint();
    layer = "C";
    f.key(ESC);
    assert.deepEqual(left, [], "an unpainted layer is not a keyboard target");
    f.paint();
    f.key(ESC);
    assert.deepEqual(left, ["C"]);
    layer = "D";
    f.key(ESC);
    assert.deepEqual(
      left,
      ["C"],
      "only the immediate successor B could be left without repainting",
    );
  });

test("keyboard Escape runs the current handler of the same back layer", (t) => {
  const f = fixture(t);
  const left = [];
  let selection = 1;
  open(t, f, {
    back() {
      const current = selection;
      return () => left.push(current);
    },
  });
  f.paint();
  selection++;
  f.key(ESC);
  assert.deepEqual(left, [2]);
});

test("a close-only interruption does not turn a painted Esc back into a close", (t) => {
  const f = fixture(t);
  const { done, panel } = open(t, f, {
    allowCloseWhileBlocked: true,
    back: () => () => done.push("back"),
  });
  assert(f.at("Esc back"));
  panel.setInputBlocked(true);
  f.key(ESC);
  assert.deepEqual(done, []);
  assert(f.at("Esc close"));
  f.key(ESC);
  assert.deepEqual(done, ["close"]);
});

test("clicking Esc leaves the layer it named, or none", (t) => {
  const f = fixture(t);
  let layer = "picker";
  const { done } = open(t, f, {
    hints: undefined,
    renderBody: () => [layer],
    back: () => (layer === "list" ? undefined : () => (layer = "list")),
  });
  const point = f.at("Esc back");
  layer = "list"; // Changed before the next paint.
  f.click(point);
  assert.deepEqual(done, [], "the panel below that layer stays open");
  assert(f.at("Esc close"));
});

for (const borderLabels of [true, false])
  test(`resizing shows its own keys, never the panel's (border labels=${borderLabels})`, (t) => {
    const f = fixture(t, { borderLabels });
    open(t, f, { docked: false });
    const edge = borderLabels ? -1 : -2;
    assert.match(f.box().at(edge), /Esc close/);
    const { length } = f.box();
    f.key(F2);
    const [top, inside] = f.box();
    assert.match(
      borderLabels ? top : inside,
      / Resize · ↑↓←→ size · zoom · Enter keep · Esc undo /u,
    );
    assert.doesNotMatch(f.box().at(edge), /Esc|edit/, "Esc undoes the size there");
    assert.equal(f.box().length, length);
    for (const row of f.box()) assert.equal(visibleWidth(row), 60);
  });

for (const borderLabels of [true, false]) {
  test(`resize keys ignore case, including a bare Z (border labels=${borderLabels})`, (t) => {
    const f = fixture(t, { borderLabels });
    const { done } = open(t, f, { docked: false, width: borderLabels ? 40 : 38 });
    const size = () => {
      const box = f.box();
      return [visibleWidth(box[0]), box.length];
    };
    const [w, h] = size();
    f.key(F2);
    f.at("Resize · Z · Enter keep · Esc undo");
    for (const [key, expected] of [
      ["L", [w + 2, h]],
      ["H", [w, h]],
      ["J", [w, h + 2]],
      ["K", [w, h]],
      ["Z", [78, 22]],
      ["z", [w, h]],
      ["\x1b[122;2u", [78, 22]],
      [ESC, [w, h]],
    ]) {
      f.key(key);
      assert.deepEqual(size(), expected, key);
    }
    f.key(F2);
    const [x, y] = f.at("Z · Enter");
    f.click([x + 1, y]);
    assert.deepEqual(size(), [w, h], "only the bare key is a target");
    f.click([x, y]);
    assert.deepEqual(size(), [78, 22]);
    assert.deepEqual(done, []);
  });

  test(`resize clicks stay on the fitted title hints (border labels=${borderLabels})`, (t) => {
    t.mock.method(Date, "now", () => 1_000);
    const f = fixture(t, { borderLabels });
    const { done, errors } = open(t, f, {
      docked: false,
      handlePointer: () => assert.fail("body press"),
    });
    f.paint();
    f.key(F2);
    const width = () => visibleWidth(f.box()[0]);
    const [x, y] = f.at("zoom");
    for (const point of [[x - 1, y], [x + 4, y], [x, y + 1], f.at("size"), f.at("alpha")])
      f.click(point);
    assert.equal(width(), 60, "no separator, movement hint or body cell zooms");
    f.press([x, y]);
    assert.equal(width(), 60, "a repaint while held keeps the press but does not act");
    f.release([x, y]);
    assert.equal(width(), 78);
    const [last, row] = f.at("Esc undo");
    f.click([last + 7, row]);
    assert.equal(width(), 60, "undo restores the automatic frame");
    f.click([last + 7, row]); // A second click in that cell now hits the backdrop.
    f.at("Esc close");
    f.key(F2);
    f.click([x + 3, y]);
    assert.equal(width(), 60, "the next resize title must paint before it takes clicks");
    f.click([x + 3, y]);
    assert.equal(width(), 78, "the last cell of zoom acts too");
    f.click(f.at("Enter keep"));
    assert.equal(width(), 78, "keep commits the zoom");
    f.at("Esc close");
    assert.deepEqual(errors, []);
    assert.deepEqual(done, []);
  });

  test(`resize cannot commit a stale press (border labels=${borderLabels})`, (t) => {
    const f = fixture(t, { borderLabels });
    const { done } = open(t, f, { docked: false });
    f.paint();
    f.key(F2);
    f.key("l");
    const point = f.at("Enter keep");
    f.press(point);
    f.key("x");
    f.release(point);
    f.at("Resize");
    f.press(point);
    f.release([point[0] + 1, point[1]]);
    f.at("Resize");
    f.press(point);
    const cover = f.tui.showOverlay(
      { render: () => ["cover"], invalidate() {} },
      { col: point[0], row: point[1], width: 5, nonCapturing: true },
    );
    f.at("cover");
    f.release(point);
    cover.hide();
    f.at("Resize");
    f.press(point);
    applyPanelAppearance({ borderLabels: !borderLabels });
    applyPanelAppearance({ borderLabels });
    f.paint();
    f.key(F2);
    f.paint();
    f.release(point);
    f.at("Resize");
    assert.equal(visibleWidth(f.box()[0]), 60);
    assert.deepEqual(done, []);
  });
}

test("hints give way before Esc, also while resizing", (t) => {
  const f = fixture(t, { columns: 34 });
  open(t, f, { docked: false });
  assert.match(f.box().at(-1), /^╰─ G\/W · Esc close ─+╯$/u);
  f.key(F2);
  assert.match(f.box()[0], /^╔═ Resize · Enter · Esc undo ═+╗$/u);
});

test("plain footer text takes the hints' place and stays without the keyboard", (t) => {
  const f = fixture(t);
  open(t, f, { footer: "3 items" });
  assert.match(f.box().at(-1), /^╰─ 3 items ─+╯$/u);
  f.tui.setFocus(f.root);
  assert.match(f.box().at(-1), /^╰─ 3 items ─+╯$/u);
});

test("broken hints are reported once and leave Esc", (t) => {
  for (const [hints, message] of [
    [() => "no", /must return an array/],
    [async () => [], /must return an array/],
    [() => Array(1), /needs a string label/],
    [() => [{ key: "E" }], /needs a string label/],
    [() => [{ key: 5, label: "five" }], /key must be a string/],
    [() => [{ key: "E", label: "edit", action: "e" }], /action must be a function/],
  ]) {
    const f = fixture(t);
    const { errors, panel } = open(t, f, { hints });
    f.paint();
    assert.match(f.box().at(-1), /^╰─ Esc close ─+╯$/u);
    assert.equal(errors.length, 1);
    assert.match(errors[0], message);
    panel.close();
  }
  // Text cannot carry styling or direction controls into the frame.
  const f = fixture(t);
  open(t, f, { hints: () => [{ key: "E", label: "\x1b[31med\u202eit" }] });
  assert.match(f.box().at(-1), /^╰─ edit · Esc close ─+╯$/u);
});
