# Hearth contract

[Who owns what](README.md) · [Hearth library guide](../../packages/hearth/README.md)

Hearth is the Pi subagent runtime: it owns the lifecycle of one parent
session's Agents and Runs, from admission through confirmed release. It has two
entries. The package root (`@pi-alehouse/hearth`) binds that lifecycle to Pi;
the SDK-free core (`@pi-alehouse/hearth/core`) is the Owner itself, usable by
any trusted host without Pi.

## Owns, inputs and outputs

- **Owner lifecycle (core).** The Owner is the sole authority for admission,
  queueing, execution slots, cooperative stop, release and confirmed
  shutdown. Admission reserves capacity and result budget together. The queue is
  FIFO, but the earliest dependency-ready Run with a free slot starts, so a
  blocked one need not hold up the rest. A slot frees when execution exits; the
  Agent's reservation stays through finalization and confirmed cleanup, and
  uncertain cleanup quarantines it. The host supplies actual lease exclusivity
  and execution facts; Hearth coordinates their use, not the host's permission
  policy.
- **State (core).** Agents, child sessions, Runs, results, request identities,
  updates and questions are bounded Owner memory, with no automatic eviction,
  durable outbox, child journal or restart hydration. Result limits cover
  retained and reserved text, not total heap.
- **Communication and accounting (core).** Hearth owns live questions,
  updates, completion notices, bounded result retention and paging, and Run
  usage settlement. It supplies detached projections and settled usage to the
  host, not a session dashboard or bill.
