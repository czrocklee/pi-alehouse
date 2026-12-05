import assert from "node:assert/strict";
import test from "node:test";
import {
  communicationEnvelopeBytes,
  communicationTextUnits,
  NEXT_WAIT_REMINDER,
} from "../../../dist/packages/hearth/core/communication-envelope.js";
import { requestUserStop } from "../../../dist/packages/steward/runtime/user-stop.js";
import { deferred, ended, fixture, task, until } from "../../support/controller-fixture.mjs";
import {
  code,
  create,
  run,
  runOf,
  send,
  settle,
  toolsFor,
} from "../../support/owner-tools-fixture.mjs";

const args = send("orca", { message: "Use A" });
const update = (message, agent = "orca", task = 1, label = "task") => ({
  agent,
  task,
  label,
  message,
});
const refused = (reply, task = 1) => {
  assert.equal(Object.hasOwn(reply, "sent"), false);
  assert.deepEqual(reply.action, {
    type: "agent_send",
    agent: "orca",
    task,
    delivery: "refused_unread_updates",
  });
  if (reply.updates?.length) assert.equal(reply.reason, "update");
  assert.deepEqual(
    reply.tasks.map((row) => [row.agent, row.task]),
    [["orca", task]],
  );
};
const accepted = (reply, agent = "orca", task = 1) => {
  assert.equal(Object.hasOwn(reply, "sent"), false);
  assert.deepEqual(reply.action, { type: "agent_send", agent, task, delivery: "steered" });
};

async function spawn(f, call, agent = "orca", label = "task") {
  const index = f.ports.length;
  await call("agent_spawn", create({ agent, label }), `spawn-${agent}`);
  await until(() => f.ports[index]?.streaming);
  return f.ports[index];
}

function crossInputLease(t, f, port, cross) {
  const readiness = t.mock.method(port, "canInput");
  const held = f.owner.assertHeld.bind(f.owner);
  t.mock.method(f.owner, "assertHeld", () => {
    held();
    // A streaming send checks the lease before readiness and again after the
    // steer gate. Change authority at the latter check, not in preflight.
    if (cross && readiness.mock.calls.some(({ result }) => result === true)) {
      const change = cross;
      cross = undefined;
      change();
    }
  });
}

function holdUnsentPublication(t, f) {
  const entered = deferred(),
    release = deferred();
  const bind = f.controller.bindModelCommunication.bind(f.controller);
  let delay = true;
  t.mock.method(f.controller, "bindModelCommunication", () => {
    const publisher = bind();
    return {
      async publishModelResult(request, options) {
        if (delay && request.kind === "unsent") {
          delay = false;
          entered.resolve();
          await release.promise;
        }
        return publisher.publishModelResult(request, options);
      },
    };
  });
  return {
    reached: (send) =>
      // Propagate an unexpected early failure rather than hanging at the gate.
      Promise.race([
        entered.promise,
        send.then(() => assert.fail("expected refusal to reach the held publisher")),
      ]),
    release: release.resolve,
  };
}

for (const observer of ["agent_read", "agent_wait"])
  test(`${observer} may publish the report first; send uses the live queue, not a model request order`, async (t) => {
    const f = await fixture(t),
      { call } = toolsFor(f),
      port = await spawn(f, call);
    const message = '\n  Use B instead 🚀\r\nLinks: \\"original\\"  ';
    let observing;
    if (observer === "agent_wait") {
      observing = call(observer, { agents: ["orca"], timeout_sec: 3 }, "observe");
      port.callbacks.update(message);
    } else {
      port.callbacks.update(message);
      observing = call(observer, { agent: "orca" }, "observe");
    }
    // No intervening model request or receipt of the result. Local publication
    // suffices, even when the observation Promise has not been awaited here.
    const sending = call("agent_send", args, "after-local-publication");
    const [observation, sent] = await Promise.all([observing, sending]);
    assert.deepEqual(observation.updates, [update(message)]);
    accepted(sent);
    assert.equal(sent.updates, undefined);
    assert.deepEqual(port.inputs, [args.message]);
  });

