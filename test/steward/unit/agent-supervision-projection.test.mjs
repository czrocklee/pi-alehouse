import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { createEventBus } from "@earendil-works/pi-coding-agent";
import { OwnerController } from "../../../dist/packages/hearth/core/owner-controller.js";
import { hearthView } from "../../support/memory-lease.mjs";
import { SubagentsWidget } from "../../../dist/packages/steward/ui/subagents-widget.js";
import { ChildActivityRegistry } from "../../../dist/packages/steward/runtime/activity-observer.js";
import {
  getDetailAttentionNotes,
  renderDetailInfo,
  renderDetailSummary,
  renderDetailTitle,
} from "../../../dist/packages/steward/ui/agent-detail-fields.js";
import { FakePort, task, until } from "../../support/controller-fixture.mjs";
import { render, theme } from "../../support/widget-fixture.mjs";

async function setup(t, observations) {
  const ports = new Map();
  const owner = await OwnerController.open({
    describeSpec: hearthView,
    owner: { owner_id: randomUUID(), generation: randomUUID(), assertHeld() {}, close() {} },
    concurrency: 1,
    createSession: async ({ agent_id }) => {
      const port = new FakePort();
      ports.set(agent_id, port);
      return port;
    },
  });
  const { reader } = owner;
  let lists = 0,
    questionReads = 0,
    component;
  const countedReader = {
    get presentationRevision() {
      return reader.presentationRevision;
    },
    listAgents: (options) => {
      lists++;
      return reader.listAgents(options);
    },
    pendingQuestion: (id) => {
      questionReads++;
      return reader.pendingQuestion(id);
    },
    view: reader.view,
    stats: reader.stats,
  };
  const widget = new SubagentsWidget(countedReader, observations);
  const tui = { mode: "fullscreen", terminal: { columns: 100, rows: 15 }, requestRender() {} };
  widget.setUi({
    setWidget(_key, factory) {
      component = factory?.(tui, theme);
    },
  });
  t.after(async () => {
    widget.dispose();
    for (const port of ports.values()) if (port.streaming) port.finish("cleanup", "aborted");
    assert.equal((await owner.shutdown(2000)).closed, true);
  });
  return {
    owner,
    reader,
    widget,
    counts: () => ({ lists, questionReads }),
    paint: (width = 100, rows = 15) => {
      tui.terminal.rows = rows;
      return component.render(width);
    },
    detail: (id) => widget.presentationAgents().find((entry) => entry.agent_id === id),
    started: async ({ agent_id }) => {
      await until(() => ports.get(agent_id)?.streaming);
      return ports.get(agent_id);
    },
    settle: async ({ run_id }) => {
      assert.equal(await owner.waitForRuns([run_id], { mode: "all", timeout_ms: 1000 }), "ready");
    },
  };
}

async function observedRun(t) {
  const registry = new ChildActivityRegistry();
  const h = await setup(t, registry.observations);
  const original = await h.owner.submit("original", task("Read", { name: "alice" }));
  const port = await h.started(original);
  const activity = registry.track(original.agent_id, "/work");
  const handlers = new Map();
  const events = createEventBus();
  activity.extension({ events, on: (name, handler) => handlers.set(name, handler) });
  const entries = [{ type: "message", message: { role: "user" } }];
  const sessionManager = {
    getSessionId: () => port.session_id,
    getEntries: () => entries,
    getLeafId: () => null,
    getEntryCount: () => entries.length,
  };
  handlers.get("session_start")({}, { sessionManager });
  activity.begin(original.task);
  const badge = { sessionId: port.session_id, key: "mode" };
  events.emit("pi-alehouse:steward:run-badge:v1", badge);
  return { h, original, port, activity, handlers, entries, setIcon: badge.setIcon };
}

test("a badge alone refreshes cached Agent Detail metrics without changing the widget", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { h, original, handlers, setIcon } = await observedRun(t);
  const summary = () => renderDetailSummary(h.detail(original.agent_id), theme, 120)[0];
  const widgetFrame = () => {
    h.widget.wake();
    return render([{ ...h.widget.snapshot.runs[0], elapsed_ms: 0, turn_elapsed_ms: 0 }]);
  };
  const initial = widgetFrame();
  assert.match(initial[1], /alice/);
  assert.doesNotMatch(summary(), /★/);
  const before = h.widget.presentationVersion();
  assert.notEqual(before, undefined);
  const reads = h.counts();
  setIcon("★");
  assert.notEqual(h.widget.presentationVersion(), before);
  assert.match(summary(), /controlled\S* ★ ·/);
  assert.deepEqual(h.counts(), reads, "the cached Owner roster is still current");
  assert.deepEqual(widgetFrame(), initial);
  const row = () => h.widget.snapshot.runs[0];
  assert.equal(row().badges, undefined, "the sampled widget row omits Detail-only badges");
  handlers.get("tool_execution_start")({ toolCallId: "id", toolName: "read", args: {} });
  t.mock.timers.tick(80);
  assert.equal(row().active_tools[0].name, "read");
  assert.equal(row().badges, undefined, "animation does not reintroduce badges");
  setIcon(null);
  handlers.get("tool_execution_end")({ toolCallId: "id" });
  t.mock.timers.tick(80);
  assert.equal(row().active_tools.length, 0);
  assert.equal(row().badges, undefined);
  assert.doesNotMatch(summary(), /★/);
});