- **Pi runtime (root).** Hearth adapts Pi child sessions to the Owner and builds the [parent
  tools](../reference/parent-tools.md) and the `tell_parent` and `ask_parent` communication
  tools. `openPluginSession` serves plain children; `openHearthSession` serves a trusted host
  that binds its own. An open session also offers [supervision handles and
  observers](../../packages/hearth/README.md#supervise-an-open-session); a failing observer
  cannot undo admission.
- **[Routing and live policy](../../packages/hearth/README.md#routing-and-live-policy).**
  The caller supplies roles and, optionally, a `HearthRouter` and `HearthPolicy`.
  Hearth rechecks the routed model and thinking level after Pi prepares each
  conversational request; a mismatch blocks the request and prevents reuse of
  that child session.

## Allowed interactions

- Give observers only `owner.reader`. Its reads must not consume updates or
  completion notices, reserve or answer questions or control work, and the
  [Run list](../../packages/hearth/README.md#observe-runs-and-results) carries no
  answer token, prompt, transcript or result body.
- Only Hearth's parent tools bind the model publisher; `/core` does not export
  it. Successful local publication consumes only notices shown in the
  result. Publication is not proof of SDK persistence or model receipt.
- The execution port must report actual input entry and keep its Run promise
  pending until execution exits. Joined messages count as delivered only at
  that entry; exit without entry discards them. A port that reports its
  session unavailable cannot run again, regardless of its diagnostic text.
  `SESSION_UNAVAILABLE` also closes input to that session immediately: a fresh
  `send` fails with `AGENT_UNAVAILABLE`, and `steer` with `RUN_INPUT_CLOSED`.
  Other quarantines prevent reuse and fresh sends but do not by themselves
  prevent steering or soft-budget reminders on an otherwise open Run.
- **Release and closure.** Only confirmed cleanup permits Agent release; only confirmed drain
  and lease release close the Owner. A stop request or an expired wait must not be
  treated as exit, release or rollback. A child initialization failure is
  recognized by its stable `CHILD_INITIALIZATION_FAILED` code, so an error from
  another installed Hearth copy still blocks reuse.
- **Child checks.** Before handing a child to its Owner, Hearth verifies the SDK session ID, model
  provider and ID, thinking level, cwd, project trust, role instructions in the
  system prompt, Run gate installation, and registered and active tool names. A
  tool callable by another tool must also be on the role's list; Pi may keep a
  listed tool model-only. These are checks of the assembled session, not
  authorization. When a host selects permission or resource guards, it
  binds them to each actual child and rechecks them through `assertCurrent()`;
  Hearth blocks execution when required readiness fails.
- **Plain children.** Each loads the extensions Pi loads for every session in the
  parent's directory (settings packages and entries and the extension
  directories, under the parent's project trust), except those of the opener's
  `parentOnlyPackages`. Extensions passed with `-e` or by an SDK host stay with
  the parent, so a guard loaded that way does not bind children. Hearth finds the files once,
  when the Owner opens. If one has since changed, is gone or fails to load, the child is
  refused, never opened without it. Pi does not list the files a session actually loaded, so
  this does not prove that a child runs exactly the parent's set. Restart Pi after confirming
  cleanup to pick up a changed or new extension. Pi skips missing local paths, and missing
  packages when offline, for the parent as for children. A package it would have to install,
  or a found file that cannot be read, refuses every child. Nothing is installed.
- **Tools in a child.** A role picks from the parent's active tools. A child gets each from Pi
  only where the parent has Pi's own tool, and otherwise from its own copy of the extension
  file that registered the parent's. MCP tools stay with the parent. Roles needing a tool the
  parent lacks at open are not offered; `openPluginSession`'s
  [`toolIssues`](../../packages/hearth/README.md#run-subagents-in-pi) come from the same parent
  tool sample as that offer and grant no permission. A child is refused if a tool becomes
  unavailable or cannot be loaded from the same source. Every child also has `tell_parent` and
  `ask_parent`. Model requests use the parent's provider transport through its public model
  registry, without copying credentials, and a child's provider registrations never change
  that route.
- **Parent claims.** A configured open rejects with `OWNER_LOCKED` while
  another Owner for the same parent session ID is opening, active or draining
  in the same runtime. `openHearthSession` (and `reserveParentForHost`) first
  reserve the parent for the explicit host for the rest of that runtime, so
  plugin delegation refuses with `HOST_RESERVED` even if the host's own open
  fails. Plugin delegation that finds a previous plugin Owner still draining (for
  example after `/reload`) waits for its release and then opens.
- **Tool group.** Opening a session returns tool definitions, not a Pi
  registration. Hosts that publish the definitions directly do not get the
  group checks, live presentation updates, usage delivery, compaction reminder
  or session lifecycle hooks below. They own publication and shutdown.
  `bindAgentTools` registers the parent tools in Pi's
  `resources_discover`, after every `session_start` handler, and executes them
  only while the whole group is registered by it and active. The `open` function
  it takes must return a handle created by the same Hearth runtime. Spread that
  handle to add a shutdown wrapper and keep the internal binding. Deactivating some
  members withdraws the rest and refuses calls without closing the Owner;
  re-enabling the whole set restores them. A member replaced by another
  extension closes the Owner.
- **Child usage.** `bindAgentTools` records settled child usage on the parent session;
  see [accounting](overview.md#accounting).
- **Compaction.** When Pi compacts the parent session while communication is still owed,
  `bindAgentTools` queues one fixed, non-triggering
  `pi-alehouse:hearth:compaction-reminder:v1` reminder without consuming any
  updates or completion notices. A failed check or queue attempt is not an
  Owner fault.
- **Leaving a session.** With no running, queued or finalizing work and no
  child session whose closing is unconfirmed, session switch or fork has no
  side effect here; `session_shutdown` closes the Owner. With running, queued
  or finalizing work, Hearth asks the user before stopping it. A declined or unanswerable
  prompt, or work that has not settled within 10 seconds of the stop, cancels the switch or
  fork. If the work stops but child cleanup is still unconfirmed, Hearth cancels the switch or
  fork without a second prompt. Retry the same session action to decide whether to leave
  anyway while cleanup is still unconfirmed; declining or being unable to answer cancels it. A
  confirmed stop keeps the Owner open: another handler may still cancel the switch or fork,
  and `session_shutdown` closes the Owner only when Pi replaces the session. On shutdown
  Hearth seals the executors, withdraws the group and drains the Owner; a sealed executor is
  not proof of cleanup. Pi does not let `session_shutdown` veto `/reload` or exit.

## SDK child opener

The package root exports `createPiChildOpener(ctx, { modelRuntime, prepare })`. A host may also
supply `lifecycle`, for a plugin that needs the parent and child linked, or
`parentEvents: pi.events`, for child session events. Neither option is required. The opener
builds and binds an in-memory Pi `AgentSession` when the open Owner requests a child. The host
must supply the parent's canonical Pi `modelRuntime`: SDK shape and model/scope checks establish
compatibility, not runtime provenance or authorization. A host that can retire
its child resources supplies `assertParentCurrent()` to check their generation
synchronously at open and during child work. This check does not decide whether
a tool call is allowed. There is no fallback runtime or credential copy.

- **Prepare isolated resources.** `prepare(request)` returns `settingsManager`,
  `resourceLoader` and `tools`, or a promise for them. Use fresh, isolated child
  settings and a fresh, preloaded child loader with curated local resources and
  trusted factories that are side-effect-free during loading. Disable ambient
  discovery; Pi's `noExtensions` alone can still resolve or install packages.
  Honor `request.cwd`, `request.projectTrusted` and `request.childSkills`, put
  `request.instructions` in the system prompt, and include the required guard
  and tool factories. Apply the wrapped `request.runGate` passed to `prepare`
  as the last extension factory. Child factories must not register or modify
  providers; queued registrations are rejected before SDK construction. Do not
  reload or rebind the loader, change tools or the route after opening, or add
  skills when disabled. If `prepare` throws, it owns rollback; if provisional
  cleanup cannot be confirmed, throw
  `SessionInitializationError(original, cleanup)` from `@pi-alehouse/hearth`.
- **Provide exact tools.** Supply each requested non-communication name once:
  as a child extension registration or a concrete executable Pi `ToolDefinition`
  in `tools`, not both. The opener installs `request.communicationTools`; do
  not register or return them yourself. There are no default SDK tools, not
  even `read` or `bash`. The child's SDK `getToolDefinition(name)` must return
  the exact selected definition. That check and checks of registered, active
  and callable tool names do not prove what the model sees.
- **Plugin integration (optional).** Have `prepare` load the permission plugin's Pi extension
  in the actual child. The plugin uses Pi's tool hooks to allow, prompt or refuse; neither
  Hearth nor Steward sees those rules or decides the outcome. A plugin needing parent/child
  linkage can supply `lifecycle.beforeBind` to link `{ parentSessionId, sessionId }` before
  the child's `session_start`. When `lifecycle` is provided, `assertBound` and
  `assertReleased` are both required. `assertBound` rechecks that same live pair; after SDK
  disposal, `assertReleased` retires any remaining link and checks cleanup, including after a
  partial `beforeBind`. Hearth waits for `beforeBind` to finish before binding Pi or rolling
  back. Both assertions return synchronous `undefined` or throw. A failed hook never selects
  the no-plugin path. Without `lifecycle`, SDK identity, resource, tool, Run gate and drain
  checks still run. With `parentEvents`, Hearth emits the [child session
  events](../reference/protocols.md#child-sessions). An uncertain drain is not release.

The Run gate is the extension Hearth adds last to every child. It refuses input and tool
calls once the Run no longer accepts them. It is not an OS sandbox: it does not secure
untrusted in-process code, parent actions, providers or hidden loadouts. Factories must not
start work while idle or launch or detach background work outside the gate.

## Must not

- In Hearth, do not create an Owner or register tools on import, read user
  settings, choose a preset, define roles, render supervision UI or grant
  permissions. The core must not import Pi, TypeBox or any adapter.
- Do not let an adapter or a view independently advance or release Owner state.
  Do not reconstruct live state, permissions or undelivered notices from
  history, or treat retained data and replay as durable.
- Do not give a child observer the session, or let one prompt, steer, stop or
  dispose a child. Observation is display only and never blocks a child.

## Delivery

Hearth is a non-autoloading ESM package, not a Pi plugin. Only the root entry needs
Pi (`@earendil-works/pi-ai` and `@earendil-works/pi-coding-agent` 1.10.0) and `typebox`, as
optional peers, so a core-only consumer installs none of them.
