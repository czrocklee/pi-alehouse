# Hearth contract

[Product contracts](contracts.md) · [Library and embedding surface](../packages/hearth/README.md)

Hearth is the Pi subagent runtime: it owns the lifecycle of one parent
session's Agents and Runs, from admission through confirmed release. It has two
entries. The package root (`@pi-alehouse/hearth`) binds that lifecycle to Pi;
the SDK-free core (`@pi-alehouse/hearth/core`) is the Owner itself, usable by
any trusted host without Pi.

## Owns, inputs and outputs

- **Owner lifecycle (core).** The Owner is the sole authority for admission,
  queueing, execution slots, cooperative stop, release and confirmed
  shutdown. The host opens it with an acquired lease and a factory for
  execution ports, and may supply capacity and history adapters.
  The host supplies actual lease exclusivity and execution facts; Hearth
  coordinates their use, not the host's permission policy.
- **Communication and accounting (core).** Hearth owns live questions,
  updates, completion notices, bounded result retention and paging, and Run
  usage settlement. It supplies detached projections and settled usage to the
  host, not a session dashboard or bill. If an attempted Run reports no usage,
  the roll-up is incomplete; the Owner must not infer a free Run or invent an
  answering model.
- **Pi runtime (root).** Hearth adapts Pi child sessions to the Owner, builds
  the [parent tools](tool-contract.md) and the `tell_parent` and
  `ask_parent` communication tools, verifies each assembled child, and keeps one Owner per
  parent session ID in a Pi JavaScript runtime. `openPluginSession` serves
  plain children that load the parent's installed extensions;
  `openHearthSession` serves a trusted host that binds its own children with
  `{ sdk }` or `{ openChild }`. `bindAgentTools`
  publishes a session's parent tools as one group and manages that Owner
  across Pi's session lifecycle (including post-compaction reminders when
  communication is still owed). An open session also exposes the Owner's
  read-only `reader`, a user `stopRun` and `steerRun`, and optional
  display-only observers. `onRunAdmitted` notifies the UI in a microtask after
  each new or resumed Run is admitted, including queued work. Steering, stopping
  and refused requests do not notify. Shutdown suppresses pending callbacks;
  observer failures cannot undo admission. A child observer (`observeChild`)
  receives the task ordinal when the child takes a Run and the execution kind
  when it settles. After handoff, Hearth releases the observer once and only
  after confirmed disposal. A failed open also releases the observer once,
  even if provisional cleanup is uncertain. This is not an Agent release.
