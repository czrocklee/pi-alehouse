# Development

This repository builds and validates four standalone Linux packages for
Pi: **Hearth** and **Joinery** (ESM libraries) and **Steward** and
**Lantern** (Pi plugins). The host supplies Pi, its SDK/runtime,
models and credentials. The root `package.json` sets `pi.extensions: []` so the
repository root is never autoloaded as a `pi install` extension. There is no
integrated launcher, vendored authority patching or Nix packaging in this
repository. Public release remains **PENDING**.

## Layout and responsibilities

| Path                | Responsibility                                                                                         |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `packages/hearth/`  | Pi subagent runtime (`@pi-alehouse/hearth`) and SDK-free Owner core (`/core`).                         |
| `packages/steward/` | Role/preset router, delegation plugin, `/host`, settings report and supervision TUI.                   |
| `packages/lantern/` | Pi monitoring plugin (`/alehouse-stats`, `/alehouse-context`, `/alehouse-cost`, optional footer).      |
| `packages/joinery/` | Non-autoloading centered and docked panels and controls for Pi TUI.                                    |
| `src/commands/`     | Per-plugin slash-command registration and base name checks for templates.                              |
| `src/settings/`     | Shared YAML envelope, appearance and report helpers, and Steward's gated source editor and save logic. |
| `src/shared/`       | Neutral cross-product protocols and helpers (`.mjs` + checked `.d.mts` pairs).                         |
| `scripts/`          | Offline local `dist/` build, preview stager and packer, type checks and benchmarks.                    |
| `test/`             | Unit, SDK and packaging suites per product plus `settings`, `repo` and `support`.                      |
| `dist/`             | Disposable local compiler + shared helper output for test execution; never source.                     |

Use the [product contracts and change checklist](contracts.md) for ownership
and permitted dependencies; [architecture](architecture.md) maps them to source.
Read [security](security.md) and [limitations](limitations.md) before changing
boundaries. Keep model-visible details in the [tool contract](tool-contract.md)
and routing in [routing](routing.md).

Development pins `@earendil-works/pi-ai`, `pi-coding-agent` and `pi-tui` at
Pi 1.10.0, and `typebox` at `1.3.27`, as devDependencies for local builds
and tests; the root devDependency is the single pin. Product peers and gate
pins are held equal to it by `test/repo/packaging/version-labels.test.mjs`,
which also holds every prose version label, including
`THIRD_PARTY_NOTICES.md`, to it. To change the baseline,
`npm install --ignore-scripts --save-exact` the three `@earendil-works/*`
packages at the new version, update the four product manifests' peers, sweep
`THIRD_PARTY_NOTICES.md`, and follow the label gate's report for the
remaining prose. Match `typebox` to Pi and `marked` to Pi TUI so transcript
tests observe the host's lexer. Keep `@types/node` on the oldest supported
Node major and TypeScript within `typescript-eslint`'s peer range.

Steward and Lantern share one third-party runtime dependency, `yaml@2.9.1`.
Pin it in the root and both plugins; leave Pi's own copy alone. The version
label gate also checks `yaml@` references against that root dependency.

Treat Pi components' `render()` results as read-only: Pi can reuse the same
array across frames. Copy before changing rows, and return a new array when
the displayed content changes.

## Task floor and validation ownership

1. Coordinate shared edits up front. Name each task's files, build outputs and
   assigned checks in its prompt, and assign independent work without
   overlapping writers. Alehouse does not lock files; the parent coordinates
   edits, builds and Git.
2. Keep changes focused. Use synthetic inputs, run only assigned focused checks,
   and review findings against the current contract. Fix valid findings or
   document why a change is not warranted.
3. Explicitly delegate **one validation owner** for shared `dist/` builds and
   the full repository gate (`npm run check` and packed-preview gates). Freeze
   shared source and schemas before the full gate; do not compete for `dist/`
   in parallel.
4. Record what actually ran, on which revision and platform. Report failures and
   checks that were unrun, blocked, interrupted, skipped or matched zero tests.
   If a check must wait, report it as unrun rather than asking whether to run
   it now. Report denied-operation limits without retrying the same class.
   Follow the [evidence guide](validation-evidence.md).

## Commands (repository root)

Use Linux, supported Node (`^22.19.0 || >=24`), npm, Bash, Git and tar.
Install locked development inputs first:

```sh
npm ci --ignore-scripts
```

Dependency installation may use a populated npm cache; the build, repository
gate and product gates are offline and make no live provider calls.

- `npm run build` compiles Hearth, Joinery, Steward, the shared command entry
  and settings TypeScript with the root `tsconfig.json`. It copies the shared
  and Joinery `.mjs`/`.d.mts` pairs and Steward's `defaults.yaml`,
  [configuration guide](design/settings/delegation.md) and [schema](design/settings/alehouse.schema.json)
  into `dist/` for local test execution. There is no `generated/` directory or dependency
  patching.
