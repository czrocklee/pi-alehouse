# Agents, tasks and sessions

Use a new Agent for independent work and a follow-up task when its existing conversation matters. For example, an Agent that diagnosed a failing test can use that same context to fix it. If another Agent needs only the findings, pass the result as a dependency instead of reusing the conversation. See the [worked tool calls](parent-tools-quickstart.md).

## What lives how long?

| Object      | Lifetime and address                                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Owner**   | One controller for one live parent Pi session and generation. Owns admission, execution slots, retained results and its parent claim. No cross-session lookup.                                 |
| **Agent**   | A named reservation for one role, model, thinking setting and working directory. Reusing a healthy Agent reuses its child conversation. A name is unique within its Owner, even after release. |
| **Run**     | One task on an Agent. A follow-up gets a new Run and a new 1-based `task` number. That number selects a past task for reading; it cannot target a command at old work.                         |
| **Session** | Pi's conversation state. Parent and child have separate SDK sessions. Saved session files do not restore a live Owner, queued work or pending questions.                                       |

Every role uses the working directory admitted from the parent, including its uncommitted changes and build outputs. Alehouse does not isolate files or Git state or reserve paths between Agents, so give concurrent tasks non-overlapping writes.

## Pick a role

Choose a [user-defined role](routing.md#agent-roles) whose exact tools fit the task. Local review can use a read-only tool list; a review-only prompt does not restrict a role that also has shell or editing tools. See [security](security.md) for plugin and explicit-host child boundaries.

With Steward, choose from the roles `agent_spawn` offers, not every role in user `alehouse.yaml`: the child binding must support its tools. Steward ships no default roles. [Routing](routing.md) uses the role's preset and the requested reasoning difficulty. Reuse keeps the admitted role and route. Optional inherited context is bounded, unredacted text for the first prompt, not a fork of the parent session.

## Work through a task

| Situation                              | Parent tool                                                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Delegate independent work              | `agent_spawn` creates a named Agent and its first task.                                                                                         |
| Continue an Agent's earlier work       | `agent_run` starts a new task on an idle, reusable Agent.                                                                                       |
| Add information while work is pending  | `agent_send` joins or steers the bound task; it is not an answer to a settled question.                                                         |
| A child needs a decision               | `agent_answer` supplies the answer with the exact pending question ID. The continuation is a new Run.                                           |
| Wait for a change or retrieve a result | `agent_wait` observes; a timeout or Esc ends the wait, not the work. `agent_read` reads the bound task or pages a retained result.              |
| Inspect, stop or release               | `agent_list` shows the roster; `agent_stop` requests a cooperative stop; `agent_kill` permanently releases the Agent once cleanup is confirmed. |

Every child can send a non-blocking update with `tell_parent` and ask a blocking question with `ask_parent`. Neither starts a parent model turn. Children cannot delegate. Consult the [tool contract](tool-contract.md) for question handling, dependency handoff, replay and what a successful tool reply actually confirms.

## When a task looks stuck

An executing task holds a slot for its admitted provider; different models on that provider share the limit (four by default). An idle Agent still holds a resident reservation. The defaults are sixteen resident Agents and sixteen queued Runs; see [Owner capacity](routing.md#owner-capacity) for YAML overrides. A queued task may be waiting for a dependency or a provider slot. A finishing task has exited execution but may still be draining inputs, or releasing resources. Do not assume it is reusable.

A pending question can make `agent_wait` without `agents` return immediately. Answer it, or name just the other Agents to wait for them. A Run has a soft turn budget but no wall-clock execution deadline. A partial result can still be useful even if the task failed; a `completed` task with `turn_budget_reached` is not proof that all requested work was done.

With plugin delegation, each new Agent copies the **live parent session's** `compaction`, `retry`, `transport`, `thinkingBudgets` and `images` settings, including in-memory overrides, into an in-memory child settings manager; it never writes either settings file. An existing child keeps its settings across follow-up tasks. A transient error retries the model request within the same Run, not the whole task; a stop or the Run's turn budget can end retries sooner. For host-bound children, the host supplies settings through `sdk.prepare` or its own `openChild`.

## Close or switch sessions

Killing all Agents does not close the Owner. Release Agents before leaving a Pi session, or await confirmed Owner `shutdown()` (`{ closed: true }` in `@pi-alehouse/steward/host`) before replacing a session or exiting. Never `/reload` with an open Owner. If cleanup is uncertain, a timeout does not establish that child work has stopped; see [support limits](limitations.md).
