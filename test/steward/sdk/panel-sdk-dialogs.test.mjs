import assert from "node:assert/strict";
import fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { CustomEditor } from "@earendil-works/pi-coding-agent";
import {
  Container,
  Editor,
  KeybindingsManager,
  StdinBuffer,
  TUI_KEYBINDINGS,
  encodeITerm2,
  encodeKitty,
  getKeybindings,
  setKeybindings,
  sliceByColumn,
  stripTerminalSequences,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { closeApproval, showApproval } from "../../support/approval-ui.mjs";
import { plainTheme, runningDetailView } from "../../support/detail-fixture.mjs";
import { panelHost as fixture } from "../../support/panel-host.mjs";

const jiti = createJiti(import.meta.url, { fsCache: false });

test("the Delegation panel docks at the bottom right, in sections, over the mode's guideline", (t) => {
  const f = fixture(t);
  assert.equal(f.panels.openDelegation(f.ctx), true);
  const screen = f.paint();
  const top = screen.findIndex((line) => line.includes("╭─ Delegation "));
  const bottom = screen.findIndex((line) => /╰─ ←→ mode · edit · off · Esc close ─+╯/.test(line));
  assert(top >= 0 && bottom > top, "one framed panel");
  assert.equal(screen[bottom + 1], "> editor", "it sits right above the editor");
  for (const line of screen.slice(top, bottom + 1)) {
    assert.equal(line.length, 100, "flush with the right edge");
    assert.match(line, /^transcript {6}\S/, "the conversation stays in view on its left");
  }
  const body = screen.slice(top + 1, bottom).map((line) => line.slice(16));
  assert.match(body[0], /^│ ○ Off ╌+ ○ Manual ─+ ● Lead ─+ ○ Supervisor │$/);
  assert.match(body[2], /^│ ▎ Lead the work: /);
  assert.match(
    body.find((line) => line.startsWith("├")),
    /^├─+┤$/,
    "a divider joins the frame",
  );
  f.input("\x1b[C"); // the dock took the keyboard when it opened
  const after = f.paint();
  assert.match(after[top + 1], /│ ○ Off ╌+ ○ Manual ─+ ○ Lead ─+ ● Supervisor │$/);
  assert.match(after[top + 3], /│ ▎ Supervise the work: /);
  assert.equal(after.indexOf(screen[top]), top, "the dock keeps its height across modes");
  // Pi runs Alt+S from its editor only; the focused dock closes on it itself.
  f.input("\x1bs");
  assert.equal(f.shows("╭─ Delegation "), false);
  assert.equal(f.panels.openDelegation(f.ctx), true, "and it opens again");
});

async function chatPanel(t) {
  const { createChatViewport } = await import(
    new URL(
      "modes/interactive/chat-viewport.js",
      import.meta.resolve("@earendil-works/pi-coding-agent"),
    ).href
  );
  const f = fixture(t, { manualPaint: true });
  f.terminal.rows = 10;
  const { root } = createChatViewport({
    document: new Container(),
    pendingMessages: new Container(),
    status: new Container(),
    editor: f.mode.editorContainer,
    footer: new Container(),
  });
  f.tui.setLayoutRoot(root);
  return f;
}

const command = (f) => assert.equal(f.panels.requestDelegation("command"), undefined);

for (const trigger of ["command", "Alt+S"]) {
  test(`Delegation takes focus after Pi clears the completion menu (${trigger})`, async (t) => {
    const f = await chatPanel(t);
    f.mode.editor.render = () => Array(8).fill("completion");
    assert(f.shows("completion"));
    f.mode.editor.render = () => [""];
    if (trigger === "command") command(f);
    else f.toggleDelegation();
    assert.ok(f.focus() === f.overlays[0].component);
    f.input("\x1b[C"); // The first key may precede Pi's next scheduled paint.
    assert(f.shows("● Supervisor"));
    assert.deepEqual(f.notices, []);
  });
}

test("paste then Alt+S leaves the first key in the editor until an explicit retry", async (t) => {
  const f = await chatPanel(t);
  f.paint();
  // Pi dispatches the whole input batch before the scheduled repaint.
  t.mock.method(performance, "now", () => 100);
  f.mode.editor.render = () => Array(8).fill("draft");
  f.toggleDelegation();
  f.input("z");
  assert.deepEqual(f.editorInputs, ["z"]);
  const pinned = f.paint();
  assert.equal(f.tui.renderedOverlayLayouts.length, 0);
  assert.match(pinned[0], /Delegation: retry for focus/u);
  assert.match(f.notices.pop(), /Delegation.*pinned.*keyboard/u);
  command(f);
  assert.match(f.notices.pop(), /Delegation.*pinned.*keyboard/u);
  assert.equal(f.paint().filter((line) => line.includes("Delegation:")).length, 1);
  f.terminal.rows = 25;
  assert(f.shows("╭─ Delegation"));
  await tick();
  assert.ok(f.focus() === f.mode.editor, "a reveal alone cannot take the keyboard");
  command(f);
  assert.equal(f.overlays.length, 1);
  assert.ok(f.focus() === f.overlays[0].component);
  assert.deepEqual(f.notices, []);
});

for (const [placement, trigger] of [
  ["root", "open"],
  ["root", "retry"],
  ["nested", "open"],
  ["nested", "retry"],
  ["nested", "Alt+S"],
]) {
  test(`a capturing popup's ${placement} Editor keeps its key on Delegation ${trigger}`, async (t) => {
    const f = fixture(t, { manualPaint: true, lag: 4 });
    f.paint();
    const pinned = trigger === "retry";
    if (pinned) {
      f.terminal.rows = 3;
      f.paint();
      f.toggleDelegation();
      f.terminal.rows = 24;
      assert(f.shows("● Lead"));
      assert.ok(f.focus() === f.mode.editor);
    }
    const editor = new Editor(f.tui, { borderColor: (text) => text, selectList: {} });
    editor.setText("typing ");
    let close;
    const dialog = f.ctx.ui.custom(
      (_tui, _theme, _keys, done) => {
        close = done;
        if (placement === "root") return editor;
        const container = new Container();
        container.addChild(editor);
        return container;
      },
      {
        overlay: true,
        overlayOptions: { width: 50 },
        onHandle() {
          if (placement === "nested") f.tui.setFocus(editor);
        },
      },
    );
    await Promise.resolve(); // Native focus already moved, before ui_prompt_start.
    try {
      assert.ok(f.focus() === editor);
      let refusal;
      if (trigger === "Alt+S") {
        f.toggleDelegation();
        refusal = f.notices.at(-1);
      } else refusal = f.panels.requestDelegation("command")?.message;
      f.input("o");
      assert.equal(editor.getText(), "typing o");
      assert.ok(f.focus() === editor);
      assert(f.shows("typing o"));
      assert.match(refusal, /keyboard/u);
    } finally {
      close();
      await dialog;
    }
    await tick();
    assert.equal(f.tui.overlayStack.length, Number(pinned));
    if (pinned) assert(f.shows("● Lead"));
  });
}

test("clicking Delegation cannot turn it on or steal a nested popup's next key", (t) => {
  const f = fixture(t, { manualPaint: true });
  f.paint();
  f.toggleDelegation();
  f.input("o");
  assert(f.shows("● Off"));
  const field = new Editor(f.tui, { borderColor: (text) => text, selectList: {} });
  const container = new Container();
  container.addChild(field);
  const popup = f.tui.showOverlay(container, { anchor: "top-left", width: 20 });
  t.after(() => popup.hide());
  f.tui.setFocus(field);
  f.click(f.at("○ Lead"));
  assert(f.shows("● Off"));
  f.click(f.at("╭─ Delegation"));
  f.input("o");
  assert.equal(field.getText(), "o");
  assert(f.shows("● Off"));
});

test("the shortcut refuses a failing keyboard probe without disclosing the error", async (t) => {
  const f = await chatPanel(t);
  f.paint();
  t.mock.method(
    f.tui,
    "getFocusedComponent",
    () => {
      throw new Error("PRIVATE-FOCUS");
    },
    { times: 1 },
  );
  f.toggleDelegation();
  assert.deepEqual(f.notices, ["Could not refresh the Delegation panel. Try again."]);
  assert.equal(f.tui.hasOverlayEntries, false);
});

test("a late rejection from a synchronous custom paint never replays focus", async (t) => {
  const f = await chatPanel(t);
  f.paint();
  const original = f.tui.renderNow.bind(f.tui);
  const late = Promise.withResolvers();
  t.mock.method(
    f.tui,
    "renderNow",
    () => {
      original();
      return late.promise;
    },
    { times: 1 },
  );
  f.toggleDelegation();
  assert.ok(f.focus() === f.overlays[0].component);
  f.input("\x1b");
  late.reject(new Error("late repaint failure"));
  await tick();
  assert.ok(f.focus() === f.mode.editor);
  assert.equal(f.tui.hasOverlayEntries, false);
});

test("Alt+S explains when a popup takes the keyboard during repaint", async (t) => {
  const f = await chatPanel(t);
  f.paint();
  let popup;
  t.mock.method(
    f.tui,
    "renderNow",
    () => {
      popup = f.tui.showOverlay({ invalidate() {}, render: () => ["New popup"] });
    },
    { times: 1 },
  );
  f.toggleDelegation();
  assert.ok(popup?.isFocused());
  assert.equal(f.notices.length, 1);
  assert.match(f.notices[0], /keyboard.*try again/iu);
  popup.hide();
  assert.equal(f.tui.hasOverlayEntries, false);
});

test("a failed command repaint leaves the Delegation summary available", async (t) => {
  const f = await chatPanel(t);
  f.paint();
  t.mock.method(f.tui, "renderNow", () => {
    throw new Error("failed repaint");
  });
  assert.match(
    f.panels.requestDelegation("command")?.message,
    /Could not refresh the Delegation panel/u,
  );
  assert.equal(f.overlays.length, 0);
  assert.deepEqual(f.notices, []);
});

test("a failed repaint after shutdown cannot report through the old command", async (t) => {
  const f = await chatPanel(t);
  f.paint();
  t.mock.method(f.tui, "renderNow", () => {
    f.panels.dispose();
    throw new Error("failed repaint");
  });
  command(f);
  assert.equal(f.overlays.length, 0);
  assert.deepEqual(f.notices, []);
});

test("a nested Delegation command handles the original open without mounting twice", async (t) => {
  const f = await chatPanel(t);
  f.paint();
  let nested;
  t.mock.method(
    f.tui,
    "renderNow",
    () => {
      nested = { count: f.overlays.length, refusal: f.panels.requestDelegation("command") };
    },
    { times: 1 },
  );
  command(f);
  assert.deepEqual(nested, { count: 0, refusal: undefined });
  assert.equal(f.overlays.length, 1);
  assert.ok(f.focus() === f.overlays[0].component);
});

test("a foreground approval during the command repaint blocks Delegation", async (t) => {
  const f = await chatPanel(t);
  f.paint();
  t.mock.method(f.tui, "renderNow", () => showApproval(f.bus, "hold"));
  assert.equal(f.panels.requestDelegation("command")?.message, "Answer the open dialog first.");
  assert.equal(f.overlays.length, 0);
  closeApproval(f.bus, "hold");
});

test("the docked Delegation panel takes Pi's mouse drags and clicks", (t) => {
  const f = fixture(t);
  assert.equal(f.panels.openDelegation(f.ctx), true);
  const { at, mouse, click } = f;
  // Press on Supervisor, drag out of the panel past Off, back to Manual, then release.
  mouse(at("○ Supervisor"), "M");
  assert(f.shows("◉ Supervisor"), "the press previews Supervisor");
  assert(f.shows("Supervise the work: "));
  const [x, y] = at("○ Manual");
  mouse([2, y + 3], "M", 32);
  assert(f.shows("◉ Off"), "the drag follows the nearest stop");
  assert(f.shows("The parent model gets no agent_* tools"), "and previews what it means");
  mouse([x, y + 3], "M", 32);
  assert(f.shows("◉ Manual"));
  assert(f.shows("Start or assign Agent work"), "a mode previews its guideline");
  mouse([x, y + 3], "m");
  assert(f.shows("● Manual ─"), "the release chooses it");
  assert.equal(f.tui.hasActiveSelection(), false, "the drag selected no text");

  click(at("off · Esc"));
  assert(f.shows("● Off ╌"), "the off hint turns delegation off");
  assert(f.shows("The parent model gets no agent_* tools"));
  click(at("○ Lead"));
  assert(f.shows("● Lead ─"), "a mode turns it on again");
});

test("crossing the stacked/split threshold or losing capture cancels a Delegation drag", (t) => {
  const f = fixture(t);
  f.terminal.columns = 61; // 57 body cells: one below the split threshold.
  assert(f.panels.openDelegation(f.ctx));
  const split = () => f.paint().some((line) => /Presets +│ Slots · team/.test(line));
  assert(!split());
  const off = f.at("○ Off");
  f.mouse(off, "M");
  assert(f.shows("◉ Off"));
  f.terminal.columns++;
  assert(split());
  f.mouse(off, "m");
  assert(f.shows("● Lead"));
  const next = f.at("○ Off");
  f.mouse(next, "M");
  f.input("\x1b[O");
  f.input("\x1b[I");
  f.mouse(next, "m");
  assert(f.shows("● Lead"));
  f.click(next);
  assert(f.shows("● Off"));
});

for (const exit of ["Esc", "Alt+S", "✕", "Esc close"])
  test(`Delegation can close with ${exit} even if an approval never ends`, (t) => {
    const f = fixture(t, { manualPaint: true });
    assert(f.panels.openDelegation(f.ctx));
    const off = f.at("○ Off");
    showApproval(f.bus, "missing-end");
    f.input("o");
    f.click(off);
    assert(f.shows("● Lead"));
    if (exit === "Esc") f.input("\x1b");
    else if (exit === "Alt+S") f.input("\x1bs");
    else f.click(f.at(exit));
    assert(!f.shows("Delegation ·"));
    assert.equal(f.focus(), f.mode.editor);
    assert(!f.panels.openDelegation(f.ctx), "dismissing the panel does not end the approval");
  });

test("the Alt+S callback can close during a reported hold but not through a popup", (t) => {
  const f = fixture(t);
  f.toggleDelegation();
  showApproval(f.bus, "pending");
  const popup = f.tui.showOverlay({ render: () => ["Question"], invalidate() {} });
  f.toggleDelegation();
  assert(popup.isFocused());
  popup.hide();
  assert(f.shows("Delegation ·"));
  f.toggleDelegation();
  assert(!f.shows("Delegation ·"));
  assert(!f.panels.openDelegation(f.ctx));
});

test("a noncapturing Pi prompt can outlive the Delegation dock it interrupted", async (t) => {
  const f = fixture(t, { manualPaint: true });
  assert(f.panels.openDelegation(f.ctx));
  const cross = f.at("✕");
  let finish;
  const prompt = f.ctx.ui.custom(
    (_tui, _theme, _keys, done) => {
      finish = done;
      return { render: () => ["Other prompt"], invalidate() {} };
    },
    { overlay: true, overlayOptions: { nonCapturing: true, anchor: "top-left", width: 20 } },
  );
  await tick();
  f.click(cross); // No paint since the interruption.
  assert(!f.shows("Delegation ·"));
  assert(f.shows("Other prompt"));
  assert(!f.panels.openDelegation(f.ctx));
  finish();
  await prompt;
  await tick();
  assert(f.panels.openDelegation(f.ctx));
});

for (const release of ["before notification", "after dismissal"])
  test(`another dialog interrupts a blocked dock's close press even ${release}`, async (t) => {
    const f = fixture(t, { manualPaint: true, lag: 10 });
    assert(f.panels.openDelegation(f.ctx));
    f.paint();
    f.tui.setFocus(f.mode.editor);
    showApproval(f.bus, "pending");
    const cross = f.at("✕");
    f.mouse(cross, "M");
    let finish;
    const prompt = f.ctx.ui.custom(
      (_tui, _theme, _keys, done) => {
        finish = done;
        return { render: () => ["Ask"], invalidate() {} };
      },
      { overlay: true, overlayOptions: { anchor: "top-left", width: 5 } },
    );
    await Promise.resolve(); // Pi mounts the overlay before other extensions finish.
    assert.notEqual(f.focus(), f.mode.editor);
    if (release === "before notification") f.mouse(cross, "m");
    await tick();
    finish();
    await prompt;
    await tick();
    if (release === "after dismissal") f.mouse(cross, "m");
    assert(f.shows("Delegation ·"));
    f.click(cross);
    assert(!f.shows("Delegation ·"), "a fresh close still works");
  });

for (const count of [128, 129])
  test(`Delegation still closes after ${count} simultaneous approvals`, (t) => {
    const f = fixture(t, { manualPaint: true });
    assert(f.panels.openDelegation(f.ctx));
    f.paint();
    for (let i = 0; i < count; i++) showApproval(f.bus, `request-${i}`);
    for (let i = 0; i < count; i++) closeApproval(f.bus, `request-${i}`);
    const saturated = count > 128;
    assert(f.shows(saturated ? "╰─ Esc close ─" : "edit · off · Esc close"));
    f.input("\x1b");
    assert(!f.shows("Delegation ·"));
    assert.equal(f.panels.openDelegation(f.ctx), !saturated);
  });

test("an approval span clears a visible Delegation preview without waiting for input", (t) => {
  const f = fixture(t);
  assert(f.panels.openDelegation(f.ctx));
  const off = f.at("○ Off");
  f.mouse(off, "M");
  assert(f.shows("◉ Off"));
  const render = t.mock.method(f.tui, "requestRender");
  showApproval(f.bus, "preview");
  assert.equal(render.mock.callCount(), 1);
  assert(f.shows("○ Off"));
  closeApproval(f.bus, "preview");
  f.mouse(off, "m");
  assert(f.shows("● Lead"));
});

test("an approval span interrupts held Delegation controls even without a Pi focus change", (t) => {
  const f = fixture(t);
  assert(f.panels.openDelegation(f.ctx));
  const off = f.at("off · Esc");
  // Pi can paint at any point of the span: a new paint does not renew the press.
  for (const paints of [[], ["open"], ["closed"], ["open", "closed"]]) {
    f.mouse(off, "M");
    showApproval(f.bus, "interruption");
    if (paints.includes("open")) f.paint();
    closeApproval(f.bus, "interruption");
    if (paints.includes("closed")) f.paint();
    f.mouse(off, "m");
    assert(f.shows("● Lead"), `painted while ${paints}`);
  }
  showApproval(f.bus, "still-open");
  f.input("o");
  assert(f.shows("● Lead"));
  f.click(off);
  assert(f.shows("● Lead"), "a hint is as quiet as its key while an approval is open");
  closeApproval(f.bus, "still-open");
  f.click(f.at("off · Esc"));
  assert(f.shows("● Off"));
});

test("a hint pressed during approval cannot turn delegation on after approval", (t) => {
  const f = fixture(t, { manualPaint: true });
  assert(f.panels.openDelegation(f.ctx));
  f.paint();
  f.input("o");
  assert(f.shows("● Off"));
  const on = f.at("on · Esc");
  for (const paints of [[], ["open"], ["closed"], ["open", "closed"]]) {
    showApproval(f.bus, "first");
    showApproval(f.bus, "held");
    closeApproval(f.bus, "first");
    if (paints.includes("open")) f.paint();
    f.mouse(on, "M");
    closeApproval(f.bus, "held");
    if (paints.includes("closed")) f.paint();
    f.mouse(on, "m");
    assert(f.shows("● Off"), `painted while ${paints}`);
  }
  const close = f.at("Esc close");
  f.mouse(close, "M");
  showApproval(f.bus, "interrupted");
  closeApproval(f.bus, "interrupted");
  f.mouse(close, "m");
  f.click(f.at("on · Esc"));
  assert(f.shows("● Lead"), "a new gesture works after the last approval");
});

test("a Pi dialog takes the Delegation panel's place, and the panel returns when it is answered", async (t) => {
  const f = fixture(t);
  assert.equal(f.panels.openDelegation(f.ctx), true);
  assert(f.shows("mode · edit"));
  const answer = f.confirm();
  await tick();
  assert.equal(f.shows("mode · edit"), false, "the panel and its key hints are out of the way");
  assert(f.shows("Allow fixture?"), "the dialog is on screen");
  f.input("\x1b");
  assert.equal(await answer, false);
  await tick();
  assert(f.shows("● Lead"), "the pin comes back without the keyboard");
  f.input("o");
  assert.deepEqual(f.editorInputs, ["o"]);
  assert(!f.shows("mode · edit"));
  command(f);
  assert(f.shows("mode · edit"));
  f.input("\x1b");
  assert(!f.shows("Delegation ·"));
});

test("a Pi dialog takes the Delegation panel's place at once, even while Pi has not reported it", async (t) => {
  // An earlier extension's handler holds back Pi's report of the dialog.
  const f = fixture(t, { lag: 10_000 });
  assert.equal(f.panels.openDelegation(f.ctx), true);
  const off = f.at("off · Esc");
  assert(f.shows("● Lead ─"));
  let answered = false;
  const answer = f.confirm();
  answer.then(() => (answered = true));
  // Pi gave the dialog the keyboard but has not painted it: the screen still
  // shows the panel. A click on it does nothing, and its Enter is dropped
  // rather than answering the dialog.
  f.click(off);
  f.input("\r");
  await tick();
  assert.equal(answered, false, "the unseen dialog was not answered");
  // The next frame shows the dialog, with the panel out of its way.
  assert.equal(f.shows("mode · edit"), false);
  assert(f.shows("Allow fixture?"));
  f.input("\x1b");
  assert.equal(await answer, false);
  await tick();
  assert.equal(f.panels.openDelegation(f.ctx), true);
  assert(f.shows("● Lead ─"), "the click did not turn delegation off");
});

test("an approval dialog that opened before Steward bound its session still holds both panels", async (t) => {
  const f = fixture(t, { earlyApprovals: ["early"] });
  assert.equal(f.panels.openDelegation(f.ctx), false);
  assert.match(f.notices.at(-1), /Answer the open dialog first/);
  f.notices.length = 0;
  f.openAgentsPanel();
  await tick();
  assert.equal(f.agentsPanelOpen(), false, "the Agents panel waits for the dialog");
  assert.deepEqual(f.notices, ["Answer the open dialog first."]);
  closeApproval(f.bus, "early");
  await tick();
  assert.equal(f.panels.openDelegation(f.ctx), true);
});

for (const overflow of [false, true])
  test(`Steward binds after 128 open approvals and ${overflow ? "one more" : "a duplicate"}`, (t) => {
    const ids = Array.from({ length: 128 }, (_, i) => `early-${i}`);
    const f = fixture(t, { earlyApprovals: [...ids, overflow ? "extra" : ids[0]] });
    for (const id of ids) closeApproval(f.bus, id);
    assert.equal(f.panels.openDelegation(f.ctx), !overflow);
    if (overflow) {
      closeApproval(f.bus, "extra");
      assert.equal(f.panels.openDelegation(f.ctx), false, "a lost ID cannot be matched safely");
      assert.match(f.notices.at(-1), /too many.*approval/i);
    }
  });

test("Agents panel callbacks cannot open over a focused Pi confirm before its prompt report", async (t) => {
  const f = fixture(t, { lag: 10_000 });
  const answer = f.confirm();
  const dialog = f.focus();
  assert.notEqual(dialog, f.mode.editor, "Pi has already focused the confirm");
  const screen = f.paint();
  assert(screen.some((line) => line.includes("Allow fixture?")));
  const dialogStaysInFront = () => {
    assert.equal(f.tui.hasOverlayEntries, false, "no Agents panel overlay was mounted");
    assert.equal(f.focus(), dialog, "the confirm keeps the keyboard");
    assert.deepEqual(f.paint(), screen, "the foreground does not change");
  };

  // Call the entry points directly: the editor does not dispatch shortcuts
  // while a confirm holds focus. No await lets ui_prompt_start reach Steward.
  f.clickRow();
  dialogStaysInFront();
  const shortcut = f.openAgentsPanel();
  dialogStaysInFront();
  f.input("\x1b");
  assert.equal(await answer, false, "Esc still answers the confirm");
  await shortcut;
});

for (const open of [false, true]) {
  const state = open ? "open" : "closed";
  test(`a popup's child blocks Agents callbacks with the panel ${state}`, async (t) => {
    const f = fixture(t, { peer: true });
    const pane = open && f.openAgentsPanel();
    if (open) {
      assert(f.shows("fixture-agent"));
      f.input("m");
      f.input("unsent draft");
      assert(f.shows("unsent draft"));
    }
    const cross = open && f.at("✕");
    const keys = [];
    const field = {
      render: () => ["Popup"],
      invalidate() {},
      handleInput: (data) => keys.push(data),
    };
    const container = new Container();
    container.addChild(field);
    const popup = f.tui.showOverlay(container, { anchor: "top-left", width: 10 });
    f.tui.setFocus(field);
    const shortcut = f.openAgentsPanel();
    f.clickRow("fixture-peer");
    if (open) f.click(cross);
    f.input("x");
    assert.deepEqual(keys, ["x"]);
    assert.equal(f.tui.overlayStack.length, open ? 2 : 1);
    assert(!f.shows("unsent draft"));
    await tick();
    assert.equal(f.tui.overlayStack.length, 1);
    assert.equal(f.focus(), field);
    popup.focus();
    popup.hide();
    assert.equal(f.focus(), f.mode.editor);
    if (open) {
      await pane;
      const resumed = f.openAgentsPanel();
      assert(f.shows("fixture-agent (worker/d3)"));
      assert(f.shows("unsent draft"));
      assert.deepEqual(f.sent, []);
      f.input("\x1b");
      f.input("\x1b");
      await resumed;
    }
    await shortcut;
  });
}

test("Delegation open requests cannot open over a focused Pi confirm before its prompt report", async (t) => {
  const f = fixture(t, { lag: 10_000 });
  const answer = f.confirm();
  const dialog = f.focus();
  assert.notEqual(dialog, f.mode.editor, "Pi has already focused the confirm");
  const screen = f.paint();
  assert(screen.some((line) => line.includes("Allow fixture?")));

  const paint = t.mock.method(f.tui, "renderNow").mock;
  assert.equal(f.panels.requestDelegation("command")?.message, "Answer the open dialog first.");
  assert.equal(paint.callCount(), 0, "a blocked command must not force a repaint");
  assert.equal(f.panels.openDelegation(f.ctx), false, "the direct open is refused");
  f.toggleDelegation(); // The registered shortcut callback, not terminal input.
  assert.deepEqual(f.notices, ["Answer the open dialog first.", "Answer the open dialog first."]);
  assert.equal(f.tui.hasOverlayEntries, false, "no Delegation overlay was mounted");
  assert.equal(f.focus(), dialog, "the confirm keeps the keyboard");
  assert.deepEqual(f.paint(), screen, "the foreground does not change");
  f.input("\x1b");
  assert.equal(await answer, false, "Esc still answers the confirm");
});

test("neither panel opens over a pending Pi dialog; the Agents panel opens once it is answered", async (t) => {
  const f = fixture(t);
  const answer = f.confirm();
  await tick();
  const dialog = f.focus();
  assert.equal(f.panels.openDelegation(f.ctx), false);
  assert.deepEqual(f.notices, ["Answer the open dialog first."]);
  await f.clickRow();
  await tick();
  assert.equal(f.agentsPanelOpen(), false, "a Subagents click opens nothing over the dialog");
  assert.equal(f.focus(), dialog, "the dialog keeps the keyboard");
  assert(f.shows("Allow fixture?"));
  f.input("\x1b");
  assert.equal(await answer, false);
  await tick();

  const opened = f.openAgentsPanel();
  await tick();
  assert.equal(f.agentsPanelOpen(), true);
  assert.equal(f.mode.extensionOverlays.size, 0, "the Agents panel is no Pi prompt span");
  assert.equal(f.panels.openDelegation(f.ctx), true);
  f.panels.toggleDelegation(f.ctx);
  f.input("\x1b");
  await opened;
  await tick();
  assert.equal(f.agentsPanelOpen(), false);
  command(f);
});

test("Alt+A resumes the interrupted Agent, not the first row, without sending an unseen draft", async (t) => {
  const f = fixture(t, { manualPaint: true, peer: true });
  const opened = f.openAgentsPanel();
  f.paint();
  f.input("\t");
  assert(f.shows("fixture-peer (worker/d3)"));
  f.input("m");
  f.input("unsent draft");
  assert(f.shows("unsent draft"));

  // Pi reports this dialog: the floating Agents panel holds no prompt span.
  const answer = f.confirm();
  await tick();
  assert.equal(f.tui.hasOverlayEntries, false, "even without a paint the old pane is gone");
  await opened;
  assert.match(f.notices.at(-1), /draft.*Alt\+A/i);
  assert.equal(f.shows("unsent draft"), false, "the pane and its draft step aside");
  assert(f.shows("Allow fixture?"));
  f.input("\x1b");
  assert.equal(await answer, false, "Esc answered the dialog, not the pane");
  await tick();
  assert(!f.shows("unsent draft"));
  assert.equal(f.focus(), f.mode.editor);
  const resumed = f.openAgentsPanel();
  f.input("\r");
  assert.deepEqual(f.sent, [], "no Enter against the old paint");
  assert(f.shows("fixture-peer (worker/d3)"));
  assert(f.shows("unsent draft"));
  f.input("\r");
  assert.deepEqual(f.sent, [["run-fixture-peer", "unsent draft"]]);
  f.paint();
  f.input("\x1b");
  await resumed;
  f.input("x");
  assert.deepEqual(f.editorInputs, ["x"]);
});

test("back-to-back Pi dialogs: the second keeps the keyboard until an explicit reopen", async (t) => {
  // Other extensions' span handlers run first, so Pi reports the first
  // dialog's end after the extension has already shown the second.
  const f = fixture(t, { lag: 4 });
  const opened = f.openAgentsPanel();
  await tick();
  const pane = f.focus();
  assert(f.shows("fixture-agent"), "painted before composing");
  f.input("m");
  f.input("unsent draft");
  assert(f.shows("unsent draft"));
  // One extension asks twice in a row, as a permission guard can.
  const answers = (async () => [await f.confirm("First?"), await f.confirm("Second?")])();
  await tick();
  assert.equal(f.shows("unsent draft"), false);
  f.input("\x1b");
  await tick();
  assert(f.shows("Second?"));
  assert.equal(f.shows("unsent draft"), false, "hidden again for the second dialog");
  const dialog = f.focus();
  assert.notEqual(dialog, pane);
  assert.notEqual(dialog, f.mode.editor, "the second dialog has the keyboard");
  f.input("\x1b");
  assert.deepEqual(await answers, [false, false], "Esc answered the second dialog");
  await tick();
  assert.equal(f.focus(), f.mode.editor);
  assert(!f.shows("unsent draft"));
  await opened;
  f.clickRow();
  assert(f.shows("unsent draft"));
  assert.deepEqual(f.sent, []);
  f.input("\x1b");
  f.input("\x1b");
  assert.equal(f.agentsPanelOpen(), false);
});

test("a click on the old ✕ before Pi paints a dialog cannot discard the Agent's draft", async (t) => {
  const f = fixture(t, { manualPaint: true, lag: 10_000 });
  const opened = f.openAgentsPanel();
  await tick();
  const pane = f.focus();
  f.paint();
  f.input("m");
  f.input("unsent draft");
  assert(f.shows("unsent draft"));
  const close = f.at("✕");
  const answer = f.confirm();
  const dialog = f.focus();
  assert.notEqual(dialog, pane);
  f.click(close); // Same turn: the dialog owns the keyboard but has no frame yet.
  assert.equal(f.focus(), dialog);
  assert(f.shows("Allow fixture?"));
  f.input("\x1b");
  assert.equal(await answer, false);
  await tick();
  assert.equal(f.tui.hasOverlayEntries, false);
  await opened;
  const resumed = f.openAgentsPanel();
  assert(f.shows("unsent draft"));
  assert.notEqual(f.focus(), pane);
  assert.deepEqual(f.at("✕"), close);
  f.click(close);
  await resumed;
  assert.equal(f.agentsPanelOpen(), false);
});

for (const timing of ["before", "after"])
  test(`roster clicks keep the Agent and draft ${timing} Pi reports a focused dialog`, async (t) => {
    const f = fixture(t, { peer: true });
    const opened = f.openAgentsPanel();
    await tick();
    const pane = f.focus();
    assert(f.shows("fixture-agent"), "painted before composing");
    f.input("m");
    f.input("unsent draft");
    assert(f.shows("unsent draft"));
    const answer = f.confirm();
    if (timing === "after") await tick();
    const dialog = f.focus();
    assert.notEqual(dialog, pane);
    assert.equal(f.shows("unsent draft"), false, "the pane stepped aside");
    f.clickRow("fixture-agent"); // The open Agent's row: would close the pane.
    f.clickRow("fixture-peer"); // Another row: would switch and drop the draft.
    assert.equal(f.focus(), dialog);
    await tick();
    f.input("\x1b");
    assert.equal(await answer, false);
    await tick();
    assert.equal(f.focus(), f.mode.editor);
    await opened;
    const resumed = f.openAgentsPanel();
    assert(f.shows("unsent draft"), "the interrupted Agent still has its draft");
    f.clickRow("fixture-peer");
    await tick();
    assert(f.shows("fixture-peer (worker/d3)"));
    assert.equal(f.shows("unsent draft"), false);
    f.input("\x1b");
    await resumed;
  });

// Use Pi's native unreported dialogs with independently controlled live Run identities.
async function supervision(t) {
  const f = fixture(t, { manualPaint: true });
  f.panels.dispose();
  const { PanelCoordinator } = await jiti.import(
    "../../../packages/steward/ui/panel-coordinator.ts",
  );
  const runs = [runningDetailView("oak"), runningDetailView("elm")];
  const stopped = [];
  let open;
  let clickAgent;
  const panels = new PanelCoordinator({
    pi: {
      events: f.bus,
      registerShortcut(key, spec) {
        if (key === "alt+a") open = spec.handler;
      },
    },
    widget: {
      onOpen(handler) {
        clickAgent = handler;
      },
      wake() {},
      agents: () =>
        runs.map((view) => ({
          agent_id: view.agent_id,
          view,
          live: { active_tools: [], tool_uses: 0, preview: "" },
          entries: () => undefined,
          inFlight: () => undefined,
        })),
    },
    ready: () => true,
    stopRun(id) {
      stopped.push(id);
      return { result: "stop_requested", already_stopping: false };
    },
    steerRun(id, message) {
      f.sent.push([id, message]);
      return { accepted: true };
    },
  });
  panels.attachHost(f.ctx, f.bus, {
    reader: {
      identity: runs[0],
      listRuns: () => runs,
      view: (id) => runs.find((run) => run.run_id === id),
    },
  });
  t.after(() => panels.dispose());
  open();
  f.paint();
  return { ...f, open, runs, stopped, clickAgent: (id) => clickAgent(id) };
}

for (const action of ["send", "stop"]) {
  for (const change of ["replace editor", "Esc before repaint", "abort between paints"]) {
    test(`a native input interrupts Agents ${action}: ${change}`, async (t) => {
      const f = await supervision(t);
      const key = action === "send" ? "\r" : "\x13";
      f.input(action === "send" ? "m" : "s");
      if (action === "send") f.input("pending message");
      assert(f.shows(action === "send" ? "pending message" : "Ctrl+S stop"));
      const abort = new AbortController();
      if (change === "replace editor") {
        const theme = { borderColor: (text) => text, selectList: {} };
        f.mode.defaultEditor = new Editor(f.tui, theme);
        f.mode.setCustomEditorComponent(() => new Editor(f.tui, theme));
      }
      const input = f.mode.showExtensionInput("Type here", undefined, { signal: abort.signal });
      if (change === "abort between paints") abort.abort();
      else {
        assert(f.shows("Type here"));
        if (change === "Esc before repaint") f.input("\x1b");
      }
      f.input(key);
      assert.deepEqual(f.sent, []);
      assert.deepEqual(f.stopped, []);
      if (change === "replace editor") {
        if (action === "send") assert.equal(await input, "", "Enter reached the native input");
        else abort.abort();
      } else assert.deepEqual(f.editorInputs, [key], "the original key reached the editor");
      await input;
      await tick();
      assert.equal(f.tui.hasOverlayEntries, false);
      assert.equal(f.focus(), f.mode.editor);
      f.open();
      assert.equal(f.shows("pending message"), action === "send");
      if (action === "stop") {
        assert.doesNotMatch(f.notices.at(-1), /draft/i);
        f.input(key);
        assert.deepEqual(f.stopped, []);
        f.input("s");
        assert(f.shows("Ctrl+S stop"));
        f.input(key);
        assert.deepEqual(f.stopped, ["run-oak"]);
      }
    });
  }
}

for (const change of [{ run_id: "next" }, { generation: "other" }, { status: "completed" }]) {
  test(`a paused draft cannot resume after changing ${Object.keys(change)[0]}`, async (t) => {
    const f = await supervision(t);
    f.input("m");
    f.input("pending message");
    assert(f.shows("pending message"));
    const input = f.mode.showExtensionInput("Type here");
    assert(f.shows("Type here"));
    f.input("\x1b");
    await input;
    await tick();
    Object.assign(f.runs[0], change);
    f.open();
    assert(f.shows("oak (worker/d3)"));
    assert(!f.shows("pending message"));
    f.input("\r");
    assert.deepEqual(f.sent, []);
  });
}

test("resuming Agents keeps the selected Runs row", async (t) => {
  const f = await supervision(t);
  f.input("r");
  assert(f.shows("oak #1"));
  f.input("\x1b[A");
  const selected = f.paint().find((line) => line.includes("elm #1"));
  assert.match(selected, /▸/u);
  const input = f.mode.showExtensionInput("Type here");
  assert(f.shows("Type here"));
  f.input("\x1b");
  await input;
  await tick();
  assert.equal(f.tui.hasOverlayEntries, false);
  f.open();
  assert(f.shows(selected));
});

async function interrupt(f) {
  const input = f.mode.showExtensionInput("Type here");
  f.paint();
  f.input("\x1b");
  await input;
  await tick();
}

test("clicking an Agent after an interruption opens that Agent, not the Runs left behind", async (t) => {
  const f = await supervision(t);
  f.input("r");
  f.paint();
  f.input("\x1b[A");
  assert(f.shows("elm #1"));
  await interrupt(f);
  f.clickAgent("oak");
  await tick();
  assert(f.shows("oak (worker/d3)"));
  assert(!f.shows("elm #1"));
});

test("a failed reopen keeps the paused draft for the next Alt+A", async (t) => {
  const f = await supervision(t);
  f.input("m");
  f.input("unsent draft");
  await interrupt(f);
  t.mock.method(f.tui, "showOverlay", () => assert.fail("no overlay"), { times: 1 });
  await f.open();
  assert.match(f.notices.at(-1), /could not open/);
  f.open();
  assert(f.shows("unsent draft"));
  f.input("\r");
  assert.deepEqual(f.sent, [["run-oak", "unsent draft"]]);
});

test("a message that was sent never returns as a draft, even if its notice opens a popup", async (t) => {
  const f = await supervision(t);
  f.input("m");
  f.input("send once");
  f.paint();
  const { notify } = f.ctx.ui;
  t.mock.method(f.ctx.ui, "notify", (message, level) => {
    notify(message, level);
    if (/Message queued/.test(message))
      f.tui.showOverlay({ render: () => ["Popup"], invalidate() {} }).hide();
  });
  f.input("\r");
  await tick();
  assert.equal(f.notices.at(-1), "Agents paused. Press Alt+A to continue.");
  f.open();
  assert(!f.shows("send once"));
  f.input("\r");
  assert.deepEqual(f.sent, [["run-oak", "send once"]]);
});

test("a forced redraw cannot submit chat still covered by an interrupted Agents panel", async (t) => {
  const f = await chatPanel(t);
  f.terminal.rows = 16;
  f.openAgentsPanel();
  assert(f.shows("fixture-agent"));
  f.input("\x1b[102;6u"); // Ctrl+Shift+F
  f.input("\x1b");
  Object.getPrototypeOf(f.tui).requestRender.call(f.tui, true); // Clears Pi's layout, not the screen.
  f.input("\r");
  assert.deepEqual(f.editorInputs, []);
});

test("an unmounted Agents frame cannot send Enter to a still unseen input", async (t) => {
  const f = fixture(t, { manualPaint: true });
  const opened = f.openAgentsPanel();
  assert(f.shows("fixture-agent"));
  const input = f.mode.showExtensionInput("Type here");
  await tick();
  assert.equal(f.tui.hasOverlayEntries, false);
  await opened;
  assert(
    f.tui.getScreenLines().some((line) => line.includes("Type here")),
    "closing Agents reveals the input before the next key",
  );
  f.input("\r");
  assert.equal(await input, "");
});

test("a return to the opening editor pauses Agents even without a native blocker", async (t) => {
  const f = fixture(t, { manualPaint: true, peer: true });
  const opened = f.openAgentsPanel();
  f.paint();
  f.input("m");
  f.input("not sent");
  assert(f.shows("not sent"));
  f.tui.setFocus(f.mode.editor);
  f.input("\r");
  assert.deepEqual(f.editorInputs, ["\r"]);
  assert.deepEqual(f.sent, []);
  await tick();
  assert.equal(f.tui.hasOverlayEntries, false);
  await opened;
  f.clickRow("fixture-peer");
  assert(f.shows("fixture-peer (worker/d3)"));
  assert(!f.shows("not sent"));
  f.input("\t");
  assert(f.shows("fixture-agent (worker/d3)"));
  assert(!f.shows("not sent"), "changing the target discarded the paused draft");
});

for (const timing of ["before", "after"]) {
  test(`a stale overlay cannot send a draft on Enter ${timing} Agents teardown`, async (t) => {
    const f = fixture(t, { manualPaint: true });
    const opened = f.openAgentsPanel();
    f.paint();
    f.input("m");
    f.input("unsent draft");
    assert(f.shows("unsent draft"));
    const old = f.tui.showOverlay(
      { render: () => ["Temporary"], invalidate() {} },
      { nonCapturing: true },
    );
    f.tui.setFocus(f.mode.editor);
    old.focus();
    old.hide(); // Pi recorded the pane as this overlay's preFocus.
    if (timing === "after") await tick();
    f.paint();
    f.input("\r");
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.editorInputs, ["\r"]);
    await opened;
    assert.equal(f.tui.hasOverlayEntries, false);
    const resumed = f.openAgentsPanel();
    assert(f.shows("unsent draft"));
    f.input("\x1b");
    f.input("\x1b");
    await resumed;
  });
}

