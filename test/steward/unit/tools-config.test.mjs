import {
  createStewardOwnerTools,
  model,
  code,
  runOf,
  viewOf,
  routed,
  settle,
  toolsFor,
  create,
  send,
  run,
} from "../../support/owner-tools-fixture.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { fixture, tick, until } from "../../support/controller-fixture.mjs";
import {
  DEFAULT_OWNER_LIMITS,
  softBudgetMessage,
} from "../../../dist/packages/hearth/core/owner-controller.js";

test("resolver exposes bounded abstract choices and incompatibility without model inventory", async (t) => {
  const f = await fixture(t),
    { state, call } = toolsFor(f);
  for (const invalid of [null, "3", 0, -1, 6, 1.5, NaN, Infinity]) {
    await assert.rejects(
      call("agent_spawn", create({ reasoning_difficulty: invalid })),
      (error) => {
        assert.deepEqual(JSON.parse(error.message).error, {
          code: "INVALID_DIFFICULTY",
          parameter: "reasoning_difficulty",
          resolution: "Use an integer from 1 to 5 for reasoning_difficulty.",
        });
        return true;
      },
    );
  }
  await assert.rejects(call("agent_spawn", create({ role: "unknown" })), (error) => {
    const result = JSON.parse(error.message).error;
    assert.equal(result.code, "INVALID_ROLE");
    assert.deepEqual(result.allowed, ["worker", "scout"]);
    assert.equal(JSON.stringify(result).includes("fixture/controlled"), false);
    return true;
  });
  state.model = { ...model, reasoning: false };
  state.catalog = [state.model];
  state.thinking = "low";
  await assert.rejects(call("agent_spawn", create(), "unsupported-parent"), (error) => {
    assert.deepEqual(JSON.parse(error.message).error, {
      code: "THINKING_INCOMPATIBLE",
      parameter: "parent_thinking",
      reason: "no_supported_thinking_level",
      reasoning_difficulty: 3,
      parent_thinking: "low",
      resolution:
        "Ask the user to set this slot's fixed effort to \"off\", or change the parent Pi thinking level or the role's preset. Do not change reasoning_difficulty to bypass settings errors.",
    });
    return true;
  });
  assert.deepEqual(f.controller.listAgents(), []);
  assert.equal(f.ports.length, 0);
});

test("missing or invalid parent thinking is a host error and cannot reinterpret accepted requests or reuse", async (t) => {
  const f = await fixture(t),
    { state, call } = toolsFor(f);
  await call("agent_spawn", create(), "accepted-host-state");
  await until(() => f.ports[0]?.streaming);
  f.ports[0].finish();
  await settle(f, "orca");
  for (const [index, value] of [undefined, null, "", "unknown"].entries()) {
    state.thinking = value;
    assert.equal((await call("agent_spawn", create(), "accepted-host-state")).action.agent, "orca");
    await assert.rejects(
      call("agent_spawn", create({ agent: `w${index}` }), `invalid-host-state-${index}`),
      (error) => {
        const result = JSON.parse(error.message).error;
        assert.equal(result.code, "PARENT_THINKING_UNAVAILABLE");
        assert.match(result.message, /Pi did not provide/);
        assert.match(result.resolution, /Ask the user/);
        assert.match(
          result.resolution,
          /Do not change reasoning_difficulty to bypass settings errors\.$/,
        );
        assert.equal(result.parameter, undefined);
        assert.equal(result.parent_thinking, undefined);
        return true;
      },
    );
  }
  state.thinking = undefined;
  const queued = call("agent_spawn", create({ agent: "queued" }), "queued-missing-thinking");
  state.thinking = "off";
  await assert.rejects(
    queued,
    code("PARENT_THINKING_UNAVAILABLE"),
    "queued admission retains the missing snapshot",
  );
  assert.equal(f.controller.listAgents().length, 1);
  assert.equal(f.ports.length, 1);
  state.thinking = undefined;
  await call("agent_run", run("orca", { prompt: "again" }), "reuse-without-parent-thinking");
  assert.equal(routed(f, "orca").thinking, "off");
  await until(() => f.ports[0].streaming);
  f.ports[0].finish();
  await settle(f, "orca");
});

