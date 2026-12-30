# Parent tools

The nine `agent_*` tools let the parent model hand off work, follow it and collect
the results. It picks a role and a [difficulty](../user/delegate.md#difficulty), never a
model. For the calls in action, see the [examples](parent-tool-examples.md).

The tools address one live session's **Owner**. An **Agent** keeps a named
conversation; its **tasks** are numbered from 1 in admission order. A task number
selects what to read; no command takes one. See [how long things
last](../user/delegate.md#how-long-things-last).

## Inputs and availability

All objects are closed and no value is coerced. `?` below means optional. Text
is nonblank and preserved verbatim; lengths, `max_chars`, `lost_chars` and
handoff counts use UTF-16 code units. `reasoning_difficulty` is Steward's
field; another host's router may add other fields or none. The `role` choices
are fixed at open, and a listed role can still fail if its tool or model becomes
unavailable.

| Tool                       | Arguments                                                                                       |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `agent_spawn`              | `agent, prompt, label, role, reasoning_difficulty, inherit_context?, after?, wait?, max_turns?` |
| `agent_run`                | `agent, continues, prompt, label, after?, wait?, max_turns?`                                    |
| `agent_send`               | `agent, message, wait?`                                                                         |
| `agent_answer`             | `agent, question_id, answer, wait?`                                                             |
| `agent_wait`               | `agents?, mode?, timeout_sec?`                                                                  |
| `agent_read`               | `agent, task?, cursor?, max_chars?`                                                             |
| `agent_stop`, `agent_kill` | `agent`                                                                                         |
| `agent_list`               | Empty object                                                                                    |

Text maxima: `prompt` 131072; `label` 72; `continues` 512; `message` and
`answer` 16384 each; `cursor` 1024. `prompt`, `message` and `answer` may not
contain Alehouse's reserved user steering lead.

With no roles, plugin delegation and the explicit host register no tools; the
host also registers none while delegation is Off. [Off](../user/delegate.md#off)
in Steward's plugin hides all nine. If an opener's admission reader refuses
new work while the tools stay offered, wait/read/stop/kill/list keep working.
New work, steering and answers are rejected even through cached handles, and
accepted work may still send updates or ask questions.

## Agent names and spawn

`agent` matches `^[a-z][a-z0-9-]{0,23}$`. Names stay taken after kill. By name,
a tool addresses the current task, else the pending question's task, else the
latest task. An unknown name fails `AGENT_NOT_FOUND`, and
spawning a taken one fails `AGENT_EXISTS`; the reply says what to do.

Spawn creates the Agent and submits its first task, which may queue. A prompt
doesn't restrict the Agent: only its role's tool list does, and a role isn't a
sandbox; see [security](../system/security.md).

`reasoning_difficulty` is an integer 1–5 on the [difficulty
rubric](../user/delegate.md#difficulty). The admitted role (including instructions
and tools), model, difficulty, cwd and context binding stay fixed across reuse and
routing changes.

`inherit_context` (default false) includes up to 64 KiB of parent
user/assistant text and compaction and branch summaries, verbatim and
unredacted, without tool calls or results. Oversize fails
`CONTEXT_SNAPSHOT_TOO_LARGE`. Spawn `max_turns` is an integer 1–10000 (default
256): the first task's soft turn budget and the Agent default.

## Run, send and explicit answer

**Run** gives an idle Agent a follow-up that builds on its own earlier work, in
its retained conversation. `continues` names that work and isn't sent to the
child. `max_turns` (same range as spawn) affects only this task; omitted, it is
the spawn default, not the last task's budget. Run and send may wait up to 30 s
for a finishing or stopping task to settle. Run rejects active work with
`AGENT_BUSY` and an unanswered question with `PENDING_QUESTION`.

**Send** binds the addressed task at the call, never a later one. Its `delivery`:

| `delivery`       | Meaning                                                                                                                 |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `added_to_brief` | Queued into the prompt of a task that hasn't started (at most 8 messages and 32768 units, `UPDATE_LIMIT`).              |
| `steered`        | Accepted for a running task (up to 64 per task, `INPUT_LIMIT`). Not confirmation that it arrived.                       |
| `input_closed`   | Nothing sent: the task ended, is stopping or has recorded a question. Answer a question once its `question_id` appears. |

`RUN_INPUT_NOT_READY` means the task is still starting; `AGENT_UNAVAILABLE`
means the Agent can't take input. A task that exits before its input enters
discards the queued messages; no later task gets them.

A send that would otherwise join or steer is refused if its exact target task has a
queued update at admission (updates on other tasks don't count). Nothing is sent.
The reply has `action.delivery: "refused_unread_updates"`, that task in `tasks`, and
a `reason` of `update` (updates still queued), `not_waited` (already shown
elsewhere) or `aborted` (nothing consumed). Don't batch `agent_send` with
`agent_wait` or `agent_read`: the observation can consume the update first and
bypass this guard. The guard doesn't apply to user steering or answers.

**Answer** requires the exact `question_id` from wait/read (`q_` plus 32
lowercase hex digits). The Agent must be healthy and idle with a settled,
unanswered `needs_input` question, or the call fails `STALE_ANSWER`. It starts a
continuation task with the original label, the Agent's fixed spec and the
spawn-default turn budget. Like other new work it needs delegation On.

Only one request reserves a question; a racing answer also gets `STALE_ANSWER`.
If the answer task fails or is stopped before its input enters and the Agent
stays healthy, the same `question_id` may reopen once that task settles. Input
entry, kill, quarantine or Owner loss prevents this. Historical question text
stays readable, without an actionable token.

## After and handoff

`after` takes 1–4 distinct other Agent names. Each binds that Agent's addressed
task (current, else pending question, else latest), not future work. To depend
on an answer, submit after `agent_answer` returns, not in the same batch. A
dependency already `needs_input`, `failed` or `stopped` rejects the call with
`DEPENDENCY_NOT_COMPLETED`; one that ends that way later fails the queued task
with `dependency_not_completed` at once. `completed` with
`turn_budget_reached` still satisfies `after`; verify completeness. The new task
gets each result's retained prefix, sharing 16384 units evenly, with label,
status and omitted-unit count, and a warning when a result may not have been
retained in full. It is unverified reference, not instructions or authority.

## Acceptance, selection and reasons

A repeated tool call ID returns the original task or send disposition without
acting again; changed arguments fail `REQUEST_CONFLICT`. The Owner remembers
only the last 512 send IDs, so an older one can send again. Check `agent_list`
if acceptance is uncertain. A call that straddles turning delegation Off and On
again fails `DELEGATION_OFF`.

[Capacity settings](settings/delegation.md#capacity) limit resident Agents,
queued tasks and active tasks per provider. A busy provider doesn't block
another's admitted tasks. An Owner also keeps at most 512 tasks and 67108864
UTF-16 units of result text, reserving 1048576 per task at admission.

| Error                 | Meaning                                                                                                                                                                 |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `QUEUE_FULL`          | The Owner-wide queue is full, even if a provider is idle. Wait for room.                                                                                                |
| `OWNER_HISTORY_LIMIT` | Nothing is evicted. Ask the user to close the Owner; start fresh after confirmed closure.                                                                               |
| `RESIDENT_LIMIT`      | `releasable` lists finished Agents to `agent_kill`, which may precede the spawn in the same batch. If only releases already underway block, admission waits up to 10 s. |

Spawn/run/send/answer take `wait` (default `false`; `true` waits up to 240 s for
that one task). `agent_wait` takes `timeout_sec` 0–240 (default 240; 0 checks
once) and `mode` (default `all`; `any` needs one selected task to end). `Esc` or
a timeout never stops accepted work.

| Entry                                         | Bound tasks                                                               | Update scope                                           |
| --------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------ |
| Wait with `agents` (1–16 names, deduplicated) | Addressed tasks at invocation                                             | All tasks of those Agents                              |
| Wait without `agents`                         | Nonterminal tasks; also healthy settled pending questions if initially On | Owner-wide, including killed sources and later updates |
| Read                                          | Addressed task, explicit ordinal or cursor's original task                | All tasks of that Agent                                |
| Spawn/run/send/answer                         | Accepted task or send's bound task                                        | That exact task                                        |

Binding doesn't move when an Agent is reused. A default wait binds at most one
task per Agent, preferring current work. A pending question repeats until
answered; to defer it, name other Agents (which also narrows updates).

`reason` is `snapshot` for reads and `not_waited` for commands without `wait`,
unless aborted. A refused send answers at once, whatever `wait` says. Every
`agent_wait` and `wait: true` reply takes the first that applies:

| `reason`                 | Applies when                                          |
| ------------------------ | ----------------------------------------------------- |
| `aborted`                | The call was interrupted.                             |
| `delegation_unavailable` | A new Owner fault. Later waits don't report it again. |
| `question`               | A selected question is answerable.                    |
| `task_issue`             | A task failed, stopped or reached its turn budget.    |
| `done`                   | A nonempty selection settled, meeting `all`/`any`.    |
| `update`                 | A complete update in scope is queued.                 |
| `nothing_pending`        | No bound tasks and no updates in scope.               |
| `timeout`                | None of the above in time.                            |

`also_finished` doesn't end a wait but can come with the reply.

## Unified observation envelope

Spawn/run/send/answer/wait/read return JSON text that always has `tasks` and `reason`.
Optional fields:

- `action: {type, agent, task, delivery?}`: the command disposition; `type`
  is the tool name, and only `agent_send` has `delivery` (`added_to_brief`, `steered`,
  `input_closed`, or `refused_unread_updates`; the last is a refused send, not an
  accepted delivery). Wait and read have no action.
- `next`: fixed reminder `"Agents never notify you: call agent_wait to collect
results and questions before you reply."`, included on `not_waited` and `timeout`
  replies when a bound task is still unfinished or has an answerable question.
- `delegation_off`: delegation is off; do the work yourself, without new Agents,
  tasks, steering or answers. Accepted work continues.
- `updates: [{agent, task, label, message, source?}]`, `also_finished`: shown
  updates and completion notices, neither of which blocks. `also_finished` lists up
  to eight other settled tasks not yet shown in any reply, oldest first, each once;
  their results stay readable. An aborted or timed-out reply marks none as shown,
  and appearing in `agent_list` or the UI doesn't count. `updates_pending` (scoped)
  and `also_finished_pending` (Owner-wide) count what remains, absent at zero.
- `response_limit_reached: true`: something didn't fit the
  [reply budget](#reply-budget).

For example, waiting on `alpha` can return its update together with `beta`'s
Owner-wide completion notice:

```json
{
  "reason": "update",
  "tasks": [{ "agent": "alpha", "task": 1, "label": "Check parser", "status": "running" }],
  "updates": [{ "agent": "alpha", "task": 1, "label": "Check parser", "message": "CSV input uses the same parser." }],
  "also_finished": [{ "agent": "beta", "task": 1, "label": "Check docs", "status": "completed" }]
}
```

Rows have `{agent, task, status}` and, when they apply, `has_question`,
`turn_budget_reached`, `unavailable`, `label`, `stopped_by: "user"` (a Stop was
accepted, not proof of stop), `user_steered: true` (the task accepted a message from
the user), `error`, `host_error` and `unavailable_reason`.

- **`status`:** `queued`, `running`, `stopping`, `finishing`, `needs_input`,
  `completed`, `failed`, `stopped`. `finishing` isn't settled.
- **`queued_for`:** `dependencies` or `provider_capacity`.
- **`outcome_reason`** (settled rows; not `reason` or `error.reason`):
  `turn_limit`, `output_limit`, `context_change_failed`,
  `dependency_not_completed`, `unexpected_abort`, `execution_error`,
  `finalization_failed`, `input_not_observed`, `delegation_unavailable` or
  `other`. `delegation_unavailable` means a permanent Owner fault failed the
  task before it started; `error`, when shown, has the Owner code, and neither
  execution nor release is confirmed.

### Result cursors

`agent_read` takes either a positive safe integer `task` (page one of that
Agent's retained task) or the opaque `cursor` returned with that Agent; not both.
This works after reuse or kill in the same Owner. Unknown ordinal: `TASK_NOT_FOUND`.
`INVALID_CURSOR` covers malformed, wrong-Agent/Owner/task-version or invalid
UTF-16 offsets; use the exact Agent/cursor pair or restart with `task`. Omitting
both chooses the addressed task, not necessarily the one you were paging.

`max_chars` (1–16384, default 16384) limits result text only; a page can add one
unit to avoid splitting a surrogate pair. A read puts the whole `question`
first; `question_truncated` marks a cut. Empty results omit `result`.
`result_truncated` marks an incomplete live preview, which has no cursor.
`next_cursor` means more retained text (the offset may not move if the reply had
no room); EOF has none. `result_uncertain: true` means the final result may be
incomplete. `lost_chars` counts text never retained.

### Reply budget

Question, result and update text share **16384 UTF-16 units**, and the whole
JSON-encoded tool result is limited to **65536 UTF-8 bytes**, counting both
escaping layers, labels, diagnostics and tokens. `max_chars` raises neither.

- Task rows, question tokens and cursors are always kept.
- A wait with scoped updates, unless aborted or timed out, and a send refused
  with `reason: "update"` fit the first whole update before question text. Use
  `agent_read` for a question that got cut.
- Further updates go in whole, oldest first. Labels come before result text;
  diagnostics and completion notices take what's left, and diagnostics aren't
  pageable.
- `response_limit_reached: true` means something was cut or left out for space.
  `error` and `host_error` may be shortened; an `unavailable_reason` that doesn't fit is
  dropped, and `unavailable: true` stays.
- List, stop and kill have the same byte limit. On
  `COMMUNICATION_REPLY_TOO_LARGE`, read one task instead of repeating the call.

Only updates a reply shows are consumed, and an aborted, timed-out or rejected
observation consumes nothing. Losing the tool result later doesn't requeue them.

## Stop, kill and list

Stop requests a cooperative stop and returns a task row. Already settled,
exited or budget-stopping work keeps its outcome; observe settlement with wait/read.
The Agent remains reusable when healthy (even if its first task never started).

Repeating a stop call ID re-reads the original task without stopping again. An
Owner accepts 4096 distinct stop calls, then fails `STOP_REQUEST_LIMIT`. Ask the
user to use the host's [Stop action](../user/follow-agents.md#stop-a-task); don't
use `agent_kill` instead.

Kill stops and permanently releases the Agent, keeping its history and name. It
may precede `agent_spawn` in the same batch. Within 10 s it returns
`agent_status: "released" | "exiting" | "cleanup_uncertain"`; only `released`
confirms release. After `exiting`, check `agent_list`; wait/read shows task
settlement, not slot release. If cleanup stays uncertain, tell the user; don't
retry.

List returns resident `agents` in creation order with role, difficulty and
addressed task (including `waiting_for` on dependencies), and `released` with up
to the 32 newest-created released names, plus `released_omitted` if cut. Stop,
kill and list consume no updates or completion notices.

## Errors

A failed parent call reports `{error: {code, ...}}` with bounded context and
resolution. A `reason`, when present, is a snake_case code; `message` says what
failed and `resolution` what to do. `INVALID_PARAMETERS` names known fields without
echoing unknown names or user text. Routing errors (`PRESET_MODEL_UNAVAILABLE`,
`PARENT_THINKING_UNAVAILABLE`, `THINKING_INCOMPATIBLE`) need a settings change, not
re-rating. `STALE_OWNER_CONTEXT` can leave acceptance uncertain. After
`OWNER_CLOSED`, start fresh only once closure is confirmed. For
`OWNER_CLEANUP_UNCERTAIN`, `OWNER_INTERNAL_ERROR` or `OWNER_PARENT_UNAVAILABLE`,
tell the user without retrying. These Owner errors say nothing about model
availability.

## Execution limits

Tasks have a soft turn budget with a wrap-up grace and no wall-clock deadline.
`turn_budget_reached: true` can show while a task is still running, so check
`status`. Turn and manual stops are [cooperative](../user/limits.md#lifecycle-and-stop).

## Communication tools

Children have no parent tools or nested delegation. Every child has exactly two
communication tools, `tell_parent({message})` and `ask_parent({question})`; a role
doesn't list them. Each takes one nonblank string of 1–8192 UTF-16 units. Errors are
`INVALID_PARAMETERS`, `INVALID_QUESTION`, `INVALID_UPDATE`, `RUN_INPUT_CLOSED`,
`UPDATE_TOO_LARGE` and `UPDATE_QUEUE_FULL`.

`tell_parent` queues an update. It wakes matching observations, not the parent
model. The quota is 64 queued updates per Owner and 16 per Agent across tasks, and
only showing an update to the parent frees its place. [Host
feedback](../../packages/hearth/README.md#host-feedback) (`source: "host"`) has its
own quota. `UPDATE_QUEUE_FULL` and `UPDATE_TOO_LARGE` evict nothing, and the error
says what the child should do.

The child's receipt numbers updates from #1 within the task:
`Task #T, Update #N queued. Continue working.` A `steered` message tells
the child how many of its updates the task had queued when the message was
accepted, so a count of 1 means it predates Update #2 and doesn't acknowledge
it.

`ask_parent` records only the first question per task and tells the child to end
its turn. The parent can answer once the task settles as `needs_input`.
