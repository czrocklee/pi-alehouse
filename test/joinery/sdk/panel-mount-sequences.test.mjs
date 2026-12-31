import assert from "node:assert/strict";
import test from "node:test";
import { Container, TuiAltScreen, stripTerminalSequences } from "@earendil-works/pi-tui";
import {
  interruptPanelFocus,
  joinDock,
  mountOverlay,
  mountPassiveDock,
} from "../../../packages/joinery/controls.ts";

// Mount, focus and paint can interleave in more ways than anyone lists by hand,
// so try every short sequence. Each test keeps its own account of what the user
// asked for and saw, and compares where the next key went.

const noop = () => {};
const sdk = import.meta.resolve("@earendil-works/pi-coding-agent");
const { createChatViewport } = await import(
  new URL("modes/interactive/chat-viewport.js", sdk).href
);

function chat() {
  let input;
  const terminal = {
    columns: 80,
    rows: 14,
    kittyProtocolActive: false,
    start(handler) {
      input = handler;
    },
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
  };
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  const keys = [];
  const view = (title, extra) => ({
    render: () => [title],
    invalidate: noop,
    handleInput: () => keys.push(title),
    ...extra,
  });
  const editor = view("editor", { getText: () => "", setText: noop });
  const slot = new Container();
  slot.addChild(editor);
  tui.setLayoutRoot(
    createChatViewport({
      document: new Container(),
      pendingMessages: new Container(),
      status: new Container(),
      editor: slot,
      footer: view("footer"),
    }).root,
  );
  tui.setFocus(editor);
  tui.start();
  tui.renderNow();
  let popup;
  return {
    tui,
    keys,
    /** Who got this key. */
    press(key) {
      keys.length = 0;
      input(key);
      return [...keys];
    },
    shows: (text) => tui.getScreenLines().some((row) => stripTerminalSequences(row).includes(text)),
    /** A step returns false if it can't happen now, which skips the sequence. */
    steps: {
      "click editor": () => tui.setFocus(editor),
      "open popup"() {
        if (popup) return false;
        popup = tui.showOverlay(view("popup"), { anchor: "top-left", width: 8 });
      },
      "close popup"() {
        if (!popup) return false;
        popup.hide();
        popup = undefined;
      },
    },
  };
}

/** Run `scenario` after `first` and then every sequence of up to `length` steps. */
async function everySequence(scenario, first, length) {
  const failures = [];
  const counts = { ran: 0, remounted: 0 };
  async function extend(sequence, left) {
    const f = chat();
    try {
      const { steps, check, remounted } = scenario(f);
      if (sequence.some((step) => steps[step]() === false)) return;
      const problem = check();
      counts.ran++;
      if (remounted()) counts.remounted++;
      if (problem) failures.push(`${sequence.join(", ")}: ${problem}`);
      if (!left) return;
      // Let Pi drop the frames it scheduled for the stopped hosts.
      if (counts.ran % 100 === 0) await new Promise(setImmediate);
      for (const step of Object.keys(steps)) await extend([...sequence, step], left - 1);
    } finally {
      f.tui.stop({ preserveScreen: true });
    }
  }
  await extend(first, length);
  assert.ok(counts.remounted > 0, "some sequences mount the view again while it closes");
  return { failures, ...counts };
}

