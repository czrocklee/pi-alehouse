import assert from "node:assert/strict";
import test from "node:test";
import { initTheme } from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  isKittyProtocolActive,
  KeybindingsManager,
  setKeybindings,
  setKittyProtocolActive,
  stripTerminalSequences,
  TUI_KEYBINDINGS,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { AgentsPanel } from "../../../dist/packages/steward/ui/agents-panel.js";
import {
  USER_STEER_MAX_UNITS,
  userSteerLead,
  requestUserSteer,
} from "../../../dist/packages/hearth/runtime/user-steer.js";
import { plainTheme as theme } from "../../support/detail-fixture.mjs";
import { actionView } from "../detail-action-view.mjs";

initTheme(undefined, false);
const ENTER = "\r";
const ESC = "\x1b";
const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
const paste = (text) => PASTE_START + text + PASTE_END;
// Inspect only user text: Input's trusted cursor marker/reverse video is expected.
const assertSafeDraft = (text) => {
  assert.doesNotMatch(text, /\p{Cc}|\p{Bidi_Control}/u);
};
const view = (agent_id = "a", extra) => actionView(agent_id, "Message fixture", extra);
function paneFixture(
  t,
  {
    frame = false,
    views = [view()],
    freshViews = views,
    duringFreshRead,
    revision,
    accept = true,
    draft,
    steer = true,
    onStop = () => assert.fail("unexpected Stop during message editing"),
    terminal = { columns: 120, rows: 40 },
  } = {},
) {
  const live = { active_tools: [], tool_uses: 0, preview: "" };
  const entry = (view) => ({ agent_id: view.agent_id, input: { view, live } });
  const sent = [],
    drafts = [];
  let closes = 0,
    visible = true;
  const tui = { terminal, requestRender() {} };
  const pane = new AgentsPanel({
    tui,
    revision,
    theme,
    frame,
    initialAgentId: views[0].agent_id,
    snapshot: () => views.map(entry),
    freshSnapshot: () => {
      duringFreshRead?.();
      return freshViews.map(entry);
    },
    visible: () => visible,
    transcript: () => undefined,
    done: () => {
      closes++;
    },
    onStop,
    ...(steer
      ? {
          onSteer: (run_id, message) => {
            sent.push([run_id, message]);
            return accept;
          },
          onDraft: (value) => drafts.push(value),
          draft,
        }
      : {}),
  });
  t.after(() => pane.dispose());
  const footer = (width = 120) => stripTerminalSequences(pane.render(width).at(-1));
  // The two-row composer tray keeps the draft on its own input row (and the
  // who-is-steered hints on the heading row) above the footer.
  const draftRow = () => stripTerminalSequences(pane.render(120).at(-2));
  const composeHeading = () => stripTerminalSequences(pane.render(120).at(-3));
  const type = (text) => {
    for (const ch of text) pane.handleInput(ch);
  };
  return {
    pane,
    tui,
    views,
    freshViews,
    terminal,
    setVisible(value) {
      visible = value;
    },
    sent,
    drafts,
    footer,
    draftRow,
    composeHeading,
    type,
    get closes() {
      return closes;
    },
  };
}

for (const frame of [false, true])
  test(`message mode sends one typed line to the painted Run (frame=${frame})`, (t) => {
    const f = paneFixture(t, { frame });
    const before = f.pane.render(120);
    assert.match(stripTerminalSequences(before.at(-1)), /message/);
    assert.match(stripTerminalSequences(before.at(-1)), /stop/);
    f.pane.handleInput("m");
    const composing = f.pane.render(120);
    assert.equal(composing.length, before.length, "message mode does not resize the pane");
    // The two-row tray borrows two viewport rows and sits under the dock, so
    // the header and the dock itself keep their content and order.
    assert.equal(composing[0], before[0], "the header does not move");
    assert.deepEqual(composing.at(-4), before.at(-2), "the summary stays above the tray");
    assert.deepEqual(composing.at(-5), before.at(-3), "the separator stays above the summary");
    assert(composing.every((line) => visibleWidth(line) <= 120));
    assert.match(stripTerminalSequences(composing.at(-3)), /Steer a/);
    assert.match(stripTerminalSequences(composing.at(-3)), /Enter send · Esc discard/);
    assert.match(stripTerminalSequences(composing.at(-2)), /› message this Agent/);
    // While composing, the draft owns the keyboard: the heading above names
    // its own Enter/Esc, and the edge offers no key the input would swallow --
    // no ←/→ arrows, M or Esc -- while Stop stays clickable, without its S key.
    assert.doesNotMatch(f.footer(), /message|[‹›]|Esc|Enter/);
    assert.match(f.footer(), /stop(?: ─╯)?$/);
    // Keys that navigate, stop or close outside message mode are plain text here.
    f.type("skip hls 别动 spec");
    assert.match(f.draftRow(), /› skip hls 别动 spec/);
    assert.deepEqual(f.sent, []);
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, [["run-a", "skip hls 别动 spec"]]);
    assert.match(f.footer(), /stop/);
    assert.match(f.footer(), /message/, "an accepted message leaves message mode");
    assert.equal(f.drafts.at(-1), undefined);
    assert.equal(f.closes, 0);
  });

test("Esc discards the draft first and only then closes the pane", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  f.type("draft");
  assert.deepEqual(f.drafts.at(-1)?.text, "draft");
  f.pane.handleInput(ESC);
  assert.equal(f.closes, 0);
  assert.equal(f.drafts.at(-1), undefined);
  assert.match(f.footer(), /message/);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  f.pane.handleInput(ESC);
  assert.equal(f.closes, 1);
});

