import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { TuiAltScreen, sliceByColumn, stripTerminalSequences } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";
import { APPROVAL_UI_EVENT } from "../../../src/shared/ui-prompt-observer.mjs";

// Source-loaded owner and real pinned compositor; no terminal or provider IO.
isolateFixtureAgentDir();
const jiti = createJiti(import.meta.url, { fsCache: false });
const { registerStats } = await jiti.import("../../../packages/lantern/stats.ts");
const { applyPanelAppearance, panelAppearance } = await jiti.import(
  "../../../packages/joinery/controls.ts",
);
const setBorderLabelsEnabled = (borderLabels) => applyPanelAppearance({ borderLabels });
const { createInteractiveTuiReference } = await import(
  new URL(
    "modes/interactive/tui-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);
const KEY = {
  f2: "\x1bOQ",
  enter: "\r",
  esc: "\x1b",
  up: "\x1b[A",
  down: "\x1b[B",
  left: "\x1b[D",
  pageDown: "\x1b[6~",
};

const SESSION = "stats-resize";
const HELD = /Answer the open dialog to see the full panel\.$/u;

function fixture(
  t,
  { labels = true, rows = 72, startupPrompt = false, startupApprovals = [] } = {},
) {
  const previousAppearance = panelAppearance();
  setBorderLabelsEnabled(labels);
  const terminal = { columns: 140, rows, write() {}, hideCursor() {} };
  const tui = new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
  tui.requestRender = () => {};
  tui.requestViewRender = () => {};
  tui.setLayoutRoot({
    render: () => Array.from({ length: terminal.rows }, () => "Transcript"),
    invalidate() {},
  });
  tui.beforeTerminalStart();
  const session = new EventEmitter();
  const events = new EventEmitter();
  const subscribe = (emitter) => (name, handler) => {
    emitter.on(name, handler);
    return () => emitter.off(name, handler);
  };
  // Stands in for Pi's editor.
  const editor = {
    render: () => [],
    invalidate() {},
    handleInput() {},
    getText: () => "",
    setText() {},
  };
  tui.setFocus(editor);
  const { showOverlay } = tui;
  const notices = [];
  let handle, command;
  tui.showOverlay = (component, options) => (handle = showOverlay.call(tui, component, options));
  const host = createInteractiveTuiReference(() => tui);
  const text = (_tone, value) => value;
  const ctx = {
    mode: "tui",
    hasUI: true,
    sessionManager: { getSessionId: () => SESSION },
    ui: {
      theme: { fg: text, bg: text, bold: (value) => value },
      setWidget: (_key, factory) => factory?.(host),
      setStatus() {},
      notify: (message) => notices.push(message),
    },
  };
  registerStats(
    { on: subscribe(session), events: { on: subscribe(events), emit: events.emit.bind(events) } },
    undefined,
    {
      registerCommand(name, spec) {
        assert.equal(name, "stats");
        command = spec;
      },
    },
  );
  if (startupPrompt) session.emit("ui_prompt_start");
  // As an earlier extension's session_start handler would.
  for (const requestId of startupApprovals)
    events.emit(APPROVAL_UI_EVENT, { sessionId: SESSION, requestId, phase: "open" });
  session.emit("session_start", {}, ctx);
  t.after(() => {
    session.emit("session_shutdown", {});
    applyPanelAppearance(previousAppearance);
    tui.beforeTerminalStop({});
    tui.afterTerminalStop({ preserveScreen: true });
  });

  const input = (key) => tui.handleTerminalInput(key);
  const pointer = (x, y, button, release = false) =>
    input(`\x1b[<${button};${x + 1};${y + 1}${release ? "m" : "M"}`);
  const paint = () => {
    tui.doRender();
    const box = handle?.getBounds();
    assert.ok(box, "Stats has a painted overlay");
    const { row, col, height, width } = box;
    const lines = tui
      .getScreenLines()
      .slice(row, row + height)
      .map((line) => sliceByColumn(stripTerminalSequences(line), col, width));
    return { ...box, lines };
  };
  return {
    terminal,
    session,
    events,
    /** Run /stats and return the notices it gave. */
    async open() {
      const before = notices.length;
      await command.handler("", ctx);
      return notices.slice(before);
    },
    approval(phase, requestId, sessionId = SESSION) {
      events.emit(APPROVAL_UI_EVENT, { sessionId, requestId, phase });
    },
    visible: () => tui.hasOverlay(),
    editor,
    focus: (component) => tui.setFocus(component),
    focused: () => tui.getFocusedComponent(),
    input,
    paint,
    pointer,
    click(x, y) {
      pointer(x, y, 0);
      pointer(x, y, 0, true);
    },
    beginResize() {
      input(KEY.f2);
      const editing = paint();
      assert.match(editing.lines.join("\n"), /Resize/u);
      assert.match(editing.lines[0], /^╔═.*╗$/u);
      assert.match(editing.lines.at(-1), /^╚═+╝$/u, "only the keys that work now");
      assert.doesNotMatch(editing.lines.join("\n"), /Esc close/u);
      const tabY = labels ? 1 : 3;
      assert.match(editing.lines[tabY], /^║.*║$/u);
      assert.match(editing.lines[tabY + 1], /^╟─.*╢$/u);
      return editing;
    },
    tools(count) {
      session.emit("agent_start", {});
      for (let i = 0; i < count; i++) {
        const toolCallId = `call-${i}`;
        session.emit("tool_execution_start", { toolCallId, toolName: `tool-${i}` });
        session.emit("tool_execution_end", { toolCallId, isError: false, durationMs: 10 });
      }
      session.emit("agent_settled", {});
    },
  };
}

test("Stats inherits a startup prompt, ignores a late start, and refuses opens during the next live span", async (t) => {
  const f = fixture(t, { startupPrompt: true });
  assert.match((await f.open()).join("\n"), HELD);
  assert.equal(f.visible(), false, "an already-active prompt blocks opening at attachment");
  f.session.emit("ui_prompt_end");
  f.session.emit("ui_prompt_end"); // A different prompt whose start is late.
  assert.deepEqual(await f.open(), []);
  assert.equal(f.visible(), true, "an already-ended prompt does not block Stats");
  f.session.emit("ui_prompt_start");
  assert.equal(f.visible(), true, "late start does not close Stats");

  f.session.emit("ui_prompt_start");
  f.session.emit("ui_prompt_start");
  assert.equal(f.visible(), true, "a prompt span does not close an open view");
  assert.deepEqual(await f.open(), [], "/stats closes it");
  assert.equal(f.visible(), false);
  f.session.emit("ui_prompt_end");
  assert.match((await f.open()).join("\n"), HELD);
  assert.equal(f.visible(), false, "another observed span still refuses an open");
  f.session.emit("ui_prompt_end");
  await f.open();
  assert.equal(f.visible(), true);
});

test("Stats keeps approval-ui settlement separate from SDK prompt holds after replacement", async (t) => {
  const old = fixture(t, { startupPrompt: true });
  const [staleStart] = old.session.listeners("ui_prompt_start");
  const [staleEnd] = old.session.listeners("ui_prompt_end");
  old.session.emit("session_shutdown");
  assert.equal(old.session.listenerCount("ui_prompt_start"), 0);
  assert.equal(old.session.listenerCount("ui_prompt_end"), 0);
  const f = fixture(t); // Pi creates a fresh factory and event source on replacement.
  assert.deepEqual(await f.open(), []);
  staleStart(); // Simulate delivery through a retired Pi dispatch snapshot.
  assert.equal(f.visible(), true, "old prompt state cannot close the replacement's Stats");

  f.approval("close", "never-opened");
  f.approval("open", "elsewhere", "another-session");
  assert.equal(
    f.visible(),
    true,
    "a close without a dialog, or another session's, changes nothing",
  );
  f.approval("open", "served-child");
  assert.equal(f.visible(), true, "an approval report does not close an open view");
  assert.deepEqual(await f.open(), [], "/stats closes it");
  assert.match((await f.open()).join("\n"), HELD);
  assert.equal(
    f.visible(),
    false,
    "an open approval dialog holds Stats before SDK prompt delivery",
  );
  f.session.emit("ui_prompt_start");
  f.approval("close", "served-child");
  staleEnd();
  assert.match((await f.open()).join("\n"), HELD);
  assert.equal(
    f.visible(),
    false,
    "neither the approval's close nor an old end releases the new SDK hold",
  );
  f.session.emit("ui_prompt_end");
  assert.deepEqual(await f.open(), []);
  assert.equal(f.visible(), true, "both independent holds are now settled");
});

test("an approval dialog that opened before Stats bound its session still holds it", async (t) => {
  const f = fixture(t, { startupApprovals: ["early"] });
  assert.match((await f.open()).join("\n"), HELD);
  assert.equal(f.visible(), false);
  f.approval("close", "early");
  assert.deepEqual(await f.open(), []);
  assert.equal(f.visible(), true);
});

for (const early of [false, true])
  for (const overflow of [false, true])
    test(`Stats sees 128 approvals and ${overflow ? "one more" : "a duplicate"} ${early ? "before" : "after"} binding`, async (t) => {
      const ids = Array.from({ length: 128 }, (_, i) => `ask-${i}`);
      const opens = [...ids, overflow ? "extra" : ids[0]];
      const f = fixture(t, { startupApprovals: early ? opens : [] });
      if (!early) for (const id of opens) f.approval("open", id);
      for (const id of ids) f.approval("close", id);
      const notices = await f.open();
      assert.equal(f.visible(), !overflow);
      if (overflow) {
        assert.match(notices.join("\n"), /too many.*approval/i);
        f.approval("close", "extra");
        await f.open();
        assert.equal(f.visible(), false, "a lost ID cannot be matched safely");
      }
    });

test("an open Stats view steps aside while a dialog has the keyboard, and has it again after", async (t) => {
  const f = fixture(t);
  assert.deepEqual(await f.open(), []);
  f.paint();
  const view = f.focused();
  // Pi shows a dialog in the editor's place: it takes the keyboard at once.
  f.focus({ render: () => ["Allow?"], invalidate() {}, handleInput() {} });
  f.input("\x1b");
  assert.equal(f.visible(), false, "the view stepped aside");
  f.focus(f.editor);
  assert.equal(f.visible(), true, "and is back once the dialog ends");
  f.paint();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.focused(), view, "with the keyboard");
  f.input("\x1b");
  assert.equal(f.visible(), false, "Escape reaches the view again and closes it");
});

for (const label of ["✕", "Esc close"])
  test(`a Stats ${label} press cannot survive a change of focus`, async (t) => {
    let now = 1_000;
    t.mock.method(Date, "now", () => now);
    const f = fixture(t);
    await f.open();
    const box = f.paint();
    const view = f.focused();
    const row = box.lines.findIndex((line) => line.includes(label));
    assert(row >= 0);
    const x = box.col + box.lines[row].indexOf(label);
    const y = box.row + row;
    f.pointer(x, y, 0);
    f.focus(f.editor);
    f.focus(view);
    f.pointer(x, y, 0, true);
    assert(f.visible());
    f.paint();
    now += 501;
    f.click(x, y);
    assert(!f.visible());
  });

for (const label of ["✕", "Esc close", "Models"])
  test(`Stats ignores ${label} under an unpainted dialog, even if it ends before release`, async (t) => {
    let now = 1_000;
    t.mock.method(Date, "now", () => now);
    const f = fixture(t);
    await f.open();
    const box = f.paint();
    const row = box.lines.findIndex((line) => line.includes(label));
    assert(row >= 0);
    const x = box.col + box.lines[row].indexOf(label);
    const y = box.row + row;
    const dialog = { render: () => ["Allow?"], invalidate() {}, handleInput() {} };
    f.focus(dialog);
    f.click(x, y);
    assert.equal(f.focused(), dialog);
    now += 501; // An independent press, not protected by the double-click rule.
    f.pointer(x, y, 0);
    f.focus(f.editor);
    f.pointer(x, y, 0, true);
    assert(f.visible());
    assert.match(f.paint().lines[3], /Last main request/u);
    now += 501;
    f.click(x, y);
    if (label === "Models") assert.match(f.paint().lines[3], /Model +Req/u);
    else assert(!f.visible());
  });

function assertCentered(box, terminal) {
  assert.equal(box.row, Math.floor((terminal.rows - box.height) / 2));
  assert.equal(box.col, Math.floor((terminal.columns - box.width) / 2));
}

function assertFrame(box) {
  assert.equal(box.lines.length, box.height);
  assert.match(box.lines[0], /^╭/);
  assert.match(box.lines.at(-1), /^╰.*╯$/);
}

const dimensions = ({ width, height }) => ({ width, height });

for (const labels of [true, false])
  for (const width of [40, 80])
    test(`Stats double click on Esc back stops at the table (${width}, ${labels ? "inlaid" : "inset"})`, async (t) => {
      let now = Date.now();
      t.mock.method(Date, "now", () => now);
      const f = fixture(t, { labels, rows: 32 });
      f.terminal.columns = width + 2;
      await f.open();
      const initial = f.paint();
      f.click(initial.col + initial.width - 6, initial.row + (labels ? 0 : 1));
      assert.equal(f.paint().width, width);
      f.input("n");
      const notes = f.paint();
      const y = notes.lines.findIndex((line) => line.includes("Esc back"));
      assert.ok(y >= 0, notes.lines.join("\n"));
      const x = notes.lines[y].indexOf("Esc back");
      const click = () => f.click(notes.col + x, notes.row + y);
      click();
      const table = f.paint();
      assert.match(table.lines.join("\n"), /Esc close/u);
      assert.equal(table.lines[y].slice(x, x + 5), "notes");
      click();
      assert.match(f.paint().lines.join("\n"), /Esc close/u, "second click must not reopen Notes");
      now += 1_000;
      click();
      assert.match(f.paint().lines.join("\n"), /Esc back/u, "a fresh click opens Notes");
    });

test("centered Stats keyboard resize fills the requested height and reopens at its natural size", async (t) => {
  // Automatic width includes elapsed time. Keep the same content on both
  // opens: crossing a digit boundary under CI load legitimately adds a cell.
  t.mock.method(performance, "now", () => 1_000);
  const f = fixture(t);
  await f.open();
  const initial = f.paint();
  assertFrame(initial);
  assertCentered(initial, f.terminal);
  assert.match(initial.lines[0], /□.*✕/u);
  assert.doesNotMatch(initial.lines[0], /≡|Resize/u);
  assert.ok(initial.height < Math.floor(f.terminal.rows * 0.75), "auto height hugs content");
  assert.ok(initial.width < Math.floor(f.terminal.columns * 0.85), "auto width hugs tables");

  assert.deepEqual(dimensions(f.beginResize()), dimensions(initial));
  f.input("l");
  f.input("j");
  f.input("j");
  const preview = { width: initial.width + 2, height: initial.height + 4 };
  assert.deepEqual(dimensions(f.paint()), preview, "letter keys adjust without Enter");
  f.input("z");
  const maximized = f.paint();
  assert.deepEqual(dimensions(maximized), { width: 138, height: 70 });
  assert.match(maximized.lines[0], /Resize/u, "maximize is still a keyboard preview");
  f.input("z");
  const restored = f.paint();
  assert.deepEqual(dimensions(restored), preview, "z restores the previous preview");
  assert.match(restored.lines[0], /Resize/u);
  f.input(KEY.enter);
  const grown = f.paint();
  assert.deepEqual(dimensions(grown), preview);
  assert.doesNotMatch(grown.lines[0], /Resize/u);
  assertCentered(grown, f.terminal);
  assertFrame(grown);
  f.input("3");
  const tools = f.paint();
  assert.match(tools.lines[3], /│ Tool +Calls/);
  assert.deepEqual(dimensions(tools), dimensions(grown));
  assert.match(tools.lines.at(-2), /^│ +│$/, "short tab paints padding inside the box");

  f.beginResize();
  f.input(KEY.left);
  assert.equal(f.paint().width, grown.width - 2);
  f.input(KEY.f2);
  const reverted = f.paint();
  assert.deepEqual(dimensions(reverted), dimensions(grown), "F2 reverts the preview");
  assert.doesNotMatch(reverted.lines[0], /Resize/u);
  f.input(KEY.esc);
  assert.equal(f.visible(), false, "Escape still closes Stats outside resize mode");
  await f.open();
  assert.deepEqual(dimensions(f.paint()), dimensions(initial), "a reopened Stats starts automatic");
});

test("an idle clock rolling over a minute does not move the centered frame", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const f = fixture(t, { labels: false, rows: 30 });
  f.terminal.columns = 93;
  await f.open();
  const clock = (time, expected) => {
    now = time;
    const { lines, row, col, width, height } = f.paint();
    assert.match(lines.join("\n"), expected);
    return { row, col, width, height };
  };
  const before = clock(59_000, /Idle +59s/u);
  assert.deepEqual(clock(60_000, /Idle +1m00s/u), before);
  assert.deepEqual(clock(36_000_000, /Idle +10h00m/u), before);
});

