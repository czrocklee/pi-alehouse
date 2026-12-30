# Pi Alehouse

**The parent model says how hard the task is. You decide which model does the work.**

When a [Pi](https://github.com/earendil-works/pi) session hands off a task, the parent model doesn’t pick a model. It rates the thinking involved, from `d1` to `d5`. Your preset turns that rating into an exact model and effort. Then pull up a stool: you can see what each Agent is reading, which one is waiting for an answer and what it actually said.

_Private preview for Pi 1.10.0 on Linux. Not on npm._

**[Install the previews](docs/products.md#pack-and-install-locally)** · **[Interactive gallery ↗](https://czrocklee.github.io/pi-alehouse/)** · [Documentation](docs/README.md) · [Commands](docs/commands.md) · [Limits](docs/limitations.md)

<!-- gallery:start -->

_These views use the real fullscreen UI with scripted tasks, messages and usage. The models shown are examples, not defaults._

[![Lead mode with gpt-medium selected. The diagram highlights oak’s route, d4. Model and effort by slot: d5: gpt-6.3-astra, xhigh; d4: gpt-6.3-astra, high; d3: gpt-6.3-astra, medium; d2: gpt-6.1-terra, medium; d1: gpt-6-luna, medium.](docs/assets/gallery/delegation.svg)](docs/assets/gallery/delegation.svg)

The parent rates this review **d4**. It never names a model. Your preset does: with **gpt-medium**, oak gets **gpt-6.3-astra** with **high** effort. [Delegation](docs/interface.md#delegation-panel) starts Off. You supply the roles and presets.

[<picture><source media="(max-width: 670px)" srcset="docs/assets/gallery/subagents-narrow.svg">![Expanded Subagents: oak (reviewer/d4) is reading packages/lantern/monitor-dock.ts. elm needs an answer, birch is queued, pine is searching and ash has finished.](docs/assets/gallery/subagents.svg)</picture>](docs/assets/gallery/subagents.svg)

Expand [Subagents](docs/interface.md#subagents-widget). **elm** needs an answer and **birch** is waiting for **pine** to finish. Under **oak**, you can see which file it’s reading.

[![oak (reviewer/d4), task #2: Trace the first key. You ask: “I typed 2 before resizing. Does the next key still go to my draft?” oak updates the parent: “Yes. Typing cancels the pending focus request, so your draft keeps the 2 and the next key.”](docs/assets/gallery/detail.svg)](docs/assets/gallery/detail.svg)

[Read the conversation](docs/interface.md#agent-detail-and-transcript), expand a tool call, or [send a message](docs/interface.md#send-a-message-to-a-running-task) while the Agent works.

**[See all 16 views →](docs/gallery.md)** · Steer a task, inspect a question, revisit a result and compare model and tool usage.

[How the gallery is made](docs/assets/README.md)

<!-- gallery:end -->

## Five slots, no model names

A model can judge a task it has just read. It can’t be expected to know which models you have, what they cost you or which one came out last week. So Alehouse only asks it the first question. There’s no model field for it to fill in.

| The parent picks | When the thinking is                                  |
| ---------------- | ----------------------------------------------------- |
| `d1`             | Mechanical, or already spelled out                    |
| `d2`             | A clear path in a narrow scope                        |
| `d3`             | Several steps within clear boundaries                 |
| `d4`             | Across components, or between competing explanations  |
| `d5`             | From first principles, or stuck after everything else |

The rating is about reasoning, not the amount of work or the kind of task. Renaming a hundred files is still a `d1`. A two-line fix for an elusive race can be a `d5`.

**What goes in each slot is up to you.** Put something quick and cheap in `d1` and keep the strong stuff for `d5`, or pour the same model into all five. When a better model comes out, change the slot. The parent keeps rating tasks the way it did before.

If a slot’s model isn’t available, the Agent doesn’t start. Alehouse won’t quietly substitute another one, and it tells the parent not to change the rating to get around the problem. Once an Agent starts, it keeps its model and effort for every follow-up task. See [routing and presets](docs/routing.md).

## House rules

- **The panels don’t run up a tab.** They show what Alehouse already tracks to run the work. No Agent has to keep a checklist or write progress reports to fill them.
- **Looking changes nothing.** Opening a panel never answers a question or takes a message meant for the parent model.
- **We count. We don’t guess.** “Three tasks finished” is a count. “75% done” assumes someone knows how much is left. An unknown cost is marked as unknown, never shown as zero.
- **There’s no set menu.** You set the goal. The parent model decides what to hand off and how to check it, with no plan to register first.

More in the [product philosophy](docs/philosophy.md).

## What’s on tap

Install either plugin, or both. Steward needs both libraries below and Lantern needs Joinery. The [install steps](docs/products.md#pack-and-install-locally) cover them.

| Plugin      | What it’s for                                                                                                                                                                                                                                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Steward** | Hands work to Agents and lets you follow it. Watch the Subagents widget, open transcripts and [earlier results](docs/interface.md#runs) with `Alt+A`, or change routes with [`/alehouse-delegation`](docs/commands.md#alehouse-delegation).                                                                                                       |
| **Lantern** | Shows where a session’s time, context and money went: [`/alehouse-stats`](docs/commands.md#alehouse-stats), [`/alehouse-context`](docs/interface.md#context-panel) and [`/alehouse-cost`](docs/interface.md#footer-and-cost-panel). It works without Steward and leaves Pi’s footer alone unless you configure [its own](docs/joinery-footer.md). |

Building your own Pi extension? Use the libraries directly:

| Library     | What it’s for                                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hearth**  | Runs Agents in Pi child sessions, with queueing, questions, cooperative stop and retained results. Its core has no Pi SDK dependency. See the [contract](docs/contract-hearth.md).                                              |
| **Joinery** | Draws the panels: centered or docked, with tabs, focus handling and text selection. Includes an [optional Pi theme](docs/products.md#optional-pi-theme-alehouse-base16-terminal). See the [contract](docs/contract-joinery.md). |

Trusted host code can also open Steward through its [explicit host entry](docs/contract-steward.md#explicit-host-integration).

## Your first round

1. **[Install the previews](docs/products.md#pack-and-install-locally).** Pi loads the packed plugins, not this source checkout. No tarballs yet? [Pack them](#brew-it-yourself) first.
2. **Add a role and a preset.** A role says what an Agent is for and which tools it gets. Alehouse ships no roles and picks no models for you. Run `/alehouse-delegation settings` to find your `alehouse.yaml` and the [configuration guide](docs/design/settings/delegation.md), which has a template to copy.
3. **Open the house.** Start a new session with `/new`, then run `/alehouse-delegation on`. Delegation is off until you say so.
4. **Hand something off.** Ask Pi to give a task to an Agent, then press `Alt+A` to follow it.

Only want to look at your own session? Install Lantern and run `/alehouse-stats`. It doesn’t need an `alehouse.yaml`.

## Before you delegate

- **Agents share your working directory,** including uncommitted changes. Alehouse doesn’t create worktrees, so give tasks that run together different files to edit.
- **A role is not a sandbox.** Agents run in Pi’s process, under your user account. A role’s tool list decides which tools an Agent gets. Telling it to “only review” won’t stop it from editing files if that list includes `bash`.
- **Make sure your guards reach the Agents.** Agents load the extensions Pi loads for every session in the directory, but not ones you pass with `-e`. A permission plugin must also support child sessions. Alehouse doesn’t check that for you.

Alehouse copies no credentials. Read [security](docs/security.md) before you give an Agent a shell.

## Brew it yourself

To pack all four `0.1.0-preview.0` tarballs from a checkout, install the locked dependencies with `npm ci --ignore-scripts`, then run:

```sh
pack_root=$(mktemp -d)
previews="$(realpath -- "$pack_root")/previews"
node scripts/pack-previews.mjs "$previews"
(cd "$previews" && sha256sum -c SHA256SUMS)
```

`npm run check` tests the checkout. To test the tarballs you just packed, run `npm run check:products -- "$previews"` and `npm run check:plugin-delegation -- "$previews"`. If you want to work on Alehouse itself, start with [development](docs/development.md) and the [product contracts](docs/contracts.md).

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · Created by Yang Li.