for (const [action, key] of [
  ["submit", "\x1b[13u"],
  ["queue a follow-up from", "\x1b[13;3u"],
]) {
  test(`leaving search in one input batch cannot ${action} chat still covered by Agents`, async (t) => {
    const f = await chatPanel(t);
    f.terminal.rows = 16;
    const original = getKeybindings();
    const bindings = new KeybindingsManager({
      ...TUI_KEYBINDINGS,
      "app.message.followUp": { defaultKeys: "alt+enter" },
    });
    t.after(() => setKeybindings(original));
    setKeybindings(bindings);
    const chat = new CustomEditor(f.tui, { borderColor: (text) => text, selectList: {} }, bindings);
    const submitted = [];
    chat.onSubmit = (text) => submitted.push(text);
    chat.onAction("app.message.followUp", () => submitted.push(chat.getText().trim()));
    chat.setText("                 chat draft\n\n\n");
    f.mode.editorContainer.clear();
    f.mode.editorContainer.addChild(chat);
    f.tui.setFocus(chat);
    assert(f.shows("chat draft"));
    const opened = f.openAgentsPanel();
    f.paint();
    f.input("m");
    f.input("agent draft");
    const frame = f.paint().join("\n");
    assert.match(frame, /agent draft/);
    assert.doesNotMatch(frame, /chat draft/);
    const stdin = new StdinBuffer();
    t.after(() => stdin.destroy());
    const keys = [];
    stdin.on("data", (data) => {
      keys.push(data);
      f.input(data);
    });
    stdin.process("\x1b[102;6u\x1b[27u" + key); // Ctrl+Shift+F, Esc, then the submit key
    assert.equal(keys.length, 3);
    assert.deepEqual(submitted, []);
    assert.deepEqual(f.sent, []);
    await opened;
    assert.deepEqual(submitted, []);
    assert(
      f.tui.getScreenLines().some((line) => stripTerminalSequences(line).includes("chat draft")),
      "closing Agents reveals the draft before the next key",
    );
    f.input(key);
    assert.deepEqual(submitted, ["chat draft"]);
    assert.deepEqual(f.sent, []);
  });
}

