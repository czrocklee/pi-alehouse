# Lantern contract

[Product contracts](contracts.md) · [Preview and installation](products.md#lantern-preview)

## Ownership and observations

- Lantern owns the read-only Stats, Context and Cost views and the optional footer renderer.
  Register `/alehouse-stats`, `/alehouse-context` and `/alehouse-cost` without bare aliases.
  Do not register `/alehouse` or take over a host command. None of the direct commands
  may require a footer, Steward or a live Agent.
- Stats and its health status describe observed foreground activity, timings and errors in the
  current session window, without historical timing backfill. A warning clearing is not proof
  of delivery or receipt; overlapping intervals are not wall time. Treat missing data as unknown.
- Start with the main session only. A compatible in-process producer may emit
  [`pi-alehouse:lantern:stats-source-attach:v1`](../packages/lantern/README.md#attach-a-source) with the receiving
  session ID and an opaque stream ID. Only a matching observer may synchronously return the
  sink for activity boundaries, model and tool metrics, and bounded, producer-authored error
  summaries. Do not send raw provider diagnostics, prompts, result bodies, stream content or
  credentials. An absent sink must not affect work.
  Disconnecting keeps observations in the current window only.
- Context estimates main-session occupancy. Cost reads Pi-accounted entries for the whole
  session, not just the active branch. Do not add overlapping source observations to that total or
  present either view as a bill. For the same Run, [Steward's Agent Detail Info](interface.md#agent-detail-and-transcript)
  owns task-specific diagnostics and observed usage, independently of Lantern. Child usage
  [settlement](architecture.md#accounting) belongs to execution; child usage reaches Pi's
  totals as `kind: "subagent"` usage entries the execution binding records, and Lantern's
  Cost rows group them by model. Unreported child usage is not zero. Cost and
  the footer follow the same [observed figure rules](architecture.md#observed-figures)
  as Agent Detail, without depending on Steward.
- Lantern must not create an Owner, register model tools, take lifecycle or permission decisions,
  consume Run communications, write journals or settings, call models, poll accounts or send telemetry.

## Compaction progress

Lantern observes the session's compaction hooks. An extension that summarizes
on another model may [announce its dispatch](../packages/lantern/README.md#announce-compaction-progress)
on Pi's in-process bus. That extension owns the requests, retries and fallback.
Lantern freezes Context once per compaction and may change the displayed model
and clock. It never selects a model, writes a checkpoint or changes Cost attribution.

A start is not proof of success. Lantern requires exactly one checkpoint
below the observed leaf on the active branch, checks that it was written
during this observation and requires positive reported output. An extension
result must also match the active announcement's attempt ID. Missing, replaced
or unmarked extension results cannot train either model. Idle can clear a
stranded display but cannot establish success.

For native summaries, Lantern checks for model changes between Pi's preparation
and Lantern's first observation. For a reasoning model, it also checks for
thinking level changes from the start of the native clock (or its restart at
fallback) until Pi saves the checkpoint. Restoring the level after the save
does not invalidate the sample. A model without reasoning always uses `off`.
Lantern skips the sample if it cannot verify either interval or if another
branch also recorded a native checkpoint while the clock was running.

Pi's native results carry no hook signal. After observing
[overlapping compaction hooks](limitations.md#ui-scope) or a hook that spans
`/reload`, Lantern stops sampling native summaries for that Pi session.
Reloading the same session does not clear this restriction.

## Entries and host effects

- Load the verified prebuilt Lantern plugin in Pi. The host supplies Pi AI, the coding
  agent SDK and TUI; Lantern depends on matching Joinery and pinned `yaml@2.9.1`, not Hearth or
  Steward.
- Use fullscreen views where supported and local text summaries in regular mode. The views may
  publish a health status and use their own widgets, but monitoring must not require replacing
  the host footer or terminal title. If another extension takes the footer slot, Lantern must
  not reclaim it or retire the monitoring panels.
- Footer pins and Cost never request the keyboard. Lantern decides when a Stats or Context
  command requests focus, immediately or when space becomes available. Use the same
  [Joinery handle](contract-joinery.md#content-and-host-effects) for both; Lantern must not
  save an editor or choose a return target. When an SDK prompt or foreground approval opens,
  Stats cancels its delayed request and any held gesture, even between paints. The pin stays.
- Apply [footer settings](joinery-footer.md) only at interactive session start. Accept `ui.footer`
  only from user `alehouse.yaml`; do not read an untrusted workspace or allow even a trusted one to
  set it. Absent the key or with `ui.footer: false`, Lantern leaves the host footer alone; invalid
  or unreadable footer input warns without mounting a default. Lantern also applies
  `ui.borderLabels` to Joinery's shared panel appearance at startup,
  allowing a trusted workspace override; an invalid value warns and leaves the current one.
  The same snapshot supplies user-only [usage colors](design/settings/README.md#usage-colors)
  for the footer and panels, not global appearance. Invalid or workspace groups warn
  and fall back independently without preventing a valid footer from mounting.
  Lantern does not write settings, receive a save handoff, watch YAML or apply edits live.
- `/alehouse-stats footer` reads `alehouse.yaml` on demand (respecting Pi project trust) and prints a
  read-only report of `ui.footer`, `ui.borderLabels` and both usage color groups,
  including validation diagnostics and the user YAML path to edit. Inspection does not
  replace the startup snapshot. Another extension's figures, such as an account quota,
  reach the row only as published Pi statuses; Lantern starts no observer for them.

## Review and verification

Review the [plugin entry](../packages/lantern/index.ts) and [source handshake](../src/shared/stats-protocol.d.mts).
See the [packaging test](../test/lantern/packaging/lantern-package.test.mjs),
[installed plugin SDK scenarios](../scripts/checks/lantern-consumer.mjs),
[main/source Stats tests](../test/lantern/unit/lantern-stats.test.mjs),
[footer and monitor host tests](../test/lantern/sdk/lantern-monitor-host.test.mjs),
[compaction hook order and checkpoint attribution](../test/lantern/sdk/compaction-progress.test.mjs),
[usage handoff tests](../test/hearth/sdk/usage-accounting.test.mjs), and
[footer settings inspection tests](../test/lantern/unit/lantern-footer-inspect.test.mjs). These do not establish
live-provider, physical-terminal or public release acceptance.