test("Esc just after sending a painted draft does not close the pane", (t) => {
  const f = paneFixture(t);
  f.footer();
  f.pane.handleInput("m");
  f.type("draft");
  assert.match(f.composeHeading(), /Esc discard/);
  f.pane.handleInput(ENTER);
  f.pane.handleInput(ESC);
  assert.deepEqual(f.sent, [["run-a", "draft"]]);
  assert.equal(f.closes, 0);
  assert.match(f.footer(), /Esc close/);
  f.pane.handleInput(ESC);
  assert.equal(f.closes, 1);
});

test("Enter does not send a draft discarded during its fresh Run read", (t) => {
  let discard = false;
  const f = paneFixture(t, {
    duringFreshRead() {
      if (discard) {
        discard = false;
        f.pane.handleInput(ESC);
      }
    },
  });
  f.pane.render(120);
  f.pane.handleInput("m");
  f.type("discard this");
  f.pane.render(120);
  discard = true;
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  assert.equal(f.drafts.at(-1), undefined);
});

for (const [name, key, bindings] of [
  ["Kitty line feed", "\n", {}],
  ["remapped submit", "\x1b[13;2u", { "tui.input.submit": "shift+enter" }],
]) {
  test(`${name} disarms Stop without sending the draft`, (t) => {
    const previous = getKeybindings(),
      kitty = isKittyProtocolActive();
    t.after(() => {
      setKeybindings(previous);
      setKittyProtocolActive(kitty);
    });
    setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS, bindings));
    setKittyProtocolActive(true);
    const f = paneFixture(t);
    f.footer();
    f.pane.handleInput("m");
    f.type("keep draft");
    const footer = f.footer(),
      x = visibleWidth(footer.slice(0, footer.lastIndexOf("stop")));
    const lines = f.pane.render(120);
    f.pane.handleMouse({ type: "click", button: "left", x, y: lines.length - 1 });
    assert.match(f.footer(), /Ctrl\+S stop/);
    f.pane.handleInput(key);
    assert.deepEqual(f.sent, []);
    assert.doesNotMatch(f.footer(), /Ctrl\+S stop/);
    assert.match(f.draftRow(), /keep draft/);
    f.pane.handleInput(key);
    assert.deepEqual(f.sent, [["run-a", "keep draft"]]);
  });
}

test("an empty message and a refused message stay in message mode", (t) => {
  const f = paneFixture(t, { accept: false });
  f.pane.render(120);
  f.pane.handleInput("m");
  f.pane.handleInput(ENTER);
  assert.match(f.composeHeading(), /message is empty/);
  f.type("   ");
  const whitespace = f.drafts.at(-1);
  f.pane.handleInput(ENTER);
  assert.match(f.composeHeading(), /message is empty/);
  assert.equal(f.drafts.at(-1), whitespace, "refusal does not change draft text");
  assert.equal(whitespace.text, "   ");
  assert.deepEqual(f.sent, []);
  f.type("keep me");
  assert.doesNotMatch(f.composeHeading(), /message is empty/);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", "keep me"]]);
  assert.match(f.draftRow(), /keep me/, "a refused message keeps its text");
});

test("message mode is offered only for a running Run with a host command", (t) => {
  for (const options of [
    { views: [view("a", { status: "queued" })] },
    { views: [view("a", { status: "completed", execution_exited: true })] },
    { views: [view("a", { status: "stopping", stop_reason: "stop_requested" })] },
    { views: [view("a", { stop_reason: "stop_requested" })] },
    { views: [view("a", { execution_exited: true })] },
    { steer: false },
  ]) {
    const f = paneFixture(t, options);
    assert.doesNotMatch(f.footer(), /\b(?:message|M)\b/);
    f.pane.handleInput("m");
    assert.doesNotMatch(f.draftRow(), /›/);
    f.type("xyz");
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.drafts, []);
    assert.deepEqual(f.sent, []);
  }
});

test("M never binds a replacement that has not been painted", (t) => {
  for (const changed of [
    { run_id: "replacement" },
    { owner_id: "other-owner" },
    { generation: "other-generation" },
    { agent_id: "replacement-agent" },
  ]) {
    const freshViews = [view()];
    const f = paneFixture(t, { freshViews });
    f.pane.render(120);
    freshViews[0] = view("a", changed);
    f.pane.handleInput("m");
    f.type("must not send");
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.drafts, []);
    assert.doesNotMatch(f.draftRow(), /›/);
  }
  const f = paneFixture(t);
  f.pane.render(120);
  f.views[0] = view("a", { run_id: "replacement" });
  f.pane.handleInput("m");
  assert.doesNotMatch(f.draftRow(), /›/, "a newer snapshot does not constitute a paint");
  f.pane.handleInput("m");
  f.type("now visible");
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["replacement", "now visible"]]);
});

