// A click needs its press on the same target, whatever was painted in between.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createClickTargets } from "../../../packages/joinery/controls.ts";

function fixture() {
  const targets = createClickTargets();
  const done = [];
  const area = (name, start, end, more) => ({
    start,
    end,
    action: { name, run: () => done.push(name), ...more },
  });
  const paint = (...areas) => {
    targets.clear();
    targets.add(2, 5, areas);
  };
  const click = (x, y = 5, clickCount) => targets.click({ x, y, clickCount })?.run();
  return { targets, done, area, paint, click };
}

test("areas are half-open cells counted from their part", () => {
  const { done, area, paint, click } = fixture();
  paint(area("notes", 0, 5), area("close", 8, 17));
  for (const [x, y] of [
    [1, 5],
    [7, 5],
    [9, 5],
    [19, 5],
    [2, 4],
  ])
    click(x, y);
  assert.deepEqual(done, []);
  for (const x of [2, 6, 10, 18]) click(x);
  assert.deepEqual(done, ["notes", "notes", "close", "close"]);
});

test("a click runs only the target that was pressed, as the latest paint has it", () => {
  const { targets, done, area, paint, click } = fixture();
  const press = (x) => targets.press({ x, y: 5 })?.name;
  paint(area("notes", 0, 5), area("close", 8, 17));
  assert.equal(press(3), "notes");
  paint(area("close", 0, 9));
  click(3);
  assert.deepEqual(done, [], "another target took its place");
  press(3);
  paint(area("open", 0, 4), area("close", 4, 13));
  click(3);
  assert.deepEqual(done, [], "also where it moved away from the pointer");
  press(3);
  click(4);
  assert.deepEqual(done, [], "nor from another cell");
  assert.equal(press(3), "open");
  paint(area("open", 0, 9));
  click(3);
  assert.deepEqual(done, ["open"]);
  assert.equal(press(40), undefined);
  click(3);
  assert.deepEqual(done, ["open"], "a press beside every target has no click");
});

test("a click runs what was pressed, not what has taken its name and place since", () => {
  const { targets, done, paint, click } = fixture();
  const button = (what) => ({
    start: 0,
    end: 9,
    action: { name: "use", run: () => done.push(what) },
  });
  paint(button("first model"));
  const pressed = targets.press({ x: 3, y: 5 });
  paint(button("second model"));
  assert.equal(targets.click({ x: 3, y: 5 }), pressed);
  paint(button("second model"));
  targets.press({ x: 3, y: 5 });
  targets.clear();
  assert.equal(targets.click({ x: 3, y: 5 }), undefined, "a target that is gone runs nothing");
  // A host that reports clicks alone can only mean the latest paint.
  paint(button("third model"));
  click(3);
  assert.deepEqual(done, ["third model"]);
});

test("cancel ends a press, and only a press", () => {
  const { targets, done, area, paint, click } = fixture();
  paint(area("notes", 0, 5));
  targets.press({ x: 3, y: 5 });
  targets.cancel();
  click(3);
  assert.deepEqual(done, []);
  targets.cancel();
  click(3);
  assert.deepEqual(done, ["notes"], "a host may report clicks alone");
});

test("a double or triple click cannot run another action exposed by a repaint", () => {
  for (const first of ["back", "use"]) {
    const { targets, done, area, paint, click } = fixture();
    const hit = (name, count) => {
      paint(area(name, 0, 6, { leaves: name === "back" }));
      targets.press({ x: 3, y: 5 });
      click(3, 5, count);
    };
    hit(first, 1);
    hit("reset", 2);
    hit("reset", 3);
    assert.deepEqual(done, [first]);
    hit("next", 1);
    hit("next", 2);
    hit("next", 3);
    assert.deepEqual(done, [first, "next", "next", "next"], "one stable control can repeat");
  }
});

test("a key between clicks cancels a press, not Pi's choice of first action", () => {
  const { targets, done, area, paint, click } = fixture();
  for (const [name, count] of [
    ["next", 1],
    ["next", 2],
    ["reset", 3],
    ["reset", 1],
  ]) {
    targets.cancel();
    paint(area(name, 0, 5));
    targets.press({ x: 2, y: 5 });
    click(2, 5, count);
  }
  assert.deepEqual(done, ["next", "next", "reset"]);
});

for (const first of ["empty cell", "inactive target"])
  test(`a first click on an ${first} cannot start a repeat`, () => {
    const { targets, done, area, paint } = fixture();
    const point = { x: 2, y: 5, button: "left" };
    const reset = area("reset", 0, 5);
    const press = { ...point, type: "press" };
    const click = (clickCount) =>
      targets.mouse({ ...point, type: "click", clickCount }).clicked?.run();
    const inactive = first === "inactive target";
    if (inactive) paint(reset);
    assert.equal(targets.mouse(press, () => !inactive).pressed, undefined);
    paint(reset);
    click(1);
    for (const count of [2, 3]) {
      assert.equal(targets.mouse(press).pressed, reset.action);
      click(count);
    }
    assert.deepEqual(done, []);
    targets.mouse(press);
    click(1);
    assert.deepEqual(done, ["reset"], "only the new sequence can activate it");
  });

test("a wheel cancels a held press while Pi can still count its click", () => {
  const { targets, area, paint } = fixture();
  const mouse = (type, clickCount, button = "left") =>
    targets.mouse({ type, button, x: 2, y: 5, clickCount });
  paint(area("next", 0, 4));
  mouse("press");
  mouse("wheel");
  assert.equal(mouse("click", 1).clicked, undefined);
  paint(area("open", 0, 4));
  mouse("press");
  assert.equal(mouse("click", 2).clicked, undefined);
  mouse("press");
  assert.equal(mouse("click", 1, "none").clicked.name, "open");
  assert.equal(mouse("click", 1, "none").clicked, undefined, "no matching left press");
});

test("a repeat cannot switch targets even when a key cancelled the first press", () => {
  const { targets, done, area, paint, click } = fixture();
  paint(area("use", 0, 4));
  targets.press({ x: 2, y: 5 });
  targets.cancel();
  paint(area("reset", 0, 4));
  click(2, 5, 1);
  click(2, 5, 2);
  assert.deepEqual(done, []);
});

test("the second click of a double click leaves no second layer", () => {
  const { done, area, paint, click } = fixture();
  paint(area("back", 0, 4, { leaves: true }), area("next", 6, 7));
  click(2, 5, 2);
  assert.deepEqual(done, []);
  click(8, 5, 2);
  click(2, 5, 1);
  assert.deepEqual(done, ["next", "back"]);
});
