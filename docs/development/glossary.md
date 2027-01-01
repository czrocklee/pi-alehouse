# Glossary

One word per concept. Use these terms in code, comments, tests, docs and any
text a user or model reads. **Not** lists words that must not name the concept.
Names defined by Pi or another project keep their own words (`SettingsManager`,
`tsconfig`, pi-subagents' `subagents:child:*`).
[`product-naming.test.mjs`](../../test/repo/packaging/product-naming.test.mjs)
checks for many of the words under **Not**; review catches the rest.

[Documentation home](../README.md) · [Compatibility index](../reference/protocols.md#compatibility-index)

## Sessions and Agents

| Term                            | Meaning                                                                                                                                                   | Not                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| **parent session** (**parent**) | The Pi session whose model delegates. It holds the Owner and the parent tools. Its model is the **parent model**.                                         | main session, main model, main agent (outside Lantern), parent agent |
| **user**                        | The person driving Pi.                                                                                                                                    | human                                                                |
| **main session**                | Lantern only: the session the user drives. Lantern observes it without knowing about children.                                                            |                                                                      |
| **Owner**                       | Hearth's controller for one live parent session and generation: admission, queueing, execution slots, retained results and release.                       |                                                                      |
| **Agent**                       | A named reservation for one role, route and working directory that does one task at a time in its child session.                                          | worker, subagent, child                                              |
| **subagent**                    | The general category, for readers who know the word: "Pi subagent runtime", package introductions and the Subagents widget's title. Elsewhere, say Agent. |                                                                      |
| **child session** (**child**)   | The Pi session an Agent's tasks run in.                                                                                                                   | worker                                                               |
| **task**                        | One piece of work given to an Agent, numbered from 1 per Agent. Models and users see tasks.                                                               | job                                                                  |
| **Run**                         | Hearth's execution record for one admitted task, even while queued. Steward shows these records in **Runs**. Model tools call the work a **task**.        |                                                                      |
| **stop**                        | A cooperative request to end a Run without releasing its Agent (`agent_stop`, `stop`, `stopping`, `stopped`, and Agent Detail's **Stop**).                | cancel, interrupt (for stopping a task or Run)                       |
| **plugin delegation**           | Steward's plugin opening Hearth for the parent in Pi (`openPluginSession`).                                                                               | stock delegation                                                     |
| **plain child**                 | A child that plugin delegation opens. It loads the extensions Pi loads for every session in that directory, without Alehouse's own plugins.               | stock child, ordinary child                                          |
| **explicit host**               | Trusted code that opens Steward or Hearth itself (`@pi-alehouse/steward/host`, `openHearthSession`) and binds its own children.                           |                                                                      |
| **host-bound child**            | A child an explicit host binds, built by Hearth (`{ sdk }`) or by the host (`{ openChild }`).                                                             | host-built child, hosted child                                       |
| **child opener**                | The function that opens one child for Hearth. Every child, plain or host-bound, goes through one.                                                         |                                                                      |
| **guard**                       | An extension that can block a tool call, such as a **permission plugin** (pi-permission-system). A guard binds a child only if the child loads it.        | policy (for the extension)                                           |
| **Run gate**                    | The extension Hearth adds last to every child (`runGate`). It refuses input and tool calls once the Run no longer accepts them.                           | sandbox                                                              |
| **event**                       | A message on Pi's event bus, such as Hearth's child session events.                                                                                       | notice                                                               |
| **completion notice**           | The message that tells the parent model a task finished.                                                                                                  |                                                                      |
| **update**                      | What a child sends the parent model with `tell_parent`.                                                                                                   |                                                                      |
| **question**                    | What a child asks the parent model with `ask_parent`.                                                                                                     |                                                                      |

## Delegation

| Term                     | Meaning                                                                                                                                                     | Not                                                                 |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| **delegation**           | The parent model handing a task to an Agent by role and reasoning difficulty, then checking and integrating the result.                                     | orchestration (in user-facing text; there is no workflow to define) |
| **role**                 | A user-defined `delegation.roles` entry: a description, literal instructions and a tool list. It labels an Agent and is never a permission.                 | profile, agent type                                                 |
| **communication tools**  | `tell_parent` and `ask_parent`. Every child has them, and roles never list them. A child's tools are its role tools plus these.                             | child tools                                                         |
| **parent tools**         | The nine `agent_*` tools the parent model uses to manage Agents. User-facing text may call them the `agent_*` tools.                                        | management tools, delegation tools, agent tools                     |
| **model tools**          | Any tool a model can call. Hearth builds the parent tools and the communication tools.                                                                      |                                                                     |
| **preset**               | A named set of five slots under `delegation.models.presets`. `on`, `off` and `settings` are reserved and aren't preset names.                               |                                                                     |
| **slot**                 | One of a preset's `d1`–`d5`: a physical model and an effort.                                                                                                | model slot, difficulty slot                                         |
| **reasoning difficulty** | The parent model's 1–5 rating for a new Agent (`reasoning_difficulty`). It selects the slot.                                                                | strength, reasoning rating                                          |
| **thinking level**       | Pi's reasoning setting for a model, from `off` to `max`.                                                                                                    | reasoning level                                                     |
| **effort**               | A slot's thinking choice: a fixed thinking level, or `inherit` to follow the parent's.                                                                      |                                                                     |
| **route**                | The exact provider, model and thinking level an Agent gets, fixed at admission from its role's preset and the reasoning difficulty. **Routing** chooses it. |                                                                     |
| **mode**                 | `delegation.mode`: a named guideline on how the parent organizes work with Agents. Guidance, never a gate.                                                  |                                                                     |
| **session choice**       | A change to On/Off, mode, default preset or a slot for this session only, never saved by itself.                                                            | live setting                                                        |
| **session handoff**      | A new session that keeps the unsaved session choices, through Steward's `pi-alehouse:steward:session-handoff:v1`.                                           | carryover, session transfer                                         |

## Settings and code

| Term                                      | Meaning                                                                                                                                         | Not                                |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **settings**                              | Values saved in `alehouse.yaml` or in Pi's own settings files. One field is a **setting**.                                                      | preferences, config, configuration |
| **user settings**, **workspace settings** | The two `alehouse.yaml` **layers**: `<Pi agent directory>/alehouse.yaml`, and `<cwd>/.pi/alehouse.yaml`, read only with Pi's **project trust**. | global settings, project settings  |
| **configure**, **configured**             | The verb and the state for settings in place, as in the `configured` state of `/alehouse-delegation settings --json`.                           |                                    |
| **options**                               | What code passes to open or create something. Options may include callbacks.                                                                    | settings                           |
| **spec**                                  | An Agent's admitted, fixed values: role, working directory, route and any fields its router adds (`AgentSpec`, `RunView.spec`).                 | config, settings                   |

## Interface

| Term                 | Meaning                                                                                                                                                              | Not               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| **panel**            | A framed Joinery surface, centered or docked. Joinery's `panel*` controls draw its frame, labels, close control and text selection.                                  | popover           |
| **dock**             | The bottom-right column that docked panels share above Pi's input area (`joinDock`).                                                                                 |                   |
| **Subagents widget** | Steward's roster of Agents above the editor, titled **Subagents**.                                                                                                   | Agent widget      |
| **Agents panel**     | Steward's `Alt+A` panel, with Agent Detail and Runs views.                                                                                                           |                   |
| **Agent Detail**     | The Agents panel's view with one tab per Agent, its transcript and controls for live work.                                                                           |                   |
| **Runs**             | The read-only view of the current Owner's Runs and retained results, including those of released Agents.                                                             |                   |
| **Run badge**        | A child extension's display-only report for one key in one Run. Its **icon** is the text shown beside the model in Agent Detail.                                     |                   |
| **supervision view** | The Subagents widget and Agents panel together.                                                                                                                      |                   |
| **Delegation panel** | Steward's docked panel (`Alt+S`, fullscreen Pi only) for session choices. `G` or `W` opens a separate save review.                                                   | preset picker     |
| **save review**      | Steward's separate fullscreen confirmation for writing supported routing values to a user or trusted workspace settings file.                                        |                   |
| **panel appearance** | The choice every Joinery panel in the process shares: **Inlaid** (labels on the frame) or **Inset** (labels inside it). Lantern and Steward apply `ui.borderLabels`. | shared preference |
| **preferred width**  | The width a panel asks for when it shares a column. Layout only; never saved.                                                                                        | width preference  |
| **usage**            | Tokens and cost that responses report, summed per model, Run, Agent or session (`UsageLedger`, `ModelUsage`).                                                        | spend             |
| **cost**             | The money part of usage, in USD; a floor while some usage is unpriced (`cost_partial`, `costPartial`).                                                               | spend             |
| **cache-hit rate**   | The share of input tokens read from the cache, `?` unless the prompt count is complete. `CHR` in tight tables; colored by `ui.cacheHitRate`.                         | cache-read share  |
| **Cost panel**       | Lantern's per-model table of Pi-accounted cost and tokens (`/alehouse-cost` or the footer's `cost` figures). Title: **Usage · estimated cost** (short: **Usage**).   | Usage panel       |