- **[Routing and live policy](../packages/hearth/README.md#routing-and-live-policy).**
  The caller supplies roles (ID, description, literal instructions, exact tool
  list). An optional `HearthRouter` can filter roles, contribute validated
  `agent_spawn` fields and choose each new Agent's physical model and thinking
  level. Without a router, Hearth uses the parent's current model and thinking
  level. Hearth checks both again after Pi prepares each conversational request.
  A mismatch blocks the request and prevents reuse of that child session.
  An optional `HearthPolicy` controls admission, tool visibility and work
  guidance. Disabling admission does not stop accepted work, and guidance
  grants no authority. Hearth never reads `alehouse.yaml` or chooses a preset.

## Allowed interactions

- Trusted hosts use `@pi-alehouse/hearth/core` for explicit lifecycle controls
  and give observers only `owner.reader`. `listAgents()` shows the latest Run
  per Agent. `listRuns()` returns one detached `RunSummary` per admission to
  this Owner, oldest first, including queued work, answers and Runs of released
  Agents. Summaries identify the Run and task, show status, finalization,
  elapsed time and observed cost for that Run alone (absent if unknown), and
  distinguish a recorded question (`question`) from one currently eligible
  for `pendingQuestion` (`answerable`). No answer token, prompt, transcript
  or result body belongs in the list. Use `view(run_id)` and `getResult(run_id)`
  on the same reader for details. This is inspection of work, not session
  monitoring or durable history. Reads must not consume updates or completion
  notices, reserve or answer questions, or control work.
- Only Hearth's parent tools bind the model publisher; `/core` does not export
  it. The parent tools validate their live context; successful local publication consumes only notices shown in the
  result. Publication is not proof of SDK persistence or model receipt.
- The execution port must report actual input entry and keep its Run promise
  pending until execution exits. Joined messages count as delivered only at
  that entry; exit without entry discards them. A port that reports its
  session unavailable cannot run again, regardless of its diagnostic text.
  `SESSION_UNAVAILABLE` also closes input to that session immediately: a fresh
  `send` fails with `AGENT_UNAVAILABLE`, and `steer` with `RUN_INPUT_CLOSED`.
  Other quarantines prevent reuse and fresh sends but do not by themselves
  prevent steering or soft-budget reminders on an otherwise open Run.
  Only confirmed cleanup permits Agent release; only confirmed drain and lease
  release close the Owner. A stop request or an expired wait must not be
  treated as exit, release or rollback. A child initialization failure is
  recognised by its stable `CHILD_INITIALIZATION_FAILED` code, so an error from
  another installed Hearth copy still blocks reuse.
- **Parent claims.** A configured open rejects with `OWNER_LOCKED` while
  another Owner for the same parent session ID is opening, active or draining
  in the same runtime. `openHearthSession` (and `reserveParentForHost`) first
  reserve the parent for the explicit host for the rest of that runtime, so
  plugin delegation refuses with `HOST_RESERVED` even if the host's own open
  fails. Plugin delegation that finds a previous plugin Owner still draining (for
  example after `/reload`) waits for its release and then opens.
- **Plugin role offer.** Only `openPluginSession` returns `toolIssues`, and
  only when tools exclude roles the router accepted. On `open` or `no_routes`,
  report every blocking tool in role and tool declaration order. A
  `PluginToolIssue` contains only `role`, `tool` and `reason` (`not_registered`,
  `inactive` or `parent_only` for an active tool a plain child cannot use).
  Use the same parent tool sample as the offer. These detached diagnostics
  neither grant permission nor replace the checks when a child opens.
- **Tool group.** Opening a session returns tool definitions, not a Pi
  registration. Hosts that publish the definitions directly do not get the
  group checks, live presentation updates, usage delivery, compaction reminder
  or session lifecycle hooks below. They own publication and shutdown.
  `bindAgentTools` registers the parent tools in Pi's
  `resources_discover`, after every `session_start` handler, and executes them
  only while the whole group is registered by it and active. Its opener
  returns a handle created by the same Hearth runtime. Use a spread of that
  handle to add a shutdown wrapper while preserving the internal binding. Deactivating some
  members withdraws the rest and refuses calls without closing the Owner;
  re-enabling the whole set restores them. A member replaced by another
  extension closes the Owner.
- **Child usage.** `bindAgentTools` uses Pi's `appendUsage` to record one `kind: "subagent"`
  entry per settled [ledger row](architecture.md#accounting) on the parent session.
  Rows cover responses, standalone usage, child compactions and tool results
  (`unknown/tools` for the unattributed part). An attempted Run without usage
  marks the ledger incomplete. If there are no rows to carry the warning,
  Hearth sends one unattributed marker, not a charge.
  Rows drain at each tool result and turn end, and again when the binding
  closes the Owner, including at session shutdown, to count Runs stopped by
  that close. Usage entries never reach the model. If Pi refuses mid-delivery,
  the Owner retries only known unstored rows at the next drain. If both the
  append and the journal check throw, that row's amount is not retried. The
  next drain flags the affected components on that model's row, with zero
  amounts if there is no new usage for it. Missing measurements still mark
  the whole ledger. Undelivered usage is lost when the session closes.
- **Compaction.** When Pi compacts the parent session while communication is still owed,
  `bindAgentTools` queues one fixed, non-triggering
  `pi-alehouse:hearth:compaction-reminder:v1` reminder without consuming any
  updates or completion notices. A failed check or queue attempt is not an
  Owner fault.
- **Leaving a session.** With no running, queued or finalizing work and no
  child session whose closing is unconfirmed, session switch or fork has no
  side effect here; `session_shutdown` closes the Owner. With running, queued
  or finalizing work, Hearth asks the user before stopping it. A declined or unanswerable prompt,
  or work that has not settled within 10 seconds of the stop, cancels the
  switch or fork. If the work stops but child cleanup is still unconfirmed,
  Hearth cancels the replacement without a second prompt. Retry the same session
  action to decide whether to leave anyway while cleanup is still unconfirmed;
  declining or being unable to answer cancels it. A confirmed stop keeps the
  Owner open: another handler may still cancel the replacement, and `session_shutdown`
  closes the Owner only when Pi replaces the session. Pi does not let
  `session_shutdown` veto `/reload` or exit.

## Must not

- Do not create an Owner or register tools on import, read user settings,
  choose a preset, define roles, render supervision UI or grant permissions in
  Hearth. The core must not import Pi, TypeBox or any adapter.
- Do not let an adapter or a view independently advance or release Owner state.
  Do not reconstruct live state, permissions or undelivered notices from
  history, or treat retained data and replay as durable.
- Plain children load the extensions Pi loads for every session in the
  parent's directory, except those of the opener's `parentOnlyPackages`
  (Steward lists Alehouse's own plugins), and never copy credentials. The
  files are found once per Owner, when it opens; a child whose recorded file
  changed, is gone or fails to load is refused, never opened without it.
  Extensions passed with `-e` or by an SDK host stay with the parent, so a
  guard loaded that way does not bind children. A child gets a role tool from
  Pi only where the parent has Pi's own tool, never in place of an extension's.
  Provider registrations by a child's extensions never change its model route.
- Do not give a child observer the session, or let one prompt, steer, stop or
  dispose a child. Observation is display only and never blocks a child.

## Delivery and review

Hearth is a non-autoloading ESM package, not a Pi plugin: its manifest lists no
extensions. The root entry needs the host's Pi (`@earendil-works/pi-ai` and
`@earendil-works/pi-coding-agent` 1.10.0) and `typebox`, declared as optional
peers so a core-only consumer installs none of them. It ships one shared
protocol helper (`src/shared/usage-attribution`) and no npm dependencies.
[Steward](contract-steward.md) supplies the roles, router and plugin entry for
Pi.

Review read and publication changes against the
[detached read](../test/hearth/unit/hearth-read.test.mjs) and
[publisher binding](../test/steward/unit/model-communication-binding.test.mjs)
fixtures, cleanup against [shutdown](../test/hearth/unit/hearth-shutdown.test.mjs),
and Pi binding against the
[tool group binding tests](../test/steward/sdk/steward-tool-binding.test.mjs).
The [packaging test](../test/hearth/packaging/hearth-package.test.mjs) and
[product gate](validation-evidence.md#npm-products) compile and run the same
`/core` consumer without Pi, using a tarball rebuilt from source and the
verified candidate archive respectively. Neither check establishes
permission-guard behavior, host acceptance or release readiness.
