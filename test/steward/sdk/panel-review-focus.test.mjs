import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { panelHost } from "../../support/panel-host.mjs";

function fixture(t) {
  const saved = [];
  const f = panelHost(t, {
    manualPaint: true,
    save: {
      plan: (scope) => ({
        scope,
        path: `${scope}/alehouse.yaml`,
        lines: [{ label: "Mode", from: "manual", to: "lead" }],
        overridden: [],
      }),
      write(plan) {
        saved.push(plan.scope);
        return { path: plan.path };
      },
    },
  });
  const { routing } = f.panels.delegation.source;
  const changes = [];
  t.after(routing.subscribe(() => changes.push(routing.enabled)));
  return { ...f, saved, changes };
}

function openDock(f) {
  assert(f.panels.openDelegation(f.ctx));
  assert(f.shows("Delegation ·"));
  const dock = f.overlays.at(-1).component;
  assert.equal(f.focus(), dock);
  return dock;
}

async function selectSave(f, key) {
  f.input(key);
  const frame = f.paint().join("\n");
  assert(frame.includes(`${key === "G" ? "user" : "workspace"}/alehouse.yaml`));
  assert.match(frame, /Mode: manual → lead/);
  assert.match(frame, /Tab choose Save/);
  await tick();
  f.input("\t");
  assert(f.shows("Enter save"));
  await tick();
}

test("Cancel and Save return keys directly to the same Delegation dock", async (t) => {
  const f = fixture(t);
  const dock = openDock(f);
  await selectSave(f, "G");
  f.input("\x1b");
  await tick();
  f.paint();
  assert.equal(f.focus(), dock);
  assert.deepEqual(f.saved, []);
  await selectSave(f, "W");
  f.input("\r");
  await tick();
  f.paint();
  assert.equal(f.focus(), dock);
  assert.deepEqual(f.saved, ["workspace"]);
  f.input("o");
  assert.deepEqual(f.changes, [false]);
});

test("returning from Save never probes unrelated popups for a fallback target", async (t) => {
  const f = fixture(t);
  const dock = openDock(f);
  let armed = false;
  let interrupted = false;
  const popup = f.tui.showOverlay(
    { invalidate() {}, render: () => [] },
    {
      visible() {
        if (armed) {
          armed = false;
          f.tui.setFocus(f.mode.editor);
          interrupted = f.focus() === f.mode.editor;
        }
        return false;
      },
    },
  );
  t.after(() => popup.hide());
  await selectSave(f, "G");
  armed = true;
  f.input("\r");
  armed = false;
  assert.equal(interrupted, false, "no detour to chat while returning the keyboard");
  assert.deepEqual(f.saved, ["user"]);
  assert.equal(f.focus(), dock);
});

test("resize before repaint invalidates Save and leaves the next key with chat", async (t) => {
  const f = fixture(t);
  const dock = openDock(f);
  await selectSave(f, "G");
  f.terminal.columns--;
  f.input("\r");
  assert.match(f.notices.at(-1), /terminal resized.*refocus Delegation/i);
  f.paint();
  f.input("G");
  assert.equal(f.focus(), f.mode.editor);
  assert.deepEqual(f.editorInputs, ["G"]);
  assert.deepEqual(f.saved, []);
  assert.equal(f.panels.requestDelegation("command"), undefined);
  f.paint();
  assert.equal(f.focus(), dock);
  await selectSave(f, "G");
  f.input("\r");
  assert.deepEqual(f.saved, ["user"]);
});

