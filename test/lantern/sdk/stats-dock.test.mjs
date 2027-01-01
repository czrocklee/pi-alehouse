import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { TuiAltScreen, sliceByColumn, stripTerminalSequences } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { isolateFixtureAgentDir } from "../../../scripts/checks/ui-fixture.mjs";
import {
  FOOTER_INDICATOR_CLICK_EVENT,
  HEALTH_INDICATOR,
} from "../../../src/shared/overlay-protocol.mjs";
import { APPROVAL_UI_EVENT } from "../../../src/shared/ui-prompt-observer.mjs";

// Source-loaded owner and real pinned compositor; no terminal or provider IO.
isolateFixtureAgentDir();
const jiti = createJiti(import.meta.url, { fsCache: false });
const { registerStats } = await jiti.import("../../../packages/lantern/stats.ts");
const { applyPanelAppearance, panelAppearance, joinDock, stackedOverlayOptions } =
  await jiti.import("../../../packages/joinery/controls.ts");
const setBorderLabelsEnabled = (borderLabels) => applyPanelAppearance({ borderLabels });
const { createInteractiveTuiReference } = await import(
  new URL(
    "modes/interactive/tui-renderer.js",
    import.meta.resolve("@earendil-works/pi-coding-agent"),
  ).href
);
const KEY = {
  f2: "\x1bOQ",
  esc: "\x1b",
  down: "\x1b[B",
  left: "\x1b[D",
  pageDown: "\x1b[6~",
};

