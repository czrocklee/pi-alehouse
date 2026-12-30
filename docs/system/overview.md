# System overview

The parent model supplies a reasoning difficulty. Steward's router turns it into a model, and
Hearth runs the Agent without knowing why that model was chosen. Lantern and Joinery take no
part in routing.

One **Owner** in Hearth runs all delegation for a session: it admits, queues, stops and
releases the work. Each Agent does one task at a time in its own child session, and Hearth
records each task as a **Run** ([glossary](../development/glossary.md#sessions-and-agents)).
Steward's panels only show the Owner's state and pass on what the user asks. The
[Hearth contract](hearth.md#owns-inputs-and-outputs) has the queueing and release rules.

```text
Steward ──> Hearth ──> Pi child sessions
   │
   └──────> Joinery <────── Lantern
```

Arrows mean "depends on". Pi supplies the sessions, models and credentials. There is no second
Pi installation or backend service.

## Source boundary

[Who owns what](README.md) decides which package may own an effect. This map finds the code.

| Area                                                      | Responsibility                                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `packages/hearth/core/`                                   | SDK-free Owner lifecycle, scheduling, retention, paging and accounting.                                       |
| `packages/hearth/runtime/`                                | Pi child sessions, parent claims, tool group binding, child-usage delivery and the child opener.              |
| `packages/hearth/tools/`                                  | Parent tool schemas/executors and the `tell_parent`/`ask_parent` communication tools.                         |
| `packages/steward/index.ts`, `host.ts`                    | Pi delegation plugin (`.`) and explicit host entry.                                                           |
| `packages/steward/router.ts`, `runtime/`, `settings/`     | Role routing, YAML snapshots and reports, save planning and commit, child activity and optional Stats source. |
| `packages/steward/supervision.ts`, `ui/`, `presentation/` | The Subagents widget, Agents and Delegation panels, save review and width-independent text projections.       |
| `packages/lantern/`                                       | Pi monitoring plugin (`/alehouse-stats`, `/alehouse-context`, `/alehouse-cost`) and optional footer.          |
| `packages/joinery/`                                       | Centered and docked panels, focus, selection, resize controls and shared number formatting for Pi TUI.        |
| `src/commands/`, `src/settings/`, `src/shared/`           | Per-plugin command registration helper, YAML envelope/appearance/report helpers and protocols.                |

## Accounting

Observed child usage sets a floor. A UI total does not prove complete billing.

- **Counted:** this Run's responses, compactions, standalone usage entries and tool results,
  through drain and across branches, each charge once. A reused child's earlier journal is
  not counted. If Hearth cannot check the journal, it marks the figures incomplete.
- **Attributed:** a tool result already includes nested calls. Its validated model shares go
  to those models and the rest to `unknown/tools`. Compactions submitted by extensions report
  no model, so they go to `compaction/unknown`. Totals are the sum of the model rows.
- **Not reported:** if the executor reports no usage, the roll-up is incomplete, with no
  invented model or charge. A Run that never reached the executor adds no such marker.
- **Delivered:** `bindAgentTools` records settled usage on the parent session as Pi
  `kind: "subagent"` entries, which never reach the model. It drains them at each tool result
  and turn end and when it closes the Owner, including at session shutdown, so Runs stopped by
  the close count. If usage is missing and no row can carry the warning, it sends one
  unattributed marker, not a charge.
- **Retried:** the next drain retries rows Pi is known not to have stored. If Hearth cannot
  tell, it does not retry the amount and marks that model's affected figures incomplete.
  Missing measurements mark every row of that drain. Usage still undelivered when the session
  closes is lost.

### Observed figures

Hearth, Steward and Lantern share calculations in `src/shared`, and Steward and Lantern also use
Joinery's [formatters](../../packages/joinery/README.md#figures). They share no live ledger.

A component's observed subtotal and whether anything was missing are separate facts:

| Observed subtotal | Complete        | Incomplete     |
| ----------------- | --------------- | -------------- |
| Zero              | Measured zero   | Unknown (`?`)  |
| Positive          | Observed amount | Observed floor |

Prompt tokens sum input, cache reads and cache writes. A missing component
keeps the known part of the sum but rules out a hit rate. The rate is cache
reads divided by the complete, finite, positive prompt total. Missing output
or cost alone does not change it.