test("M requires a visible paint with current renderable geometry", (t) => {
  for (const retire of [
    (f) => f.pane.invalidate(),
    (f) => f.pane.resetStopInteraction(),
    (f) => f.pane.resetCloseHover(),
    (f) => f.pane.handleInput(ESC),
    (f) => f.pane.render(5),
    (f) => f.pane.render(Number.NaN),
    (f) => {
      f.terminal.columns = 119;
    },
    (f) => {
      f.terminal.rows = 5;
    },
    (f) => {
      f.setVisible(false);
      f.pane.handleInput("m");
      f.setVisible(true);
    },
    (f) => {
      f.setVisible(false);
      assert.deepEqual(f.pane.render(120), []);
      f.setVisible(true);
    },
  ]) {
    const f = paneFixture(t);
    f.pane.handleInput("m");
    f.type("x");
    assert.deepEqual(f.drafts, [], "M before any paint has no target");
    f.pane.render(120);
    retire(f);
    f.pane.handleInput("m");
    f.type("no target");
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.drafts, []);
  }
  for (const terminal of [
    { columns: 120, rows: 5 },
    { columns: 120, rows: Number.NaN },
    { columns: Number.NaN, rows: 40 },
    { columns: 20, rows: 40 },
  ]) {
    const f = paneFixture(t, { terminal });
    f.pane.render(120);
    f.pane.handleInput("m");
    f.type("unpaintable");
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.drafts, []);
  }
});

test("a draft never reaches a replacement or ended Run", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  f.type("for the old task");
  f.views[0] = view("a", { run_id: "run-replacement" });
  assert.match(f.draftRow(), /for the old task/);
  assert.match(f.composeHeading(), /Steer original task/);
  assert.match(f.composeHeading(), /input unavailable · Esc discard/);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  f.views[0] = view("a", {
    status: "stopping",
    stop_reason: "stop_requested",
    execution_exited: false,
  });
  assert.match(f.composeHeading(), /input unavailable/);
  assert.doesNotMatch(f.composeHeading(), /task ended/);
  f.views[0] = view("a", { status: "completed", execution_exited: true });
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  f.views[0] = view("a");
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", "for the old task"]]);
});

test("drafts stay bound across same-Run paints, invalidation and permission hiding", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  f.type("sticky 中👩‍💻");
  f.pane.invalidate();
  f.pane.resetStopInteraction();
  f.setVisible(false);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [], "hidden input does not act");
  f.setVisible(true);
  assert.match(f.draftRow(), /sticky 中👩‍💻/);
  f.pane.render(5);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [], "an unrenderable composer does not submit");
  assert.match(f.draftRow(), /sticky 中👩‍💻/);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", "sticky 中👩‍💻"]]);
});

test("Enter revalidates all draft identity fields through the fresh snapshot", (t) => {
  for (const changed of [
    { run_id: "replacement" },
    { owner_id: "other-owner" },
    { generation: "other-generation" },
    { agent_id: "replacement-agent" },
    { status: "completed", execution_exited: true },
    { status: "stopping", stop_reason: "stop_requested" },
  ]) {
    const freshViews = [view()];
    const f = paneFixture(t, { freshViews });
    f.pane.render(120);
    f.pane.handleInput("m");
    f.type("original target");
    freshViews[0] = view("a", changed);
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, []);
    assert.equal(f.drafts.at(-1).target.run_id, "run-a");
    assert.equal(f.drafts.at(-1).text, "original target");
  }
});

test("selecting another Agent discards the draft", (t) => {
  const f = paneFixture(t, { views: [view("a"), view("b")] });
  f.pane.render(120);
  f.pane.handleInput("m");
  f.type("x");
  f.pane.activate("b");
  assert.equal(f.drafts.at(-1), undefined);
  assert.doesNotMatch(f.draftRow(), /›/);
  assert.match(f.footer(), /message/);
});

test("a host-held draft is restored only for the same Run", (t) => {
  const target = { owner_id: "owner", generation: "generation", agent_id: "a", run_id: "run-a" };
  const same = paneFixture(t, { draft: { target, text: "carried over" } });
  assert.match(same.draftRow(), /› carried over/);
  same.pane.handleInput(ENTER);
  assert.deepEqual(same.sent, [["run-a", "carried over"]]);
  const other = paneFixture(t, {
    draft: { target: { ...target, run_id: "run-old" }, text: "stale" },
  });
  assert.doesNotMatch(other.draftRow(), /›|stale/);
  assert.deepEqual(other.drafts, [undefined], "clear the stale draft held by the host");
});

test("restored Unicode drafts put the caret at the end independently of keybindings", (t) => {
  const bindings = getKeybindings();
  setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS, { "tui.editor.cursorLineEnd": [] }));
  t.after(() => setKeybindings(bindings));
  const target = { owner_id: "owner", generation: "generation", agent_id: "a", run_id: "run-a" };
  const text = "原稿𠮷e\u0301👩‍💻✈️";
  const f = paneFixture(t, { draft: { target, text } });
  f.footer();
  f.pane.handleInput("追記");
  assert.equal(f.drafts.at(-1).text, text + "追記");
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", text + "追記"]]);
  const other = paneFixture(t, { draft: { target: { ...target, agent_id: "b" }, text } });
  assert.deepEqual(other.drafts, [undefined]);
  assert.doesNotMatch(other.draftRow(), /›|原稿/);
});

