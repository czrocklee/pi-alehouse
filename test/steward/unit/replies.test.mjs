import assert from "node:assert/strict";
import test from "node:test";
import { agentRow, errorReply, taskReply } from "../../../dist/packages/hearth/tools/replies.js";
import { OrchestrationError } from "../../../dist/packages/hearth/core/ports.js";
import { publicRouteError, stewardSpawnFields } from "../../../dist/packages/steward/router.js";
import { communicationEnvelopeBytes } from "../../../dist/packages/hearth/core/communication-envelope.js";
import { deferred, ended, fixture, task, until } from "../../support/controller-fixture.mjs";

const named = (name, rest = {}) => task(name, { name, ...rest });
const namesOf = (c) => (id) => c.view(id).name;
const observe = async (publisher, request, signal) =>
  JSON.parse(
    (await publisher.publishModelResult(request, { validate() {}, signal })).content[0].text,
  );
const read = (publisher, run, rest = {}) =>
  observe(publisher, { kind: "read", agent_id: run.agent_id, ...rest });
const wait = (publisher, runs, rest = {}) =>
  observe(publisher, { kind: "wait", agent_ids: runs.map((run) => run.agent_id), ...rest });
const compact = (value) => {
  const forbidden =
    /"(?:run_id|agent_id|owner_id|generation|phase|execution_exited|finalization_pending|history_ref|result_ref|cleanup_errors|spec|outcome|snapshots|runtime|drain|resumable|model_stop_reason|config|model|preset|agent_cost|cost_partial|context_tokens|pending)"/;
  assert(!forbidden.test(JSON.stringify(value)), JSON.stringify(value));
};

test("wait/read share the envelope, original task ordinal and result without exposing internal identity", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const a = await c.submit("a", named("orca"));
  await until(() => ports[0]?.streaming);
  ports[0].finish("answer");
  await ended(c, a);
  const reply = await wait(publisher, [a]);
  compact(reply);
  assert.equal(reply.reason, "done");
  assert.deepEqual(reply.tasks, [
    { agent: "orca", task: 1, status: "completed", label: "orca", result: "answer" },
  ]);
  assert.equal(Object.hasOwn(reply, "updates_pending"), false);
  assert.equal(Object.hasOwn(reply, "also_finished_pending"), false);
  const page = await read(publisher, a);
  compact(page);
  assert.equal(page.reason, "snapshot");
  assert.deepEqual(page.tasks, reply.tasks);
  assert.deepEqual(taskReply(a, namesOf(c)), {
    agent: "orca",
    task: 1,
    status: "running",
    label: "orca",
  });
});

test("roster and independent task replies carry bounded original labels; projection never changes stored descriptions", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const a = await c.submit("label", named("orca"));
  await until(() => ports[0]?.streaming);
  ports[0].finish("answer");
  await ended(c, a);
  for (const [description, expected] of [
    ["Inspect cancellation races", "Inspect cancellation races"],
    ["x".repeat(121), "x".repeat(120)],
    ["x".repeat(118) + "🚀", "x".repeat(118) + "🚀"],
    ["x".repeat(119) + "🚀tail", "x".repeat(119)],
    ["文".repeat(4096), "文".repeat(120)],
  ]) {
    const view = { ...c.view(a.run_id), description };
    const row = agentRow(view, namesOf(c));
    compact(row);
    assert.equal(row.label, expected);
    assert(row.label.isWellFormed());
    assert.equal(taskReply(view, namesOf(c)).label, expected);
  }
  assert.equal(c.view(a.run_id).description, "orca");
});

