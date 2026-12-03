import assert from "node:assert/strict";
import test from "node:test";
import { softBudgetMessage } from "../../../dist/packages/hearth/core/owner-controller.js";
import { OwnerController } from "../../../dist/packages/hearth/core/owner-controller.js";
import { hearthView } from "../../support/memory-lease.mjs";
import { OrchestrationError } from "../../../dist/packages/hearth/core/ports.js";
import { createCommunicationTools } from "../../../dist/packages/hearth/tools/communication-tools.js";
import {
  FakePort,
  deferred,
  task,
  errorCode,
  ended,
  tick,
  until,
} from "../../support/controller-fixture.mjs";
import { assertOwnerInvariants } from "../../support/owner-invariants.mjs";

// In-memory host seams only: no filesystem, SDK or provider.
// Reuse the existing lifecycle fixture's port/waits/invariants, but not its OS lease.
async function memoryFixture(t, options = {}) {
  let held = true;
  const owner = {
    owner_id: "task-floor-owner",
    generation: "task-floor-generation",
    closes: 0,
    assertHeld() {
      if (!held) throw new OrchestrationError("OWNER_LEASE_CLOSED");
    },
    close() {
      held = false;
      this.closes++;
    },
  };
  const ports = [],
    events = [];
  const controller = await OwnerController.open({
    describeSpec: hearthView,
    owner,
    concurrency: 1,
    resident_limit: 8,
    queue_limit: 16,
    createSession: async () => {
      const port = new FakePort();
      ports.push(port);
      options.configurePort?.(port);
      if (options.history) port.history = options.history(port);
      await options.sessionGate?.promise;
      return port;
    },
    onContextChange: (event) => {
      events.push(event);
    },
    ...options.controller,
  });
  t.after(async () => {
    options.sessionGate?.resolve();
    await tick();
    for (const port of ports) {
      port.deliveryGate?.resolve();
      if (port.streaming) port.finish("test cleanup", "aborted");
    }
    const report = await controller.shutdown(1000);
    assertOwnerInvariants(controller);
    if (options.cleanupUncertainExpected) {
      assert.equal(report.closed, false);
      assert.equal(report.cleanup_uncertain, true);
      assert.equal(report.active + report.finalizing + report.cleaning, 0);
      owner.assertHeld();
      owner.close(); // Only releases this test's handle-free simulated lease.
    } else assert.equal(report.closed, true, JSON.stringify(report));
  });
  return { controller, owner, ports, events };
}

async function ask(port, question = "Which safe next step?") {
  const tools = createCommunicationTools(
    () => ({ callbacks: port.callbacks, task: port.calls.at(-1).identity.task }),
    { accepting: true, stopped: false },
  );
  const receipt = await tools
    .find((tool) => tool.name === "ask_parent")
    .execute("ask", { question });
  assert.equal(
    receipt.content[0].text,
    "Question recorded. Stop calling tools and end your turn now. Do not repeat the question in your final reply.",
  );
}

const serial = { concurrency: false };
const twoDays = 2 * 24 * 60 * 60 * 1000;

test(
  "an unknown request key is rejected before admission, including on reuse",
  serial,
  async (t) => {
    const { controller: c, ports } = await memoryFixture(t);
    for (const value of [1, 300000, 1800000, null]) {
      await assert.rejects(
        c.submit(`unknown-${String(value)}`, task("invalid", { extra_option: value })),
        errorCode("UNSUPPORTED_PARAMETER"),
      );
    }
    assert.equal(c.stats().runs, 0);
    assert.equal(ports.length, 0);
    const first = await c.submit("first", task("ordinary"));
    await until(() => ports[0]?.streaming);
    ports[0].finish();
    await ended(c, first);
    await assert.rejects(
      c.submit("unknown-reuse", {
        resume: first.agent_id,
        prompt: "next",
        extra_option: 300000,
      }),
      errorCode("UNSUPPORTED_PARAMETER"),
    );
    assert.equal(c.stats().runs, 1);
    assert.equal(c.view(first.run_id).resumable, true);
  },
);

test(
  "initialization has no execution timer; an explicit stop still prevents child input",
  serial,
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const gate = deferred(),
      scheduled = [],
      nativeSet = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", (callback, delay, ...args) => {
      scheduled.push(delay);
      return nativeSet(callback, delay, ...args);
    });
    const { controller: c, ports, events } = await memoryFixture(t, { sessionGate: gate });
    const run = await c.submit("initializing", task("initialize"));
    assert.equal(c.view(run.run_id).phase, "initializing");
    assert.deepEqual(scheduled, [], "taking a slot must not arm a hard or soft execution deadline");
    t.mock.timers.tick(twoDays);
    await tick();
    assert.equal(c.view(run.run_id).status, "running");
    assert.equal(c.view(run.run_id).stop_reason, undefined);
    assert.equal(ports[0].stopped, 0);
    assert.equal(c.stats().active, 1);
    assert.deepEqual(
      events.map((event) => event.kind),
      ["submit"],
    );
    c.stop(run.run_id);
    gate.resolve();
    await ended(c, run);
    assert.equal(ports[0].calls.length, 0);
    assert.equal(c.view(run.run_id).status, "stopped");
  },
);