for (const interruption of ["popup", "transcript search", "popup during close", "native removal"]) {
  test(`a ${interruption} interrupts Save without reactivating Delegation`, async (t) => {
    const f = fixture(t);
    const dock = openDock(f);
    await selectSave(f, "G");
    let captured = false;
    const interrupt = () => {
      const popup = f.tui.showOverlay({ invalidate() {}, render: () => ["Other popup"] });
      captured = popup.isFocused();
      popup.hide();
    };
    if (interruption === "native removal") {
      f.tui.hideOverlay();
      captured = f.focus() === dock;
      await tick();
    } else if (interruption === "popup during close") {
      // Pi can request a repaint after restoring the dock, before hide() returns.
      t.mock.method(f.tui, "requestRender", () => {
        if (!captured && f.focus() === dock) interrupt();
      });
    } else if (interruption === "transcript search") {
      const review = f.focus();
      f.input("\x1b[102;6u"); // Ctrl+Shift+F
      captured = f.focus() !== review && f.shows("Find in transcript");
      f.input("\x1b");
    } else interrupt();
    if (interruption !== "native removal") f.input("\r");
    assert(captured, "the interruption changed keyboard ownership");
    await tick();
    f.paint();
    f.input("o");
    assert.deepEqual(f.saved, []);
    assert.deepEqual(f.changes, []);
    assert.deepEqual(f.editorInputs, ["o"]);
    assert.equal(f.focus(), f.mode.editor);
    assert.equal(f.panels.requestDelegation("command"), undefined);
    f.paint();
    assert.equal(f.focus(), dock);
    await selectSave(f, "W");
    f.input("\r");
    assert.deepEqual(f.saved, ["workspace"]);
  });
}

test("Enter cannot reach chat while an interrupted Save is still on screen", async (t) => {
  const f = fixture(t);
  openDock(f);
  await selectSave(f, "G");
  f.input("\x1b[102;6u"); // Ctrl+Shift+F
  f.input("\x1b");
  await tick();
  assert.equal(f.focus(), f.mode.editor);
  assert(f.tui.getScreenLines().some((line) => line.includes("Enter save")));
  f.input("\r");
  assert.deepEqual(f.editorInputs, []);
  assert.deepEqual(f.saved, []);
  assert(!f.shows("Enter save"));
  f.input("\r");
  assert.deepEqual(f.editorInputs, ["\r"]);
});

for (const resized of [true, false])
  test(`Enter for an interrupted Save still on screen doesn't reach ${resized ? "chat after a resize hides the popup over it" : "a popup not painted yet"}`, async (t) => {
    const f = fixture(t);
    openDock(f);
    await selectSave(f, "G");
    f.input("\x1b[102;6u"); // Ctrl+Shift+F
    f.input("\x1b");
    await tick();
    const keys = [];
    const popup = f.tui.showOverlay(
      { render: () => ["Popup"], invalidate() {}, handleInput: (key) => keys.push(key) },
      { anchor: "top-left", width: 10, visible: (columns) => columns >= 100 },
    );
    t.after(() => popup.hide());
    if (resized) f.terminal.columns = 99;
    f.input("\r");
    assert.deepEqual([f.editorInputs, keys, f.saved], [[], [], []]);
    assert(!f.shows("Enter save"));
    f.input("\r");
    assert.deepEqual(
      [f.editorInputs, keys, f.saved],
      resized ? [["\r"], [], []] : [[], ["\r"], []],
    );
  });

test("closing Save under Delegation cannot send a paused Agent draft on the next Enter", async (t) => {
  const f = fixture(t);
  const opened = f.openAgentsPanel();
  f.paint();
  f.input("m");
  f.input("unsent draft");
  assert(f.shows("unsent draft"));
  const dock = openDock(f);
  await selectSave(f, "G");
  f.input("\x1b");
  f.paint();
  f.input("\r");
  assert.deepEqual(f.sent, []);
  assert.deepEqual(f.saved, []);
  assert.equal(f.focus(), dock);
  assert.equal(f.tui.overlayStack.length, 1);
  await opened;
  f.toggleDelegation();
  const resumed = f.openAgentsPanel();
  assert(f.shows("unsent draft"));
  f.input("\r");
  assert.deepEqual(f.sent, [["run-fixture-agent", "unsent draft"]]);
  f.paint();
  f.input("\x1b");
  await resumed;
});