test("Pi clamping below the automatic minimum never leaves a fragment of a tool time", async (t) => {
  const f = fixture(t);
  f.tools(1);
  await f.open();
  f.input("3");
  for (const columns of [40, 24, 20, 17, 12, 8, 5]) {
    f.terminal.columns = columns;
    const { width, lines } = f.paint();
    const text = lines.join("\n");
    assert.equal(width, columns, `Pi clamped to ${columns}`);
    assert.match(text, /Esc/u);
    if (columns >= 20) assert.match(text, /tool-0 +(?:1 +)?(?:0 +)?10ms/u);
    else assert.doesNotMatch(text, /\d/u);
  }
});

test("short inset frames explain how to expand and keep a live Esc", async (t) => {
  const f = fixture(t, { labels: false });
  for (const rows of [3, 5, 7, 8, 10]) {
    f.terminal.rows = rows;
    await f.open();
    const { lines, row, col } = f.paint();
    assert.match(lines.join("\n"), /Enlarge/u, `height ${rows}`);
    const y = lines.findIndex((line) => line.includes("Esc"));
    assert.notEqual(y, -1, lines.join("\n"));
    f.click(col + lines[y].indexOf("Esc"), row + y);
    assert.equal(f.visible(), false, `click at height ${rows}`);
  }
});