test("a send to a task still queued for a dependency joins the brief, not a steer", async (t) => {
  const f = await fixture(t, { controller: { concurrency: 2 } }),
    { call } = toolsFor(f);
  await call("agent_spawn", create({ agent: "birch", label: "Find sources" }), "source");
  await until(() => f.ports[0]?.streaming);
  await call(
    "agent_spawn",
    create({ agent: "reviewer", prompt: "Review the findings.", after: ["birch"] }),
    "queued",
  );
  const joined = await call(
    "agent_send",
    send("reviewer", { message: "also cite the appendix" }),
    "join-brief",
  );
  assert.deepEqual(joined, {
    action: { type: "agent_send", agent: "reviewer", task: 1, delivery: "added_to_brief" },
    reason: "not_waited",
    next: NEXT_WAIT_REMINDER,
    tasks: [
      { agent: "reviewer", task: 1, status: "queued", label: "task", queued_for: "dependencies" },
    ],
  });
  assert.equal(f.ports.length, 1, "the queued Agent never started; nothing was steered");
  assert.deepEqual(f.ports[0].inputs, [], "the running Agent received no input");
});

test("an update accepted during preparation blocks both copies of the same send ID; a new ID can send", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f),
    port = await spawn(f, call);
  const original = f.controller.send.bind(f.controller);
  const message = '\n  A loses data; keep these bytes "exact". 🚀\n';
  let prepared = 0;
  t.mock.method(f.controller, "send", (id, agent, body, options) =>
    original(id, agent, body, {
      ...options,
      prepare() {
        options.prepare();
        if (++prepared === 1) port.callbacks.update(message);
      },
    }),
  );
  const replies = await Promise.all([
    call("agent_send", { ...args, wait: true }, "same-id"),
    call("agent_send", args, "same-id"),
  ]);
  for (const reply of replies) refused(reply);
  assert.deepEqual(
    replies.flatMap((reply) => reply.updates ?? []),
    [update(message)],
  );
  assert.equal(prepared, 1, "replay does not run preparation again");
  assert.deepEqual(port.inputs, []);
  assert.equal(f.events.filter(({ kind }) => kind === "steer").length, 0);
  const replay = await call("agent_send", args, "same-id");
  refused(replay);
  assert.equal(replay.updates, undefined);
  await assert.rejects(
    call("agent_send", { ...args, message: "changed" }, "same-id"),
    code("REQUEST_CONFLICT"),
  );
  accepted(await call("agent_send", args, "fresh-id"));
  assert.deepEqual(port.inputs, [args.message]);
  assert.equal(f.controller.stats().runs, 1);
});

test("abort after input readiness neither publishes reports nor binds the send ID", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f),
    port = await spawn(f, call);
  const interrupt = new AbortController();
  const message = "Keep this report after abort";
  port.callbacks.update(message);
  crossInputLease(t, f, port, () => interrupt.abort());

  await assert.rejects(
    call("agent_send", args, "interrupted", undefined, interrupt.signal),
    code("TOOL_INTERRUPTED"),
  );
  assert.deepEqual(f.controller.pendingUpdates(runOf(f, "orca")), [{ message }]);
  assert.deepEqual(port.inputs, []);
  assert.equal(f.events.filter(({ kind }) => kind === "steer").length, 0);
  assert.deepEqual((await call("agent_read", { agent: "orca" })).updates, [update(message)]);

  accepted(await call("agent_send", args, "interrupted"));
  assert.deepEqual(port.inputs, [args.message], "interruption did not bind the request ID");
});

