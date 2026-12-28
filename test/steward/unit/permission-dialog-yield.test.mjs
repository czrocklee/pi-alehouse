import assert from "node:assert/strict";
import test from "node:test";
import {
  ApprovalWatch,
  mountable,
  PaneRequest,
  PaneYield,
  paneYieldHandlers,
} from "../../../dist/packages/steward/ui/permission-dialog-yield.js";
import { APPROVAL_UI_EVENT, approvalLedger } from "../../../src/shared/ui-prompt-observer.mjs";
import promptQueue from "../../support/prompt-queue-fixture.mjs";

/** A bus with the shape the SDK's EventBus has, and synchronous emit like it. */
const bus = () => {
  const handlers = new Map();
  return {
    on(channel, handler) {
      const list = handlers.get(channel) ?? [];
      handlers.set(channel, [...list, handler]);
      return () =>
        handlers.set(
          channel,
          (handlers.get(channel) ?? []).filter((h) => h !== handler),
        );
    },
    emit(channel, data) {
      for (const handler of [...(handlers.get(channel) ?? [])]) handler(data);
    },
    count: (channel) => (handlers.get(channel) ?? []).length,
  };
};
const watcher = () => {
  const calls = { prompt: 0, idle: 0 };
  const watch = new ApprovalWatch({
    onPrompt: () => {
      calls.prompt++;
    },
    onIdle: () => {
      calls.idle++;
    },
  });
  return { watch, calls };
};
/** The session displaying the dialog, which the watch was bound for. */
const SESSION = "parent-session";
const span = (requestId, phase, sessionId = SESSION) => ({ sessionId, requestId, phase });
const show = (b, requestId, sessionId) =>
  b.emit(APPROVAL_UI_EVENT, span(requestId, "open", sessionId));
const settle = (b, requestId, sessionId) =>
  b.emit(APPROVAL_UI_EVENT, span(requestId, "close", sessionId));

test("a dialog about to be shown yields, and the pane returns only when the last one closes", () => {
  const b = bus(),
    { watch, calls } = watcher();
  watch.bind(b, () => SESSION);
  show(b, "r1");
  assert.equal(calls.prompt, 1);
  assert.equal(watch.pending, 1);
  // A second dialog opens before the first closes: still yielded, not idle.
  show(b, "r2");
  assert.equal(calls.prompt, 2, "each new dialog cancels an armed Stop again");
  assert.equal(watch.pending, 2);
  assert.equal(calls.idle, 0);
  settle(b, "r1");
  assert.equal(calls.idle, 0, "one dialog is still on screen");
  settle(b, "r2");
  assert.equal(calls.idle, 1);
  assert.equal(watch.pending, 0);
});

test("each close releases only its own dialog, by its original ID", () => {
  const b = bus(),
    { watch, calls } = watcher();
  const off = watch.bind(b, () => SESSION);
  show(b, "local");
  show(b, "worker");
  settle(b, "unrelated-id");
  settle(b, "local");
  settle(b, "local");
  assert.equal(watch.pending, 1);
  assert.equal(calls.idle, 0);
  settle(b, "worker");
  assert.equal(watch.pending, 0);
  assert.equal(calls.idle, 1);
  settle(b, "worker");
  assert.equal(calls.idle, 1, "a repeated close cannot reopen twice");
  off();
  assert.equal(b.count(APPROVAL_UI_EVENT), 0);
});

test("a close for a dialog never seen opening cannot bring the pane back", () => {
  const b = bus(),
    { watch, calls } = watcher();
  watch.bind(b, () => SESSION);
  // Treating an unknown close as the end of a yield would reopen over a live dialog.
  for (const id of ["silent-1", "silent-2", "silent-3"]) settle(b, id);
  assert.equal(calls.idle, 0);
  assert.equal(calls.prompt, 0);
  show(b, "r1");
  settle(b, "r1");
  assert.equal(calls.idle, 1);
});

test("a repeated open for one dialog counts once, and an unknown id is inert", () => {
  const b = bus(),
    { watch, calls } = watcher();
  watch.bind(b, () => SESSION);
  show(b, "r1");
  show(b, "r1");
  assert.equal(calls.prompt, 1);
  assert.equal(watch.pending, 1);
  settle(b, "never-opened");
  assert.equal(calls.idle, 0);
  settle(b, "r1");
  assert.equal(calls.idle, 1);
});

