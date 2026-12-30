# Alehouse Steward

Steward lets Pi's parent model hand off work without choosing a model. The parent rates the
reasoning from 1 to 5 (`reasoning_difficulty`). The role's preset in your `alehouse.yaml` has a
slot for each rating, `d1` to `d5`, and each slot names an exact model and effort. Change the
models whenever you like: the parent keeps rating tasks the same way.

Each role uses its own entry in `delegation.models.rolePresets`, or else
`defaultPreset`. Steward passes roles, capacity, work guidance and a router to
[Hearth](https://github.com/czrocklee/pi-alehouse/blob/main/packages/hearth/README.md),
the Pi subagent runtime, which runs and releases the Agents.

This is a private `0.1.0-preview.0` local preview for Pi 1.10.0 on Linux. Install the **prebuilt
npm tarball** with the matching `@pi-alehouse/hearth` and `@pi-alehouse/joinery` tarballs and
`yaml@2.9.1`. Don't point Pi at the source directory or install a second Pi runtime. See the
[install
guide](https://github.com/czrocklee/pi-alehouse/blob/main/docs/user/install.md#install-the-tarballs).

## Commands and panels

After installing `@pi-alehouse/steward`, type `/alehouse-` and pick **Steward**'s entry. Keep
any `:N` suffix Pi shows, but don't hard-code it in scripts. Steward skips its command if a
prompt template already has that name, and Pi then sends what you type to the model. See [when a
name is
taken](https://github.com/czrocklee/pi-alehouse/blob/main/docs/reference/commands.md#when-a-name-is-taken).

**Configuration:** Delegation needs a role (instructions and a tool list) and a preset from
you. `/alehouse-delegation settings` prints the paths to your user `alehouse.yaml`, the offline
configuration guide and the JSON Schema. The guide includes a minimal role and preset. Both
reference files are in `lib/docs/reference/settings/`, as `delegation.md` and
`alehouse.schema.json`. Use `/new` to load your edits, then `/alehouse-delegation on`.

**Saved settings:** the same `settings` command shows the values in your files, not this
session's, and changes nothing. With `--json` it returns `{ state: "no_roles" | "configured",
enabled, roles, preset?, rolePresets? }`, or only `{ state: "invalid_settings" }`. It isn't a
readiness or permission check. See the [saved settings
report](https://github.com/czrocklee/pi-alehouse/blob/main/docs/reference/commands.md#inspect-the-saved-settings-not-this-sessions-choices).

**Current session:** `/alehouse-delegation --status [ROLE]` shows which roles passed the
startup tool check, their presets and, for one role, a preview of all five slots. It doesn't
check that the `agent_*` tools are active or test credentials.

`Alt+A` opens the **Agents** panel (transcripts, Stop, messages and earlier results), and in
fullscreen `Alt+S` opens the **Delegation** panel. Results don't survive a restart. See
[Follow your Agents](https://github.com/czrocklee/pi-alehouse/blob/main/docs/user/follow-agents.md).

## Delegation on Pi

Steward reads one `alehouse.yaml` snapshot per Owner. Sessions start Off unless
`delegation.enabled` is `true`, and file edits apply from the next session. The [configuration
guide](https://github.com/czrocklee/pi-alehouse/blob/main/docs/reference/settings/delegation.md),
also installed with this package, covers roles, presets and modes.

Choices in the Delegation panel and `/alehouse-delegation on|off|NAME` apply to new Agents and
never write YAML. Off is refused while work is unfinished or a question is waiting.

To save startup defaults, press `G` (user file) or `W` (trusted workspace file) in the
Delegation panel and confirm the review. It never saves On/Off, and nothing else in Alehouse
writes settings. See [settings
changes](https://github.com/czrocklee/pi-alehouse/blob/main/docs/system/steward.md#settings-changes).

A command in your own extension, such as a `/clear`, can start a new session that keeps the
unsaved choices through Steward's [session
handoff](https://github.com/czrocklee/pi-alehouse/blob/main/docs/reference/protocols.md#session-handoff).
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

Children load the extensions Pi loads for every session in that directory,
without Alehouse's own plugins. Extensions passed with `-e` stay with the
parent. Delegation needs no permission plugin. If you rely on one, check that
it supports child sessions and any required approval forwarding.

Steward offers only roles whose tools are active in the parent and come from Pi or from
an extension that children load too, and Hearth checks again when a child opens. Every
child also has `tell_parent` and `ask_parent`. Credentials stored in Pi aren't
copied.

Switching or forking the session with unfinished work asks first. Release Agents before leaving,
and don't `/reload` with an open Owner, even an idle one. See [leaving a
session](https://github.com/czrocklee/pi-alehouse/blob/main/docs/user/follow-agents.md#leave-a-session).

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

Use a fresh object and a key unique to your extension. A missing setter is normal. Write again
to replace the icon, or pass `null` to clear it. For asynchronous work, get the setter **before**
starting and use that same setter in the callback. It expires at execution exit; asking again
from an old callback could label a new Run. Never wait for a badge or change a request because
of one. See the [Run badge
limits](https://github.com/czrocklee/pi-alehouse/blob/main/docs/reference/protocols.md#run-badges).

## Explicit host integration

Importing `@pi-alehouse/steward/host` starts nothing. **Calling
`openStewardSession` reserves this parent session ID for explicit hosts** in
this Pi runtime, even on failure or a return without an Owner. Don't use it
as a settings probe. To keep plugin delegation off for this parent, call it
during `session_start` with the live parent context and SDK resources:

```ts
import { openStewardSession } from "@pi-alehouse/steward/host";

const opened = await openStewardSession(ctx, { sdk: { modelRuntime, prepare } });
```

With this form Hearth constructs the child; the caller doesn't implement
`openChild`. The helper reads one `alehouse.yaml` snapshot. Invalid delegation
settings reject the open. Missing or empty roles return `no_roles`; with roles
but `delegation.enabled` not `true`, it returns `off`. Otherwise an optional
`supportedTools` list alongside `sdk` or `openChild` filters out roles needing
unlisted tools. If none remain, it returns `no_routes`. These three results
open no Owner and take no lease.

For configured delegation, open once and reuse the returned `{ state: "open", tools,
shutdown(timeoutMs?) }` handle. Exclusivity is in-memory for the parent session ID in the same
Pi runtime: another open rejects with `OWNER_LOCKED` until confirmed close. Don't resume the
same parent in two Pi processes. An optional host `acquireLease` adds exclusivity; it doesn't
replace the in-memory guard.

A host that already owns child construction can pass `{ openChild }` **instead
of** `{ sdk }`. Configured delegation rejects both or neither before taking a
lease. A custom `openChild` supplies a real bound Pi `AgentSession` through
`{ session, assertCurrent, dispose }`. Bind Hearth's `runGate` and requested
`communicationTools` in that child; keep the host's required guards there
and wire child session events and approval forwarding if its authority needs them.
Don't use the YAML role name or instructions as policy, or ask the user to
write a second role rule.

With either opener, the host reserves, registers and activates parent tool names, and shuts the
Owner down before replacing or tearing down the parent. Reopen only after `{ closed: true }` and
use the new tools. It supplies no UI, history reader, settings writer or authority. See the
[host
contract](https://github.com/czrocklee/pi-alehouse/blob/main/docs/system/steward.md#explicit-host-integration)
for required binding, lease and cleanup behavior.

### Optional SDK child opener

The `sdk` form uses Hearth's `createPiChildOpener` (import it from `@pi-alehouse/hearth`) to
build an in-memory Pi child. No permission plugin or permission callbacks are required. Pass the
parent's canonical Pi `modelRuntime`. `prepare(request)` returns a fresh, isolated
`settingsManager`, a fresh, preloaded child `resourceLoader`, and `tools`. Use curated local
factories and resources, not ambient discovery, and apply the wrapped `request.runGate` last.
Supply each requested non-communication tool once, from the loader or as an explicit definition
in `tools`. The opener installs communication tools; there is no default `read` or `bash`.

To integrate a permission plugin, include its extension factory in the child
loader in `prepare`, before `request.runGate`. Its normal Pi tool hooks enforce
its own policy. If it needs parent/child linkage, it can also supply callbacks:

```ts
const opened = await openStewardSession(ctx, {
  sdk: { modelRuntime, prepare, lifecycle: { beforeBind, assertBound, assertReleased } },
});
```

`beforeBind` (optional) receives the actual `{ parentSessionId, sessionId }` before child
startup. The two required assertions on a selected lifecycle verify that same binding and, after
SDK disposal, clean up and verify its release. `beforeBind` may be async; a failure aborts
setup. The assertions must return `undefined` synchronously or throw. Supply `parentEvents:
pi.events` only if you want child session events: Hearth's `pi-alehouse:hearth:child-*:v1`
events, each repeated under pi-subagents' `subagents:child:*` name for permission plugins that
link children that way. Neither Steward nor Hearth interprets permission rules, forwards a
decision, or silently retries without the plugin. Follow the [SDK child opener
contract](https://github.com/czrocklee/pi-alehouse/blob/main/docs/system/hearth.md#sdk-child-opener)
for resource isolation, exact tool checks, rollback and drain requirements.

The same entry exports `createStewardRouter(settings)`, the router `openStewardSession`
gives Hearth, for a host that opens its own Hearth session.
