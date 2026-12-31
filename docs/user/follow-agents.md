# Follow your Agents

Steward shows who's working, what they did and where the next task will go. Opening a view
never answers a question or uses up a message meant for the parent model.

| I want to…                           | Open                                                         |
| ------------------------------------ | ------------------------------------------------------------ |
| See who's working, waiting or done   | [Subagents widget](#subagents-widget), above the editor      |
| Read what an Agent did, or step in   | [Agent Detail](#agent-detail-and-transcript), `Alt+A`        |
| Reread the result of an earlier task | [Runs](#runs), `Alt+A` then `R`                              |
| Check or change where a `d4` will go | [Delegation panel](#delegation-panel), `Alt+S` in fullscreen |

`Alt+A` works in regular mode and in fullscreen. The Delegation panel needs fullscreen. In
regular mode, [`/alehouse-delegation`](../reference/commands.md#alehouse-delegation) can turn
delegation on or off and choose the default preset. To change the mode or slots, use
fullscreen or edit `alehouse.yaml`. If a control or its confirmation is missing, enlarge the
terminal. Keys for moving, resizing and selecting are the same [in every panel](panels.md).

## Subagents widget

In fullscreen, click **Subagents** to expand the list, or a row to open that Agent.

A row shows turns used and allowed, context use in your [usage colors](panels.md#usage-colors)
and cost: this task's, then the Agent's total in parentheses. `?` is unknown, not free, and
`≥` means at least. When two clocks show, the current turn comes first. A narrow terminal
drops figures; open Agent Detail and press `I` for all of them.

- **`needs answer`** means the parent can answer now. **`asked`** only records that
  there was a question.
- **`run warning`, `failed` or `draining`**: open the Agent and press `I` for why.
- **`preparing`** means a tool call is being written. The tool hasn't run.
- **A failed task** leaves the roster a few turns after its Agent is released. Find it in
  [Runs](#runs).

## Agent detail and transcript

`Alt+A` opens the **Agents** panel on Agent Detail. If the roster is empty but there
are results to read, it opens [Runs](#runs) instead.

| Key                                  | Action                                                         |
| ------------------------------------ | -------------------------------------------------------------- |
| `←` / `→`, `h` / `l`, `Tab` or a tab | Choose an Agent.                                               |
| `Home`, `End`                        | Go to the start, or to the end and follow new output.          |
| `I`                                  | Switch between the transcript and Info.                        |
| `T` or Pi's tool-expand key          | Expand or collapse successful tool cards.                      |
| `R`                                  | Open [Runs](#runs) on this Agent's current task.               |
| `S`                                  | [Stop](#stop-a-task) the task.                                 |
| `M`                                  | [Message](#send-a-message-to-a-running-task) the running task. |
| `.`                                  | Open the menu.                                                 |

On the tabs, `!` marks an Agent with something to look at. A report card in the transcript
shows what the Agent sent, not that the parent read it.

In **Info**, **Preview clipped** means the panel shows less than Alehouse kept, and
**Owner retention truncated** means Alehouse may not have kept it all. An icon after the
model is a [Run badge](../reference/protocols.md#run-badges) from another extension; it
doesn't confirm a provider's service tier.

### Stop a task

Press `S` or click **stop**, then confirm with `Ctrl+S` or one click within ten seconds.
`Enter` and double-clicks don't count. Only the task you were looking at stops.

**Stop is a request.** It doesn't undo work or release the Agent, and a running tool
may take a while to exit. See [the limits](limits.md#lifecycle-and-stop).

### Send a message to a running task

Press `M` or click **message**, type one line and press `Enter`. Pasted text becomes one line.

**Switching Agents or closing the panel discards an unsent draft.**

Accepted doesn't mean read. An Agent busy in a tool can't see the message until the tool
returns, and may never see it if the task ends first. Your message also doesn't answer the
Agent's question. Only the parent can do that, so ask it to.

## Runs

A **Run** is one task on an Agent. Press `R` in Agent Detail to list every task this
session has admitted, newest first, including those of released Agents.

In the list, `Enter` reads a result; cost and time belong to that task alone. In a result,
`←` / `→` move between tasks of **the same Agent**, so `←` from `oak #2` opens `oak #1`,
whoever worked in between.

`✓` means the task finished, not that the work is right: a finished task can report a
failing test.

Results aren't redacted, have [size limits](limits.md#retention-history-and-accounting) and
don't survive a restart.

## Delegation panel

In fullscreen, `Alt+S` or `/alehouse-delegation` opens Delegation beside the
conversation. **Changes apply at once to new Agents in this session.** Agents that
already exist keep their route, and nothing is saved to YAML.

See [what it looks like](../gallery.md#gallery-view-delegation).

| Key                     | Action                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `O`                     | Turn delegation [Off](delegate.md#off), or on again in the same mode.                       |
| `←` / `→`               | Move through Off and the [modes](delegate.md#delegation-mode). Choosing a mode turns it on. |
| `↑` / `↓`, then `Enter` | Choose the default preset for roles without [their own](delegate.md#role-presets).          |
| `E` or `Tab`            | Edit the highlighted preset's slots. `Tab` goes back.                                       |
| `1`–`5`                 | In slots: choose a slot.                                                                    |
| `←` / `→`               | In slots: change the effort.                                                                |
| `M`                     | In slots: choose a model Pi has credentials for. Type to filter.                            |
| `R`                     | In slots: go back to the saved slot.                                                        |
| `G` / `W`               | [Save as default](#save-startup-defaults) for you, or for this trusted workspace.           |

The controls are clickable too.

`●` marks the current default preset and `*` a changed preset or slot.
`unavailable` (or `!`) means the slot's model isn't one of the physical models Pi has
credentials for, so work sent there will fail. Sign in to the provider, or check the ID. A
model without the mark can still be [impossible to route](delegate.md#model-presets), for
example when it's registered twice.

**Check the effort after you change a model:** an unsupported fixed effort becomes `inherit`.

With `status:alehouse-delegation` in your [footer](../reference/footer.md), you can
see the current choice, such as `lead/team*`, and click it to open the panel.

### Save startup defaults

`G` reviews a save to your own `alehouse.yaml`, `W` to the workspace's
`.pi/alehouse.yaml` if Pi trusts it. You can save the mode, default preset and changed
slots. **On/Off is never saved.** Change `delegation.enabled` in the file instead.

Check the file and every change in [the review](../gallery.md#gallery-view-review), then press
`Tab` and `Enter`. `Enter` alone cancels, and so does resizing or covering the review.

Saved values apply to the next session. The panel won't write through a symlink or to a
hard-linked or read-only file; edit those yourself.

A warning after a save doesn't mean it failed. The new values are in the file, but:

- if cleanup failed, a [leftover marker](limits.md#interrupted-saves) may block the next read
- if a folder couldn't be synced, a crash or power loss could still undo the save

## Leave a session

If work is unfinished when you use `/new`, `/resume` or `/fork`, Alehouse asks before it
stops it. You stay in the session if you say no, if the work doesn't settle in time or if
cleanup isn't confirmed. When only cleanup is unconfirmed, repeat the command and Alehouse
asks whether to leave anyway. Without a UI to ask in, the switch is cancelled.

Idle Agents are released when you leave. To restart Pi's extensions, exit Pi and start it
again. **Don't use `/reload`,** even while delegation is Off or every Agent is released.
