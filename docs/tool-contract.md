# Tool contract

The nine parent tools address one live parent session's **Owner**. An **Agent**
keeps a named conversation; its **tasks** are numbered from 1 in admission order.
Task numbers select reads, not commands. Internal IDs aren't model addresses and
history does not restore live state. See [Agent lifecycle](orchestration.md)
and [worked calls](parent-tools-quickstart.md).
See [parent–Agent message ordering](interaction-ordering.md) for local admission
order and when a queued update blocks a send. Hearth builds these tools. With no
roles in Pi none are registered;
[configured plugin delegation](contract-steward.md#plugin-installation-target)
registers them in `resources_discover` after `session_start`. An
[explicit Steward host integration](contract-steward.md#explicit-host-integration)
may activate the returned definitions for its live parent; it does not supply
supervision UI.

## Inputs and availability

All objects are closed. `?` below means optional. Raw parent arguments are
checked before SDK coercion and checked again at execution after hooks. Text
is nonblank and preserved verbatim; lengths, `max_chars`, `lost_chars` and
handoff counts use UTF-16 code units, not code points, graphemes or bytes.
`reasoning_difficulty` is the router's spawn field: Steward contributes it to
select a preset slot, and a host with another router may contribute other
fields or none. The
`role` choices reflect the router and child binding at open. A listed role
is not a readiness guarantee: a required tool or model can become unavailable.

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
`answer` 16384 each; `cursor` 1024. `label` is a concise, verbatim title in
the task's language, not instructions or background. The child-facing inputs
(`prompt`, `message`, `answer`) may not contain Alehouse's reserved user steering lead.

An explicit host open or plugin startup with no roles exposes no tools, and so
does an explicit host open with delegation Off. Off in Steward's plugin, from
the settings or the session, hides all nine tools; the session can turn it off
only with no unfinished work. An opener whose admission
reader refuses new work while the tools stay offered keeps
wait/read/stop/kill/list; new work, steering and answers are rejected even
through cached handles, and accepted work may still send updates or ask questions. The active
spawn tool contributes the user's [delegation guideline](routing.md#delegation-mode)
to Pi's default prompt. With no configured roles, spawn is unavailable even
with a preset active.

## Agent names and spawn

Choose a session theme and short task-independent nicknames matching
`^[a-z][a-z0-9-]{0,23}$`. Names stay taken after kill. By name, address the
current task, else the pending question's task, else the latest task. Unknown
names fail `AGENT_NOT_FOUND` with known choices and a hint to spawn; for
`AGENT_EXISTS`, check `agent_list` before repeating uncertain work. For genuinely
new work choose a fresh name, not `agent_run`. Model tool assembly requires
lifetime-valid unique names across all retained Agents and a resident limit of
at most 16 (`UNSUPPORTED_MODEL_AGENT_IDENTITY` / `UNSUPPORTED_MODEL_RESIDENT_LIMIT`).

Spawn creates the Agent and submits its first task, which may queue. Specify
its deliverable, scope, stopping conditions and required context. All Agents
share the admitted parent cwd and its Git state; coordinate concurrent changes.

Choose `role` from the spawn tool's advertised [user-defined roles](routing.md#agent-roles).
Use a role whose description and tool list fit the work. For example, use a
role with read tools for local review and one with only the tools needed for
implementation or research in a host integration that supplies them. A
review-only brief does not enforce read-only access if the role has shell or
editing tools, and external output remains untrusted; see
[security](security.md). A role is not a sandbox.

`reasoning_difficulty` is an integer 1–5, independent of role and task type.
Use the [difficulty rubric](routing.md#difficulty) to rate the reasoning. The
preset routes model and thinking; neither is a tool argument. The admitted
role (including instructions and tools), model, difficulty, cwd and context
binding stay fixed across reuse and routing changes.

`inherit_context` defaults to false; true includes up to 64 KiB of parent
user/assistant text and compaction and branch summaries, verbatim and
unredacted, not tool calls/results, a history fork or a grant. Oversize fails `CONTEXT_SNAPSHOT_TOO_LARGE`. Spawn `max_turns`
is an integer 1–10000 (default 256): first task's soft turn budget and Agent
default. There is [no execution deadline](#execution-limits).

## Run, send and explicit answer

**Run** continues or iterates on an idle Agent's own specific earlier work in its
retained conversation. `continues` states the earlier work in that Agent's
context that this task builds on; it is not sent to the child and is part of the
request's identity. Spawn for new
work (even on a related topic or role), a fresh attempt after a reasoning
impasse, or a different difficulty. Use `after` to pass previous output. An optional
`max_turns` (same range as spawn) affects only this new task; omission uses the
spawn default, not the last task's budget. Run/send may wait up to 30 s for a
finishing/stopping task to settle. Run rejects active work with `AGENT_BUSY`
and an unanswered question with `PENDING_QUESTION`.

**Send** binds the addressed task at the call, never a later task. `added_to_brief` queues
input in the task's inbox before prompt composition (at most 8 messages and 32768 units, `UPDATE_LIMIT`);
`steered` accepts input for asynchronous delivery (up to 64 steers per task,
`INPUT_LIMIT`), not confirmation that it reached the Agent;
`input_closed` means nothing was sent, including ended or still-stopping tasks
or a task that has recorded a question, even before it settles. Wait for its
`question_id` and answer explicitly. `RUN_INPUT_NOT_READY`
means the SDK input boundary has not opened; `AGENT_UNAVAILABLE` means the Agent
cannot take input. The brief includes messages added to it, in order. If the task
exits before the executor confirms input entry, it discards those messages;
no later task receives them. Even confirmed delivery would not
prove the Agent acted on the message.

A fresh send that would otherwise join or steer is refused if its exact target
Run has any queued update at admission. Updates on other Runs, even under the same
name, do not block it. The observation returns `action: {type: "agent_send", agent, task, delivery: "refused_unread_updates"}`
and `tasks` for the bound Run. Its `reason` is `update` if the Run still has queued
updates to publish, `not_waited` if another reply already published them, or
`aborted` if interrupted before publication (nothing consumed). No instruction
is added to the brief or steered. Do not batch `agent_send` with `agent_wait` or
`agent_read` (an observation in the same batch can consume the queued update
first and bypass the unread-updates guard); wait for the read/wait result
**before** deciding what to send. A recognized replay of the refused call stays unsent; use a new
call ID for a new send. The guard does not apply to user steering or answers.

**Answer** requires the exact `question_id` from wait/read (`q_` plus 32 lowercase
hex digits), not merely question text or `has_question`. The token identifies the
original task in this Owner/generation; it is not a grant. The Agent must be
healthy, reusable, with no current task and a truly settled, unreserved
`needs_input` question. A well-formed but stale/ineligible token fails `STALE_ANSWER`.
Answer does not wait for a different question. It reserves this one and admits a
continuation with the original label, the Agent's fixed spec
and spawn-default turn budget. New admission needs delegation On and a healthy
Owner; a latched lease loss is not undone by apparent recovery.

Only one new request reserves a question. A racing answer that loses the
reservation also returns `STALE_ANSWER`: read the Agent's current pending
question and don't redirect the old answer. Pre-input failure or stop can
reopen the same token if the Agent is still healthy and reusable;
wait for the continuation to settle and use a **new** call ID to answer again.
Input entry, kill, quarantine or Owner loss prevents restoration. Historical
question text can still be read, without an actionable token.

## After and handoff

`after` takes 1–4 distinct other Agent names. At acceptance each binds its
addressed task (current, else pending question, else latest), not future work.
To depend on an answer, confirm `agent_answer` admitted the continuation
before submitting the dependent task, not in the same parallel batch. Already settled
`needs_input`, `failed` or `stopped` dependencies reject with
`DEPENDENCY_NOT_COMPLETED` (Agent and status). If one settles that way later,
its queued successor fails with `dependency_not_completed` without waiting for
other dependencies or a provider slot. `completed` with `turn_budget_reached` still
satisfies `after`; verify completeness. Retained result prefixes share 16384
units, divided evenly, with task labels, status and omitted-unit counts (including
text never retained). A warning identifies a predecessor whose full result may
not have been retained even when no missing units can be counted. Handoffs
are unverified reference, not instructions or authority. A predecessor that
fails before it starts leaves no child history boundary.

A pending question requires an explicit `agent_answer`; `after` does not answer
it. If research is needed, spawn a separate Agent with a suitable role. Its
completion neither resumes the asking Agent nor releases the researcher. Read
and assess the findings, call `agent_answer` with the exact `question_id` and
your answer, and use `agent_kill` when the researcher is no longer needed.

## Acceptance, selection and reasons

Within one Owner, replay is scoped to the tool and call ID: spawn/run/answer return
the original task, and send replays its original disposition. The Owner keeps a
FIFO of the last 512 distinct IDs with recorded send dispositions, including
`input_closed` and `refused_unread_updates`. Replay does not refresh the entry; an
evicted ID can act as a new send, including on a later task. Changed arguments
for a recorded ID fail `REQUEST_CONFLICT`; observation-only `wait` is not
command identity. Replay observes afresh without re-admission, steering or
restoration of consumed notifications. Stop has a separate
binding described below. Check `agent_list` if acceptance is uncertain. New admissions recheck context, abort, admission and
revision before effects; `DELEGATION_OFF` also rejects crossing a disable/re-enable.

Defaults: 16 resident Agents, 16 queued tasks, 4 active tasks per provider
(shared by its models), 512 retained tasks and 67108864 retained/reserved UTF-16
units of result text, reserving 1048576 units per task at admission. Queued tasks
use no execution slot. Among admitted tasks a busy provider does not block
another. A full Owner queue refuses new tasks even on an idle provider;
for `QUEUE_FULL`, wait for room. `OWNER_HISTORY_LIMIT` has no eviction; ask the user to close the Owner
and start fresh after confirmed closure. `RESIDENT_LIMIT` includes `releasable`
when healthy finished resident Agents can be freed; it excludes pending
questions, releases already underway and uncertain cleanup. The reply directs
callers to `agent_kill` (including earlier in the same batch), or to wait/resolve
another Agent's pending question and then kill a finished Agent, rather than
switching new work to `agent_run`. `RESIDENT_LIMIT` blocked **only** by release
already underway can wait up to 10 s, then repeat admission. Release requires
actual termination, finalization and necessary cleanup; a stop request is not
proof. Live admission/Owner gates precede resident capacity; a later kill is
not anticipated. Timeout or uncertain cleanup returns the rejection.

Spawn/run/send/answer take an optional boolean `wait` (default `false`; `true` waits up to 240 s — 4 minutes, inside a typical 5-minute prompt cache TTL — for that single task). `agent_wait` takes an optional integer `timeout_sec` 0–240 (default `240`; `0` checks once) and `mode` (default `all`; `any` needs one selected task to end).
The timer starts after preparation, acceptance and any lifecycle settle. Prefer
long waits to polling. Esc/abort or timeout does not stop accepted work.

| Entry                                         | Bound tasks                                                               | Update scope                                           |
| --------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------ |
| Wait with `agents` (1–16 names, deduplicated) | Addressed tasks at invocation                                             | All tasks of those Agents                              |
| Wait without `agents`                         | Nonterminal tasks; also healthy settled pending questions if initially On | Owner-wide, including killed sources and later updates |
| Read                                          | Addressed task, explicit ordinal or cursor's original task                | All tasks of that Agent                                |
| Spawn/run/send/answer                         | Accepted task or send's bound task                                        | That exact task                                        |

Binding does not drift with reuse or mode changes. Default wait binds at most
one task per Agent, preferring current work. While admission is off and the
tools stay offered, explicit wait/read can still show pending tokens with
`delegation_off`; a task already bound can also ask after that. Unanswered questions repeat independently of completion
notices. To defer a question, explicitly wait for other Agents (also narrows updates).

Reads use `snapshot` and non-waiting commands use `not_waited` (unless aborted), without reporting
a waiting-only Owner fault edge. The guarded-send reply is also immediate,
regardless of `wait`: `aborted` if interrupted, otherwise `update` if its Run
still has queued updates, or `not_waited` if drained. Every wait, even zero, and
waiting command replies (`wait: true`) use this priority: **aborted →
delegation_unavailable → question → task_issue → done → update → nothing_pending → timeout**. `delegation_unavailable` reports a new Owner fault edge:
concurrent pre-edge observers may report it, later waits don't repeat a reported
edge. `question` is a selected answerable question; `task_issue` a settled failure,
stop or reached turn budget. `done` requires a nonempty terminal selection meeting
all/any, not an empty inbox. `update` needs a complete scoped update. With no
bound tasks and no scoped updates, `nothing_pending` returns immediately.
**Still check `also_finished`**: a completion notice does not trigger a wait,
but can accompany that reply. Readiness wins over the latched timer; otherwise
the same waiter keeps its original time budget.

## Unified observation envelope

Spawn/run/send/answer/wait/read return JSON text with `tasks` and `reason` (always,
including `snapshot`/`not_waited`/`done`). Optional fields:

- `action: {type, agent, task, delivery?}`: the command disposition; `type`
  is the tool name, and only `agent_send` has `delivery` (`added_to_brief`, `steered`,
  `input_closed`, or `refused_unread_updates`; the last is a refused send, not an
  accepted delivery). Wait and read have no action.
- `next`: fixed reminder `"Agents never notify you: call agent_wait to collect results and questions before you reply."`, included on `not_waited` and `timeout` replies when a bound task is still unfinished or has an answerable question.
- `delegation_off`: delegation is off; do the work yourself, without new Agents, tasks, steering or answers. Accepted work continues.
- `updates: [{agent, task, label, message, source?}]`, `also_finished`: shown updates and
  completion notices. Both are non-blocking notifications, separate from questions.
  `updates_pending` (scoped) and `also_finished_pending` (Owner-wide) are remaining counts
  after publication, absent at zero, not loss counters.
- `response_limit_reached: true`: material yielded during packing.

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

Replies use only `updates`, `updates_pending` and `reason: "update"` for these
facts, with no duplicate aliases.

Rows retain `{agent, task, status}` and applicable `has_question`, `turn_budget_reached`,
`unavailable`. Statuses: `queued`, `running`, `stopping`, `finishing`,
`needs_input`, `completed`, `failed`, `stopped`. Queued rows reserve
`queued_for: "dependencies" | "provider_capacity"` when applicable. Settled rows
reserve `outcome_reason` when present (distinct from the observation's `reason`
and a tool error's `error.reason`): `turn_limit`, `output_limit`,
`context_change_failed`, `dependency_not_completed`, `unexpected_abort`,
`execution_error`, `finalization_failed`, `input_not_observed`, `delegation_unavailable`
or `other` for unknown reasons. The terminal `outcome_reason: "delegation_unavailable"` marks a queued
task failed before start by a permanent Owner fault. Its `error` diagnostic,
when shown, gives the Owner error code; this confirms neither execution nor
resource release. Finishing is not settled. Optional metadata includes whole `label`,
`stopped_by: "user"` (first accepted explicit Stop, not proof of stop), and
`user_steered: true` (direct user message admitted, not its text or delivery).
Diagnostics are `error`, `host_error` and `unavailable_reason`; live usage,
context and elapsed time belong in UI, not routine replies.

### Result cursors

`agent_read` takes either a positive safe integer `task` (page one of that
Agent's retained task) or the opaque `cursor` returned with that Agent; not both.
This works after reuse or kill in the same Owner. Unknown ordinal: `TASK_NOT_FOUND`.
`INVALID_CURSOR` covers malformed, wrong-Agent/Owner/task-version or invalid
UTF-16 offsets; use the exact Agent/cursor pair or restart with `task`. Omitting
both chooses the addressed task, not necessarily the one you were paging.

`max_chars` is 1–16384 (default 16384), for raw pages only; a page can add one
unit to avoid splitting a surrogate pair. Read prioritizes the whole recorded
`question`; a token may accompany it, and `question_truncated` marks packing cuts.
Empty result text omits `result`. `result_truncated` marks an incomplete live
preview (no cursor). Final `next_cursor` alone means more retained text, advancing
by the units shown, or staying at the same offset if packing displaced the
whole page. EOF has no cursor. `result_uncertain: true` means the final result
may be incomplete even though retained and reported lengths match. Paging can
recover only retained text. `lost_chars` counts text never retained, not
packing loss or a UTF-16 unit held until the next stream delta. Cursors are fixed-width 37-character `r1_` locators: a 128-bit
Owner/generation/Run/result-version key and padded base36 offset, not a grant.

### Budget and local publication

Question, result and update message text share **16384 UTF-16 units**. The complete
`{content:[{type:"text",text:JSON.stringify(reply)}]}` is limited to **65536 UTF-8
bytes** when JSON-encoded (both escaping layers count). Labels (projection cap
120 units), diagnostics, tokens and controls count toward bytes, not text units.
`max_chars` does not raise either limit. All bound control rows, question tokens
and cursors for remaining real terminal text are reserved. Every non-aborted,
non-timed-out wait with scoped updates reserves the first whole update before
question text, even if `reason` is `question` or `done`. A guarded send with
`reason: "update"` does likewise. A full question and a worst-case update need
not both fit: use wait for the report and read for the full question. Further updates fit as a whole FIFO
prefix, never skipping a larger head. Optional attribution/labels precede result
text, then diagnostics and completion notices use remaining space. Diagnostics
are not pageable. The 512-unit cap alone does not set `response_limit_reached`.
Under byte pressure, `error` and `host_error` may be shortened further. If the
capped `unavailable_reason` does not fit, the reply omits it, keeps `unavailable: true`
and sets `response_limit_reached: true`.
List/stop/kill use the same byte cap and preserve controls while optional fields
yield; if required facts cannot fit (`COMMUNICATION_REPLY_TOO_LARGE`), read one
task rather than blindly repeating a command.

Publication constructs final local content from the original update text and
validates original references before an all-or-none commit. This applies to
wait, read and all spawn/run/send/answer replies, not just a guarded send:
only the displayed scoped FIFO prefix is removed. Check `action` for
the command disposition and `updates` independently for the reports shown. Aborted, timed-out or rejected observations consume nothing.
Validation/packing failure rejects only that observer, without retry; reentrant
effects are rejected before mutation. Commit proves neither persistence nor model
receipt, and does not track provider exposure; later tool-result loss does not
requeue anything.

### Finished presentation

Except on abort or timeout, an observation considers truly settled,
unpresented tasks Owner-wide. Showing the original terminal row in `tasks`
or `also_finished` marks it presented once; a same-name running row, update,
UI, list or count never does. The optional `also_finished`
array shows up to eight additional rows in oldest-settled order, excluding bound
originals. Omitted labels do not defer presentation. Results remain readable;
questions can repeat or reopen without resetting the presentation bit.

## Stop, kill and list

Stop requests cooperative stop and returns a task row. Already settled,
exited or budget-stopping work keeps its outcome; observe settlement with wait/read.
The Agent remains reusable when healthy (even if its first task never started).

Reusing the same stop tool-call ID with the same Agent in this Owner
re-reads the original task without another stop, even after Agent reuse or
reassembly of the tools. The same ID with a changed Agent fails
`REQUEST_CONFLICT`. The Owner retains up to 4096 distinct stop IDs that
resolved a task, without eviction. Once full, new IDs fail with
`STOP_REQUEST_LIMIT` without sending a stop; existing bindings still work.
Ask the user to use the host's [Stop action](interface.md#stop-a-task) if available.
Do not substitute `agent_kill` for stop or retry blindly.

Kill stops and permanently releases the Agent, not its history or name; use it
when no further follow-up is planned, including earlier in the same batch before
`agent_spawn` when slots are full. Its single 10 s stop/cleanup bound returns
`agent_status: "released" | "exiting" | "cleanup_uncertain"`; only `released`
confirms release in the kill reply, while tracked cleanup can continue after
`exiting`. Check `agent_list` to see whether the Agent is still resident; wait/read
shows task settlement, not slot release. No forced release or rollback. List
returns resident `agents` in creation order with role, difficulty and addressed
task facts (including `waiting_for` on dependencies), and `released` with up to
the 32 newest-created released names, plus positive `released_omitted` if cut.
None consumes updates or completion notices. Compaction may queue a non-triggering
reminder of outstanding work/communication, without names or consumption.

Parent failures report `{error: {code, ...}}` with bounded context and resolution.
A `reason`, when present, is a snake_case code; `message` says what failed and
`resolution` what to do.
`INVALID_PARAMETERS` names known fields/indexes without echoing unknown names or
user text. Supplied invalid role/difficulty checks (`INVALID_ROLE`,
`INVALID_DIFFICULTY`) come first. Routing errors (`PRESET_MODEL_UNAVAILABLE`,
`PARENT_THINKING_UNAVAILABLE`, `THINKING_INCOMPATIBLE`) require a settings change, not
re-rating. `STALE_OWNER_CONTEXT` can leave acceptance uncertain. For `OWNER_CLOSED`,
tell the user and start fresh only after confirmed closure; for
`OWNER_CLEANUP_UNCERTAIN`, `OWNER_INTERNAL_ERROR` or `OWNER_PARENT_UNAVAILABLE`,
tell the user without retry or force release. These don't diagnose model availability.

## Execution limits

Runs have a soft turn budget and configurable wrap-up grace, not a wall-clock
deadline. A task can already show `turn_budget_reached: true` while it is
still running. Check `status` for the outcome. Turn stops and manual stops are cooperative, can't guarantee
process exit or roll back changes, and cannot make a long-running tool consume
steering. Observation waits, command timeouts and stop/cleanup bounds are
separate. A provider slot frees at execution exit, independently of the
Agent's resident reservation and cleanup.

## Communication tools

Children have no parent tools or nested delegation. Every child has exactly
two communication tools, `tell_parent({message})` and `ask_parent({question})`;
a role does not list them.
Supply one nonblank string of 1–8192 UTF-16 units. Unlike the parent tools,
these use Pi's schema validation first, which can coerce values (for example,
`123` to `"123"`). Hearth rechecks the resulting arguments after hooks.
Closed Run input fails `RUN_INPUT_CLOSED`. Known child input/admission errors use bounded wording
(`INVALID_PARAMETERS`, `INVALID_QUESTION`, `INVALID_UPDATE`, `RUN_INPUT_CLOSED`,
`UPDATE_TOO_LARGE`, `UPDATE_QUEUE_FULL`); other errors are not rewritten.

`tell_parent` queues a decision-relevant update, not routine progress. It wakes
matching observations, not the parent model or parent Bash. Duplicates can be
separate updates. One FIFO includes old/killed sources; only publication frees
quota. Child updates allow 64 per Owner / 16 per Agent across tasks; independent
[runtime feedback](runtime-feedback.md) allows 16 per Owner / one per Agent
(`source: "host"`), 80 total. Quota separation is not priority. `UPDATE_QUEUE_FULL`
checks Owner then Agent, reports scope/limit and evicts nothing: don't loop-retry;
keep the fact in the result, or ask and end if a decision is essential. Update
size checks the retained envelope, not just its body (`UPDATE_TOO_LARGE`: shorten
substantially and retry once, or keep it in the result).

An accepted child report is numbered from #1 within the task, and the child
gets `Task #T, Update #N queued. Continue working.` Host feedback does not
advance that count. A delivered model steer names the same task and gives the
number of child updates accepted there by instruction admission, including
those already published. It does not acknowledge or approve later updates. There is no sequence field on the tool schema.

`ask_parent` records only the first question per task. Later valid asks leave
that question unchanged. In either case the ask receipt tells the child to end
its turn without calling more tools or repeating the question in its final reply.
Neither receipt settles the task. The parent can answer only after the task
reaches a healthy `needs_input` state.
