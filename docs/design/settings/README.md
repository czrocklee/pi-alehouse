# One Alehouse settings file

Edit `<Pi agent directory>/alehouse.yaml` (normally `~/.pi/agent/alehouse.yaml`, or under `PI_CODING_AGENT_DIR`). `version: 1` is a complete minimal file. For a [footer only](../../../examples/alehouse.yaml), add `ui.footer`. For delegation, run `/alehouse-delegation settings` in Pi to locate the installed [configuration guide](delegation.md), [JSON Schema](alehouse.schema.json) and user file. For more [routing options](../../routing.md), see the [annotated user example](alehouse.example.yaml). Replace example model IDs and check effort choices against your Pi registry. Every role needs a preset, even when delegation starts Off.

**Check the [workspace overlay](#workspace-overlay) before relying on user defaults.** Pi 1.10.0 can report a directory trusted without prompting. Its `.pi/alehouse.yaml` can turn delegation on or replace a preset, even one selected by a user-only role preset. Use `pi --no-approve` to withhold workspace settings for a session.

Inspect saved values in Pi with the plugin that owns them. Neither command applies edits or writes YAML:

- **Steward:** [`/alehouse-delegation settings`](../../commands.md#alehouse-delegation) shows the saved values and their sources. Add `--json` for `configured` or `no_roles`, `enabled`, sorted roles, the default preset if set and any explicit role presets. If the read fails or delegation settings are invalid, JSON reports only `{"state":"invalid_settings"}`. It never includes role instructions. `configured` does not mean the models or tools are available. [Plugin delegation](../../contract-steward.md#plugin-installation-target) and the [explicit host entry](../../contract-steward.md#explicit-host-integration) each take one snapshot per Owner; only the plugin offers a [gated save](#gated-writer-source).
- **Lantern:** `/alehouse-stats footer` shows the saved [footer recipe](../../joinery-footer.md), panel label placement and [usage colors](#usage-colors). Edits take effect at the next interactive session start.

Nothing watches the files or applies edits to a live Owner. See the [offline editor schema](alehouse.schema.json) for document shape and the [interface guide](../../interface.md) for session controls.

Hearth itself reads no YAML. Steward translates admitted settings into Hearth's session options: roles, capacity, router and policy (admission, whether the parent tools are offered, and the mode's guideline).

Steward also ships its own read-only `defaults.yaml` (in the installed package at `lib/packages/steward/defaults.yaml`) in the same format. It holds only `delegation.mode` and `delegation.modes`: the three packaged modes and the starting mode, `lead`. Steward checks it by the rules for a user file; if it is missing or invalid, delegation settings are invalid.

## User file and settings

No include tree, alternate extension, module list or project-root search. Settings never install an extension or enable a feature that is not loaded. Joinery receives presentation choices from its host and reads no YAML. The host owns permission policy.

**`delegation`** (plugin delegation and the explicit host helper apply `capacity`, `roles`, `mode`, `modes`, `models` and `childSkills` from one snapshot per Owner)

- `mode`: the mode a session starts in, a name from the effective `modes`. Default `lead`, from Steward's packaged defaults; set it when your `modes` have no `lead`. A workspace may pick any effective mode. Plugin delegation and the explicit host helper give the parent that mode's guideline; in the plugin, the session's current choice replaces it. No mode disables delegation.
- `modes`: user-only map from a mode name to `{ guideline }`, 1 to 16 entries, in the order the Delegation panel cycles them. It replaces the packaged `manual`, `lead` and `supervisor` whole; it never merges with them. A name is a lowercase letter and up to 23 lowercase letters, digits or hyphens. `on`, `off`, `constructor` and `prototype` are reserved. The guideline is one nonblank printable line of up to 1024 UTF-16 units: work guidance for the parent model, never a permission. See [delegation mode](../../routing.md#delegation-mode).
- `childSkills`: boolean, default `true`. Set `false` to suppress skill discovery in new child sessions. Plugin delegation and the explicit host helper pass the value from their startup snapshot. Discovery is not permission to read files.
- `models` and `capacity`: a YAML catalogue and limits for one Owner, described below. Neither changes the parent Pi model.
- `roles`: user-authored Agent role requests. `/alehouse-delegation settings` inspects role names on demand; plugin delegation and the explicit host helper read them at Owner open.

**`ui`**

- `beerMugs`: boolean, default `false` (arrows). Applied by Steward's plugin to its Subagents widget when it opens an Owner.
- `borderLabels`: boolean, default `true` (Inlaid); `false` means Inset. Applied to every Joinery panel in the process by Lantern at interactive session start and by Steward's plugin when it opens an Owner. An invalid value leaves the current one.
- `footer`: `false`, or an ordered recipe with `left` and `right` lists. User-only; uses the [existing parts and fitting rules](../../joinery-footer.md#compose-a-row). If omitted or `false`, Lantern leaves Pi's footer alone.

### Usage colors

In **user** `alehouse.yaml`, set either group under `ui` to change the colors of known percentages. Both groups and all fields are optional. These are the defaults:

```yaml
version: 1
ui:
  contextUsage:
    warningAt: 70
    criticalAt: 90
    colors: { normal: success, warning: warning, critical: error }
  cacheHitRate:
    warningBelow: 95
    criticalBelow: 90
    colors: { normal: success, warning: warning, critical: error }
```

- **Context occupancy** reaches warning at 70% and critical at 90%. Set `warningAt` lower than `criticalAt`.
- **Cache-read share** reaches warning below 95% and critical below 90%. Exactly 90% is a warning; exactly 95% is normal. Set `warningBelow` higher than `criticalBelow`.

Thresholds are integers from 0 through 100. The order must hold after filling in omitted fields. The unrounded percentage sets the level, with critical taking precedence. `colors` changes only how each level looks, not its priority or how unknowns appear. Omitted colors keep their defaults.

Each color in either group accepts:

- **Pi theme:** `success`, `text`, `dim`, `muted`, `accent`, `warning` or `error`.
- **Base16:** `base00` through `base0F` (also `base0a` through `base0f`), or a lowercase alias: `black` = `base00`, `white` = `base07`, `red` = `base08`, `orange` = `base09`, `yellow` = `base0A`, `green` = `base0B`, `cyan` = `base0C`, `blue` = `base0D`, `purple` or `magenta` = `base0E`, `brown` = `base0F`.
- **sRGB:** quote `'#RRGGBB'` or `'#RGB'`, for example `colors: { normal: '#0cf' }`. An unquoted `#` starts a YAML comment. Pi uses the requested color in truecolor mode and an approximation in 256-color mode.

Base16 uses the **terminal palette**, not private Pi theme variables. The extended layout maps `base00` through `base0F` to indices `0, 18, 19, 8, 20, 7, 21, 15, 1, 16, 3, 2, 6, 4, 5, 17` in order. Not every terminal assigns `orange` to 16 and `brown` to 17. For example, xterm's default index 16 is black. Use hex for a specific shade.

The [optional `alehouse-base16-terminal` theme](../../products.md#optional-pi-theme-alehouse-base16-terminal) uses this same layout for Pi's interface. You can use Base16 slots and aliases with any Pi theme: `yellow` always selects index 3, while `warning` follows the selected theme.

For example, add `colors: { normal: cyan, warning: orange, critical: red }` under `contextUsage` or `cacheHitRate`. This selects `base0C`, `base09` and `base08`, respectively.

Check both groups with `/alehouse-stats footer` or `/alehouse-delegation settings`. The text reports show validation messages and individual sources for `colors.normal`, `colors.warning` and `colors.critical`. If a group is invalid (including an unknown key or bad color) or appears in a trusted workspace file, the plugin reports the problem and uses **all defaults for that group only**. Even valid user overrides for that group are ignored. Other settings still apply.

Lantern reads [usage colors](../../interface.md#usage-colors) at interactive session start, even without a footer. Steward reads them when it opens an Owner. Unlike `borderLabels`, these choices are not shared process-wide.

### YAML settings for delegated models

`/alehouse-delegation settings` inspects the saved settings. Plugin delegation and the explicit host helper use one delegation snapshot per Owner for new Agents. In the plugin, the [Delegation panel](../../interface.md#delegation-panel) can change this session's mode and slots. It can change the default preset only if an offered role uses it. Only the default preset name is recorded for resume. Choices carry to a new session only through [Steward's session handoff](../../contract-steward.md#session-handoff).

- `delegation.enabled`: boolean, default `false`. Whether a session starts with delegation on. With a runnable role, plugin delegation can open the Owner either way, with the parent tools hidden while Off. The session can turn it on or off; the host helper opens no Owner while it is `false`. A workspace may set it either way. See [Off](../../routing.md#off).
- `delegation.models.defaultPreset`: a name from the effective catalogue, unset by default. Roles without a role preset use it, so it is required unless every role has one. `on`, `off` and `settings` are not preset names.
- `delegation.models.rolePresets`: user-only map from a role ID in `delegation.roles` to a preset name, empty by default. Each key must name a defined role and each name a defined preset; a workspace `rolePresets` key (even `{}`) is invalid. Plugin delegation and the host helper open no Owner when there are no roles. See [role presets](../../routing.md#role-presets).
- `delegation.models.presets`: named definitions, empty by default. Each has a string `version` and exactly `slots.d1` through `slots.d5`, each with a physical `model: provider/model` and optional `effort`: `inherit` (the default, following the parent's thinking), `off`, `minimal`, `low`, `medium`, `high`, `xhigh` or `max`. Defining `local-team` without selecting it is valid. Selecting an unresolved name for a fresh session is not.

The editor schema checks types and spelling. Fresh selection also checks that the merged default preset and every role preset resolve by name, that each role preset names a defined role and that every role has a preset, without checking the Pi model registry or contacting a provider. The host helper resolves physical models and supported effort for new Agents against the parent's Pi registry; Pi's model scope (`enabledModels`, `--models`) does not restrict them. A valid document is not proof of model availability, entitlement or permission.

### Owner capacity

Plugin delegation and the explicit host helper apply `delegation.capacity`. Capacity is user-only; reject it on presence in a trusted workspace, including `{}`, `false` or `null`. The reader validates the YAML envelope and closed `delegation` mapping of both admitted layers before applying capacity. The narrow `resolveCapacitySettings` projection does not interpret other recognized delegation values. A malformed envelope, unknown delegation key or invalid capacity refuses Owner opening. Valid limits map directly to Hearth:

- `concurrencyPerProvider` (`4`) → `concurrency`: execution slots per admitted provider without an override. Agents using the same provider share its slots, even on different models. Initialization and stop/drain count until actual execution exit.
- `byProvider` (`{}`) → `concurrency_by_provider`: exact, nonempty, case-sensitive provider ID → execution limit. Unlisted providers use `concurrencyPerProvider`. No model IDs, glob or alias expansion, or account matching.
- `maxResidentAgents` (`16`) → `resident_limit`: Owner-wide Agent reservations, including queued and idle Agents and uncertain cleanup. Finishing a Run does not free the reservation.
- `maxQueuedRuns` (`16`) → `queue_limit`: Owner-wide scheduling queue membership, including Runs waiting on dependencies or provider capacity. Executing Runs and Runs already removed from the queue for finalization do not count.

Limits and `byProvider` values must be positive safe integers (`1` through `9,007,199,254,740,991`); zero is not an Off switch. **Model-facing Steward further restricts `maxResidentAgents` to `1..16`**, the [`COMMUNICATION_LIMITS.agents`](../../../packages/hearth/core/communication-envelope.ts) ceiling. A bare Hearth host can use a higher `resident_limit` if it does not bind model communication.

Hearth checks `queue_limit` at new Run admission, before inserting the Run and before it could start immediately. A full queue rejects with `QUEUE_FULL`, even if the submitted Run's provider has an execution slot free. See [Hearth admission and scheduling](../../../packages/hearth/core/owner-controller.ts) and the [queue-limit test](../../../test/hearth/unit/provider-concurrency.test.mjs).

Capacity is read once per Owner open and stays fixed for its lifetime. File edits do not revalidate or resize a live Owner. These limits are Owner-local: there is no global or account-wide quota, provider rate limiter, or cost ceiling.

### Agent roles

Define roles by editing `delegation.roles` in your user `alehouse.yaml`. If the map is missing or empty, plugin delegation and the explicit host helper open no Owner. There is no shipped catalogue, seed or fallback role. The status command reports authored role names without spawning Agents. Plugin startup and the explicit host helper use the same YAML instructions and tool requests to build children in the parent's environment or request host-bound children, respectively. There is no second role definition or automatic principal.

For example, add this entry under `delegation.roles` in the [annotated user file](alehouse.example.yaml). It uses that file's `local-team` default. Without a default, also set `delegation.models.rolePresets.notes-review` to a defined preset.

```yaml
notes-review:
  description: Review the supplied notes for gaps
  instructions: |
    Check the supplied notes against the task.
    Separate observed gaps from open questions.
  tools: [read]
```

- Define at most 16 roles. Names have 1–24 ASCII characters, starting with a lowercase letter and followed by lowercase letters, digits or hyphens. Prototype keys and YAML merge keys are reserved. Quote names such as `true` that would otherwise parse as nonstrings.
- Each role requires a nonblank printable one-line `description` (up to 160 UTF-16 units), nonblank inline `instructions` (up to 8192 UTF-16 units), and an explicit `tools` list. Instructions are the decoded YAML string, not a file reference or template. Use `|` to preserve line breaks. Tabs and line feeds are allowed in instructions, not descriptions; other control characters and Unicode format controls are rejected.
- List each requested tool at most once, up to 64. Name any tool the parent session has: Pi's own (`read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`) or one an installed extension registers, such as `web_search`. A name has 1–64 letters, digits, underscores or hyphens. `tools: []` is valid. Every child also has `tell_parent` and `ask_parent`; listing either, or a parent tool such as `agent_spawn`, is an error.
- Unknown fields are errors, including permissions, model selections, file references, plugins and privilege flags. A role configures instructions and tool exposure, not permissions. Routing, project trust and the matched authority still apply.

A valid tool list is a request. At startup, plugin delegation checks that each tool is active in the parent and comes from an eligible source (not MCP or an extension passed with `-e`). An offered role can still fail to start: the child must get each tool from Pi or its own copy of the same extension, matching the parent. Every child also has the communication tools. With the explicit host entry, the host binds the requested tool set and any guards it requires.

Both paths fix the role map for the Owner's lifetime. Editing the file or choosing another preset does not update roles or change an existing Agent. Close the Owner before starting a fresh one to read changes. Nothing in Alehouse writes roles. The editor schema checks code-point lengths and basic controls; Steward's role reader enforces UTF-16 lengths and also rejects Unicode format controls.

## Workspace overlay

Consumers read one optional `<cwd>/.pi/alehouse.yaml` overlay for Pi's current trusted working directory. They do not look up the Git root or search ancestors. Without project trust, consumers do not probe or read that path, and a workspace save is refused. The user file can contain both `delegation` and `ui`. Workspace may contain `delegation.enabled`, `delegation.mode`, `delegation.childSkills`, `delegation.models.defaultPreset`, `delegation.models.presets`, `ui.beerMugs` and `ui.borderLabels`. The owning consumers reject workspace `delegation.capacity`, `delegation.roles`, `delegation.modes`, `delegation.models.rolePresets`, `ui.footer`, `ui.contextUsage` and `ui.cacheHitRate` on **presence**, including `{}` and `false`.

Fresh-session precedence is defaults → user → trusted workspace. A scalar overrides only when present, including explicit `false`. A same-name workspace preset replaces the **entire** user definition, efforts included.

Steward uses the host's public `ctx.isProjectTrusted()` value on each explicit `/alehouse-delegation settings` read or startup snapshot, including a snapshot for an explicit host open. Lantern checks trust at interactive session start and on `/alehouse-stats footer`. Each consumer validates the fields it owns in the admitted workspace layer. This trust signal is not proof of the user's explicit consent. Pi 1.10.0 does not treat `.pi/alehouse.yaml` alone as a trust-requiring resource and can report such a directory trusted without prompting, even with `defaultProjectTrust: never`. A stored denial or `--no-approve` withholds it. Neither plugin infers trust from the file nor creates a Pi resource to trigger a prompt. Do not use this trust signal as authorization for delegation.

### Editor schema checks

From the repository root:

```sh
node --test test/settings/unit/settings-design-*.test.mjs
```

The document and role fixtures check whole documents against the offline schema, including both user examples. The [guide fixture](../../../test/settings/unit/settings-design-delegation-guide.test.mjs) also checks the template with Steward's settings readers before and after replacing the placeholders. The overlay fixture instead uses the production YAML decoder and settings projections with an injected text reader, agent directory, cwd and trust decision. If the two lexical paths coincide, the fixture refuses both before reading, even without workspace trust. It does not resolve filesystem aliases, discover project trust, test filesystem protections, or load or save an installation's settings.

### Reading the source text

[`readSettingsFiles()`](../../../src/shared/settings-files.mjs) takes the Pi agent directory, the current cwd (both absolute), and an explicit `projectTrusted` boolean. It returns the original UTF-8 text for each admitted file, preserving BOM and line endings; `undefined` means absent or a workspace withheld for lack of trust. An empty file is present. It does not parse settings, search ancestors, read JSON, or create files. Run `node --test test/settings/unit/settings-files.test.mjs` for the filesystem tests.

The reader checks regular files against a 1 MiB limit per file and verifies the opened descriptors and metadata on Linux using `/proc/self/fd`. The operator's user file may be a symlink; dangling links and ambiguous parent traversal are errors. The trusted workspace path must be symlink-free, including the cwd. If both files exist, they cannot name the same inode. Without workspace trust, the reader does not look up the workspace file, even for an identity check: it rejects a user path that resolves through the named workspace file and refuses multiply-linked user files rather than guessing their provenance. These checks are not a filesystem sandbox or a transaction across the two files.

The reader retries an unstable snapshot or a save in progress, then refuses both layers if it cannot get a stable read. A leftover `alehouse.yaml.saving` marker can block reads even if the file is missing. [Confirm no save is active and check the file and marker before cleanup](../../limitations.md#release-position); a marker need not contain a complete backup.

### Resolving settings for a consumer

Pass the result of `readSettingsFiles()` to [`parseSettingsLayers()`](../../../src/settings/layers.ts). It parses both admitted texts before returning either layer. Absence is not an empty document. Invalid YAML, an unknown root key, or a missing or wrong `version` rejects the pair; callers must not retry with just the other layer. The decoder has one direct pinned dependency (`yaml@2.9.1`), not a host Pi import or the editor schema validator. It accepts one UTF-8 YAML 1.2 document, at most 1 MiB and 65,536 lexer tokens (including comments and whitespace) per layer, 32 collection levels and 1,024 entries per collection. Plain and single-quoted multiline scalars may have at most 128 continuation spaces or tabs immediately after a newline. A decimal fraction that rounds to a safe integer is a representation error anywhere in the envelope, even in an inactive section; it cannot stand in for a version or capacity. If the parser's `LOG_TOKENS` or `LOG_STREAM` debug flag is set to a nonempty value, parsing refuses to proceed rather than log settings text. It requires unique, safe string keys and JSON-compatible values and rejects aliases, anchors, explicit tags and directives other than `%YAML 1.2`.

After that common check, each consumer validates its own fields in both layers before applying defaults or overrides:

| Projection                                                                                        | Result                                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`resolveCapacitySettings(layers)`](../../../packages/steward/settings/delegation.ts)             | Checks both closed delegation mappings and returns only user capacity. It does not interpret other recognized delegation values.                                                                                          |
| [`resolveRoleSettings(layers)`](../../../packages/steward/settings/roles.ts)                      | Checks both closed delegation mappings and returns only the user role map. Any workspace `roles` field is an error. It does not interpret other recognized delegation values.                                             |
| [`resolveDelegationSettings(layers, packaged)`](../../../packages/steward/settings/delegation.ts) | Validates delegation behavior and capacity against Steward's packaged defaults. `selectFreshPreset(settings.models)` resolves the effective default preset without querying the model registry or provider.               |
| [`resolvePanelAppearance(layers)`](../../../src/settings/ui.ts)                                   | Plain panel appearance data (`borderLabels`) for a product to apply to Joinery. Imports no Joinery and does not interpret beer mugs or the footer recipe.                                                                 |
| [`resolveUsageThresholds(layers)`](../../../src/settings/ui.ts)                                   | Resolves each user-only usage group independently, including its colors, defaults and validation diagnostics.                                                                                                             |
| [`resolveFooterSettings(layers)`](../../../packages/lantern/settings/footer.ts)                   | `undefined` for absent, `false` for explicitly disabled, otherwise a validated Lantern recipe. Rejects any workspace footer and repeated parts across the row. Absence keeps Pi's footer; this projection mounts nothing. |

Shared envelope and appearance validation and the escaping and layer-source helpers for read-only reports (`src/settings/report.ts`) live in `src/settings/`, while each owning plugin holds its own section projections and report: Steward owns `packages/steward/settings/` (roles, presets, capacity and guidance), and Lantern owns `packages/lantern/settings/` (`ui.footer` and its recipe parts).

`/alehouse-delegation settings` inspects capacity separately from delegation behavior (`resolveDelegationBehavior`) and resolves `ui.beerMugs` separately so one invalid field does not hide unrelated valid settings. An invalid beer-mug value does not hide the panel appearance that Lantern and Steward apply from `resolvePanelAppearance(layers)`.

Unknown fields in a consumer's mapping are errors, not silently ignored options. A malformed `ui` mapping affects its UI projections, not routing. A bad footer value does not invalidate unrelated appearance fields or routing. The capacity and role projections reject their own fields in the workspace; a standalone footer does not interpret either field. A workspace override cannot mask a malformed field in user YAML. For `mode` and `defaultPreset`, however, Steward checks whether the selected name exists only after choosing the winning value. None of these functions writes files, migrates JSON or installs extensions. Of the four standalone previews, Lantern and Steward need the YAML parser. Run `node --test test/settings/unit/settings-{document,delegation,capacity,roles,consumers}.test.mjs` for the production parser and consumer tests.

### Gated writer source

Only Steward's plugin in fullscreen Pi 1.10.0 reaches this write path: in the Delegation panel, `G` requests a user save review and `W` a trusted workspace save review. The explicit host entry, Lantern, settings reports and the session handoff have no save path. See the [Steward contract](../../contract-steward.md#settings-changes) for the review, invalidation and write rules.

| Source                                                                                                | Where the gate is applied                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Save planner and commit](../../../packages/steward/runtime/delegation-save.ts)                       | Derives the write plan from the session choices and admitted layers, including workspace overrides. Checks choices again at confirmation.                                                                                                                                                       |
| [Fullscreen review](../../../packages/steward/ui/delegation-save-review.ts)                           | Requires the pinned Pi renderer's composed screen to contain the complete review and the selected **Save** state. Uses Joinery to observe terminal focus loss before Pi consumes the report.                                                                                                    |
| [Save logic](../../../src/settings/save.ts) and [source editor](../../../src/settings/source-edit.ts) | Limit edits to Steward's routing fields, preserve comments and unrelated YAML, and validate the result. Change startup On/Off only in YAML.                                                                                                                                                     |
| [File writer](../../../src/shared/settings-write.mjs)                                                 | Rechecks admitted paths, current trust, destination identity and exact reviewed text. Refuses final symlinks, hard-linked files and read-only destinations. A final user symlink can still supply the read layer. The checks are not an OS sandbox or protection from hostile concurrent edits. |

Cooperating saves lock writable layers in user-first order. If the user file is a final link to another `alehouse.yaml`, a workspace save locks the admitted physical source beside that file, not the link. A changed source requires a new review. A link to a differently named file does not make a neighboring `alehouse.yaml` part of the save. These locks do not coordinate with external editors.

See [validation scope for the fullscreen save review](../../validation-evidence.md#stewards-fullscreen-save-review).

## Session behavior

- **New Owners:** plugin delegation and the explicit host helper read one snapshot when an Owner opens. A later Owner, for example after `/new`, resume, fork or clone, reads the files again; it does not inherit Agents, capacity, roles or preset definitions from an earlier Owner. History does not revive work or grant permissions.
- **Invocation and separate features:** Pi's `--no-skills` disables automatic skill discovery for that invocation, not `delegation.childSkills`. With `childSkills: true`, a plain child can still receive skills the parent explicitly loaded with `--skill`. Request-tier tables and site permission assembly stay outside `alehouse.yaml` and outside this repository.

## Integration boundaries

- **Files and trust.** File acquisition does not establish Pi trust. See [scoped settings and trust](../../security.md#scoped-settings-and-trust): Lantern and Steward bind their reads to Pi's current trust decision and admitted paths. A deny on a symlink is not permission to follow it. Invalid YAML roots warn and prevent footer mounting without disabling monitoring, and refuse configured Owner opening. YAML is not an input to permission policy. Use only the projections for the loaded consumer and preserve their independent diagnostics and lifecycle decisions.
- **Routing source.** Plugin delegation and the explicit host entry each use one YAML snapshot per Owner, without live reload. Only the plugin restores a [preset name](../../contract-steward.md#session-preset) from the active Pi branch; YAML supplies the definition.
- **Writing.** Only Steward's plugin offers the [gated save path](#gated-writer-source). No command or settings projection writes as a side effect of inspection.
- **Other owners.** Pi, permission policy and credentials stay with their owners. `yaml@2.9.1` is pinned for Steward and Lantern.

Source references: [delegation settings](../../../packages/steward/settings/delegation.ts), [Steward router](../../../packages/steward/router.ts), [footer projection](../../../packages/lantern/settings/footer.ts), [settings files](../../../src/shared/settings-files.mjs).