test("pasted terminal controls are sanitized before preview, draft storage and submit", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  const raw =
    "before\x1b[31mred\x1b[0m\x1b]52;c;c2VjcmV0\x07" +
    "\x1b]8;;https://invalid.example\x1b\\link\x1b]8;;\x1b\\" +
    "\x90dcs\x9c\x9d52;c;payload\x9c\x9b2J\x07\x00\x7f\u202eafter";
  f.pane.handleInput(paste(raw));
  const draft = f.drafts.at(-1).text;
  assertSafeDraft(draft);
  assert.match(draft, /^beforered/);
  assert.match(draft, /after$/);
  assert.doesNotMatch(draft, /c2VjcmV0/);
  const row = f.pane.render(120).at(-2);
  assert.ok(stripTerminalSequences(row).includes(`› ${draft}`));
  // SDK cursor markers contain their own trusted BEL terminators.
  // eslint-disable-next-line no-control-regex -- hostile terminal-control regression
  assert.doesNotMatch(row, /\x1b\]52|\x1b\[31m|[\x00\x7f-\x9f]/);
  assertSafeDraft(stripTerminalSequences(row));
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", draft]]);
});

test("unsupported and unfinished pasted protocols cannot escape the input row", (t) => {
  for (const raw of [
    "\x1b",
    "\x1b[",
    "\x1b]52;c;unfinished",
    "\x1b_Payload",
    "\x9d52;c;unfinished",
  ]) {
    const f = paneFixture(t);
    f.pane.render(120);
    f.pane.handleInput("m");
    f.pane.handleInput(paste("safe" + raw));
    const text = f.drafts.at(-1).text;
    assertSafeDraft(text);
    assert.match(text, /^safe/);
    const row = f.pane.render(120).at(-2);
    assert.ok(stripTerminalSequences(row).includes(`› ${text}`));
    // eslint-disable-next-line no-control-regex -- allow only SDK cursor protocol introducers
    assert.doesNotMatch(row, /\x1b(?!_pi:)/);
    assertSafeDraft(stripTerminalSequences(row));
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, [["run-a", text]]);
  }
});

test("split bracketed paste keeps controls and pane keys private until sanitized completion", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  const raw = "中\x1b]52;c;hidden\x07\x1b[31m𠮷e\u0301👩‍💻✈️\r\n\t完";
  f.pane.handleInput("\x1b[");
  f.pane.handleInput("20");
  f.pane.handleInput("0~");
  // Includes standalone ESC, Enter and split surrogate halves: none is an action.
  for (let i = 0; i < raw.length; i++) {
    f.pane.handleInput(raw[i]);
    assert.deepEqual(f.sent, []);
    assert.deepEqual(f.drafts, []);
    assert.equal(f.draftRow().trimEnd(), "› message this Agent", "no partial preview during paste");
  }
  for (const chunk of ["\x1b", "[20", "1", "~"]) f.pane.handleInput(chunk);
  // Newlines become spaces rather than concatenation: the line break costs
  // one column, the tab its usual four.
  const expected = "中𠮷e\u0301👩‍💻✈️     完";
  assert.equal(f.drafts.at(-1).text, expected);
  assertSafeDraft(f.drafts.at(-1).text);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", expected]]);
  assert.equal(f.closes, 0);
});

for (const frame of [false, true])
  test(`no click cuts a paste short or turns the rest of it into keys (frame=${frame})`, (t) => {
    const stops = [];
    const f = paneFixture(t, {
      frame,
      views: [view("a"), view("birch")],
      onStop: (run) => stops.push(run),
    });
    const lines = () => f.pane.render(120).map(stripTerminalSequences);
    const at = (label) => {
      const painted = lines();
      const y = painted.findLastIndex((line) => line.includes(label));
      assert(y >= 0, `${label}:\n${painted.join("\n")}`);
      return { x: visibleWidth(painted[y].slice(0, painted[y].indexOf(label))), y };
    };
    const click = (point) =>
      f.pane.handleMouse({ type: "click", button: "left", clickCount: 1, ...point });
    /** What would stop, answer and close, were it typed. */
    const rest = ["s", "\x13", "m", ENTER, ESC, "."];
    for (const label of ["Enter send", "Esc discard", "birch"]) {
      lines();
      f.pane.handleInput("m");
      f.type("old");
      const point = at(label);
      // The terminal may split even the opening marker. A stale hit from the
      // previous paint must be inert, then the new paint must hide the hints.
      f.pane.handleInput(PASTE_START.slice(0, 4));
      if (label !== "birch") {
        click(point);
        assert.deepEqual(f.sent, []);
        assert.equal(f.drafts.at(-1)?.text, "old");
        assert.doesNotMatch(lines().join("\n"), /Enter send|Esc discard/);
      }
      f.pane.handleInput(PASTE_START.slice(4) + " plus");
      click(point);
      if (label !== "birch") {
        assert.doesNotMatch(lines().join("\n"), /Enter send|Esc discard/, "no key acts now");
        click(point);
      }
      lines(); // Every chunk meets a painted panel, whose keys would work.
      for (const chunk of rest) {
        f.pane.handleInput(chunk);
        lines();
      }
      f.pane.handleInput(" more" + PASTE_END);
      assert.deepEqual([stops, f.sent, f.closes], [[], [], 0], label);
      if (label === "birch") {
        assert.match(lines()[0], /birch/);
        assert.doesNotMatch(lines().join("\n"), /Steer/, "the draft ended with its Agent");
        f.pane.handleInput("m");
        assert.match(lines().join("\n"), /Steer birch/, "keys work again after the paste");
        f.pane.handleInput(ESC);
      } else {
        assert.match(
          f.drafts.at(-1).text,
          /^old pluss.*m.*\. more$/u,
          "all of it reached the draft",
        );
        f.pane.handleInput(ESC);
        assert.equal(f.drafts.at(-1), undefined);
      }
    }
  });

