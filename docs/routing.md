# Delegation mode, presets, roles and capacity

Choose **a mode** for how the parent model divides work, **a preset** for which
models new Agents use (optionally [per role](#role-presets)), **roles** for
instructions and tool lists, and optional **Owner capacity** limits. None of these settings changes the parent Pi model or
grants a permission.

In Pi, [Steward plugin delegation](contract-steward.md#plugin-installation-target)
and [`@pi-alehouse/steward/host`](contract-steward.md#explicit-host-integration)
read one `alehouse.yaml` snapshot per Owner. Edit the file directly to change
startup defaults for the next Owner, or use the plugin's separate
[fullscreen save review](interface.md#save-startup-defaults) for mode, default
preset and changed preset slots. Sessions
start [Off](#off) unless the file sets `delegation.enabled: true`; spawning an
Agent requires at least one [role](#agent-roles) and a preset for each role.

For a first setup, combine [a model preset](#model-presets) and
[a role](#agent-roles) in the same `delegation` map in
`<Pi agent directory>/alehouse.yaml`. Replace the example model IDs with
physical models in your Pi registry. Run `/alehouse-delegation settings` to
check the saved role names, presets and source layers. This does not test
models or tools, or open delegation in the current session.

With plugin delegation open, the [Delegation panel](interface.md#delegation-panel)
(`Alt+S`, fullscreen only) changes this session's mode, default preset and
slot models and efforts, and turns delegation on or off. The
[`/alehouse-delegation`](commands.md#alehouse-delegation) command can turn
delegation on or off or select a default preset without the panel. These
choices start from the snapshot, apply to new Agents only and do not write
settings. The Owner's offered roles stay fixed. The explicit host entry has no
session choices.

If every offered role has a [role preset](#role-presets), Steward skips default
preset selection and restoration. You can still edit the slots of those presets.
Otherwise `pi -c`, `/resume` and `/tree` restore the [default preset chosen on that
branch](contract-steward.md#session-preset) by name. Choose the YAML default
again to clear the override. A removed preset falls back to that default.
Resume takes On/Off, mode and slots from fresh YAML; `/tree` leaves these
session choices alone. `/new`, fork and clone start from YAML; only a new
session started through Steward's [session handoff](contract-steward.md#session-handoff)
keeps the previous choices.

[Documentation home](README.md) · [Agents, tasks and sessions](orchestration.md)

## Delegation mode

The mode says how the parent organizes work with Agents. Only the parent can
start, assign, steer and stop Agent work, so it always drives: it splits the
task, sets the boundaries and integrates the results. Modes differ in who
decides to delegate and how much hands-on work the parent keeps. Each mode is a
name and a one-line guideline for the parent model. Steward ships three, least
to most handed off, in its packaged `defaults.yaml`:

| Mode       | Guidance for the parent model                                                                                                                                         |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manual     | Assign work only when you ask; suggest delegation when useful and collect existing work.                                                                              |
| Lead       | Own key decisions and core hands-on work while Agents run; hand off independent pieces that take longer to do than to explain, then check and integrate results.      |
| Supervisor | Delegate hands-on work rather than doing it yourself; delegate discovery when scope is unclear, run parallel tasks, iterate when context helps, check and synthesize. |

Lead (the default) keeps working on its own part while Agents run, then checks
and integrates their results.

To use your own modes, define the user-only `delegation.modes` map. It replaces
the packaged modes whole, in your order; copy any packaged mode you want to
keep from `defaults.yaml` in the installed Steward package
(`lib/packages/steward/defaults.yaml`). `delegation.mode` picks the mode a
session starts in, from the user or trusted workspace file; set it when your
modes have no `lead`. A `delegation.mode` that names no defined mode makes the
settings invalid: choose a defined mode, or define that mode under
`delegation.modes` with the packaged ones you still use.

```yaml
delegation:
  mode: review-first
  modes:
    solo:
      guideline: Do the work yourself; start Agent work only when the user asks for it.
    review-first:
      guideline: Do the work yourself, then hand each finished change to an Agent for review.
```

The parent model receives the current mode's guideline with `agent_spawn`: the
snapshot's mode, or this session's choice in the plugin. Before the parent's
next turn Pi updates or rebuilds the system prompt, depending on the provider.
This is guidance, not a permission gate: no mode blocks `agent_spawn`. Use [Off](#off) to prevent new Agent work.

## Off

`delegation.enabled` sets whether a session starts with delegation on; it
defaults to `false`. Off is distinct from any mode, such as Manual, and from
Pi's `off` thinking level. `on`, `off` and `settings` are not preset names, and
`on` and `off` are not mode names.

If at least one configured role can run here, plugin delegation opens the
Owner whether delegation starts on or Off. While delegation is Off, the
whole `agent_*` tool group is hidden and the Owner admits
no new work, answers or messages. The
[Delegation panel](interface.md#delegation-panel) shows Off as the first stop of
its mode slider: choose a mode to turn delegation on for the session, Off to
turn it off, or press `O` to switch; `/alehouse-delegation on` and `off` do the
same. Off is refused while any task is running, queued, finishing or waiting for
an answer. Unread results wait until delegation is on again. Choosing a preset
does not turn delegation on.

`@pi-alehouse/steward/host` has no session switch. With valid settings it
returns `{ state: "no_roles" }` for an empty or missing role map, otherwise
`{ state: "off" }` when `enabled` is false. Neither opens an Owner.

A workspace may set `enabled` either way. The panel never saves On/Off;
edit `delegation.enabled` in YAML to change how sessions start. To stop offering
a role, remove it from `delegation.roles`; every listed role needs a preset.

## Model presets

A preset assigns one exact, host-registered **physical** `provider/model` and
one [effort policy](#effort) per slot (`d1` through `d5`). A model
can serve several slots. Virtual models (`pi-virtual`) can be used by the
parent, never for Agent slots, and there is no fallback model. If new work
reports `PRESET_MODEL_UNAVAILABLE`, check the exact ID against your Pi registry
(`pi --list-models`); Pi's model scope (`enabledModels`, `--models`) does not
limit slots. For `THINKING_INCOMPATIBLE`, check the
slot's [effort policy](#effort). A valid preset selection does not verify
credentials or remote availability.

The route is fixed when a new Agent is admitted. Existing Agents, including
queued and idle ones, keep their model, resolved effort and difficulty when
reused. Spawn a new Agent to change the route or the role. The parent model can
choose a configured role and a difficulty, never a model or effort. In the
plugin, the user can choose another default preset, or another model or effort
for a slot, for the rest of the session; only Agents admitted afterwards use
it.

In `alehouse.yaml`, define presets under `delegation.models.presets` and select
one with `delegation.models.defaultPreset` for roles without their own preset.
A trusted workspace can replace a same-name user preset **in full**, including
its version and all five slots. This also changes what a user-only
[role preset](#role-presets) of that name routes to. An omitted effort in the
replacement means `inherit`, not the user file's effort.

Preset names match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` (`on`, `off`,
`settings`, `constructor` and `prototype` are reserved); each preset needs a
nonempty `version` string (up to 64 UTF-16 units) and all five `slots`
(`d1`–`d5`). See the
[annotated example](design/settings/alehouse.example.yaml) and
[`docs/design/settings/README.md`](design/settings/README.md):

```yaml
version: 1
delegation:
  enabled: true # Start each session with delegation on.
  models:
    defaultPreset: local-team
    presets:
      local-team:
        version: "1"
        slots:
          d1: { model: example-provider/example-small, effort: off }
          d2: { model: example-provider/example-small }
          d3: { model: example-provider/example-medium, effort: inherit }
          d4: { model: example-provider/example-large, effort: high }
          d5: { model: example-provider/example-large, effort: high }
```

## Role presets

To route roles differently, map role IDs to preset names in the user-only
`delegation.models.rolePresets`. A role without an entry uses
`defaultPreset`, which may be left out only when every role has an entry. For
example, a scout can use a small, fast preset while other roles use the
default. With `scout` defined under `roles` and `quick` defined alongside
`local-team` under `presets`, merge this fragment into the user file's
`delegation.models` map, keeping `defaultPreset` and `presets`:

```yaml
rolePresets:
  scout: quick
```

Each key must name a role in `delegation.roles` and each value a defined
preset, or the saved settings are invalid. At most 16 entries are
allowed. Any `rolePresets` key in trusted workspace YAML (even `{}`) is
invalid; a workspace may still change `defaultPreset`, which roles without an
entry follow. [`/alehouse-delegation settings`](commands.md#alehouse-delegation)
lists the explicit choices. An unavailable slot in a role preset does not fall
back to the default preset.

## Difficulty

Rate the reasoning, not the task kind, workload, cost, strictness, blockers or
queueing. The slot number matches the parent model's `reasoning_difficulty`.

| Slot | Reasoning needed                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `d1` | Mechanical or already specified.                                                                                                                 |
| `d2` | Clear path in a narrow scope.                                                                                                                    |
| `d3` | Multiple reasoning steps within clear boundaries.                                                                                                |
| `d4` | Cross-component constraints or competing hypotheses within known patterns.                                                                       |
| `d5` | First-principles design or proof (coupled invariants or interleavings, elusive causes, unstated cross-system semantics), or a reasoning impasse. |

An Agent's difficulty is fixed at spawn. Use a new Agent if follow-up work
needs a different difficulty.

## Effort

Set `effort` to `inherit` (the default when omitted), or to a fixed Pi level:
`off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. A fixed level must be
supported exactly by that model; it does not require or follow parent thinking.
A parent using `off` can still allocate a reasoning-only model when the slot
uses a fixed level such as `high`.

### Automatic inherited thinking

1. Use the parent's exact thinking level if the slot's model supports it.
2. If the parent is `off` and the model does not support `off`, fail rather
   than turn thinking on.
3. For an unsupported enabled level, use the next higher supported enabled
   level in `minimal < low < medium < high < xhigh < max`. If none is higher,
   use the highest supported enabled level. If none is enabled, fail rather
   than turn thinking off.

For a model supporting `low`, `high` and `max`, an inherited `medium` becomes
`high`. If a model supports only `off`, it cannot inherit an enabled level:
choose fixed `effort: "off"` if that is intentional. Empty or unrecognized
capability metadata is not evidence of `off` support.

## Owner capacity

Steward reads optional `delegation.capacity` from `<agentDir>/alehouse.yaml`
when opening an Owner (in plugin delegation and `@pi-alehouse/steward/host`), and
validates it during [`/alehouse-delegation settings`](commands.md#alehouse-delegation). For
example, to limit one provider and lower the resident Agent cap:

```yaml
version: 1
delegation:
  capacity:
    byProvider:
      example-provider: 2
    maxResidentAgents: 8
```

| Key                      | What it limits                                                | Default |
| ------------------------ | ------------------------------------------------------------- | ------- |
| `concurrencyPerProvider` | Concurrent execution slots per provider per Owner             | `4`     |
| `byProvider`             | Overrides by exact, case-sensitive provider ID                | `{}`    |
| `maxResidentAgents`      | Resident Agent reservations, including idle and queued Agents | `16`    |
| `maxQueuedRuns`          | Runs waiting in the Owner's queue, including dependency waits | `16`    |

A full queue refuses every new Run (`QUEUE_FULL`), even one that could start
immediately on an idle provider; already-admitted work continues to start.
Limits must be positive safe integers, and model-facing Steward restricts
`maxResidentAgents` to `1..16`. There is no account or model matching in
`byProvider`.

`delegation.capacity` is **user-only**: any `delegation.capacity` key in a
trusted workspace `.pi/alehouse.yaml` (even `{}`) is rejected. Untrusted
workspace files are not read. In a trusted workspace the `cwd`, `.pi` directory
and YAML file must be symlink-free. Capacity is fixed for the lifetime of the
opened Owner; editing `alehouse.yaml` does not resize a live Owner.

## Agent roles

Define roles in `delegation.roles` in `<agentDir>/alehouse.yaml`. Plugin
delegation and `@pi-alehouse/steward/host` open no Owner when the role map is
missing or empty; [`/alehouse-delegation settings`](commands.md#alehouse-delegation) reports
sorted role names without starting work. Steward ships no default role
catalogue, seed or role writer.

Each entry is keyed by the role ID used in `agent_spawn.role`. Choose a name
matching `^[a-z][a-z0-9-]{0,23}$` and avoid reserved keys such as `constructor`
and `prototype`. Supply a one-line `description` (up to 160 UTF-16
units), literal inline `instructions` (up to 8192 UTF-16 units) and an exact
`tools` list (which may be empty). Every child also has `tell_parent` and
`ask_parent`; a role does not list them, nor a parent tool such as
`agent_spawn`. You can define up to 16 roles. List each tool at most once (up
to 64), naming any tool the parent session has: Pi's own (`read`, `bash`,
`edit`, `write`, `grep`, `find`, `ls`) or one an installed extension
registers, such as `web_search`. A name has 1–64 letters, digits, underscores
or hyphens.

Merge this fragment into the user file's `delegation` map, alongside
[`models` above](#model-presets). The role needs that default preset or a
[role preset](#role-presets); `roles` alone is not a valid setup.

```yaml
roles:
  file-review:
    description: Review a specified file without edits
    instructions: |
      Report findings with file and line references.
      Separate confirmed defects from open questions.
    tools: [read]
```

A valid YAML tool list is a request, not a guarantee that the active runtime
supplies every tool. [Plugin delegation](contract-steward.md#plugin-installation-target)
checks each requested tool's source and active status in the parent at startup.
Even for an offered role, the child must get each tool from the same source
as the parent or it cannot start. `@pi-alehouse/steward/host` delegates tool
provisioning and any required guards to the host, which can declare its
`supportedTools`. See [security](security.md).

Any `delegation.roles` key in trusted workspace YAML (even `{}`) is invalid.
The Owner snapshots its roles at opening, and Agents keep their admitted role
across follow-up tasks.