test("finalizing is finishing, has no stable result cursor and is not yet answerable", async (t) => {
  const gate = deferred(),
    entered = deferred();
  const { controller: c, ports } = await fixture(t, {
    history: async (point) => {
      if (point === "finish") {
        entered.resolve();
        await gate.promise;
      }
    },
  });
  const publisher = c.bindModelCommunication();
  const a = await c.submit("a", named("orca"));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.question("decision?");
  ports[0].finish("answer");
  await entered.promise;
  const reply = await read(publisher, a, { max_chars: 2 });
  compact(reply);
  assert.equal(reply.tasks[0].status, "finishing");
  assert.equal(reply.tasks[0].next_cursor, undefined);
  assert.equal(reply.tasks[0].result_truncated, true);
  assert.equal(reply.tasks[0].question_id, undefined);
  gate.resolve();
  await ended(c, a);
  assert.equal((await read(publisher, a)).tasks[0].status, "needs_input");
});

test("runtime/drain/context/elapsed and Agent cost telemetry stay in core, not model replies", async (t) => {
  let mono = 0;
  const { controller: c, ports } = await fixture(t, {
    controller: { clock: { mono: () => mono } },
  });
  const publisher = c.bindModelCommunication();
  const a = await c.submit("runtime", named("orca"));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.runtime({
    activity: "generating",
    context: { tokens: 20, context_window: 8192 },
    usage: { byModel: { "fixture/controlled": { cost: 1.25 } } },
  });
  ports[0].callbacks.drain("sdk_idle");
  mono = 5000;
  const view = c.view(a.run_id);
  assert.equal(view.execution_elapsed_ms, 5000);
  assert.equal(view.runtime.context.tokens, 20);
  assert.equal(view.drain.waiting_for, "sdk_idle");
  assert.deepEqual(view.agent_cost, { amount: 1.25, partial: false });
  for (const reply of [await read(publisher, a), await wait(publisher, [a], { wait_ms: 0 })]) {
    compact(reply);
    assert.equal(reply.tasks[0].status, "running");
  }
  compact(agentRow(view, namesOf(c)));
  compact(taskReply(view, namesOf(c)));
  ports[0].finish("done");
  await ended(c, a);
  const settled = c.view(a.run_id);
  assert.deepEqual(settled.agent_cost, view.agent_cost);
  assert.equal(settled.runtime.context.tokens, 20);
  compact(agentRow(settled, namesOf(c)));
});

test("top-level updates can wake a wait before a still-running task's later question", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const a = await c.submit("a", named("orca"));
  await until(() => ports[0]?.streaming);
  const waiting = wait(publisher, [a]);
  ports[0].callbacks.update("important fact");
  const observed = await waiting;
  compact(observed);
  assert.equal(observed.reason, "update");
  assert.equal(observed.tasks[0].status, "running");
  assert.deepEqual(observed.updates, [
    { agent: "orca", task: 1, label: "orca", message: "important fact" },
  ]);
  assert.equal(observed.tasks[0].progress, undefined);
  ports[0].callbacks.question("factor?");
  ports[0].finish("Please provide factor");
  await ended(c, a);
  const question = await wait(publisher, [a]);
  assert.equal(question.reason, "question");
  assert.equal(question.tasks[0].question, "factor?");
  assert.match(question.tasks[0].question_id, /^q_[0-9a-f]{32}$/);
  assert.equal(question.tasks[0].has_question, true);
  const names = { agent: (id) => c.agentName(id), run: namesOf(c) };
  assert.deepEqual(errorReply({ code: "AGENT_BUSY", details: { run_id: a.run_id } }, names).error, {
    code: "AGENT_BUSY",
    agent: "orca",
  });
  assert.deepEqual(
    errorReply({ code: "RUN_NOT_FOUND", details: { run_id: "unknown" } }, names).error,
    { code: "RUN_NOT_FOUND" },
  );
});

