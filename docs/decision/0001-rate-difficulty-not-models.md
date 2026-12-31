# Decision 0001: rate difficulty, not models

The parent model rates a task's reasoning from 1 to 5. The user's preset turns the rating
into a model and effort. No tool argument and no guidance we ship names a model.

## Context

Two different questions are easy to mix up: how hard is this task, and which model should
do it? The parent has just read the task, so it can answer the first. It can't be expected
to know which models the user has, what they cost or which one came out last week.

## Decision

- `agent_spawn` takes a `role` and a `reasoning_difficulty`. It has no model or effort field.
- The user maps each slot to one physical model. There is no fallback, and a route error
  says to fix the settings, not to change the rating.
- The route is fixed at admission and stays with the Agent.

The test for a change here: **could the user replace every model tonight without changing
how the parent delegates tomorrow?**

## Retrospective trade-offs

Written after the design settled, not a record of a debate at the time.

- **Let the parent name a model:** ties prompts to a list that keeps changing and takes
  the choice of cost away from the user.
- **Route only by kind of task:** a review can be trivial and a rename can hide a race. A
  role can have its own preset, but difficulty still picks the slot.
- **Fall back when a model is missing:** the user would get a different model than the one
  they chose, without noticing.

## Consequences

- The user has to fill in five slots before delegating.
- A poor rating picks a poor slot, so the [scale](../user/delegate.md#difficulty) has to
  stay clear.
- We call this **delegation**, not orchestration. There's no workflow to define. The parent
  decides what to hand off and how to check it.
