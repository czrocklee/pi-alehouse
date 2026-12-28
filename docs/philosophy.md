# Alehouse product philosophy

A user should be able to ask “What did the Agent actually say?” without
asking the Agent to do the work again. Make delegated work easy to inspect
while leaving the parent model free to change its approach.

These principles guide design decisions. The [product contracts](contracts.md)
define what each product may do.

## Leave the workflow open

The user sets the goal. The parent model decides what to delegate, when
another task would help and how to check the results. A useful investigation
might end after one answer or lead to five more questions. Neither path needs
a plan registered with Alehouse first.

Show relationships the parent actually declared, such as a task waiting for
another task's result. Reusing an Agent tells us that two tasks share a
conversation. It doesn't tell us that they serve the same goal.

## No token tax for the interface

Start with the facts Alehouse already needs to run the work. Don't ask a
model to maintain a checklist, send progress messages or call a tool just to
keep a panel up to date. If a useful fact is missing, first ask whether the
component that knows it can expose it through a read-only interface.

A good test: **if we removed this view, would the models still have the
same work to do and the same messages to read?** Opening it must also leave
questions, updates and completion notices for their intended recipients.

## Show what the evidence supports

“Three tasks finished” is a count. “75% done” assumes we know how much work
remains. An Agent's report that tests passed is a claim the parent can
check. A diff in a shared working directory shows what changed, but it
doesn't establish which Agent made each edit.

Let users inspect the retained result and see what's missing. Distinguish a
short preview from a result that was cut off, and unknown cost from zero.
Leave the assessment of the work to the parent model and the user.

## Explain problems where they happen

Someone looking at a queued task needs to know whether it's waiting for a
dependency or for room on the provider. Put that reason beside the task.
When a user can't turn delegation off, explain what still needs attention
at the switch. Offer the next safe step without silently retrying, stopping
or releasing work.

Keep the normal case quiet. Before adding another panel, ask what decision
the user could make there that they can't make where the problem appeared.
See [panel style](panel-style.md) for how to present these choices in Pi.