test("centered Stats corner drag, maximize/restore and inset close use live painted geometry", async (t) => {
  const f = fixture(t, { labels: false });
  await f.open();
  const initial = f.paint();
  assert.equal(initial.lines[1][initial.width - 6], "□");
  assert.doesNotMatch(initial.lines[1], /≡|Resize/u);
  assert.equal(initial.lines.at(-1).at(-1), "╯", "ordinary corners serve as drag targets");
  const right = initial.col + initial.width - 1;
  const bottom = initial.row + initial.height - 1;
  f.pointer(right, bottom, 0);
  const held = f.paint();
  assert.deepEqual(dimensions(held), dimensions(initial));
  assert.match(held.lines[0], /^╭─.*╖$/u);
  assert.match(held.lines[1], /^│.*✕.*║$/u);
  assert.match(held.lines[2], /^├─.*╢$/u);
  assert.match(held.lines[3], /^│ Overview {2}Models {2}Tools .*║$/u);
  assert.match(held.lines[4], /^├─.*╢$/u);
  assert.match(held.lines.at(-3), /^├─.*╢$/u);
  assert.match(held.lines.at(-2), /^│.*Esc.*║$/u);
  assert.match(held.lines.at(-1), /^╘═.*═╝$/u);
  f.pointer(right + 3, bottom + 3, 32);
  const preview = f.paint();
  assert.match(preview.lines.at(-1), /^╘═.*═╝$/u);
  f.pointer(right + 3, bottom + 3, 0, true);
  const manual = f.paint();
  assert.ok(manual.width > initial.width && manual.height > initial.height);
  assertCentered(manual, f.terminal);
  assertFrame(manual);
  const editing = f.beginResize();
  assert.match(editing.lines[1], /^║.*Resize.*║$/u);
  f.input(KEY.esc);
  assert.deepEqual(dimensions(f.paint()), dimensions(manual));

  f.click(manual.col + manual.width - 6, manual.row + 1);
  const fullscreen = f.paint();
  assert.deepEqual(dimensions(fullscreen), { width: 138, height: 70 });
  assertCentered(fullscreen, f.terminal);
  assert.equal(fullscreen.lines[1][fullscreen.width - 6], "▣");

  f.terminal.columns = 62;
  f.terminal.rows = 20;
  const clamped = f.paint();
  assert.deepEqual(dimensions(clamped), { width: 60, height: 18 });
  assertCentered(clamped, f.terminal);
  assertFrame(clamped);

  f.terminal.rows = 6;
  const tiny = f.paint();
  assert.equal(tiny.height, 4, "compact fallback still paints the bounded user height");
  assertFrame(tiny);
  assert.doesNotMatch(tiny.lines.join("\n"), /[≡□▣✕]/, "tiny fallback has no invisible targets");
  f.terminal.columns = 140;
  f.terminal.rows = 72;
  const max = f.paint();
  f.click(max.col + max.width - 6, max.row + 1);
  const restored = f.paint();
  assert.deepEqual(dimensions(restored), dimensions(manual));
  f.click(restored.col + restored.width - 4, restored.row + 1);
  assert.equal(f.visible(), false, "the inset close glyph still closes the resized overlay");
});

