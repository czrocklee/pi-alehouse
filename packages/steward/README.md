# Alehouse Steward

Steward decides which roles new subagents can take and which models they use.
It reads saved roles and model presets from `alehouse.yaml` and gives them to
[Hearth](https://github.com/czrocklee/pi-alehouse/blob/main/packages/hearth/README.md),
the Pi subagent runtime, as roles, capacity,
work guidance and a router. Each role routes through its preset, chosen per
role in `delegation.models.rolePresets` or else `defaultPreset`; the model's
`reasoning_difficulty` (1–5) picks the preset's slot. Hearth runs and releases
the Agents.

## Standalone npm preview

A prebuilt plugin installed in Pi is the only supported product
delivery target. After installing `@pi-alehouse/steward`, type `/alehouse-`
and look for **Steward** in the picker description. Use the full command name,
but don't hard-code a `:N` suffix in scripts: it can change during the session.

Steward skips `/alehouse-delegation` if Pi lists a prompt template with that
exact unsuffixed name at session start. On Steward's command, `--help` shows
usage without reading settings. On a template it can send a prompt to the
model. Avoid template names like `alehouse-delegation:2.md`: if Pi assigns
that name to an extension, selecting the template runs the command instead.

**Configuration:** `/alehouse-delegation settings` shows saved values and
locates the offline configuration guide, JSON Schema and user `alehouse.yaml`.
The guide includes a minimal role and preset. Find both reference files in
`lib/docs/design/settings/` as `delegation.md` and `alehouse.schema.json`.
Use `/new` to load edits.

**Current session:** `/alehouse-delegation --status` shows which roles passed
the startup tool check, their current presets and which tools blocked other
roles. On/Off is a session choice, not a check that `agent_*` tools are
active. Add a role name, as in `/alehouse-delegation --status reader`, to
preview all five slots or see all its blocking tools, even while Off.
It doesn't reread YAML, start work or test credentials or permissions.
The slot preview uses Pi's local model registry and current parent thinking;
spawn checks again.

Once delegation opens in the TUI, the Subagents widget above the editor shows
the roster. Press `Alt+A` in regular or fullscreen Pi to open the **Agents**
panel. Its Agent Detail view shows the transcript and Run info and lets you
stop or message live work; its Runs view provides read-only results. In fullscreen, `Alt+S` opens the Delegation panel to turn
delegation on or off and change this session's mode, preset, slot models and
efforts. See the [panel guide](https://github.com/czrocklee/pi-alehouse/blob/main/docs/interface.md#subagents-widget).

To read an earlier result, press `R` in Agent Detail or choose **Runs** from
**. more**. With an empty roster and retained Runs, `Alt+A` opens the list
directly. Choose a task with `↑` / `↓` and press `Enter`. Use `←` / `→` to
compare tasks of the same Agent. [Runs](https://github.com/czrocklee/pi-alehouse/blob/main/docs/interface.md#runs)
is read-only. Results survive Agent release but are bounded and stay with the
current Owner only. Restarting Pi doesn't restore them.

`/alehouse-delegation settings` reads fresh user YAML and, if Pi trusts the
current project, workspace YAML, printing a text report of saved
settings and their source layers. The text report also checks user-only
`ui.contextUsage` and `ui.cacheHitRate`. The Subagents widget and Agents panel
use these [usage colors](https://github.com/czrocklee/pi-alehouse/blob/main/docs/design/settings/README.md#usage-colors)
from Owner open. Invalid or workspace groups fall back independently without
blocking delegation. `--json` reports
`{ state: "no_roles" | "configured", enabled, roles, preset?, rolePresets? }`,
with whether sessions start with delegation on, sorted role names and the
effective default preset if set, never role instructions, plus `rolePresets`
when any role has an explicit choice.
Unreadable or invalid delegation settings return only
`{ state: "invalid_settings" }`. Settings inspection is a
read-only view of saved settings, not live readiness or an authority probe.
It does not open an Owner or register tools. The artifact ships no CLI, cold
history or permission backend.

This is a private `0.1.0-preview.0` local preview. Install the **prebuilt npm
tarball** alongside the matching `@pi-alehouse/hearth` and
`@pi-alehouse/joinery` tarballs and pinned `yaml@2.9.1`. Do not point Pi at the uncompiled source directory or install a
second Pi runtime. See the [product guide](https://github.com/czrocklee/pi-alehouse/blob/main/docs/products.md#pack-and-install-locally)
for offline packaging and install commands.

## Delegation on Pi

On clean Pi 1.10.0, Steward reads one `alehouse.yaml` snapshot per Owner
and asks Hearth to open a plugin Owner. Hearth registers the parent tools in
`resources_discover` after `session_start`, so explicitly installed Owners can
open first. Configure `delegation.roles` in user YAML and select a named
`delegation.models.defaultPreset`, a per-role `delegation.models.rolePresets`
entry, or both, so that every role has a preset. A trusted workspace can
replace a named preset in full, including one selected by a user role preset.
See the [routing guide](https://github.com/czrocklee/pi-alehouse/blob/main/docs/routing.md)
for examples. The parent's work guidance
follows the current mode: Steward ships `manual`, `lead` (the default) and
`supervisor` in `lib/packages/steward/defaults.yaml`, and a user
`delegation.modes` map replaces them whole. Sessions start Off, with the
parent tools hidden, unless `delegation.enabled` is `true`. No roles or invalid
selected YAML leave settings inspection available without an Owner or parent tools. File
edits do not change the Owner's snapshot.

Session choices in the Delegation panel and `/alehouse-delegation on|off|NAME`
apply to new Agents and never write YAML. Off is refused while any task is
running, queued, finishing or waiting for an answer.
Choosing a preset never turns delegation on. If every offered role has its own
preset, Steward neither offers nor restores a default preset choice. Otherwise
`pi -c`, `/resume` and `/tree` restore the selected preset by name on the
active branch, not On/Off, mode or slot edits. Choosing the YAML default
clears the override. New sessions, forks and clones start from YAML.
A command in your own extension, such as a `/clear`, can start a new session
that keeps the unsaved choices through Steward's
[session handoff](https://github.com/czrocklee/pi-alehouse/blob/main/docs/contract-steward.md#session-handoff).
If Steward isn't loaded, the command starts a normal Pi session:

```ts
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

const key = Symbol.for("pi-alehouse:steward:session-handoff:v1");
type Handoff = {
  newSession(ctx: ExtensionCommandContext): Promise<{ cancelled: boolean }>;
};

export function clearSession(ctx: ExtensionCommandContext) {
  const handoff = (globalThis as { [key]?: Handoff })[key];
  return handoff ? handoff.newSession(ctx) : ctx.newSession();
}
```

To save startup defaults from the plugin's fullscreen Pi 1.10.0 Delegation
panel, press `G` for user YAML or `W` for trusted workspace YAML. A separate
review shows the target, all changes to mode, default preset and changed slots,
and any user values the workspace still overrides. It never saves On/Off.
`Esc` or default `Enter` cancels; `Tab` selects **Save**, and `Enter` saves only
once the entire Save-selected review is painted. If resize, clipping,
obscuring or a native or approval dialog interrupts the review, open it again
with `G` or `W`. Steward rechecks trust, the destination and reviewed file
contents before writing. A final user symlink can still be read, but symlinks
at the destination, hard-linked files and read-only destinations cannot be
saved through the panel. You can also edit `alehouse.yaml` directly. There is
no watcher or live apply. Neither the explicit host entry nor Lantern writes
settings. See the [settings contract](https://github.com/czrocklee/pi-alehouse/blob/main/docs/contract-steward.md#settings-changes).

Children load the extensions Pi loads for every session in that directory,
without Alehouse's own plugins. Extensions passed with `-e` stay with the
parent. Delegation needs no permission plugin. If you rely on one, check that
it supports child sessions and any required approval forwarding.

At startup Steward offers only roles whose tools are active in the parent
and come from Pi or an eligible extension. If none remain, Steward opens no
Owner. It warns at startup if delegation starts on. With saved Off it stays
quiet at startup; `/alehouse-delegation on` explains why no Owner opened.
Even for an offered role, Hearth refuses to start work if a tool is no longer
active or the child cannot load it from the same source. Every child also has
`tell_parent` and `ask_parent`. Requests use the current parent's provider
transport through its public model registry without copying credentials.

Switching or forking the session with running work asks first; a declined or
unanswerable prompt, or work that has not stopped within 10 seconds, cancels
the switch. If work stops but child cleanup is still unconfirmed, the session
stays. Retry the same session action to decide whether to leave anyway; declining
or being unable to answer keeps the session. Shutdown seals the tool executors and
attempts cleanup but cannot veto exit or `/reload`. Release Agents before
leaving. Do not `/reload` with an open Owner, even when idle. Waiting for
the previous Owner to close after `/reload` is a safeguard, not support for
live reload.
Validate the exact tarballs with `npm run check:plugin-delegation -- "$previews"`:
the parent must see the child's real `read` result for the same Run and confirm
release, not just report saved status.

## Report a Run badge

An extension loaded in the **child** can put an icon after the model and
effort in Agent Detail (`Alt+A`). For example, mark a task once it starts a
`read` call. Install the extension where Pi loads it for every session in that
directory, not with `-e` (parent only). The child has no UI of its own, so
don't gate the report on `ctx.hasUI`.

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export default function markRead(pi: ExtensionAPI) {
  pi.on("tool_execution_start", ({ toolName }, ctx) => {
    if (toolName !== "read") return;
    try {
      const badge: {
        sessionId: string;
        key: string;
        setIcon?: (icon: string | null) => void;
      } = { sessionId: ctx.sessionManager.getSessionId(), key: "example.read" };
      pi.events.emit("pi-alehouse:steward:run-badge:v1", badge);
      badge.setIcon?.("📖");
    } catch {
      // An optional display must not fail the tool hook.
    }
  });
}
```

Use a fresh object and a key unique to your extension. A missing setter is
normal. Write again to replace the icon, or pass `null` to clear it. For
asynchronous work, get the setter **before** starting and use that same setter
in the callback. It expires at execution exit; asking again from an old
callback could label a new Run. Never wait for a badge or change a request
because of one. See the [Run badge limits](https://github.com/czrocklee/pi-alehouse/blob/main/docs/contract-steward.md#run-badges).

## Explicit host integration

Importing `@pi-alehouse/steward/host` starts nothing. **Calling
`openStewardSession` reserves this parent session ID for explicit hosts** in
this Pi runtime, even on failure or a return without an Owner. Do not use it
as a settings probe. To keep plugin delegation off for this parent, call it
during `session_start` with the live parent context and SDK resources:

```ts
import { openStewardSession } from "@pi-alehouse/steward/host";

const opened = await openStewardSession(ctx, { sdk: { modelRuntime, prepare } });
```

With this form Hearth constructs the child; the caller does not implement
`openChild`. The helper reads one `alehouse.yaml` snapshot. Invalid delegation
settings reject the open. Missing or empty roles return `no_roles`; with roles
but `delegation.enabled` not `true`, it returns `off`. Otherwise an optional
`supportedTools` list alongside `sdk` or `openChild` filters out roles needing
unlisted tools. If none remain, it returns `no_routes`. These three results
open no Owner and take no lease.

For configured delegation, open once and reuse the returned
`{ state: "open", tools, shutdown(timeoutMs?) }` handle. Exclusivity is
in-memory for the parent session ID in the same Pi runtime: another open
rejects with `OWNER_LOCKED` until confirmed close. Do not resume the same
parent in two Pi processes. An
optional host `acquireLease` adds exclusivity; it does not replace the
in-memory guard.

A host that already owns child construction can pass `{ openChild }` **instead
of** `{ sdk }`. Configured delegation rejects both or neither before taking a
lease. A custom `openChild` supplies a real bound Pi `AgentSession` through
`{ session, assertCurrent, dispose }`. Bind Hearth's `runGate` and requested
`communicationTools` in that child; keep the host's required guards there
and wire lifetime events and approval forwarding if its authority needs them.
Do not use the YAML role name or instructions as policy, or ask the user to
write a second role rule. With either opener, the host reserves, registers and
activates parent tool names, and shuts the Owner down before replacing or tearing
down the parent. Reopen only after `{ closed: true }` and use the new tools.
It supplies no UI, history reader, settings writer or authority.
See the
[host contract](https://github.com/czrocklee/pi-alehouse/blob/main/docs/contract-steward.md#explicit-host-integration)
for required binding, lease and cleanup behavior.

### Optional SDK child opener

The `sdk` form uses Hearth's `createPiChildOpener` (import it from `@pi-alehouse/hearth`) to build an
in-memory Pi child. No permission plugin or permission callbacks are required.
Pass the parent's canonical Pi `modelRuntime`. `prepare(request)` returns a
fresh, isolated `settingsManager`, a fresh, preloaded child `resourceLoader`,
and `tools`. Use curated local factories and resources, not ambient discovery,
and apply the wrapped `request.runGate` last.
Supply each requested non-communication tool once, from the loader or as an
explicit definition in `tools`. The opener installs communication tools;
there is no default `read` or `bash`.

To integrate a permission plugin, include its extension factory in the child
loader in `prepare`, before `request.runGate`. Its normal Pi tool hooks enforce
its own policy. If it needs parent/child linkage, it can also supply callbacks:

```ts
const opened = await openStewardSession(ctx, {
  sdk: { modelRuntime, prepare, lifecycle: { beforeBind, assertBound, assertReleased } },
});
```

`beforeBind` (optional) receives the actual `{ parentSessionId, sessionId }`
before child startup. The two required assertions on a selected lifecycle
verify that same binding and, after SDK disposal, clean up and verify its
release. `beforeBind` may be async; a failure aborts setup. The assertions must
return `undefined` synchronously or throw. Supply
`parentEvents: pi.events` only if you want child lifecycle events: Hearth's
`pi-alehouse:hearth:child-*:v1` events, each repeated under pi-subagents'
`subagents:child:*` name for permission plugins that link children that way.
Neither Steward nor Hearth interprets permission rules, forwards a decision, or
silently retries without the plugin. Follow the
[SDK child opener contract](https://github.com/czrocklee/pi-alehouse/blob/main/docs/contract-steward.md#optional-sdk-child-opener)
for resource isolation, exact tool checks, rollback and drain requirements.

## Packaging

`node scripts/stage-package.mjs steward <new-dir>` stages only the exact plugin
(`.`, with the supervision view in `supervision.ts`, `ui/` and
`presentation/`) and explicit host (`./host`, router and settings only)
closures, pinning `@pi-alehouse/hearth`, `@pi-alehouse/joinery` and
`yaml@2.9.1` with no `@gotgenes/pi-permission-system` or `pi-web-access`
dependency. Site permission
assembly lives outside this repository.