test("a click before the first paste repaint cannot turn a pasted newline into Send", (t) => {
  const f = paneFixture(t);
  f.footer();
  f.pane.handleInput("m");
  f.type("old");
  const x = f.composeHeading().indexOf("Enter send");
  assert(x >= 0);
  const y = f.pane.render(120).length - 3;
  f.pane.handleInput(PASTE_START + " one");
  for (const type of ["press", "release", "click"])
    f.pane.handleMouse({ type, button: "left", x, y });
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  assert.equal(f.drafts.at(-1)?.text, "old");
  f.pane.handleInput("two" + PASTE_END);
  assert.equal(f.drafts.at(-1)?.text, "old one two");
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", "old one two"]]);
});

test("a paste starting in the fresh Run read invalidates a pending send", (t) => {
  let start = false;
  const f = paneFixture(t, {
    duringFreshRead() {
      if (!start) return;
      start = false;
      f.pane.handleInput(PASTE_START.slice(0, 4));
    },
  });
  f.footer();
  f.pane.handleInput("m");
  f.type("old");
  f.footer();
  start = true;
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  f.pane.handleInput(PASTE_START.slice(4) + " plus" + PASTE_END);
  assert.equal(f.drafts.at(-1)?.text, "old plus");
});

test("a settled Run still gets a repaint to restore a draft's discard hint", (t) => {
  let now = 1_000;
  t.mock.method(performance, "now", () => now);
  t.mock.timers.enable({ apis: ["setInterval"] });
  const f = paneFixture(t, { revision: () => 1 });
  f.footer();
  f.pane.handleInput("m");
  f.type("draft");
  f.pane.handleInput("\x1b[");
  f.views[0] = view("a", { status: "completed", execution_exited: true });
  assert.doesNotMatch(f.composeHeading(), /Esc discard/);
  const render = t.mock.method(f.tui, "requestRender");
  now += 600;
  t.mock.timers.tick(120);
  assert.equal(render.mock.callCount(), 1);
  assert.match(f.composeHeading(), /input unavailable · Esc discard/);
  t.mock.timers.tick(120);
  assert.equal(render.mock.callCount(), 1, "no more frames once the hint is back");
});

test("a click after a lost paste end first shows what was pasted, then sends it", (t) => {
  let now = 1_000;
  t.mock.method(performance, "now", () => now);
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  f.type("old");
  const click = () => {
    const x = f.composeHeading().indexOf("Enter send");
    assert(x >= 0, f.composeHeading());
    const y = f.pane.render(120).length - 3;
    f.pane.handleMouse({ type: "click", button: "left", x, y, clickCount: 1 });
  };
  for (const text of ["", " plus more"]) {
    f.pane.handleInput(PASTE_START + text);
    now += 600;
    click();
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, [], "the interrupted paste must be painted first");
    assert(f.draftRow().includes(`› old${text}`));
  }
  click();
  assert.deepEqual(f.sent, [["run-a", "old plus more"]]);
});

for (const frame of [false, true])
  test(`a panel too small for a draft still lets a click discard it (frame=${frame})`, (t) => {
    const f = paneFixture(t, { frame });
    f.pane.render(120);
    f.pane.handleInput("m");
    f.type("old");
    let small = 0;
    for (let rows = 12; rows >= 3; rows--) {
      f.terminal.rows = rows;
      const lines = f.pane.render(120).map(stripTerminalSequences);
      const y = lines.findIndex((line) => line.includes("panel too small"));
      if (y < 0) continue;
      small++;
      const x = lines[y].indexOf("Esc discard");
      f.pane.handleMouse({ type: "click", button: "left", x: x - 4, y, clickCount: 1 });
      assert.notEqual(f.drafts.at(-1), undefined, "only the key and its word");
      f.pane.handleMouse({ type: "click", button: "left", x, y, clickCount: 1 });
      assert.equal(f.drafts.at(-1), undefined, `${rows} rows`);
      assert.equal(f.closes, 0);
      assert.deepEqual(f.sent, []);
      f.terminal.rows = 40;
      f.pane.render(120);
      f.pane.handleInput("m");
      f.type("old");
    }
    assert(small > 0, "some height is too small");
  });

test("a paste whose terminator never arrives releases the keyboard after it settles", (t) => {
  let now = 1_000;
  t.mock.method(performance, "now", () => now);
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  f.pane.handleInput(PASTE_START + "kept\x1b]52;c;x\x07");
  f.pane.handleInput("\r");
  assert.deepEqual(f.sent, [], "Enter inside a live paste is data");
  now += 600;
  // The lost terminator: buffered text is inserted, the late Esc is a key again.
  f.pane.handleInput(ESC);
  assert.deepEqual(f.sent, []);
  assert.equal(f.drafts.at(-2).text, "kept ");
  assertSafeDraft(f.drafts.at(-2).text);
  assert.equal(f.drafts.at(-1), undefined, "Esc discards the draft");
  assert.doesNotMatch(f.composeHeading(), /Steer/);

  // An oversized unterminated buffer is inserted as soon as it passes the bound.
  f.pane.handleInput("m");
  f.pane.handleInput(PASTE_START + "y".repeat(4 * 16_384 + 1));
  assert.equal(f.drafts.at(-1).text.length, 4 * 16_384 + 1);
  now += 501;
  f.pane.handleInput(ESC);
  assert.equal(f.drafts.at(-1), undefined);
  assert.equal(f.closes, 0);
});