for (const reenabled of [false, true])
  test(`a routing change after input readiness commits neither input nor refusal (${reenabled ? "Off/On" : "Off"})`, async (t) => {
    const routing = { enabled: true, revision: 0 };
    const f = await fixture(t, { controller: { admission: () => ({ ...routing }) } }),
      { call } = toolsFor(f),
      port = await spawn(f, call);
    if (reenabled) port.callbacks.update("read me first");
    crossInputLease(t, f, port, () => {
      routing.enabled = false;
      routing.revision++;
      if (reenabled) {
        routing.enabled = true;
        routing.revision++;
      }
    });
    await assert.rejects(call("agent_send", args, "crossing"), code("DELEGATION_OFF"));
    assert.deepEqual(port.inputs, []);
    assert.equal(
      f.events.some(({ kind }) => kind === "steer"),
      false,
    );
    routing.enabled = true;
    if (reenabled) {
      const read = await call("agent_read", { agent: "orca" });
      assert.deepEqual(read.updates, [update("read me first")]);
    }
    accepted(await call("agent_send", args, "crossing"));
    assert.deepEqual(port.inputs, [args.message]);
  });

test("an interrupted or stale send to an ended task cannot bind its ID through reuse", async (t) => {
  const state = { enabled: true, revision: 0 };
  const f = await fixture(t, { controller: { admission: () => ({ ...state }) } });
  const { call } = toolsFor(f),
    port = await spawn(f, call);
  port.finish("ended");
  await settle(f, "orca");
  const { agent_id } = f.controller.findAgent("orca");
  const held = f.owner.assertHeld.bind(f.owner);
  let trip;
  t.mock.method(f.owner, "assertHeld", () => {
    held();
    if (trip) {
      const change = trip;
      trip = undefined;
      change();
    }
  });
  for (const which of ["abort", "revision"]) {
    const abort = new AbortController();
    await assert.rejects(
      f.controller.send(which, agent_id, which, {
        signal: abort.signal,
        prepare() {
          trip = which === "abort" ? () => abort.abort() : () => state.revision++;
        },
      }),
      { code: which === "abort" ? "TOOL_INTERRUPTED" : "DELEGATION_OFF" },
    );
  }
  await call("agent_run", run("orca"));
  await until(() => port.streaming);
  for (const which of ["abort", "revision"]) {
    const sent = await f.controller.send(which, agent_id, which);
    assert.equal(sent.delivery, "steered");
    assert.equal(sent.view.task, 2);
  }
});

test("fresh Hearth send cannot steer after the first question, even before settlement", async (t) => {
  const { controller: c, ports, events } = await fixture(t, { family: "plain" });
  const original = await c.submit("first", task("Compare options", { name: "orca" }));
  const { agent_id, run_id } = original;
  await until(() => ports[0]?.streaming);
  const [port] = ports;
  const steer = t.mock.method(port, "steer");
  const question = "Which option should I use?";
  assert.equal(port.callbacks.question(question), "recorded");
  const before = [...events];
  const ordinary = await c.send("ordinary", agent_id, "Use A");
  const message = "Option A is ready";
  port.callbacks.update(message);
  const guardedSend = () => c.send("guarded", agent_id, "Use A", { deferIfUpdates: true });
  const guarded = await guardedSend();

  assert.deepEqual([ordinary.delivery, guarded.delivery], ["not_delivered", "not_delivered"]);
  assert.equal(steer.mock.callCount(), 0);
  assert.deepEqual(events, before, "no approval-invalidating context event");
  assert.deepEqual(c.pendingUpdates(run_id), [{ message }]);
  assert.equal(c.view(run_id).status, "running");
  assert.equal(port.canInput(), true);
  assert.equal(c.pendingQuestion(agent_id), undefined, "not yet answerable");

  port.finish("Waiting for a choice");
  await ended(c, original);
  const pending = c.pendingQuestion(agent_id);
  assert.equal(pending?.run_id, run_id);
  assert.equal(pending.text, question);
  const answer = "Choose option A.";
  const next = await c.answer("explicit-answer", agent_id, pending.question_id, answer);
  assert.notEqual(next.run_id, run_id);
  await until(() => port.streaming && port.calls.length === 2);
  assert.equal(port.calls[1].prompt, answer);

  const replay = await guardedSend();
  assert.equal(replay.delivery, "not_delivered");
  assert.equal(replay.view.run_id, run_id);
  assert.equal(steer.mock.callCount(), 0, "no replay delivered to the later Run");
});

