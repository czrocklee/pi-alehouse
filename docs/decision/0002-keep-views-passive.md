# Decision 0002: keep views passive

Panels show what Alehouse and Pi already record. No model does work so that a panel has
something to show, and looking never changes the work.

## Context

It's tempting to fill a panel by asking models for checklists, progress messages or
percentages. That costs tokens, changes how they work and produces claims nobody measured.

## Decision

- Views read from the component that knows the fact. They don't call a model or a tool.
- Opening one never answers a question or consumes an update or completion notice.
- A view shows only what the evidence supports: a count, a mark for an estimate, a `?` for
  an unknown. An Agent's claim stays a claim.
- A problem is explained where it happens, such as beside a queued task, not in a new panel.

The test: **if we removed this view, would the models still have the same work to do and the
same messages to read?**

## Retrospective trade-offs

Written after the design settled, not a record of a debate at the time.

- **Ask Agents to report progress:** a token cost for every user, whether or not they look.
- **Show percent complete for an Agent's task:** the work is open-ended, so nobody knows how
  much is left. Compaction is different: Lantern compares its elapsed time with earlier ones
  and marks the result `≈`.
- **Infer links between tasks:** a reused Agent means a shared conversation, not a shared
  goal. Only declared dependencies are shown.

## Consequences

Some things users might want, such as overall progress or who changed which line in a shared
directory, aren't shown because nothing can establish them.