test("a turn-capped completed task retains limit control and returns task_issue", async (t) => {
  const { controller: c, ports } = await fixture(t, { controller: { grace_turns: 2 } });
  const publisher = c.bindModelCommunication();
  const a = await c.submit("a", named("orca", { max_turns: 1 }));
  await until(() => ports[0]?.streaming);
  ports[0].finish("exact");
  await ended(c, a);
  assert.equal((await wait(publisher, [a])).tasks[0].turn_budget_reached, undefined);
  const b = await c.submit("b", { resume: a.agent_id, prompt: "b", max_turns: 1 });
  await until(() => ports[0].calls.length === 2);
  ports[0].callbacks.turnEnd(true);
  await until(() => ports[0].inputs.length > 0);
  ports[0].finish("cut short");
  await ended(c, b);
  const reply = await wait(publisher, [b]);
  assert.equal(reply.reason, "task_issue");
  assert.equal(reply.tasks[0].status, "completed");
  assert.equal(reply.tasks[0].turn_budget_reached, true);
  assert.equal(taskReply(c.view(b.run_id), namesOf(c)).turn_budget_reached, true);
});

test("sixteen real question rows retain all controls and bounded bodies without a compact row-dropping fallback", async (t) => {
  const { controller: c, ports } = await fixture(t, {
    controller: { concurrency: 16, resident_limit: 16 },
  });
  const publisher = c.bindModelCommunication();
  const runs = [];
  for (let index = 0; index < 16; index++)
    runs.push(await c.submit(`q${index}`, named(`a${index}`)));
  await until(() => ports.length === 16 && ports.every((port) => port.streaming));
  ports.forEach((port) => {
    port.callbacks.question("\u0000".repeat(8192));
    port.finish("result");
  });
  await Promise.all(runs.map((run) => ended(c, run)));
  const reply = await wait(publisher, runs);
  compact(reply);
  assert.equal(reply.reason, "question");
  assert.equal(reply.tasks.length, 16);
  assert(reply.tasks.every((row) => row.has_question && /^q_[0-9a-f]{32}$/.test(row.question_id)));
  assert(reply.tasks.slice(1).some((row) => row.question_truncated));
  assert(communicationEnvelopeBytes(reply) <= 65536);
  assert.equal(reply.agents_omitted, undefined);
  assert.equal(reply.pending_omitted, undefined);
});

for (const remaining of [1, 9])
  test(`real result cursor advances only through whole shown glyphs with ${remaining} body units left`, async (t) => {
    const { controller: c, ports } = await fixture(t),
      publisher = c.bindModelCommunication(),
      runs = [],
      answer = "🚀".repeat(10);
    for (let index = 0; index < 3; index++) {
      const run = await c.submit(`r${index}`, named(`a${index}`));
      runs.push(run);
      await until(() => ports[index]?.streaming);
      if (index < 2)
        ports[index].callbacks.question("Q".repeat(index === 0 ? 8192 : 8192 - remaining));
      ports[index].finish(answer);
      await ended(c, run);
    }
    const reply = await wait(publisher, runs);
    for (const [index, entry] of reply.tasks.entries()) {
      assert((entry.result ?? "").isWellFormed());
      assert(
        entry.next_cursor,
        "including an omitted page, the continuation cannot skip unshown text",
      );
      assert.equal(
        (entry.result ?? "") + c.getResult(runs[index].run_id, { cursor: entry.next_cursor }).text,
        answer,
      );
    }
    if (remaining === 1)
      assert(reply.tasks.every((row) => row.result === undefined && row.next_cursor));
  });

test("diagnostic and abstract error prefixes never split a surrogate pair", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const run = await c.submit("unicode", named("orca"));
  await until(() => ports[0]?.streaming);
  ports[0].finish("done");
  await ended(c, run);
  for (const offset of [-2, -1, 0]) {
    const diagnostic = "x".repeat(512 + offset) + "🚀tail",
      model = "m".repeat(128 + offset) + "🚀tail";
    const expected = "x".repeat(512 + offset) + (offset === -2 ? "🚀" : "");
    const error = errorReply({
      code: "FIXTURE",
      details: {
        reason: diagnostic,
        error: diagnostic,
        resolution: diagnostic,
        requested: model,
        allowed: [model],
      },
    }).error;
    for (const key of ["reason", "message", "resolution"]) {
      assert.equal(error[key], expected);
      assert(error[key].isWellFormed());
    }
    assert.equal(error.requested, "m".repeat(128 + offset) + (offset === -2 ? "🚀" : ""));
    const view = c.view(run.run_id),
      reply = taskReply(
        { ...view, owner_error: diagnostic, outcome: { ...view.outcome, error: diagnostic } },
        namesOf(c),
      );
    assert.equal(reply.error, expected);
    assert.equal(reply.host_error, expected);
  }
});