test("only dialogs shown on this session count, even if another session asked", () => {
  const b = bus(),
    { watch, calls } = watcher();
  watch.bind(b, () => SESSION);
  show(b, "elsewhere", "other-session");
  assert.equal(watch.pending, 0, "another session's dialog does not displace this pane");
  assert.equal(calls.prompt, 0);
  show(b, "here");
  settle(b, "here", "other-session");
  assert.equal(watch.pending, 1, "a close must come from the displaying session");
  settle(b, "here");
  assert.equal(calls.idle, 1);
  // A retired session lookup counts no dialog.
  const retired = watcher();
  retired.watch.bind(b, () => {
    throw new Error("stale session");
  });
  show(b, "r1");
  assert.equal(retired.watch.pending, 0);
});

test("a malformed span is ignored, never thrown back into the dialog", () => {
  const b = bus(),
    { watch, calls } = watcher();
  watch.bind(b, () => SESSION);
  for (const payload of [
    undefined,
    null,
    42,
    "text",
    {},
    new Proxy(span("proxied", "open"), {}),
    { ...span("ok", "open"), sessionId: 5 },
    { ...span("ok", "open"), sessionId: "" },
    span("", "open"),
    span(7, "open"),
    span("x".repeat(257), "open"),
    span("ok", "shown"),
  ])
    b.emit(APPROVAL_UI_EVENT, payload);
  assert.equal(calls.prompt, 0);
  assert.equal(watch.pending, 0);
  // Well-formed spans, at the ID length limit, still count.
  const longest = "x".repeat(256);
  show(b, longest);
  settle(b, longest);
  assert.deepEqual(calls, { prompt: 1, idle: 1 });
});

test("a bound watch keeps its dialog when the 65th pending session evicts the oldest", () => {
  const b = bus(),
    ledger = approvalLedger(b),
    { watch } = watcher();
  show(b, "early");
  for (let i = 0; i < 64; i++) {
    show(b, `done-${i}`, `past-${i}`);
    settle(b, `done-${i}`, `past-${i}`);
  }
  for (let i = 1; i < 64; i++) show(b, `ask-${i}`, `other-${i}`);
  watch.bind(b, () => SESSION, ledger.snapshot(SESSION));
  assert.equal(watch.pending, 1, "settled sessions do not consume the 64 slots");

  show(b, "ask-64", "other-64");
  assert.deepEqual(ledger.snapshot(SESSION).ids, []);
  for (let i = 1; i <= 64; i++) assert.deepEqual(ledger.snapshot(`other-${i}`).ids, [`ask-${i}`]);
  assert.equal(watch.pending, 1);
  settle(b, "early");
  assert.equal(watch.pending, 0);
});

test("beyond the open-dialog limit the pane stays aside until the watch is unbound", () => {
  const b = bus(),
    { watch, calls } = watcher();
  const off = watch.bind(b, () => SESSION);
  for (let i = 0; i < 129; i++) show(b, `r${i}`);
  assert.equal(watch.pending, 129);
  for (let i = 0; i < 129; i++) settle(b, `r${i}`);
  assert.equal(watch.pending, 1, "an untracked dialog may still be on screen");
  assert.equal(calls.idle, 0);
  off();
  assert.equal(watch.pending, 0);
});

test("a throwing observer cannot take the approval dialog down with it", () => {
  const b = bus();
  const watch = new ApprovalWatch({
    onPrompt: () => {
      throw new Error("pane exploded");
    },
    onIdle: () => {
      throw new Error("reopen exploded");
    },
  });
  watch.bind(b, () => SESSION);
  // The integration emits synchronously before it shows the dialog, so a
  // throw here would propagate into the ask instead of showing it.
  show(b, "r1");
  settle(b, "r1");
  assert.equal(watch.pending, 0);
});

test("unbinding detaches the channel so a shut-down session stops yielding", () => {
  const b = bus(),
    { watch, calls } = watcher();
  const off = watch.bind(b, () => SESSION);
  assert.equal(b.count(APPROVAL_UI_EVENT), 1);
  off();
  assert.equal(b.count(APPROVAL_UI_EVENT), 0);
  show(b, "r1");
  assert.equal(calls.prompt, 0);
});

/**
 * The extension's pane wiring, reduced to what decides visibility. The mount
 * tears itself down the moment it closes -- `done()` settles `ui.custom` on a
 * microtask, so its cleanup always wins the race against the user answering the
 * dialog -- and the docked reopen is deferred exactly as the real `setTimeout`
 * defers it, which `flush` stands in for.
 */