test("queued and never-executed reuse shows no previous Run activity but keeps Agent history", async (t) => {
  const { h, original, port, activity, handlers, entries, setIcon } = await observedRun(t);
  setIcon("★");
  handlers.get("tool_execution_start")({ toolCallId: "id", toolName: "read", args: {} });
  handlers.get("tool_execution_end")({ toolCallId: "id" });
  // Leave an in-flight message in the observer, as if its end event was missed.
  const message = { role: "assistant" };
  handlers.get("message_start")({ message });
  activity.end();
  port.finish();
  await h.settle(original);
  const current = () => h.detail(original.agent_id);
  assert.deepEqual(current().live.badges, ["★"]);
  assert.equal(current().live.tool_uses, 1);
  assert.equal(current().inFlight(), message);

  const busy = await h.owner.submit("busy", task("Hold", { name: "bob" }));
  await h.started(busy);
  const queued = await h.owner.submit("next", { resume: original.agent_id, prompt: "Next" });
  assert.equal(current().view.status, "queued");
  assert.equal(current().live.badges, undefined);
  assert.equal(current().live.tool_uses, 0);
  assert.equal(current().inFlight(), undefined);
  h.widget.wake();
  assert.equal(
    h.widget.snapshot.runs.find((row) => row.agent_id === original.agent_id).tool_uses,
    0,
  );
  h.owner.stop(queued.run_id);
  await h.settle(queued);
  assert.equal(current().view.status, "stopped");
  assert.equal(current().live.badges, undefined);
  assert.equal(current().live.tool_uses, 0);
  assert.equal(current().inFlight(), undefined);
  assert.deepEqual(current().entries(), entries);
});

test("a live wrap-up appears in both Agents and Info without implying a stop", async (t) => {
  const h = await setup(t);
  const job = await h.owner.submit("wrap", task("Review", { name: "alice", max_turns: 1 }));
  const port = await h.started(job);
  h.widget.wake();
  assert.doesNotMatch(h.paint()[1], /limit/);
  port.callbacks.turnEnd(true);
  h.widget.wake();
  const detail = h.detail(job.agent_id);
  assert.equal(detail.view.status, "running");
  assert.equal(detail.view.outcome, undefined);
  assert.match(h.paint()[1], /alice.*turn limit reached/);
  assert.match(renderDetailInfo(detail, theme, 100).join("\n"), /limit\s+turn limit reached/);
});

const questionNotes = (detail) =>
  getDetailAttentionNotes(detail).filter((note) => note.severity === "question");

test("release leaves the original question in Info without asking for an answer", async (t) => {
  const h = await setup(t);
  const job = await h.owner.submit("ask", task("Choose a plan", { name: "alice" }));
  const port = await h.started(job);
  port.callbacks.question("Use plan B?");
  port.finish();
  await h.settle(job);
  const detail = () => h.detail(job.agent_id);
  h.widget.wake();
  assert.match(h.paint()[1], /alice.*needs answer/);
  assert.match(renderDetailSummary(detail(), theme, 100)[0], /needs answer/);

  const release = h.owner.release(job.agent_id);
  h.widget.wake();
  assert.equal(h.reader.pendingQuestion(job.agent_id), undefined);
  assert.equal(detail().view.has_question, false);
  assert.match(h.paint()[1], /alice.*asked/);
  assert.match(renderDetailSummary(detail(), theme, 100)[0], /asked/);
  assert.match(renderDetailInfo(detail(), theme, 100).join("\n"), /asked\s+Use plan B\?/);
  assert.deepEqual(questionNotes(detail()), []);
  await release;
});

