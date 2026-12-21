# Alehouse slash commands

Submit `/alehouse` to list Alehouse commands available in this Pi session. The direct commands remain usable. Pass `--help` **by itself** to a direct `/alehouse-NAME` command below to see its syntax without opening a panel, reading settings or starting an action. Try `/alehouse-delegation --help`.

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
| Lantern          | `context`, `cost`, `stats` | `/context`, `/cost`, `/stats` | Observe this session. `/stats footer` prints a read-only report of `ui.footer` and `ui.borderLabels`.  |

In fullscreen, `/cost` pins Cost without taking focus. `/cost close` or `/alehouse cost close` unpins it even when hidden. With either entry, `--help` or any argument other than `close` shows usage without changing focus, opening or closing the panel, or printing a cost summary.

Each plugin contributes to the same `/alehouse` list. Hearth and Joinery are libraries, not plugins; neither they nor shared helpers register commands on their own. [Install the prebuilt plugins](products.md#pack-and-install-locally) from verified local tarballs.

## Control and inspect delegation

### /alehouse-delegation

- **No argument:** `/alehouse-delegation` or `/alehouse delegation` opens the [Delegation panel](interface.md#delegation-panel) in fullscreen Pi when a plugin Owner is open and no dialog is pending. If an Owner is open but the panel cannot open, the command prints the current session choice and preset names.
- **On/Off:** `/alehouse-delegation on` enables delegation for this session. `/alehouse-delegation off` hides the `agent_*` tools until you turn delegation on again. Off is refused while any task is running, queued, finishing or waiting for an answer. Wait or stop active work in Agent Detail (`Alt+A`). For pending questions, ask the parent to answer (`agent_answer`) or release the Agent (`agent_kill`).
- **Preset:** `/alehouse-delegation NAME` routes new Agents of roles without their own [role preset](routing.md#role-presets) through the named preset for the rest of this session; it does not turn delegation on. Running and idle Agents keep the model they were admitted with.
- **Session choices:** Pi remembers the [selected preset name](contract-steward.md#session-preset) on this branch for resume, not On/Off. The command never writes YAML. New sessions, forks and clones start from `alehouse.yaml`. To carry choices to a new session, use Steward's [session handoff](contract-steward.md#session-handoff) (for example from a `/clear` in your own extension). Session choices need an open plugin Owner, which opens only if at least one configured role can run in this session. If no Owner opened, the command reports that delegation is not open or that no saved role can run here.
- **Inspect saved settings:** `/alehouse-delegation settings` (or `/alehouse delegation settings`) reads `<Pi agent directory>/alehouse.yaml` and, only with current Pi project trust, `<cwd>/.pi/alehouse.yaml` on demand without opening an Owner or checking live permissions. It prints a read-only multi-line report showing file presence, workspace trust status, `enabled`, `mode`, mode names in settings order (never guidelines), `childSkills`, sorted role names (never instructions), `defaultPreset`, `rolePresets`, preset names, `capacity`, `ui.beerMugs`, each field's source layer, and the user file path to edit. Invalid YAML shows only the line/column prefix or fixed field validation reason, never raw input values. `--help` and unrecognized arguments do not read either file.
- **Machine-readable status:** `/alehouse-delegation settings --json` reports `{state, enabled, roles, preset?, rolePresets?}` (`state` is `no_roles` or `configured`), or only `{"state":"invalid_settings"}` on unreadable or invalid settings (including a starting mode that names no defined mode, an undefined effective default, a role with neither a role preset nor a default, a role preset for an undefined role, or one naming an undefined preset). `configured` describes saved settings, not live readiness, a usable model or authority.

To change startup defaults, edit `alehouse.yaml` directly or use the fullscreen Delegation panel's [separate `G`/`W` save review](interface.md#save-startup-defaults) for mode, default preset and changed slots. No command form writes YAML itself. Steward reads the saved values when the next Owner opens.

## Naming and ownership

Keep the existing `/alehouse-*` names. In Pi, Steward owns Delegation (`/alehouse-delegation`) and Lantern owns `/stats`, `/context` and `/cost`; neither depends on the other. Steward's explicit `@pi-alehouse/steward/host` entry supplies model tools and a `shutdown()` method, not slash commands.

Only commands contributed by their owning Alehouse module belong in `/alehouse`. Do not list placeholders for uninstalled plugins or turn unrelated shortcuts into subcommands. When adding a command, identify its owning product, its no-argument behavior, and whether it reads, changes the session or writes a file. Add it here and to the owning package's tests.