test("each new Agent inherits current parent thinking while reuse remains pinned", async (t) => {
  const f = await fixture(t, { controller: { concurrency: 2 } }),
    { state, call } = toolsFor(f);
  state.thinking = "off";
  await call("agent_spawn", create({ agent: "first" }), "parent-off");
  state.thinking = "high";
  await call("agent_spawn", create({ agent: "second" }), "parent-high");
  assert.equal(routed(f, "first").thinking, "off");
  assert.equal(routed(f, "second").thinking, "high");
  await until(() => f.ports.length === 2 && f.ports.every((port) => port.streaming));
  f.ports[0].finish();
  f.ports[1].finish();
  await settle(f, "first");
  await settle(f, "second");
  state.thinking = "off";
  await call("agent_run", run("second", { prompt: "again" }), "reuse-pinned-thinking");
  assert.equal(routed(f, "second").thinking, "high");
  await until(() => f.ports[1].calls.length === 2);
  f.ports[1].finish();
  await settle(f, "second");
});

test("queued creations snapshot parent thinking before admission waits", async (t) => {
  const f = await fixture(t, { controller: { concurrency: 2 } }),
    { state, call } = toolsFor(f);
  state.thinking = "off";
  const firstPromise = call("agent_spawn", create({ agent: "first" }), "queued-parent-off");
  state.thinking = "high";
  const secondPromise = call("agent_spawn", create({ agent: "second" }), "queued-parent-high");
  state.thinking = "off";
  await Promise.all([firstPromise, secondPromise]);
  assert.equal(routed(f, "first").thinking, "off");
  assert.equal(routed(f, "second").thinking, "high");
  await until(() => f.ports.length === 2 && f.ports.every((port) => port.streaming));
  f.ports[0].finish();
  f.ports[1].finish();
  await settle(f, "first");
  await settle(f, "second");
});

for (const compacted of [false, true])
  test(`inherited SDK projection respects omission and replacement (compacted=${compacted})`, async (t) => {
    const sessionManager = SessionManager.inMemory("/tmp");
    sessionManager.appendMessage({ role: "user", content: "OLDER_CONTEXT", timestamp: 0 });
    const kept = sessionManager.appendMessage({
      role: "user",
      content: "ORIGINAL_USER",
      timestamp: 1,
    });
    const failed = sessionManager.appendMessage({
      role: "assistant",
      stopReason: "error",
      timestamp: 2,
      content: [{ type: "text", text: "OMITTED_DRAFT" + "x".repeat(65536) }],
    });
    sessionManager.appendContextEdit(failed, null);
    sessionManager.appendContextEdit(kept, { content: "REPLACED_USER" });
    sessionManager.appendMessage({
      role: "assistant",
      stopReason: "stop",
      timestamp: 3,
      content: [{ type: "text", text: "RETRY_SUCCEEDED" }],
    });
    if (compacted) sessionManager.appendCompaction("SUMMARY", kept, 70000);
    const f = await fixture(t, { owner_id: sessionManager.getSessionId() });
    const { ctx, options } = toolsFor(f);
    const context = { ...ctx, sessionManager };
    const tools = createStewardOwnerTools({ ...options, context });
    await tools
      .find((tool) => tool.name === "agent_spawn")
      .execute(
        "projected-snapshot",
        create({ inherit_context: true }),
        undefined,
        undefined,
        context,
      );
    await until(() => f.ports[0]?.streaming);
    const snapshot =
      (compacted ? "[compactionSummary]\nSUMMARY" : "[user]\nOLDER_CONTEXT") +
      "\n\n[user]\nREPLACED_USER\n\n[assistant]\nRETRY_SUCCEEDED";
    assert.equal(f.ports[0].calls[0].prompt, `${snapshot}\n\ntask`);
    assert.equal(
      routed(f, "orca").context_digest,
      createHash("sha256").update(snapshot).digest("hex"),
    );
    assert(
      sessionManager.getEntries().some((entry) => entry.id === failed),
      "omission must not delete raw history",
    );
    assert.equal(
      sessionManager.getEntry(kept).message.content,
      "ORIGINAL_USER",
      "replacement is context-only",
    );
    f.ports[0].finish();
    await settle(f, "orca");
  });

