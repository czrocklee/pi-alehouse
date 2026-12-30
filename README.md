# Pi Alehouse

Delegate work in [Pi](https://github.com/earendil-works/pi). Follow an Agent from the model it gets to the tool it calls, without asking it for a progress report. _Private preview for Linux._

**[Install the previews](docs/products.md#pack-and-install-locally)** · **[Interactive gallery ↗](https://czrocklee.github.io/pi-alehouse/)** · [Documentation](docs/README.md) · [Slash commands](docs/commands.md) · [Product contracts](docs/contracts.md) · [Support and limits](docs/limitations.md)

<!-- gallery:start -->

_These views use the real fullscreen UI with scripted tasks, messages and usage. The models shown are examples, not defaults._

[![Lead mode with gpt-medium selected. The diagram highlights oak’s route, d4. Model and effort by slot: d5: gpt-6.3-astra, xhigh; d4: gpt-6.3-astra, high; d3: gpt-6.3-astra, medium; d2: gpt-6.1-terra, medium; d1: gpt-6-luna, medium.](docs/assets/gallery/delegation.svg)](docs/assets/gallery/delegation.svg)

Follow **oak** through the **gpt-medium** preset. The parent picks **d4** for a code review, so oak gets **gpt-6.3-astra** with **high** effort. [Delegation](docs/interface.md#delegation-panel) starts Off. You supply the roles and presets.

[<picture><source media="(max-width: 670px)" srcset="docs/assets/gallery/subagents-narrow.svg">![Expanded Subagents: oak (reviewer/d4) is reading packages/lantern/monitor-dock.ts. elm needs an answer, birch is queued, pine is searching and ash has finished.](docs/assets/gallery/subagents.svg)</picture>](docs/assets/gallery/subagents.svg)

Expand [Subagents](docs/interface.md#subagents-widget). **elm** needs an answer and **birch** is waiting for **pine** to finish. Under **oak**, you can see which file it’s reading.

[![oak (reviewer/d4), task #2: Trace the first key. You ask: “I typed 2 before resizing. Does the next key still go to my draft?” oak updates the parent: “Yes. Typing cancels the pending focus request, so your draft keeps the 2 and the next key.”](docs/assets/gallery/detail.svg)](docs/assets/gallery/detail.svg)

[Read the conversation](docs/interface.md#agent-detail-and-transcript), expand a tool call, or [send a message](docs/interface.md#send-a-message-to-a-running-task) while the Agent works.

**[See all 16 views →](docs/gallery.md)** · Steer a task, inspect a question, revisit a result and compare model and tool usage.

[How the gallery is made](docs/assets/README.md)

<!-- gallery:end -->

## Four products

Two plugins (**Steward**, **Lantern**) and two ESM libraries (**Hearth**, **Joinery**). All four are private Linux `0.1.0-preview.0` packages. Install verified local tarballs, not a source checkout or an npm registry release.

- **Hearth** (`@pi-alehouse/hearth`, `@pi-alehouse/hearth/core`): Pi subagent runtime library. The root binds plain (in the parent's environment) or host-bound Pi child sessions, the parent tools and their lifecycle to one Owner per parent session; `/core` is the SDK-free Owner for Agents, Runs, scheduling, cooperative stop, bounded result paging and cleanup.
- **Steward** (`@pi-alehouse/steward`, `@pi-alehouse/steward/host`): saved roles, per-role preset routing and work guidance for Hearth. Its Pi plugin contributes [`/alehouse-delegation`](docs/commands.md#alehouse-delegation) (session switching, the Delegation panel and read-only `settings [--json]` inspection) plus [configured plugin delegation](docs/contract-steward.md#plugin-installation-target) with children that load the parent's installed extensions; its [explicit host entry](docs/contract-steward.md#explicit-host-integration) (`openStewardSession`, `createStewardRouter`) serves trusted hosts. With delegation open in the TUI, the plugin also shows the Subagents widget and the Agents panel (`Alt+A`), including [retained Runs](docs/interface.md#runs). Requires `@pi-alehouse/hearth`, `@pi-alehouse/joinery` and `yaml@2.9.1`.
- **Lantern** (`@pi-alehouse/lantern`): Session activity (`/alehouse-stats`, plus `/alehouse-stats footer` to inspect the footer, panel labels and [usage colors](docs/design/settings/README.md#usage-colors)), context occupancy (`/alehouse-context`), cost and tokens by model (`/alehouse-cost`) and optional [`ui.footer`](docs/joinery-footer.md) monitoring plugin. Requires `@pi-alehouse/joinery` and `yaml@2.9.1`.
- **Joinery** (`@pi-alehouse/joinery`, `@pi-alehouse/joinery/controls`, `@pi-alehouse/joinery/format`): Non-autoloading TUI library for centered and docked panels, focus handoff and body-bounded text selection. Includes an [optional `alehouse-base16-terminal` Pi theme](docs/products.md#optional-pi-theme-alehouse-base16-terminal) for terminals with an extended Base16 palette.

## Delegate and supervise work

Steward ships an offline [configuration guide](docs/design/settings/delegation.md) with a minimal role and model preset, plus a [JSON Schema](docs/design/settings/alehouse.schema.json). Run `/alehouse-delegation settings` in Pi to locate both files and your user `alehouse.yaml`.

In Steward, the parent model assigns a reasoning difficulty from 1 to 5 rather than naming a model. You define roles in user `alehouse.yaml` and map difficulties `d1`–`d5` to physical host models and thinking effort in a five-slot preset. Delegation defaults to **Off**. Once at least one role is available, use `/alehouse-delegation on` or the fullscreen Delegation panel to enable it for this session. Set `delegation.enabled: true` for future sessions. Agents already admitted keep their role, model and effort across follow-up tasks. See [routing and presets](docs/routing.md) and the [parent tools quickstart](docs/parent-tools-quickstart.md).

Use Steward's Subagents widget and Agents panel to inspect Agents, tasks, transcripts and retained results. In Lantern, **`/alehouse-stats`** measures activity in the main session and any attached sources. **`/alehouse-context`** estimates what occupies the main session's context. **`/alehouse-cost`** groups usage recorded in Pi's session journal by model, including child usage already recorded there. None requires replacing Pi's footer. See the [panel guide](docs/interface.md) and [Agents, tasks and sessions](docs/orchestration.md).

Agents share the parent's working directory; Alehouse does not create worktrees or provide an OS sandbox. Steward plugin delegation children load the extensions Pi loads for every session in that directory, except Alehouse's own plugins. A guard passed with `-e` or supplied by an SDK host stays with the parent. A role can request only active parent tools the child can load; every child also has `tell_parent` and `ask_parent`. No credentials are copied. Explicit hosts using `@pi-alehouse/steward/host` own child guard binding, parent tool registration and teardown, and site permission assembly lives outside this repository. See [security](docs/security.md).

## Pack, install and verify locally

Pack all four tarballs offline from a checkout with locked development dependencies installed (`npm ci --ignore-scripts`):

```sh
pack_root=$(mktemp -d)
previews="$(realpath -- "$pack_root")/previews"
node scripts/pack-previews.mjs "$previews"
(cd "$previews" && sha256sum -c SHA256SUMS)
```

Validate the checkout with `npm run check`, and validate the exact packed tarballs with `npm run check:products -- "$previews"` and `npm run check:plugin-delegation -- "$previews"`. Type `/alehouse-` in Pi to find [commands](docs/commands.md) from the plugins you loaded. See [offline installation](docs/products.md#pack-and-install-locally) and [development](docs/development.md).

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · Created by Yang Li.
