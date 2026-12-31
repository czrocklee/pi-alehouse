# Delegate by difficulty

The parent model rates a task from 1 to 5. Your preset turns that rating into a
model and an effort. You need one role and a preset for it. The round below sets up both.

## Your first round

This one summarizes a bit of text, so the Agent needs no file or shell tools.

1. **[Install Steward](install.md) and restart Pi.**
2. **Add a role and a preset.** Type `/alehouse-`, pick `/alehouse-delegation` and add
   `settings`. It prints the paths to your user `alehouse.yaml` and to the
   [configuration guide](../reference/settings/delegation.md#quick-start). Copy the guide's
   template, name the role `summarizer` and fill in your own models. **If you already have the
   file, don't replace it:** add the role and preset to it, as the guide explains.
3. **Turn delegation on.** Start a new session with `/new`. Check the five slots with
   `/alehouse-delegation --status summarizer`, then run `/alehouse-delegation on`. It stays
   on for this session only.
4. **Give Pi this task.** Once the Agent appears above the editor, press `Alt+A` to follow it:

   ```text
   Give this to a summarizer Agent and show me its answer:
   Checkout stops waiting for the bank after 10 seconds and tries again.
   Every try gets a new key, so the bank charges the customer twice.
   ```

## Difficulty

**The rating is about reasoning**, not the kind of task, how much work there is, what it
costs, how strict the requirements are, or what is blocking it.

| Slot | Reasoning needed                                                                                                                                 |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `d1` | Mechanical or already specified.                                                                                                                 |
| `d2` | Clear path in a narrow scope.                                                                                                                    |
| `d3` | Multiple reasoning steps within clear boundaries.                                                                                                |
| `d4` | Cross-component constraints or competing hypotheses within known patterns.                                                                       |
| `d5` | First-principles design or proof (coupled invariants or interleavings, elusive causes, unstated cross-system semantics), or a reasoning impasse. |

Renaming a hundred files is a `d1`. A two-line fix for an elusive race can be a `d5`.

## Model presets

A preset names one physical `provider/model` and one [effort](#effort) for each
slot. One model can fill several slots.

- **The route is fixed when the Agent is accepted.** Follow-up tasks keep it.
  For a different route, create a new Agent.
- **There is no fallback model.** Each slot has to match exactly one physical model in
  Pi. `PRESET_MODEL_UNAVAILABLE` means that ID is missing, registered more than once or
  belongs to a virtual model, which only the parent can use. Fix the preset.
- **Pi's model scope doesn't apply.** `enabledModels` and `--models` limit the
  parent's choices, not your slots.
- **A match doesn't mean you're signed in.** Routing doesn't check credentials or whether the
  provider is up, so an Agent can be accepted and then fail on its first request.

`/alehouse-delegation --status ROLE` shows whether each slot matches. The
[Delegation panel](follow-agents.md#delegation-panel) shows whether Pi has credentials.

### Effort

`inherit` (the default) follows the parent's thinking level. If the model doesn't support
it, the Agent gets the next level up, or the model's highest. `inherit` never turns thinking
on or off. A fixed effort never moves, so if the model doesn't support it, the Agent doesn't
start. See the [exact rules](../reference/settings/delegation.md#model-presets-and-routing).

### Role presets

Roles use `defaultPreset` unless `rolePresets` names another one. If that preset can't route
a task, Alehouse doesn't fall back to the default.

## Agent roles

A role says what an Agent is told to do and which tools it gets. Steward ships none, so
nothing can be delegated until you define one. Roles come only from your user file. The
configuration guide has [a template](../reference/settings/delegation.md#quick-start).

**The tool list is the only part that restricts anything.** Telling a role not to edit
files doesn't stop it if it has `bash`. At startup, Steward offers the
roles whose tools are active in the parent and can be loaded in a child.
[`/alehouse-delegation --status`](../reference/commands.md#alehouse-delegation)
shows which roles passed and what blocked the others.

All Agents share your directory, uncommitted changes included, and nothing locks files, so
give tasks that run together different files to edit.

## Delegation mode

The mode guides how much the parent hands off.

| Mode           | The parent model…                                                                                        |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| Manual         | assigns work only when you ask.                                                                          |
| Lead (default) | keeps key decisions and core work, and hands off independent pieces that take longer to do than explain. |
| Supervisor     | delegates hands-on work, runs tasks in parallel, then checks and combines the results.                   |

**A mode is guidance, not a gate.** No mode blocks `agent_spawn`. Only [Off](#off)
does. To write your own, define [`delegation.modes`](../reference/settings/delegation.md#modes).
It replaces all three packaged modes, so copy any you want to keep.

## Off

Sessions start Off unless your settings say `delegation.enabled: true`. While Off, the
parent has no `agent_*` tools. Turn delegation on from the
[Delegation panel](follow-agents.md#delegation-panel) or with `/alehouse-delegation on`;
choosing a preset doesn't.

You can't switch delegation Off while work is unfinished. Stop or finish the tasks, and
have the parent answer pending questions or release those Agents.

## Capacity

Each session limits how many tasks run at once per provider, how many Agents it keeps and
how many tasks wait. An idle Agent holds its place until released. See
[the defaults](../reference/settings/delegation.md#capacity).

## When changes take effect

| You change…                                                                              | It applies to…                                                                                                   |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `alehouse.yaml`                                                                          | The next session, so use `/new`, not `/reload`. Nothing watches the file.                                        |
| Mode, preset, slots or On/Off in the Delegation panel                                    | New Agents in this session. Nothing is saved unless you [review a save](follow-agents.md#save-startup-defaults). |
| Pi's settings for compaction, retries, transport, thinking budgets, images and the shell | New Agents. Each keeps the values the parent had when it was created.                                            |

`/new`, fork and clone start from the file. Resuming does too, except that Steward
restores the [default preset chosen on that branch](../system/steward.md#session-preset)
if it still exists, and `/tree` changes only that preset.

Changing the mode or On/Off can cost one prompt cache miss.

## How long things last

| Thing       | Lasts                                                                                                                                                                |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Agent**   | Until it's released. A follow-up continues the same conversation. Its name isn't reused.                                                                             |
| **Task**    | Each follow-up is a new task on the same Agent, numbered from 1. In the panels it's a Run, such as `oak #2`.                                                         |
| **Results** | Until the session's Owner (its delegation runtime) closes, even after the Agent is released. [Restarting Pi loses them](limits.md#retention-history-and-accounting). |

## When a task looks stuck

- **Queued:** It's waiting for another task's result or for room on its provider.
- **Finishing:** The work has stopped, but the Agent is still releasing resources.
  It can't take a follow-up yet.
- **Running for a long time:** There is a soft turn budget but no time limit.
  You can [ask it to stop](follow-agents.md#stop-a-task).
- **Completed, but something is missing:** Look for **turn limit reached**. A failed task
  can still have a useful partial result.