test("ambiguous preset model keys fail without inventory; long tool-call IDs remain bounded and idempotent", async (t) => {
  const f = await fixture(t),
    { state, source, options, call } = toolsFor(f);
  state.catalog = [model, { ...model }];
  await assert.rejects(call("agent_spawn", create()), (error) => {
    const result = JSON.parse(error.message).error;
    assert.equal(result.code, "PRESET_MODEL_UNAVAILABLE");
    assert.equal("preset" in result, false);
    assert.equal(JSON.stringify(result).includes("fixture/controlled"), false);
    return true;
  });
  source.worker.tools.push("agent_spawn");
  assert.throws(() => createStewardOwnerTools(options), { code: "INVALID_ROLE_DEFINITION" });
  state.catalog = [model];
  const id = "sdk-call-".repeat(1000);
  await call("agent_spawn", create(), id);
  assert.equal((await call("agent_spawn", create(), id)).action.agent, "orca");
  assert.equal(f.controller.stats().runs, 1);
  await until(() => f.ports[0]?.streaming);
  f.ports[0].finish();
  await settle(f, "orca");
});

test("Off keeps pending question identity inspectable but hides and rejects new answers", async (t) => {
  const admission = { enabled: true, revision: 0 };
  const f = await fixture(t, { controller: { admission: () => ({ ...admission }) } });
  const { call } = toolsFor(f);
  await call("agent_spawn", create(), "setup");
  await until(() => f.ports[0]?.streaming);
  f.ports[0].callbacks.question("Choose a branch?");
  f.ports[0].finish("decision needed");
  await settle(f, "orca");
  const question_id = (await call("agent_read", { agent: "orca" })).tasks[0].question_id;
  admission.enabled = false;
  admission.revision++;
  const defaults = await call("agent_wait", {});
  assert.equal(defaults.reason, "nothing_pending");
  assert.match(defaults.delegation_off, /^Delegation is off: do the work yourself/);
  assert.deepEqual(defaults.tasks, []);
  for (const [name, args] of [
    ["agent_read", { agent: "orca" }],
    ["agent_wait", { agents: ["orca"], timeout_sec: 0 }],
  ]) {
    const observed = await call(name, args);
    assert.match(observed.delegation_off, /^Delegation is off: do the work yourself/);
    assert.equal(observed.tasks[0].question_id, question_id);
    assert.equal(observed.tasks[0].has_question, true);
  }
  const args = { agent: "orca", question_id, answer: "main" };
  await assert.rejects(call("agent_answer", args, "off-answer"), (error) => {
    assert(code("DELEGATION_OFF")(error));
    assert.match(
      JSON.parse(error.message).error.resolution,
      /^Delegation is off: do this yourself, without Agents\./,
    );
    return true;
  });
  await assert.rejects(call("agent_run", run("orca"), "off-run"), code("DELEGATION_OFF"));
  await assert.rejects(call("agent_send", send("orca"), "off-send"), code("DELEGATION_OFF"));
  assert.equal(f.controller.stats().runs, 1);
  assert.equal(viewOf(f, "orca").question_id, question_id);
  admission.enabled = true;
  admission.revision++;
  const answer = await call("agent_answer", args, "enabled-answer");
  assert.deepEqual(answer.action, { type: "agent_answer", agent: "orca", task: 2 });
  await until(() => f.ports[0].calls.length === 2);
  f.ports[0].finish();
  await settle(f, "orca");
});

