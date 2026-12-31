import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createEventBus, initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";
import { StewardSupervision } from "../../../dist/packages/steward/supervision.js";
import { closeApproval, showApproval } from "../../support/approval-ui.mjs";
import { fixture, until } from "../../support/controller-fixture.mjs";
import { plainTheme } from "../../support/detail-fixture.mjs";
import { create, run, runOf, settle, toolsFor } from "../../support/owner-tools-fixture.mjs";

initTheme("dark", false);
const esc = "\x1b";
const left = "\x1b[D";
const right = "\x1b[C";
const enter = "\r";

async function panel(t, mode, ownerId) {
  const runner = new EventEmitter();
  const shortcuts = new Map();
  const events = createEventBus();
  const supervision = new StewardSupervision({
    events,
    on: (event, handler) => runner.on(event, handler),
    registerShortcut: (key, spec) => shortcuts.set(key, spec),
  });
  const f = await fixture(t, {
    owner_id: ownerId,
    controller: { concurrency: 2 },
    beforeShutdown: () => supervision.detach(),
  });
  const tools = toolsFor(f);
  const terminal = { columns: 120, rows: 40, write() {}, hideCursor() {} };
  const fullscreen = mode === "fullscreen";
  const tui = fullscreen
    ? new TuiAltScreen(terminal, false, undefined, { copyOnSelect: false })
    : { mode, terminal, requestRender() {} };
  if (fullscreen) {
    tui.requestViewRender = () => {};
    tui.beforeTerminalStart();
    t.after(() => {
      tui.beforeTerminalStop({});
      tui.afterTerminalStop({ preserveScreen: true });
    });
  }
  const notices = [];
  let docked, opening, widget;
  const ui = {
    theme: plainTheme,
    notify: (message) => notices.push(message),
    setWidget(key, factory) {
      const component = factory?.(tui, plainTheme);
      if (key === "alehouse-agents") widget = component;
    },
    custom(factory) {
      const done = Promise.withResolvers();
      docked = factory(tui, plainTheme, undefined, () => {
        docked = undefined;
        done.resolve();
      });
      return done.promise;
    },
  };
  const stopRun = t.mock.fn();
  const steerRun = t.mock.fn();
  const session = { reader: f.controller.reader, stopRun, steerRun };
  const ctx = { mode: "tui", hasUI: true, sessionManager: tools.ctx.sessionManager, ui };
  assert.equal(supervision.attach(ctx, session), true);
  t.after(() => {
    assert.deepEqual(notices, []);
    assert.equal(stopRun.mock.callCount(), 0);
    assert.equal(steerRun.mock.callCount(), 0);
  });
  const paint = () => {
    if (fullscreen) tui.doRender();
    const lines = fullscreen ? tui.getScreenLines() : (docked?.render(terminal.columns) ?? []);
    return lines.map(stripTerminalSequences).join("\n");
  };
  const key = (data) => {
    if (fullscreen) tui.handleTerminalInput(data);
    else docked.handleInput(data);
    return paint();
  };
  let id = 0;
  const call = async (toolName, args) => {
    const result = await tools.call(toolName, args, `call-${++id}`);
    runner.emit("tool_result", { toolName });
    return result;
  };
  return {
    call,
    tui,
    async start(tool, args) {
      await call(tool, args);
      const id = runOf(f, args.agent);
      const port = () => f.ports.find((p) => p.streaming && p.calls.at(-1).identity.run_id === id);
      await until(port);
      const child = port();
      return {
        update: (text) => child.callbacks.update(text),
        async finish(...result) {
          child.finish(...result);
          await settle(f, args.agent);
        },
      };
    },
    get docked() {
      return docked;
    },
    showApproval: () => showApproval(events, "ask", f.owner_id),
    closeApproval: () => closeApproval(events, "ask", f.owner_id),
    settled: () => opening,
    async shutdown() {
      supervision.detach();
      assert.equal((await f.controller.shutdown(1000)).closed, true);
    },
    turn: () => runner.emit("turn_start"),
    roster: () => widget?.render(terminal.columns).join("\n") ?? "",
    open() {
      opening = shortcuts.get("alt+a").handler();
      return paint();
    },
    paint,
    key,
    click(label) {
      const lines = paint().split("\n");
      const y = lines.findIndex((line) => line.includes(label));
      assert.ok(y >= 0, `Missing ${label}`);
      const x = visibleWidth(lines[y].slice(0, lines[y].indexOf(label)));
      key(`\x1b[<0;${x + 1};${y + 1}M`);
      return key(`\x1b[<0;${x + 1};${y + 1}m`);
    },
    async close() {
      key(esc);
      assert.equal(fullscreen ? tui.hasOverlay() : !!docked, false);
      await opening;
    },
  };
}

