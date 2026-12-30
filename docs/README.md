# Pi Alehouse documentation

[**Open the gallery**](gallery.md) to follow one Agent from its route in Delegation to its work in the Subagents widget and its transcript in Agent Detail.

**[Install the prebuilt previews](products.md#pack-and-install-locally)** in Pi: use `/alehouse-stats`, `/alehouse-context` and `/alehouse-cost` for session monitoring (**Lantern**), or inspect saved roles and routes with `/alehouse-delegation settings` (**Steward**). Trusted Pi host code can also embed Steward through [`@pi-alehouse/steward/host`](contract-steward.md#explicit-host-integration) or use Hearth's Pi runtime or SDK-free Owner core directly through [`@pi-alehouse/hearth`](contract-hearth.md). Type `/alehouse-` in Pi's native command picker to discover commands from the plugins you loaded; see the [command index](commands.md).

## Use Alehouse

| I want to…                                                       | Read                                                              |
| ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| Install the four private local preview tarballs in Pi            | [Product direction and local installation](products.md)           |
| Configure delegation in Steward                                  | [Configuration guide](design/settings/delegation.md)              |
| Configure the one-row footer in `alehouse.yaml`                  | [One-row footer recipe and fitting](joinery-footer.md)            |
| Understand what persists when I reuse, stop or release an Agent  | [Agents, tasks and sessions](orchestration.md)                    |
| Choose models, thinking effort, roles and Owner capacity         | [Routing, presets, roles and capacity](routing.md)                |
| Inspect an Agent, steer a task or read Stats, Context and Cost   | [Panel and command guide](interface.md) · [Commands](commands.md) |
| Read an earlier result after Agent reuse or release              | [Runs in the Agents panel](interface.md#runs)                     |
| Know what can access files, the network, settings or credentials | [Security and authority boundaries](security.md)                  |
| Decide whether these previews support my workflow                | [Limits and support](limitations.md)                              |

## Delegate a task

In Steward, first [define a role and route](design/settings/delegation.md) and start a new Pi session. Run `/alehouse-delegation --status` to see which roles passed the startup tool check and which presets they use. Add a role name to preview its slots or see why it was excluded. `/alehouse-delegation settings` reads the saved settings instead. If delegation is Off, run `/alehouse-delegation on`. See the [parent tools quickstart](parent-tools-quickstart.md) for worked examples. For exact fields, budgets, pending questions and result paging, use the [tool contract](tool-contract.md). See [parent–Agent message ordering](interaction-ordering.md) for when a queued update blocks an instruction. [Runtime feedback](runtime-feedback.md) explains optional host-originated feedback (`source: "host"`).

## Product design

- [Product philosophy](philosophy.md): how to make work inspectable without prescribing a workflow or asking models to maintain the UI.
- [Runs design](design/runs.md): how Steward lets users inspect results retained by Hearth.

## Develop and verify

Start with the **[product contracts](contracts.md)** to decide which plugin or library owns a feature, which effects it must refuse, and what evidence is needed to change that boundary:

- [Hearth contract](contract-hearth.md) · [Steward contract](contract-steward.md) · [Lantern contract](contract-lantern.md) · [Joinery contract](contract-joinery.md)

The [glossary](glossary.md) fixes one word per concept for code, docs and messages. [Panel style](panel-style.md) fixes how panels look, speak and respond.

Edit `alehouse.yaml` directly, or use Steward's [fullscreen save review](interface.md#save-startup-defaults) to save mode, default preset and changed slots as startup defaults. Steward reads fresh YAML on demand for [`/alehouse-delegation settings`](commands.md#alehouse-delegation), one startup snapshot per Owner for [plugin delegation](contract-steward.md#plugin-installation-target), and one snapshot per open for [`@pi-alehouse/steward/host`](contract-steward.md#explicit-host-integration). Lantern reads YAML on interactive session start for the [user footer recipe](joinery-footer.md), panel label placement and [usage colors](design/settings/README.md#usage-colors), and on demand for `/alehouse-stats footer`. YAML also controls user-only [Owner capacity](routing.md#owner-capacity), [Agent roles](routing.md#agent-roles) and [role presets](routing.md#role-presets). Approval policy and site permission assembly live outside `alehouse.yaml` and outside this repository.

[Product scope](products.md) describes the four local previews—Hearth, Steward, Lantern and Joinery—how to pack and install them offline, and what belongs in a site deployment instead. [Architecture](architecture.md) maps each responsibility to its source. [Development](development.md) covers builds, tests and preview packaging. Use [performance](performance.md) for cache boundaries and offline benchmarks, and [validation scope](validation-evidence.md) to choose the right check. Consult [third-party integrations](third-party-integrations.md) for upstream boundaries and [gallery image provenance](assets/README.md) when reviewing the images.

## Settings reference

Steward ships the [configuration guide](design/settings/delegation.md) and [schema](design/settings/alehouse.schema.json). Run `/alehouse-delegation settings` to find both files locally. The source checkout also contains these notes:

- [`docs/design/settings/README.md`](design/settings/README.md) covers the `alehouse.yaml` format and trusted workspace overlay. It points to the [annotated example](design/settings/alehouse.example.yaml), [offline editor schema](design/settings/alehouse.schema.json) and overlay tests.
- [`docs/design/settings/panel-ownership.md`](design/settings/panel-ownership.md) covers the division of settings responsibilities across Steward and Lantern, including [the gated writer](design/settings/README.md#gated-writer-source).