- `npm run gallery:check` compares the checked-in images and Markdown without writing them. The repository tests run this check too. If a UI change or a shift in quoted line numbers makes the images stale, run `npm run gallery` to [regenerate and review the gallery](assets/README.md#regenerate-the-gallery). No build is needed.
- `npm run lint` checks typed TypeScript, `.mjs` helpers, `scripts/**/*.mjs`
  and tests with zero warnings allowed and no autofix. The repository unit
  suite also runs `node --check` on every `.mjs` file under `scripts/`
  without executing it.
- `npm run format:check` runs `prettier --check .` without modifying files;
  `npm run format` writes formatting across non-ignored files.
- `npm run typecheck:packages` (`scripts/checks/check-pi-types.mjs`) checks
  JavaScript against the paired declarations in `src/shared` and
  `packages/joinery/internal`, then checks Lantern's `index.ts` and its
  imports with Lantern's own `tsconfig.json`. It does not run the other
  three package configs.
- `npm run check` is the full repository gate: `lint`, `format:check`, `build`,
  `typecheck:packages` and `test:built`.
- `npm test` builds `dist/` and runs `npm run test:built`. Focused suites build
  first and run by lane (`npm run test:unit`, `npm run test:sdk`,
  `npm run test:packaging`) or by area (`npm run test:hearth`,
  `npm run test:steward`, `npm run test:lantern`, `npm run test:joinery`,
  `npm run test:settings`, `npm run test:repo`). Against a
  fresh `dist/` build, run an individual file directly with
  `node --test test/hearth/unit/core-performance.test.mjs`.

[Type gate tests](../test/repo/packaging/type-gate.test.mjs) inject errors in
scratch copies to verify the build, package checks and staging. Staging checks
all four products separately, following each product's entries and imports
rather than the root file list. Hearth's packaging test compiles and runs a
strict consumer of `/core` without the Pi SDK. Joinery's compiles a consumer of its
panel APIs with Pi TUI. The [Steward packaging test](../test/steward/packaging/steward-package.test.mjs)
checks the installed plugin and host types, both handoff examples and the Run
badge producer example, then injects faults into a temporary copy of the install.
The [standalone product gate](#standalone-product-gate) runs the library and
host consumers against the exact verified archives. Lantern ships
a Pi plugin, not a TypeScript library; its installed checks exercise the
plugin at runtime.

### Local product previews

Packing and staging are maintainer tasks. Pi users can
[install the verified local artifacts](products.md#pack-and-install-locally)
without a source checkout.

With locked development inputs and `npm` available, pack all four `0.1.0-preview.0`
tarballs offline into a new directory:

```sh
pack_root=$(mktemp -d)
previews="$(realpath -- "$pack_root")/previews"
node scripts/pack-previews.mjs "$previews"
(cd "$previews" && sha256sum -c SHA256SUMS)
```

Pass an absent output path under an existing parent, preferably outside the
checkout. The parent path must be canonical: use `realpath` as above if
`TMPDIR` or a home directory goes through a symlink. Do not use `..`,
interior `.` components or repeated separators. The argument must not start
with `-` (use `./-name` for such a directory). Use the same absolute path for
packing and both product gates. The packer resolves relative paths from the
current directory, but `npm run` resolves them from the repository root.

The packer uses private scratch, a fresh npm cache and isolated
`.npmrc` files, runs no npm lifecycle scripts or network calls, and writes only
the four `pi-alehouse-<product>-0.1.0-preview.0.tgz` archives plus `SHA256SUMS`.
The `yaml@2.9.1` dependency used by Steward and Lantern is not bundled
inside the tarballs; supply it from a local cache or tarball when installing
offline.

For stage-only inspection of one package, run:

```sh
node scripts/stage-package.mjs <product> <new-dir>
```

where `<product>` is `hearth`, `joinery`, `lantern` or `steward`. Only
Joinery stages the `.mjs` / `.d.mts` pairs in `packages/joinery/internal/`. Use
`node node_modules/typescript/bin/tsc -p packages/joinery/tsconfig.json` to
check Joinery's TypeScript entries and
`node test/support/shared-library-types.mjs packages/joinery/internal` to check
its JavaScript implementations against their declarations.

### Standalone product gate

Verify the packed archives and exercise them offline in an isolated consumer:

```sh
(cd "$previews" && sha256sum -c SHA256SUMS) &&
  npm run check:products -- "$previews" &&
  npm run check:plugin-delegation -- "$previews"
```

- `npm run check:products -- "$previews"` installs the exact four tarballs
  offline in two clean consumers. Three more installations isolate the candidate
  packages: [Hearth's `/core`](../test/support/hearth-consumer.mts) without Pi,
  [Joinery's panel APIs](../test/support/joinery-consumer.mts) with only the TUI
  and Node types, and Lantern with Joinery and YAML under a separate Pi host.
  The gate checks [plugin replacement and removal](validation-evidence.md#first-setup-replacement-and-removal),
  public Hearth and Joinery entries, both plugin load orders in Pi RPC,
  host command collisions and an explicit Steward host Run with a real SDK
  child, a scripted model and synthetic guards. In each plugin load order,
  a separate scripted Run checks Lantern's Stats and Cost panels against the
  parent journal after Steward releases the Agent.
  It also compiles a [strict host consumer](../test/support/steward-host-consumer.mts)
  and the guide and contract examples of Steward's session handoff. It compiles
  the packaged guide's [Run badge example](../packages/steward/README.md#report-a-run-badge)
  against the installed Pi types.
- `npm run check:plugin-delegation -- "$previews"` installs Steward, Hearth,
  Joinery and `yaml@2.9.1` beside Pi, verifies that no roles and saved Off expose no
  parent tools to the model, and verifies a configured Run where a child loads the
  parent's extensions but not Steward, executes native `read` and returns its
  result to the parent before Agent release. The configured case runs in both
  JSON and RPC modes to check [Run badge](contract-steward.md#run-badges)
  availability with and without a parent UI context. Separate SDK sessions
  use the same installation to inspect retained Runs and exercise the
  [fullscreen save review](validation-evidence.md#stewards-fullscreen-save-review)
  on temporary settings files.

CI runs `check:products` with [`--upgrade-from`](validation-evidence.md#first-setup-replacement-and-removal).
This adds an upgrade from a pinned earlier build to the normal replacement
check without repeating the candidate suite. The earlier build still runs its
own product check. See [validation scope](validation-evidence.md#npm-products)
for what each gate establishes.

### Tests and scope

- **Test layout:** `test/{hearth,steward,lantern,joinery,settings,repo}/{unit,sdk,packaging}`
  plus shared helpers in `test/support`.
- **`unit`:** SDK-free or mock-adapted logic, boundaries, projections and UI
  layout invariants.
- **`sdk`:** Pinned Pi 1.10.0 SDK/TUI session, child opener, fullscreen overlay,
  mouse and selection behavior with synthetic inputs. See the evidence scope for
  [Steward's save review](validation-evidence.md#stewards-fullscreen-save-review).
- **`packaging`:** Installed-tarball consumer fixtures per product plus
  repository-wide static contracts in `test/repo/packaging/` (command index,
  product naming, source import boundaries, lint/type/formatter gates,
  minimatch advisory override, and preview inventory checks).

Use owned, isolated HOME, XDG and Pi state for tests that write files. Never
point tests at real auth, live providers or personal session journals.

## Compatibility index

- **One namespace:** every name Alehouse defines on a shared channel (events on
  Pi's bus, session message and record types, and `Symbol.for` keys) is
  `pi-alehouse:<owner>:<name>:v<N>`. The owner is the package that defines the
  shape or `shared` for a neutral protocol in `src/shared`. A shape change
  takes a new version. Two values are
  not new names: `kind: "subagent"` is Pi's documented `appendUsage` example
  for child usage, and usage records may carry the existing session-file
  `alehousePartial` annotation from `src/shared/usage-attribution`. The one
  exception
  is a compatibility alias: Hearth repeats each child lifecycle event under
  pi-subagents' `subagents:child:*` name, so a permission plugin that links a
  child to its parent by that convention recognizes Hearth's children. New
  listeners use Hearth's names.
- **Child usage:** for `kind: "subagent"` records with a `compaction/` prefix
  or the key `unknown/tools`, Hearth sets `pi-alehouse:shared:usage-source:v1`
  on `usage` to `model`, `compaction` or `tools`. Without a marker, readers
  keep the historical [key-based attribution](architecture.md#accounting).
- **Session entries:** `pi-alehouse:steward:session-preset:v1` is Steward's
  [default preset override](contract-steward.md#session-preset) for one Pi
  session: `{ sessionId, preset }`, with `null` for a reset. It is a custom
  entry, not a model message.
- **[Run badges](contract-steward.md#run-badges):** on the child's Pi event bus,
  `pi-alehouse:steward:run-badge:v1` lets an extension request a display-only
  setter for one key in the current Run (`packages/steward/runtime/run-badges.ts`).
  The setter expires at execution exit.
- **Compaction progress:** [summary extensions](../packages/lantern/README.md#announce-compaction-progress)
  can emit `pi-alehouse:lantern:compaction-progress:v1` on Pi's bus and put
  `pi-alehouse:lantern:compaction-attempt:v1` in checkpoint `details` for
  timing attribution (`packages/lantern/compaction-protocol.ts`).
- **Parent messages:** `pi-alehouse:steward:user-stop:v1` lives in
  `packages/steward/runtime/`; `pi-alehouse:hearth:compaction-reminder:v1` lives
  in `packages/hearth/runtime/`.
- **Events:** when `parentEvents` is supplied (plugin delegation always
  supplies the parent's bus), `packages/hearth/runtime/pi-child-opener.ts` emits
  `pi-alehouse:hearth:child-session-created:v1`,
  `pi-alehouse:hearth:child-bound:v1` and
  `pi-alehouse:hearth:child-disposed:v1`, each followed by the same payload
  under its alias `subagents:child:session-created`, `subagents:child:bound` or
  `subagents:child:disposed`. Lantern's source
  handshake uses `pi-alehouse:lantern:stats-source-attach:v1`
  (`src/shared/stats-protocol.mjs`),
  approval dialog reports use `pi-alehouse:shared:approval-ui:v1`
  (`src/shared/ui-prompt-observer.mjs`), and the footer click event
  `pi-alehouse:lantern:footer-click:v1` and status keys live in
  `src/shared/overlay-protocol.mjs`.
- **Shared symbols:** `Symbol.for` keys let separately bundled copies in one
  process share state:
  - `packages/hearth/runtime/parent-claims.ts`:
    `pi-alehouse:hearth:open-parents:v1`,
    `pi-alehouse:hearth:host-reserved-parents:v1` and
    `pi-alehouse:hearth:parent-release-waiters:v1`.
  - Joinery: `pi-alehouse:joinery:dock:v1`,
    `pi-alehouse:joinery:reveal-entry:v1` and
    `pi-alehouse:joinery:dock-host:v1` (`internal/dock.mjs`),
    `pi-alehouse:joinery:dock-focus:v1` (`dock-focus.ts`),
    `pi-alehouse:joinery:centered-dismiss:v1` (`internal/centered-dismiss.mjs`),
    `pi-alehouse:joinery:panel-appearance:v1` (`internal/panel-chrome.mjs`),
    `pi-alehouse:joinery:panel-close-hover:v1` (`internal/panel-close-hover.mjs`),
    `pi-alehouse:joinery:panel-text-selection:v1` and
    `pi-alehouse:joinery:panel-text-selection-anchor:v1`
    (`internal/panel-text-selection.mjs`).
  - Lantern: `pi-alehouse:lantern:bottom-footer:v1`
    (`packages/lantern/footer-bottom.ts`),
    `pi-alehouse:lantern:compaction-history:v1`
    (`packages/lantern/compaction-progress.ts`) and
    `pi-alehouse:lantern:compaction-evidence:v1`
    (`packages/lantern/compaction-evidence.ts`).
  - Steward: `pi-alehouse:steward:session-handoff:v1`
    (`packages/steward/runtime/session-handoff.ts`). Its
    `newSession(ctx, options)` is public: another extension's command calls it
    to start a new session that keeps this session's
    [choices](contract-steward.md#session-handoff). Steward instances share
    the choices behind it on `pi-alehouse:steward:session-choices:v1` (same
    file), which is Steward's own.
- **Owner guard inventory:** when adding an `OwnerController`, `ModelPublisher`
  or `RunCallbacks` member, update the AST inventory, explicit
  effect/gate/projection classification and invocation cases in
  `test/hearth/unit/owner-guard-coverage.test.mjs`.

### Slash-command registration

Each plugin uses its own copy of `src/commands/entry.ts` to register its
[commands](commands.md) at `session_start`. If `pi.getCommands()` is unavailable
or lists a prompt template with the exact unsuffixed command name, the plugin
retries pending registrations on a later start. Pi assigns `:N` suffixes as it
resolves extension commands, without checking templates. The plugin does not
predict suffixes or unregister commands for templates added later by
`resources_discover`.

Pi 1.10.0 calls `command.handler(args, ctx)` on the resolved command. Keep
handlers that display usage as methods: `this.invocationName` includes Pi's
suffix for duplicate names. When upgrading Pi, check the names in `--help`
as well as dispatch in both plugin load orders. The SDK tests also verify
that a matching unsuffixed template still expands when no other extension
claims the name.

## Formatting and local commit checks

Use the pinned Prettier with explicit paths for focused edits, for example
`node node_modules/prettier/bin/prettier.cjs --check docs/development.md`.
`npm run format` rewrites all non-ignored files, so avoid it during a scoped
edit. Never format `dist/` or staged preview output.

The optional `.githooks/pre-commit` runs lint and formatting checks on the
working tree, not just staged changes. Inspect
`git config --show-origin --get core.hooksPath` and
`git rev-parse --git-path hooks/pre-commit` before opting in with
`git config --local core.hooksPath .githooks`; do not overwrite an existing
hook setup. For performance benchmarks see [performance](performance.md).