test("known send identity precedes disposal of the original observation scope", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f),
    port = await spawn(f, call),
    c = f.controller,
    { agent_id } = c.findAgent("orca");
  const expired = {
    deferIfUpdates: true,
    get signal() {
      throw new Error("an accepted or conflicting request must not inspect signal");
    },
  };
  for (const delivery of ["steered", "updates_pending"]) {
    if (delivery === "updates_pending") port.callbacks.update("queued");
    const id = `recorded-${delivery}`;
    assert.equal(
      (await c.send(id, agent_id, "original", { deferIfUpdates: true })).delivery,
      delivery,
    );
    assert.equal((await c.send(id, agent_id, "original", expired)).delivery, delivery);
    await assert.rejects(c.send(id, agent_id, "changed", expired), { code: "REQUEST_CONFLICT" });
  }
  assert.deepEqual(port.inputs, ["original"]);
});

test("send replays within a 512-ID Owner-wide FIFO window and is fresh after eviction", async (t) => {
  const admission = { enabled: true, revision: 0 };
  const setAdmission = (enabled) => {
    admission.enabled = enabled;
    admission.revision++;
  };
  const f = await fixture(t, { controller: { concurrency: 2, admission: () => admission } }),
    { call } = toolsFor(f),
    port = await spawn(f, call),
    peer = await spawn(f, call, "peer"),
    c = f.controller;
  peer.finish("idle but resident");
  await settle(f, "peer");
  const idle = c.findAgent("peer");
  assert.equal(c.view(idle.run_id).resident, true);

  const { agent_id, run_id } = c.findAgent("orca");
  const sendOriginal = (message = args.message) => c.send("original", agent_id, message);
  const sendRefusal = () => c.send("refusal", agent_id, "refused input", { deferIfUpdates: true });
  const fill = async (index) => {
    const sent = await c.send(`filler-${index}`, idle.agent_id, "idle input");
    assert.equal(sent.delivery, "not_delivered");
    assert.equal(sent.view.run_id, idle.run_id);
  };

  port.callbacks.update("blocks the first send");
  assert.equal((await sendRefusal()).delivery, "updates_pending");
  await call("agent_read", { agent: "orca" });
  assert.equal((await sendOriginal()).delivery, "steered");
  for (let index = 1; index <= 510; index++) await fill(index);
  assert.equal((await sendRefusal()).delivery, "updates_pending", "refusal still retained");
  await fill(511);

  const replay = await sendOriginal();
  assert.equal(replay.delivery, "steered");
  assert.equal(replay.view.run_id, run_id);
  assert.deepEqual(port.inputs, [args.message]);
  await assert.rejects(sendOriginal("changed"), { code: "REQUEST_CONFLICT" });
  // The earlier refusal has already fallen out and must pass fresh admission.
  setAdmission(false);
  await assert.rejects(sendRefusal(), { code: "DELEGATION_OFF" });

  setAdmission(true);
  await fill(512);
  setAdmission(false);
  await assert.rejects(sendOriginal(), { code: "DELEGATION_OFF" });
  assert.deepEqual(port.inputs, [args.message]);

  setAdmission(true);
  const fresh = await sendOriginal();
  assert.equal(fresh.delivery, "steered");
  assert.equal(fresh.view.run_id, run_id);
  await until(() => port.inputs.length === 2);
  assert.deepEqual(port.inputs, [args.message, args.message]);
});