test("model recovery names the host for full history and bounds a detail path", () => {
  const details = { resolution: "Host recovery" };
  assert.match(
    errorReply({ code: "OWNER_HISTORY_LIMIT", details }).error.resolution,
    /close this delegation Owner and start a fresh Pi session/,
  );
  assert.equal(errorReply({ code: "OTHER", details }).error.resolution, "Host recovery");
  const path = "/" + "p".repeat(600);
  const error = errorReply({ code: "OTHER", details: { path, surface: "path_write" } }).error;
  assert.equal(error.path, path.slice(0, 512));
  assert.equal(Object.hasOwn(error, "surface"), false);
});

test("bounded error choices retain remainder counts and hide concrete routing internals", () => {
  const many = Array.from({ length: 40 }, (_, i) => `provider/model-${i}`);
  const cut = errorReply({
    code: "INVALID_MODEL",
    details: { key: "model", allowed: many, requested: "model-7" },
  }).error;
  assert.equal(cut.allowed.length, 32);
  assert.equal(cut.allowed_omitted, 8);
  assert.equal(cut.requested, "model-7");
  const whole = errorReply({
    code: "INVALID_MODEL",
    details: { allowed: many.slice(0, 32) },
  }).error;
  assert.equal(whole.allowed_omitted, undefined);
  // Steward's router names its spawn field; Hearth shows only router fields.
  const levels = errorReply(
    publicRouteError(
      new OrchestrationError("THINKING_INCOMPATIBLE", {
        parent_thinking: "minimal",
        thinking: "medium",
        model: "secret-model",
        preset: "team",
        difficulty: 2,
        strength: "d2",
      }),
    ),
    undefined,
    ["reasoning_difficulty"],
  ).error;
  assert.equal(levels.model, undefined);
  assert.equal(levels.preset, undefined);
  assert.equal(levels.strength, undefined);
  assert.equal(levels.parent_thinking, "minimal");
  assert.equal(levels.thinking, undefined);
  assert.equal(levels.reasoning_difficulty, 2);
  assert.equal(Object.hasOwn(levels, "difficulty"), false);
  const invalid = errorReply(
    publicRouteError(new OrchestrationError("INVALID_DIFFICULTY", { key: "difficulty" })),
  ).error;
  assert.equal(invalid.parameter, "reasoning_difficulty");
  // Without a router field, a detail with that name is not model-facing.
  assert.equal(
    errorReply({ code: "X", details: { reasoning_difficulty: 2 } }).error.reasoning_difficulty,
    undefined,
  );
  assert.equal(invalid.code, "INVALID_DIFFICULTY");
  for (const allowed of ["not an array", [], undefined])
    assert.equal(errorReply({ code: "X", details: { allowed } }).error.allowed, undefined);
  const ids = Array.from({ length: 16 }, (_, i) => `internal-${i}`);
  const rawJson = JSON.stringify(
    errorReply({ code: "RESIDENT_LIMIT", details: { releasable_agent_ids: ids } }),
  );
  assert.doesNotMatch(
    rawJson,
    /releasable|internal-/,
    "internal agent IDs are never exposed without a model name table",
  );
  const projectedReleasable = errorReply(
    { code: "RESIDENT_LIMIT", details: { releasable_agent_ids: ids } },
    { agent: (id) => `name-${id.split("-")[1]}`, run: () => undefined },
  ).error;
  assert.deepEqual(
    projectedReleasable.releasable,
    Array.from({ length: 16 }, (_, i) => `name-${i}`),
  );
  assert.doesNotMatch(JSON.stringify(projectedReleasable), /internal-|releasable_agent_ids/);
  assert.equal(Object.hasOwn(projectedReleasable, "releasable_omitted"), false);
});