test("a reopened question gets compact priority without relabeling the latest stopped task", async (t) => {
  const h = await setup(t);
  const original = await h.owner.submit("ask", task("Choose a plan", { name: "alice" }));
  const child = await h.started(original);
  child.callbacks.question("Use plan B?");
  child.callbacks.update("Plan A is blocked");
  child.finish();
  await h.settle(original);
  assert.match(questionNotes(h.detail(original.agent_id))[0].text, /Use plan B\?/);
  const token = h.reader.pendingQuestion(original.agent_id).question_id;

  const blocker = await h.owner.submit("block", task("Occupy the slot", { name: "bob" }));
  const busy = await h.started(blocker);
  const answer = await h.owner.answer("answer", original.agent_id, token, "yes");
  assert.equal(h.reader.view(answer.run_id).status, "queued");
  assert.equal(h.reader.pendingQuestion(original.agent_id), undefined);
  assert.deepEqual(questionNotes(h.detail(original.agent_id)), []);

  h.owner.stop(answer.run_id);
  await h.settle(answer);
  // A newer queued row and live work compete for a single compact identity.
  const other = await h.owner.submit("queue", task("Wait for capacity", { name: "carol" }));
  assert.equal(h.reader.view(other.run_id).status, "queued");
  h.widget.wake();
  h.widget.onTurnStart(); // The latest stopped task has aged out of normal linger.
  const latest = h.detail(original.agent_id);
  assert.equal(latest.view.run_id, answer.run_id);
  assert.equal(latest.view.task, 2);
  assert.equal(latest.view.status, "stopped");
  assert.equal(latest.view.has_question, false);
  assert.match(renderDetailTitle(latest, theme, 100), / · #2 Choose a plan$/);
  assert.match(renderDetailSummary(latest, theme, 100)[0], /^■ stopped\b/);
  assert.match(questionNotes(latest)[0]?.text ?? "", /task #1 still needs an answer: Use plan B\?/);
  assert.match(
    renderDetailInfo(latest, theme, 100).join("\n"),
    /question\s+task #1 still needs an answer: Use plan B\?/,
  );
  assert.match(h.paint()[1], /■ alice.*stopped.*task #1 needs answer/);
  assert.doesNotMatch(h.paint().join("\n"), /needs input/);
  assert.match(h.paint(23)[1], /■.*#1\?/);
  const [heading, overflow] = h.paint(100, 14);
  assert.match(heading, /\?1 earlier.*■1/);
  assert.match(overflow, /1 earlier question/);
  assert.doesNotMatch(overflow, /needs input/);
  const held = h.counts();
  for (let i = 0; i < 20; i++) {
    h.detail(original.agent_id);
    h.paint();
  }
  assert.deepEqual(h.counts(), held, "repeat paints do not probe the Owner again");
  h.widget.agents();
  assert.equal(h.counts().lists, held.lists + 1, "explicit inspection still reads fresh");
  assert.equal(h.reader.pendingQuestion(original.agent_id).question_id, token);
  assert.deepEqual(h.reader.pendingUpdates(original.run_id), [{ message: "Plan A is blocked" }]);

  const accepted = await h.owner.answer("try again", original.agent_id, token, "yes");
  assert.equal(h.reader.view(accepted.run_id).status, "queued");
  assert.deepEqual(questionNotes(h.detail(original.agent_id)), []);
  h.widget.wake();
  assert.doesNotMatch(h.paint().join("\n"), /earlier|#1 needs answer/);
  busy.finish();
  await h.settle(blocker);
});

test("Info distinguishes queuing for provider capacity from an exact unsettled dependency", async (t) => {
  const h = await setup(t);
  const author = await h.owner.submit("author", task("Write", { name: "author" }));
  const port = await h.started(author);
  const independent = await h.owner.submit("independent", task("Short work", { name: "runner" }));
  const dependent = await h.owner.submit(
    "dependent",
    task("Review", { name: "reviewer", after: [author.run_id] }),
  );
  const info = (id) => renderDetailInfo(h.detail(id), theme, 100).join("\n");
  assert.match(info(independent.agent_id), /queue\s+waiting for provider capacity/);
  assert.doesNotMatch(info(independent.agent_id), /depends\b/);
  assert.match(info(dependent.agent_id), /queue\s+waiting for dependencies/);
  assert.match(info(dependent.agent_id), /depends\s+author #1/);
  port.finish();
  await h.settle(author);
  const current = await h.started(independent);
  assert.match(info(dependent.agent_id), /queue\s+waiting for provider capacity/);
  assert.doesNotMatch(info(dependent.agent_id), /depends\b/);
  current.finish();
  await h.settle(independent);
  await h.started(dependent);
  assert.doesNotMatch(info(dependent.agent_id), /queue\s+waiting|depends\b/);
});
