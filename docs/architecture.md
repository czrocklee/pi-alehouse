# Architecture

Pi Alehouse is a repository of four modular packages for the host Pi process:
two non-autoloading ESM libraries (**Hearth**, **Joinery**) and two Pi
plugins (**Steward**, **Lantern**). The host supplies SDK sessions,
the model runtime and credentials; there is no second Pi installation or
backend service. For the Agent, Run and Owner concepts, see
[orchestration](orchestration.md).

## Source boundary

The [product contracts](contracts.md) decide which module may own an effect.
The map below locates the implementation in this repository.

| Area                                                      | Responsibility                                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/hearth/core/`                                   | SDK-free Owner lifecycle, scheduling, retention, paging and accounting.                                       |
| `packages/hearth/runtime/`                                | Pi child sessions, parent claims, tool group binding, child-usage delivery and the child opener.              |
| `packages/hearth/tools/`                                  | Parent tool schemas/executors and the `tell_parent`/`ask_parent` communication tools.                         |
| `packages/steward/index.ts`, `host.ts`                    | Pi delegation plugin (`.`) and explicit host entry.                                                           |
| `packages/steward/router.ts`, `runtime/`, `settings/`     | Role routing, YAML snapshots and reports, save planning and commit, child activity and optional Stats source. |
| `packages/steward/supervision.ts`, `ui/`, `presentation/` | The Subagents widget, Agents panel, Delegation and save review, plus width-independent text projections.      |
| `packages/lantern/`                                       | Pi monitoring plugin (`/alehouse-stats`, `/alehouse-context`, `/alehouse-cost`) and optional footer.          |
| `packages/joinery/`                                       | Centered and docked panels, focus, selection, resize controls and shared number formatting for Pi TUI.        |
| `src/commands/`, `src/settings/`, `src/shared/`           | Per-plugin command registration helper, YAML envelope/appearance/report helpers and protocols.                |

In the [packed previews](products.md#preview-slice), Hearth's typed package
root is the Pi subagent runtime (`openPluginSession`, `openHearthSession`,
`bindAgentTools`, `createPiChildOpener`), and `@pi-alehouse/hearth/core` is the
SDK-free Owner lifecycle and host ports. The core imports
nothing from the runtime, Pi or TypeBox. Other products must not import Hearth
internals. Steward is Hearth's router: it reads saved roles and presets and
gives Hearth roles, capacity, work guidance and a `HearthRouter` that picks
each new Agent's preset by role and its slot by `reasoning_difficulty`.

Steward's Pi plugin entry reads fresh YAML for `/alehouse-delegation settings`; plugin
delegation separately reads one startup snapshot and asks Hearth to open a plugin
Owner, whose real parent tools Hearth registers in `resources_discover` after
`session_start`, so explicitly installed Owners can open first. The plugin
Owner's children load the parent's installed extensions, without Alehouse's
own plugins. Steward's separate
[`@pi-alehouse/steward/host` entry](contract-steward.md#explicit-host-integration)
reserves the parent for the host before reading YAML. Even a refusal or failed
open keeps plugin delegation off for that parent in this runtime. A successful
open creates a parent-bound Hearth Owner from one snapshot; Hearth enforces
one Owner per parent session ID in memory. The host binds the real child sessions and any required guards,
registers the parent tools and owns teardown. Neither product chooses a
permission backend or requires one when the host uses none.

Only Hearth's Promise-handling leaf (`packages/hearth/core/discard-async-result.ts`)
imports Node's `isPromise` brand check. Synchronous ports reject native
Promises without consulting an object's `then`. History ports can return either
a Promise or a synchronous reference; Hearth projects the reference data
without treating it as a thenable.

`AgentSessionPort` is the SDK-free execution seam; `PiAgentSessionAdapter` is
its concrete Pi implementation. Runtime reports execution and drain facts to
the Owner. It does not admit or release Runs independently. Supervision UI
(`packages/steward/ui/`) only projects Owner state; it owns presentation and
painted input, never an SDK session or a second lifecycle. An explicit user
Stop is routed to the Owner with the identity of the Run it targets; rendering
cannot issue it. `AgentsPanel` hosts `AgentDetailView` (transcript, Info,
Stop and Message) and `RunsView` (read-only list, Result and Info). It owns
navigation between them, including whether `Esc` has a view to return to.

`ui/run-presentation.ts` maps Run facts to labels and marks. `ui/run-fields.ts`
lays out those facts for both views. Neither imports a view. Agent Detail adds
live child activity and Agent totals in `ui/agent-detail-fields.ts`.
Runtime and UI can both use `presentation/`, while runtime must not import UI or Joinery.

[Joinery](products.md#joinery-preview) owns panel frames, focus, pointer
capture, selection and resize in `packages/joinery/`. A plugin can open a text
panel from `@pi-alehouse/joinery` or use `@pi-alehouse/joinery/controls` to
frame its own view. Stats, Context and Cost belong to Lantern; the Agents
panel and Delegation belong to Steward. Each owns its content and actions, and none
imports Joinery's private `internal/` files.

In [Lantern's dock adapter](../packages/lantern/monitor-dock.ts),
`createPinnedDockSlot` owns the pin, its mount and teardown for all three
views. Cost uses only that layer and never requests the keyboard.
`createInspectorDock` adds command and delayed focus requests for Stats and
Context. Lantern decides when to request or cancel focus; [Joinery](contract-joinery.md#content-and-host-effects)
handles the transfer and return. The footer can pin any of the three without
moving focus.

Lantern uses `packages/lantern/footer.ts` to mount a [configured row](joinery-footer.md) and
`footer-layout.ts` to paint it from user-only `ui.footer` at interactive
session start, leaving the host footer alone by default. Lantern also applies
YAML `ui.borderLabels` to Joinery's shared panel appearance at interactive
session start; Steward applies the same value from each Owner's snapshot.
Each plugin resolves [usage colors](design/settings/README.md#usage-colors) from
its own snapshot, outside Joinery. None of Lantern's views depends on Steward or Hearth.

Lantern's `/alehouse-stats footer` reads `<Pi agent directory>/alehouse.yaml` and, only
with current Pi project trust, `<cwd>/.pi/alehouse.yaml` on demand to report
the saved footer, label placement and usage colors, plus the user file path to edit.
Users can edit `alehouse.yaml` directly. Only the Steward plugin's
[fullscreen save review](contract-steward.md#settings-changes) can write its
limited routing fields; Lantern and the explicit host entry do not write.
There is no watcher or live apply.

## Ownership and lifecycle

`OwnerController` is the only lifecycle authority. Admission reserves capacity
and result budget together. The scheduler sees those same
reservations to decide what can run, and cleanup knows which Run and Agent own
them before anything is released. Adapters report facts; one Owner makes state
transitions against the original Run identities.

There is one Owner for the live parent session, with a FIFO admission queue.
The earliest dependency-ready Run with an available slot can start; an unmet
dependency or saturated provider need not block later eligible work. By default
there are four executing slots per admitted provider ID, sixteen resident
reservations (including queued and completed-unreleased Agents), and sixteen
queued Runs. Steward resolves user-only [capacity](routing.md#owner-capacity)
and [roles](routing.md#agent-roles) before opening an Owner; both remain fixed
for that Owner. Models under one provider ID share slots. Accepted request
replay is scoped to the Owner and call identity, not semantic deduplication.

An execution slot is released after actual execution exit. The Agent's
reservation remains through finalization and confirmed cleanup; uncertain cleanup quarantines instead of permitting reuse. Runs have
cooperative stop and a soft turn budget, not a wall-clock execution
deadline. Closing seals admission and drains the Owner permanently. Never
`/reload` or swap runtime under an open Owner; see
[limitations](limitations.md) for operational precautions.

## Roles and working directory

Steward admits user-defined role IDs, inline instructions and exact tool lists
from user `delegation.roles`. The role stays pinned across reuse. Children
inherit the parent's admitted cwd and project trust. They share local files,
dependencies and Git state; Alehouse does not allocate or manage working
copies, so the parent coordinates overlapping work.
See [security](security.md) for plugin and explicit-host child boundaries.

## State, retention, and history

Live Agents, Runs, results, request identities, updates and questions are
bounded Owner memory. There is no automatic eviction, durable outbox or restart
hydration. Result limits cover retained and reserved text, not total heap.
Model observations consume updates and completion notices only after valid local
publication; this is not a receipt from the SDK or model. See the
[tool contract](tool-contract.md) for paging and publication rules.

Child sessions run in memory, so there is no persisted child journal or cold
history: a Run's transcript and result last only while its Owner retains them.

## Accounting

Observed child usage sets a floor. The Pi adapter counts responses,
compactions, standalone usage entries and tool results from this Run through
drain, never a reused child's earlier journal. Standalone usage and compactions
submitted by extensions at turn or activity boundaries update live usage. Those
compactions report no model, so their charges go to `compaction/unknown`.
After drain, Hearth checks entries appended since the Run began across branches.
It counts missed notifications by entry ID and excludes each summary already
billed at `compaction_end` by matching Pi 1.10.0's usage object once per charge.
If the journal cannot be checked, Hearth marks the reported figures incomplete.
Tool results already include nested calls. Hearth counts each result once,
assigning validated model shares and recording the remainder as `unknown/tools`.
Totals derive from model shares. Before adding charges, Hearth prefixes a
physical model key with `/model/` if it starts with `compaction/` or `/model/`
or equals `unknown/tools`. This keeps replies separate from summaries and tool
remainders even across Runs. Hearth removes that escape on delivery and marks
[the source](development.md#compatibility-index) on ambiguous records. Older
child records without a marker still count `compaction/…` as summaries and
`unknown/tools` as tool usage. Charges already combined cannot be split again.

If the executor reports no usage, the Owner marks the roll-up incomplete
without inventing a model share or charge. A Run that never reached the
executor adds no such marker.

Hearth's `bindAgentTools` records settled usage on the parent session at each
tool result and turn end. It drains again when it closes the Owner, including at
session shutdown, to count Runs stopped by the close. Registering the returned
tools by hand does not install these hooks. If a listener throws,
Hearth checks the entire Pi 1.10.0 session for the exact usage object, even if
the listener moved the leaf. The Owner retries known unstored rows
(`unreported_usage`) at the next drain. If the journal check itself fails,
Hearth cannot distinguish a refusal from an already stored charge. It skips
that amount rather than risk counting it twice. Positive components of that
row remain incomplete for that model only. The next drain sends a zero-amount
warning under the same model, or attaches the warning to new usage of that
model. Missing measurements still qualify every row in the drained ledger.
Undelivered usage is lost when the session closes. A UI total does not prove
complete billing.

### Observed figures

Hearth and Lantern use [usage attribution](../src/shared/usage-attribution.mjs)
to interpret Pi entries. Steward and Lantern use [usage figures](../src/shared/usage-figures.mjs)
for the selected Run and the whole session respectively, and Joinery's
[formatters](../packages/joinery/README.md#figures) to print them. They share calculations,
not a live ledger. Hearth supplies Run and Agent totals. Steward decides how
to fit those figures in the [Subagents widget](interface.md#subagents-widget);
hiding a column changes neither the ledger nor Agent Detail.

A component's observed subtotal and whether anything was missing are separate facts:

| Observed subtotal | Complete        | Incomplete     |
| ----------------- | --------------- | -------------- |
| Zero              | Measured zero   | Unknown (`?`)  |
| Positive          | Observed amount | Observed floor |

Prompt tokens sum input, cache reads and cache writes. A missing component
keeps the known part of the sum but rules out a hit rate. The rate is cache
reads divided by the complete, finite, positive prompt total. Missing output
or cost alone does not change it. See [display conventions](interface.md#agent-detail-and-transcript).