test("spawn returns a whole question and explicit answer continues it", async (t) => {
  const f = await fixture(t);
  const { call } = toolsFor(f);
  let returned = false;
  const first = call("agent_spawn", create({ wait: true }), "question").then((reply) => {
    returned = true;
    return reply;
  });
  await until(() => f.ports[0]?.streaming);
  assert.equal(returned, false);
  const question = "甲🚀".repeat(2000); // Fits in the shared budget: no arbitrary 2K question cut.
  f.ports[0].callbacks.question(question);
  f.ports[0].finish("need an answer");
  const asking = await first,
    question_id = asking.tasks[0].question_id;
  assert.match(question_id, /^q_[0-9a-f]{32}$/);
  assert.deepEqual(asking, {
    action: { type: "agent_spawn", agent: "orca", task: 1 },
    reason: "question",
    tasks: [
      {
        agent: "orca",
        task: 1,
        status: "needs_input",
        label: "task",
        has_question: true,
        question_id,
        question,
        result: "need an answer",
      },
    ],
  });
  const unsent = await call(
    "agent_send",
    send("orca", { message: "not an answer" }),
    "no-implicit-answer",
  );
  assert.deepEqual(unsent.action, {
    type: "agent_send",
    agent: "orca",
    task: 1,
    delivery: "input_closed",
  });
  assert.equal(unsent.tasks[0].question_id, question_id);
  assert.equal(f.controller.stats().runs, 1);
  const args = { agent: "orca", question_id, answer: "answer", wait: true };
  const next = call("agent_answer", args, "answer");
  await until(() => f.ports[0].calls.length === 2);
  f.ports[0].finish("accepted answer");
  assert.deepEqual(await next, {
    action: { type: "agent_answer", agent: "orca", task: 2 },
    reason: "done",
    tasks: [
      { agent: "orca", task: 2, status: "completed", label: "task", result: "accepted answer" },
    ],
  });
  assert.equal(
    (await call("agent_answer", { ...args, wait: false }, "answer")).tasks[0].result,
    "accepted answer",
  );
  assert.equal(f.ports[0].calls.length, 2);
  await assert.rejects(
    call("agent_answer", { ...args, answer: "different" }, "answer"),
    code("REQUEST_CONFLICT"),
  );
});

test("an Agent with a pending question shows no context_tokens: only agent_answer can continue it", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f);
  await call("agent_spawn", create());
  await until(() => f.ports[0]?.streaming);
  f.ports[0].callbacks.runtime({
    activity: "tool",
    context: { tokens: 50_000, context_window: 1_000_000 },
  });
  f.ports[0].callbacks.question("Choose a branch?");
  f.ports[0].finish("decision needed");
  await settle(f, "orca");
  const asking = (await call("agent_read", { agent: "orca" })).tasks[0];
  assert.equal(asking.status, "needs_input");
  assert.equal(typeof asking.question_id, "string");
  assert.equal(asking.context_tokens, undefined);
  await assert.rejects(call("agent_run", run("orca"), "blocked"), code("PENDING_QUESTION"));
});

test("a stopped answer that never started leaves the question answerable through the parent tools", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f); // One execution slot.
  await call("agent_spawn", create(), "spawn");
  await until(() => f.ports[0]?.streaming);
  f.ports[0].callbacks.question("Which factor?");
  f.ports[0].finish("need a factor");
  await settle(f, "orca");
  await call("agent_spawn", create({ agent: "busy" }), "busy");
  await until(() => f.ports[1]?.streaming);
  const question_id = (await call("agent_read", { agent: "orca" })).tasks[0].question_id;
  const firstAnswer = await call(
    "agent_answer",
    { agent: "orca", question_id, answer: "3" },
    "answer-1",
  );
  assert.deepEqual(firstAnswer.action, { type: "agent_answer", agent: "orca", task: 2 });
  assert.equal(firstAnswer.tasks[0].status, "queued");
  await call("agent_stop", { agent: "orca" });
  await settle(f, "orca");

  const [row] = (await call("agent_list", {})).agents.filter((entry) => entry.agent === "orca");
  assert.equal(row.status, "needs_input");
  assert.equal(row.has_question, true);
  const restored = await call("agent_read", { agent: "orca" });
  assert.equal(restored.tasks[0].question, "Which factor?");
  assert.equal(restored.tasks[0].question_id, question_id);
  await assert.rejects(call("agent_run", run("orca"), "run"), code("PENDING_QUESTION"));
  const secondAnswer = await call(
    "agent_answer",
    { agent: "orca", question_id, answer: "4" },
    "answer-2",
  );
  assert.deepEqual(secondAnswer.action, { type: "agent_answer", agent: "orca", task: 3 });
  f.ports[1].finish();
  await settle(f, "busy");
  await until(() => f.ports[0].calls.length === 2);
  assert.equal(
    f.ports[0].calls[1].prompt,
    "4",
    "only the answer that ran reached the conversation",
  );
  f.ports[0].finish("done");
  await settle(f, "orca");
});