test("Agent Detail explains why a queued task has not started", async (t) => {
  const h = await panel(t, "regular");
  const first = await h.start("agent_spawn", create({ agent: "oak" }));
  await first.finish("Initial findings");
  await h.start("agent_run", run("oak"));
  await h.start("agent_spawn", create({ agent: "pine" }));
  await h.call("agent_spawn", create({ agent: "elm" }));
  await h.call("agent_spawn", create({ agent: "ash", after: ["oak"] }));

  h.open();
  h.key(right);
  assert.match(h.key(right), /Waiting for provider capacity · fixture/);
  assert.match(h.key(right), /Waiting for oak #2/);
  assert.match(h.key("i"), /depends\s+oak #2/);
  assert.match(h.key(esc), /Waiting for oak #2/);
  await h.close();
});

test("fullscreen Runs: newest admissions first, same-Agent arrows and click to read a past task", async (t) => {
  const h = await panel(t, "fullscreen");
  const first = await h.start("agent_spawn", create({ agent: "oak", label: "Diagnose" }));
  await first.finish("Found the broken parser");
  const peer = await h.start("agent_spawn", create({ agent: "pine", label: "Review" }));
  const next = await h.start("agent_run", run("oak", { label: "Repair" }));
  await next.finish("Parser now passes");
  await peer.finish("Independent findings"); // Finished last, but admitted second.

  assert.match(h.open(), /oak.*worker.*#2 Repair/);
  assert.match(h.key("I"), /phase\s+settled.*resumable/, "Agent Detail still shows availability");
  h.key(esc);
  const list = h.key("R");
  assert.match(list, /Runs/);
  assert.match(list, /oak #2.*Repair[\s\S]*pine #1.*Review[\s\S]*oak #1.*Diagnose/);
  const second = h.key(enter);
  assert.match(second, /Run · oak #2/);
  assert.match(second, /Parser now passes/);
  assert.match(h.key(left), /Found the broken parser/);
  assert.match(h.key(left), /Run · oak #1/, "no wrap");
  assert.match(h.key(right), /Parser now passes/);
  assert.match(h.key(esc), /pine #1.*Review/);
  const original = h.click("Diagnose");
  assert.match(original, /Found the broken parser/);
  const info = h.key("I");
  assert.match(info, /model\s+controlled/);
  assert.match(info, /phase\s+settled/);
  assert.doesNotMatch(info, /resumable/, "Agent availability does not describe an earlier Run");
  assert.match(h.key(esc), /pine #1.*Review/);
  assert.match(h.key(esc), /oak.*worker.*#2 Repair/);
  await h.close();
});

for (const [page, arrow, marker, expected] of [
  ["list", "↓ choose", /(\d+) of 4/, [1, 2, 3, 4]],
  ["result", "↓ scroll", /Line (\d+)/, [0, 1, 2, 3]],
  ["same-Agent task", "←→ run", /Run · oak #(\d+)/, [4, 3, 2, 1]],
]) {
  test(`fullscreen Runs: three rapid ${page} clicks on ${arrow[0]} each move one step`, async (t) => {
    const h = await panel(t, "fullscreen");
    const text = Array.from({ length: 60 }, (_, i) => `Line ${i}`).join("\n");
    const first = await h.start("agent_spawn", create({ agent: "oak" }));
    await first.finish(text);
    for (let i = 0; i < 3; i++) {
      const next = await h.start("agent_run", run("oak"));
      await next.finish(text);
    }
    h.open();
    h.key("R");
    if (page !== "list") h.key(enter);
    t.mock.method(Date, "now", () => 1000);
    const mouse = t.mock.method(h.tui.getFocusedComponent(), "handleMouse");
    const frames = [h.paint(), h.click(arrow), h.click(arrow), h.click(arrow)];
    assert.deepEqual(
      mouse.mock.calls.flatMap(({ arguments: [e] }) => (e.type === "click" ? [e.clickCount] : [])),
      [1, 2, 3],
    );
    assert.deepEqual(
      frames.map((frame) => Number(frame.match(marker)?.[1])),
      expected,
    );
  });
}

test("regular Runs keep the selected result through reuse and last release without collecting for the parent", async (t) => {
  const h = await panel(t, "regular");
  const first = await h.start("agent_spawn", create({ agent: "oak", label: "Diagnose" }));
  await first.finish("Original failure");
  assert.match(h.open(), /oak.*worker.*#1 Diagnose/);
  assert.match(h.key("r"), /oak #1.*Diagnose/);
  assert.match(h.key(enter), /Original failure/);

  const next = await h.start("agent_run", run("oak", { label: "Repair" }));
  assert.match(h.paint(), /Original failure/);
  assert.match(h.roster(), /oak/);
  next.update("Fixed the parser");
  await next.finish("Checks passed");
  await h.call("agent_kill", { agent: "oak" });
  assert.equal(h.roster(), "");
  assert.match(h.paint(), /Original failure/);
  assert.match(h.key(esc), /oak #2.*Repair/);
  assert.match(h.key(enter), /Original failure/, "selection follows the Run, not its old row");
  h.key(esc);
  await h.close();

  assert.match(h.open(), /Runs[\s\S]*oak #2.*Repair/);
  assert.match(h.key(enter), /Checks passed/);
  h.key(esc);
  h.key("\x1b[B");
  assert.match(h.key(enter), /Original failure/);
  const info = h.key("I");
  assert.match(info, /Run · oak #1[\s\S]*phase\s+settled/);
  assert.doesNotMatch(info, /explicitly_released/, "normal release is not a Run fault");
  const reply = await h.call("agent_wait", { timeout_sec: 0 });
  assert.deepEqual(
    reply.updates.map((row) => row.message),
    ["Fixed the parser"],
  );
  assert.ok(reply.also_finished.some((row) => row.agent === "oak" && row.task === 2));
  const read = await h.call("agent_read", { agent: "oak", task: 1 });
  assert.equal(read.tasks[0].result, "Original failure");
});

test("Runs ignore live Agent commands and remain readable after the last released failure expires", async (t) => {
  const h = await panel(t, "regular");
  const child = await h.start("agent_spawn", create({ agent: "oak", label: "Probe" }));
  assert.match(h.open(), /oak.*worker.*#1 Probe/);
  h.key("r");
  assert.match(h.key(enter), /Run · oak #1/);
  for (const key of ["s", "\x13", "m", "draft", enter]) h.key(key);
  assert.match(h.key(esc), /Runs[\s\S]*oak #1.*Probe/);
  h.key(esc);
  await h.close();

  await child.finish("Partial evidence", "error", "Probe failed");
  await h.call("agent_kill", { agent: "oak" });
  assert.match(h.roster(), /oak/);
  assert.match(h.open(), /oak.*worker.*#1 Probe/, "a lingering failure is still inspectable");
  h.key("r");
  assert.match(h.key(enter), /Partial evidence/);
  for (let i = 0; i < 3; i++) h.turn();
  assert.equal(h.roster(), "");
  assert.match(h.paint(), /Partial evidence/);
  assert.match(h.key(esc), /Runs[\s\S]*oak #1.*Probe/);
  await h.close();
  assert.match(h.open(), /Runs[\s\S]*oak #1.*Probe/);
  assert.match(h.key(enter), /Partial evidence/);
  const info = h.key("I");
  assert.match(info, /error\s+Probe failed/);
  assert.doesNotMatch(info, /explicitly_released/);
});

test("docked Runs yield to approval and restore the older result with no Agents left", async (t) => {
  const h = await panel(t, "regular");
  const first = await h.start("agent_spawn", create({ agent: "oak", label: "Diagnose" }));
  await first.finish("Original failure");
  const next = await h.start("agent_run", run("oak", { label: "Repair" }));
  await next.finish("Checks passed");
  await h.call("agent_kill", { agent: "oak" });
  assert.equal(h.roster(), "");
  assert.match(h.open(), /Runs/);
  h.key("\x1b[B");
  assert.match(h.key(enter), /Original failure/);

  t.mock.timers.enable({ apis: ["setTimeout"] });
  h.showApproval();
  assert.equal(h.docked, undefined, "the approval can use the prompt slot immediately");
  await h.settled();
  t.mock.timers.tick(1);
  assert.equal(h.docked, undefined, "no reopen over the approval");
  h.closeApproval();
  t.mock.timers.tick(1);
  assert.match(h.paint(), /Run · oak #1[\s\S]*Original failure/);
  assert.match(h.key(right), /Checks passed/);
});

test("teardown retires the docked result before a fresh Owner reuses the same Agent and task", async (t) => {
  const read = async (h, text) => {
    const child = await h.start("agent_spawn", create({ agent: "oak", label: "Probe" }));
    await child.finish(text);
    await h.call("agent_kill", { agent: "oak" });
    assert.match(h.open(), /Runs/);
    return h.key(enter);
  };
  const old = await panel(t, "regular", "resumed-parent");
  assert.match(await read(old, "Previous evidence"), /Previous evidence/);
  const retired = old.docked;
  await old.shutdown();
  assert.equal(old.docked, undefined);
  await old.settled();

  const fresh = await panel(t, "regular", "resumed-parent");
  const result = await read(fresh, "Current evidence");
  assert.match(result, /Run · oak #1[\s\S]*Current evidence/);
  assert.doesNotMatch(result, /Previous evidence/);
  assert.doesNotMatch(retired.render(120).join("\n"), /evidence/, "late repaint is inert");
});