for (const interruption of ["dormant popup", "popup closing on focus", "native search"]) {
  test(`Agents cannot reclaim Enter after a chat click: ${interruption}`, async (t) => {
    const f = await chatPanel(t);
    f.terminal.rows = 30;
    const chat = new Editor(f.tui, { borderColor: (text) => text, selectList: {} });
    const submitted = [];
    chat.onSubmit = (text) => submitted.push(text);
    chat.setText("chat draft");
    f.mode.editorContainer.clear();
    f.mode.editorContainer.addChild(chat);
    f.tui.setFocus(chat);
    f.paint();
    const opened = f.openAgentsPanel();
    f.paint();
    f.input("m");
    f.input("agent draft");
    assert(f.shows("agent draft"));
    if (interruption === "native search") {
      const search = "\x1b[102;6u"; // Ctrl+Shift+F
      f.input(search);
      assert(f.shows("Find in transcript"));
      await tick();
      assert.notEqual(f.focus(), chat);
      f.click(f.at("chat draft"));
      assert.equal(f.focus(), chat);
      await tick();
      f.input("\x1b[98;1:3u"); // Pi can restore search before filtering a Kitty release.
      f.input(search);
      assert(!f.shows("Find in transcript"));
    } else {
      const passive = interruption === "popup closing on focus";
      let visible = passive;
      const popup = f.tui.showOverlay(
        {
          render: () => ["Temporary"],
          invalidate() {},
          set focused(value) {
            if (passive && value) popup.hide();
          },
        },
        { nonCapturing: passive, visible: () => visible },
      );
      assert(f.pane().isFocused());
      // Ctrl+click reaches the editor; a plain backdrop click dismisses Agents.
      const point = f.at("chat draft");
      f.mouse(point, "M", 16);
      f.mouse(point, "m", 16);
      assert.equal(f.focus(), chat);
      visible = true;
      popup.focus();
      if (!passive) {
        assert(popup.isFocused());
        popup.hide();
      }
      f.paint();
    }
    f.input("\r");
    assert.deepEqual(f.sent, []);
    assert.deepEqual(submitted, ["chat draft"]);
    await tick();
    assert.equal(f.tui.hasOverlayEntries, false);
    await opened;
    f.openAgentsPanel();
    assert(f.shows("agent draft"));
    f.input("\r");
    assert.deepEqual(f.sent, [["run-fixture-agent", "agent draft"]]);
  });
}