test("agent_run max_turns overrides only the new task; omission and replay keep the spawn default", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f);
  const sameConversation = (port, prompts) => {
    assert.equal(f.ports.length, port + 1);
    assert.deepEqual(
      f.ports[port].calls.map((item) => item.prompt),
      prompts,
    );
    assert.equal(new Set(f.ports[port].calls.map((item) => item.identity.agent_id)).size, 1);
  };
  await call("agent_spawn", create(), "default-spawn");
  await until(() => f.ports[0]?.streaming);
  const defaultFirst = runOf(f, "orca");
  assert.equal(f.controller.view(defaultFirst).max_turns, 256);
  await assert.rejects(
    call("agent_run", run("orca", { max_turns: 9 }), "busy-override"),
    code("AGENT_BUSY"),
  );
  await assert.rejects(
    call("agent_send", send("orca", { max_turns: 9 }), "busy-send"),
    code("INVALID_PARAMETERS"),
  );
  assert.equal(f.controller.view(defaultFirst).max_turns, 256);
  assert.equal(f.controller.stats().runs, 1);
  assert.equal(f.ports[0].calls.length, 1);
  f.ports[0].finish("first");
  await settle(f, "orca");

  await call("agent_run", run("orca", { prompt: "higher", max_turns: 10000 }), "higher");
  const defaultHigher = runOf(f, "orca");
  await until(() => f.ports[0].calls.length === 2);
  assert.equal(f.controller.view(defaultHigher).max_turns, 10000);
  assert.equal(f.controller.view(defaultFirst).max_turns, 256);
  assert.equal(f.controller.view(defaultHigher).status, "running");
  assert.deepEqual(f.controller.view(defaultHigher).spec, f.controller.view(defaultFirst).spec);
  f.ports[0].finish("higher done");
  await settle(f, "orca");

  await call("agent_run", run("orca", { prompt: "lower", max_turns: 1 }), "lower");
  const defaultLower = runOf(f, "orca");
  await until(() => f.ports[0].calls.length === 3);
  assert.equal(f.controller.view(defaultLower).max_turns, 1);
  assert.equal(f.controller.view(defaultHigher).max_turns, 10000);
  f.ports[0].finish("lower done");
  await settle(f, "orca");

  const omitted = await call("agent_run", run("orca", { prompt: "omitted" }), "omitted");
  const defaultOmitted = runOf(f, "orca");
  await until(() => f.ports[0].calls.length === 4);
  assert.equal(f.controller.view(defaultOmitted).max_turns, 256);
  assert.equal(f.controller.view(defaultLower).max_turns, 1);
  sameConversation(0, ["task", "higher", "lower", "omitted"]);
  f.ports[0].finish("omitted done");
  await settle(f, "orca");
  const replay = await call("agent_run", run("orca", { prompt: "omitted" }), "omitted");
  assert.equal(replay.tasks[0].task, omitted.tasks[0].task);
  assert.equal(f.controller.stats().runs, 4);
  assert.equal(f.ports[0].calls.length, 4);
  await assert.rejects(
    call("agent_run", run("orca", { prompt: "omitted", max_turns: 3 }), "omitted"),
    code("REQUEST_CONFLICT"),
  );
  assert.equal(f.controller.stats().runs, 4);
  assert.equal(f.controller.view(defaultOmitted).max_turns, 256);

  await call(
    "agent_spawn",
    create({ agent: "otter", prompt: "custom", max_turns: 7 }),
    "custom-spawn",
  );
  await until(() => f.ports[1]?.streaming);
  const customFirst = runOf(f, "otter");
  assert.equal(f.controller.view(customFirst).max_turns, 7);
  assert.equal(f.ports.length, 2);
  f.ports[1].finish("custom first");
  await settle(f, "otter");

  await call("agent_run", run("otter", { prompt: "up", max_turns: 40 }), "custom-up");
  const customUp = runOf(f, "otter");
  await until(() => f.ports[1].calls.length === 2);
  assert.equal(f.controller.view(customUp).max_turns, 40);
  assert.equal(f.controller.view(customFirst).max_turns, 7);
  f.ports[1].finish("up done");
  await settle(f, "otter");

  const down = await call(
    "agent_run",
    run("otter", { prompt: "down", max_turns: 2 }),
    "custom-down",
  );
  const customDown = runOf(f, "otter");
  await until(() => f.ports[1].calls.length === 3);
  assert.equal(f.controller.view(customDown).max_turns, 2);
  assert.equal(f.controller.view(customUp).max_turns, 40);
  f.ports[1].finish("down done");
  await settle(f, "otter");
  await call("agent_run", run("otter", { prompt: "back" }), "custom-omit");
  const customOmit = runOf(f, "otter");
  await until(() => f.ports[1].calls.length === 4);
  assert.equal(f.controller.view(customOmit).max_turns, 7);
  assert.equal(f.controller.view(customDown).max_turns, 2);
  assert.equal(f.controller.view(customOmit).agent_id, f.controller.view(customFirst).agent_id);
  assert.deepEqual(f.controller.view(customOmit).spec, f.controller.view(customFirst).spec);
  sameConversation(1, ["custom", "up", "down", "back"]);
  f.ports[1].finish("back done");
  await settle(f, "otter");
  const downReplay = await call(
    "agent_run",
    run("otter", { prompt: "down", max_turns: 2 }),
    "custom-down",
  );
  assert.equal(downReplay.tasks[0].task, down.tasks[0].task);
  assert.equal(f.ports[1].calls.length, 4);
  await assert.rejects(
    call("agent_run", run("otter", { prompt: "down", max_turns: 9 }), "custom-down"),
    code("REQUEST_CONFLICT"),
  );
  assert.equal(f.controller.stats().runs, 8);
  assert.equal(f.controller.view(customDown).max_turns, 2);
  assert.equal(f.controller.view(customFirst).max_turns, 7);
});