test("interruption of a settling send cannot hide a sibling's recorded identity", async (t) => {
  const f = await fixture(t, { controller: { concurrency: 2 } }),
    { call } = toolsFor(f),
    port = await spawn(f, call),
    c = f.controller;
  await spawn(f, call, "peer");
  const peer = c.findAgent("peer");
  c.stop(runOf(f, "peer"));
  const interrupted = new AbortController();
  const waiting = c.send("race", peer.agent_id, "same text", {
    signal: interrupted.signal,
    deferIfUpdates: true,
  });
  port.callbacks.update("retained");
  const other = await c.send("race", c.findAgent("orca").agent_id, "same text", {
    deferIfUpdates: true,
  });
  assert.equal(other.delivery, "updates_pending");
  interrupted.abort();
  await assert.rejects(waiting, { code: "REQUEST_CONFLICT" });
  assert.deepEqual(port.inputs, []);
});

test("a refusal aborted before publication keeps its report for one replay", async (t) => {
  const f = await fixture(t),
    held = holdUnsentPublication(t, f),
    { call } = toolsFor(f),
    port = await spawn(f, call);
  const id = runOf(f, "orca");
  const message = "Retained after publication abort";
  port.callbacks.update(message);
  const interrupt = new AbortController();
  const blocked = call("agent_send", args, "blocked", undefined, interrupt.signal);
  try {
    await held.reached(blocked);
    interrupt.abort();
  } finally {
    held.release();
  }
  const aborted = await blocked;
  refused(aborted);
  assert.equal(aborted.reason, "aborted");
  assert.equal(aborted.updates, undefined);
  assert.deepEqual(f.controller.pendingUpdates(id), [{ message }]);

  // The refusal bound the ID even though the aborted observation consumed nothing.
  await assert.rejects(
    call("agent_send", { ...args, message: "changed" }, "blocked"),
    code("REQUEST_CONFLICT"),
  );
  const fresh = new AbortController();
  const replay = await call("agent_send", args, "blocked", undefined, fresh.signal);
  refused(replay);
  assert.deepEqual(replay.updates, [update(message)]);
  assert.deepEqual(f.controller.pendingUpdates(id), []);
  const drained = await call("agent_send", args, "blocked");
  refused(drained);
  assert.equal(drained.reason, "not_waited");
  assert.equal(drained.updates, undefined);
  assert.deepEqual(port.inputs, []);
  assert.equal(
    f.events.some(({ kind }) => kind === "steer"),
    false,
  );
});

test("a refused send stays refused if wait publishes first and the Agent is reused before the reply", async (t) => {
  const f = await fixture(t),
    held = holdUnsentPublication(t, f),
    { call } = toolsFor(f),
    port = await spawn(f, call);
  const original = runOf(f, "orca");
  port.callbacks.update("accepted before either send");
  const blocked = call("agent_send", args, "blocked");
  try {
    await held.reached(blocked);
    assert.deepEqual(port.inputs, []);
    const waited = await call("agent_wait", { agents: ["orca"], timeout_sec: 0 });
    assert.deepEqual(waited.updates, [update("accepted before either send")]);
    accepted(await call("agent_send", args, "after-wait"));
    assert.deepEqual(port.inputs, [args.message]);

    port.finish("original result");
    await settle(f, "orca");
    await call("agent_run", run("orca", { label: "Replacement" }), "replacement");
    await until(() => port.streaming && port.calls.length === 2);
    assert.notEqual(runOf(f, "orca"), original);
    port.callbacks.update("replacement report");
  } finally {
    held.release();
  }
  const stale = await blocked;
  refused(stale);
  assert.equal(stale.updates, undefined, "the racing wait consumed the report exactly once");
  assert.equal(stale.tasks[0].result, "original result");
  const replay = await toolsFor(f).call("agent_send", args, "blocked");
  refused(replay);
  assert.equal(replay.updates, undefined, "never reads the replacement Run's report");
  assert.deepEqual(port.inputs, [], "no replay delivered to the replacement");
  assert.deepEqual((await call("agent_read", { agent: "orca" })).updates, [
    update("replacement report", "orca", 2, "Replacement"),
  ]);
});

