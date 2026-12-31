// Two consumers, one Pi compositor. Observe the screen and render requests,
// not Joinery's reservations or either plugin's internal view state.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { Container, sliceByColumn, visibleWidth } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { applyPanelAppearance, panelAppearance } from "../../../packages/joinery/controls.ts";
import {
  FOOTER_INDICATOR_CLICK_EVENT,
  HEALTH_INDICATOR,
} from "../../../src/shared/overlay-protocol.mjs";
import { panelHost } from "../../support/panel-host.mjs";
import { costBill } from "../../support/cost-bill.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false, moduleCache: false });
const { createMonitorPanels } = await jiti.import("../../../packages/lantern/monitor-panels.ts");
const { registerStats } = await jiti.import("../../../packages/lantern/stats.ts");
const { createChatViewport } = await import(
  new URL(
    "modes/interactive/chat-viewport.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);
const label = "界e\u0301🍺";
const long = label.repeat(20);
const source = { rawTokens: 300, tokens: 300, count: 1 };
const context = {
  usage: { tokens: 300, contextWindow: 1000, percent: 30 },
  categories: [{ ...source, id: "system", label: "System" }],
  items: [
    {
      ...source,
      id: "system:1",
      category: "system",
      kind: "system",
      label: `guide-${long}`,
      rawState: "estimate",
    },
  ],
  allocation: "proportional",
  attribution: "complete",
  replay: "selected",
  rawTokens: 300,
  note: "Synthetic context",
};
const model = (name) => ({
  key: `local/${name}`,
  input: 10,
  output: 1,
  cacheRead: 0,
  cacheWrite: 0,
  cost: 0.25,
});
const names = ["Cost", "Context", "Delegation"];
const wide = { rows: 80, columns: 140 };

function attachStats(t, f) {
  // Keep clock changes and periodic refreshes out of the stability checks.
  t.mock.method(performance, "now", () => 0);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const session = new EventEmitter();
  const ctx = { ...f.ctx, hasUI: true, ui: { ...f.ctx.ui, setStatus() {} } };
  const commands = new Map();
  registerStats({
    events: f.bus,
    on(name, handler) {
      session.on(name, handler);
      return () => session.off(name, handler);
    },
    registerCommand: (name, spec) => commands.set(name, spec),
  });
  t.after(() => session.emit("session_shutdown", {}));
  session.emit("session_start", {}, ctx);
  return () => commands.get("alehouse-stats").handler("", ctx);
}

function column(t, borderLabels) {
  const previous = panelAppearance();
  applyPanelAppearance({ borderLabels });
  const copies = [];
  const f = panelHost(t, {
    manualPaint: true,
    slotModel: `local/${long}`,
    copySelection: async (text) => {
      copies.push(text);
      return true;
    },
  });
  const { tui, terminal } = f;
  Object.assign(terminal, wide);
  let requests = 0;
  const request = () => {
    requests++;
  };
  tui.requestRender = tui.requestViewRender = tui.requestImmediateRender = request;
  const usage = [
    model(`first-${label}`),
    ...Array.from({ length: 12 }, (_, i) => model(`row-${i}`)),
    model(`last-${long}`),
  ];
  const monitors = createMonitorPanels({
    ctx: { ...f.ctx, hasUI: true },
    tui,
    theme: f.ctx.ui.theme,
    usage: () => costBill(usage),
    contextSnapshot: () => context,
    compaction: () => undefined,
    isCurrent: () => true,
  });
  t.after(() => {
    monitors.dispose();
    applyPanelAppearance(previous);
  });
  const components = new Map();
  function open(name) {
    if (name === "Cost") monitors.inspectCost();
    else if (name === "Context") monitors.inspectContext(false);
    else if (name === "Stats") {
      const click = { key: HEALTH_INDICATOR, sessionId: f.ctx.sessionManager.getSessionId() };
      f.bus.emit(FOOTER_INDICATOR_CLICK_EVENT, click);
      assert.equal(click.handled, true);
    } else assert(f.panels.openDelegation(f.ctx));
    components.set(name, f.overlays.at(-1).component);
  }
  function paint() {
    const screen = f.paint();
    const boxes = {};
    let bottom = terminal.rows - 1; // Editor slot.
    for (const [name, component] of components) {
      const box = tui.renderedOverlayLayouts.find(({ entry }) => entry.component === component);
      if (!box?.height) continue;
      const { row, col, width, height } = box;
      assert(row >= 0 && row + height <= bottom, `${name} overlaps a lower panel or the editor`);
      assert.equal(col + width, terminal.columns);
      const lines = screen.slice(row, row + height).map((line) => sliceByColumn(line, col, width));
      const title = name === "Cost" ? "Usage" : name;
      assert(
        lines.slice(0, 2).some((line) => line.match(/^(?:╭─|│) (\w+) /u)?.[1] === title),
        `${name} title missing`,
      );
      assert.match(lines[0], /^╭.*╮$/u);
      assert.match(lines.at(-1), /^╰.*╯$/u);
      for (const line of lines) assert.equal(visibleWidth(line), width, line);
      boxes[name] = { row, col, width, height };
      bottom = row;
    }
    return { boxes, screen };
  }
  async function settle(firstBoxes) {
    // One initial host paint. Coalesce requests per pass, but count every call,
    // including deferred reveal/focus work. A final independent paint must be inert.
    const start = requests;
    let before, frame;
    do {
      before = requests;
      frame = paint();
      if (before === start && firstBoxes)
        assert.deepEqual(frame.boxes, firstBoxes, "all panels return in place in the first frame");
      await tick();
      assert(requests - start <= 4, `column did not settle: ${requests - start} requests`);
    } while (requests !== before);
    assert.deepEqual(paint(), frame, "a stable column did not need another paint");
    await tick();
    assert.equal(requests, before, "the stable paint requested more work");
    return frame;
  }
  async function interrupt(change) {
    const answer = f.confirm();
    await tick();
    change?.();
    const hidden = await settle();
    assert.deepEqual(hidden.boxes, {});
    assert.match(hidden.screen.join("\n"), /Allow fixture\?/);
    f.input("\x1b");
    assert.equal(await answer, false);
    await tick();
  }
  return { ...f, open, components, monitors, usage, settle, interrupt, copies };
}

function stacked({ boxes }, order, terminal) {
  assert.deepEqual(Object.keys(boxes), order);
  let bottom = terminal.rows - 1;
  for (const name of order) {
    const box = boxes[name];
    assert.equal(box.width, boxes.Cost.width, `${name} shares the column width`);
    assert.equal(box.row + box.height, bottom, `no gap below ${name}`);
    bottom = box.row;
  }
  return boxes.Cost.width;
}

async function checkStatsColumn(t, borderLabels, order) {
  const f = column(t, borderLabels);
  const focusStats = attachStats(t, f);
  order.forEach(f.open);
  const initial = await f.settle();
  const width = stacked(initial, order, f.terminal);
  assert(width > 96 && width < wide.columns, "Stats shares the wider Cost table");
  assert.notEqual(f.focus(), f.components.get("Stats"), "the health click pins passively");
  assert.match(initial.screen.join("\n"), /Last main request/u);

  async function focusedFrame(owner) {
    const frame = await f.settle();
    assert.equal(stacked(frame, order, f.terminal), Math.min(width, f.terminal.columns));
    assert.equal(f.focus(), f.components.get(owner));
    return frame;
  }
  await focusStats();
  for (const columns of [61, 62]) {
    f.terminal.columns = columns;
    await focusedFrame("Stats");
  }
  f.input("2"); // Switch to Models before handing the keyboard to Context.
  f.monitors.inspectContext(true);
  f.terminal.columns = 36;
  const narrow = await focusedFrame("Context");
  const top = order.at(-1);
  f.terminal.rows -= narrow.boxes[top].row + 1;
  const short = await focusedFrame("Context");
  assert(short.boxes[top].height < narrow.boxes[top].height);
  Object.assign(f.terminal, wide);
  const restored = await focusedFrame("Context");
  assert.deepEqual(restored.boxes, initial.boxes);
  assert.match(restored.screen.join("\n"), /Model +Req/u);
}

async function narrowDock(t, name) {
  const f = column(t, true);
  if (name === "Cost") f.usage.splice(1);
  else {
    attachStats(t, f);
    Object.assign(f.terminal, { columns: 57, rows: 22 });
    const { root } = createChatViewport({
      document: new Container(),
      pendingMessages: new Container(),
      status: new Container(),
      editor: f.mode.editorContainer,
      footer: { render: () => ["location", "model"], invalidate() {} },
    });
    f.tui.setLayoutRoot(root);
  }
  f.open(name);
  const { boxes } = await f.settle();
  const before = boxes[name];
  assert(before.width < Math.min(84, f.terminal.columns), "Delegation must widen the column");
  if (name === "Stats") assert(before.row < 3, "no room for Delegation before Stats shrinks");
  assert.ok(f.focus() === f.mode.editor);
  return { f, before };
}

for (const name of ["Cost", "Stats"]) {
  for (const trigger of ["Alt+S", "command"]) {
    test(`Delegation takes the first key when ${trigger} widens ${name}`, async (t) => {
      const { f, before } = await narrowDock(t, name);
      if (trigger === "Alt+S") f.toggleDelegation();
      else assert.equal(f.panels.requestDelegation("command"), undefined);
      assert.equal(f.overlays.length, 2);
      const [lower, delegation] = f.overlays;
      assert.ok(f.focus() === delegation.component, "Delegation takes focus before the next paint");
      f.input("\x1b[C");
      const screen = f.paint().join("\n");
      const after = lower.handle.getBounds();
      assert(after?.width > before.width);
      assert.equal(delegation.handle.getBounds()?.width, after.width);
      if (name === "Stats") assert(after.height < before.height);
      else assert.equal(after.height, before.height);
      assert.match(screen, /● Supervisor/u);
      assert.doesNotMatch(screen, /Delegation: .*retry/u);
      assert.deepEqual(f.notices, []);
      assert.deepEqual(f.editorInputs, []);
      f.input("\x1b");
      assert.ok(f.focus() === f.mode.editor);
    });
  }
}

test("a nested Delegation command during column reflow shares the opening pin", async (t) => {
  const { f } = await narrowDock(t, "Cost");
  const paint = f.tui.renderNow.bind(f.tui);
  let nested = false;
  t.mock.method(f.tui, "renderNow", () => {
    if (!nested && f.tui.overlayStack.length === 2) {
      nested = true;
      assert.equal(f.panels.requestDelegation("command"), undefined);
    }
    paint();
  });
  assert.equal(f.panels.requestDelegation("command"), undefined);
  assert(nested);
  assert.equal(f.overlays.length, 2);
  assert.ok(f.focus() === f.overlays[1].component);
});

for (const interruption of ["popup", "paint error", "focus error", "shutdown"]) {
  test(`a ${interruption} while widening Cost interrupts the Delegation open`, async (t) => {
    const { f, before } = await narrowDock(t, "Cost");
    const paint = f.tui.renderNow.bind(f.tui);
    let popup;
    t.mock.method(f.tui, "renderNow", () => {
      if (f.tui.overlayStack.length === 2) {
        if (interruption === "focus error") {
          paint();
          t.mock.method(
            f.tui,
            "getFocusedComponent",
            () => {
              throw new Error("fixture focus");
            },
            { times: 1 },
          );
          return;
        }
        if (interruption === "shutdown") f.panels.dispose();
        if (interruption !== "popup") throw new Error("fixture paint");
        popup = f.tui.showOverlay({ invalidate() {}, render: () => ["New popup"] });
      }
      paint();
    });
    f.toggleDelegation();
    if (interruption === "popup") {
      assert.ok(popup?.isFocused());
      popup.hide();
    }
    if (interruption === "shutdown") assert.deepEqual(f.notices, []);
    else {
      assert.equal(f.notices.length, 1);
      assert.match(
        f.notices[0],
        interruption === "popup" ? /keyboard.*try again/iu : /Could not refresh.*Delegation/iu,
      );
      assert.doesNotMatch(f.notices[0], /fixture (paint|focus)/u);
    }
    assert.equal(f.tui.overlayStack.length, 1);
    assert.ok(f.tui.overlayStack[0].component === f.components.get("Cost"));
    assert.ok(f.focus() === f.mode.editor);
    assert.deepEqual((await f.settle()).boxes, { Cost: before });
  });
}

for (const borderLabels of [true, false]) {
  const appearance = borderLabels ? "Inlaid" : "Inset";
  for (const first of names) {
    const rest = names.filter((name) => name !== first);
    for (const order of [
      [first, ...rest],
      [first, ...rest.toReversed()],
    ]) {
      test(`${appearance}: ${order.join(" → ")} settles across width and row changes`, async (t) => {
        const f = column(t, borderLabels);
        order.forEach(f.open);
        const initial = await f.settle();
        const width = stacked(initial, order, f.terminal);
        assert(width > 96 && width < wide.columns, "the final Cost model sets the width");
        const text = initial.screen.join("\n");
        for (const prefix of ["first-", "last-", "guide-", "local/"])
          assert(text.includes(prefix + label), `missing ${prefix}${label}`);

        // Focus Context regardless of opening order. Cost must keep its width
        // even when its widest model is no longer visible.
        f.monitors.inspectContext(true);
        f.terminal.rows -= initial.boxes.Cost.row + (first === "Cost" ? 0 : 2);
        const short = await f.settle();
        assert.equal(short.boxes.Cost.width, width);
        const table = short.screen.join("\n");
        assert.match(table, first === "Cost" ? /\+1 more/ : /\+3 more/);
        assert.doesNotMatch(table, /last-/);
        assert.match(table, /Total .*\$3\.500/);
        f.terminal.rows = wide.rows;
        for (const columns of [61, 62, 36]) {
          f.terminal.columns = columns;
          const frame = await f.settle();
          assert.equal(stacked(frame, order, f.terminal), columns);
          const split = frame.screen.some((line) => /Presets +│ Slots/.test(line));
          assert.equal(split, columns >= 62, "Delegation splits at 58 body cells");
        }
        f.terminal.columns = wide.columns;
        const widest = f.usage.pop();
        assert.equal(stacked(await f.settle(), order, f.terminal), 96, "Context is now widest");
        f.usage.push(widest);
        assert.equal(stacked(await f.settle(), order, f.terminal), width);
      });

      for (let i = 0; i <= order.length; i++) {
        const four = order.toSpliced(i, 0, "Stats");
        test(`${appearance}: ${four.join(" → ")} keeps focus across resizes`, (t) =>
          checkStatsColumn(t, borderLabels, four));
      }
    }
  }

  for (const [owner, key, expected] of [
    ["Delegation", "\x1b[C", /● Supervisor/],
    ["Context", "n", /│ Notes +│/],
  ]) {
    test(`${appearance}: the whole column returns without refocusing ${owner}`, async (t) => {
      const f = column(t, borderLabels);
      names.forEach(f.open);
      await f.settle();
      if (owner === "Context") f.monitors.inspectContext(true);
      else f.click(f.at("Delegation"));
      const before = await f.settle();
      stacked(before, names, f.terminal);
      assert.equal(f.focus(), f.components.get(owner));

      await f.interrupt();
      const after = await f.settle(before.boxes);
      assert.deepEqual(after.boxes, before.boxes);
      assert(f.focus() === f.mode.editor, "Dismissing the dialog must leave the editor focused");
      f.input(key);
      assert.deepEqual(f.editorInputs, [key]);
      assert.doesNotMatch(f.paint().join("\n"), expected);

      if (owner === "Context") f.monitors.inspectContext(true);
      else assert.equal(f.panels.requestDelegation("command"), undefined);
      assert.equal(f.focus(), f.components.get(owner));
      f.input(key);
      const { screen, boxes } = await f.settle();
      assert.match(screen.join("\n"), expected);

      // Drag through the right frame of the other, passive Cost panel.
      const [x, y] = f.at(`first-${label}`);
      const { col, width } = boxes.Cost;
      const edge = [col + width - 1, y];
      f.mouse([x, y], "M");
      f.mouse(edge, "M", 32);
      f.mouse(edge, "m");
      assert.equal(await f.tui.copyActiveSelectionToClipboard(), true);
      const costRow = sliceByColumn(screen[y], col + 2, width - 4).trimEnd();
      assert.deepEqual(f.copies, [costRow]);
      assert.equal(f.focus(), f.components.get(owner));
      f.click(f.at("○ Manual"));
      assert.match((await f.settle()).screen.join("\n"), /● Manual/);
    });
  }
}

for (const when of ["first paint", "stable paint"]) {
  test(`a hidden Context cannot claim a key after the ${when} following a dialog resize`, async (t) => {
    const f = column(t, true);
    const editor = f.focus();
    f.terminal.columns = 61;
    const visible = ["Delegation", "Cost"];
    [...visible, "Context"].forEach(f.open);
    await f.settle();
    f.monitors.inspectContext(true);
    await f.settle();
    assert.equal(f.focus(), f.components.get("Context"));
    await f.interrupt(() => Object.assign(f.terminal, { columns: wide.columns, rows: 24 }));
    if (when === "first paint") {
      f.paint();
      await tick();
    } else stacked(await f.settle(), visible, f.terminal);
    assert.equal(f.focus(), editor);
    f.input("\x1b");
    assert.deepEqual(f.editorInputs, ["\x1b"]);
    assert.equal(f.tui.overlayStack.length, 3);
    stacked(await f.settle(), visible, f.terminal);
  });
}

for (const change of ["appearance", "content"]) {
  test(`a temporary gap after a dialog ${change} change does not restore a displaced dock`, async (t) => {
    const f = column(t, change === "content");
    const editor = f.focus();
    if (change === "content") f.terminal.rows = 25;
    names.forEach(f.open);
    await f.settle();
    f.click(f.at("Delegation"));
    await f.settle();
    assert.equal(f.focus(), f.components.get("Delegation"));
    await f.interrupt(() => {
      if (change === "content") f.usage.splice(1, 1);
      else {
        applyPanelAppearance({ borderLabels: true });
        f.terminal.rows = 26;
      }
    });
    stacked(await f.settle(), ["Cost", "Context"], f.terminal);
    assert.equal(f.focus(), editor);
    f.input("\x1b");
    assert.deepEqual(f.editorInputs, ["\x1b"]);
  });
}

test("a resize and a shorter Cost table during a dialog release stale reservations", async (t) => {
  const f = column(t, true);
  names.forEach(f.open);
  await f.settle();
  f.monitors.inspectContext(true);
  const before = await f.settle();
  await f.interrupt(() => {
    // The upper panels would not fit above the old Cost table in this viewport.
    f.terminal.rows -= before.boxes.Delegation.row + 6;
    f.terminal.columns = 62;
    f.usage.splice(1);
  });
  const after = await f.settle();
  assert.equal(stacked(after, names, f.terminal), 62);
  assert(after.boxes.Cost.height < before.boxes.Cost.height);
  assert(f.focus() === f.mode.editor, "Regaining room must not restore Context's keyboard");
  f.input("n");
  assert.deepEqual(f.editorInputs, ["n"]);
});

for (const name of names) {
  test(`${name} retries a failed Pi mount without displacing either sibling`, async (t) => {
    const f = column(t, true);
    const siblings = names.filter((other) => other !== name);
    siblings.forEach(f.open);
    const before = await f.settle();
    const focus = f.focus();
    const failure = new Error("terminal failed after overlay insertion");
    t.mock.method(
      f.terminal,
      "hideCursor",
      () => {
        assert.equal(f.tui.overlayStack.length, 3);
        throw failure;
      },
      { times: 1 },
    );
    assert.throws(
      () => f.open(name),
      (error) => error === failure,
    );
    assert.equal(f.tui.overlayStack.length, 2);
    assert.deepEqual(await f.settle(), before);
    assert.equal(f.focus(), focus);
    f.open(name);
    assert.equal(f.tui.overlayStack.length, 3);
    const order = [...siblings, name];
    stacked(await f.settle(), order, f.terminal);
    applyPanelAppearance({ borderLabels: false });
    stacked(await f.settle(), order, f.terminal);
  });
}
