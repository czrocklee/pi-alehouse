# Steward contract

[Product contracts](contracts.md) · [Steward package guide](../packages/steward/README.md)

## Owns, inputs and outputs

- Steward owns the policy for new work against host-provided models: saved
  roles, the preset that routes each role, and the work-organization guidance
  shown with `agent_spawn`. It gives them to [Hearth](contract-hearth.md) as
  roles and a `HearthRouter`, contributing the `reasoning_difficulty` spawn
  field that selects a preset slot. Its plugin also shows the supervision
  panels for the Owner it opened. Sessions start Off unless
  `delegation.enabled` is `true`.
- A role request comes only from user `delegation.roles`: an ID, description,
  literal inline instructions and exact tool list. A role name does not grant
  permission or select an implicit principal. It changes model routing only
  through an explicit user `delegation.models.rolePresets` entry.
- Hearth adapts Pi sessions and the [model tool contract](tool-contract.md) to
  its Owner and bridges settled child usage into Pi accounting. Hearth alone
  transitions live Runs.
- Steward owns the [Subagents widget](interface.md#subagents-widget),
  the Agents panel ([Agent Detail](interface.md#agent-detail-and-transcript)
  and [Runs](interface.md#runs)) and the
  [Delegation panel](interface.md#delegation-panel) in
  `packages/steward/ui/`, and this session's routing choices in
  `packages/steward/runtime/session-routing.ts`. A Run's
  result and local usage belong beside its transcript. Agent Detail applies the
  [observed figure rules](architecture.md#observed-figures) to the selected Run;
  a confirmed Stop targets that Run through Hearth. Session monitoring and
  Pi-accounted totals belong to Lantern, without adding Run usage to those
  totals again. The widget and Agents panel use the Owner's snapshot of
  [usage colors](design/settings/README.md#usage-colors). An invalid or workspace
  group falls back to its defaults without blocking delegation.

## Allowed interactions

- Before handing a child to its Owner, Hearth verifies the SDK session ID, model
  provider and ID, thinking level, cwd, project trust, role instructions in the
  system prompt, Run gate installation, and registered and active tool names. A
  tool callable by another tool must also be on the role's list; Pi may keep a
  listed tool model-only. These are checks of the assembled session, not
  authorization. When an embedding selects permission or resource guards, it
  binds them to each actual child and rechecks them through `assertCurrent()`;
  Hearth blocks execution when required readiness fails.
- Steward routes each new Agent from the Owner's YAML snapshot. The next
  Owner reads saved settings again, and an admitted Agent keeps its route.
  In the plugin, the docked Delegation panel changes this session's mode
  and slot models and efforts for new Agents. Both the panel and
  `/alehouse-delegation` toggle delegation. Both let users choose a default
  preset only when at least one offered role follows it.
  Resume restores the [session preset](#session-preset) only. Fork, clone and
  `/new` start from YAML; only the [session handoff](#session-handoff) carries
  choices to a new session. The offered roles stay as the Owner opened them.
- Session Off withdraws the whole parent tool group and asks Hearth to refuse
  new work, answers and messages through its admission reader. Steward allows
  it only with no running, queued or finishing task and no question waiting
  for an answer. Only turning delegation on restores them; choosing a preset
  does not. A session whose settings start Off opens the same way, with the
  group hidden until the user turns it on. A mode
  change re-registers `agent_spawn` with its new guideline, with the
  same parameters, so the group keeps its ownership.

## Session inspection

`/alehouse-delegation --status [ROLE]` is a read-only plugin command form.
It uses Hearth's actual offered roles and startup `toolIssues`, including
when all roles failed the tool check. Show On/Off as a session choice,
not proof that the parent tools are active or that a child can open. Do not
inspect or change tool activation, repeat the startup check or read YAML.
While Off, show what the session would offer if turned on.

Use this session's current default preset, explicit role presets and slot
edits for new Agents. Only a requested, offered role needs a slot preview.
Resolve it with the same policy as spawn against Pi's local registry and
current parent thinking. Never ask a provider, probe permissions, record a
choice or start work. Show neither role instructions nor raw errors. The
[saved settings report](commands.md#alehouse-delegation) remains separate.

## Retained Runs

The plugin reads Run summaries from Hearth for its own Owner. The Runs list
shows one row per admitted task, newest first, including queued tasks and
those of released Agents. It does not extend roster visibility. Read details
and result pages only for the selected Run. Bind selection to the Owner
generation and Run ID, never a row index or the Agent's latest task. Neither
reuse nor release changes that target. Discard the selection and result on
Owner replacement. There is no separate history store or restart recovery.

Runs is read-only. Show retained text as terminal-safe plain text. Distinguish
live previews from results and additional pages from incomplete retention.
Inspection must leave updates, questions and completion notices intact. Stop
and messages belong to Agent Detail only. Switching views must not carry an
armed Stop or apply a stale click to another task.

## Run badges

The Steward plugin owns the [Agent Detail display](interface.md#agent-detail-and-transcript).
An extension running in a plain child can report an icon for the executing
Run. The extension defines the icon's meaning. Steward neither reads provider
requests for badges nor changes routing, settings, usage or permissions. Badges
are not model messages or saved history.

Emit `pi-alehouse:steward:run-badge:v1` on **the child's** `pi.events` with a
fresh, extensible plain object. Give it own data properties `sessionId` (the
child's `ctx.sessionManager.getSessionId()`) and `key` (matching
`^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$`). Omit `setIcon`. Steward adds
`setIcon(icon: string | null): void` synchronously. See the
[producer example](../packages/steward/README.md#report-a-run-badge).

- No setter is normal. Steward ignores a different session ID, a proxy,
  an accessor in place of either field, an existing `setIcon` or any other
  invalid request. There is no observer on the parent bus, between Runs,
  in the explicit host entry or when the parent has no UI context. The child
  itself does not need a UI.
- The setter addresses one key in one Run. Up to four keys can hold icons,
  in order of first successful write. Replacing a value keeps its place.
  `null` removes it and frees the place. An invalid value or a fifth key's
  write changes nothing; it is not queued.
- An icon occupies 1–4 cells by Pi's `visibleWidth` and at most 32 UTF-16
  code units. It cannot start with a combining mark or contain Unicode
  controls, format characters, unpaired surrogates, separators or the blank
  Braille character (`U+2800`). This rules out ANSI, bidi controls, spaces and
  emoji sequences with a zero-width joiner. Each space around the icon must
  remain a separate grapheme: `👍🏽` is valid, but a skin tone modifier on
  its own or a trailing `U+0D4E` would join a space. Right-to-left letters
  are allowed, but terminals that reorder bidirectional text may also move
  nearby figures.
- A response ending or retrying does not end the Run. At execution exit,
  Steward keeps the final icons while that Run is shown and ignores later
  writes. Shutdown and release also retire the setter. Reusing an Agent does
  not carry icons to the next task, even while it is queued.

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
supply model IDs, slot edits, mode, On/Off, roles, permissions or work. The explicit host entry does not participate.

## Settings changes

Editing a session choice never writes YAML. Only the Steward plugin can
save from the [Delegation panel](interface.md#save-startup-defaults) in
fullscreen Pi 1.10.0. `G` targets `<Pi agent directory>/alehouse.yaml`; `W`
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
  If it points to another `alehouse.yaml`, `W` shares that source's save
  lock where writable and refuses a change of source since review.
  Refuse invalid edits or edits that cannot preserve the file's layout and
  comments. These checks do not protect against hostile concurrent edits and
  are not an OS sandbox.

Users can still edit `alehouse.yaml` directly. Saving does not change live
routing or reload files into the current Owner. When a saved value becomes
the effective default, it stops counting as a session edit. For example, `R`
resets a saved slot to its newly saved values. A user save cannot clear an
edit where the trusted workspace still overrides it. The next Owner reads the updated files. There
is no watcher or live apply.
[`/alehouse-delegation settings`](commands.md#alehouse-delegation) inspects
saved values immediately without changing the current Owner.

## Session handoff

Steward installs one object per Pi process at
`globalThis[Symbol.for("pi-alehouse:steward:session-handoff:v1")]`. Its only
member, `newSession(ctx, options)`, is public: a command in another extension,
such as a user's own `/clear`, calls it in place of `ctx.newSession(options)`
and calls `ctx.newSession(options)` itself when the key is absent (Steward not
loaded):

```ts
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

const key = Symbol.for("pi-alehouse:steward:session-handoff:v1");
type Options = Parameters<ExtensionCommandContext["newSession"]>[0];
type Handoff = {
  newSession(ctx: ExtensionCommandContext, options?: Options): Promise<{ cancelled: boolean }>;
};

export function clearSession(ctx: ExtensionCommandContext, options?: Options) {
  const handoff = (globalThis as { [key]?: Handoff })[key];
  return handoff ? handoff.newSession(ctx, options) : ctx.newSession(options);
}
```

- **What it carries:** what the calling session changed from its settings:
  delegation On or Off, the mode, the default preset and each changed slot.
  Values the session did not change are not carried, so the new session takes
  them from the files as they are now.
- **How:** Steward takes the choices before Pi closes the calling session's
  Owner, and hands them, in memory, to the session Pi creates for this call
  (by its ID, from `setup`). Sessions that start at the same time each get
  their own. Choices the new session has not taken when the call returns are
  dropped. The handoff never writes YAML. A cancelled switch keeps nothing.
  Without an open Owner, or with nothing changed, it is `ctx.newSession(options)`.
- **In the new session:** the Owner reads its own YAML snapshot and determines
  which roles it can offer before applying the carried choices. Steward drops
  a default preset override if no offered role follows the default. It also
  drops any mode, preset or slot the settings no longer define. A notice names
  the dropped choices. A value the settings now give is no longer a change.
  The new session records its own [preset override](#session-preset) if any.
  If delegation does not open there, a notice says the choices were not kept.
  Agents and their work do not carry.
- **Callers:** the caller passes only `ctx` and Pi's own `newSession` options;
  it cannot pass choices, so it cannot route models. Pi does not use the
  handoff for `/new`, resume, fork or clone.

## Must not

- Do not treat a tool list, route, setting, readiness check or UI choice as a
  grant. Do not replace missing host bindings with an ambient plugin or imply OS
  isolation. Routing must not change the parent model or reroute an admitted
  Agent.
- Supervision must not consume communication or revive live state. Do not require Lantern or a custom footer for supervision.

## Plugin installation target

The plugin path uses the prebuilt Steward plugin (`@pi-alehouse/steward`) in
clean Pi 1.10.0, with [user roles and presets](routing.md) in `alehouse.yaml`.
Delegation can start Off. It needs no Pi patch, permission plugin, approval
setting or custom `openChild` code.

The plugin entry reads one delegation snapshot per Owner, from user YAML and
any currently trusted workspace YAML, and asks Hearth's `openPluginSession` to
open the Owner. Hearth registers the real parent tools with
`pi.registerTool` in Pi's `resources_discover` after `session_start`, giving
explicitly installed Owners the first opportunity to open. Missing or empty
roles or invalid selected YAML leave status available without opening an
Owner or registering parent tools, and leave nothing for the Delegation panel
to turn on. If no role passes the startup check on the parent's active tools
and their sources, Steward opens nothing and says why: once at startup when
the settings start delegation on, otherwise when the user tries to turn it on.
Editing the files does not change the Owner's admitted roles or routes, even
though `/alehouse-delegation settings` inspects the current saved files.

Plugin delegation children run in the parent's environment. Each loads the
extensions Pi loads for every session in that directory (settings packages and
entries and the extension directories, under the parent's project trust),
without Alehouse's own plugins. Hearth announces each child on the parent's
event bus (`pi-alehouse:hearth:child-*:v1`, repeated as `subagents:child:*`).
A compatible permission plugin can use those events to link the child,
apply its rules and forward approval requests to the parent's dialog.
Hearth does not verify that the plugin did so. Extensions passed with `-e` or by an SDK
host stay with the parent, so a guard loaded that way does not bind children.
Hearth finds these files once, when delegation opens right after Pi loaded the
parent's; Pi does not list the files a session actually loaded. A child opens
only if each of those files is still the same file and all of them load;
otherwise it is refused. Restart Pi after confirming cleanup to pick up a
changed or newly added extension. Do not `/reload` with an open Owner, even
if no Agent is working; see [lifecycle limits](limitations.md#lifecycle-and-stop).
Pi skips missing local paths, and missing packages when offline, for the
parent as for children. A package it would have to install, or a file it found
that cannot then be read, refuses every child. Nothing is installed there.

A role picks from the parent's active tools. A child gets each from Pi only
where the parent has Pi's own tool, and otherwise from its own copy of the
extension file that registered the parent's; MCP tools stay with the parent.
Every child also has the communication tools (`tell_parent`, `ask_parent`).
Roles needing a tool the parent lacks at open are not offered. Even for an
offered role, Hearth refuses to start a child if a tool becomes unavailable or
the child cannot load it from the same source. Model requests use the
current parent's canonical provider transport through its public model
registry, without copying credentials, and provider registrations by a child's
extensions never change that route.

Hearth executes the parent tools only while the whole group is active.
Disabling some of them withdraws the rest without stopping accepted work;
enabling the whole set restores them. Switching or forking the session with
running work asks first, and a declined or unanswerable prompt, or work that
has not stopped within 10 seconds, cancels the switch. If the work stops but
child cleanup is still unconfirmed, the session stays. Retry the same session
action to decide whether to leave anyway; declining or being unable to answer
keeps the session. On shutdown Hearth seals the executors, withdraws the group and drains
the Owner. Pi does not let the shutdown hook veto `/reload` or exit; a sealed
executor is not proof of cleanup. After `/reload`, plugin delegation waits for the
session's previous Owner to close before opening. This is a safeguard, not
support for live reload. Release Agents before leaving.

To accept a tarball set, run `npm run check:plugin-delegation -- "$previews"`
on those exact artifacts. It uses Pi's packaged CLI, no permission
plugin, and a scripted model provider that supplies no tools or child opener.
No roles and saved Off must expose no parent tools to the model. With a configured
route the parent must receive the result of the child's actual `read` on the
same Run and release the Agent. A successful status query or explicit-host test
cannot stand in for this check.

## Explicit host integration

The `@pi-alehouse/steward/host` subpath is not a Pi extension; importing it
starts nothing. **Do not call `openStewardSession` to inspect settings.** It
reserves the parent session ID for explicit hosts for the rest of this Pi
JavaScript runtime, even if the call rejects or returns without an Owner.
To take precedence over plugin delegation, open during `session_start`, before
the plugin's `resources_discover`. A reservation does not replace an existing
Owner.

Trusted host code explicitly opens delegation with the live parent's Pi
`ExtensionContext` and the SDK resources for its children; a tool call does not
open an Owner:

```ts
import { openStewardSession } from "@pi-alehouse/steward/host";

const opened = await openStewardSession(ctx, { sdk: { modelRuntime, prepare } });
```

No service discovery, permission policy, readiness boolean or implicit principal
is part of this API. With `sdk`, Hearth creates and binds the Pi child itself;
see [resource and lifecycle requirements](#optional-sdk-child-opener). A host
that owns child construction can instead supply `{ openChild }`. Supply exactly
one binding. Giving both is an error when opening an Owner, even if one is
`undefined`; a failed binding never selects another. Off or no roles consults
neither binding. Pi's autoload context does not supply `sdk`.

- **Settings and routing.** The helper admits one `alehouse.yaml` snapshot at
  open, using the Pi agent directory and only the currently trusted workspace.
  Invalid delegation settings reject the open. A missing or empty role map
  returns `{ state: "no_roles" }`. With roles but `delegation.enabled` not
  `true`, the result is `{ state: "off" }`: a host has no session switch.
  Otherwise the host can limit which roles are offered by passing
  `supportedTools` alongside `sdk` or `openChild`. Omit it to offer all roles;
  `[]` offers only roles with empty tool lists. A role must fit in full;
  Hearth adds the communication tools separately. If no role fits, the result
  is `{ state: "no_routes" }`. None of these three results opens an Owner,
  acquires a lease or returns tools.
- **Model selection.** Each role routes through its user-only
  `delegation.models.rolePresets` entry, else `delegation.models.defaultPreset`:
  a saved five-slot preset (`d1` through `d5`). The role map, role presets,
  modes and capacity remain user-only. Opening an Owner does not verify
  model availability. At spawn, Steward resolves the selected slot against
  the parent's Pi registry, requiring an exact physical provider/model ID and
  applying the [effort policy](routing.md#effort). Pi's model scope
  (`ctx.scopedModels`, from `enabledModels` or `--models`) picks the parent's
  startup and cycling models and does not limit routes. Hearth rechecks the
  admitted route before opening a queued child; do not substitute another
  model or clamp effort. YAML roles, capacity and the selected presets stay
  fixed for this Owner; there is no reload, branch
  restoration or settings write.
- **Owner exclusivity.** For configured delegation, open once and reuse the
  returned tools. Hearth keeps one in-memory Owner per parent session ID in
  the same Pi JavaScript runtime. A second configured open rejects with
  `OWNER_LOCKED` while opening, active or draining, even with a different host
  object. The guard is in memory, so resuming the same parent in two Pi
  processes is unsupported. Trusted hosts may supply
  `acquireLease(parentSessionId)` for additional exclusivity, never instead of
  the in-memory guard. If supplied, it must return a Hearth `OwnerLease` (or a
  promise for it) with a matching `owner_id`, a `generation` and synchronous
  `assertHeld()` and `close()` that return `undefined` or throw. Reject before
  handoff only when no acquisition remains outstanding; if provisional cleanup
  is pending, keep the acquisition pending. Once a lease is handed off, an
  unconfirmed `close()` keeps the session claimed. Failures never fall back to
  an uncoordinated open.
- **Child handle.** `openChild(request)` returns a promise for
  `{ session, assertCurrent, dispose }`. Return an actual Pi SDK `AgentSession`
  with a distinct session ID, already bound and started, idle and with no
  queued input. Use the request's parent and Agent identities, cwd, trust,
  exact provider/model and thinking level, and `childSkills` setting. Include
  the supplied literal role instructions in the child's system prompt; neither
  the role ID nor its text is policy. Steward gets both from the same YAML role,
  not from a second user rule. Register and activate exactly the requested tool
  names, including the supplied `communicationTools` when requested. No other
  tool may be callable through the child. Install the supplied `runGate`
  extension factory last on that child and bind extensions before returning.
  Hearth implements the gate, communication and SDK execution adapter. The host
  keeps them bound and keeps every guard its authority requires active in the
  child. If the authority needs child lifetime events or permission ask
  forwarding, the host wires those for the actual sessions; `openStewardSession`
  does not do so.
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
- **Parent integration.** On success the helper returns
  `{ state: "open", tools, shutdown(timeoutMs?) }`. The host reserves the tool
  names, registers and activates the returned definitions for that parent only,
  and calls `shutdown` before replacement or teardown, including if registration
  fails. Do not reattach those definitions to another parent. The helper refuses
  stale tool use and shutdown seals new calls and drains the Owner. Only
  `{ closed: true }` confirms child cleanup and lease release; a timeout only
  ends the wait. After confirmed close the host can open again, but must use
  the new tools, not the old definitions. In Pi 1.10.0 a `session_shutdown`
  handler cannot veto reload, switch or quit: confirm Owner closure before
  tearing down any host permission authority. Do not dismantle guards needed
  for drain or open a replacement when closure is unconfirmed. The host entry
  supplies no slash command, UI, settings save or authority.

### Optional SDK child opener

Hearth's `@pi-alehouse/hearth` root exports `createPiChildOpener(ctx, { modelRuntime, prepare })`. A host may also supply
`lifecycle` for its chosen integration or `parentEvents: pi.events` for child
lifecycle events. Neither option is required. Passing these options under
`sdk` to `openStewardSession` does not require an opener function from the
caller. The standalone builder exposes the same operation to a host that needs
a custom `openChild`. It builds and binds a concrete in-memory Pi `AgentSession`
when the open Owner requests a child. The host must supply the parent's
canonical Pi `modelRuntime`: SDK shape and model/scope checks establish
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
- **Plugin integration (optional).** Have `prepare` load the chosen plugin's Pi
  extension in the actual child. A factory can capture the admitted role and
  Agent ID from that request; it need not recover them by looking up a name.
  The plugin uses Pi's tool hooks to allow, prompt or refuse; neither Hearth
  nor Steward sees those rules or decides the outcome. A plugin needing parent/child
  linkage can supply `lifecycle.beforeBind` to link
  `{ parentSessionId, sessionId }` before the child's `session_start`. When
  `lifecycle` is provided, `assertBound` and `assertReleased` are both
  required. `assertBound` rechecks that same live pair; after SDK disposal,
  `assertReleased` retires any remaining link and checks cleanup, including
  after a partial `beforeBind`. Hearth waits for `beforeBind` to finish before
  binding Pi or rolling back. Both assertions return synchronous `undefined`
  or throw. A failed hook never selects the no-plugin path. Without `lifecycle`,
  SDK identity, resource, tool, Run gate and drain checks still run. The Pi
  event bus, if supplied, receives `pi-alehouse:hearth:child-session-created:v1`
  (`{ parentSessionId, sessionId }`) before startup,
  `pi-alehouse:hearth:child-bound:v1` (the same payload) after binding and
  `pi-alehouse:hearth:child-disposed:v1` (`{ sessionId }`) after disposal. Each
  is followed by the same payload under pi-subagents' name
  (`subagents:child:session-created`, `bound` or `disposed`) for permission
  plugins that link children that way. Listeners are not awaited and are not a
  binding check. An uncertain drain is not release.

The Run gate is not an OS sandbox. It does not secure untrusted in-process code,
parent actions, providers or hidden loadouts. Factories must not start work
while idle or launch or detach background work outside the gate. Site
permission assembly lives outside this repository: the host supplies its
authority and any required ask forwarding without a second policy or user role
rule.

## Delivery and review

- **Plugin preview:** the [plugin entry](../packages/steward/index.ts)
  is Steward's only Pi autoload. The read-only
  [`/alehouse-delegation settings`](commands.md#alehouse-delegation) command
  reads fresh YAML on request and prints
  a text report including both usage color groups and their validation messages.
  Even when inspection fails, the report ends with the paths to the installed
  [configuration guide](design/settings/delegation.md), [JSON Schema](design/settings/alehouse.schema.json)
  and user `alehouse.yaml`.
  `--json` reports
  `{ state: "no_roles" | "configured", enabled, roles, preset?, rolePresets? }`
  with sorted role names, never role instructions. `preset` is present only
  with an effective default; `rolePresets` lists only explicit choices and is
  omitted when empty. Unreadable or invalid delegation settings return only
  `{ state: "invalid_settings" }`.
  Settings inspection probes no authority, reports no `ready` flag, opens no Owner,
  and registers no model tools. Only the plugin entry owns the gated
  [settings save](#settings-changes). The artifact ships no CLI, role catalogue
  or permission assets, and requires only
  `@pi-alehouse/hearth`, `@pi-alehouse/joinery` and `yaml@2.9.1`.
- **Host boundary, not a ready-made permission integration:** Pi does not
  automatically run a parent's tool-call hooks in its child. A parent
  `ctx.executeTool()` call runs as the parent. Installing a plugin only on the
  parent is not the same as binding its guards on children. A host API Run
  does not establish Pi delegation, automatic plugin discovery, or
  live-provider or human acceptance.
- **Supervision is plugin-only:** the plugin shows the Subagents widget and
  Agents panel for its own Owner; the explicit host entry returns tools with no UI.

Review plugin delegation and the explicit host separately. Keep `/alehouse-delegation settings`
read-only. An installed explicit host consumer must exercise a real bound
child's execution and confirmed shutdown, plus refusal without applicable
bindings. See the
[Steward packaging tests](../test/steward/packaging/steward-package.test.mjs),
[explicit host boundary tests](../test/steward/sdk/steward-host-boundaries.test.mjs),
[SDK child opener tests](../test/steward/sdk/pi-child-opener.test.mjs),
and [child opener tests](../test/hearth/unit/child-opener.test.mjs).
