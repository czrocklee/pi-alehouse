# Pi Alehouse contributor guidance

Read the [product contracts](docs/system/README.md) and the affected product pages
before changing ownership or dependencies. Read `docs/development/README.md`,
`docs/system/security.md` and `docs/user/limits.md` before changing contracts.

## Build

- This repository defines four standalone private `0.1.0-preview.0` packages for
  Pi: **Hearth** and **Joinery** (non-autoloading ESM libraries) and
  **Steward** and **Lantern** (Pi plugins). Users install verified
  local tarballs, not a source checkout or an integrated launcher. Maintainers
  use `node scripts/pack-previews.mjs <new-dir>` to pack all four offline, or
  `node scripts/stage-package.mjs <product> <new-dir>` to stage one; the destination
  must not exist. There is no `bin/pi-alehouse.mjs`,
  `generated/` authority output or `flake.nix`/`nix/` packaging in this
  repository.
- Dev: `npm ci --ignore-scripts` (includes the pinned dev Pi SDK),
  `npm run build` (offline TypeScript and required runtime files in `dist/`
  for local test execution, with no `generated/` or dependency patching), and
  `npm run check` (`lint`, `format:check`, `build`,
  `typecheck:packages`, `test:built`). Validate the exact four verified preview
  tarballs separately with `node scripts/pack-previews.mjs "$previews"`,
  `npm run check:products -- "$previews"`, and
  `npm run check:plugin-delegation -- "$previews"`.
- Run `npm run gallery:check` after UI or Gallery changes. If stale, run `npm run gallery` and [review the diff](docs/assets/README.md).
  Include Markdown and SVG updates, never `artifacts/gallery.html`.
- Never run real-model, network, human-approval or publishing workflows
  without explicit authorization. Inherited baselines, fixture exit codes and
  local observations are not release acceptance.

## Layout

- `packages/hearth`: Pi subagent runtime (`@pi-alehouse/hearth`: plain and
  host-bound child sessions, parent claims, tool group binding, the parent tools and the
  communication tools) and its SDK-free Owner core in `core/`
  (`@pi-alehouse/hearth/core`). Optional peers on Pi 1.10.0 and `typebox`; no
  sibling Alehouse package.
- `packages/steward`: saved roles, per-role preset routing (`router.ts`) and
  work guidance for Hearth, as a Pi plugin (`@pi-alehouse/steward`) with the
  Agents supervision view (`supervision.ts`, `ui/`), the Delegation panel and
  this session's routing choices (`runtime/session-routing.ts`), and an
  explicit host entry (`@pi-alehouse/steward/host`) with no UI. Requires `@pi-alehouse/hearth`,
  `@pi-alehouse/joinery` and `yaml@2.9.1`, with zero
  `@gotgenes/pi-permission-system` or `pi-web-access` dependency.
- `packages/lantern`: Session activity, Context, Cost and optional `ui.footer`
  monitoring plugin (`@pi-alehouse/lantern`). Requires `@pi-alehouse/joinery`
  and `yaml@2.9.1`.
- `packages/joinery`: Non-autoloading TUI panel library; use its
  root (`@pi-alehouse/joinery`) for text panels or
  `@pi-alehouse/joinery/controls` for custom views and
  `@pi-alehouse/joinery/format` for figures. Product consumers must not import
  its internals.
- `src/commands`, `src/settings`, `src/shared`: per-plugin command registration,
  shared `alehouse.yaml` envelope, appearance and read-only report
  helpers, and neutral cross-product protocols and helpers (including the
  settings file reader). The gated settings editor and writer are reachable
  only from Steward's fullscreen Pi plugin save review.
- `dist/`: local test build output; never edit by hand. Build output, reports,
  secrets and private transcripts are not source.
- `test/{hearth,steward,lantern,joinery,settings,repo}/{unit,sdk,packaging}`
  plus shared `test/support` (`npm run test:<product>`, `npm run test:unit`,
  `npm run test:sdk`, `npm run test:packaging`).
- Root `pi.extensions: []` keeps Pi from treating the repository root as a
  `pi install` extension. Steward's plugin changes this session's delegation on
  `/alehouse-delegation` (`on`, `off`, `<preset>`, or opens the Delegation
  panel). `/alehouse-delegation --status [ROLE]` reports the startup tool
  check and current session choices without rereading YAML or testing tool
  activation. `/alehouse-delegation settings [--json]` reads saved YAML.
  The same plugin is Steward's only autoload. For configured delegation it
  asks Hearth to open a plugin Owner, and Hearth registers the real
  parent tools in `resources_discover` after `session_start`, so explicitly
  installed Owners can open first. Plain children load the extensions Pi loads
  for every session in that directory, without Alehouse's own plugins (Steward
  passes them to Hearth as `parentOnlyPackages`). A guard must support child
  sessions and any required approval forwarding; Hearth does not verify either.
  Extensions passed with `-e` stay with the parent and no credentials are copied.
  Explicit host code imports `openStewardSession` from `@pi-alehouse/steward/host` (and
  `createPiChildOpener` from `@pi-alehouse/hearth`) and opens once per
  configured parent; that open
  reserves the parent so plugin delegation stays off for it. Hearth enforces one
  Owner per parent session ID in the same Pi runtime; a host lease is optional
  and additional. The host binds each actual Pi child and any
  selected guards and owns parent tool registration and teardown. No ambient
  authority, default principal, second user role rule or permission policy.
  Site and deployment permission assembly lives outside this repository (for
  example, operator Nix configuration).

## Boundaries and conventions

- Owner lifecycle lives in `packages/hearth/core`, Pi SDK adaptation and the
  model tools in `packages/hearth/{runtime,tools}`, and preset routing in
  Steward; UI is projection only. Steward imports Hearth only through its root
  and `/core` entries.
