import assert from "node:assert/strict";
import test from "node:test";
import { truncateToWidth, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import {
  DOCK_BOTTOM_ROWS,
  PANEL_MIN_ROWS,
  dockRoom,
} from "../../../packages/joinery/internal/dock.mjs";
import { joinDock, stackedOverlayOptions } from "../../../packages/joinery/controls.ts";
import { createPanelCloseHover } from "../../../packages/joinery/internal/panel-close-hover.mjs";
import { panelCloseHit, panelTitleRow } from "../../../packages/joinery/internal/panel-frame.mjs";

const { createInteractiveTuiReference } = await import(
  new URL(
    "modes/interactive/tui-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);

/** The SDK's own compositor, so anchoring, margins and clamping are real. */
function screen(rows = 24, columns = 100) {
  const terminal = { rows, columns, hideCursor() {} };
  const tui = new TuiAltScreen(terminal, false, undefined, {});
  let renders = 0;
  tui.requestRender = () => {
    renders++;
  };
  const paint = () => {
    // Two passes, as the renderer would after a height change asked for one.
    for (let pass = 0; pass < 2; pass++)
      tui.compositeOverlays(Array(terminal.rows).fill(""), terminal.columns, terminal.rows);
  };
  return { tui, terminal, paint, renders: () => renders };
}

/** A panel of fixed size that reports its paint to its stack member. */
function panel(fixture, { height, width, minWidth = 1, nonCapturing = true }) {
  const member = joinDock(fixture.tui);
  const box = {
    height,
    render: (w) => {
      const lines = Array(box.height).fill("x".repeat(w));
      member.measure(lines.length);
      return lines;
    },
    invalidate() {},
  };
  const handle = fixture.tui.showOverlay(
    box,
    stackedOverlayOptions(member, { width, minWidth, nonCapturing }),
  );
  return {
    member,
    box,
    handle,
    bounds: () => handle.getBounds(),
    close() {
      handle.hide();
      member.leave();
    },
  };
}

test("bottom-right panels stack upward at one shared width above the footer, oldest lowest", () => {
  const h = screen();
  const usage = panel(h, { height: 6, width: 40 });
  const routing = panel(h, { height: 9, width: 70 });
  h.paint();
  const [low, high] = [usage.bounds(), routing.bounds()];
  assert.equal(
    low.row + low.height,
    h.terminal.rows - DOCK_BOTTOM_ROWS,
    "the first rests on the footer row",
  );
  assert.equal(
    high.row + high.height,
    low.row,
    "the next sits directly on top, with no overlap or gap",
  );
  for (const bounds of [low, high])
    assert.equal(bounds.col + bounds.width, h.terminal.columns, "right-aligned");
  assert.deepEqual(
    [low.width, high.width],
    [70, 70],
    "the widest preferred width sizes every member",
  );
  assert.equal(low.col, high.col, "left edges line up as well as right edges");

  // Opening a third moves nobody; growth below pushes those above up.
  const third = panel(h, { height: 3, width: 20 });
  usage.box.height = 8;
  h.paint();
  assert.equal(usage.bounds().row + usage.bounds().height, h.terminal.rows - DOCK_BOTTOM_ROWS);
  assert.equal(routing.bounds().row + routing.bounds().height, usage.bounds().row);
  assert.equal(third.bounds().row + third.bounds().height, routing.bounds().row);
  assert.equal(third.bounds().width, 70, "a narrower newcomer uses the same column");

  // Closing one drops everything above it into its place.
  usage.close();
  h.paint();
  assert.equal(routing.bounds().row + routing.bounds().height, h.terminal.rows - DOCK_BOTTOM_ROWS);
  assert.equal(third.bounds().row + third.bounds().height, routing.bounds().row);
  routing.close();
  h.paint();
  assert.equal(third.bounds().width, 20, "closing the widest member shrinks the remaining column");
  assert.equal(third.bounds().row + third.bounds().height, h.terminal.rows - DOCK_BOTTOM_ROWS);
  third.close();
});

test("shared width follows content, minimum widths, focus order and terminal resizes without remounting", () => {
  const h = screen(32, 120);
  let contentWidth = 40;
  const low = panel(h, { height: 5, width: () => contentWidth });
  const high = panel(h, { height: 7, width: 60, minWidth: 76 });
  const check = (expected) => {
    h.paint();
    const [bottom, top] = [low.bounds(), high.bounds()];
    assert.deepEqual([bottom.width, top.width], [expected, expected]);
    assert.equal(bottom.col, top.col);
    assert.equal(bottom.col + bottom.width, h.terminal.columns);
    assert.equal(bottom.row + bottom.height, h.terminal.rows - DOCK_BOTTOM_ROWS);
    assert.equal(top.row + top.height, bottom.row);
  };
  check(76);
  contentWidth = 96;
  check(96);
  low.handle.focus();
  check(96); // SDK paint order now differs from column order.
  h.terminal.columns = 42;
  check(42);
  h.terminal.columns = 140;
  check(96);
  contentWidth = 30;
  check(76);
  high.close();
  h.paint();
  assert.equal(low.bounds().width, 30);
  low.close();
});

test("a temporarily hidden widest panel keeps its column width until it leaves", () => {
  const h = screen();
  const low = panel(h, { height: 4, width: 40 });
  const high = panel(h, { height: 4, width: 90 });
  h.paint();
  high.handle.hide();
  h.paint();
  assert.equal(low.bounds().width, 90, "stepping aside does not make the column jump");
  const before = h.renders();
  high.member.leave();
  assert.equal(
    h.renders(),
    before + 1,
    "removing the widest top member repaints lower members too",
  );
  h.paint();
  assert.equal(low.bounds().width, 40);
  high.member.preferWidth(() => 200);
  high.member.measure(10);
  assert.equal(
    low.member.width,
    40,
    "a late callback from a closed member cannot change the column",
  );
  low.close();
});

test("leaving releases the slot without consulting the retired view's width", () => {
  const h = screen();
  let retired = false;
  const low = panel(h, {
    height: 4,
    width() {
      if (retired) throw new Error("retired view");
      return 60;
    },
  });
  const high = panel(h, { height: 4, width: 40 });
  h.paint();
  assert.equal(high.bounds().width, 60);
  assert.equal(high.member.bottom, DOCK_BOTTOM_ROWS + 4);

  retired = true;
  low.handle.hide();
  const before = h.renders();
  low.member.leave();
  assert.equal(h.renders(), before + 1);
  h.paint();
  assert.equal(high.bounds().width, 40);
  assert.equal(high.member.bottom, DOCK_BOTTOM_ROWS);
  low.member.leave();
  high.close();
});

test("a crowded column caps each panel to the rows left and hides one with no room", () => {
  const h = screen(16);
  const low = panel(h, { height: 10, width: 30 });
  const high = panel(h, { height: 10, width: 30 });
  h.paint();
  assert.equal(low.member.available(), 15);
  assert.equal(high.member.bottom, DOCK_BOTTOM_ROWS + 10);
  assert.equal(high.bounds().height, 5, "clipped to what is left above the lower panel");
  assert.equal(high.bounds().row, 0);

  low.box.height = 13;
  h.paint();
  assert.equal(high.member.available(), 2);
  assert(high.member.available() < PANEL_MIN_ROWS);
  assert.equal(high.bounds(), undefined, "no room for a frame: off screen rather than a sliver");
  // It covers nothing while hidden, so it reserves nothing for panels above.
  const top = panel(h, { height: 1, width: 10 });
  assert.equal(top.member.bottom, DOCK_BOTTOM_ROWS + 13);
  low.close();
  high.close();
  top.close();
});

test("off-screen transitions retire pointer state once, before any reentrant visibility query", () => {
  const h = screen(12);
  const member = joinDock(h.tui);
  let hides = 0;
  const options = stackedOverlayOptions(member, {
    width: 20,
    onHide: () => {
      hides++;
      assert.equal(options.visible(), false, "hidden state is latched before cleanup");
    },
  });
  assert.equal(options.visible(), true);
  assert.equal(hides, 0);
  h.terminal.rows = 2;
  assert.equal(options.visible(), false);
  assert.equal(options.visible(), false);
  assert.equal(hides, 1);
  h.terminal.rows = 12;
  assert.equal(options.visible(), true);
  h.terminal.rows = 2;
  assert.equal(options.visible(), false);
  assert.equal(hides, 2);
  member.leave();

  const hiddenMember = joinDock(h.tui);
  const initial = stackedOverlayOptions(hiddenMember, { width: 20, onHide: () => hides++ });
  assert.equal(initial.visible(), false);
  assert.equal(initial.visible(), false);
  assert.equal(hides, 3, "an initially hidden member also retires old pointer state once");
  hiddenMember.leave();
});

test("height changes and removals below a visible member retire its translated pointer target", () => {
  const h = screen(24);
  const low = joinDock(h.tui);
  const high = joinDock(h.tui);
  let moves = 0;
  const options = stackedOverlayOptions(high, {
    width: 20,
    onMove: () => {
      moves++;
      assert.equal(options.visible(), true, "position is latched before pointer cleanup");
    },
  });
  assert.equal(options.visible(), true);
  assert.equal(moves, 0);
  low.measure(5);
  assert.equal(options.visible(), true);
  assert.equal(options.visible(), true);
  assert.equal(moves, 1);
  low.measure(8);
  assert.equal(options.visible(), true);
  assert.equal(moves, 2);
  low.leave();
  assert.equal(options.visible(), true);
  assert.equal(moves, 3, "removing the member below also translates the header");
  high.leave();
});

test("lower growth during compositing clears the translated upper close on the first frame", (t) => {
  const h = screen();
  const low = panel(h, { height: 4, width: 40 });
  const member = joinDock(h.tui);
  const hover = createPanelCloseHover({
    host: h.tui,
    requestRender: () => h.tui.requestRender(),
    closeHit: panelCloseHit,
  });
  const theme = {
    fg: (_color, text) => `\x1b[36m${text}\x1b[39m`,
    bold: (text) => `\x1b[1m${text}\x1b[22m`,
  };
  const metrics = { clip: truncateToWidth, width: visibleWidth };
  const view = {
    render(width) {
      hover.paint(width, true, 3);
      member.measure(3);
      return [
        panelTitleRow(theme, width, "Context", metrics, true, hover.hovered),
        "│" + " ".repeat(width - 2) + "│",
        "╰" + "─".repeat(width - 2) + "╯",
      ];
    },
    invalidate() {},
  };
  const handle = h.tui.showOverlay(
    view,
    stackedOverlayOptions(member, { width: 40, nonCapturing: true, onMove: () => hover.reset() }),
  );
  t.after(() => {
    hover.dispose();
    handle.hide();
    member.leave();
    low.close();
  });
  const once = () =>
    h.tui.compositeOverlays(Array(h.terminal.rows).fill(""), h.terminal.columns, h.terminal.rows);
  once();
  hover.mouse({ type: "move", button: "none", x: 36, y: 0 });
  const highlighted = once();
  const before = handle.getBounds();
  const glyph = theme.fg("accent", theme.bold("✕"));
  assert(highlighted[before.row].includes(glyph));
  low.box.height = 7; // Do not pre-publish measure(): growth happens inside the native render pass.
  const translated = once();
  const after = handle.getBounds();
  assert.equal(after.row, before.row - 3);
  assert.equal(after.width, before.width);
  assert.equal(after.height, before.height);
  assert.equal(hover.hovered, false);
  assert(!translated[after.row].includes(glyph), "not even the first translated frame keeps hover");
});

test("height changes relayout only when someone above depends on them", () => {
  const h = screen();
  const low = panel(h, { height: 4, width: 30 });
  h.paint();
  const before = h.renders();
  low.box.height = 6;
  h.paint();
  assert.equal(h.renders(), before, "the top panel's height moves nobody");
  const high = panel(h, { height: 4, width: 30 });
  h.paint();
  const settled = h.renders();
  low.box.height = 7;
  h.paint();
  assert.equal(h.renders(), settled + 1, "one more layout for the panel above");
  // The stack's own requests only; hiding an overlay asks the SDK for a paint anyway.
  low.member.leave();
  assert.equal(h.renders(), settled + 2, "leaving relayouts the panels above");
  high.member.leave();
  assert.equal(h.renders(), settled + 2, "the last member leaving has no survivors to repaint");
  low.member.leave();
  assert.equal(h.renders(), settled + 2, "leaving twice is harmless");
  low.handle.hide();
  high.handle.hide();
});

test("separately loaded modules share one column per TUI, and TUIs never share", async () => {
  const other = await import(`../../../packages/joinery/internal/dock.mjs?copy=${Date.now()}`);
  const h = screen(),
    elsewhere = screen();
  const first = joinDock(h.tui);
  first.measure(5);
  const second = other.joinDock(h.tui);
  first.preferWidth(() => 40);
  second.preferWidth(() => 76);
  assert.equal(first.width, 76, "a separately loaded bundle contributes to the same width");
  assert.equal(second.width, 76);
  assert.equal(
    second.bottom,
    DOCK_BOTTOM_ROWS + 5,
    "a second bundle stacks above the first bundle's panel",
  );
  assert.equal(joinDock(elsewhere.tui).bottom, DOCK_BOTTOM_ROWS);
  first.leave();
  second.leave();
  assert.equal(joinDock(h.tui).bottom, DOCK_BOTTOM_ROWS);
});

test("room and mounted members share the concrete renderer behind Pi references", (t) => {
  const original = screen(20);
  const replacement = screen(9);
  let current = original.tui;
  const reference = createInteractiveTuiReference(() => current);
  const sibling = createInteractiveTuiReference(() => current);
  const lower = joinDock(reference);
  t.after(() => lower.leave());
  lower.measure(5);
  lower.preferWidth(() => 40);
  const upper = joinDock(original.tui);
  t.after(() => upper.leave());
  upper.preferWidth(() => 50);
  assert.equal(upper.bottom, 6, "raw and stable references stack together");
  assert.equal(lower.width, 50);
  assert.equal(dockRoom(sibling), 14, "another reference sees the same reserved rows");

  // Exercise a redirect in isolation. Pi won't replace a renderer while
  // it has overlays. An existing member still belongs to its original renderer.
  current = replacement.tui;
  assert.equal(dockRoom(reference), 8, "a new query sees the replacement");
  const fresh = joinDock(reference);
  t.after(() => fresh.leave());
  assert.equal(fresh.bottom, DOCK_BOTTOM_ROWS);
  assert.equal(fresh.width, 1, "new members do not inherit the old renderer's width");
  assert.equal(lower.available(), 19, "a mounted member still reads the original rows");
  const before = original.renders();
  const views = t.mock.method(original.tui, "requestViewRender", () => {}).mock;
  lower.requestRender();
  assert.equal(views.callCount(), 0, "a redirected reference cannot refresh the old view");
  upper.requestRender();
  assert.equal(views.callCount(), 1);
  lower.preferWidth(() => 60);
  assert.equal(upper.width, 60);
  assert.equal(original.renders(), before + 1);
  lower.measure(11);
  assert.equal(upper.bottom, 12, "the later renderer's shorter viewport does not clamp geometry");
  assert.equal(original.renders(), before + 2);
  lower.leave();
  assert.equal(upper.bottom, DOCK_BOTTOM_ROWS);
  assert.equal(original.renders(), before + 3);
  assert.equal(replacement.renders(), 0, "old stack changes do not repaint the replacement");
});

test("a structural stack host with an unrelated valueOf keeps its own column and repaint", (t) => {
  const unrelated = {};
  let renders = 0;
  const host = {
    terminal: { rows: 12 },
    valueOf: () => unrelated,
    requestRender() {
      assert.equal(this, host);
      renders++;
    },
  };
  const member = joinDock(host);
  t.after(() => member.leave());
  member.preferWidth(() => 30);
  member.measure(4);
  assert.equal(dockRoom(host), 7);
  assert.equal(renders, 1);
  member.requestRender();
  assert.equal(renders, 2, "a host without view-only refresh falls back to a regular paint");
  member.leave();
  member.requestRender();
  assert.equal(renders, 2, "a retired member cannot repaint");
});

// Controls can also drive a custom renderer with no Pi composition records.
const layoutHost = (rows) => ({ terminal: { rows }, requestRender() {} });

test("a live minimum follows chrome changes without rebuilding reveal state", async () => {
  const h = layoutHost(10);
  const member = joinDock(h);
  const above = joinDock(h);
  let minimum = 7;
  let hidden = 0;
  let revealed = 0;
  const options = stackedOverlayOptions(member, {
    width: 40,
    minRows: () => minimum,
    onHide: () => hidden++,
    onReveal: () => revealed++,
  });
  assert.equal(options.visible(), true);
  member.measure(7);
  assert.equal(above.bottom, 8);
  minimum = 10;
  assert.equal(options.visible(), false);
  assert.equal(options.visible(), false);
  assert.equal(hidden, 1, "only the visible-to-hidden edge invalidates");
  assert.equal(above.bottom, 1, "hidden chrome releases its painted row reservation");
  minimum = 7;
  assert.equal(options.visible(), true);
  assert.equal(options.visible(), true);
  await Promise.resolve();
  assert.equal(revealed, 1, "same options preserve the hidden-to-visible edge");
  minimum = 10;
  assert.equal(options.visible(), false);
  minimum = 7;
  assert.equal(options.visible(), true);
  await Promise.resolve();
  assert.equal(hidden, 2);
  assert.equal(revealed, 2);
  above.leave();
  member.leave();
});

for (const transition of ["leave", "hide", "reveal again"]) {
  test(`a pending stack reveal is retired on ${transition}`, async (t) => {
    const h = layoutHost(2);
    const member = joinDock(h);
    t.after(() => member.leave());
    let reveals = 0;
    const options = stackedOverlayOptions(member, { width: 40, onReveal: () => reveals++ });
    assert.equal(options.visible(), false);
    h.terminal.rows = 10;
    assert.equal(options.visible(), true);
    assert.equal(reveals, 0, "not inside layout");

    if (transition === "leave") member.leave();
    else {
      h.terminal.rows = 2;
      assert.equal(options.visible(), false);
      if (transition === "reveal again") {
        h.terminal.rows = 10;
        assert.equal(options.visible(), true);
      }
    }
    await Promise.resolve();
    assert.equal(reveals, transition === "reveal again" ? 1 : 0, "only a current reveal runs");
  });
}

test("a queued reveal rechecks the live minimum before calling its consumer", async (t) => {
  const h = layoutHost(2);
  const member = joinDock(h);
  t.after(() => member.leave());
  let minimum = 3;
  let reveals = 0;
  const options = stackedOverlayOptions(member, {
    width: 40,
    minRows: () => minimum,
    onReveal: () => reveals++,
  });
  assert.equal(options.visible(), false);
  h.terminal.rows = 6;
  assert.equal(options.visible(), true);
  minimum = 7;
  await Promise.resolve(); // No intervening layout observed the new minimum.
  assert.equal(reveals, 0);
  assert.equal(options.visible(), false);
  h.terminal.rows = 8;
  assert.equal(options.visible(), true);
  await Promise.resolve();
  assert.equal(reveals, 1, "a later, still-eligible reveal runs");
});

test("querying a retained placement after native removal cannot create a reveal", async (t) => {
  const h = screen(3);
  const member = joinDock(h.tui);
  t.after(member.leave);
  let reveals = 0;
  const placement = stackedOverlayOptions(member, { width: 20, onReveal: () => reveals++ });
  const handle = h.tui.showOverlay({ render: () => ["row"], invalidate() {} }, placement);
  h.paint();
  assert.equal(handle.getBounds(), undefined);
  handle.hide();
  h.terminal.rows = 12;
  assert.equal(placement.visible(), true, "natural room still exists for this slot");
  await Promise.resolve();
  assert.equal(reveals, 0);
});

for (const withdraw of ["setHidden", "hide and remount"]) {
  test(`native ${withdraw} retires the pending reveal without releasing the slot`, async (t) => {
    const h = screen(3);
    const editor = { render: () => ["editor"], invalidate() {}, getText: () => "", setText() {} };
    h.tui.setFocus(editor);
    const member = joinDock(h.tui);
    const view = { render: () => ["body"], invalidate() {} };
    const reveals = [];
    const placement = stackedOverlayOptions(member, {
      width: 20,
      nonCapturing: true,
      onReveal() {
        reveals.push(handle.getBounds());
        handle.focus();
      },
    });
    let handle = h.tui.showOverlay(view, placement);
    t.after(() => {
      handle.hide();
      member.leave();
    });
    h.paint();
    assert.equal(handle.getBounds(), undefined);
    h.terminal.rows = 12;
    h.paint();
    assert.equal(handle.getBounds().height, 1);
    if (withdraw === "setHidden") handle.setHidden(true);
    else {
      handle.hide();
      handle = h.tui.showOverlay(view, placement); // Even identical options do not revive an old mount.
      h.paint();
    }
    await Promise.resolve();
    assert.deepEqual(reveals, []);
    assert.equal(h.tui.getFocusedComponent(), editor);

    h.terminal.rows = 3;
    handle.setHidden(false);
    h.paint();
    h.terminal.rows = 12;
    // Pi's input path may query visibility before it paints the reveal.
    assert.equal(h.tui.hasOverlay(), true);
    await Promise.resolve();
    assert.deepEqual(reveals, []);
    h.paint();
    await Promise.resolve();
    assert.deepEqual(reveals, [handle.getBounds()]);
    assert.equal(h.tui.getFocusedComponent(), view);
  });
}

test("a panel waits off screen until its own minimum fits, and is handed the keyboard when it appears", async () => {
  const h = screen(12);
  const editor = {
    render: () => [],
    invalidate() {},
    getText: () => "",
    setText() {},
    handleInput() {},
  };
  h.tui.addChild(editor);
  h.tui.setFocus(editor);
  const usage = panel(h, { height: 9, width: 40 });
  h.paint();
  const member = joinDock(h.tui);
  const box = { render: (w) => Array(7).fill("x".repeat(w)), invalidate() {}, handleInput() {} };
  const restore = member.captureRevealFocus();
  class Layout {
    width = 50;
    minRows = 7;
    hides = 0;
    #reveals = 0;
    get reveals() {
      return this.#reveals;
    }
    onHide() {
      this.hides++;
    }
    onReveal() {
      this.#reveals++;
      restore(handle);
    }
  }
  const layout = new Layout();
  const handle = h.tui.showOverlay(box, stackedOverlayOptions(member, layout));
  h.paint();
  assert.equal(member.available(), 2);
  assert.equal(
    handle.getBounds(),
    undefined,
    "2 rows cannot hold a 7-row layout, so it is not painted clipped",
  );
  assert.equal(
    h.tui.getFocusedComponent(),
    editor,
    "Pi does not focus an overlay mounted off screen",
  );

  usage.box.height = 5;
  h.paint();
  assert.equal(member.available(), 6);
  assert.equal(handle.getBounds(), undefined, "still one row short of its minimum");
  assert.equal(layout.hides, 1, "an initially hidden layout retires pointer state once");
  usage.close();
  h.paint();
  assert.equal(handle.getBounds()?.height, 7);
  assert.equal(layout.reveals, 0, "the callback runs outside the layout pass");
  await Promise.resolve();
  assert.equal(layout.reveals, 1);
  assert.equal(
    h.tui.getFocusedComponent(),
    box,
    "revealed, it takes the keyboard it would have had",
  );
  h.paint();
  await Promise.resolve();
  assert.equal(layout.reveals, 1, "only the hidden-to-visible edge reveals");
  handle.hide();
  member.leave();
});

test("a revealed panel leaves the keyboard with a dialog that took it meanwhile", () => {
  const h = screen(12);
  const editor = { render: () => [], invalidate() {}, getText: () => "", setText() {} },
    dialog = { render: () => [], invalidate() {} };
  h.tui.setFocus(editor);
  const member = joinDock(h.tui);
  const restore = member.captureRevealFocus();
  const box = { render: (w) => ["x".repeat(w)], invalidate() {} };
  let visible = false;
  const handle = h.tui.showOverlay(box, {
    anchor: "bottom-right",
    width: 10,
    visible: () => visible,
  });
  const dialogHandle = h.tui.showOverlay(dialog);
  visible = true;
  h.paint();
  assert.equal(handle.getBounds()?.height, 1, "the reveal can take native focus now");
  restore(handle);
  assert.equal(h.tui.getFocusedComponent(), dialog);

  visible = false;
  dialogHandle.hide();
  assert.equal(h.tui.getFocusedComponent(), editor);
  restore(handle);
  member.leave();
  assert.equal(
    h.tui.getFocusedComponent(),
    editor,
    "nor does a panel that is still off screen take it",
  );
  handle.hide();
});

for (const predecessorCloses of [true, false]) {
  test(`a stack reveal ${predecessorCloses ? "restores focus via a closed predecessor" : "leaves focus with the editor while the predecessor stays open"}`, async (t) => {
    const h = screen(14);
    const editor = {
      render: () => [],
      invalidate() {},
      getText: () => "",
      setText() {},
      handleInput() {},
    };
    h.tui.addChild(editor);
    h.tui.setFocus(editor);
    const lower = panel(h, { height: 8, width: 40, nonCapturing: false });
    h.paint();
    assert.equal(h.tui.getFocusedComponent(), lower.box);

    const member = joinDock(h.tui);
    const restore = member.captureRevealFocus();
    const box = { render: (w) => Array(7).fill("x".repeat(w)), invalidate() {} };
    let reveals = 0;
    const handle = h.tui.showOverlay(
      box,
      stackedOverlayOptions(member, {
        width: 50,
        minRows: 7,
        onReveal() {
          reveals++;
          restore(handle);
        },
      }),
    );
    t.after(() => {
      handle.hide();
      member.leave();
      lower.close();
    });
    h.paint();
    assert.equal(member.available(), 5);
    assert.equal(handle.getBounds(), undefined, "the upper panel initially waits off screen");
    assert.equal(h.tui.getFocusedComponent(), lower.box);

    if (predecessorCloses) {
      lower.close(); // Pi naturally returns focus to the editor.
    } else {
      h.tui.setFocus(editor); // An explicit change while the predecessor is still open.
      h.terminal.rows = 18;
    }
    assert.equal(h.tui.getFocusedComponent(), editor);
    h.paint();
    assert.equal(handle.getBounds()?.height, 7, "both scenarios paint the revealed panel");
    assert.equal(reveals, 0, "focus has not been handed off during paint");
    await Promise.resolve();
    assert.equal(reveals, 1);
    assert.equal(h.tui.getFocusedComponent(), predecessorCloses ? box : editor);
  });
}