test("independent task/roster replies hide live and final time telemetry", () => {
  const base = {
    name: "otter",
    task: 1,
    status: "running",
    description: "task",
    resumable: true,
    owner_blocked: false,
    has_question: false,
    spec: { role: "editor", difficulty: 3 },
  };
  const live = { ...base, elapsed_ms: 12345 },
    reply = taskReply(live, () => "otter");
  assert.deepEqual(reply, {
    agent: "otter",
    task: 1,
    status: "running",
    label: "task",
  });
  const terminalView = {
    ...base,
    status: "completed",
    outcome: { status: "completed", limit_reached: false, model_stop_reason: "stop" },
  };
  const final = taskReply(terminalView, () => "otter");
  assert.equal(Object.hasOwn(final, "model_stop_reason"), false);
  assert.equal(terminalView.outcome.model_stop_reason, "stop");
  assert.equal(final.turn_budget_reached, undefined);
  assert.equal(final.next_cursor, undefined);
  // Usage, idle time and the run count stay host-side even when known.
  const roster = agentRow(terminalView, () => "otter", stewardSpawnFields.row);
  assert.equal(Object.hasOwn(roster, "elapsed_ms"), false);
  compact(roster);
  assert.equal(roster.reasoning_difficulty, 3);
  assert.equal(Object.hasOwn(roster, "difficulty"), false);
});

test("settled task replies expose only bounded outcome_reason and stopped_by", () => {
  const settled = {
    name: "otter",
    task: 1,
    status: "failed",
    phase: "settled",
    execution_exited: true,
    finalization_pending: false,
    description: "task",
    stop_source: "user",
    outcome: { status: "failed", reason: "execution_error", error: "provider detail" },
  };
  const reply = taskReply(settled, () => "otter");
  assert.equal(reply.outcome_reason, "execution_error");
  assert.equal(reply.stopped_by, "user");
  assert.equal(Object.hasOwn(reply, "reason"), false, "the observation reason is not a row field");
  assert.equal(reply.error, "provider detail", "nested error.reason stays a diagnostic");
  assert.equal(Object.hasOwn(reply, "stop_source"), false);
  for (const [outcome, expected] of [
    [{ ...settled.outcome, reason: "unlisted_reason" }, "other"],
    [{ ...settled.outcome, reason: "" }, undefined],
    [{ ...settled.outcome, reason: undefined }, undefined],
    [{ ...settled.outcome, reason: 4 }, undefined],
  ]) {
    const projected = taskReply({ ...settled, outcome }, () => "otter");
    assert.equal(projected.outcome_reason, expected);
  }
  for (const partial of [
    { phase: "finalizing" },
    { execution_exited: false },
    { finalization_pending: true },
    { status: "running" },
  ]) {
    const projected = taskReply({ ...settled, ...partial }, () => "otter");
    assert.equal(projected.outcome_reason, undefined, JSON.stringify(partial));
  }
});

test("Esc abort is not a task stop, and neither consumes finished presentation", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const run = await c.submit("a", named("orca"));
  await until(() => ports[0]?.streaming);
  c.stop(run.run_id);
  assert.equal(taskReply(c.view(run.run_id), namesOf(c)).status, "stopping");
  const aborted = await observe(
    publisher,
    { kind: "wait", agent_ids: [run.agent_id] },
    AbortSignal.abort(),
  );
  assert.equal(aborted.reason, "aborted");
  assert.equal(aborted.also_finished, undefined);
  ports[0].finish("partial", "aborted");
  await ended(c, run);
  const reply = await wait(publisher, [run]);
  assert.equal(reply.reason, "task_issue");
  assert.equal(reply.tasks[0].status, "stopped");
});

