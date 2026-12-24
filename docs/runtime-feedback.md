# Runtime feedback

A host embedding [`@pi-alehouse/hearth/core`](../packages/hearth/README.md#embed-an-owner-without-pi)
can report a fact about a Run through the `RunCallbacks` passed to
`AgentSessionPort.run`. The Pi child opener does not expose this callback to
extensions. Neither Steward plugin delegation nor its explicit host entry
emits host feedback.

## Host feedback channel (`source: "host"`)

Use `callbacks.hostFeedback?.(message)` for a nonblank string of at most 8192
UTF-16 units. Blank or non-string messages throw `INVALID_HOST_FEEDBACK`;
oversize messages throw `UPDATE_TOO_LARGE`. Text validation precedes quota and
input-gate checks. Keep raw paths, secrets, prompts and provider payloads out of
the message. Accepted feedback carries a `source: "host"` tag that a child's
`tell_parent` cannot set.

The entry uses the [same FIFO and publication rules](tool-contract.md#communication-tools)
as child updates, with a separate admission quota (**16 per Owner, 1 pending per
Agent**) so host feedback never consumes child update slots (64 per Owner / 16
per Agent, 80 total). Quota separation is not delivery priority. When the host
feedback quota is full or the Run input gate is closed, Hearth drops the
optional feedback attempt silently without evicting queued updates, advancing
the child's `Update #N` counter or throwing into the caller.

`owner.reader.pendingUpdates(run_id)` inspects the queue without freeing quota.
The core has no public operation to consume it. Where the parent tools are
bound, pending host feedback triggers the same
[send guard](interaction-ordering.md#when-the-report-comes-first) as a child
update. It does not instruct the child, start a parent turn, stop work, change
settings or release resources.

## Failures and fixed spec

Read concrete task errors and availability facts in the
[tool contract](tool-contract.md). Feedback is not a permission grant, retry
detector or availability diagnosis. A failed task is not evidence about model
ability or availability. A different model, role or binding requires a fresh
Agent; `agent_run.max_turns` only changes the new task's soft budget. Neither
failure nor feedback changes question, permission or cleanup gates. See
[security](security.md) and [limitations](limitations.md).