test("a transient capturing popup pauses Agents and cancels Stop", async (t) => {
  const f = await supervision(t);
  const pane = f.focus();
  f.input("s");
  assert(f.shows("Ctrl+S stop"));
  const popup = f.tui.showOverlay({ render: () => ["Other"], invalidate() {} });
  assert(popup.isFocused());
  popup.hide();
  f.input("\x13");
  assert.deepEqual(f.editorInputs, ["\x13"]);
  await tick();
  assert.equal(f.focus(), f.mode.editor);
  assert.equal(f.tui.hasOverlayEntries, false);
  f.open();
  assert.notEqual(f.focus(), pane);
  assert(f.shows("oak (worker/d3)"));
  assert(!f.shows("Ctrl+S stop"));
  f.input("\x13");
  assert.deepEqual(f.stopped, []);
  f.input("s");
  assert(f.shows("Ctrl+S stop"));
  f.input("\x13");
  assert.deepEqual(f.stopped, ["run-oak"]);
});

for (const interruption of ["repeated focus", "Delegation"]) {
  test(`An approval report keeps Agents active but ${interruption} pauses it`, async (t) => {
    const f = fixture(t, { manualPaint: true });
    const opened = f.openAgentsPanel();
    const pane = f.focus();
    f.paint();
    f.input("m");
    f.input("unsent ");
    showApproval(f.bus, "hold");
    closeApproval(f.bus, "hold");
    await tick();
    assert.equal(f.focus(), pane);
    f.input("draft");
    assert(f.shows("unsent draft"));
    if (interruption === "repeated focus") f.tui.setFocus(pane);
    else {
      assert(f.panels.openDelegation(f.ctx));
      assert.notEqual(f.focus(), pane);
      await tick();
      f.input("\x1bs");
    }
    f.input("\r");
    assert.deepEqual(f.sent, []);
    await tick();
    assert.equal(f.tui.hasOverlayEntries, false);
    // The paused draft was still on screen, so its Enter isn't chat's either.
    if (interruption === "repeated focus") {
      assert.deepEqual(f.editorInputs, []);
      f.input("\r");
    }
    assert.deepEqual(f.editorInputs, ["\r"]);
    await opened;
    const resumed = f.openAgentsPanel();
    assert.notEqual(f.focus(), pane);
    assert(f.shows("unsent draft"));
    f.input("\x1b");
    f.input("\x1b");
    await resumed;
  });
}

