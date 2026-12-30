# Pi Alehouse

**The parent model says how hard the task is. You decide which model does the work.**

Pi Alehouse adds delegation and monitoring to [Pi](https://github.com/earendil-works/pi). Agents run as child sessions of the one you talk to, the **parent**, all in the same Pi process.

_Private preview for Pi 1.10.0 on Linux. Not on npm._

**[See it in the gallery](docs/gallery.md)** ([interactive ↗](https://czrocklee.github.io/pi-alehouse/)) · **[Install](docs/user/install.md)** · [Your first round](docs/user/delegate.md#your-first-round) · [Documentation](docs/README.md) · [Limits](docs/user/limits.md)

[![Five slots, three models. A line joins each slot, d1 to d5, to the model that does the work. Below them, the Delegation panel lists the model and effort of each slot in a preset.](docs/assets/gallery/delegation.svg)](docs/gallery.md)

## Why

Handing off a task raises two questions: how hard is it, and which model should do it?

The parent model has just read the task, so it can judge the first. It can’t be expected to answer the second. It doesn’t know which models you have, what they cost you or which one came out last week. Let it choose anyway, and your prompts fill up with model names that go out of date, while the model decides what you spend. Choose by kind of task instead, and a trivial review gets your best model while a rename that hides a race gets your cheapest.

So Alehouse keeps the questions apart. The parent rates the reasoning from `d1` to `d5`. You decide once, in your settings, what each rating gets. The test for every change here: **could you replace every model tonight without changing how the parent delegates tomorrow?**

Work you hand off is also easy to lose sight of. Asking models for checklists and progress reports costs tokens and gets you claims nobody measured. Alehouse shows what it already has: the conversation, the open question, the running tool and the recorded cost.

The full reasoning is in two decision records: [rate difficulty, not models](docs/decision/0001-rate-difficulty-not-models.md) and [keep views passive](docs/decision/0002-keep-views-passive.md).

## Five slots, no model names

This is all the parent has to say to start an Agent:

```json
{
  "agent": "oak",
  "role": "reviewer",
  "reasoning_difficulty": 4,
  "label": "Trace the extra charge",
  "prompt": "Some customers were charged twice for one order. Find where the second charge comes from. Don't edit. Cite the file and line."
}
```

[`agent_spawn`](docs/reference/parent-tools.md#agent-names-and-spawn) has no field for a model or an effort, and it rejects fields it doesn’t know. Those choices are yours, in `alehouse.yaml`. This is the preset in the picture above, but one model can fill all five slots:

```yaml
version: 1
delegation:
  models:
    defaultPreset: gpt-medium
    presets:
      gpt-medium:
        version: "1"
        slots:
          d1: { model: openai-codex/gpt-6-luna, effort: medium }
          d2: { model: openai-codex/gpt-6.1-terra, effort: medium }
          d3: { model: openai-codex/gpt-6.3-astra, effort: medium }
          d4: { model: openai-codex/gpt-6.3-astra, effort: high }
          d5: { model: openai-codex/gpt-6.3-astra, effort: xhigh }
```

You also need a role. [Your first round](docs/user/delegate.md#your-first-round) sets up both and gives you a task to try.

- **The rating is about reasoning, not the amount of work.** Renaming a hundred files is a `d1`. A two-line fix for an elusive race can be a `d5`. See [the whole scale](docs/user/delegate.md#difficulty).
- **A slot matches exactly one physical model in Pi, or the Agent doesn’t start.** There’s no fallback.
- **The route is fixed when the Agent is accepted.** Follow-up tasks keep its role, tools, model and effort.

## What happens after the call

- **Questions.** An Agent can end its turn to ask the parent something. Only the parent’s answer resumes it. Reading the question in a panel doesn’t.
- **Stopping.** Stop is a request, and a running tool may take a while to end. Tasks have a soft turn budget but [no time limit](docs/user/limits.md#lifecycle-and-stop).
- **Memory only.** Agents, transcripts and results belong to the session. Restarting Pi loses them.
- **Cost.** Each Agent’s usage is recorded in the parent’s Pi session, where the model can’t see it. A missing cost shows as `?`, never as zero, and a partial one gets a `≥`. See [how it’s counted](docs/system/overview.md#accounting).

There’s no workflow to define. You set the goal, and the parent decides what to hand off, what can run in parallel and how to check it.

## What’s on tap

| Package     | Kind    | What it owns                                                                                                                                     | Contract                          |
| ----------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------- |
| **Steward** | Plugin  | Roles, presets and routing, plus the panels for following Agents (`Alt+A`) and changing this session’s routes (`Alt+S`).                         | [Steward](docs/system/steward.md) |
| **Lantern** | Plugin  | Session activity, context and cost: `/alehouse-stats`, `/alehouse-context`, `/alehouse-cost` and an optional footer. Works alone, with no setup. | [Lantern](docs/system/lantern.md) |
| **Hearth**  | Library | The Agent runtime: child sessions, the queue and the `agent_*` tools. Its core doesn’t import Pi.                                                | [Hearth](docs/system/hearth.md)   |
| **Joinery** | Library | Terminal panels: centered or docked, with tabs, focus, mouse selection and resizing.                                                             | [Joinery](docs/system/joinery.md) |

The [system overview](docs/system/overview.md) shows how they fit together. You can build on Hearth and Joinery without the plugins. A trusted host can open Steward through its [host entry](docs/system/steward.md#explicit-host-integration) and bind its own child sessions.

## What it doesn’t do for you

- **It doesn’t isolate files.** Agents share your working directory, uncommitted changes and Git state. Nothing locks files and there are no worktrees, so give tasks that run together different files to edit.
- **A role isn’t a sandbox.** Agents run in Pi’s process, under your user account. Only the role’s tool list restricts them. “Review only” means nothing to a role that has `bash`.
- **It doesn’t check your guards.** Agents load the extensions Pi loads for every session in the directory, but not ones you pass with `-e`. A permission plugin has to support child sessions and forward approvals itself.
- **It doesn’t redact.** Alehouse never copies the API keys or sign-in tokens stored in Pi. But transcripts and results show whatever the Agent saw, and if the parent shares its conversation, any secret you pasted there goes along word for word.

Read [security](docs/system/security.md) before you give an Agent file or shell tools.

## Work on it

[Build, test and pack it](docs/development/README.md) from a checkout. Pi loads the packed plugins, not the checkout. Before you change anything, see [who owns what](docs/system/README.md).

[MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md) · Created by Yang Li.