test("reentrant post-admission reports cannot retract delivery or advance its report boundary", async (t) => {
  const reentrant = "report from onContextChange";
  let reportAfterAdmission;
  const f = await fixture(t, {
      controller: {
        onContextChange(event) {
          if (event.kind === "steer") reportAfterAdmission();
        },
      },
    }),
    { call } = toolsFor(f),
    port = await spawn(f, call);
  const steer = t.mock.method(port, "steer");
  reportAfterAdmission = () => {
    assert.equal(steer.mock.callCount(), 0, "the SDK has not been called yet");
    port.callbacks.update(reentrant);
  };
  port.deliveryGate = deferred();
  port.callbacks.update("already observed report");
  await call("agent_read", { agent: "orca" });

  const first = await call("agent_send", args, "accepted");
  accepted(first);
  assert.deepEqual(first.updates, [update(reentrant)]);
  await until(() => steer.mock.callCount() === 1);
  assert.deepEqual(port.inputs, [], "accepted input is still held before delivery");
  port.callbacks.update("later while SDK delivery is held");
  const replay = await call("agent_send", args, "accepted");
  assert.deepEqual(replay.action, first.action);
  assert.deepEqual(replay.updates, [update("later while SDK delivery is held")]);
  assert.equal((await call("agent_send", args, "accepted")).updates, undefined);
  assert.equal(steer.mock.callCount(), 1);
  assert.deepEqual(
    steer.mock.calls[0].arguments.slice(2),
    ["parent", 1],
    "neither report accepted after the final guard belongs to the admission boundary",
  );
  port.deliveryGate.resolve();
  await until(() => port.inputs.length === 1);
  assert.deepEqual(port.inputs, [args.message]);
});

test("send admission and refusal publication are scoped to the exact Run, not an Agent or the Owner", async (t) => {
  const f = await fixture(t, { controller: { concurrency: 2 } }),
    { call } = toolsFor(f),
    port = await spawn(f, call, "orca", "Original"),
    peer = await spawn(f, call, "other");
  const original = runOf(f, "orca");
  peer.callbacks.update("peer report");
  port.callbacks.update("old same-Agent report");
  port.finish("original done");
  await settle(f, "orca");
  await call("agent_run", run("orca", { label: "Current" }), "follow-up");
  await until(() => port.streaming && port.calls.length === 2);

  const sent = await call("agent_send", args, "current-clear");
  accepted(sent, "orca", 2);
  assert.equal(sent.updates, undefined);
  port.callbacks.update("current report");
  const blocked = await call("agent_send", args, "current-pending");
  refused(blocked, 2);
  assert.deepEqual(blocked.updates, [update("current report", "orca", 2, "Current")]);
  assert.equal(blocked.updates_pending, undefined);
  assert.deepEqual(port.inputs, [args.message]);
  assert.equal(f.controller.view(original).pending_updates, 1);
  assert.equal(f.controller.view(runOf(f, "other")).pending_updates, 1);
  assert.deepEqual((await call("agent_wait", { timeout_sec: 0 })).updates, [
    update("peer report", "other"),
    update("old same-Agent report", "orca", 1, "Original"),
  ]);
});

test("host feedback alone defers send; user Stop remains available with feedback pending", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f),
    port = await spawn(f, call);
  const id = runOf(f, "orca");
  port.callbacks.hostFeedback("Host blocked 'write'.");
  const [hostUpdate] = f.controller.pendingUpdates(id);
  const reply = await call("agent_send", args, "host-blocked");
  refused(reply);
  assert.equal(hostUpdate.source, "host");
  assert.deepEqual(reply.updates, [{ ...update(hostUpdate.message), source: "host" }]);
  assert.deepEqual(port.inputs, []);

  port.callbacks.hostFeedback("Host blocked 'bash'.");
  const pending = f.controller.pendingUpdates(id);
  assert.equal(pending.length, 1, "publication freed the independent host slot");
  assert.equal(pending[0].source, "host");
  port.autoStop = true;
  const notices = [];
  const stopped = requestUserStop(
    (run_id) => f.controller.stop(run_id, { source: "user" }),
    { sendMessage: (value) => notices.push(value) },
    id,
  );
  assert.equal(stopped.result, "stop_requested");
  await settle(f, "orca");
  assert.equal(port.stopped, 1);
  assert.equal(f.controller.view(id).stop_source, "user");
  assert.equal(notices.length, 1);
  assert.deepEqual(f.controller.pendingUpdates(id), pending, "Stop is not publication");

  const ended = await call("agent_send", args, "already-stopped");
  assert.equal(Object.hasOwn(ended, "sent"), false);
  assert.deepEqual(ended.action, {
    type: "agent_send",
    agent: "orca",
    task: 1,
    delivery: "input_closed",
  });
  assert.deepEqual(ended.updates, [{ ...update(pending[0].message), source: "host" }]);
});

