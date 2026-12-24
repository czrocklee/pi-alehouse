// Every documented quickstart walkthrough runs against the registered tools,
// with synthetic sessions and the identities those tools actually return.
import {
  code,
  fixtureRoles,
  viewOf,
  settle,
  toolsFor,
  quickstartFlows,
} from "../../support/owner-tools-fixture.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { createCommunicationTools } from "../../../dist/packages/hearth/tools/communication-tools.js";
import { fixture, until } from "../../support/controller-fixture.mjs";

assert.equal(
  quickstartFlows.length,
  4,
  "all four documented workflows have executable call examples",
);

for (const [flowIndex, steps] of quickstartFlows.entries())
  test(`quickstart workflow ${flowIndex + 1} uses registered tools and actual returned identities`, async (t) => {
    const f = await fixture(t, { controller: { concurrency: 2 } });
    const { call, tool } = toolsFor(f, {
      roles: { "local-task": { ...fixtureRoles().worker, tools: ["read", "edit"] } },
    });
    let questionId,
      cursor,
      waits = 0;
    const oldResult = "retained first-task evidence ".repeat(20);
    const checkReport = "synthetic assigned check report; no real parser check executed";
    const collected = {};
    for (const [stepIndex, step] of steps.entries()) {
      const args = structuredClone(step.arguments);
      if (args.question_id === "<INVALID_QUESTION_ID>") {
        assert.throws(() => tool(step.tool).prepareArguments(args), code("INVALID_PARAMETERS"));
        assert.match(questionId, /^q_[0-9a-f]{32}$/);
        args.question_id = questionId;
      }
      if (args.cursor === "<INVALID_RESULT_CURSOR>") {
        // Cursors are opaque at schema level; runtime rejects the deliberately invalid placeholder.
        await assert.rejects(
          call(step.tool, args, `invalid-cursor-${flowIndex}`),
          code("INVALID_CURSOR"),
        );
        assert.match(cursor, /^r1_/);
        args.cursor = cursor;
      }
      assert.deepEqual(
        tool(step.tool).prepareArguments(args),
        args,
        "examples match the actual closed schema",
      );
      if (step.tool === "agent_wait") {
        waits++;
        if (flowIndex === 0) {
          await until(() => f.ports.length === 2 && f.ports.every((port) => port.streaming));
          f.ports[0].finish("parser findings");
          f.ports[1].finish("documentation findings");
          await settle(f, "alpha");
          await settle(f, "beta");
        } else if (flowIndex === 1 && waits === 1) {
          await until(() => f.ports[0]?.streaming);
          const port = f.ports[0],
            child = createCommunicationTools(
              () => ({ callbacks: port.callbacks, task: port.calls.at(-1).identity.task }),
              { accepting: true, stopped: false },
            );
          const ask = child.find((item) => item.name === "ask_parent");
          assert.match(ask.description, /stop calling tools and end your turn/);
          const receipt = await ask.execute("ask", { question: "Which format?" });
          assert.match(receipt.content[0].text, /Stop calling tools and end your turn/);
          await ask.execute("second-ask", { question: "Not a replacement" });
          assert.equal(
            port.streaming,
            true,
            "ask records a question; it does not force suspension",
          );
          assert.equal(
            viewOf(f, "alpha").question_id,
            undefined,
            "no actionable token before settlement",
          );
          port.finish("waiting for the required choice");
          await settle(f, "alpha");
        } else if (flowIndex === 1) {
          await until(() => f.ports[0].streaming);
          assert.equal(f.ports.length, 1, "fixed after dependency has not started beta early");
          f.ports[0].finish("compatible parser change");
          await settle(f, "alpha");
          await until(() => f.ports[1]?.streaming);
          assert.match(
            f.ports[1].calls[0].prompt,
            /compatible parser change/,
            "after supplies real continuation output",
          );
          f.ports[1].finish("review findings");
          await settle(f, "beta");
        } else if (flowIndex === 2) {
          await until(() => f.ports[0]?.streaming);
          f.ports[0].finish(waits === 1 ? oldResult : "latest result");
          await settle(f, "alpha");
        } else {
          await until(() => f.ports[0]?.streaming);
          assert.equal(
            f.ports[0].calls[0].prompt,
            steps[0].arguments.prompt,
            "the prompt is the whole brief",
          );
          assert.equal(viewOf(f, "alpha").spec.cwd, "/tmp");
          f.ports[0].finish(checkReport);
          await settle(f, "alpha");
        }
      }
      const reply = await call(step.tool, args, `quickstart-${flowIndex}-${stepIndex}`);
      if (flowIndex === 2 && step.tool === "agent_run") {
        assert.equal(args.max_turns, 32, "the documented follow-up demonstrates a per-task cap");
        assert.equal(viewOf(f, args.agent).max_turns, args.max_turns);
      }
      if (step.tool === "agent_read") {
        assert.equal(reply.tasks.length, 1);
        assert.equal(reply.tasks[0].agent, args.agent);
      }
      const finalWait = flowIndex === 1 && step.tool === "agent_wait" && waits === 2;
      if (step.tool === "agent_read" || finalWait) {
        for (const { agent, task, status, result } of reply.tasks) {
          assert.equal(status, "completed");
          const key = `${agent}#${task}`;
          collected[key] = (collected[key] ?? "") + result;
        }
      }
      if (flowIndex === 1 && step.tool === "agent_wait" && waits === 1) {
        assert.equal(reply.tasks[0].status, "needs_input");
        assert.equal(reply.tasks[0].question, "Which format?");
        questionId = reply.tasks[0].question_id;
      }
      if (flowIndex === 1 && step.tool === "agent_answer") assert.equal(reply.action.task, 2);
      if (flowIndex === 1 && step.tool === "agent_spawn" && args.after)
        assert.equal(reply.tasks[0].status, "queued");
      if (flowIndex === 2 && step.tool === "agent_read") {
        assert.equal(viewOf(f, "alpha").task, 2, "the Agent has already been reused");
        if (args.task) cursor = reply.tasks[0].next_cursor;
        else assert.equal(reply.tasks[0].next_cursor, undefined);
      }
    }
    const expected = [
      { "alpha#1": "parser findings", "beta#1": "documentation findings" },
      { "alpha#2": "compatible parser change", "beta#1": "review findings" },
      { "alpha#1": oldResult },
      { "alpha#1": checkReport },
    ];
    assert.deepEqual(collected, expected[flowIndex]);
  });