test("tool max_turns wraps once on continuing turnEnd, hard-stops at shipped grace, and does not stick", async (t) => {
  const grace = DEFAULT_OWNER_LIMITS.grace;
  assert.equal(grace, 5);
  const priorHard = 1 + grace + 1;
  const softCount = (port) => port.inputs.filter((text) => text === softBudgetMessage).length;
  const expectSoft = async (port, count) => {
    await tick();
    await tick();
    assert.equal(softCount(port), count);
  };
  const drive = (port, view, turns) => {
    while (view().turns < turns) port.callbacks.turnStart();
    assert.equal(view().turns, turns);
  };

  for (const spec of [
    { agent: "orca", max: 256, id: "default" },
    { agent: "otter", max: 7, id: "custom" },
  ]) {
    await t.test(spec.id, async (st) => {
      const f = await fixture(st),
        { call } = toolsFor(f);
      const port = () => f.ports[0];
      await call(
        "agent_spawn",
        create({
          agent: spec.agent,
          ...(spec.max === 256 ? {} : { prompt: "custom", max_turns: spec.max }),
        }),
        `${spec.id}-spawn`,
      );
      await until(() => port()?.streaming);
      const first = runOf(f, spec.agent);
      assert.equal(f.controller.view(first).max_turns, spec.max);
      assert.equal(f.controller.view(first).turns, 1);
      port().callbacks.turnEnd(true);
      await expectSoft(port(), 0);
      port().finish("first");
      await settle(f, spec.agent);

      await call(
        "agent_run",
        run(spec.agent, { prompt: "capped", max_turns: 1 }),
        `${spec.id}-cap`,
      );
      await until(() => port().calls.length === 2);
      const capped = runOf(f, spec.agent);
      const cappedView = () => f.controller.view(capped);
      assert.equal(cappedView().max_turns, 1);
      assert.equal(cappedView().turns, 1);
      const cappedBase = softCount(port());
      port().callbacks.turnEnd(true);
      await until(() => softCount(port()) === cappedBase + 1);
      port().callbacks.turnEnd(true);
      await expectSoft(port(), cappedBase + 1);
      assert.equal(cappedView().stop_reason, undefined);
      assert.equal(port().stopped, 0);
      drive(port(), cappedView, 1 + grace);
      assert.equal(cappedView().status, "running");
      assert.equal(cappedView().stop_reason, undefined);
      assert.equal(port().streaming, true);
      port().callbacks.turnStart();
      assert.equal(cappedView().turns, priorHard);
      assert.equal(cappedView().stop_reason, "hard_budget");
      assert.equal(cappedView().status, "stopping");
      assert.equal(cappedView().execution_exited, false);
      await tick();
      assert.equal(port().stopped, 1);
      assert.equal(port().streaming, true);
      port().finish("partial", "aborted");
      await settle(f, spec.agent);
      assert.equal(cappedView().status, "failed");
      assert.equal(cappedView().stop_reason, "hard_budget");
      assert.equal(cappedView().outcome.reason, "turn_limit");
      assert.equal(cappedView().outcome.limit_reached, true);

      const omitBase = softCount(port());
      const stopped = port().stopped;
      await call("agent_run", run(spec.agent, { prompt: "omitted" }), `${spec.id}-omit`);
      await until(() => port().calls.length === 3);
      const omitted = runOf(f, spec.agent);
      const omittedView = () => f.controller.view(omitted);
      assert.equal(omittedView().max_turns, spec.max);
      assert.equal(omittedView().turns, 1);
      port().callbacks.turnEnd(true);
      await expectSoft(port(), omitBase);
      if (spec.max === 7) {
        drive(port(), omittedView, 6);
        port().callbacks.turnEnd(true);
        await expectSoft(port(), omitBase);
        drive(port(), omittedView, 7);
        await expectSoft(port(), omitBase);
        assert.equal(omittedView().stop_reason, undefined);
        port().callbacks.turnEnd(true);
        await until(() => softCount(port()) === omitBase + 1);
      } else {
        drive(port(), omittedView, priorHard);
        port().callbacks.turnEnd(true);
        await expectSoft(port(), omitBase);
      }
      assert.equal(omittedView().stop_reason, undefined);
      assert.equal(omittedView().status, "running");
      assert.equal(port().stopped, stopped);
      assert.equal(port().streaming, true);
      port().finish("omitted done");
      await settle(f, spec.agent);
      assert.equal(omittedView().status, "completed");
      assert.equal(omittedView().stop_reason, undefined);
      assert.equal(omittedView().outcome.limit_reached, spec.max === 7);
      assert.equal(f.controller.view(first).max_turns, spec.max);
    });
  }
});