for (const labels of [true, false]) {
  const placement = labels ? "border" : "inset";
  const titleY = labels ? 0 : 1;
  const tabY = labels ? 1 : 3;

  test(`double-clicking ${placement} resize undo never dismisses Stats`, async (t) => {
    const f = fixture(t, { labels, rows: 40 });
    await f.open();
    const before = f.paint();
    f.beginResize();
    f.input("Z");
    const full = f.paint();
    const undo = full.lines[titleY].indexOf("Esc undo");
    assert(undo >= 0 && full.row + titleY < before.row);
    const click = () => f.click(full.col + undo, full.row + titleY);
    click();
    assert.equal(f.paint().row, before.row);
    click();
    assert(f.visible());
  });

  test(`narrow centered Stats keeps its ${placement} title and controls at 42 and 40 columns`, async (t) => {
    const f = fixture(t, { labels, rows: 40 });
    f.terminal.columns = 50; // The automatic 85% cap is 42 columns.
    await f.open();
    const checkTitle = (box, width) => {
      assertFrame(box);
      assertCentered(box, f.terminal);
      assert.equal(box.width, width);
      const title = box.lines[titleY];
      assert.equal(
        title.slice(labels ? 3 : 2, width - 7).replace(/[ ─]+$/u, ""),
        "Stats · main session",
      );
      assert.equal(title[width - 6], "□");
      assert.equal(title[width - 4], "✕");
    };
    checkTitle(f.paint(), 42);
    f.beginResize();
    f.input(KEY.left);
    f.input(KEY.enter);
    const narrow = f.paint();
    checkTitle(narrow, 40);

    if (labels) {
      // The visible rule after the short title is still a top-edge handle,
      // even where the unabridged title would have occupied the row.
      const rule = narrow.lines[titleY].indexOf("─", 3);
      assert.ok(rule >= 3 && rule < narrow.width - 7);
      f.pointer(narrow.col + rule, narrow.row + titleY, 0);
      assert.match(f.paint().lines[titleY], /^╒═/u);
      f.pointer(narrow.col + rule, narrow.row + titleY, 0, true);
    }
    f.click(narrow.col + narrow.width - 6, narrow.row + titleY);
    const maximized = f.paint();
    assert.equal(maximized.lines[titleY][maximized.width - 6], "▣");
    f.click(maximized.col + maximized.width - 6, maximized.row + titleY);
    const restored = f.paint();
    checkTitle(restored, 40);
    f.click(restored.col + restored.width - 4, restored.row + titleY);
    assert.equal(f.visible(), false);
  });

  test(`centered Stats keeps one body row at the ${placement} resize minimum`, async (t) => {
    const f = fixture(t, { labels, rows: 40 });
    await f.open();
    f.paint();
    f.beginResize();
    for (let i = 0; i < 16; i++) f.input(KEY.up);
    f.input(KEY.enter);
    const minimum = labels ? 5 : 9;
    const box = f.paint();
    assertFrame(box);
    assert.equal(box.height, minimum);
    assert.match(box.lines[tabY], /Overview {2}Models {2}Tools/u);
    assert.match(box.lines[tabY + 1], /^├─+┤$/u);
    assert.match(box.lines[tabY + 2], /Time +Main\b/u);
    f.input(KEY.down);
    assert.match(f.paint().lines[tabY + 2], /Busy/u, "the single body row still scrolls");

    f.terminal.rows = minimum + 2;
    assert.equal(f.paint().height, minimum);
    assert.equal(f.beginResize().height, minimum, "resize works at the terminal height limit");
  });
}