test("a pane mount that throws after Pi inserted it leaves no overlay or focus behind", async (t) => {
  const f = fixture(t);
  const fault = new Error("fixture paint failure");
  const requestRender = f.tui.requestRender;
  f.tui.requestRender = function () {
    if (!f.tui.hasOverlayEntries) return requestRender.call(this);
    f.tui.requestRender = requestRender;
    assert.notEqual(f.focus(), f.mode.editor, "Pi already focused the inserted pane");
    throw fault;
  };
  await f.openAgentsPanel();
  assert.equal(f.notices.at(-1), "The Agents panel could not open: Error: fixture paint failure");
  assert.equal(f.tui.hasOverlayEntries, false, "the inserted pane was removed");
  assert.equal(f.focus(), f.mode.editor);
  // A new pane opens normally, and closing it returns to the editor.
  const opened = f.openAgentsPanel();
  await tick();
  assert.equal(f.agentsPanelOpen(), true);
  f.input("\x1b");
  await opened;
  assert.equal(f.tui.hasOverlayEntries, false);
  assert.equal(f.focus(), f.mode.editor, "not a removed pane");
});

const SAVE_REVIEW = {
  scope: "user",
  path: "/workspace/.pi/alehouse.yaml",
  lines: [
    { label: "Mode", from: "manual", to: "lead" },
    { label: "Default preset", from: "team-old", to: "team-new" },
  ],
  overridden: ["delegation.mode"],
};

async function saveReviewFixture(t) {
  const { openDelegationSaveReview } = await jiti.import(
    "../../../packages/steward/ui/delegation-save-review.ts",
  );
  const { openDockedPanel } = await jiti.import("../../../packages/joinery/index.ts");
  const f = fixture(t, { manualPaint: true, lag: 10_000 });
  const dock = openDockedPanel(f.tui, plainTheme, {
    title: "Parent",
    restoreAfterInterruption: false,
    renderBody: () => ["Parent body"],
    handleInput() {},
  });
  t.after(() => dock.close());
  f.paint(); // A known frame, before the review gets the keyboard.
  const parent = f.focus();
  assert.equal(parent, f.overlays.pop().component);
  const accepts = [];
  const cancels = [];
  const dispose = openDelegationSaveReview(
    f.tui,
    SAVE_REVIEW,
    () => accepts.push(SAVE_REVIEW),
    (reason) => cancels.push(reason),
    () => false,
    parent,
  );
  assert.equal(typeof dispose, "function", "a mounted review has a teardown");
  t.after(dispose);
  assert.equal(f.overlays.length, 1, "one separate overlay");
  const review = f.overlays[0];
  assert.equal(f.focus(), review.component, "the review captures the keyboard");
  assert.equal(review.handle.getBounds(), undefined, "Pi has not laid out the review yet");
  return { ...f, review, parent, accepts, cancels };
}

// Do not call the component's render() directly: its output could exist before
// Pi composites it, or underneath a covering overlay. Check the terminal frame.
async function paintedReview(f) {
  const numWrites = f.writes.length;
  f.paint();
  assert.equal(f.writes.length, numWrites + 1, "Pi wrote the composed frame to the terminal");
  const bounds = f.review.handle.getBounds();
  assert(bounds && bounds.height > 0, "Pi reports the painted overlay rectangle");
  const frame = f.tui.getScreenLines();
  const rows = frame.slice(bounds.row, bounds.row + bounds.height);
  const body = rows.map((row) => sliceByColumn(row, bounds.col, bounds.width, true));
  const text = body.map(stripTerminalSequences);
  const footerIndex = text.findIndex((line) => /\bCancel\b/i.test(line) && /\bSave\b/i.test(line));
  assert(footerIndex >= 0, "the choices are visible inside the overlay bounds");
  await tick(); // Allow post-paint work after Pi publishes getScreenLines().
  return { bounds, text, footer: body[footerIndex], screenFooter: rows[footerIndex] };
}

