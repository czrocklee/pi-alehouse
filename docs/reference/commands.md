# Alehouse slash commands

Type `/alehouse-` in Pi to see the commands from the plugins you loaded. The picker description names the plugin, **Lantern** or **Steward**. On an Alehouse command, `--help` **by itself** shows usage without opening a panel, reading settings or starting an action.

**Check the picker before you type a command from memory.** Pi can send an unknown command to the model as a prompt. See [when a name is taken](#when-a-name-is-taken).

## Shipped plugin commands

| Plugin  | Command                                        | Purpose                                             |
| ------- | ---------------------------------------------- | --------------------------------------------------- |
| Lantern | [`/alehouse-stats`](#alehouse-stats)           | Inspect session activity or saved display settings. |
| Lantern | [`/alehouse-context`](#alehouse-context)       | Estimate context occupancy.                         |
| Lantern | [`/alehouse-cost`](#alehouse-cost)             | Inspect usage by model.                             |
| Steward | [`/alehouse-delegation`](#alehouse-delegation) | Manage delegation; inspect routes and settings.     |

[Install either or both plugins](../user/install.md#install-the-tarballs) from verified local tarballs.

## Monitor the session

Lantern opens [panels](../user/monitor-session.md) in fullscreen Pi and prints text summaries in regular mode. Add `close` to any Lantern command (for example, `/alehouse-cost close`) to unpin even a hidden panel. Closing an absent panel does nothing. `--help` and invalid arguments show only usage, leaving panels and focus unchanged.

### /alehouse-stats

Inspect session activity, timing and errors. In fullscreen, the command opens or focuses Stats. If Stats already has the keyboard, the command closes it.

`/alehouse-stats footer` reads the saved footer, panel label placement and usage colors. It reports their sources without changing the running session.

### /alehouse-context

Inspect the estimated contents of the main session's context. In fullscreen, Context requests keyboard focus.

### /alehouse-cost

Inspect the cost and tokens Pi recorded for this session, grouped by model. In fullscreen, the command pins **Usage · estimated cost** without taking keyboard focus. Running it again keeps the panel pinned.

## Control and inspect delegation

### /alehouse-delegation

- **No argument:** `/alehouse-delegation` opens the [Delegation panel](../user/follow-agents.md#delegation-panel) in fullscreen Pi when a plugin Owner is open and no dialog is pending, or gives it the keyboard if it's already on screen. If an Owner is open but the panel can't open, the command prints this session's On/Off choice, mode and preset names, plus the default preset if any offered role uses it. You can still use the command to change session choices.
- **On/Off:** `/alehouse-delegation on` enables delegation for this session. `off` hides the `agent_*` tools until you turn it on again, and is [refused while work is unfinished](../user/delegate.md#off).
- **Preset:** `/alehouse-delegation NAME` routes new Agents of roles without their own [role preset](../user/delegate.md#role-presets) through that preset for the rest of this session. If every role Steward offers has its own, it changes nothing. It never turns delegation on or reroutes existing Agents.
- **Session choices:** they need an open plugin Owner and never write YAML. [What survives resume, fork and `/new`](../user/delegate.md#when-changes-take-effect).

#### Inspect this session's roles and routes

`/alehouse-delegation --status` shows which roles passed the [startup tool check](settings/delegation.md#roles-and-tools), their current presets and why other roles were excluded. It works in regular and fullscreen Pi, even while delegation is Off. `status` without the dashes still selects a preset named `status`.

**On is a session choice, not a live tool check.** If another extension deactivates an `agent_*` tool, Hearth can withdraw the whole group without changing that choice. `--status` doesn't check or restore the active tools.

- `/alehouse-delegation --status reader` previews all five slots for new Agents of the `reader` role. It shows model, requested effort and resulting thinking level or a local routing problem. The preview uses this session's edits and Pi's current model registry and parent thinking. It doesn't check credentials, permissions or provider availability. Existing Agents keep their route.
- For an excluded role, the same command lists **all** its blocking tools. The overview shows up to three per role. `not registered` means Pi didn't list the tool, `inactive` means the parent didn't have it active, and `parent only` means it didn't qualify for children. The reasons come from startup, not a second check.

Neither `on` nor `--status` rereads the files; after editing YAML, use `/new`.

#### Inspect the saved settings, not this session's choices

`/alehouse-delegation settings` reads `<Pi agent directory>/alehouse.yaml` and, only with current Pi project trust, `<cwd>/.pi/alehouse.yaml` on demand. It opens no Owner and checks no live permissions. `--help` and unrecognized arguments don't read either file.

The text report ends with the absolute paths to the installed [configuration guide](settings/delegation.md), [JSON Schema](settings/alehouse.schema.json) and user `alehouse.yaml`, quoted as JSON strings. These paths appear even if the file is missing or invalid.

- **Text:** shows file presence, workspace trust and where each setting comes from, without instructions or guidelines. `+N more` means over 32 presets or 16 provider overrides. A section marked `invalid` can appear beside valid ones. Diagnostics give a location or a fixed reason, not the rejected input.
- **JSON:** `/alehouse-delegation settings --json` reports `{state, enabled, roles, preset?, rolePresets?}`, with sorted role names. `no_roles` means no roles are defined. `configured` describes saved delegation settings, not live readiness, tool availability, a usable model or authority. Only explicit role overrides appear in `rolePresets`. A display-only error such as a bad `ui.beerMugs` value doesn't invalidate delegation.

Unreadable files, invalid YAML or invalid delegation settings return only `{"state":"invalid_settings"}` in JSON; the text report says why.

No command form writes YAML. Edit `alehouse.yaml` or use the panel's [save review](../user/follow-agents.md#save-startup-defaults).

## When a name is taken

**Prompt templates:** Each plugin skips its own registration if Pi lists a template with the exact **unsuffixed** name at session start. For example, `alehouse-stats.md` stops Lantern from registering `/alehouse-stats`. Avoid names like `alehouse-stats:2.md`: if Pi assigns that name to an extension, the command runs even when you select the template row.

**Duplicate commands:** Use the full name Pi assigns, including any `:N` suffix. For example, if Lantern's entry is `/alehouse-stats:2`, use `/alehouse-stats:2 close`. A later registration can reassign that number to another extension in the same session and leave the picker out of date. Don't hard-code suffixes in scripts. Before use, query `get_commands` (RPC) or `pi.getCommands()` (extensions). Look for `source: "extension"` and check `sourceInfo` to identify the owner.

**Upgrading from an earlier preview?** `/alehouse NAME`, `/stats`, `/context` and `/cost` are now `/alehouse-NAME` with the same arguments. Update scripts first: Pi can send an old name to the model, and a prompt template may own it, so even `--help` can send a prompt.
