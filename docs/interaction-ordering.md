# Parent–Agent message ordering

Alehouse orders **local admission** on a task. It does not track which provider
request or parent decision received an update. A task is a specific Run, not
all work under the same Agent name.

## When the report comes first

A fresh `agent_send` that would otherwise join or steer a task is refused if
that exact Run has an update in the queue at admission. This includes optional
host feedback from that Run; updates from another Run, even of the same Agent,
do not block it. The send binds its Run at invocation, so waiting or Agent reuse
cannot redirect it.

The reply has `action: {type: "agent_send", agent, task, delivery: "refused_unread_updates"}`
and `tasks`. Its `reason` is `update`
with the original update text that fits, `not_waited` if another reply already
published the updates, or `aborted` if interrupted before publication. An
aborted reply consumes nothing. A refusal neither admits child input nor
spends child input quota. Its reply can still publish notifications. A
recognized replay of that call ID stays unsent even if the queue has drained.
Review the update before deciding whether to send again; a new send needs a new
call ID and can be refused again if another update is queued.

The guard is not a barrier between model decisions. A read that publishes the
update before a sibling send reaches admission can leave that send unblocked.
If the send should depend on the report, read or wait for it before deciding
what to send, rather than putting the calls in the same batch.

## When the steer comes first

On each task, accepted `tell_parent` calls are numbered locally from #1.
For example, the child's first receipt on task 2 is `Task #2, Update #1 queued. Continue working.`
The task number matches the parent's even when the Agent retains an earlier
conversation. The receipt contains no parent instruction. The update number
is assigned at acceptance, not publication; host feedback does not advance it.

An ordinary model steer that reaches the child names its task and counts all
child updates **accepted on that task before instruction admission**, including
ones already published. For example, a count of 1 means the instruction
predates Update #2 even if Update #2's receipt appears first in the transcript.
The note is not an answer, approval or proof that the parent saw a report. If
the steer is discarded, the report receipt does not deliver it in its place.
There is no Owner-wide sequence or tool-schema sequence field.

## When reports leave the queue

Wait, read and all spawn/run/send/answer replies use the same bounded FIFO and
[local publication rules](tool-contract.md#budget-and-local-publication).
Read `action` for what happened to the instruction, and
`updates` for the reports shown. Even a `steered` action can carry an update.
Check its `agent` and `task`: `agent_read` can publish reports from other
tasks of the same Agent, even when paging an old result.
Each reply publishes the original, whole update messages that fit, in FIFO
order within its scope. Only that displayed prefix is consumed on successful
local publication. `updates_pending` counts what remains in scope. If a report
and a question cannot both fit, use wait for the first whole report and read
for the full question. Neither requires answering the question first. Passive
inspection does not consume anything. This protocol has no second FIFO,
delivery acknowledgement or provider hook. Tool-result loss or restart does
not restore published updates.

Updates do not start a parent turn. User steering, questions and explicit
answers, permission checks, Off and lifecycle rules do not change. See the
[tool contract](tool-contract.md) for reply fields and [limitations](limitations.md)
for what local acceptance and publication do not guarantee.