/** A view over the whole chat that asks for Enter. */
function coveringView(f) {
  const { tui } = f;
  let live;
  let closing;
  let painted;
  let reopen;
  let remounted = false;
  const view = {
    set focused(value) {
      if (value) return;
      interruptPanelFocus(tui, view);
      const mount = closing ?? live;
      if (mount) mount.interrupted = true;
      if (!closing || reopen === undefined) return;
      const shown = reopen;
      reopen = undefined;
      remounted = true;
      open(shown);
    },
    render: () => Array(tui.terminal.rows).fill("Enter confirm"),
    invalidate: noop,
    handleInput: () => f.keys.push("view"),
  };
  function open(shown) {
    if (live) return false;
    const mount = (live = { shown, interrupted: false });
    mount.handle = mountOverlay(tui, view, { visible: () => mount.shown });
  }
  function reopenOnClose(shown) {
    if (!live || reopen !== undefined) return false;
    reopen = shown;
  }
  function paint() {
    tui.renderNow();
    painted = live?.shown ? live : undefined;
  }
  return {
    steps: {
      ...f.steps,
      open: () => open(true),
      "open out of sight": () => open(false),
      close() {
        if (!live) return false;
        closing = live;
        live = undefined;
        closing.handle.hide();
        closing = undefined;
      },
      "reopen on close": () => reopenOnClose(true),
      "reopen out of sight on close": () => reopenOnClose(false),
      "ask for view"() {
        if (!live) return false;
        live.handle.focus();
        if (live.shown) live.interrupted = false;
      },
      "show or hide"() {
        if (!live) return false;
        live.shown = !live.shown;
      },
      paint,
    },
    remounted: () => remounted,
    check() {
      const interrupted = f.shows("Enter confirm") && painted?.interrupted;
      if (f.press("\r").includes("editor") && interrupted)
        return "Enter submitted the draft under an interrupted view";
      // Dropping keys must end with the frame that made it necessary.
      paint();
      if (!f.shows("Enter confirm") && !f.shows("popup") && f.press("\r").length !== 1)
        return "Enter was still dropped after the view left the screen";
    },
  };
}

/** A dock that only takes keys on request. */
function strictDock(f) {
  const { tui } = f;
  let live;
  let closing;
  let reopen = false;
  let remounted = false;
  let unrequested = false;
  const view = {
    set focused(value) {
      (closing ?? live)?.handle?.onFocusChange(value);
      if (closing && live) live.handle.onFocusChange(value);
      if (value) return;
      if (live) live.requested = false;
      if (!closing || !reopen) return;
      reopen = false;
      remounted = true;
      open();
    },
    render() {
      (live ?? closing).member.measure(3);
      return ["top", "dock", "bottom"];
    },
    invalidate: noop,
    handleInput() {
      if (!live?.handle.isFocused()) return;
      f.keys.push("dock");
      unrequested ||= !live.requested;
    },
  };
  function open() {
    if (live) return false;
    const member = joinDock(tui);
    const layout = { width: 30, restoreAfterInterruption: false };
    live = { member, requested: false, handle: mountPassiveDock(tui, view, member, layout) };
  }
  return {
    steps: {
      ...f.steps,
      open,
      close() {
        if (!live) return false;
        closing = live;
        live = undefined;
        closing.handle.hide();
        closing.member.leave();
        closing = undefined;
      },
      "reopen on close"() {
        if (!live || reopen) return false;
        reopen = true;
      },
      "ask for dock"() {
        if (!live) return false;
        live.handle.focus();
        live.requested = live.handle.isFocused();
      },
      "focus without asking"() {
        if (!live) return false;
        tui.setFocus(view);
      },
      paint: () => tui.renderNow(),
    },
    remounted: () => remounted,
    check() {
      const got = f.press("x");
      if (unrequested) return "the dock took a key nobody meant for it";
      if (got.length !== 1) return `the key reached ${got.length} views`;
    },
  };
}

const shown = ["open", "paint"];
for (const [when, first, length] of [
  ["opening it", shown, 3],
  // The old mount must not take the new one's guard with it. That only shows
  // once the new one has been used, painted and interrupted in turn.
  ["asking for it again", [...shown, "reopen on close", "close", "ask for view"], 2],
])
  test(`no short sequence after ${when} submits a draft under an interrupted view or keeps Enter from chat`, async (t) => {
    const { failures, ran } = await everySequence(coveringView, first, length);
    t.diagnostic(`${ran} sequences`);
    assert.deepEqual(failures.slice(0, 10), [], `${failures.length} of ${ran} sequences failed`);
  });

test("no short sequence loses a key or gives it to a dock the user didn't ask for", async (t) => {
  const first = ["open", "paint", "ask for dock"];
  const { failures, ran } = await everySequence(strictDock, first, 4);
  t.diagnostic(`${ran} sequences`);
  assert.deepEqual(failures.slice(0, 10), [], `${failures.length} of ${ran} sequences failed`);
});