test("agent_answer keeps the spawn turn default and does not retarget past tasks", async (t) => {
  const f = await fixture(t),
    { call } = toolsFor(f);
  await call(
    "agent_spawn",
    create({ agent: "cedar", prompt: "start", max_turns: 7 }),
    "cedar-spawn",
  );
  await until(() => f.ports[0]?.streaming);
  const spawned = runOf(f, "cedar");
  f.ports[0].finish("started");
  await settle(f, "cedar");
  await call("agent_run", run("cedar", { prompt: "wide", max_turns: 40 }), "wide");
  const wide = runOf(f, "cedar");
  await until(() => f.ports[0].calls.length === 2);
  f.ports[0].finish("wide done");
  await settle(f, "cedar");

  await call(
    "agent_run",
    run("cedar", { prompt: "ask", label: "Ask for evidence", max_turns: 15 }),
    "ask",
  );
  const asking = runOf(f, "cedar");
  await until(() => f.ports[0].calls.length === 3);
  f.ports[0].callbacks.question("Which evidence?");
  f.ports[0].finish("waiting");
  await settle(f, "cedar");
  const question_id = f.controller.view(asking).question_id;
  assert.match(question_id, /^q_[0-9a-f]{32}$/);
  const pending = f.controller.stats().runs;
  await assert.rejects(
    call(
      "agent_answer",
      { agent: "cedar", question_id, answer: "use main", max_turns: 99 },
      "bad-answer",
    ),
    code("INVALID_PARAMETERS"),
  );
  assert.equal(f.controller.stats().runs, pending);
  assert.equal(f.controller.view(asking).question_id, question_id);
  assert.equal(f.controller.view(asking).max_turns, 15);
  assert.equal(f.controller.view(spawned).max_turns, 7);
  assert.equal(f.controller.view(wide).max_turns, 40);

  const answered = await call(
    "agent_answer",
    { agent: "cedar", question_id, answer: "use main" },
    "answer",
  );
  const continuation = runOf(f, "cedar");
  await until(() => f.ports[0].calls.length === 4);
  assert.equal(answered.action.task, 4);
  assert.equal(f.controller.view(continuation).max_turns, 7);
  assert.equal(f.controller.view(continuation).description, "Ask for evidence");
  assert.equal(f.controller.view(asking).max_turns, 15);
  assert.equal(f.ports[0].calls[3].identity.agent_id, f.ports[0].calls[0].identity.agent_id);
  assert.equal(f.ports[0].calls[3].identity.task_prompt, "use main");
  assert.deepEqual(f.controller.view(continuation).spec, f.controller.view(spawned).spec);
  f.ports[0].finish("answered");
  await settle(f, "cedar");

  await call("agent_run", run("cedar", { prompt: "ask again", max_turns: 20 }), "ask-again");
  const askedAgain = runOf(f, "cedar");
  await until(() => f.ports[0].calls.length === 5);
  f.ports[0].callbacks.question("Which version?");
  f.ports[0].finish("waiting again");
  await settle(f, "cedar");
  const again = f.controller.view(askedAgain).question_id;
  await call(
    "agent_spawn",
    create({
      agent: "pine",
      role: "scout",
      prompt: "Collect cited facts.",
      label: "Collect cited facts",
      max_turns: 3,
    }),
    "collect-facts",
  );
  await until(() => f.ports[1]?.streaming);
  const scout = runOf(f, "pine");
  assert.equal(f.controller.view(scout).max_turns, 3);
  assert.equal(f.controller.view(scout).spec.role, "scout");
  f.ports[1].finish("Version 2 is supported.");
  await settle(f, "pine");
  assert.equal(runOf(f, "cedar"), askedAgain);
  assert.equal(f.controller.view(askedAgain).question_id, again);
  assert.equal(f.ports[0].calls.length, 5);
  const evidence = await call("agent_read", { agent: "pine" });
  assert.equal(evidence.tasks[0].result, "Version 2 is supported.");
  const answer = `Use this finding: ${evidence.tasks[0].result}`;
  await call("agent_answer", { agent: "cedar", question_id: again, answer }, "answer-again");
  const answeredAgain = runOf(f, "cedar");
  assert.equal(f.controller.view(answeredAgain).agent_id, f.controller.view(spawned).agent_id);
  assert.deepEqual(f.controller.view(answeredAgain).spec, f.controller.view(spawned).spec);
  await until(() => f.ports[0].calls.length === 6);
  assert.equal(f.controller.view(answeredAgain).max_turns, 7);
  assert.equal(f.ports[0].calls[5].identity.agent_id, f.ports[0].calls[0].identity.agent_id);
  assert.equal(f.ports[0].calls[5].identity.task_prompt, answer);
  assert.equal(f.ports.length, 2);
  f.ports[0].finish("worker continued");
  await settle(f, "cedar");
  await call("agent_run", run("cedar", { prompt: "plain follow-up" }), "plain");
  const plain = runOf(f, "cedar");
  await until(() => f.ports[0].calls.length === 7);
  assert.equal(f.controller.view(plain).max_turns, 7);
  assert.equal(f.controller.view(answeredAgain).max_turns, 7);
  assert.equal(f.controller.view(spawned).max_turns, 7);
  assert.equal(f.controller.view(wide).max_turns, 40);
  assert.equal(f.controller.view(askedAgain).max_turns, 20);
  assert.equal(f.ports[0].calls[6].prompt, "plain follow-up");
  assert.equal(f.ports[1].calls.length, 1);
  f.ports[0].finish("plain done");
  await settle(f, "cedar");
});
