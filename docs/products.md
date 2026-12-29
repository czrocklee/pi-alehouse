# Product direction and status

The supported product delivery target is prebuilt plugins installed in Pi, with libraries as dependencies where needed. The
[local packed previews](#preview-slice) are private `0.1.0-preview.0` tarballs.
Validate Steward delegation on the exact tarballs with
`npm run check:plugin-delegation -- "$previews"`. The separate
[Steward host entry](#steward-preview) is for trusted Pi host code. Public
release is pending.

## Product boundaries

This repository defines four standalone products: two libraries and two Pi
plugins. The **[product contracts](contracts.md)** are normative for their
responsibilities, allowed dependencies and prohibitions.

- **`@pi-alehouse/hearth`**: a non-autoloading, typed ESM library: the Pi subagent runtime at its root (`@pi-alehouse/hearth`) and the SDK-free Owner core at `@pi-alehouse/hearth/core`. Pi and TypeBox are optional peers that only the root needs.
- **`@pi-alehouse/steward`**: saved roles, per-role preset routing and work guidance for Hearth, as a Pi plugin and an explicit host entry (`@pi-alehouse/steward`, `@pi-alehouse/steward/host`) depending on Hearth, Joinery and `yaml@2.9.1`. The plugin shows the Agents supervision view; the host entry has no UI.
- **`@pi-alehouse/lantern`**: a standalone Pi monitoring plugin using Joinery and `yaml@2.9.1`. It does not depend on Hearth or Steward; compatible source observations are optional.
- **`@pi-alehouse/joinery`**: a non-autoloading, typed ESM library for Pi terminal layout, decoration and interaction (`@pi-alehouse/joinery`, `@pi-alehouse/joinery/controls`, `@pi-alehouse/joinery/format`).

Canonical product source directories are `packages/hearth`, `packages/steward`,
`packages/lantern` and `packages/joinery`. Hearth owns the
SDK-free Owner core (`core/`) and its Pi runtime (`runtime/`, `tools/`);
Steward owns roles, preset routing and supervision. Lantern and Steward have
standalone Pi entries in their respective `index.ts` files;
`packages/hearth/index.ts` and `packages/joinery/index.ts` are library
entries. Shared slash-command registration, shared YAML envelope/appearance
helpers and neutral cross-product protocols live under `src/{commands,settings,shared}`.
Joinery owns shared panel mechanics; feature panels and their actions belong to
the product that uses them. “Core”, “orchestration” and “observability”
describe responsibilities, not alternate package names.

There is no integrated launcher, vendored permission authority, suite package
or publication workflow in this repository. Standalone plugins do not choose a
permission backend, and no Alehouse permission backend is required to use them.

## Contents and target scope of the four packages

A user can install the plugins they want with their existing Pi provider and
permission setup without inheriting an operator's accounts, request tiers or
desktop configuration.

### Hearth: run agents from another product

- Own one session's Agent and Run lifecycle: admission, queue and execution
  slots, stop, release and confirmed shutdown. Keep questions,
  results, paging, local notification publication and usage settlement with that Owner.
- Offer a session-bound API: detached, non-consuming reads for observers;
  separate, explicitly authorized controls for the host. Opening a panel must
  never answer a question or consume an update or completion notice.
- Give a third-party Pi plugin a supported way to bind execution and permission
  checks without importing Steward internals. The state machine stays SDK-free
  in `/core`; the Pi runtime at the root adapts child sessions and the model
  tools.
- Take roles and an optional router from the caller. No model catalogue, preset,
  role policy, UI, automatic Owner creation on import, or Pi tool registration
  without an explicit `bindAgentTools` call.

### Steward: delegate work in Pi

- Supply Hearth's [parent tools](tool-contract.md) with user-defined roles,
  delegation modes, five-slot presets chosen per role, and routing against
  physical models the host actually provides. Sessions start Off unless the
  settings turn delegation on; the user can turn it on per session.
- Own the Subagents widget and the Agents panel (`Alt+A`). [Agent Detail](interface.md#agent-detail-and-transcript)
  shows the transcript and controls for live work. [Runs](interface.md#runs)
  lets users read earlier results even after an Agent is released. Neither
  view requires Lantern.
- Own the [Delegation panel](interface.md#delegation-panel) (`Alt+S`) and
  `/alehouse-delegation`: turning delegation on or off, this session's mode,
  default preset, slot models and efforts (for new Agents only), the
  [session handoff](contract-steward.md#session-handoff) that keeps those choices
  for a new session another extension's command starts, and read-only
  `settings [--json]` inspection of saved `alehouse.yaml`. Only the plugin
  offers a [gated fullscreen save](interface.md#save-startup-defaults) for
  mode, default preset and changed slots, not On/Off.
- Ask Hearth to bind each child to the parent with the role's requested tool
  set. Steward does not choose permission policy: a host with no permission backend needs no approval
  plugin or YOLO setting. If an embedding selects guards or requires ask
  forwarding, it must bind them to each actual child; a missing required
  binding blocks execution.

### Lantern: observe a Pi session without changing it

- Ship `/alehouse-stats`: observed session activity, model latency and throughput,
  tool timings and errors. Show attached source observations only after a
  compatible producer attaches to the current session. Do not create an Owner
  to fill an empty panel.
- `/alehouse-context` opens the [Context panel](interface.md#context-panel) for
  main-session occupancy and its estimated composition. `/alehouse-cost` opens the
  Cost panel: Pi-accounted session cost and tokens by model. Both work without a
  custom footer, Steward or a running Agent.
- Keep Pi-accounted totals separate from per-Run observations: they overlap,
  and unknown is not zero. Reporting settled child usage to Pi remains an
  execution responsibility, not Lantern's.
- No execution controls, permission decisions, account polling, model calls,
  or external telemetry. Do not replace the footer, terminal title or another
  plugin's layout as the price of using the dashboard. An explicit
  [footer recipe](joinery-footer.md) mounts the one-row footer when configured.

### Joinery: lay out and decorate Pi terminal components

Ship the resizable centered frame and the shared column of docked panels, with
Inlaid/Inset labels, keyboard and pointer controls, and bounded body selection.
The consumer supplies the content and owns the panel's lifetime. A plugin can
use the same visual language without importing Steward or Lantern. Keep private
Pi renderer hooks behind the library. The [footer and tray guide](joinery-footer.md)
describes how Lantern fits the footer row and places it at the bottom in regular mode.
The mounting extension chooses whether to replace Pi's footer. Product state,
actions and permission decisions stay outside Joinery.

### What belongs to a personal or site deployment instead

| In the four packages                                                  | Configure or compose outside this repository                                                                                 |
| --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Preset schema, exact routing, choice of effort and user-defined roles | Actual models for each slot, account aliases, personal prompts and whether delegation starts on                              |
| Respect an explicitly chosen host model and its capabilities          | Multi-account auth wiring, request-tier tables, paid-tier injection and account quota observers                              |
| Exact child binding and no bypass of host-required guards             | Permission backend and policy, hard-deny extensions, human approval UI and site-specific settings                            |
| Local observations, opt-in display and read-only integration points   | Desktop panels, terminal title, preferred footer/theme/shortcuts, Nix/Home Manager modules and which plugins to load into Pi |

Site-specific permission assembly, account routing and Nix configuration live
outside this repository (for example, in an operator's `nixos-config`), never
in an npm install script or any product package.

## Preview slice

All four artifacts are private `0.1.0-preview.0` npm tarballs. They are not
registry releases, and packing or installing them locally does not by itself
establish release acceptance.

### Hearth preview

Hearth has two entries. `@pi-alehouse/hearth/core` exports
`OwnerController`, types, and host ports for leases, Agent sessions and
history; it is SDK-free and has no model-tool API. The host explicitly opens an
Owner and supplies its adapters. Give read-only integrations `owner.reader` for
Run views, pending updates (`pendingUpdates`) and result pages.

The package root, `@pi-alehouse/hearth`, opens an Owner with plain or
host-bound Pi children (`openPluginSession`, `openHearthSession`). Opening
returns the parent tool definitions. `bindAgentTools` registers those tools as
a group on the parent and installs the lifecycle and usage hooks. The
communication tools run in each child, not in the parent. Hearth takes roles
and an optional router from its caller; without a router new Agents use the
parent's model. The root needs Pi 1.10.0
and `typebox` from the host, declared as optional peers. Hearth has no npm
dependencies. Importing either entry starts nothing, registers nothing with Pi
and provides no permission policy or OS sandbox. See [`packages/hearth/README.md`](../packages/hearth/README.md) for
the embedding contract and example.

### Steward preview

Steward's plugin is its only Pi autoload. It registers
[`/alehouse-delegation`](commands.md#alehouse-delegation).
`/alehouse-delegation settings` reads fresh YAML on demand to print a text
report of saved delegation settings, their sources and [usage colors](design/settings/README.md#usage-colors).
`--json` reports sorted role names, the effective default preset, any explicit
role presets and a settings state,
not role instructions, readiness or a live route. It opens no Owner and registers no model tools.

[Plugin delegation](contract-steward.md#plugin-installation-target) reads one
YAML snapshot per Owner and asks Hearth to open a plugin Owner, whose real
parent tools Hearth registers in Pi's `resources_discover` after
`session_start`, giving explicitly installed Owners the first opportunity to
open. Each role routes through its [role preset](routing.md#role-presets), else
the default. If the selected YAML is invalid, no roles are configured or no
role passes the startup check against the parent's active tools, inspection
stays available without an Owner or parent tools. Otherwise, even with
delegation Off, the plugin can open an Owner and keep its parent tools hidden.
Passing the startup check does not guarantee a child will start: Hearth
verifies the tools again in the child. With an open Owner in the TUI,
the plugin shows the [Subagents widget and Agents panel](interface.md#subagents-widget)
for it, and the [Delegation panel](interface.md#delegation-panel) changes
this session's routing for new Agents without writing YAML. To change defaults
for future Owners, edit YAML directly or use the panel's separate
[`G`/`W` save review](interface.md#save-startup-defaults) in fullscreen Pi 1.10.0.
Plain children load the extensions Pi loads for every session in that directory,
without Alehouse's own plugins, and get the role's tools from the parent's
active ones plus the communication tools. No permission plugin is required.
If you rely on one, [check its child-session support](third-party-integrations.md#connecting-a-permission-plugin).
Extensions passed with `-e` stay with the parent.

The tarball's separate `@pi-alehouse/steward/host` subpath exports
[`openStewardSession`](contract-steward.md#explicit-host-integration) and
`createStewardRouter`; Hearth's
[`createPiChildOpener`](contract-steward.md#optional-sdk-child-opener) and child
types come from `@pi-alehouse/hearth`. **Do not use `openStewardSession` to
probe availability.** Calling it reserves the parent for the host in this
runtime, even if opening fails or returns `off`, `no_roles` or `no_routes`.
Trusted host code passes the live parent context and either `{ sdk }` or
`{ openChild }`. Steward reads one YAML snapshot and opens an Owner only with
`delegation.enabled: true` and at least one role the host can supply. The
default Owner guard is in-memory; it requires no file lock and does not
coordinate separate Pi processes. The host
binds required guards in each child, registers and activates the returned
parent tools and owns teardown. The explicit host entry does not write YAML.

`node scripts/stage-package.mjs steward <new-dir>` stages the plugin and
explicit host closures, the packaged modes (`lib/packages/steward/defaults.yaml`)
and the offline configuration guide and schema (`lib/docs/design/settings/`).
The tarball contains no CLI, role catalogue or permission implementation. It pins `@pi-alehouse/hearth`, `@pi-alehouse/joinery`
and `yaml@2.9.1`, with no `@gotgenes/pi-permission-system` or `pi-web-access`
dependency.
The host supplies Pi and TypeBox. See
[`packages/steward/README.md`](../packages/steward/README.md).

### Lantern preview

Lantern registers [three commands](commands.md#shipped-plugin-commands).
`/alehouse-stats` shows live observations since the session
opened, not a replacement footer or a billing history. Stats starts with the
main session only until a compatible in-process producer attaches a source to
that session via the optional
[`pi-alehouse:lantern:stats-source-attach:v1` handshake](../packages/lantern/README.md#attach-a-source).
The source ID identifies an observation stream, not a Steward role. Neither
Steward nor Hearth is required.

Run `/alehouse-context` or `/alehouse-cost` for the current session's context composition or
Pi-accounted cost and tokens. Fullscreen commands open pinned Joinery panels; regular mode
gives a text summary. Changing the footer does not reset accounting or close
those panels. The host supplies Pi AI, the coding agent SDK and TUI; Lantern
depends on `@pi-alehouse/joinery` for panel controls and on `yaml@2.9.1` for its
[footer recipe](joinery-footer.md), panel label placement and [usage colors](design/settings/README.md#usage-colors).
Set `ui.footer` in the Pi agent directory's `alehouse.yaml`; absent a recipe,
Lantern leaves the host footer alone. `/alehouse-stats footer` prints a read-only report
of saved values for all three along with the user YAML path to edit. Lantern
registers no model tools, account poller, routing policy or Owner.

### Joinery preview

Import `@pi-alehouse/joinery` from an ESM consumer with access to its
host-provided Pi TUI 1.10.0 peer. Joinery has no dependency on Hearth, Steward or
Lantern, registers no Pi extension and requires no personal
settings or install-time behavior. Its `@pi-alehouse/joinery/controls`
entry supplies frame chrome, key hints, tabs, resize, selection and dock controls
to custom views, and `@pi-alehouse/joinery/format` prints figures the same way. See [`packages/joinery/README.md`](../packages/joinery/README.md)
for usage. The complete Pi plugin example (`examples/joinery-panel.ts`) is
available in the source checkout.

### Pack and install locally

Install verified local tarballs into a directory you control, then add the
installed plugin directories to Pi's `packages` list. No source
checkout is needed on the target machine. The tarballs are not available as
published npm packages. Inspect the tarballs and obtain `SHA256SUMS` from a
trusted source. A matching checksum identifies the bytes, not the publisher.

For an offline install of all four tarballs into a new consumer, supply
`yaml@2.9.1` for Steward and Lantern from a prepopulated npm cache or a
verified local tarball. Use Bash, replace the example paths and choose a new
consumer directory. Stop if any step fails. Keep `SHA256SUMS` in the packer's
original order and format. Before creating the consumer, the example computes
all four checksums and compares the complete list with that file. `cmp` is
silent on success.

```bash
previews=/absolute/path/to/verified-previews
consumer=/absolute/path/to/new-consumer
cache=/absolute/path/to/prepopulated/npm-cache
yaml_input=yaml@2.9.1
```

Use a scratch copy of the cache if it must remain unchanged. The `yaml_input`
pin above requires the exact YAML package and its metadata in your cache. If
you have the exact YAML tarball instead, set the input as below:

```bash
runtime=/absolute/path/to/verified-runtime-tarballs
yaml_input="$runtime/yaml-2.9.1.tgz"
```

Install the local artifacts together so npm can satisfy Steward's exact Hearth
and Joinery and Lantern's exact Joinery requirements from the local tarballs:

```bash
(
  set -eo pipefail
  archives=(pi-alehouse-{hearth,joinery,lantern,steward}-0.1.0-preview.0.tgz)
  (cd "$previews" && sha256sum -- "${archives[@]}" | cmp - SHA256SUMS)
  inputs=()
  for archive in "${archives[@]}"; do inputs+=("$previews/$archive"); done
  trial=$(mktemp -d)
  mkdir "$consumer" "$trial/npm-home"
  touch "$trial/user.npmrc" "$trial/global.npmrc"
  printf '%s\n' '{"private":true,"type":"module"}' > "$consumer/package.json"
  env -i PATH="$PATH" HOME="$trial/npm-home" COREPACK_ENABLE_NETWORK=0 \
    npm install --prefix "$consumer" --offline --ignore-scripts --legacy-peer-deps \
    --omit=dev --no-audit --no-fund --no-update-notifier --workspaces=false \
    --userconfig "$trial/user.npmrc" --globalconfig "$trial/global.npmrc" --cache "$cache" \
    "${inputs[@]}" "$yaml_input"
)
```

If npm reports `ENOTCACHED`, the offline install did **not** complete. Do not
retry online as part of this procedure. To install a subset, keep the four-file
check and narrow only the inputs to npm. Lantern needs Joinery and `yaml@2.9.1`, and Steward needs Hearth, Joinery and
`yaml@2.9.1`. Hearth and Joinery
alone can install with an empty scratch cache. `--legacy-peer-deps` keeps
automatic peer installation off. Use your separately installed compatible Pi
host, and make its peers resolvable from your consumer if importing a
peer-dependent library outside the Pi loader.

In trusted per-user Pi `settings.json`, add only the installed plugin
directories you want to the existing `packages` list. For example, to use
Steward and Lantern in `pi`:

```json
{
  "packages": [
    "/absolute/path/to/new-consumer/node_modules/@pi-alehouse/steward",
    "/absolute/path/to/new-consumer/node_modules/@pi-alehouse/lantern"
  ]
}
```

Hearth and Joinery are libraries; do not register them as plugins. With no
roles, or while delegation is Off, Steward provides settings inspection without
parent tools. The plugin does not
invoke `@pi-alehouse/steward/host` on your behalf. Start `pi` without
`--no-extensions` to load the configured plugins. Type `/alehouse-` in Pi's
native command picker to discover the [direct commands](commands.md). With both
plugins and no name conflicts, look for `/alehouse-context`, `/alehouse-cost`,
`/alehouse-delegation` and `/alehouse-stats`. `/alehouse-delegation settings --json`
can report `no_roles` on a successful installation. Run
`/alehouse-delegation settings` to locate your user `alehouse.yaml` and
Steward's installed [configuration guide](design/settings/delegation.md)
and [JSON Schema](design/settings/alehouse.schema.json).

For an authorized one-off local trial, use a separate scratch cwd, HOME, XDG
state and `PI_CODING_AGENT_DIR`, and load one installed plugin directly without
editing settings (substitute `lantern` for `steward`):

```sh
pi --offline --no-extensions -e "$consumer/node_modules/@pi-alehouse/steward"
```

`--offline` disables Pi's startup network activity; it does not block network
access by prompts or tools, isolate extension code or authorize a live-provider trial.

#### Upgrade or remove plugins

For an upgrade, [install the new archives in a new consumer](#pack-and-install-locally).
Different builds can have the **same preview version and filenames**. Check the
new build's own trusted `SHA256SUMS`. Don't install over the old directory or
mix the two builds' packages. For removal alone, skip the install.

1. Read any [Run results](interface.md#runs) you need before leaving. Finish
   or stop work, release Agents and **exit Pi**. Retained Runs do not survive
   a restart. Don't use `/reload` with an open Owner. If you're removing the
   active Joinery theme, switch to another theme before exiting.
2. In Pi's user `settings.json`, **replace** each old plugin directory in
   `packages` with its new path, or remove the entry to stop loading that
   plugin. Don't append a second copy. Keep unrelated entries and settings.
   Update or remove any `themes` path into the old Joinery directory.
   Leave `alehouse.yaml` in place: Steward and Lantern share it.
3. Restart Pi. In the command picker, check that the plugins you kept each
   supply their [commands](commands.md) once. Inspect saved settings with
   `/alehouse-delegation settings --json` for Steward and `/alehouse-stats footer`
   for Lantern. After removal, check the picker rather than sending a missing
   command: Pi can treat it as a prompt.

If the new setup fails, exit Pi and restore the old paths. Retire an old
consumer only when nothing else uses it, including any theme or library.
Removing a plugin from `packages` doesn't uninstall files or erase sessions.

#### Optional Pi theme: alehouse-base16-terminal

Use [alehouse-base16-terminal.json](../packages/joinery/themes/alehouse-base16-terminal.json)
if your terminal already uses the [extended Base16 palette](design/settings/README.md#usage-colors),
for example a tinted-kitty Base16 scheme with `color16` through `color21`.
The theme leaves the terminal palette unchanged. It uses index 16 (`base09`)
for `thinkingXhigh`, 17 (`base0F`) for `thinkingMax`, 20 for dim text and 19
for the selection background. On a stock xterm palette the last two are blue.
If your terminal doesn't have the extended palette, keep your current Pi theme.
Neither plugin requires this theme.

**HTML export:** Pi 1.10.0 converts indexed colors using its built-in xterm
approximation, not your terminal palette. Even if the theme looks right in Pi,
dim text exports as `#0000d7`, which can be hard to read on a dark background.
For a more readable export, choose the built-in `dark` or `light` theme in
`/settings` → Theme, run `/export`, then switch back.

Pi identifies themes by their JSON `name`, not the filename. You can keep a
separate `base16-terminal` theme.

**Light terminals:** Pi 1.10.0 treats this theme as dark, so the selected
OpenRouter name in `/login` can be hard to read. Instead of installing the
original, save a personal copy as `themes/my-base16-light.json` under your Pi
agent directory (default `~/.pi/agent`). Change the top-level `name` to
`"my-base16-light"` and add `"appearance": "light"` alongside it. Restart Pi
and choose **`/settings` → Theme → `my-base16-light`**.

**Unmodified theme:** If Pi already lists `alehouse-base16-terminal`, don't
install another copy. Otherwise, choose **one** installation method:

- **Theme only:** Save the linked JSON as `themes/alehouse-base16-terminal.json` under
  your Pi agent directory (default `~/.pi/agent`). No Alehouse package is required.
- **From an installed preview:** Both plugins depend on Joinery, which ships
  the same file. Append its absolute path to `themes` in your user `settings.json`,
  preserving your existing entries. For the installation above:

  ```json
  {
    "themes": [
      "/absolute/path/to/new-consumer/node_modules/@pi-alehouse/joinery/themes/alehouse-base16-terminal.json"
    ]
  }
  ```

Restart Pi and choose **`/settings` → Theme → `alehouse-base16-terminal`**. This changes
Pi's interface, not just the Alehouse panels. To switch back, select your previous theme.

#### Maintainers: pack the four tarballs

From the source checkout with locked development inputs already installed
(`npm ci --ignore-scripts`):

```sh
pack_root=$(mktemp -d)
previews="$(realpath -- "$pack_root")/previews"
node scripts/pack-previews.mjs "$previews"
(cd "$previews" && sha256sum -c SHA256SUMS)
```

Use a new destination under a canonical parent path, with no symlink
components or leading `-` in the argument. The packer runs npm offline with lifecycle
scripts disabled, an isolated cache and no workspace, ancestor, user or global
`.npmrc`. It outputs four tarballs and `SHA256SUMS`, not their npm dependencies.
See [development](development.md#local-product-previews) for stage-only
inspection and validation scope.

## Preview verification and remaining scope

The [standalone product gate](development.md#standalone-product-gate)
(`npm run check:products -- "$previews"`) tests the exact four supplied archives
in an offline consumer. Its plugin discovery and saved status checks do not
establish child binding or release readiness. With both plugin load orders,
the gate checks [Stats and Cost after a scripted plugin Run](validation-evidence.md#npm-products).
It separately exercises a real SDK child through the explicit Steward host
entry with a scripted model and synthetic guards.
`npm run check:plugin-delegation -- "$previews"` checks an installed Run
through the Pi CLI. It also uses scripted Pi SDK sessions to inspect retained
Runs and [save delegation settings](validation-evidence.md#stewards-fullscreen-save-review)
in the fullscreen renderer.

`test/{hearth,steward,lantern,joinery}/packaging/*-package.test.mjs`
exercise packed artifacts: a third-party typed Hearth host, on-demand YAML
settings inspection and public entrypoint resolution from installed Steward,
installed Lantern monitoring and footer-inspection commands, and Joinery panels
used by a separate consumer. These are offline fixtures, not registry, provider or
human acceptance.

**Explicit host evidence is separate.** An installed host-consumer fixture
must show a real child spawn and Run through `@pi-alehouse/steward/host`,
refusal at the applicable binding boundaries and confirmed shutdown. A saved
status result or named YAML route is not that evidence. Even a positive
synthetic host fixture does not establish Pi integration, linked upstream
permission behavior or human approval. Keep live host/provider trials, site
deployment and publication separately authorized.