test("refused send returns only a bounded prefix of whole reports and frees exactly those slots", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f),
    port = await spawn(f, call);
  const id = runOf(f, "orca");
  // 8192 UTF-16 units each, including astral text and JSON-escaped characters.
  const bodies = [0, 1, 2].map((index) => `${index}:` + '甲🚀\n"'.repeat(1638));
  bodies.push(...Array.from({ length: 13 }, (_, index) => `report ${index}`));
  for (const message of bodies) port.callbacks.update(message);
  const full = () =>
    assert.throws(() => port.callbacks.update("no eviction"), { code: "UPDATE_QUEUE_FULL" });
  full();

  const reply = await call("agent_send", args, "first-page");
  refused(reply);
  assert(communicationTextUnits(reply) <= 16_384);
  assert(communicationEnvelopeBytes(reply) <= 65_536);
  const shown = reply.updates.length;
  assert(shown > 0 && shown < bodies.length);
  assert.deepEqual(
    reply.updates,
    bodies.slice(0, shown).map((message) => update(message)),
  );
  assert.equal(reply.updates_pending, bodies.length - shown);
  assert.deepEqual(
    f.controller.pendingUpdates(id),
    bodies.slice(shown).map((message) => ({ message })),
  );
  const replacements = Array.from({ length: shown }, (_, index) => `replacement ${index}`);
  for (const message of replacements) port.callbacks.update(message);
  full();

  const remaining = [...bodies.slice(shown), ...replacements];
  const observed = [];
  let page = await call("agent_send", args, "still-pending");
  refused(page);
  do {
    assert(page.updates?.length, "each page presents at least one whole report");
    observed.push(...page.updates);
    if (page.updates_pending === undefined) break;
    assert.equal(page.updates_pending, remaining.length - observed.length);
    page = await call("agent_read", { agent: "orca" });
  } while (observed.length < remaining.length);
  assert.deepEqual(
    observed,
    remaining.map((message) => update(message)),
  );
  assert.deepEqual(port.inputs, []);
  accepted(await call("agent_send", args, "drained"));
  assert.deepEqual(port.inputs, [args.message]);
});

test("default Hearth send does not gate on pending reports; opt-in refusal does not spend steer quota", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f),
    port = await spawn(f, call);
  const id = runOf(f, "orca"),
    agentId = f.controller.findAgent("orca").agent_id;
  const steer = t.mock.method(port, "steer");
  port.callbacks.update("retained report");
  assert.equal((await f.controller.send("generic", agentId, "generic input")).delivery, "steered");
  assert.deepEqual(f.controller.pendingUpdates(id), [{ message: "retained report" }]);
  assert.equal(steer.mock.calls[0].arguments[3], undefined);
  for (let index = 0; index < 62; index++) f.controller.steer(id, `direct input ${index}`);
  refused(await call("agent_send", args, "quota-refused"));
  accepted(await call("agent_send", args, "quota-last"));
  await assert.rejects(call("agent_send", args, "quota-exceeded"), code("INPUT_LIMIT"));
  assert.equal(steer.mock.callCount(), 64);
  assert.equal(port.inputs.filter((value) => value === args.message).length, 1);
});