async function selectPaintedSave(f) {
  const initial = await paintedReview(f);
  f.input("\t");
  const selected = await paintedReview(f);
  assert.notEqual(selected.footer, initial.footer, "the footer visibly changed its selection");
  assert(f.writes.at(-1).includes(selected.screenFooter), "Pi wrote the selected footer itself");
  return selected;
}

function dockedSaveFixture(t, { firstTranscriptRow, plan = () => SAVE_REVIEW } = {}) {
  const saved = [];
  const f = fixture(t, {
    manualPaint: true,
    firstTranscriptRow,
    save: {
      plan,
      write(review) {
        saved.push(review);
        return { path: review.path };
      },
    },
  });
  return { ...f, saved };
}

test("the Delegation toggle cannot dismiss a save review via its underlying dock", async (t) => {
  const f = startDockedReview(dockedSaveFixture(t), "g");
  await selectPaintedSave(f);
  f.toggleDelegation();
  assert.equal(f.focus(), f.review.component);
  assert(f.shows("Save delegation settings"));
  f.input("\x1b");
  assert(f.shows("Delegation ·"));
  assert.deepEqual(f.saved, []);
});

test("Delegation save review fits both choices at 42 columns and refuses a narrower screen", async (t) => {
  const f = dockedSaveFixture(t);
  f.terminal.columns = 41;
  assert(f.panels.openDelegation(f.ctx));
  f.paint();
  f.input("g");
  assert.match(f.notices.at(-1), /whole review was not on screen/);
  assert.equal(f.overlays.length, 1, "only the Delegation panel");
  f.terminal.columns = 42;
  const review = startDockedReview(f, "g");
  const { text: initial } = await paintedReview(review);
  assert.match(initial[0], /^╭─ Save delegation settings ─+╮$/);
  assert.equal(initial.at(-1), "╰─ Tab choose Save · Enter/Esc cancel ─╯");
  const { text } = await selectPaintedSave(review);
  assert.equal(text.at(-1), "╰─ Tab back · Enter save · Esc cancel ─╯");
  assert.deepEqual(f.saved, []);
  f.input("\r");
  assert.deepEqual(f.saved, [SAVE_REVIEW]);
});

test("Delegation save review swallows Enter before the first frame", async (t) => {
  const f = await saveReviewFixture(t);
  const frame = f.tui.getScreenLines();
  const writes = f.writes.length;
  assert(!frame.some((line) => line.includes(SAVE_REVIEW.path)), "the review is not visible");
  f.input("\r");
  assert.equal(f.writes.length, writes, "no review frame arrived before Enter");
  assert.deepEqual(f.editorInputs, [], "the editor did not get the queued Enter either");
  await tick();
  assert.deepEqual(f.accepts, []);
});

test("Delegation save review defaults to Cancel even after it is painted", async (t) => {
  const f = await saveReviewFixture(t);
  await paintedReview(f);
  f.input("\r");
  await tick();
  assert.deepEqual(f.accepts, []);
  assert.equal(f.cancels.length, 1);
  assert.equal(f.review.handle.getBounds(), undefined);
});

test("Delegation save review does not accept Tab and Enter against the old footer", async (t) => {
  const f = await saveReviewFixture(t);
  await paintedReview(f);
  const frame = f.tui.getScreenLines();
  const writes = f.writes.length;
  f.input("\t");
  f.input("\r");
  assert.equal(f.writes.length, writes, "neither input painted the selected footer");
  assert.deepEqual(f.tui.getScreenLines(), frame, "the screen still shows the default choice");
  assert.deepEqual(f.editorInputs, [], "neither key leaked to the editor");
  f.paint();
  await tick();
  assert.deepEqual(f.accepts, [], "painting later cannot replay the early Enter");
});

test("Delegation save review cannot accept a composed footer before the terminal write completes", async (t) => {
  const f = await saveReviewFixture(t);
  await paintedReview(f);
  const frame = f.tui.getScreenLines();
  f.input("\t");
  const write = f.terminal.write;
  f.terminal.write = (data) => {
    f.terminal.write = write;
    assert.match(stripTerminalSequences(data), /Enter save/, "Pi composed the selected footer");
    assert.deepEqual(f.tui.getScreenLines(), frame, "Pi has not yet published the new frame");
    f.input("\r");
    assert.deepEqual(f.accepts, [], "the composed frame is not committed proof yet");
    write(data);
  };
  f.paint();
  assert.equal(f.terminal.write, write, "the new frame reached the terminal's write method");
  await tick();
  assert.deepEqual(f.accepts, [], "finishing the terminal write does not replay Enter");
});

test("Delegation save review rejects Enter before a new frame's post-paint check", async (t) => {
  const f = await saveReviewFixture(t);
  const { screenFooter } = await selectPaintedSave(f);
  f.paint(); // The same selected footer, but the new frame's proof has not run.
  assert(f.tui.getScreenLines().includes(screenFooter));
  f.input("\r");
  await tick();
  assert.deepEqual(f.accepts, []);
  assert.match(f.cancels[0], /whole review was not on screen/);
});

test("Delegation save review accepts once only after the selected footer is painted", async (t) => {
  const f = await saveReviewFixture(t);
  const { bounds, text } = await selectPaintedSave(f);
  assert.equal(bounds.col, Math.floor((f.terminal.columns - bounds.width) / 2));
  assert.equal(bounds.row, Math.floor((f.terminal.rows - bounds.height) / 2));
  const review = text.join("\n");
  for (const value of [
    SAVE_REVIEW.path,
    "manual",
    "lead",
    "team-old",
    "team-new",
    "delegation.mode",
  ])
    assert(review.includes(value), `the review actually showed ${value}`);
  assert.equal(f.focus(), f.review.component);
  assert.deepEqual(f.accepts, [], "Tab alone cannot accept");
  f.input("\r");
  f.input("\r");
  await tick();
  assert.deepEqual(f.accepts, [SAVE_REVIEW]);
  assert.deepEqual(f.cancels, []);
  assert.equal(f.focus(), f.parent, "accept returns the keyboard to its dock");
  assert.equal(f.review.handle.getBounds(), undefined, "the accepted review is gone");
});

test("Delegation save review Escape cancels a painted Save selection", async (t) => {
  const f = await saveReviewFixture(t);
  await selectPaintedSave(f);
  f.input("\x1b");
  f.input("\r");
  await tick();
  assert.deepEqual(f.accepts, []);
  assert.equal(f.cancels.length, 1);
  assert.equal(f.focus(), f.parent);
});

function coverReview(t, f, bounds) {
  const text = "Covering Pi overlay";
  const cover = f.tui.showOverlay(
    { render: () => Array(bounds.height).fill(text.padEnd(bounds.width)), invalidate() {} },
    { row: bounds.row, col: bounds.col, width: bounds.width, nonCapturing: true },
  );
  t.after(() => cover.hide());
  assert.equal(f.focus(), f.review.component, "the cover did not steal the keyboard");
  const writes = f.writes.length;
  const covered = f.paint();
  assert.deepEqual(cover.getBounds(), bounds);
  assert(covered[bounds.row].includes(text), "frame A shows the cover at the review bounds");
  return { text, cover, writes, covered };
}

for (const sameTurn of [false, true]) {
  test(`Delegation save review cannot survive a noncapturing cover removed ${sameTurn ? "in the same turn" : "after a turn"}`, async (t) => {
    const f = await saveReviewFixture(t);
    const { bounds } = await selectPaintedSave(f);
    const { text, cover, writes, covered } = coverReview(t, f, bounds);
    assert(!covered.some((line) => line.includes(SAVE_REVIEW.path)), "the review is obscured");
    if (!sameTurn) await tick();

    // Frame B is a second real renderNow and terminal write, not a replacement
    // for A. In the same-turn case, neither frame yields to a microtask yet.
    cover.hide();
    assert(!f.paint().some((line) => line.includes(text)), "frame B no longer shows the cover");
    assert.equal(f.writes.length, writes + 2, "Pi wrote both frames to the terminal");
    await tick();
    assert.equal(f.cancels.length, 1, "the obscured frame canceled without keyboard input");
    assert.match(f.cancels[0], /whole review was not on screen/);
    f.input("\r");
    assert.deepEqual(f.accepts, [], "removing the cover cannot revive Save");
    assert.equal(f.review.handle.getBounds(), undefined);
  });
}

test("Delegation save review rejects a cover that conceals identical text", async (t) => {
  const f = await saveReviewFixture(t);
  const { bounds, text } = await selectPaintedSave(f);
  const cover = f.tui.showOverlay(
    { render: () => text.map((line) => `\x1b[8m${line}\x1b[28m`), invalidate() {} },
    { row: bounds.row, col: bounds.col, width: bounds.width, nonCapturing: true },
  );
  t.after(() => cover.hide());
  assert.equal(f.focus(), f.review.component);
  f.paint();
  const covered = f.tui
    .getScreenLines()
    .slice(bounds.row, bounds.row + bounds.height)
    .map((line) => sliceByColumn(line, bounds.col, bounds.width, true));
  assert.deepEqual(covered.map(stripTerminalSequences), text, "all plain text still matches");
  assert(
    covered.every((line) => line.includes("\x1b[8m")),
    "but Pi painted it with conceal active",
  );
  await tick();
  assert.equal(f.cancels.length, 1, "matching plain text is not proof that Save was visible");
  cover.hide();
  f.paint();
  f.input("\r");
  assert.deepEqual(f.accepts, []);
});

for (const [dialogKind, canceled] of [
  ["confirm", false],
  ["select", undefined],
]) {
  test(`Delegation save review latches native Pi ${dialogKind} focus loss before prompt reports`, async (t) => {
    const f = await saveReviewFixture(t);
    await selectPaintedSave(f);
    const frame = f.tui.getScreenLines();
    const abort = new AbortController();
    t.after(() => abort.abort());
    const answer = f[dialogKind]("An earlier extension asks", { signal: abort.signal });
    assert.notEqual(f.focus(), f.review.component, "Pi focused the dialog synchronously");
    assert.notEqual(f.focus(), f.mode.editor, "that focus belongs to the dialog");
    abort.abort(); // The dialog opens and closes before its first paint or UI prompt report.
    assert.deepEqual(f.tui.getScreenLines(), frame, "the terminal still shows the selected Save");
    f.input("\r");
    assert.deepEqual(f.accepts, [], "even stale pixels and restored focus cannot authorize Save");
    assert.equal(await answer, canceled);
    f.paint();
    await tick();
    assert.deepEqual(f.accepts, []);
    assert.equal(f.cancels.length, 1);
    assert.equal(f.review.handle.getBounds(), undefined);
  });
}