const wiring = (mode) => {
  const log = [],
    deferred = [],
    yielding = new PaneYield();
  let close;
  const mount = () => {
    log.push("open");
    close = () => {
      log.push("close");
      close = undefined;
    };
  };
  // The production handlers, not a second copy of them: the only thing stubbed
  // is what the pane is made of and when the deferred reopen runs.
  const watch = new ApprovalWatch(
    paneYieldHandlers(yielding, {
      open: () => !!close,
      floating: () => mode === "floating",
      close: () => close,
      pending: () => watch.pending,
      reopen: mount,
      defer: (task) => deferred.push(task),
    }),
  );
  mount();
  return {
    watch,
    yielding,
    log,
    close: () => close?.(),
    flush: () => {
      for (const task of deferred.splice(0)) task();
    },
  };
};

test("a docked pane that closed to yield is rebuilt once the last dialog closes", () => {
  const b = bus(),
    pane = wiring("docked");
  pane.watch.bind(b, () => SESSION);
  show(b, "r1");
  // The teardown runs long before the answer; the intent to reopen must outlive it.
  assert.deepEqual(pane.log, ["open", "close"]);
  assert.equal(pane.yielding.active, true);
  show(b, "r2");
  assert.deepEqual(pane.log, ["open", "close"], "the second ask finds the pane already away");
  settle(b, "r1");
  pane.flush();
  assert.deepEqual(pane.log, ["open", "close"], "one ask is still on screen");
  settle(b, "r2");
  pane.flush();
  assert.deepEqual(pane.log, ["open", "close", "open"]);
  assert.equal(pane.yielding.active, false);
});

test("a floating pane stays mounted for an ask: Joinery steps it aside", () => {
  const b = bus(),
    pane = wiring("floating");
  pane.watch.bind(b, () => SESSION);
  show(b, "r1");
  assert.equal(pane.yielding.active, false, "nothing closed to make way");
  assert.equal(mountable(pane.yielding, pane.watch.pending), false, "nothing opens over the ask");
  settle(b, "r1");
  pane.flush();
  assert.deepEqual(pane.log, ["open"], "never closed or rebuilt");
});

/** Mounting during an ask can replace the dialog without settling it. The
 * forwarding integration can treat the abandoned ask as a denial. */
test("the pane refuses to mount over an ask, or into the gap held open for one", () => {
  const b = bus(),
    pane = wiring("docked");
  pane.watch.bind(b, () => SESSION);
  assert.equal(mountable(pane.yielding, pane.watch.pending), true, "nothing is in the way yet");
  show(b, "r1");
  // The dialog is on screen and the docked pane has already stepped aside: both
  // halves of the guard say no, and they say no independently.
  assert.equal(pane.watch.pending, 1);
  assert.equal(pane.yielding.active, true);
  assert.equal(mountable(pane.yielding, pane.watch.pending), false);
  settle(b, "r1");
  // Decided, but the rebuild has not run: the yield is spent, so a user pressing
  // the shortcut now is mounting into an empty screen, which is allowed.
  assert.equal(mountable(pane.yielding, pane.watch.pending), true);
  pane.flush();
  assert.deepEqual(pane.log, ["open", "close", "open"]);
  // An ask with no pane to displace still blocks a mount.
  const b2 = bus(),
    bare = wiring("docked");
  bare.watch.bind(b2, () => SESSION);
  bare.close();
  show(b2, "r2");
  assert.equal(mountable(bare.yielding, bare.watch.pending), false, "a dialog alone is enough");
});

test("unbinding forgets the dialogs it can no longer hear close", () => {
  const b = bus(),
    pane = wiring("docked");
  const unbind = pane.watch.bind(b, () => SESSION);
  show(b, "r1");
  assert.equal(pane.watch.pending, 1);
  unbind();
  // No close can reach a watch that is not listening, so a dialog left on the
  // books would report pending forever and refuse every later mount.
  assert.equal(pane.watch.pending, 0);
  assert.equal(mountable(new PaneYield(), pane.watch.pending), true);
});

