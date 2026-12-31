# Steward contract

[Who owns what](README.md) · [Steward package guide](../../packages/steward/README.md)

## Owns, inputs and outputs

- Steward owns the policy for new work against host-provided models: saved
  roles, the preset that routes each role, and the work-organization guidance
  shown with `agent_spawn`. It gives them to [Hearth](hearth.md) as
  roles and a `HearthRouter`, contributing the `reasoning_difficulty` spawn
  field that selects a preset slot. Sessions start Off unless
  `delegation.enabled` is `true`.
- A role is defined only in the user file's `delegation.roles`: an ID, description,
  literal inline instructions and exact tool list. A role name does not grant
  permission or select an implicit principal. It changes model routing only
  through an explicit user `delegation.models.rolePresets` entry.
- For the Owner it opens, Steward's plugin owns the
  [Subagents widget](../user/follow-agents.md#subagents-widget),
  the Agents panel ([Agent Detail](../user/follow-agents.md#agent-detail-and-transcript)
  and [Runs](../user/follow-agents.md#runs)), the
  [Delegation panel](../user/follow-agents.md#delegation-panel), this session's
  routing choices, and the [Run badge](../reference/protocols.md#run-badges) and
  [session handoff](../reference/protocols.md#session-handoff) protocols. Agent
  Detail shows the selected Run's result and usage under the
  [observed figure rules](overview.md#observed-figures), and a confirmed Stop
  targets that Run through Hearth. Session totals belong to Lantern; never add
  Run usage to them again.

## Allowed interactions

- In the plugin, the Delegation panel changes this session's mode and slot models
  and efforts for new Agents, and both it and `/alehouse-delegation` toggle
  delegation. Both also choose the default preset, but only when an offered role
  follows the default. The offered roles stay as the Owner opened them. Resume
  restores only the [session preset](#session-preset); fork, clone and `/new`
  start from YAML, and only the [session
  handoff](../reference/protocols.md#session-handoff) carries choices to a new
  session.
- Session Off withdraws the whole parent tool group and asks Hearth to refuse
  new work, answers and messages through its admission reader. Steward allows
  it only with no running, queued or finishing task and no question waiting
  for an answer. Only turning delegation on restores the group; choosing a
  preset does not. A session whose settings start Off opens in that state, with
  the group hidden until the user turns it on.
- After an interruption in fullscreen, keys go to the editor, where a letter is text, not to a
  panel, where it can be a command. Delegation stays on screen without the keyboard until the
  user asks for it again. Agents leaves the screen. Reopening it keeps the Agent or Runs view
  but never an armed Stop, and an unsent message only for the same Run while that Run can
  still take it.

## Session inspection

[`/alehouse-delegation --status
[ROLE]`](../reference/commands.md#inspect-this-sessions-roles-and-routes) is
read-only. It reports the roles and `toolIssues` from startup and this session's
choices, resolving slots as spawn would, even while Off. It never reads YAML,
inspects or changes tool activation, repeats the startup check, asks a provider,
probes permissions, records a choice or starts work, and shows neither role
instructions nor raw errors.

## Retained Runs

Runs lists every task this Owner admitted, including queued ones and those of
released Agents, without extending roster visibility. A selection binds to the
Owner generation and Run ID, never a row index or the Agent's latest task, and
is discarded with its result on Owner replacement. Runs is read-only, shows
retained text as terminal-safe plain text and keeps a live preview or a further
page distinct from incomplete retention. Stop and messages belong to Agent
Detail only; switching views never carries an armed Stop or applies a stale
click to another task.

## Session preset

If every offered role has a role preset, the plugin skips preset history.
Otherwise it records a changed default preset in Pi with `pi.appendEntry`, not
as a message or a settings edit. `pi-alehouse:steward:session-preset:v1`
contains `{ sessionId, preset }`. Choosing the saved default again or making
it the effective default in a reviewed save records `null` for `preset`.
Inspection, unchanged choices and restoration append nothing.

On open (including `pi -c` and `/resume`) and after `/tree`, use the latest
such entry on the active branch for this session ID. Forks and clones have
new IDs, even when Pi copies the entries. Resolve the name against the
Owner's current YAML snapshot. A reset, missing entry, invalid name or
removed preset uses the YAML default, not an older override. Role presets
still win. `/tree` changes only the default preset choice: it neither rereads
YAML nor resets this session's mode, On/Off or slot edits. History cannot
supply model IDs, slot edits, mode, On/Off, roles, permissions or work. The
explicit host entry does not participate.

## Settings changes

Editing a session choice never writes YAML. Only the Steward plugin saves
settings, from the [Delegation panel](../user/follow-agents.md#save-startup-defaults)
in fullscreen Pi 1.10.0. `G` targets `<Pi agent directory>/alehouse.yaml`; `W`
targets `<cwd>/.pi/alehouse.yaml` and requires current Pi project trust.
The explicit host entry and Lantern do not write settings.

- A separate review identifies the destination and shows the complete changes:
  mode, default preset and changed preset slots (models and efforts), including
  a whole preset definition when it must be copied to the destination. It calls
  out any user values the trusted workspace will override. The save does not
  include delegation On/Off (`delegation.enabled`), roles or other settings.
- `Esc` or the default `Enter` cancels; `Tab` selects **Save** and `Enter`
  confirms only after the selected review has been painted in full. Proof is
  from Pi's composed fullscreen screen, not just the review component's rows.
  Clipping, resize, obscuring content, loss of Pi keyboard focus, terminal
  focus loss reported to Pi, or interruption by a native or approval dialog
  invalidates the review. Returning focus does not restore it. Press `G` or
  `W` to start over. If Steward cannot observe terminal focus reports, it
  refuses the save and names the YAML file to edit directly.
- On confirmation, recheck Pi trust, the destination and its file identity
  (or absence), and the exact reviewed settings bytes. Refuse final symlinks,
  hard-linked files and read-only destinations. The user file may still be
  read through an admitted final symlink, but `G` cannot write through it.
  If that link points to another `alehouse.yaml`, `W` shares the source's save
  lock where writable and refuses a change of source since review.
  Refuse invalid edits or edits that cannot preserve the file's layout and
  comments. These checks do not protect against hostile concurrent edits and
  are not an OS sandbox.

Saving changes nothing in the current Owner; the next one reads the files. A saved
value that becomes the effective default stops counting as a session edit, but a
user save cannot clear one the trusted workspace still overrides.

## Plugin delegation

The plugin reads one delegation snapshot per Owner, from user YAML and any
trusted workspace YAML, and asks Hearth's `openPluginSession` to open it. Missing
or empty roles or invalid selected YAML leave status available but open no Owner,
register no parent tools and leave the Delegation panel nothing to turn on. If no
role passes the startup check on the parent's active tools and their sources,
Steward opens nothing and says why: at startup when settings start delegation on,
otherwise when the user tries to turn it on.

Children, the tool group and leaving a session follow the
[Hearth contract](hearth.md#allowed-interactions), with Alehouse's own plugins in
`parentOnlyPackages`. Neither product verifies that a
[permission plugin](security.md#connect-a-permission-plugin) works in a child.

## Explicit host integration

The `@pi-alehouse/steward/host` subpath is not a Pi extension; importing it
starts nothing. **Do not call `openStewardSession` to inspect settings.** It
reserves the parent session ID for explicit hosts for the rest of this Pi
JavaScript runtime, even if the call rejects or returns without an Owner.
To take precedence over plugin delegation, open during `session_start`, before
the plugin's `resources_discover`. A reservation does not replace an existing
Owner.

Trusted host code calls `openStewardSession(ctx, host)` with the live parent's Pi
`ExtensionContext`
([example](../../packages/steward/README.md#explicit-host-integration)); a tool
call never opens an Owner.

With `sdk`, Hearth creates and binds the Pi child itself;
see [resource and lifecycle requirements](hearth.md#sdk-child-opener). A host
that owns child construction can instead supply `{ openChild }`. Supply exactly
one binding. Giving both is an error when opening an Owner, even if one is
`undefined`; a failed binding never selects another. Off or no roles consults
neither binding. Pi's autoload context does not supply `sdk`.

- **Settings and offered roles.** The helper admits one `alehouse.yaml` snapshot
  at open, using the Pi agent directory and only the currently trusted workspace.
  The snapshot stays fixed for this Owner, with no reload, branch restoration or
  settings write. Invalid delegation settings reject the open. A missing or empty
  role map returns `{ state: "no_roles" }`. With roles but `delegation.enabled`
  not `true`, the result is `{ state: "off" }`: a host has no session switch.
  Otherwise the host can limit which roles are offered by passing
  `supportedTools` alongside `sdk` or `openChild`. Omit it to offer all roles;
  `[]` offers only roles with empty tool lists. A role must fit in full; Hearth
  adds the communication tools separately. If no role fits, the result is
  `{ state: "no_routes" }`. None of these three results opens an Owner, acquires
  a lease or returns tools.
- **Model selection.** Each role routes through its `rolePresets` entry, else
  `defaultPreset`. Opening an Owner does not verify model availability. At spawn,
  Steward resolves the selected slot against the parent's Pi registry, requiring
  an exact physical provider/model ID and applying the
  [effort policy](../reference/settings/delegation.md#model-presets-and-routing).
  Pi's model scope (`ctx.scopedModels`, from `enabledModels` or `--models`) picks
  the parent's startup and cycling models and does not limit routes. Hearth
  rechecks the admitted route before opening a queued child; do not substitute
  another model or clamp effort.
- **Owner exclusivity.** For configured delegation, open once and reuse the
  returned tools. A second open for the same parent rejects with
  `OWNER_LOCKED` ([parent claims](hearth.md#allowed-interactions)), even with a
  different host object. The claim is in memory, so resuming the same parent in two
  Pi processes is unsupported. Trusted hosts may supply
  `acquireLease(parentSessionId)` for additional exclusivity, never instead of
  the in-memory guard. If supplied, it returns an `OwnerLease` (or a
  promise for one) whose `owner_id` matches the parent session ID, and it rejects only
  when no acquisition remains outstanding. Once a lease is handed off, an
  unconfirmed `close()` keeps the session claimed. Failures never fall back to
  an uncoordinated open.
- **Child handle.** `openChild(request)` returns a promise for `{ session,
assertCurrent, dispose }`. Return an actual Pi SDK `AgentSession` with a
  distinct session ID, already bound and started, idle and with no queued input.
  Use the request's parent and Agent identities, cwd, trust, exact provider/model
  and thinking level, and `childSkills` setting. Include the supplied literal
  role instructions in the child's system prompt; neither the role ID nor its
  text is policy. Register and activate exactly the requested tool names,
  including the supplied `communicationTools` when requested. No other tool may
  be callable through the child. Install the supplied `runGate` extension factory
  last on that child and bind extensions before returning. The host keeps them
  bound and keeps every guard its authority requires active in the child. If the
  authority needs child session events or permission ask forwarding, the host
  wires those for the actual sessions; `openStewardSession` does not do so.
- **Current binding and cleanup.** The handle's `assertCurrent()` must verify
  the child's identity and required bindings, returning synchronous `undefined`
  on success and throwing otherwise. `dispose()` returns a promise for
  `{ shutdownExited, errors }`; only `{ shutdownExited: true, errors: [] }`
  confirms release of the child and its host bindings, including when Hearth
  rejects the returned handle. The host owns provisional cleanup before it
  returns a handle. If construction fails after acquiring resources and cleanup
  cannot be confirmed, throw `SessionInitializationError(original, cleanup)`
  from `@pi-alehouse/hearth`, not an ordinary failure that would allow
  resources to be reused.
- **Parent integration.** On success the helper returns `{ state: "open", tools,
shutdown(timeoutMs?) }`. The host reserves the tool names, registers and
  activates the returned definitions for that parent only, and calls `shutdown`
  before replacement or teardown, including if registration fails. Do not
  reattach those definitions to another parent. The helper refuses stale tool use
  and shutdown seals new calls and drains the Owner. Only `{ closed: true }`
  confirms child cleanup and lease release; a timeout only ends the wait. After
  confirmed close the host can open again, but must use the new tools, not the
  old definitions. In Pi 1.10.0 a `session_shutdown` handler cannot veto reload,
  switch or quit: confirm Owner closure before tearing down any host permission
  authority. Do not dismantle guards needed for drain or open a replacement when
  closure is unconfirmed.

## Must not

- Do not treat a tool list, route, setting, readiness check or UI choice as a
  grant. Do not replace missing host bindings with an ambient plugin or imply OS
  isolation. Routing must not change the parent model or reroute an admitted
  Agent.
- Supervision must not consume communication or revive live state. Do not require
  Lantern or a custom footer for supervision.

## Delivery

- **Plugin.** The [plugin entry](../../packages/steward/index.ts) is Steward's only
  Pi autoload and alone owns the [settings save](#settings-changes).
  [`/alehouse-delegation settings`](../reference/commands.md#alehouse-delegation)
  opens no Owner, registers no model tools, probes no authority and never prints
  role instructions. The artifact ships no CLI, role catalogue or permission assets.
- **Host boundary, not a ready-made permission integration.** Pi does not
  automatically run a parent's tool-call hooks in its child. A parent
  `ctx.executeTool()` call runs as the parent. Installing a plugin only on the
  parent is not the same as binding its guards on children.
- **Supervision is plugin-only.** The explicit host entry returns tools with no UI,
  slash command, settings save or authority.