const noFocusObserver = (path) => `Terminal focus cannot be observed. Edit ${path} directly.`;

test("a review needs terminal focus observation before it can open", (t) => {
  const paths = { user: "~/agent/alehouse.yaml", workspace: "/project\\u{1b}/.pi/alehouse.yaml" };
  const f = dockedSaveFixture(t, {
    plan: (scope) => ({ ...SAVE_REVIEW, scope, path: paths[scope] }),
  });
  Object.defineProperty(f.tui, "handleViewportInput", { value: f.tui.handleViewportInput });
  assert(f.panels.openDelegation(f.ctx));
  f.paint();
  f.input("G");
  f.input("W");
  assert.equal(f.overlays.length, 1, "no review was mounted, even briefly");
  assert.deepEqual(f.notices, [
    `Not saved: ${noFocusObserver(paths.user)}`,
    `Not saved: ${noFocusObserver(paths.workspace)}`,
  ]);
  assert.deepEqual(f.noticeLevels, ["warning", "warning"]);
  assert.equal(f.focus(), f.overlays[0].component);
  assert.deepEqual(f.saved, []);
});

test("a review cannot confirm if the terminal focus observer has been displaced", async (t) => {
  const f = await saveReviewFixture(t);
  await selectPaintedSave(f);
  const replacement = () => undefined;
  f.tui.handleViewportInput = replacement;
  f.input("\r");
  assert.deepEqual(f.accepts, []);
  assert.deepEqual(f.cancels, [noFocusObserver(SAVE_REVIEW.path)]);
  assert.equal(f.tui.handleViewportInput, replacement);
});

test("a failed review mount releases its focus observer and allows a retry", async (t) => {
  const f = dockedSaveFixture(t);
  const viewportInput = f.tui.handleViewportInput;
  assert(f.panels.openDelegation(f.ctx));
  f.paint();
  t.mock.method(
    f.tui,
    "requestRender",
    () => {
      throw new Error("fixture mount failure");
    },
    { times: 1 },
  );
  f.input("g");
  await tick(); // Rollback restores dock focus; no late cancellation from the failed review.
  assert.deepEqual(f.notices, ["Not saved: fixture mount failure"]);
  assert.equal(f.focus(), f.overlays[0].component);
  f.input("\x1b"); // Release the dock's own observation as well.
  assert.equal(f.tui.handleViewportInput, viewportInput);
  assert.deepEqual(f.saved, []);
  await selectPaintedSave(startDockedReview(f, "g"));
  f.input("\r");
  assert.deepEqual(f.saved, [SAVE_REVIEW]);
});

test("a review can paint synchronously during mount with focus observation already active", async (t) => {
  const f = dockedSaveFixture(t);
  assert(f.panels.openDelegation(f.ctx));
  f.paint();
  t.mock.method(f.tui, "requestRender", () => f.paint(), { times: 1 });
  f.input("g");
  await tick();
  assert(f.tui.getScreenLines().some((line) => line.includes("Enter/Esc cancel")));
  f.input("\t");
  await paintedReview({ ...f, review: f.overlays.at(-1) });
  assert.deepEqual(f.saved, []);
  f.input("\r");
  assert.deepEqual(f.saved, [SAVE_REVIEW]);
});

test("Delegation save review cannot revive after resize before the next paint", async (t) => {
  const f = await saveReviewFixture(t);
  await selectPaintedSave(f);
  const frame = f.tui.getScreenLines();
  const columns = f.terminal.columns;
  f.terminal.columns = columns - 1; // Still plenty of room; only the painted viewport is stale.
  assert.deepEqual(f.tui.getScreenLines(), frame);
  f.input("\r");
  assert.deepEqual(f.accepts, [], "the old frame cannot authorize Save at the new size");
  f.terminal.columns = columns;
  f.paint();
  await tick();
  f.input("\r");
  await tick();
  assert.deepEqual(f.accepts, [], "restoring the old size cannot revive Save");
  assert.equal(f.cancels.length, 1);
  assert.match(f.cancels[0], /terminal resized.*press G or W/i);
});

test("Delegation save review latches a terminal resize event even when size returns before paint", async (t) => {
  const f = await saveReviewFixture(t);
  await selectPaintedSave(f);
  const frame = f.tui.getScreenLines();
  const writes = f.writes.length;
  const columns = f.terminal.columns;
  f.terminal.columns = columns - 1;
  process.stdout.emit("resize"); // The event used by Pi's ProcessTerminal.
  f.terminal.columns = columns;
  process.stdout.emit("resize");
  assert.equal(f.writes.length, writes, "the review never rendered while the terminal was smaller");
  assert.deepEqual(f.tui.getScreenLines(), frame, "the old selected footer is still on screen");
  f.input("\r");
  await tick();
  assert.deepEqual(f.accepts, [], "the delivered resize revoked the otherwise matching frame");
  assert.equal(f.cancels.length, 1, "both resize events cancel the review only once");
});

test("a review too tall for the terminal does not block a later save review", async (t) => {
  let oversized = true;
  const f = fixture(t, {
    manualPaint: true,
    save: {
      plan() {
        return oversized
          ? { ...SAVE_REVIEW, lines: Array(f.terminal.rows).fill(SAVE_REVIEW.lines[0]) }
          : SAVE_REVIEW;
      },
      write: () => assert.fail("neither request confirms a save"),
    },
  });
  assert(f.panels.openDelegation(f.ctx));
  f.paint();
  assert.equal(f.overlays.length, 1);
  f.input("g");
  assert.match(f.notices.at(-1), /whole review was not on screen/);
  assert.deepEqual(f.noticeLevels, ["warning"]);
  assert.equal(f.overlays.length, 1, "no teardown to register for a refused mount");
  oversized = false;
  f.input("g");
  assert.equal(f.overlays.length, 2, "the next request can mount immediately");
});

function startDockedReview(f, key) {
  assert.equal(f.panels.openDelegation(f.ctx), true);
  f.paint();
  const previousOverlays = f.overlays.length;
  const previousFrame = f.tui.getScreenLines();
  f.input(key);
  assert.equal(f.overlays.length, previousOverlays + 1, "the dock opens a separate review");
  const review = f.overlays.at(-1);
  assert.equal(f.focus(), review.component);
  assert.equal(review.handle.getBounds(), undefined);
  assert.deepEqual(f.tui.getScreenLines(), previousFrame, "the compositor has not drawn it yet");
  return { ...f, review };
}

const { SessionRouting } = await jiti.import(
  "../../../packages/steward/runtime/session-routing.ts",
);
const { readDelegationSettings } = await jiti.import(
  "../../../packages/steward/runtime/delegation-settings.ts",
);
const { planDelegationSave, saveDelegation } = await jiti.import(
  "../../../packages/steward/runtime/delegation-save.ts",
);

const preset = (name) => `      ${name}:
        version: "1"
        slots:
${[1, 2, 3, 4, 5].map((n) => `          d${n}: { model: ${name}/${n}, effort: low }`).join("\n")}
`;
const defaults = `version: 1
delegation:
  enabled: true # never save the Off choice
  mode: lead
  models:
    defaultPreset: team
    presets:
${preset("wide")}`;
const original = {
  user: `${defaults}${preset("team")}  roles:
    worker: { description: Inspect, instructions: Read only., tools: [read] }
`,
  workspace: `${defaults}ui: { borderLabels: true }\n`,
};

function diskSaveFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "review-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const location = {
    agentDir: join(root, "agent"),
    cwd: join(root, "project"),
    projectTrusted: true,
  };
  const paths = {
    user: join(location.agentDir, "alehouse.yaml"),
    workspace: join(location.cwd, ".pi", "alehouse.yaml"),
  };
  const layers = Object.entries(paths);
  for (const [scope, path] of layers) {
    fs.mkdirSync(dirname(path), { recursive: true });
    fs.writeFileSync(path, original[scope]);
  }
  const { settings, roles } = readDelegationSettings(location);
  const routing = new SessionRouting(settings, Object.keys(roles));
  const f = fixture(t, {
    manualPaint: true,
    routing,
    save: {
      plan: (scope) => planDelegationSave(routing, { ...location }, scope),
      write: (save) => saveDelegation(save, routing, location),
    },
  });
  assert(f.panels.openDelegation(f.ctx));
  f.paint();
  f.input("\x1b[C");
  assert(f.shows("● Supervisor"));
  f.input("o");
  assert(f.shows("● Off"));
  function checkFiles(expected = original) {
    for (const [scope, path] of layers) {
      const present = Object.hasOwn(expected, scope);
      assert.deepEqual(fs.readdirSync(dirname(path)), present ? ["alehouse.yaml"] : []);
      if (present) assert.equal(fs.readFileSync(path, "utf8"), expected[scope]);
    }
  }
  checkFiles();
  return { ...f, location, paths, routing, checkFiles };
}

function checkDestination(rows, path) {
  const home = homedir();
  const shown = path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
  let remaining = shown.replace(
    /[\\\p{Cc}\p{Cf}\u2028\u2029]/gu,
    (char) => `\\u{${char.codePointAt(0).toString(16)}}`,
  );
  // A space at a wrap can be literal or padding before a wide character.
  for (const row of rows) {
    const part = sliceByColumn(remaining, 0, visibleWidth(row), true);
    assert.equal(row, part.padEnd(row.length));
    remaining = remaining.slice(part.length);
  }
  assert.equal(remaining, "");
}