const SESSION = "stats-dock";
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
  const session = new EventEmitter();
  const events = new EventEmitter();
  const subscribe = (emitter) => (name, handler) => {
    emitter.on(name, handler);
    return () => emitter.off(name, handler);
  };
  // Stands in for Pi's editor.
  const editor = {
    render: () => Array.from({ length: terminal.rows }, () => "Transcript"),
    invalidate() {},
    handleInput() {},
    getText: () => "",
    setText() {},
  };
  tui.setLayoutRoot(editor);
  tui.beforeTerminalStart();
  tui.setFocus(editor);
  const { showOverlay } = tui;
  const notices = [];
  const inputs = new Set();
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
      onTerminalInput(listener) {
        const off = tui.addInputListener(listener);
        inputs.add(listener);
        return () => {
          off();
          inputs.delete(listener);
        };
      },
      notify: (message) => notices.push(message),
    },
  };
  registerStats(
    { on: subscribe(session), events: { on: subscribe(events), emit: events.emit.bind(events) } },
    undefined,
    {
      registerCommand(name, spec) {
        assert.equal(name, "alehouse-stats");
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
  const screen = () => {
    tui.doRender();
    return tui.getScreenLines().map(stripTerminalSequences);
  };
  const paint = () => {
    const frame = screen();
    const box = handle?.getBounds();
    assert.ok(box, "Stats has a painted overlay");
    const { row, col, height, width } = box;
    const lines = frame.slice(row, row + height).map((line) => sliceByColumn(line, col, width));
    return { ...box, lines };
  };
  return {
    terminal,
    tui,
    session,
    notices,
    inputs,
    handle: () => handle,
    healthClick() {
      const click = { key: HEALTH_INDICATOR, sessionId: SESSION };
      events.emit(FOOTER_INDICATOR_CLICK_EVENT, click);
      assert.equal(click.handled, true);
    },
    lowerDock(height) {
      const member = joinDock(tui);
      const lower = showOverlay.call(
        tui,
        {
          render() {
            member.measure(height);
            return Array(height).fill("Lower panel");
          },
          invalidate() {},
        },
        stackedOverlayOptions(member, { width: 104, nonCapturing: true }),
      );
      screen();
      return {
        getBounds: () => lower.getBounds(),
        close() {
          lower.hide();
          member.leave();
        },
      };
    },
    /** Run /alehouse-stats and return the notices it gave. */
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
    screen,
    paint,
    pointer,
    click(x, y) {
      pointer(x, y, 0);
      pointer(x, y, 0, true);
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
  assert.deepEqual(await f.open(), [], "/alehouse-stats closes it");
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
  assert.deepEqual(await f.open(), [], "/alehouse-stats closes it");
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

test("approval overflow prevents reopening Stats but leaves an existing pin usable", async (t) => {
  const f = fixture(t);
  f.healthClick();
  f.paint();
  const ids = Array.from({ length: 129 }, (_, i) => `ask-${i}`);
  for (const id of ids) f.approval("open", id);
  for (const id of ids) f.approval("close", id);
  f.click(...point(f.paint(), "Models"));
  const models = f.paint();
  assert.match(models.lines[1], /Model +Req/u);
  f.click(...point(models, "✕"));
  assert.ok(!f.visible());
  assert.match((await f.open()).join("\n"), /too many.*approval/i);
  assert.ok(!f.visible());
});

test("an interrupted Stats view returns passively until explicitly requested", async (t) => {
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
  assert.ok(f.focused() === f.editor);
  assert.deepEqual(await f.open(), []);
  assert.equal(f.focused(), view, "an explicit request refocuses the same pin");
  f.input("\x1b");
  assert.equal(f.visible(), false, "Escape reaches the view again and closes it");
});

function point(box, label) {
  const row = box.lines.findIndex((line) => line.includes(label));
  assert.ok(row >= 0, `Missing ${label}:\n${box.lines.join("\n")}`);
  return [box.col + box.lines[row].indexOf(label), box.row + row];
}

for (const label of ["✕", "Esc close"])
  test(`a Stats ${label} press cannot survive a change of focus`, async (t) => {
    let now = 1_000;
    t.mock.method(Date, "now", () => now);
    const f = fixture(t);
    await f.open();
    const [x, y] = point(f.paint(), label);
    const view = f.focused();
    f.pointer(x, y, 0);
    f.focus(f.editor);
    f.focus(view);
    f.pointer(x, y, 0, true);
    assert(f.visible());
    await Promise.resolve();
    assert.equal(f.focused(), f.editor, "a raw focus return cannot restore the pressed hint");
    assert.deepEqual(await f.open(), []);
    assert.equal(f.focused(), view);
    now += 501;
    f.click(...point(f.paint(), label));
    assert(!f.visible());
  });

for (const label of ["✕", "Esc close", "Models"])
  test(`Stats ignores ${label} under an unpainted dialog, even if it ends before release`, async (t) => {
    let now = 1_000;
    t.mock.method(Date, "now", () => now);
    const f = fixture(t);
    await f.open();
    const [x, y] = point(f.paint(), label);
    const dialog = { render: () => ["Allow?"], invalidate() {}, handleInput() {} };
    f.focus(dialog);
    f.click(x, y);
    assert.equal(f.focused(), dialog);
    now += 501; // An independent press, not protected by the double-click rule.
    f.pointer(x, y, 0);
    f.focus(f.editor);
    f.pointer(x, y, 0, true);
    assert(f.visible());
    assert.match(f.paint().lines[1], /Last main request/u);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(f.focused() === f.editor);
    await f.open();
    assert.deepEqual(point(f.paint(), label), [x, y], "the control is live again after refocus");
    now += 501;
    f.click(x, y);
    if (label === "Models") assert.match(f.paint().lines[1], /Model +Req/u);
    else assert(!f.visible());
  });

for (const [dialog, sessionId] of [
  ["SDK prompt"],
  ["approval", SESSION],
  ["another session's approval", "other"],
]) {
  test(`passive Stats text selection across ${dialog}`, (t) => {
    const f = fixture(t);
    f.healthClick();
    const [x, y] = point(f.paint(), "Last main request");
    f.pointer(x, y, 0);
    f.pointer(x + 6, y, 32);
    assert.ok(f.tui.hasActiveSelection());
    if (sessionId) {
      f.approval("open", "brief", sessionId);
      f.approval("close", "brief", sessionId);
    } else {
      f.session.emit("ui_prompt_start");
      f.session.emit("ui_prompt_end");
    }
    f.pointer(x + 6, y, 0, true);
    assert.equal(f.tui.hasActiveSelection(), sessionId === "other");
  });
}

test("an SDK prompt refreshes an idle Stats pin without redrawing the transcript", (t) => {
  const f = fixture(t);
  f.healthClick();
  f.paint();
  const full = t.mock.method(f.tui, "requestRender");
  const local = t.mock.method(f.tui, "requestViewRender");
  f.session.emit("ui_prompt_start");
  f.session.emit("ui_prompt_end");
  assert.ok(local.mock.callCount() > 0);
  assert.equal(full.mock.callCount(), 0);
});

for (const label of ["Models", "✕"]) {
  for (const interruption of ["SDK prompt", "approval"]) {
    for (const timing of ["before", "during"]) {
      test(`passive Stats rejects a ${label} press ${timing} a brief ${interruption}`, (t) => {
        let now = 1_000;
        t.mock.method(Date, "now", () => now);
        const f = fixture(t);
        const dialog = (phase, id) => {
          if (interruption === "approval") f.approval(phase, id);
          else f.session.emit(phase === "open" ? "ui_prompt_start" : "ui_prompt_end");
        };
        f.healthClick();
        if (timing === "during") dialog("open", "outer");
        const [x, y] = point(f.paint(), label);
        assert.equal(f.focused(), f.editor);
        f.pointer(x, y, 0);
        dialog("open", "brief");
        dialog("close", "brief");
        if (timing === "during") dialog("close", "outer");
        if (timing === "during" || interruption === "approval") f.paint();
        f.pointer(x, y, 0, true);
        assert.ok(f.visible());
        assert.match(f.paint().lines[1], /Last main request/u);
        assert.equal(f.focused(), f.editor);

        now += 501;
        f.pointer(x, y, 0);
        f.approval("open", "foreign", "another-session");
        f.approval("close", "foreign", "another-session");
        f.pointer(x, y, 0, true);
        if (label === "Models") assert.match(f.paint().lines[1], /Model +Req/u);
        else assert.ok(!f.visible());
      });
    }
  }
}

test("health clicks pin and unpin passively; /alehouse-stats focuses the same dock, then closes it", async (t) => {
  const f = fixture(t);
  f.healthClick();
  f.paint();
  assert.equal(f.focused(), f.editor);
  f.healthClick();
  assert.equal(f.visible(), false);
  f.healthClick();
  const overview = f.paint();
  const pinned = f.handle();
  assert.equal(f.focused(), f.editor);
  assert.doesNotMatch(overview.lines.at(-1), /Esc|Tab|↑↓|notes/u);
  f.click(...point(overview, "Models"));
  const models = f.paint();
  assert.match(models.lines[1], /Model +Req/u);
  assert.doesNotMatch(models.lines.at(-1), /Esc|Tab|↑↓|notes/u);
  assert.equal(f.focused(), f.editor);
  assert.deepEqual(await f.open(), []);
  assert.equal(f.handle(), pinned);
  assert.ok(pinned.isFocused());
  const focused = f.paint();
  assert.match(focused.lines[1], /Model +Req/u);
  assert.match(focused.lines.at(-1), /Tab view.*Esc close/u);
  f.input("3");
  assert.match(f.paint().lines[1], /Tool +Calls/u);
  assert.deepEqual(await f.open(), []);
  assert.equal(f.visible(), false);
  assert.equal(f.focused(), f.editor);
});

function assertDock(box, terminal) {
  assert.equal(box.row + box.height, terminal.rows - 1);
  assert.equal(box.col + box.width, terminal.columns);
  assert.match(box.lines[0], /^╭.*╮$/u);
  assert.match(box.lines.at(-1), /^╰.*╯$/u);
}

for (const labels of [true, false]) {
  const placement = labels ? "inlaid" : "inset";
  const title = labels ? 0 : 1;
  const body = labels ? 1 : 3;
  const chrome = 2 * body;

  for (const width of [40, 80])
    test(`Stats double click on Esc back stops at the table (${width}, ${placement})`, async (t) => {
      let now = Date.now();
      t.mock.method(Date, "now", () => now);
      const f = fixture(t, { labels, rows: 32 });
      f.terminal.columns = width + 4;
      await f.open();
      const initial = f.paint();
      assert.equal(initial.width, width);
      const [x, y] = point(initial, "notes");
      f.input("n");
      const [start, row] = point(f.paint(), "Esc back");
      assert.equal(row, y);
      assert.ok(start <= x && x < start + "Esc back".length, "both controls occupy this cell");
      f.click(x, y);
      const table = f.paint();
      assert.match(table.lines.join("\n"), /Esc close/u);
      assert.deepEqual(point(table, "notes"), [x, y]);
      f.click(x, y);
      assert.match(f.paint().lines.join("\n"), /Esc close/u, "second click must not reopen Notes");
      now += 1_000;
      f.click(x, y);
      assert.match(f.paint().lines.join("\n"), /Esc back/u, "a fresh click opens Notes");
    });

  test(`Stats ${placement} title holds the tabs above a stable, content-sized body`, async (t) => {
    const f = fixture(t, { labels });
    await f.open();
    const initial = f.paint();
    assertDock(initial, f.terminal);
    assert.ok(f.handle().isFocused());
    assert.equal(initial.width, 96);
    assert.match(initial.lines[title], /Stats · main session · Overview {2}Models {2}Tools.*○.*✕/u);
    assert.doesNotMatch(initial.lines.join("\n"), /[□▣]|Resize|F2/u);
    assert.match(initial.lines[body], /Time +Main/u);
    assert.ok(initial.height < chrome + 16);
    assert.match(initial.lines.at(-body - 1), /Last event/u, "no padding after the longest table");
    f.input(KEY.f2);
    const unchanged = f.paint();
    assert.doesNotMatch(unchanged.lines.join("\n"), /Resize/u);
    assert.equal(unchanged.height, initial.height);
    f.click(...point(unchanged, "Models"));
    const models = f.paint();
    assert.match(models.lines[body], /Model +Req/u);
    assert.equal(models.height, initial.height);
    f.click(...point(models, "Tab view"));
    const tools = f.paint();
    assert.match(tools.lines[body], /Tool +Calls/u);
    assert.equal(tools.height, initial.height);
    f.input(KEY.left);
    assert.match(f.paint().lines[body], /Model +Req/u);
    f.click(...point(f.paint(), "✕"));
    assert.equal(f.visible(), false);
  });

  test(`Stats shares width and waits for two body rows above a lower dock (${placement})`, async (t) => {
    const f = fixture(t, { labels, rows: 24 });
    const minimum = chrome + 2;
    const lower = f.lowerDock(f.terminal.rows - minimum);
    assert.equal(lower.getBounds().row, minimum - 1);
    f.healthClick();
    assert.doesNotMatch(f.screen().join("\n"), /Stats/u);
    assert.deepEqual(f.notices, []);
    assert.equal(f.focused(), f.editor);
    const pinned = f.handle();
    assert.ok(pinned);
    f.terminal.rows++;
    const box = f.paint();
    assert.equal(f.handle(), pinned);
    assert.equal(f.focused(), f.editor);
    assert.equal(box.width, 104);
    assert.equal(box.col, lower.getBounds().col);
    assert.equal(box.height, minimum);
    assert.equal(box.row + box.height, lower.getBounds().row);
    assert.match(box.lines[body], /Time +Main/u);
    assert.match(box.lines[body + 1], /Busy/u);
    await f.open();
    f.input(KEY.down);
    assert.match(f.paint().lines[body], /Busy/u);
    lower.close();
    const alone = f.paint();
    assertDock(alone, f.terminal);
    assert.equal(alone.width, 96);
    assert.ok(alone.height > minimum);
    f.input(KEY.esc);
    assert.equal(f.visible(), false);
  });

  test(`/alehouse-stats automatically focuses the waiting pin once the ${placement} minimum fits`, async (t) => {
    const f = fixture(t, { labels, rows: 3 });
    assert.ok((await f.open()).join("\n").includes(`needs at least ${chrome + 2} free rows`));
    const pinned = f.handle();
    assert.ok(pinned);
    assert.equal(f.visible(), false);
    assert.equal(f.focused(), f.editor);
    assert.equal(f.inputs.size, 1);
    f.terminal.rows = chrome + 2;
    assert.doesNotMatch(f.screen().join("\n"), /Stats/u, "one body row is not enough");
    f.terminal.rows++;
    const minimum = f.paint();
    assertDock(minimum, f.terminal);
    assert.equal(minimum.height, chrome + 2, "the two body rows take priority over the 75% cap");
    assert.match(minimum.lines[body], /Time +Main/u);
    assert.match(minimum.lines[body + 1], /Busy/u);
    await Promise.resolve();
    assert.equal(f.handle(), pinned);
    assert.ok(pinned.isFocused());
    assert.equal(f.inputs.size, 0);
    assert.equal(f.notices.length, 1);
  });
}

test("an idle clock rolling over a minute does not move the dock", async (t) => {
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
  for (const columns of [42, 40, 24, 20, 19, 17, 12, 8, 5]) {
    f.terminal.columns = columns;
    const { width, lines } = f.paint();
    const text = lines.join("\n");
    assert.equal(width, Math.min(columns, 40));
    assert.match(text, /Esc/u);
    if (columns >= 20) assert.match(text, /tool-0 +(?:1 +)?(?:0 +)?10ms/u);
    else {
      if (columns === 19) assert.match(text, /Enlarge/u);
      assert.doesNotMatch(text, /\d/u);
    }
  }
});

test("Stats follows terminal and appearance changes, keeping tab offsets and paging by the new body", async (t) => {
  const f = fixture(t);
  f.tools(31);
  await f.open();
  assert.equal(f.paint().height, 18, "the longer Tools tab sets the height even on Overview");
  f.input("3");
  const initial = f.paint();
  assert.equal(initial.height, 18, "sixteen visible body rows");
  const tools = initial.lines.slice(1, -1).map((line) => line.match(/tool-\d+/u)?.[0]);
  const firstTool = () => f.paint().lines[1].match(/tool-\d+/u)?.[0];
  for (let i = 0; i < 3; i++) f.input(KEY.down);
  assert.ok(tools[3]);
  assert.equal(firstTool(), tools[3]);
  f.terminal.rows = 15;
  f.terminal.columns = 78;
  const compact = f.paint();
  assertDock(compact, f.terminal);
  assert.equal(compact.width, 74);
  assert.equal(compact.height, 11, "75% cap includes chrome");
  assert.equal(firstTool(), tools[3]);
  f.input(KEY.pageDown);
  assert.ok(tools[12]);
  assert.equal(firstTool(), tools[12], "PageDown advances by nine body rows");
  f.input("1");
  assert.match(f.paint().lines[1], /Time +Main/u);
  f.input("3");
  assert.equal(firstTool(), tools[12]);
  setBorderLabelsEnabled(false);
  const inset = f.paint();
  assertDock(inset, f.terminal);
  assert.equal(inset.height, 11);
  assert.equal(inset.lines[3].match(/tool-\d+/u)?.[0], tools[12]);
  setBorderLabelsEnabled(true);
  assert.equal(firstTool(), tools[12]);
});
