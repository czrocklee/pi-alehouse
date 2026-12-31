import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { UserMessageSelectorComponent } from "@earendil-works/pi-coding-agent";
import { Box, Container, Editor, MouseRegion } from "@earendil-works/pi-tui";
import { joinDock, mountPassiveDock } from "../../../packages/joinery/controls.ts";
import { panelHost } from "../../support/panel-host.mjs";

const { createChatViewport } = await import(
  new URL(
    "modes/interactive/chat-viewport.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);
const editor = (f) => new Editor(f.tui, { borderColor: (text) => text, selectList: {} });
function wrap(Type, child) {
  const parent = new Type();
  parent.addChild(child);
  return parent;
}

function fixture(t, options) {
  const f = panelHost(t, { manualPaint: true, ...options });
  f.tui.setLayoutRoot(
    createChatViewport({
      document: new Container(),
      pendingMessages: new Container(),
      status: new Container(),
      editor: f.mode.editorContainer,
      footer: new Container(),
    }).root,
  );
  const { routing } = f.panels.delegation.source;
  const changes = [];
  t.after(routing.subscribe(() => changes.push(routing.enabled)));
  f.paint();
  return { ...f, changes };
}

for (const [action, read, keys, key] of [
  ["Off", "unfinished", [], "o"],
  ["an effort", "models", ["e"], "\x1b[C"],
  ["a model", "models", ["e", "m"], "\r"],
])
  test(`a popup that opens while Delegation applies ${action} cancels it`, (t) => {
    const models = [{ ref: "local/d1", levels: ["low", "high"] }];
    const f = fixture(t, { models: () => models });
    const { source } = f.panels.delegation;
    assert.equal(f.panels.requestDelegation("command"), undefined);
    f.paint();
    for (const each of keys) {
      f.input(each);
      f.paint();
    }
    const original = source[read];
    let popup;
    source[read] = () => {
      popup ??= f.tui.showOverlay(editor(f), { anchor: "top-left", width: 20 });
      return original();
    };
    f.input(key);
    assert.ok(popup?.isFocused(), "the popup opened during the action");
    assert.deepEqual(f.changes, []);
    source[read] = original;
    popup.hide();
    // The same key works again once the user asks for the panel.
    assert.equal(f.panels.requestDelegation("command"), undefined);
    f.paint();
    f.input(key);
    assert.equal(f.changes.length > 0, true, "the action itself is valid");
  });

for (const [name, parent] of [
  ["nested wrappers", (field) => wrap(Box, new MouseRegion(wrap(Container, field), () => {}))],
  ["opaque view", (field) => ({ render: (width) => field.render(width), invalidate() {} })],
]) {
  test(`Delegation yields to a focused field inside a popup (${name})`, (t) => {
    const f = fixture(t);
    const field = editor(f);
    const popup = f.tui.showOverlay(parent(field), { anchor: "top-left", width: 20 });
    t.after(() => popup.hide());
    f.tui.setFocus(field);
    assert.ok(f.panels.requestDelegation("command"));
    assert.equal(f.tui.overlayStack.length, 1);
    f.input("o");
    assert.equal(field.getText(), "o");
    assert.deepEqual(f.changes, []);
  });
}

for (const trigger of ["command", "title"]) {
  for (const [name, mirror] of [
    ["nested wrappers", (field) => wrap(Box, new MouseRegion(field, () => {}))],
    ["opaque capture", (field) => wrap(Box, field)],
    ["opaque capture with a root mirror", (field) => field],
  ]) {
    test(`a passive mirror cannot authorize Delegation ${trigger} (${name})`, (t) => {
      const f = fixture(t);
      if (trigger === "title") f.toggleDelegation();
      const field = editor(f);
      const root = name.startsWith("opaque")
        ? { render: (width) => field.render(width), invalidate() {} }
        : field;
      const capture = f.tui.showOverlay(root, { anchor: "top-left", width: 20 });
      if (root !== field) f.tui.setFocus(field);
      const copy = f.tui.showOverlay(mirror(field), {
        anchor: "top-right",
        width: 20,
        nonCapturing: true,
      });
      t.after(() => {
        copy.hide();
        capture.hide();
      });
      const count = f.tui.overlayStack.length;
      assert.equal(f.focus(), field);
      if (trigger === "title") f.click(f.at("╭─ Delegation"));
      else assert.ok(f.panels.requestDelegation("command"));
      f.paint();
      f.input("o");
      assert.deepEqual(f.changes, []);
      assert.equal(field.getText(), "o");
      assert.equal(f.tui.overlayStack.length, count);
    });
  }

  test(`raising a capture during ${trigger} vetoes the handoff even with the same field`, (t) => {
    const f = fixture(t);
    if (trigger === "title") f.toggleDelegation();
    const field = editor(f);
    const capture = f.tui.showOverlay(field, { anchor: "top-left", width: 20 });
    // A second visible match has already displaced the capture in the scan.
    const middle = f.tui.showOverlay(wrap(Container, field), { nonCapturing: true, width: 20 });
    let armed = false;
    const passive = f.tui.showOverlay(wrap(Container, field), {
      nonCapturing: true,
      anchor: "top-right",
      width: 20,
      visible() {
        if (armed) {
          armed = false;
          capture.focus();
        }
        return true;
      },
    });
    t.after(() => {
      passive.hide();
      middle.hide();
      capture.hide();
    });
    passive.focus();
    f.tui.setFocus(field);
    const position = trigger === "title" && f.at("Delegation");
    const count = f.tui.overlayStack.length;
    armed = true;
    if (position) f.click(position);
    else assert.ok(f.panels.requestDelegation("command"));
    assert.equal(armed, false);
    f.paint();
    f.input("o");
    assert.equal(field.getText(), "o");
    assert.equal(f.tui.overlayStack.length, count);
    assert.deepEqual(f.changes, []);
  });
}

test("only an explicit Delegation request can renew focus after a raw blur and refocus", async (t) => {
  const f = fixture(t);
  f.toggleDelegation();
  f.paint();
  const panel = f.focus();
  f.tui.setFocus(panel);
  f.paint();
  f.input("o");
  await tick();
  assert.deepEqual(f.editorInputs, ["o"]);
  assert.deepEqual(f.changes, []);
  assert.equal(f.panels.requestDelegation("command"), undefined);
  assert.equal(f.focus(), panel, "the first request restores focus");
  assert.equal(f.panels.requestDelegation("command"), undefined);
  f.paint();
  assert.equal(f.focus(), panel);
  f.input("o");
  assert.deepEqual(f.changes, [false]);
});

function chatFixture(t) {
  const f = fixture(t);
  const chat = editor(f);
  f.mode.editorContainer.clear();
  f.mode.editorContainer.addChild(chat);
  f.tui.setFocus(chat);
  chat.setText("draft");
  f.paint();
  f.toggleDelegation();
  f.paint();
  return { ...f, chat };
}

for (const variant of ["parked", "visible before click", "hidden on focus", "never visible"]) {
  test(`an old popup cannot return the chat draft's keyboard to Delegation (${variant})`, async (t) => {
    const f = chatFixture(t);
    let visible = false;
    const view = { render: () => ["Temporary"], invalidate() {} };
    const popup = f.tui.showOverlay(view, {
      anchor: "top-left",
      width: 16,
      nonCapturing: variant === "never visible",
      visible: () => visible && (variant !== "hidden on focus" || f.focus() !== view),
    });
    t.after(() => popup.hide());
    visible = variant === "visible before click";
    f.click(f.at("draft"));
    assert.equal(f.focus(), f.chat);
    if (variant === "parked") await tick();
    if (variant === "never visible") {
      f.tui.setFocus(view);
      popup.unfocus();
    } else {
      visible = true;
      popup.focus();
      assert(popup.isFocused());
      popup.hide();
    }
    f.paint();
    f.input("o");
    assert.deepEqual(f.changes, []);
    assert.equal(f.chat.getText(), "odraft");
  });
}

test("closing Pi search after a click in chat does not reactivate Delegation", async (t) => {
  const f = chatFixture(t);
  f.input("\x1b[102;6u"); // Ctrl+Shift+F
  f.click(f.at("draft"));
  assert.equal(f.focus(), f.chat);
  f.input("b");
  assert.equal(f.tui.activeSearch.query, "b", "Pi itself returned to search");
  f.input("\x1b");
  assert.equal(f.tui.activeSearch, undefined);
  await tick();
  f.paint();
  f.input("o");
  assert.equal(f.chat.getText(), "odraft");
  assert.deepEqual(f.changes, []);
});

for (const timing of ["before paint", "after paint", "after another overlay closes"]) {
  test(`clicking the chat draft gives it the first key ${timing}`, (t) => {
    const f = chatFixture(t);
    const { chat } = f;
    const old =
      timing === "after another overlay closes" &&
      f.tui.showOverlay({ render: () => ["Temporary"], invalidate() {} }, { nonCapturing: true });
    f.click(f.at("draft"));
    assert.ok(f.focus() === chat);
    if (old) {
      old.focus();
      old.hide();
    }
    if (timing !== "before paint") f.paint();
    f.input("o");
    assert.equal(chat.getText(), "odraft");
    assert.deepEqual(f.changes, []);
    assert.equal(f.panels.requestDelegation("command"), undefined);
    f.paint();
    f.input("o");
    assert.deepEqual(f.changes, [false]);
  });
}

test("a popup return cannot submit an inline selector behind the last dock frame", async (t) => {
  const f = fixture(t);
  f.toggleDelegation();
  f.paint();
  const field = editor(f);
  field.setText("Search field");
  const popup = f.tui.showOverlay(field, { anchor: "top-left", width: 20 });
  field.onSubmit = () => popup.hide();
  t.after(() => popup.hide());
  const point = f.at("Search field");
  const abort = new AbortController();
  t.after(() => abort.abort());
  const answer = f.select("Select item", { signal: abort.signal });
  const selector = f.focus();
  f.click(point);
  assert.equal(f.focus(), field);
  f.input("\r"); // Closes the field. Pi returns to its old preFocus.
  const screen = f.tui.getScreenLines().join("\n");
  assert.match(screen, /Delegation/);
  assert.doesNotMatch(screen, /Select item/);
  f.input("\r");
  await tick();
  assert.ok(f.focus() === selector, "the hidden selector is still awaiting an answer");
  assert(f.shows("Select item"));
  f.input("\r");
  assert.equal(await answer, "First");
});

test("a popup keeps the keyboard whenever another dock opens it during a Delegation request", (t) => {
  // Joinery measures the other dock several times before it hands over the keyboard.
  for (let turn = 1; ; turn++) {
    const f = fixture(t);
    const member = joinDock(f.tui);
    let calls = 0;
    let armed = false;
    let field;
    const view = {
      focused: false,
      invalidate() {},
      render(width) {
        member.measure(1);
        return ["other".padEnd(width)];
      },
    };
    mountPassiveDock(f.tui, view, member, {
      minRows: 1,
      width() {
        if (armed && ++calls === turn) {
          field = editor(f);
          f.tui.showOverlay(field, { anchor: "top-left", width: 20 });
        }
        return 90; // Wider than Delegation, so opening it doesn't resize the column.
      },
    });
    f.paint();
    f.paint();
    armed = true;
    const refusal = f.panels.requestDelegation("command");
    armed = false;
    if (!field) {
      assert(turn > 1, "the request measured the other dock");
      return;
    }
    assert.match(refusal?.message ?? "", /Another view took the keyboard/, `turn ${turn}`);
    f.input("o");
    assert.equal(field.getText(), "o");
    assert.deepEqual(f.changes, []);
  }
});

test("Delegation stays aside while search covers Pi's /fork list", async (t) => {
  const f = fixture(t);
  f.toggleDelegation();
  f.paint();
  let forked;
  const list = new UserMessageSelectorComponent([{ id: "first", text: "First message" }], (id) => {
    forked = id;
  });
  f.mode.showSelector(() => ({ component: list, focus: list.getMessageList() }));
  assert(f.shows("First message"));
  f.input("\x1b[102;6u"); // Ctrl+Shift+F
  assert(!f.shows("╭─ Delegation"));
  f.input("\x1b");
  f.input("\r");
  assert.equal(forked, "first", "the first Enter reaches the list");
});

test("a replacement editor opens Pi input without reviving Delegation", async (t) => {
  const f = fixture(t);
  f.toggleDelegation();
  f.paint();
  let input;
  const replacement = editor(f);
  replacement.handleInput = (key) => {
    if (key === "1") input = f.mode.showExtensionInput("Type a word");
  };
  f.mode.defaultEditor = editor(f);
  f.mode.setCustomEditorComponent(() => replacement);
  f.paint();
  f.input("1");
  assert(f.shows("Type a word"));
  f.input("o");
  assert.deepEqual(f.changes, []);
  f.input("\r");
  assert.equal(await input, "o");
  f.paint();
  await tick();
  assert.ok(f.focus() === replacement);
});

for (const history of ["hidden", "predicate", "prior focus", "hidden on input", "capture"]) {
  test(`nested pickers keep the keyboard across an old overlay (${history})`, async (t) => {
    const f = fixture(t);
    const keys = [];
    const picker = (name) => ({
      render: () => [name],
      invalidate() {},
      handleInput: (key) => keys.push([name, key]),
    });
    const a = picker("First picker");
    const b = picker("Second picker");
    f.toggleDelegation();
    f.paint();
    const prior = history !== "hidden" && history !== "predicate";
    let visible = history !== "predicate";
    const old = f.tui.showOverlay(prior ? picker("Old") : wrap(Container, a), {
      nonCapturing: history !== "capture",
      visible: () => visible,
    });
    if (history === "hidden") old.setHidden(true);
    t.after(() => old.hide());
    f.mode.pushExtensionDialog(a);
    assert(!f.shows("╭─ Delegation"));
    assert.ok(f.panels.requestDelegation("command"));
    f.mode.pushExtensionDialog(b);
    f.paint();
    if (prior) {
      if (!old.isFocused()) old.focus();
      f.paint();
      if (history === "hidden on input") visible = false;
      else old.hide();
    }
    f.paint();
    await tick();
    f.paint();
    f.input("o");
    assert.deepEqual(keys, [["Second picker", "o"]]);
    f.mode.removeExtensionDialog(b);
    f.paint();
    f.input("q");
    assert.deepEqual(keys.at(-1), ["First picker", "q"]);
    f.mode.removeExtensionDialog(a);
    assert(f.shows("╭─ Delegation"));
    await tick();
    f.input("o");
    assert.deepEqual(f.editorInputs, ["o"]);
    assert.deepEqual(f.changes, []);
  });
}