- Use the terms in the [glossary](docs/development/glossary.md): one word per concept, in
  code, comments, tests, docs and model- or user-facing text.
- Use **Hearth**, **Steward**, **Lantern** and **Joinery** for product names
  and matching `packages/<name>/` directories. Use “core” and “orchestration” to describe
  responsibilities, not as alternate product names; user-facing text says
  “delegation”. Keep plain panel labels (Agents, Delegation, Cost).
- Register each [command](docs/reference/commands.md) once as `/alehouse-NAME` in
  its owning plugin. Use Pi's command picker for discovery. Do not register
  `/alehouse`, bare aliases or a dispatcher. Skip registration if Pi lists a
  prompt template with the exact unsuffixed command name at session start.
- English first. Other languages only where behavior needs them, such as
  CJK/grapheme fixtures.

## Compatibility

- Communication tool names, `pi-alehouse:*` record names, lifecycle event names and
  `Symbol.for` keys may be renamed or removed only before the first release,
  and the commit must say so. From the first release they are frozen. Follow
  the naming in the [compatibility index](docs/reference/protocols.md#compatibility-index).
- Keep on-disk settings paths stable. The footer is user-only `ui.footer`;
  reject it in trusted workspace YAML.
  Lantern applies `ui.borderLabels` to Joinery's shared panel appearance at
  interactive session start, and Steward's plugin applies it and `ui.beerMugs`
  from each Owner's snapshot; Joinery never reads YAML. Steward
  refuses workspace `delegation.capacity`, `delegation.roles`,
  `delegation.modes` and `delegation.models.rolePresets` declarations by
  presence. Modes come from the user's `delegation.modes`, else Steward's
  packaged read-only `defaults.yaml` (shipped in its tarball); a user's modes
  replace the packaged ones whole, and no mode is a gate. Missing or empty roles mean no spawn. Do not ship,
  seed, write or watch a role map. Agents keep their admitted role across
  reuse. `/alehouse-delegation settings` prints a read-only text report of
  saved delegation settings and their source layers, and
  `/alehouse-delegation settings --json` reports `no_roles` or `configured` with
  `enabled`, sorted roles, the effective YAML default preset if set and any
  explicit `rolePresets`, or only `invalid_settings`; no `ready` flag or
  authority probe. `delegation.enabled` (default `false`) is the only Off
  switch; `on`, `off` and `settings` are not preset names. Each role routes through its
  `rolePresets` entry, else the default, and a role with neither makes the
  settings invalid. Plugin delegation uses one YAML snapshot per Owner, opens
  it whenever roles are configured (with the parent tools hidden while
  delegation is Off) and leaves settings inspection available without an Owner for no
  roles or invalid selected YAML. The explicit host entry uses one YAML
  snapshot and opens Hearth only with roles and `enabled: true`; it routes
  exact physical models from the parent's Pi registry. Pi's model scope
  (`enabledModels`, `--models`) picks the parent's startup and cycling models
  and does not limit Agents. In the plugin, the user can change this session's
  mode, default preset, slot models and efforts in Steward's docked
  Delegation panel (`Alt+S`). The panel and `/alehouse-delegation` both toggle
  delegation and choose a default preset. These choices start from
  the snapshot and apply to new Agents only. Resume and `/tree` restore only
  the named default preset override for this session's active branch, never
  On/Off, mode or slot edits. Fork, clone and `/new` start from YAML.
  Only Steward's session handoff
  (`pi-alehouse:steward:session-handoff:v1`, which another extension's `/clear`
  may call) carries a session's unsaved choices to the new session it starts,
  in memory. Choosing a preset never turns delegation on. Off
  is allowed only with no unfinished work and hides the whole parent tool
  group. The explicit host entry has no session choices. There is
  no JSON settings store or cold Run history. Approval is
  host/deployment-only. Only the Steward plugin's Delegation panel in
  fullscreen Pi 1.10.0 can save a mode, default preset or changed slots via `G` (user) or `W`
  (trusted workspace), never On/Off. Require a separate review with target,
  complete changes and workspace overrides; `Esc` or default `Enter`
  cancels, and `Tab` then `Enter` accepts only after the entire selected
  review is proved on Pi's composed screen. Invalidate it on resize,
  clipping, obscuring or dialog interruption. Recheck trust, destination
  identity and reviewed settings bytes; refuse final symlinks, hard links
  and read-only targets. The reader may still admit a final user symlink.
  The explicit host entry and Lantern do not write. Users can edit
  `alehouse.yaml` directly. No watcher or live apply.
- Parent tools are a model-facing API with no caller compatibility
  burden: design them for the model (`docs/reference/parent-tools.md`).

## Security

- Steward plugin delegation children load the parent's installed extensions
  (never Alehouse's own plugins or `-e` extensions) and never copy credentials;
  loading a guard does not prove it enforces policy in a child. Explicit hosts using
  `@pi-alehouse/steward/host` own child guard binding and teardown.
- Never copy credentials, rewrite or delete existing user files or worktrees,
  silently enable models, weaken denies, or claim OS sandboxing. The product's
  confirmed settings save is limited to the contract above and is not
  protection against hostile concurrent edits. Delegation defaults to Off
  (`delegation.enabled: false`).

## Validation

- Hold a high review bar: assess every finding, including optional nitpicks; fix valid issues or explicitly justify leaving them unchanged.
- One explicitly delegated owner runs the full gate after shared
  source/schema changes are frozen; other tasks run only their assigned
  focused checks.
- Report actual commands and results, including unrun, blocked or interrupted
  checks.