test("flushing a large split paste does not turn its next Enter or Esc into a command", (t) => {
  t.mock.method(performance, "now", () => 100);
  const f = paneFixture(t);
  f.footer();
  f.pane.handleInput("m");
  f.type("draft");
  // Spaces alone leave a sendable draft after trimming, even across the buffer limit.
  f.pane.handleInput(PASTE_START + " ".repeat(65_537));
  f.composeHeading();
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  assert.doesNotMatch(f.composeHeading(), /Enter send|Esc discard/);
  f.pane.handleInput(ESC);
  f.pane.handleInput(" tail" + PASTE_END);
  assert.equal(f.closes, 0);
  assert.match(f.composeHeading(), /message too long · Esc discard/);
  assert.match(f.drafts.at(-1).text, /^draft .*tail$/u);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [], "the tail now makes the draft too long");
});

test("a paste terminator split across the buffer limit is consumed exactly once", (t) => {
  t.mock.method(performance, "now", () => 100);
  const f = paneFixture(t);
  f.footer();
  f.pane.handleInput("m");
  f.pane.handleInput(PASTE_START + "draft" + " ".repeat(65_531) + PASTE_END.slice(0, 3));
  f.pane.handleInput(PASTE_END.slice(3));
  assert.match(f.composeHeading(), /Enter send/);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", "draft"]]);
});

for (const rows of [12, 40])
  test(`a lone Alt+[ releases the draft hints after the paste window (${rows} rows)`, (t) => {
    let now = 1_000;
    t.mock.method(performance, "now", () => now);
    const f = paneFixture(t, { terminal: { columns: 120, rows } });
    const lines = () => f.pane.render(120).map(stripTerminalSequences);
    lines();
    f.pane.handleInput("m");
    f.type("draft");
    const painted = lines();
    const y = painted.findIndex((line) => line.includes("Enter send"));
    assert(y >= 0);
    const x = visibleWidth(painted[y].slice(0, painted[y].indexOf("Enter send")));
    const click = () => f.pane.handleMouse({ type: "click", button: "left", x, y });
    f.pane.handleInput("\x1b[");
    now += 500;
    click();
    assert.deepEqual(f.sent, [], "a possible split marker still protects the draft");
    assert.doesNotMatch(lines()[y], /Enter send|Esc discard/);
    now++;
    assert.match(lines()[y], /Enter send · Esc discard/);
    click();
    assert.deepEqual(f.sent, [["run-a", "draft"]]);
  });

for (const [keyboard, delay] of [
  [true, 450],
  [true, 501],
  [false, 501],
])
  test(`held keys must be painted before Send (keyboard=${keyboard}, delay=${delay})`, (t) => {
    let now = 1_000;
    t.mock.method(performance, "now", () => now);
    const f = paneFixture(t);
    f.footer();
    f.pane.handleInput("m");
    f.type("draft");
    f.pane.handleInput("\x1b[");
    f.pane.handleInput("2");
    now += delay;
    const x = f.composeHeading().indexOf("Enter send");
    const y = f.pane.render(120).length - 3;
    const click = (clickCount) =>
      f.pane.handleMouse({ type: "click", button: "left", x, y, clickCount });
    if (keyboard) f.pane.handleInput(ENTER);
    else click(1);
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, []);
    assert.match(f.draftRow(), /draft2/);
    if (!keyboard) click(2);
    assert.deepEqual(f.sent, [], "a double click cannot accept the newly painted text");
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, [["run-a", "draft2"]]);
  });

test("settling a possible paste never sends unseen keys or breaks a late marker", (t) => {
  let now = 1_000;
  t.mock.method(performance, "now", () => now);
  const f = paneFixture(t);
  f.footer();
  f.pane.handleInput("m");
  f.type("draft");
  const send = () => {
    const x = f.composeHeading().indexOf("Enter send");
    assert(x >= 0);
    f.pane.handleMouse({ type: "click", button: "left", x, y: f.pane.render(120).length - 3 });
  };
  f.pane.handleInput("\x1b[");
  now += 450;
  f.pane.handleInput("2");
  now += 100;
  assert.doesNotMatch(f.composeHeading(), /Enter send/);
  now += 500;
  send();
  assert.deepEqual(f.sent, []);
  assert.match(f.draftRow(), /draft2/);
  f.type("0x"); // The zero could still have been part of the marker, but the x rules it out.
  assert.match(f.draftRow(), /draft20x/);
  f.pane.handleInput("\x1b[");
  now += 600;
  assert.match(f.composeHeading(), /Enter send/);
  f.pane.handleInput("200~ plus");
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  f.pane.handleInput("more" + PASTE_END);
  send();
  assert.deepEqual(f.sent, [["run-a", "draft20x plus more"]]);
});

test("held marker prefixes that never become a paste are replayed as their own keys", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  f.type("a");
  f.pane.handleInput("\x1b["); // Alt+[
  f.pane.handleInput("x");
  f.pane.handleInput("\x1b[");
  f.pane.handleInput("2");
  f.pane.handleInput("z");
  assert.equal(f.drafts.at(-1).text, "ax2z");
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", "ax2z"]]);
});

test("the draft limit counts normalized, trimmed UTF-16 units and keeps excess text", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  const body = "z".repeat(USER_STEER_MAX_UNITS - "𠮷    ".length);
  const atLimit = `𠮷    ${body}`;
  f.pane.handleInput(paste(`  𠮷\t${body}`));
  assert.doesNotMatch(f.composeHeading(), /too long/);
  f.type("!");
  assert.match(f.composeHeading(), /message too long · Esc discard/);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [], "a draft core would reject is never sent");
  assert.equal(f.drafts.at(-1).text, `  ${atLimit}!`);
  f.pane.handleInput("\x7f");
  assert.doesNotMatch(f.composeHeading(), /too long/);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", atLimit]]);
});

