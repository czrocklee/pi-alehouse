# Alehouse slash commands

Type `/alehouse-` in Pi and look for **Lantern** or **Steward** in the picker description. On an Alehouse command, `--help` **by itself** shows usage without opening a panel, reading settings or starting an action. On a prompt template, even `--help` can send a prompt to the model.

**Prompt templates:** Each plugin skips its own registration if Pi lists a template with the exact **unsuffixed** name at session start. For example, `alehouse-stats.md` stops Lantern from registering `/alehouse-stats`. Avoid names like `alehouse-stats:2.md`: if Pi assigns that name to an extension, the command runs even when you select the template row.

**Duplicate commands:** Use the full name Pi assigns, including any `:N` suffix. For example, if Lantern's entry is `/alehouse-stats:2`, use `/alehouse-stats:2 close`. A later registration can reassign that number to another extension in the same session and leave the picker out of date. Don't hard-code suffixes in scripts. Before use, query `get_commands` (RPC) or `pi.getCommands()` (extensions). Look for `source: "extension"` and check `sourceInfo` to identify the owner.

**Upgrading from an earlier preview?** Update shortcuts and scripts before running them. Alehouse no longer registers `/alehouse`, `/stats`, `/context` or `/cost`. Other extensions or prompt templates may own those names, and Pi can send unrecognized input to the model. Replace `/alehouse NAME` with `/alehouse-NAME` and keep the arguments. For example, both `/stats footer` and `/alehouse stats footer` become `/alehouse-stats footer`.

## Shipped plugin commands

