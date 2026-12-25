# Alehouse slash commands

Check Pi's command picker first: a host command or prompt template can own the same name. If Alehouse provides `/alehouse`, submit it to list the available subcommands. You can also use each plugin's direct commands. Pass `--help` **by itself** to an Alehouse command to see its syntax without opening a panel, reading settings or starting an action. Try `/alehouse-delegation --help`.

## Discover commands

### /alehouse

- `/alehouse` or `/alehouse --help` prints a text list of the available subcommands. Neither form opens a view nor runs a subcommand, even when only one is available. An unknown name warns and shows the list.
- `/alehouse NAME [arguments]` runs the same handler as the corresponding direct command, with those arguments and the current Pi session. For example, `/alehouse delegation settings --json` invokes `/alehouse-delegation settings --json`, and `/alehouse stats footer` invokes `/stats footer` when Lantern is loaded. The command picker completes the first word after `/alehouse` with available subcommand names.
- The list combines commands contributed by the loaded Alehouse plugins (`src/commands/entry.ts`). It does not route arbitrary Pi commands or run external plugin handlers. If an extension or prompt template already owns `/alehouse`, Alehouse leaves that name alone; this does not disable direct commands.
- If two extensions register the same direct command (for example `/stats`), Pi can suffix both names. Use the exact command shown by Pi's picker; `/alehouse` omits the ambiguous entry rather than choosing a handler.
- In Pi, Steward leaves `/alehouse-delegation` and Lantern leaves `/context`, `/cost` or `/stats` to a same-name prompt template listed by Pi at session start. The affected subcommand is absent from `/alehouse`; names without conflicts remain available. If Pi cannot supply the command list, these plugins defer registration until a start with command discovery. They do not reclaim or unregister names for templates added later by `resources_discover`.

## Shipped plugin commands

| Installed plugin | `/alehouse` subcommands    | Direct commands               | What it does                                                                                           |
| ---------------- | -------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| Steward          | `delegation`               | `/alehouse-delegation`        | Open the Delegation panel, toggle `on`/`off`, choose a preset, or inspect saved settings (`settings`). |
| Lantern          | `context`, `cost`, `stats` | `/context`, `/cost`, `/stats` | Observe this session. `/stats footer` reports saved footer, label placement and usage colors.          |

In fullscreen, `/stats` opens or focuses Stats. If Stats already has the keyboard, `/stats` closes it. `/context` requests keyboard focus; `/cost` pins Cost without taking focus.

`/stats close`, `/context close` and `/cost close` unpin even a hidden panel and do nothing if it is absent. `--help` and invalid arguments show only usage, leaving panels and focus unchanged.

Each plugin contributes to the same `/alehouse` list. Hearth and Joinery are libraries, not plugins; neither they nor shared helpers register commands on their own. [Install the prebuilt plugins](products.md#pack-and-install-locally) from verified local tarballs.

## Control and inspect delegation

### /alehouse-delegation

- **No argument:** `/alehouse-delegation` or `/alehouse delegation` opens the [Delegation panel](interface.md#delegation-panel) in fullscreen Pi when a plugin Owner is open and no dialog is pending. If an Owner is open but the panel cannot open, the command prints the mode and preset names, plus the default preset if any offered role uses it.
- **On/Off:** `/alehouse-delegation on` enables delegation for this session. `/alehouse-delegation off` hides the `agent_*` tools until you turn delegation on again. Off is refused while any task is running, queued, finishing or waiting for an answer. Wait or stop active work in Agent Detail (`Alt+A`). For pending questions, ask the parent to answer (`agent_answer`) or release the Agent (`agent_kill`).
- **Preset:** `/alehouse-delegation NAME` routes new Agents of roles without their own [role preset](routing.md#role-presets) through the named preset for the rest of this session. If every offered role has its own preset, the command suggests no preset names and typing a known one explains why nothing changes. Choosing a preset never turns delegation on or reroutes existing Agents.
- **Session choices:** Pi remembers the [selected preset name](contract-steward.md#session-preset) on this branch for resume, not On/Off. The command never writes YAML. New sessions, forks and clones start from `alehouse.yaml`. To carry choices to a new session, use Steward's [session handoff](contract-steward.md#session-handoff) (for example from a `/clear` in your own extension). Session choices need an open plugin Owner, which opens only if at least one configured role can run in this session. If no Owner opened, the command reports that delegation is not open or that no saved role can run here.

#### Inspect the saved settings, not this session's choices

`/alehouse-delegation settings` (or `/alehouse delegation settings`) reads `<Pi agent directory>/alehouse.yaml` and, only with current Pi project trust, `<cwd>/.pi/alehouse.yaml` on demand. Neither report opens an Owner or checks live permissions. `--help` and unrecognized arguments do not read either file.

- **Text:** Check file presence, workspace trust, the user path to edit and where each setting comes from. The report lists `enabled`, `mode`, mode names in settings order, `childSkills`, sorted role names, `defaultPreset`, `rolePresets`, preset names, `capacity`, `ui.beerMugs` and both [usage color groups](design/settings/README.md#usage-colors). It omits instructions and guidelines. `+N more` means the list exceeded 32 presets or 16 provider overrides. A section marked `invalid` can appear alongside valid settings. Diagnostics give a location or a fixed reason, not the rejected input.
- **JSON:** `/alehouse-delegation settings --json` reports `{state, enabled, roles, preset?, rolePresets?}`. `no_roles` means no roles are defined. `configured` describes saved delegation settings, not live readiness, tool availability, a usable model or authority. Only explicit role overrides appear in `rolePresets`. A display-only error such as a bad `ui.beerMugs` value does not invalidate delegation.

Unreadable files, invalid YAML or invalid delegation settings return only `{"state":"invalid_settings"}` in JSON. Check the text report for an undefined starting mode or default preset, a role without a route, or a role preset referring to an undefined role or preset.

To change startup defaults, edit `alehouse.yaml` directly or use the fullscreen Delegation panel's [separate `G`/`W` save review](interface.md#save-startup-defaults) for mode, default preset and changed slots. No command form writes YAML itself. Steward reads the saved values when the next Owner opens.

## Naming and ownership

Keep the existing `/alehouse-*` names. In Pi, Steward owns Delegation (`/alehouse-delegation`) and Lantern owns `/stats`, `/context` and `/cost`; neither depends on the other. Steward's explicit `@pi-alehouse/steward/host` entry supplies model tools and a `shutdown()` method, not slash commands.

Only commands contributed by their owning Alehouse module belong in `/alehouse`. Do not list placeholders for uninstalled plugins or turn unrelated shortcuts into subcommands. When adding a command, identify its owning product, its no-argument behavior, and whether it reads, changes the session or writes a file. Add it here and to the owning package's tests.
