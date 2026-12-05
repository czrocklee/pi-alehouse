# Runtime feedback

Runtime feedback is an optional host-originated signal to the parent
(`RunCallbacks.hostFeedback` in [`@pi-alehouse/hearth`](contract-hearth.md)),
not a permission grant, retry detector, availability diagnosis or instruction to
the child. It does not stop work, change settings, release resources or start a
parent model turn.

## Host feedback channel (`source: "host"`)

When a custom execution adapter or host permission integration invokes
`callbacks.hostFeedback(message)` on an active Run, Hearth queues the message in
the Owner's shared update FIFO with a structural `source: "host"` tag.
Child-authored `tell_parent` calls cannot set or spoof `source: "host"`, and
Steward plugin delegation emits no host feedback.

The entry uses the [same FIFO and publication rules](tool-contract.md#communication-tools)
as child updates, with a separate admission quota (**16 per Owner, 1 pending per
Agent**) so host feedback never consumes child update slots (64 per Owner / 16
per Agent, 80 total). Quota separation is not delivery priority. When the host
feedback quota is full or the Run input gate is closed, Hearth drops the
optional feedback attempt silently without evicting queued updates, advancing
the child's `Update #N` counter or throwing into the caller.

Host feedback on the target Run still triggers the ordinary
[pending-update send guard](interaction-ordering.md#when-the-report-comes-first),
so a fresh `agent_send` to that Run returns `delivery: "refused_unread_updates"` until the queued
update is published. Keep host feedback messages free of raw paths, secrets,
prompts or provider payloads.

## Failures and fixed spec

Read concrete task errors and availability facts in the
[tool contract](tool-contract.md). A failed task is not evidence about model
ability or availability. A different model, role or binding requires a fresh
Agent; `agent_run.max_turns` only changes the new task's soft budget. Neither
failure nor feedback changes question, permission or cleanup gates. See
[security](security.md) and [limitations](limitations.md).