| Plugin  | Command                                        | Purpose                                             |
| ------- | ---------------------------------------------- | --------------------------------------------------- |
| Lantern | [`/alehouse-stats`](#alehouse-stats)           | Inspect session activity or saved display settings. |
| Lantern | [`/alehouse-context`](#alehouse-context)       | Estimate context occupancy.                         |
| Lantern | [`/alehouse-cost`](#alehouse-cost)             | Inspect usage by model.                             |
| Steward | [`/alehouse-delegation`](#alehouse-delegation) | Manage delegation; inspect routes and settings.     |

[Install either or both plugins](products.md#pack-and-install-locally) from verified local tarballs. Hearth and Joinery are libraries; neither they nor shared helpers register commands on their own.

## Monitor the session

Lantern opens [panels](interface.md) in fullscreen Pi and prints text summaries in regular mode. Add `close` to any Lantern command (for example, `/alehouse-cost close`) to unpin even a hidden panel. Closing an absent panel does nothing. `--help` and invalid arguments show only usage, leaving panels and focus unchanged.

### /alehouse-stats

Inspect session activity, timing and errors. In fullscreen, the command opens or focuses Stats. If Stats already has the keyboard, the command closes it.

`/alehouse-stats footer` reads the saved footer, panel label placement and usage colors. It reports their sources without changing the running session.

### /alehouse-context

Inspect the estimated contents of the main session's context. In fullscreen, Context requests keyboard focus.

### /alehouse-cost

Inspect the cost and tokens Pi recorded for this session, grouped by model. In fullscreen, the command pins **Usage · estimated cost** without taking keyboard focus. Running it again keeps the panel pinned.

## Control and inspect delegation

### /alehouse-delegation

- **No argument:** `/alehouse-delegation` opens the [Delegation panel](interface.md#delegation-panel) in fullscreen Pi when a plugin Owner is open and no dialog is pending. If an Owner is open but the panel cannot open, the command prints the mode and preset names, plus the default preset if any offered role uses it. You can still use the command to change session choices.
- **On/Off:** `/alehouse-delegation on` enables delegation for this session. `/alehouse-delegation off` hides the `agent_*` tools until you turn delegation on again. Off is refused while any task is running, queued, finishing or waiting for an answer. Wait or stop active work in Agent Detail (`Alt+A`). For pending questions, ask the parent to answer (`agent_answer`) or release the Agent (`agent_kill`).
- **Preset:** `/alehouse-delegation NAME` routes new Agents of roles without their own [role preset](routing.md#role-presets) through the named preset for the rest of this session. If every offered role has its own preset, the command suggests no preset names and typing a known one explains why nothing changes. Choosing a preset never turns delegation on or reroutes existing Agents.
- **Session choices:** Pi remembers the [selected preset name](contract-steward.md#session-preset) on this branch for resume, not On/Off. The command never writes YAML. New sessions, forks and clones start from `alehouse.yaml`. To carry choices to a new session, use Steward's [session handoff](contract-steward.md#session-handoff) (for example from a `/clear` in your own extension). Session choices need an open plugin Owner.

#### Inspect this session's roles and routes

`/alehouse-delegation --status` shows which roles passed the [startup tool check](design/settings/delegation.md#roles-and-tools), their current presets and why other roles were excluded. It works in regular and fullscreen Pi, even while delegation is Off. `status` without the dashes still selects a preset named `status`.

**On is a session choice, not a live tool check.** If another extension deactivates an `agent_*` tool, Hearth can withdraw the whole group without changing that choice. `--status` doesn't check or restore the active tools.

- `/alehouse-delegation --status reader` previews all five slots for new Agents of the `reader` role. It shows model, requested effort and resulting thinking level or a local routing problem. The preview uses this session's edits and Pi's current model registry and parent thinking. It doesn't check credentials, permissions or provider availability. Existing Agents keep their route.
- For an excluded role, the same command lists **all** its blocking tools. The overview shows up to three per role. `not registered` means Pi didn't list the tool, `inactive` means the parent didn't have it active, and `parent only` means it didn't qualify for children. The reasons come from startup, not a second check.

**`settings --json` says `configured`, but `on` doesn't work?** The settings report reads the files as they are now. `--status` and `Alt+S` can tell you why delegation stayed closed at startup: no roles were configured, Steward couldn't read or validate the settings, or no role passed the tool check. After editing YAML, use `/new` to load it. Neither `on` nor `--status` rereads the files.

#### Inspect the saved settings, not this session's choices

`/alehouse-delegation settings` reads `<Pi agent directory>/alehouse.yaml` and, only with current Pi project trust, `<cwd>/.pi/alehouse.yaml` on demand. Neither report opens an Owner or checks live permissions. `--help` and unrecognized arguments do not read either file.

The text report ends with the absolute paths to the installed [configuration guide](design/settings/delegation.md), [JSON Schema](design/settings/alehouse.schema.json) and user `alehouse.yaml`, quoted as JSON strings. These paths appear even if the file is missing or invalid.

- **Text:** Check file presence, workspace trust and where each setting comes from. The report lists `enabled`, `mode`, mode names in settings order, `childSkills`, sorted role names, `defaultPreset`, `rolePresets`, preset names, `capacity`, `ui.beerMugs` and both [usage color groups](design/settings/README.md#usage-colors). It omits instructions and guidelines. `+N more` means the list exceeded 32 presets or 16 provider overrides. A section marked `invalid` can appear alongside valid settings. Diagnostics give a location or a fixed reason, not the rejected input.
- **JSON:** `/alehouse-delegation settings --json` reports `{state, enabled, roles, preset?, rolePresets?}`. `no_roles` means no roles are defined. `configured` describes saved delegation settings, not live readiness, tool availability, a usable model or authority. Only explicit role overrides appear in `rolePresets`. A display-only error such as a bad `ui.beerMugs` value does not invalidate delegation.

Unreadable files, invalid YAML or invalid delegation settings return only `{"state":"invalid_settings"}` in JSON. Check the text report for an undefined starting mode or default preset, a role without a route, or a role preset referring to an undefined role or preset.

To change startup defaults, edit `alehouse.yaml` directly or use the fullscreen Delegation panel's [separate `G`/`W` save review](interface.md#save-startup-defaults) for mode, default preset and changed slots. No command form writes YAML itself. Steward reads the saved values when the next Owner opens.

## Naming and ownership

Register each command once, as `/alehouse-NAME` in the plugin that owns it. Do not add bare aliases or a shared dispatcher. Keep panel labels plain, such as **Stats** and **Delegation**. Steward's explicit `@pi-alehouse/steward/host` entry supplies model tools and a `shutdown()` method, not slash commands.

When adding a command, document its owner, no-argument behavior and effects on the session or saved files here. Cover those effects in the owning package's tests.
