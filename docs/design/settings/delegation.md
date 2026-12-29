# Steward configuration guide

Steward routes new Agents in Pi 1.10.0. A **role** defines the job and tools.
A **preset** maps reasoning difficulty to a model and thinking effort. A
**mode** guides how the parent divides the work. `delegation.enabled`
controls whether delegation starts on (default `false`).

## Quick start

Type `/alehouse-` in Pi and select the **Steward** entry. Keep any `:N`
suffix in the commands below. Pi can send unknown commands to the model.

`/alehouse-delegation settings` shows saved values and their sources. The
last three lines locate this guide, the [JSON Schema](alehouse.schema.json)
and your user `alehouse.yaml`, even if the file is missing or invalid.
The paths are JSON strings, not shell arguments. Decode any escapes before use.

**Check `enabled` and workspace overrides before adding a role.** If
`enabled` is already `true`, adding the first runnable role can turn
delegation on at the next session start.

**Existing user file:** Keep Lantern's `ui`, the existing `defaultPreset`,
presets and `rolePresets` entries. Changing the default reroutes every role
that follows it. To use the example preset only for the new role, add the
role and preset, then add `summarizer: starter` under `delegation.models.rolePresets`.
Use a different preset name if `starter` is taken in either layer.

**New user file template:** Replace `ROLE_NAME` with a role ID such as
`summarizer` and each `MODEL_ID` with a [physical `provider/model`](#model-presets-and-routing)
from Pi. One model can fill all five slots. Omitting `effort` inherits parent
thinking; `configured` does not guarantee the model supports it.

```yaml
version: 1
delegation:
  enabled: false
  roles:
    ROLE_NAME:
      description: Summarize the supplied text
      instructions: Use only the text in the task. Return one sentence.
      tools: []
  models:
    defaultPreset: starter
    presets:
      starter:
        version: "1"
        slots:
          d1: { model: "MODEL_ID" } # provider/model
          d2: { model: "MODEL_ID" }
          d3: { model: "MODEL_ID" }
          d4: { model: "MODEL_ID" }
          d5: { model: "MODEL_ID" }
```

For this example with `summarizer` and no overrides,
`/alehouse-delegation settings --json` should report:

```json
{ "state": "configured", "enabled": false, "roles": ["summarizer"], "preset": "starter" }
```

After finishing active work, use `/new` to load edits, not `/reload`.
`/alehouse-delegation on` enables delegation for this session. `Alt+A` shows
Agents and Runs. `/alehouse-delegation off` hides the parent tools and is
refused while work or unanswered questions remain.

## Configuration files

Precedence: packaged defaults → user → trusted workspace.

- **User:** `<Pi agent directory>/alehouse.yaml`, normally `~/.pi/agent/alehouse.yaml`.
  Pi's `--agent-dir` or `PI_CODING_AGENT_DIR` can change the directory. Steward
  and Lantern share this file. It requires integer `version: 1`; `delegation`
  and `ui` are optional.
- **Workspace:** `<Pi cwd>/.pi/alehouse.yaml`, not the nearest Git root.
  Pi can trust a directory without prompting. Steward skips the workspace
  file when trust is withheld. `pi --no-approve` withholds trust for that
  invocation only.

The two files must be distinct regular files of at most 1 MiB each. Steward
can read a symlink to a user file. A trusted workspace path must be free of
symlinks, including the working directory and `.pi`.

Under `delegation`, a trusted workspace may set `enabled`, `mode`, `childSkills`,
`models.defaultPreset` and `models.presets`. A same-name preset replaces the
**entire** user preset, including efforts, even for a role with its own preset.
The report lists preset names and sources, not slot contents. Check the
selected definition for the actual models. `roles`, `modes`, `capacity` and
`models.rolePresets` are user-only, even when empty.

## Roles and tools

`delegation.roles` defines up to 16 roles for `agent_spawn`. IDs match
`^[a-z][a-z0-9-]{0,23}$`; `constructor` and `prototype` are reserved.
Each role requires a one-line `description`, inline `instructions` (not a
file or template) and an explicit `tools` list.

- `tools: []` leaves only `tell_parent` and `ask_parent`. Never list these
  or parent tools such as `agent_spawn`.
- For file inspection, common Pi tools are `read`, `grep`, `find` and `ls`.
  `edit` and `write` modify files; `bash` executes commands. Only active
  parent tools that the child can load from the same source qualify. MCP
  tools and extensions passed with `-e` stay with the parent.
- Tool lists are not permission policies or sandboxes. Children load installed
  extensions except Alehouse's own plugins. `delegation.childSkills: false`
  disables child skill discovery (default `true`).

## Modes

`delegation.mode` selects work guidance, not permissions. Steward ships
`manual` (delegate on request), `lead` (default: keep core work and delegate
independent tasks) and `supervisor` (delegate hands-on work and integrate
results). No mode turns delegation off.

A user `delegation.modes` map of `name: { guideline: "..." }` replaces all
packaged modes. Select a defined mode if the map omits `lead`. The originals
are in the installed package's `lib/packages/steward/defaults.yaml`.

## Model presets and routing

Under `delegation.models`, each role uses its `rolePresets` entry or else
`defaultPreset`. For example, `rolePresets: { summarizer: quick }` selects
`quick` for that role without changing the default. Every role needs a route
even while Off. A workspace-only preset won't resolve outside that workspace.

Each `presets` entry needs a **string** `version` and exactly `slots.d1`
through `d5`. Preset names match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`;
`on`, `off`, `settings`, `constructor` and `prototype` are reserved.

The parent chooses `reasoning_difficulty` from 1 (mechanical)
to 5 (first-principles reasoning). The matching slot determines the route.
There is no fallback. Reusing an Agent preserves its role, model and effort.

- **`model`:** join the `provider` and `model` columns of `pi --offline --list-models`
  with `/`, keeping nested IDs intact. `--offline` disables Pi startup networking,
  not extension network access. The listing doesn't flag virtual models. Check
  the provider or extension definition: models with API `pi-virtual` route per
  request and cannot be pinned to an Agent. Pi's `--models` scope doesn't limit Agents.
- **`effort`:** omitted or `inherit` follows parent thinking, rounding up to
  the next supported level or capping at the highest. It never switches thinking
  on or off. Fixed levels (`off`, `minimal`, `low`, `medium`, `high`, `xhigh`,
  `max`) require exact support. The listing's `thinking` column is yes/no,
  not a list of levels. For an Off-only model with a thinking parent, set
  `effort: "off"` in each affected slot, not a suffix on the model ID.

In fullscreen Pi, `Alt+S` opens the Delegation panel to change the mode and
slots for new Agents. If any offered role lacks a `rolePresets` entry,
you can change the default preset there or with `/alehouse-delegation NAME`.
Resume and `/tree` can restore that preset name for the active branch. `/new`
starts from YAML. Session choices do not edit YAML without a separate save review.

## Capacity

`delegation.capacity` sets limits for one Owner (the delegation runtime of a
Pi session), not an account. Limits are positive safe integers and take effect
in a new session.

| Key                      | Default | Limit                                                   |
| ------------------------ | ------- | ------------------------------------------------------- |
| `concurrencyPerProvider` | `4`     | Concurrent executions across models of one provider     |
| `byProvider`             | `{}`    | Overrides by exact, case-sensitive provider ID          |
| `maxResidentAgents`      | `16`    | Resident Agents including idle and queued Agents (1–16) |
| `maxQueuedRuns`          | `16`    | Runs waiting for capacity or dependencies               |

## Validation and troubleshooting

**Which roles passed the startup check?** `/alehouse-delegation --status`
shows their current presets, even while delegation is Off. For an excluded
role, check its [tools and their sources](#roles-and-tools). The listed tools
were missing from Pi's registry, inactive in the parent or available only to
the parent at startup. On is a session choice, not proof that the `agent_*`
tools are still active.

For the example above, `/alehouse-delegation --status summarizer` previews
`d1`–`d5` for a new Agent. Each row shows the model, effort and resulting
thinking level or a routing problem. This uses Pi's current local registry,
not a provider request. For an excluded role, the command lists all blocking
tools instead of previewing slots.

**What is saved?** `settings` and `settings --json` inspect disk, not the
current session. If the session started without roles or with invalid settings,
fixing the file changes the report right away. Neither `--status` nor `on`
loads the edits. Use `/new` when you're ready to switch. Neither report
verifies credentials or permissions.

| Result                               | Check                                                                                   |
| ------------------------------------ | --------------------------------------------------------------------------------------- |
| `no_roles`                           | User path and `delegation.roles`. Installing Steward doesn't create roles.              |
| `invalid_settings`                   | Check file paths and readability, then the text report for YAML or routing errors.      |
| `configured` but delegation not open | `/alehouse-delegation --status` explains startup issues. Use `/new` to load YAML edits. |
| `PRESET_MODEL_UNAVAILABLE`           | Exact physical model ID in the selected preset and slot.                                |
| `THINKING_INCOMPATIBLE`              | Parent thinking and the slot's supported effort levels.                                 |
| `QUEUE_FULL`                         | Waiting Runs. A full queue rejects new work even if another provider is idle.           |

## JSON Schema

[alehouse.schema.json](alehouse.schema.json) is the offline draft-07 schema.
Use the root for user settings and `#/definitions/workspace` for the overlay.
Validate parsed values without coercion or inserting defaults. Steward checks
references after resolving both layers.

Each file is one UTF-8 YAML 1.2 document with unique string keys. Anchors,
aliases, merge keys, explicit tags and unknown fields are invalid. Quote
names that YAML would parse as numbers, booleans or null.