test(
  "long execution has no deadline; observation timeout cannot stop the task",
  serial,
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { controller: c, ports } = await memoryFixture(t, {
      controller: {
        clock: { mono: () => Date.now() },
      },
    });
    const run = await c.submit("long", task("long command", { name: "worker", max_turns: 1 }));
    await until(() => ports[0]?.streaming);
    const port = ports[0];
    t.mock.timers.tick(twoDays);
    await tick();
    port.callbacks.inputEntered();
    await tick();
    const view = c.view(run.run_id);
    assert.equal(view.status, "running");
    assert.equal(view.execution_elapsed_ms, twoDays);
    assert.equal(view.stop_reason, undefined);
    assert.equal(c.runs.get(run.run_id).record.limit_reached, false);
    assert.deepEqual(port.inputs, []);
    assert.equal(port.stopped, 0);
    assert.equal(c.stats().active, 1);
    const waiting = c.waitForRuns([run.run_id], { mode: "all", timeout_ms: 5 });
    t.mock.timers.tick(5);
    assert.equal(await waiting, "timeout");
    assert.equal(c.view(run.run_id).status, "running");
    assert.equal(port.stopped, 0);
    port.callbacks.turnEnd(true);
    await tick();
    assert.deepEqual(port.inputs, [softBudgetMessage], "the turn-limit reminder remains");
    port.finish("finished after long command");
    await ended(c, run);
    assert.equal(c.view(run.run_id).outcome.limit_reached, true);
  },
);

test(
  "follow-ups and answer continuations retain only the turn limit, with no timed input",
  serial,
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
    const { controller: c, ports, events } = await memoryFixture(t);
    const first = await c.submit("first", task("first", { max_turns: 7 }));
    await until(() => ports[0]?.streaming);
    t.mock.timers.tick(twoDays);
    await tick();
    ports[0].finish("first done");
    await ended(c, first);
    const next = await c.submit("next", { resume: first.agent_id, prompt: "follow up" });
    await until(() => ports[0].calls.length === 2);
    t.mock.timers.tick(twoDays);
    await tick();
    assert.equal(c.view(next.run_id).max_turns, 7);
    assert.equal(ports[0].stopped, 0);
    assert.deepEqual(ports[0].inputs, []);
    await ask(ports[0]);
    ports[0].finish("waiting");
    await ended(c, next);
    const answer = await c.answer(
      "answer",
      next.agent_id,
      c.view(next.run_id).question_id,
      "continue",
    );
    await until(() => ports[0].calls.length === 3);
    t.mock.timers.tick(twoDays);
    await tick();
    assert.equal(c.view(answer.run_id).max_turns, 7);
    assert.equal(c.view(answer.run_id).status, "running");
    assert.equal(
      c.agents.get(first.agent_id).question,
      undefined,
      "real answer input still consumes the old reservation",
    );
    assert.equal(ports[0].stopped, 0);
    assert.deepEqual(ports[0].inputs, []);
    assert(events.every((event) => !["soft_budget", "deadline"].includes(event.kind)));
    ports[0].finish("answer done");
    await ended(c, answer);
    assert.equal(c.view(answer.run_id).status, "completed");
    assert.equal(ports.length, 1);
  },
);

test(
  "a questioned predecessor fails its fixed-after successors at once, without a slot",
  serial,
  async (t) => {
    const { controller: c, ports } = await memoryFixture(t);
    const a = await c.submit("a", task("a", { name: "a" }));
    await until(() => ports[0]?.streaming);
    const peer = await c.submit("peer", task("peer", { name: "peer" }));
    const b = await c.submit("b", task("b", { name: "b", after: [a.run_id] }));
    const child = await c.submit("c", task("c", { name: "c", after: [b.run_id] }));
    await ask(ports[0]);
    ports[0].finish("need a decision");
    await ended(c, a);
    await ended(c, b);
    await ended(c, child);
    assert.equal(c.view(a.run_id).status, "needs_input");
    assert.equal(c.view(peer.run_id).status, "running");
    assert.equal(
      c.stats().active,
      1,
      "the earlier peer occupies the only slot; failing successors needs none",
    );
    assert.equal(c.view(b.run_id).outcome.error, "DEPENDENCY_NOT_COMPLETED: a (needs_input)");
    assert.equal(
      c.view(child.run_id).outcome.error,
      "DEPENDENCY_NOT_COMPLETED: b (failed)",
      "the failure cascades without a slot",
    );
    const answer = await c.answer(
      "answer",
      a.agent_id,
      c.view(a.run_id).question_id,
      "continue safely",
    );
    assert.equal(answer.status, "queued");
    ports[1].finish();
    await ended(c, peer);
    await until(() => ports[0].calls.length === 2);
    assert.equal(c.view(answer.run_id).status, "running");
    assert.equal(ports.length, 2, "neither failed successor starts a session");
    ports[0].finish("answered");
    await ended(c, answer);
    assert.equal(c.view(answer.run_id).status, "completed");
    for (const successor of [b, child]) {
      const view = c.view(successor.run_id);
      assert.equal(view.status, "failed");
      assert.equal(view.outcome.reason, "dependency_not_completed");
      assert.equal(view.resumable, true);
      assert.equal(view.history_ref, undefined);
    }
    assert.deepEqual(
      c.view(b.run_id).after,
      [a.run_id],
      "answer never rebinds B to A's continuation",
    );
    assert.deepEqual(
      c.view(child.run_id).after,
      [b.run_id],
      "transitive dependency stays bound to the original B Run",
    );
    assert.equal(c.stats().settled_reasons["failed/dependency_not_completed"], 2);
    assert.equal(ports.length, 2);
  },
);