test("safe paste preserves middle-caret editing and undo cannot revive terminal controls", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  f.pane.handleInput("左右");
  f.pane.handleInput("\x1b[D");
  f.pane.handleInput(paste("👩‍💻\x1b]52;c;secret\x07✈️"));
  assert.equal(f.drafts.at(-1).text, "左👩‍💻✈️右");
  f.pane.handleInput("中");
  assert.equal(f.drafts.at(-1).text, "左👩‍💻✈️中右");
  f.pane.handleInput("\x1f"); // Ctrl+-: undo the typed character, then the paste.
  assert.equal(f.drafts.at(-1).text, "左👩‍💻✈️右");
  f.pane.handleInput("\x1f");
  assert.equal(f.drafts.at(-1).text, "左右");
  f.pane.handleInput("\x7f");
  assert.equal(f.drafts.at(-1).text, "右");
  for (const draft of f.drafts) if (draft) assertSafeDraft(draft.text);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [["run-a", "右"]]);
});

test("restored and decoded keyboard controls are safe without destroying IME or emoji", (t) => {
  const target = { owner_id: "owner", generation: "generation", agent_id: "a", run_id: "run-a" };
  const f = paneFixture(t, { draft: { target, text: "中\x1b]52;c;secret\x07\x00" } });
  f.footer();
  assertSafeDraft(f.drafts.at(-1).text);
  f.pane.handleInput("\x1b[157u"); // Kitty-printable decoder can produce a C1 control.
  assertSafeDraft(f.drafts.at(-1).text);
  f.pane.handleInput("文字𠮷e\u0301👩‍💻✈️"); // One IME commit, not per-codepoint typing.
  assert.match(f.drafts.at(-1).text, /文字𠮷e\u0301👩‍💻✈️$/);
  f.pane.handleInput(paste("a\rb\nc\r\nd\u2028e\u0085f\tend"));
  assert.match(f.drafts.at(-1).text, /a b c d e f {4}end$/);
  assertSafeDraft(f.drafts.at(-1).text);
  f.pane.handleInput(ENTER);
  assert.equal(f.sent.length, 1);
  assertSafeDraft(f.sent[0][1]);
});

test("narrow empty-message refusal remains visible without resizing the pane", (t) => {
  // The composer's form follows the terminal budget, never the width: a tall
  // terminal keeps the two-row tray even in a narrow pane, and the refusal
  // moves to the tray heading without displacing the input row.
  for (const frame of [false, true]) {
    const f = paneFixture(t, { frame });
    const before = f.pane.render(30);
    f.pane.handleInput("m");
    f.pane.handleInput(" ");
    f.pane.handleInput(ENTER);
    const after = f.pane.render(30);
    assert.equal(after.length, before.length);
    assert.match(stripTerminalSequences(after.at(-3)), /! empty · Esc/);
    assert.match(stripTerminalSequences(after.at(-2)), /›/);
    assert(after.every((line) => visibleWidth(line) <= 30));
    assert.equal(f.drafts.at(-1).text, " ");
    assert.deepEqual(f.sent, []);
  }
  // A tiny budget keeps the single footer input row, and the refusal stays
  // on that one line while the outer height still does not change.
  for (const [frame, rows] of [
    [false, 12],
    [true, 11],
  ]) {
    const f = paneFixture(t, { frame, terminal: { columns: 120, rows } });
    const before = f.pane.render(30);
    f.pane.handleInput("m");
    f.pane.handleInput(" ");
    f.pane.handleInput(ENTER);
    const after = f.pane.render(30);
    assert.equal(after.length, before.length);
    assert.match(stripTerminalSequences(after.at(-1)), /›.*! empty · Esc/);
    assert(after.every((line) => visibleWidth(line) <= 30));
    assert.equal(f.drafts.at(-1).text, " ");
    assert.deepEqual(f.sent, []);
  }
});

for (const frame of [false, true])
  for (const rows of [40, frame ? 10 : 12])
    test(`the draft's own hints are clicked like their keys (frame=${frame}, rows=${rows})`, (t) => {
      const f = paneFixture(t, { frame, terminal: { columns: 120, rows } });
      const lines = () => f.pane.render(120).map(stripTerminalSequences);
      const click = (label, clickCount = 1) => {
        const painted = lines();
        const y = painted.findLastIndex((line) => line.includes(label));
        assert(y >= 0, `expected painted ${label}: ${painted.join("\n")}`);
        const x = visibleWidth(painted[y].slice(0, painted[y].indexOf(label)));
        for (const [type, at] of [
          ["click", x - 1],
          ["press", x],
        ])
          f.pane.handleMouse({ type, button: "left", x: at, y, clickCount });
        assert(lines()[y].includes(label), "beside the hint, or before the release, does nothing");
        for (const type of ["release", "click"])
          f.pane.handleMouse({ type, button: "left", x, y, clickCount });
      };
      lines();
      f.pane.handleInput("m");
      f.type("hello");
      click("Enter send");
      assert.deepEqual(f.sent, [["run-a", "hello"]]);
      lines();
      f.pane.handleInput("m");
      f.type("no");
      click("Esc discard", 2);
      assert(
        lines().some((line) => line.includes("› no")),
        "a double click skips no layer",
      );
      click("Esc discard");
      assert(!lines().some((line) => line.includes("› no")));
      assert.equal(f.drafts.at(-1), undefined);
      assert.equal(f.closes, 0, "the pane stays open");
      assert.equal(f.sent.length, 1);
    });