const tick = () => new Promise((resolve) => setImmediate(resolve));
const queuedPane = (t) => {
  const queueKey = Symbol.for("nixos-config.pi.ui-prompt-queue.v1");
  delete globalThis[queueKey];
  t.after(() => {
    delete globalThis[queueKey];
  });
  const b = bus(),
    yielding = new PaneYield(),
    deferred = [];
  let request,
    releaseBlocker,
    answer,
    mounts = 0,
    permissionShown = false;
  const ui = {
    input: () =>
      new Promise((resolve) => {
        releaseBlocker = resolve;
      }),
    confirm: () =>
      new Promise((resolve) => {
        permissionShown = true;
        answer = resolve;
      }),
    select: async () => undefined,
    editor: async () => undefined,
    custom: (factory) =>
      new Promise((resolve) => {
        factory({}, {}, {}, resolve);
      }),
  };
  promptQueue({ on: (_event, handler) => handler({}, { mode: "tui", hasUI: true, ui }) });
  const handlers = paneYieldHandlers(yielding, {
    open: () => !!request,
    close: () => request?.close,
    floating: () => false,
    pending: () => watch.pending,
    reopen: () => {
      void open();
    },
    defer: (task) => deferred.push(task),
  });
  const watch = new ApprovalWatch(handlers);
  watch.bind(b, () => SESSION);
  const open = async () => {
    if (request || !mountable(yielding, watch.pending)) return;
    const attempt = (request = new PaneRequest());
    try {
      await ui.custom((_tui, _theme, _kb, done) => {
        if (attempt.mount(done, yielding, watch.pending)) mounts++;
        return { render: () => [], invalidate() {} };
      });
    } finally {
      request = undefined;
      if (!watch.pending) handlers.onIdle();
    }
  };
  return {
    b,
    watch,
    yielding,
    open,
    ui,
    mounts: () => mounts,
    permissionShown: () => permissionShown,
    releaseBlocker: () => releaseBlocker(),
    answer: () => answer(true),
    close: () => request?.close(),
    flush: () => {
      for (const task of deferred.splice(0)) task();
    },
  };
};

test("a queued pane yields to an approval behind it in the real PromptQueue", async (t) => {
  const h = queuedPane(t);
  const blocker = h.ui.input();
  await tick();
  const opening = h.open();
  show(h.b, "queued");
  const approval = h.ui.confirm();
  assert.equal(h.yielding.active, true, "yield is recorded before there is a done handle");
  h.releaseBlocker();
  await blocker;
  await opening;
  await tick();
  assert.equal(h.mounts(), 0, "cancelled factory never builds the Agents panel");
  assert.equal(h.permissionShown(), true, "the queued approval gets the prompt slot");
  assert.equal(h.watch.pending, 1);
  h.answer();
  await approval;
  settle(h.b, "queued");
  h.flush();
  await tick();
  assert.equal(h.mounts(), 1, "one fresh pane returns after the approval");
  h.close();
  await tick();
});

test("a close before dequeue cannot consume the queued pane's reopen intent", async (t) => {
  const h = queuedPane(t);
  const blocker = h.ui.input();
  await tick();
  const opening = h.open();
  show(h.b, "early");
  settle(h.b, "early");
  h.flush();
  assert.equal(h.yielding.active, true, "the old queued request has not torn down yet");
  h.releaseBlocker();
  await blocker;
  await opening;
  assert.equal(h.mounts(), 0);
  h.flush();
  await tick();
  assert.equal(h.mounts(), 1);
  h.flush();
  assert.equal(h.mounts(), 1, "restoration is not duplicated");
  h.close();
  await tick();
});

test("a reentrant close and failed pane disposal still release the prompt slot exactly once", () => {
  const calls = [];
  const request = new PaneRequest(() => calls.push("closing"));
  assert.equal(
    request.mount(() => calls.push("done"), new PaneYield(), 0),
    true,
  );
  request.own({
    dispose() {
      calls.push("dispose");
      request.close();
      throw new Error("failed to dispose pane");
    },
  });
  assert.throws(request.close, /failed to dispose pane/);
  request.close();
  assert.deepEqual(calls, ["closing", "dispose", "done"]);
});

test("mount rechecks pending approvals even without a prior cancellation callback", () => {
  const request = new PaneRequest(),
    yielding = new PaneYield();
  let settled = 0;
  assert.equal(
    request.mount(() => settled++, yielding, 1),
    false,
  );
  request.close();
  assert.equal(settled, 1);
  assert.equal(yielding.active, true);
});

test("an ask that lands during the rebuild re-arms instead of reopening over it", () => {
  const b = bus(),
    pane = wiring("docked");
  pane.watch.bind(b, () => SESSION);
  show(b, "r1");
  settle(b, "r1");
  // The rebuild is a macrotask: a fresh ask can reach the dialog first, and
  // reopening over it would hold the prompt queue and end as a denial.
  show(b, "r2");
  pane.flush();
  assert.deepEqual(pane.log, ["open", "close"]);
  assert.equal(pane.yielding.active, true, "re-armed for the ask now on screen");
  settle(b, "r2");
  pane.flush();
  assert.deepEqual(pane.log, ["open", "close", "open"]);
});