test("mounted Stats adapts a five-row manual size to inset labels and restores it on switch back", async (t) => {
  const f = fixture(t, { rows: 40 });
  await f.open();
  f.paint();
  f.beginResize();
  for (let i = 0; i < 16; i++) f.input(KEY.up);
  f.input(KEY.enter);
  const bordered = f.paint();
  assert.equal(bordered.height, 5);

  setBorderLabelsEnabled(false);
  const inset = f.paint();
  assertFrame(inset);
  assertCentered(inset, f.terminal);
  assert.equal(inset.height, 9, "inset bands still leave room for the normal tab and body rows");
  assert.equal(inset.lines[1][inset.width - 6], "□");
  assert.equal(inset.lines[1][inset.width - 4], "✕");
  assert.match(inset.lines[3], /Overview {2}Models {2}Tools/u);
  assert.match(inset.lines[4], /^├─+┤$/u);
  assert.match(inset.lines[5], /Time +Main\b/u);
  assert.match(
    inset.lines[6],
    /^├─+┤$/u,
    "the footer band immediately follows the single body row",
  );

  f.input(KEY.f2);
  assert.match(f.paint().lines[1], /^║.*Resize.*║$/u);
  f.input(KEY.esc);
  assert.deepEqual(dimensions(f.paint()), dimensions(inset));
  f.click(inset.col + inset.width - 6, inset.row + 1);
  const maximized = f.paint();
  assert.ok(maximized.height > inset.height);
  assert.equal(maximized.lines[1][maximized.width - 6], "▣");
  f.click(maximized.col + maximized.width - 6, maximized.row + 1);
  assert.deepEqual(dimensions(f.paint()), dimensions(inset));

  setBorderLabelsEnabled(true);
  const restored = f.paint();
  assertFrame(restored);
  assert.deepEqual(dimensions(restored), dimensions(bordered), "the inset minimum is not stored");
  assert.match(restored.lines[1], /Overview {2}Models {2}Tools/u);
  assert.match(restored.lines[3], /Time +Main\b/u);
});