test("historical stopped questions remain readable without actionable token; send never answers", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const a = await c.submit("a", named("orca"));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.question("factor?");
  c.stop(a.run_id);
  ports[0].finish("partial", "aborted");
  await ended(c, a);
  const page = await read(publisher, a);
  assert.equal(page.tasks[0].question, "factor?");
  assert.equal(page.tasks[0].question_id, undefined);
  assert.equal(page.tasks[0].has_question, undefined);
  assert.equal(agentRow(c.view(a.run_id), namesOf(c)).has_question, undefined);
  assert.equal((await c.send("s", a.agent_id, "answer")).delivery, "not_delivered");
  const b = await c.submit("b", named("otter"));
  await until(() => ports[1]?.streaming);
  ports[1].callbacks.question("why?");
  ports[1].finish("asked");
  await ended(c, b);
  assert.equal((await c.send("s2", b.agent_id, "because")).delivery, "not_delivered");
  const question = (await read(publisher, b)).tasks[0];
  assert.equal(question.has_question, true);
  assert(question.question_id);
  const next = await c.answer("answer", b.agent_id, question.question_id, "because");
  assert.equal(next.task, 2);
});

test("task replies copy queued_for to wait and keep dependency names without provider or count fields", () => {
  const base = {
    name: "otter",
    task: 2,
    status: "queued",
    description: "task",
    resumable: true,
    owner_blocked: false,
    has_question: false,
    spec: { role: "editor", difficulty: 3 },
    blocked_by: ["run-author", "run-editor"],
  };
  const names = (id) => (id === "run-author" ? "author" : id === "run-editor" ? "editor" : "other");
  assert.deepEqual(taskReply({ ...base, queued_for: "dependencies" }, names), {
    agent: "otter",
    task: 2,
    status: "queued",
    label: "task",
    queued_for: "dependencies",
    waiting_for: ["author", "editor"],
  });
  const capacity = taskReply({ ...base, queued_for: "capacity" }, names);
  assert.equal(capacity.queued_for, "provider_capacity");
  assert.deepEqual(
    capacity.waiting_for,
    ["author", "editor"],
    "capacity does not drop unmet dependency names",
  );
  assert.equal(Object.hasOwn(capacity, "provider"), false);
  assert.equal(Object.hasOwn(capacity, "concurrency"), false);
  const plain = taskReply(base, names);
  assert.equal(Object.hasOwn(plain, "queued_for"), false);
  assert.deepEqual(plain.waiting_for, ["author", "editor"]);
  const noNames = taskReply({ ...base, blocked_by: [], queued_for: "capacity" }, names);
  assert.deepEqual(noNames, {
    agent: "otter",
    task: 2,
    status: "queued",
    label: "task",
    queued_for: "provider_capacity",
  });
  for (const status of ["running", "completed", "failed", "needs_input", "stopping"]) {
    const reply = taskReply({ ...base, status, queued_for: "dependencies" }, names);
    assert.equal(Object.hasOwn(reply, "queued_for"), false, status);
    assert.deepEqual(reply.waiting_for, ["author", "editor"]);
  }
  assert.equal(
    Object.hasOwn(
      taskReply({ ...base, finalization_pending: true, queued_for: "capacity" }, names),
      "queued_for",
    ),
    false,
  );
  for (const queued_for of ["openai", "provider/model", 4, "4", "", null, false, "Dependencies"]) {
    const reply = taskReply({ ...base, queued_for }, names);
    assert.equal(Object.hasOwn(reply, "queued_for"), false);
    assert.equal(JSON.stringify(reply).includes("openai"), false);
    assert.equal(JSON.stringify(reply).includes("provider"), false);
    assert.equal(JSON.stringify(reply).includes("concurrency"), false);
  }
  const roster = agentRow({ ...base, queued_for: "dependencies" }, names);
  assert.equal(roster.queued_for, "dependencies");
  assert.deepEqual(roster.waiting_for, ["author", "editor"]);
  assert.equal(Object.hasOwn(roster, "provider"), false);
  compact(roster);
});