for (const result of ["accepted", "failed", "no draft"])
  test(`Esc before repaint after Ctrl+S stays on the Stop prompt (${result})`, (t) => {
    const stopped = [];
    const f = paneFixture(t, {
      onStop(run) {
        stopped.push(run);
        if (result === "failed") throw new Error("Stop failed");
      },
    });
    f.footer();
    if (result !== "no draft") {
      f.pane.handleInput("m");
      f.type("draft");
    }
    const x = f.footer().lastIndexOf("stop");
    f.pane.handleMouse({ type: "click", button: "left", x, y: f.pane.render(120).length - 1 });
    assert.match(f.footer(), /Esc cancel/);
    const confirm = () => f.pane.handleInput("\x13");
    if (result === "failed") assert.throws(confirm, /Stop failed/);
    else confirm();
    confirm();
    f.pane.handleInput(ESC);
    f.pane.handleInput(ENTER);
    assert.deepEqual(stopped, ["run-a"]);
    assert.deepEqual(f.sent, []);
    assert.equal(f.closes, 0);
    if (result !== "no draft") assert.match(f.draftRow(), /› draft/);
    else assert.match(f.footer(), /Esc close/);
  });

test("an input batch cannot send through a painted Stop prompt", (t) => {
  const f = paneFixture(t);
  f.footer();
  f.pane.handleInput("m");
  f.type("draft");
  const arm = () => {
    const x = f.footer().lastIndexOf("stop");
    const y = f.pane.render(120).length - 1;
    f.pane.handleMouse({ type: "click", button: "left", x, y });
    assert.match(f.footer(), /Ctrl\+S stop/);
  };
  arm();
  f.pane.handleInput(ESC);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, [], "the prompt was still on screen");
  assert.match(f.draftRow(), /draft/);

  for (const edit of ["x", paste("y")]) {
    arm();
    f.pane.handleInput(edit);
    f.pane.handleInput(ESC); // The screen still says Esc cancel, not Esc discard.
    f.pane.handleInput(ENTER);
    assert.deepEqual(f.sent, []);
    assert.match(f.draftRow(), /draftx/);
  }
  assert.equal(f.drafts.at(-1)?.text, "draftxy");
  assert.match(f.composeHeading(), /Esc discard/);
  f.pane.handleInput(ESC);
  assert.equal(f.drafts.at(-1), undefined, "discard is available after the next paint");
  assert.equal(f.closes, 0);
});

test("an armed Stop hides the draft's keys, which would only cancel it", (t) => {
  const f = paneFixture(t);
  f.pane.render(120);
  f.pane.handleInput("m");
  f.type("later");
  const footer = f.footer();
  const at = { x: footer.lastIndexOf("stop"), y: f.pane.render(120).length - 1 };
  f.pane.handleMouse({ type: "click", button: "left", ...at });
  assert.match(f.footer(), /Stop a\? · Ctrl\+S stop · Esc cancel$/);
  assert.doesNotMatch(f.composeHeading(), /send|discard/);
  f.pane.handleInput(ENTER);
  assert.deepEqual(f.sent, []);
  assert.match(f.composeHeading(), /Enter send · Esc discard/, "and gives them back");
});

test("narrow panes drop the hint before the input", (t) => {
  // In the two-row tray the input row never carries a hint; the heading and
  // the footer degrade instead.
  const f = paneFixture(t);
  f.pane.render(30);
  f.pane.handleInput("m");
  f.type("abc");
  const lines = f.pane.render(30);
  assert(lines.every((line) => visibleWidth(line) <= 30));
  assert.match(stripTerminalSequences(lines.at(-2)), /› abc/);
  assert.doesNotMatch(stripTerminalSequences(lines.at(-2)), /Enter|Esc/);
  // The tiny-budget single-row composer drops its hint whole before the
  // input gives up room.
  const g = paneFixture(t, { terminal: { columns: 120, rows: 12 } });
  g.pane.render(30);
  g.pane.handleInput("m");
  g.type("abc");
  const hinted = g.pane.render(30);
  assert(hinted.every((line) => visibleWidth(line) <= 30));
  assert.match(stripTerminalSequences(hinted.at(-1)), /› abc +Esc discard/);
  const h = paneFixture(t, { terminal: { columns: 120, rows: 12 } });
  h.pane.render(20);
  h.pane.handleInput("m");
  h.type("abc");
  const bare = h.pane.render(20);
  assert(bare.every((line) => visibleWidth(line) <= 20));
  assert.match(stripTerminalSequences(bare.at(-1)), /› abc/);
  assert.doesNotMatch(stripTerminalSequences(bare.at(-1)), /Enter|Esc/);
});

test("the host adapter trims the text and marks the steer as the user's", () => {
  const calls = [];
  const result = requestUserSteer(
    {
      steer: (...args) => {
        calls.push(args);
        return { accepted: true, event_id: "e" };
      },
    },
    "run-a",
    "  go back to the brief \n",
  );
  assert.deepEqual(result, { accepted: true });
  assert.deepEqual(calls, [
    ["run-a", `${userSteerLead}\n\ngo back to the brief`, { source: "user" }],
  ]);
});