test("vertical Stats resize keeps the full width of a 40-column automatic frame", async (t) => {
  const f = fixture(t, { rows: 40 });
  f.terminal.columns = 40;
  await f.open();
  const initial = f.paint();
  assert.equal(initial.width, 40);
  assertCentered(initial, f.terminal);

  f.beginResize();
  f.input("j");
  assert.deepEqual(dimensions(f.paint()), { width: initial.width, height: initial.height + 2 });
  f.input(KEY.esc);
  assert.deepEqual(dimensions(f.paint()), dimensions(initial));

  const x = initial.col + 1;
  const y = initial.row + initial.height - 1;
  f.pointer(x, y, 0);
  f.pointer(x, y + 2, 32);
  const dragged = { width: initial.width, height: initial.height + 4 };
  assert.deepEqual(dimensions(f.paint()), dragged);
  f.pointer(x, y + 2, 0, true);
  assert.deepEqual(dimensions(f.paint()), dragged);
});

test("Stats preserves scroll offset and uses the resized viewport for page navigation", async (t) => {
  const f = fixture(t, { rows: 80 });
  f.tools(31);
  await f.open();
  f.input("3");
  const body = (box) => box.lines.slice(3, -1).map((line) => line.slice(0, -2).trimEnd());
  const all = body(f.paint()); // Every row fits at this height.
  const total = all.length;
  f.terminal.rows = 40;
  const initial = f.paint();
  assert.equal(initial.height, 30, "automatic height retains the 75% cap");
  /** How many rows of the text the last painted one is from its start. */
  const range = (box) => [all.indexOf(body(box).at(-1)) + 1, total];
  const [end] = range(initial);
  assert.equal(end, 26, "four rows of chrome lie outside the body");
  f.input(KEY.down);
  f.input(KEY.down);
  f.input(KEY.down);
  const scrolled = f.paint();
  assert.deepEqual(range(scrolled), [end + 3, total]);
  const x = scrolled.col + 1;
  const y = scrolled.row + scrolled.height - 1;
  f.pointer(x, y, 0);
  const held = f.paint();
  assert.match(held.lines.at(-1), /^╘═.*══.*═╛$/u);
  assert.deepEqual(range(held), [end + 3, total]);
  f.pointer(x, y, 0, true);
  assertFrame(f.paint());

  f.beginResize();
  for (let i = 0; i < 6; i++) f.input(KEY.up);
  f.input(KEY.enter);
  const compact = f.paint();
  assertFrame(compact);
  assert.equal(compact.height, 18);
  assert.deepEqual(range(compact), [17, total], "the existing three-row offset fits the new body");
  f.input(KEY.pageDown);
  assert.deepEqual(range(f.paint()), [31, total], "PageDown moves by the new fourteen-row body");
});
