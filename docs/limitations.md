# Current limitations and release scope

This page summarizes the operating limits of the four Pi Alehouse packages
(**Hearth**, **Steward**, **Lantern**, **Joinery**). See
[orchestration](orchestration.md) for Owner, Agent and Run behavior, and
[security](security.md) for child, settings and data-handling boundaries.

## Release position

Public release acceptance is **PENDING**. The four `0.1.0-preview.0` packages
are private local tarballs, not npm registry releases. Repository checks
(`npm run check`) and packed-preview gates (`npm run check:products`,
`npm run check:plugin-delegation`) establish only their stated
[validation scope](validation-evidence.md); none implies npm publication, live
provider acceptance, human terminal acceptance or a hosted service.

- **[Pi 1.10.0 plugin delegation](contract-steward.md#plugin-installation-target):**
  requires `npm run check:plugin-delegation -- "$previews"` on the exact
  tarballs. Children load the extensions Pi loads for every session in that
  directory, without Alehouse's own plugins. Extensions passed with `-e` or by
  an SDK host load only in the parent, so a guard loaded that way does not bind
  children. Each child runs its own copy of those extensions in the parent's
  process: Pi reuses one loaded module per directory, and an extension's own
  timers, files and UI calls (a no-op without a UI) happen once per child too.
  The files are those Pi resolves when delegation opens; if one of them cannot
  be read then, every child is refused, and a child whose recorded extension
  changed, is gone or fails to load is refused. Pi lists no
  session's loaded files, so this is not proof that a child runs exactly the
  parent's set: a deployment that must prove a guard binds every child uses
  the explicit host integration. MCP tools stay with the parent, and provider registrations by a
  child's extensions do not change its model route.
- **[Explicit host integration](contract-steward.md#explicit-host-integration):**
  requires trusted host code to bind real children and any selected guards via
  `@pi-alehouse/steward/host`, and to own parent tool registration and
  `shutdown()`. A passing explicit-host fixture does not establish Pi
  delegation or external permission-plugin behavior.
- **Settings scope:** `/alehouse-delegation settings` and `/alehouse-stats footer`
  inspect YAML on demand and never write it. Users can edit `alehouse.yaml`
  directly. Only the Steward plugin offers a [gated save](interface.md#save-startup-defaults)
  in fullscreen Pi 1.10.0, for mode, default preset and changed slots, never
  On/Off. No writer in the explicit host entry or Lantern; no watcher or live
  apply. A leftover `alehouse.yaml.lock` can block another save. A leftover
  `alehouse.yaml.saving` marker in either admitted layer blocks the entire
  settings read, even if the corresponding file is absent. A read can also
  time out without a marker if the files keep changing.
  An interrupted backup may be incomplete, a new file starts with an
  empty marker, and cleanup can fail even after a successful write. Confirm
  no save is active before removing a lock or marker. Check the YAML and
  marker first; do not assume the marker holds a usable backup. Directory
  sync failures can leave durability uncertain even after a successful write.
  Joinery must be able to observe focus reports in Pi's fullscreen input
  dispatch for a save review to work. It cannot detect focus changes the
  terminal does not report to Pi.
- **Session choices:** choices in the [Delegation panel](interface.md#delegation-panel)
  and `/alehouse-delegation` change only the current session, not the file.
  Resume restores only the [default preset name](contract-steward.md#session-preset)
  recorded on the active branch, if still defined. Sessions without a record
  (including older sessions), forks, clones and `/new` start from YAML. Only
  Steward's in-process [session handoff](contract-steward.md#session-handoff)
  carries the full choices to a new session. Alehouse ships no `/clear`; the
  handoff serves a command in your own extension.
  Session choices cannot add a role the Owner did not offer at open, or turn on
  delegation when no Owner opened (no roles, or no role can run here). A mode or Off change alters the
  parent's system prompt or tools. Depending on the provider, Pi appends the
  change to the conversation or rebuilds the prompt; a rebuild does not reuse
  the provider's prompt cache for that turn.

## Lifecycle and stop

In plugin delegation, Hearth seals the parent tool executors and attempts to drain on
`session_shutdown`, which cannot veto exit or `/reload` and does not guarantee
cleanup. Release Agents before leaving. Do not use `/reload` with an open
Owner, even while delegation is Off or after releasing all Agents. In
host integrations using `@pi-alehouse/steward/host`, await confirmed closure
(`{ closed: true }`) before tearing down the parent or its guards.

| If you need to…                    | Do this                                                                            | Do not infer                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Stop waiting for a Run             | Press Esc or let the observation timeout expire.                                   | The Run was stopped or a notification was consumed.                  |
| Stop child work                    | Call `agent_stop` or use Steward's confirmed Stop action, then observe settlement. | Immediate exit, rollback or zero later filesystem/provider activity. |
| Free an Agent slot                 | Call `agent_kill` (or release via host API) and verify `released` status.          | Finishing a task or requesting a kill frees its Agent reservation.   |
| Leave, switch, or reload a session | Release Agents (or confirm Owner `shutdown()`) before exiting/switching.           | Idle, Off, or releasing every Agent closes the Owner.                |

**Stop is cooperative.** The Run gate seals new work and requests SDK
stop. The SDK can still accept queued input after its input hook or continue
prompting after a compaction abort. Hearth re-aborts and quarantines known
crossings, without making SDK or provider admission atomic. Steering can also
race natural completion; do not assume a stopped input was delivered or can
safely be replayed.

- **No wall-clock execution deadline.** A soft turn budget cannot stop a single
  long-running tool or enforce a cost ceiling. Tool/request timeouts,
  observation waits and stop/cleanup bounds are separate. An SDK `abort()`
  exceeding its stop budget (30 seconds by default) leaves stop uncertainty,
  not proof of exit.
- **Owner-local capacity.** The four default execution slots are **per
  provider, per Owner**. Models on the same provider share that cap; separate
  provider IDs sharing an account do not. An execution slot frees after actual
  execution exit, before finalization and cleanup need finish. By default there
  are sixteen resident Agent reservations (including queued Agents and
  uncertain cleanup) and room for sixteen queued Runs.
  [YAML capacity overrides](routing.md#owner-capacity) apply on Owner open, not
  to a live Owner, and are not an account rate limiter.
- **Drain and uncertain cleanup.** Execution drain and finalization can wait
  indefinitely. A cleared source warning in [Stats](interface.md#health-and-stats)
  is a display change, not proof that a result was delivered or read. Uncertain
  cleanup retains reservations and prevents confirmed Owner closure; there is no
  forced release or force-unlock. A `shutdown(timeoutMs)` timeout ends only the
  caller's wait while the shared drain continues.
- **No live `/reload` or multi-process parent sharing.** Resuming the same
  parent session simultaneously in two Pi processes is unsupported, and
  reloading extensions under an open Owner is unsupported.

## Host SDK and runtime scope

The development SDK baseline is `@earendil-works/pi-ai`, `pi-coding-agent` and
`pi-tui` `1.10.0` with `typebox` `1.3.27` on Linux (`node ^22.19.0 || >=24`).
The installed host supplies the runtime; missing required API shapes block the
affected boundary. Steward plugin's model bridge checks the parent registry's
runtime shape rather than relying on an upstream stability guarantee. Portable
Linux checks do not establish native Windows/macOS support.

Pi validates tool calls through JSON Schema and may coerce values. Parent
tools check raw arguments before coercion and recheck at execution;
communication tools use Pi's validation plus post-hook rechecks. Child preset
slots require physical models (`pi-virtual` is rejected); a locally valid
selection does not verify remote availability or account entitlement.

## Retention, history, and accounting

- **Live results are bounded, not durable.** Default Owner limits are 512
  cumulative Runs and 64 Mi UTF-16 result units, including reservations. They
  do not bound heap/RSS, prompt data or resident SDK memory. There is no
  automatic eviction; close the Owner and open a fresh session when cumulative
  Run history reaches its limit. Keep result cursors or read by `task` ordinal
  while the Owner remains open; there is no restart hydration.
- **Acceptance is not delivery.** Updates are bounded (64 child updates per
  Owner / 16 per Agent, plus 16 Owner / 1 Agent for optional host feedback),
  without eviction. Wait, read and spawn/run/send/answer replies consume only
  the FIFO prefix they display on successful local publication, not on SDK
  persistence or model receipt. Updates and completion notices are not restored
  on SDK loss or restart. See the [tool contract](tool-contract.md).
- **The send guard knows only what is still queued.** It refuses a fresh
  ordinary model send only for queued updates on its exact target Run. An empty
  queue does not prove the model has seen earlier reports. See
  [message ordering](interaction-ordering.md).
- **Request replay depends on provider call IDs.** Within the replay window,
  reusing an ID with identical arguments replays the earlier acceptance or send
  disposition, including an update refusal; changed arguments fail with
  `REQUEST_CONFLICT`. Evicted IDs from the 512-entry send window can act as new
  requests.
- **Cost is an observation, not a bill.** The SDK does not expose all
  failed, stopped or retried work, or the physical model behind compaction.
  An observed `cost.total` may be a provider price or a catalogue estimate.
  Missing token counts alone do not invalidate an independently reported price.
  A producer with an incomplete estimate should mark `cost` in `alehousePartial`;
  an unmarked zero reports zero, not proof that a provider charged nothing.
  Child usage reaches Pi's parent totals as `kind: "subagent"` usage entries
  recorded at each tool result and turn end, and again when the binding
  closes the Owner. A refusal returns unstored rows to the Owner as
  `unreported_usage`. If both the append and the journal check fail, Hearth
  cannot safely retry the disputed amount. The next drain warns of incomplete
  usage for that model, but the parent may undercount. Repeated failures can repeat a
  zero-amount warning, not the disputed charge. Usage still undelivered
  when the session closes is lost with it.

## Shared working directory and validation scope

All Agents share the parent's `cwd`, including uncommitted changes, build
outputs and Git state. Alehouse does not lock files between concurrent tasks:
the parent assigns non-overlapping writes in each prompt. A child's report of
a check is not proof that it ran or passed.

## UI scope

Use the [interface guide](interface.md) for controls and layout. Floating
Joinery panels and mouse interaction require fullscreen mode and host/terminal
support; regular mode uses text summaries or docked views. A small or unknown
viewport may withhold controls. Display markers, clipped previews and health
tints are not lifecycle, permission, delivery or billing proof, and transcript
rendering does not redact secrets. Scripted TUI tests do not establish physical
terminal or multiplexer acceptance.

In a custom fullscreen layout, Joinery relies on Pi 1.10.0's private
`compositeScrollToEndIndicator` hook to track the last painted size. If another
extension replaces that hook, the first key after a resize, forced redraw or
layout root change can go to the wrong view, even at the same terminal size.
Don't rely on a single repaint. Wait until the intended target is visible and
refocus it if needed before typing.

The Delegation save review refuses confirmation when Kitty or iTerm2 inline
images are anywhere on Pi's composed screen, even outside the review frame.
Scroll the images out of view, then press `G` or `W` to review again.

Panels step aside only for a dialog in the editor's place, which Joinery
recognizes by the keyboard leaving a component with `getText` and `setText`:
a custom editor without them makes panels step aside as if it were a dialog.
Pi gives an inline dialog the keyboard before painting it. During that gap,
clicks on the old panel do nothing. Joinery drops keys meant for the still
unseen dialog only if the host records a painted frame with a panel covering it.
See [dialog priority](interface.md#approval-dialog-yield).

If manual `/compact` calls overlap, Pi 1.10.0 can omit an end notification or
report idle while another request is still running. Idle or cancellation can
clear the display before Pi delivers the end notification. A second hook
before that notification still counts as overlap, even if either signal was
aborted. Once Lantern observes overlapping hooks or a compaction hook that
spans `/reload`, it stops learning from native summaries for that session.
Reloading keeps Pi's session manager and can deliver old results to the new
observer. A new session starts fresh. Existing estimates and
[matching extension results](../packages/lantern/README.md#announce-compaction-progress)
remain usable.

The percentage compares elapsed time with an estimate of the total duration,
not tokens processed. Lantern skips a timing sample if it cannot identify the
native model or thinking level. A delayed thinking level notification can
leave an unreliable estimate visible until completion, but Lantern checks the
journal before using the sample. It checks the active branch for the saved
checkpoint. A concurrent tree navigation can hide a selection change on a
sibling branch, so Lantern may also check the journal for selection changes.
Returning to a bookmark with `/tree` does not itself change models. But if
another request could have started there and still be waiting in an earlier
hook, Lantern cannot rule out a model change since that request started.
This includes bookmarks created after a failed manual compaction: another
failure handler can start work before Pi finishes clearing the old request.
Lantern may skip a valid sample rather than credit the wrong model.

Pi 1.10.0 reports compaction success and failure without a request ID or
hook signal. If Lantern misses the start of an overlapping request, it can
match the notification to the wrong request and record a duration for the
wrong model. Pi can fail before `session_before_compact` (`Already compacted`
or `Nothing to compact`), or an earlier extension can cancel the request.
During `/reload`, an earlier `session_start` handler can start a compaction
before Lantern is listening.

An extension can also replace a model's provider registration before Lantern
sees the request without recording a model change. These gaps can skew
estimates. An incorrect estimate does not affect model selection, the saved
summary or Cost attribution.

Lantern measures the time it observes, not just the model request. Native
compaction timings can include retry delays that Pi does not identify and
time spent in later `session_before_compact` handlers that leave the summary
to Pi without [announcing progress](../packages/lantern/README.md#announce-compaction-progress).
Pi saves the checkpoint before calling `session_compact` handlers. Lantern
stops its clock when its own handler runs, so time spent in earlier handlers
can also lengthen the sample and future estimates.