const changedText = /settings files changed.*review it again/i;
const changedTarget = /is not the file you reviewed.*review it again/i;
for (const [key, target, other] of [
  ["G", "user", "workspace"],
  ["W", "workspace", "user"],
]) {
  test(`${key} refuses a changed ${other} file; a fresh review saves just the displayed ${target} changes`, async (t) => {
    const f = diskSaveFixture(t);
    const { routing } = f;
    routing.usePreset("wide");
    routing.setModel("wide", "d5", "local/new");
    routing.setEffort("wide", "d5", "high");
    const unsaved = {
      enabled: false,
      mode: "supervisor",
      preset: "wide",
      slots: { wide: { d5: { model: "local/new", effort: "high" } } },
    };
    const live = () => [routing.enabled, routing.mode, routing.models()];
    const before = live();
    await selectPaintedSave(startDockedReview(f, key));
    f.checkFiles();
    const edited = { ...original, [other]: original[other] + "# another editor\n" };
    fs.writeFileSync(f.paths[other], edited[other]);
    f.input("\r");
    assert.match(f.notices.at(-1), changedText);
    f.checkFiles(edited);
    assert.deepEqual(routing.choices(), unsaved, "a refusal settles nothing");

    const { text } = await selectPaintedSave(startDockedReview(f, key));
    const rows = text.slice(1, -1).map((line) => line.slice(2, -2));
    const firstChange = rows.findLastIndex((line) => line.startsWith("mode:"));
    checkDestination(rows.slice(0, firstChange - 1), f.paths[target]);
    const changes = rows
      .slice(firstChange)
      .map((line) => line.trimEnd())
      .filter(Boolean);
    assert.deepEqual(changes, [
      "mode: lead → supervisor",
      "default preset: team → wide",
      "wide d5: wide/5 → local/new",
      "wide d5 effort: low → high",
      ...(key === "G" ? ["Workspace settings still decide: mode, default preset, wide."] : []),
    ]);
    f.checkFiles(edited);
    f.input("\r");
    assert.deepEqual(f.noticeLevels, ["warning", "info"]);
    f.checkFiles({
      ...edited,
      [target]: original[target]
        .replace("mode: lead", "mode: supervisor")
        .replace("defaultPreset: team", "defaultPreset: wide")
        .replace("wide/5, effort: low", "local/new, effort: high"),
    });
    assert.deepEqual(live(), before, "saving does not reroute this session");
    assert.deepEqual(routing.choices(), key === "G" ? unsaved : { enabled: false, slots: {} });
  });

  test(`${key} cannot confirm after the terminal loses and regains focus`, async (t) => {
    const f = startDockedReview(diskSaveFixture(t), key);
    await selectPaintedSave(f);
    f.input("\x1b[O");
    f.input("\x1b[I");
    f.input("\r");
    await tick();
    f.checkFiles();
    assert.match(f.notices.at(-1), /interrupted.*press G or W to review again/i);
    assert.equal(f.review.handle.getBounds(), undefined);
  });

  for (const [change, reason] of [
    ["edited", changedText],
    ["replaced", changedTarget],
    ["removed", changedTarget],
    ["appeared", changedTarget],
    ["trust withdrawn", key === "W" ? /needs a trusted project/i : changedText],
    ["session changed", /choices changed.*review it again/i],
  ]) {
    test(`${key} refuses a stale selected review (${change})`, async (t) => {
      const f = diskSaveFixture(t);
      const path = f.paths[target];
      const expected = { ...original };
      if (change === "appeared") fs.unlinkSync(path);
      await selectPaintedSave(startDockedReview(f, key));
      if (change === "edited") {
        expected[target] += "# edit\n";
        fs.writeFileSync(path, expected[target]);
      }
      if (change === "replaced") fs.renameSync(path, join(f.location.cwd, "original"));
      if (change === "replaced" || change === "appeared")
        fs.writeFileSync(path, original[target], { flag: "wx" });
      if (change === "removed") {
        fs.unlinkSync(path);
        delete expected[target];
      }
      if (change === "trust withdrawn") f.location.projectTrusted = false;
      if (change === "session changed") f.routing.setMode("manual");
      f.input("\r");
      assert.deepEqual(f.noticeLevels, ["warning"]);
      assert.match(f.notices[0], reason);
      f.checkFiles(expected);
    });
  }
}

test("default Enter, Escape on Save and a clipped review leave both settings files untouched", async (t) => {
  const f = diskSaveFixture(t);
  await paintedReview(startDockedReview(f, "g"));
  f.input("\r");
  f.checkFiles();
  await selectPaintedSave(startDockedReview(f, "w"));
  f.input("\x1b");
  assert.deepEqual(f.notices, []);
  f.checkFiles();
  f.terminal.columns = 41;
  f.paint();
  f.input("g");
  assert.match(f.notices.at(-1), /whole review was not on screen/);
  f.input("\t");
  f.input("\r");
  f.checkFiles();
});

for (const [event, reason] of [
  ["resize", /terminal resized/i],
  ["cover", /whole review was not on screen/i],
  ["approval", /interrupted/i],
  ["Pi dialog", /interrupted.*press G or W to review again/i],
]) {
  test(`a painted Save cannot write after interruption: ${event}`, async (t) => {
    const f = startDockedReview(diskSaveFixture(t), "w");
    const { bounds } = await selectPaintedSave(f);
    if (event === "resize") f.terminal.columns--;
    if (event === "cover") coverReview(t, f, bounds).cover.hide();
    if (event === "approval") {
      showApproval(f.bus, "save");
      closeApproval(f.bus, "save");
    }
    if (event === "Pi dialog") {
      const answer = f.confirm();
      await tick();
      assert(f.shows("Allow fixture?"));
      f.input("\x1b");
      assert.equal(await answer, false);
    }
    f.input("\r");
    await tick();
    assert.match(f.notices.at(-1), reason);
    f.checkFiles();
  });
}

const PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j8yoAAAAASUVORK5CYII=";
for (const [protocol, image, immediate] of [
  ["Kitty", encodeKitty(PIXEL_PNG, { columns: 1, rows: 1 }), true],
  ["iTerm2", encodeITerm2(PIXEL_PNG, { width: 1, height: 1 }), false],
]) {
  test(`Delegation save review refuses ${protocol} images even outside its rectangle`, async (t) => {
    let firstRow;
    const f = dockedSaveFixture(t, { firstTranscriptRow: () => firstRow });
    const view = startDockedReview(f, "g");
    const { bounds } = await selectPaintedSave(view);
    assert(bounds.row > 0, "the image anchor is above the review");
    const rowsOfReview = () => f.tui.getScreenLines().slice(bounds.row, bounds.row + bounds.height);
    const clean = rowsOfReview();
    firstRow = image;
    const writes = f.writes.length;
    f.paint();
    assert.equal(f.writes.length, writes + 1, "Pi wrote a new frame to the terminal");
    assert(f.writes.at(-1).includes(image), "Pi emitted the inline image to the terminal");
    assert(f.tui.getScreenLines()[0].includes(image), "Pi's committed screen contains the image");
    assert.deepEqual(rowsOfReview(), clean, "the selected review text is still identical");

    if (immediate) {
      assert.deepEqual(f.notices, [], "the post-paint check has not yet run");
      f.input("\r");
    } else await tick();
    assert.deepEqual(f.notices, [
      "Not saved: Inline images are on screen. Scroll them out of view, then press G or W again.",
    ]);
    assert.deepEqual(f.noticeLevels, ["warning"]);
    assert.deepEqual(f.saved, [], "the image frame did not authorize any write");
    firstRow = undefined;
    f.paint();
    f.input("\r");
    await tick();
    assert.deepEqual(f.saved, [], "a clean frame does not re-arm the refused review");
    assert.deepEqual(f.noticeLevels, ["warning"], "the warning appeared just once");
  });
}

test("Delegation save review through the dock writes only the reviewed plan", async (t) => {
  const plans = [];
  const f = dockedSaveFixture(t, {
    plan(scope) {
      const plan = {
        ...SAVE_REVIEW,
        scope,
        overridden: scope === "user" ? ["mode", "default preset"] : [],
      };
      plans.push(plan);
      return plan;
    },
  });
  const { saved } = f;
  startDockedReview(f, "g");
  f.input("\r");
  await tick();
  assert.deepEqual(
    plans.map(({ scope }) => scope),
    ["user"],
  );
  assert.deepEqual(saved, [], "the dock must not forward early Enter to write");

  assert.deepEqual(f.noticeLevels, ["warning"]);

  const second = startDockedReview(f, "w");
  await selectPaintedSave(second);
  assert.deepEqual(
    plans.map(({ scope }) => scope),
    ["user", "workspace"],
  );
  assert.deepEqual(saved, [], "a visible selection is still not confirmation");
  f.input("\r");
  f.input("\r");
  await tick();
  assert.equal(saved.length, 1);
  assert.equal(saved[0], plans[1], "the writer received the exact workspace plan that was shown");
  assert.equal(f.notices.at(-1), `Saved to ${SAVE_REVIEW.path}.`);
  assert.deepEqual(f.noticeLevels, ["warning", "info"]);

  const third = startDockedReview(f, "g");
  const { text } = await selectPaintedSave(third);
  assert(
    text.some((row) => row.includes("Workspace settings still decide: mode, default preset.")),
  );
  f.input("\r");
  assert.equal(saved[1], plans[2], "the writer received the exact user plan that was shown");
  assert.equal(
    f.notices.at(-1),
    `Saved to ${SAVE_REVIEW.path}. Workspace settings still decide: mode, default preset.`,
  );
  assert.deepEqual(f.noticeLevels, ["warning", "info", "info"]);
});

test("Delegation saves use warnings for failures and interruption, info for nothing, and no notice for Cancel", async (t) => {
  let outcome = "planning failure";
  const cleanup = `Saved ${SAVE_REVIEW.path}, but close failed (EIO)`;
  const f = fixture(t, {
    manualPaint: true,
    save: {
      plan() {
        if (outcome === "planning failure") throw new Error("Cannot read settings.");
        return outcome === "nothing" ? { ...SAVE_REVIEW, lines: [] } : SAVE_REVIEW;
      },
      write() {
        if (outcome === "cleanup failure")
          return { path: SAVE_REVIEW.path, cleanupWarning: cleanup };
        assert.equal(outcome, "write failure", "canceled reviews must never write");
        throw new Error("The settings changed; review again.");
      },
    },
  });
  assert(f.panels.openDelegation(f.ctx));
  f.paint();
  f.input("g");
  outcome = "nothing";
  f.input("g");
  assert.deepEqual(f.noticeLevels, ["warning", "info"]);
  assert.deepEqual(f.notices, [
    "Not saved: Cannot read settings.",
    `Nothing to save: ${SAVE_REVIEW.path} already starts sessions with these choices.`,
  ]);

  outcome = "cancel";
  const cancel = startDockedReview(f, "g");
  await paintedReview(cancel);
  f.input("\r");
  assert.deepEqual(f.noticeLevels, ["warning", "info"], "default Cancel is quiet");

  const interrupted = startDockedReview(f, "g");
  await selectPaintedSave(interrupted);
  showApproval(f.bus, "save-interruption");
  assert.match(f.notices.at(-1), /review was interrupted.*press G or W/i);
  assert.deepEqual(f.noticeLevels, ["warning", "info", "warning"]);
  closeApproval(f.bus, "save-interruption");

  outcome = "write failure";
  const refused = startDockedReview(f, "g");
  await selectPaintedSave(refused);
  f.input("\r");
  assert.equal(f.notices.at(-1), "The settings changed; review again.");
  assert.deepEqual(f.noticeLevels, ["warning", "info", "warning", "warning"]);

  outcome = "cleanup failure";
  await selectPaintedSave(startDockedReview(f, "g"));
  f.input("\r");
  assert.equal(f.notices.at(-1), `${cleanup}\nWorkspace settings still decide: delegation.mode.`);
  assert.equal(f.noticeLevels.at(-1), "warning");
});
