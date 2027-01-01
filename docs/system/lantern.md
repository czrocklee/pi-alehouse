# Lantern contract

[Who owns what](README.md) · [Lantern package guide](../../packages/lantern/README.md)

## Ownership and observations

- Lantern owns the read-only Stats, Context and Cost views and the optional footer renderer.
  None of `/alehouse-stats`, `/alehouse-context` or `/alehouse-cost` may require a footer,
  Steward or a live Agent.
- Stats and its health status describe observed foreground activity, timings and errors in the
  current session window, without historical timing backfill. A warning clearing is not proof
  of delivery or receipt; overlapping intervals are not wall time. Treat missing data as unknown.
- By default Lantern observes only the main session. A producer may
  [attach a source](../../packages/lantern/README.md#attach-a-source); an absent sink must not
  affect work. No raw provider diagnostics, prompts, result bodies, stream content or
  credentials cross it.
- Context estimates main-session occupancy. Cost reads Pi-accounted entries for the whole
  session, not just the active branch. Do not add overlapping source observations to that total
  or present either view as a bill. Unreported child usage is not zero: Cost and the footer
  follow the [observed figure rules](overview.md#observed-figures). Task-specific diagnostics
  belong to Steward's Agent Detail.
- Lantern must not create an Owner, register model tools, take lifecycle or permission decisions,
  consume Run communications, write journals or settings, call models, poll accounts or send telemetry.

## Compaction progress

Lantern observes the session's compaction hooks. An extension that summarizes on another model
may [announce its dispatch](../../packages/lantern/README.md#announce-compaction-progress) on
Pi's in-process bus. That extension owns the requests, retries and fallback. Lantern freezes
Context once per compaction and may change the displayed model and clock. It never selects a
model, writes a checkpoint or changes Cost attribution.

A start is not proof of success. Lantern learns a timing only from a saved
checkpoint with positive reported output that it can tie to what it timed, and an
extension's only under its matching attempt ID. Anything ambiguous is skipped,
including native summaries for the rest of a session after overlapping or
reload-spanning compactions. Idle can clear a stranded display but cannot
establish success.

## Entries and host effects

- Monitoring must not require replacing the host footer or terminal title. If another
  extension takes the footer slot, Lantern must not reclaim it or retire the monitoring
  panels.
- Footer pins and Cost never request the keyboard. Lantern decides when a Stats or Context
  command requests focus, immediately or when space becomes available. Lantern must not
  save an editor or choose a return target. Typing first cancels a delayed request. So does an
  SDK prompt or foreground approval, which also cancels any held gesture, even between paints.
  The pin stays. After an interruption, Stats and Context wait for a new command.
- Apply [footer settings](../reference/footer.md), `ui.borderLabels` and
  [usage colors](../reference/settings/README.md#usage-colors) only at interactive session
  start. Lantern does not write settings, receive a save handoff, watch YAML or apply edits live.
- Another extension's figures, such as an account quota, reach the footer only as published Pi
  statuses; Lantern starts no observer for them.
