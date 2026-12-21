# Pi Alehouse

Pi Alehouse is a Linux repository of four private `0.1.0-preview.0` packages for [Pi](https://github.com/earendil-works/pi): two plugins (**Steward**, **Lantern**) and two ESM libraries (**Hearth**, **Joinery**). Users install verified local tarballs in Pi; these are private local previews, not published npm releases.

**[Install the previews](docs/products.md#pack-and-install-locally)** · **[Documentation](docs/README.md)** · [Slash commands](docs/commands.md) · [Product contracts](docs/contracts.md) · [Support and limits](docs/limitations.md)

## Four products

- **Hearth** (`@pi-alehouse/hearth`, `@pi-alehouse/hearth/core`): Pi subagent runtime library. The root binds plain (in the parent's environment) or host-bound Pi child sessions, the parent tools and their lifecycle to one Owner per parent session; `/core` is the SDK-free Owner for Agents, Runs, scheduling, cooperative stop, bounded result paging and cleanup.
- **Steward** (`@pi-alehouse/steward`, `@pi-alehouse/steward/host`): saved roles, per-role preset routing and work guidance for Hearth. Its Pi plugin contributes [`/alehouse-delegation`](docs/commands.md#alehouse-delegation) (session switching, the Delegation panel and read-only `settings [--json]` inspection) plus [configured plugin delegation](docs/contract-steward.md#plugin-installation-target) with children that load the parent's installed extensions; its [explicit host entry](docs/contract-steward.md#explicit-host-integration) (`openStewardSession`, `createStewardRouter`) serves trusted hosts. With delegation open in the TUI, the plugin also shows the Subagents widget and Agent Detail (`Alt+A`). Requires `@pi-alehouse/hearth`, `@pi-alehouse/joinery` and `yaml@2.9.1`.
- **Lantern** (`@pi-alehouse/lantern`): Session activity (`/stats`, plus `/stats footer` for read-only footer and panel-label settings inspection), context occupancy (`/context`), cost and tokens by model (`/cost`) and optional [`ui.footer`](docs/joinery-footer.md) monitoring plugin. Requires `@pi-alehouse/joinery` and `yaml@2.9.1`.
- **Joinery** (`@pi-alehouse/joinery`, `@pi-alehouse/joinery/controls`): Non-autoloading TUI library for centered and docked panels, focus handoff and body-bounded text selection.

## Delegate and supervise work

In Steward, the parent model assigns a reasoning difficulty from 1 to 5 rather than naming a model. You define roles in user `alehouse.yaml` and map difficulties `d1`–`d5` to physical host models and thinking effort in a five-slot preset. Sessions start **Off** until you turn delegation on in the Delegation panel or set `delegation.enabled: true`; Agents already admitted keep their role, model and effort across follow-up tasks. See [routing and presets](docs/routing.md) and the [parent tools quickstart](docs/parent-tools-quickstart.md).

Steward's Subagents widget and Agent Detail inspect active Agents, tasks, transcripts and retained results, while Lantern's **`/stats`**, **`/context`** and **`/cost`** observe the main Pi session and any attached sources without replacing Pi's footer by default. See the [panel guide](docs/interface.md) and [Agents, tasks and sessions](docs/orchestration.md).

![Model activity in a main session and its attached sources](docs/assets/stats-panel.svg)

_An earlier Stats dashboard from a working session. The values are observations, not defaults._

Agents share the parent's working directory; Alehouse does not create worktrees or provide an OS sandbox. Steward plugin delegation children load the extensions Pi loads for every session in that directory, without Alehouse's own plugins, so an installed permission plugin binds them as it binds the parent; extensions passed with `-e` stay with the parent. A role picks from the parent's active tools, every child also has `tell_parent` and `ask_parent`, and no credentials are copied. Explicit hosts using `@pi-alehouse/steward/host` own child guard binding, parent tool registration and teardown, and site permission assembly lives outside this repository. See [security](docs/security.md).

## Pack, install and verify locally

Pack all four tarballs offline from a checkout with locked development dependencies installed (`npm ci --ignore-scripts`):

```sh
pack_root=$(mktemp -d)
previews="$(realpath -- "$pack_root")/previews"
node scripts/pack-previews.mjs "$previews"
(cd "$previews" && sha256sum -c SHA256SUMS)
```

Validate the checkout with `npm run check`, and validate the exact packed tarballs with `npm run check:products -- "$previews"` and `npm run check:plugin-delegation -- "$previews"`. Run [`/alehouse`](docs/commands.md#alehouse) in Pi to list subcommands contributed by the plugins you loaded. See [offline installation](docs/products.md#pack-and-install-locally) and [development](docs/development.md).

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · Created by Yang Li.
