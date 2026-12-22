# Interface

This guide covers the terminal views across **Lantern** (`/stats`, `/context`,
`/cost` and the optional `ui.footer`) and **Steward's** supervision view
(Subagents widget and Agent Detail) and Delegation panel.

In Pi's fullscreen renderer, Joinery-backed panels float and support mouse
input. In regular mode, monitoring commands print text summaries and Agent
Detail docks in the editor area. The Delegation panel requires fullscreen;
use `/alehouse-delegation on|off|NAME` for session choices without it. Use
keyboard shortcuts if mouse input is unavailable. Short or narrow terminals
can withhold controls: enlarge the terminal if an action or its confirmation
does not fit.

[Slash command index](commands.md) · [Documentation home](README.md) · [Agents, tasks and sessions](orchestration.md)

Run `/alehouse` in Pi to list subcommands contributed by the plugins you loaded without opening a panel. In Pi:

- **Lantern** provides `/stats`, `/context` and `/cost` (plus `/stats footer` for read-only footer and panel-label settings inspection).
- **Steward** provides [`/alehouse-delegation`](commands.md#alehouse-delegation) (including `settings [--json]` for read-only YAML inspection) and, once [plugin delegation](contract-steward.md#plugin-installation-target) opens in the TUI, the Subagents widget, Agent Detail and the Delegation panel below. Its explicit host entry has no UI.

## Subagents widget

Steward's **Subagents** roster shows
active work and recent outcomes. Click its heading in fullscreen to expand or
collapse the roster, and use **Prev** / **Next** if it spans pages. The overview
puts Agents with newly accepted tasks first. When space is tight, the compact
view reserves a row for one unanswered question (`?`) and, if space permits,
one row with live activity, filling remaining rows with the most recently
accepted tasks. The widget uses at most a third of the terminal height, up to
16 lines. When an activity line does not fit, its turn clock moves to the
Agent's main row.

Read a row as **who** (nickname and `role/dN`), **with what** (model and
admitted effort, turns used/allowed, observed context, cost and Run time), then
**what** (the current task and any attention notes). In the list and Agent
panel, `$0.40/1.25` means **this Run / this Agent's total** in USD across Runs
of that Agent in this session:

- `≥$0.40/1.25`: both amounts are floors. `$0.40/≥1.25`: only the total is.
- Known amounts round to the nearest display unit; floors round down.
- `<` and `>` apply only to their own side. `<$0.01/1.25` shows a known
  positive Run cost that rounds to zero. `>$0.00/≥1.25` shows a positive Run
  subtotal below one cent with more cost unknown. `?/$1.25` shows only the
  known total.

The role name comes from the [user role map](routing.md#agent-roles). Opening
the pane can show pending updates and questions without consuming or answering
them. A turn-limit note alone does not mean work stopped. Use **Info** for
details when a row says `run warning`, `failed` or `draining`.

An activity line can show a running tool, tool preparation, or a short public
thinking or reply preview. `preparing` does not mean a tool ran, and
`thinking…` does not imply the provider exposed reasoning text. The activity
clock is time in the current **turn**, not the displayed tool's runtime. Failed
Runs can stay inspectable for three parent turns after their Agent is released
without keeping a resident slot occupied or making the Agent reusable.

### Beer-mug Easter egg

**Beer mugs** (`ui.beerMugs`) use `🍺` and `🍻` instead of arrows for the
collapsed and expanded roster heading. It is off by default and changes only
the display. Steward applies it from `alehouse.yaml` when it opens the
session's Owner; edit the file and start a new session to change it.

### Label placement

Joinery panels support two border-label styles: **Inlaid** (`true`, the
default), which places titles, tabs, close controls and action hints on the
panel frame, and **Inset** (`false`), which keeps the border continuous and
places them inside the frame.

In Pi, Lantern reads `ui.borderLabels` from user and trusted workspace
`alehouse.yaml` at interactive session start, and Steward reads it when it
opens the session's Owner. Each applies it to every Joinery panel in the
process, including Agent Detail. A trusted workspace value takes precedence,
including `false`; absent a setting, labels are Inlaid, and an invalid value
leaves the current placement. Edit the file to change it; the change applies
in a future interactive session.
`/stats footer` shows the saved value and its source.

### Resize a centered panel

In fullscreen, Joinery centered panels (such as **Stats** and **Agents**) can
be resized without moving their center.
Drag a bare left or right border to change width, a top or bottom border to
change height, or a corner for both. Start on the frame itself, not on a label,
button or scroll thumb. While the mouse is held, the grabbed edge turns double
(both adjacent edges for a corner).

- **Keyboard:** Press `F2`: the whole frame turns double and the title shows
  the resize keys. Use `h`/`l` (or `←`/`→`) for narrower/wider and `k`/`j` (or
  `↑`/`↓`) for shorter/taller. `z` previews maximize/restore. `Enter` keeps the
  result; `Esc` or `F2` cancels without closing the panel.
- **Mouse:** Click `□` to maximize with a one-cell margin. Click `▣` to restore.

In **Agents**, adjusting only the width leaves an automatic height free to grow
as transcript output arrives, and adjusting only the height leaves width
responsive to the terminal. **Stats** fixes the other dimension at its current
size when first resized. Sizes belong to the open
panel, not to a saved setting; docked panels do not expose resize controls.

### Panel text selection

With supported fullscreen mouse input, drag inside a panel's reading area to
select its body text without capturing the borders or controls. In Agents,
scroll up to stop following live output before dragging. Pi's **copy on select**
controls automatic copying on release. Close a floating panel by pressing and
releasing on its `✕`, or with an unmodified left click on the empty backdrop
while a centered panel has focus (dragging or clicking another panel does not
dismiss it).

## Agent detail and transcript

In Steward's supervision view, `Alt+A` or
clicking a roster row opens Agent Detail, with tabs in Agent creation order and
task titles showing `#N` or a shortened Run ID.

| Control                              | Action                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------- |
| `←` / `→`, `h` / `l`, `Tab` or a tab | Select an Agent.                                                                |
| `↑` / `↓`, `k` / `j`, or wheel       | Scroll the current page without moving the parent conversation.                 |
| `PgUp` / `PgDn` or `Shift+↑` / `↓`   | Scroll by a page.                                                               |
| `Home`                               | Go to the start and stop following new output.                                  |
| `End` or the `↓ N more` cue          | Go to the end; on Transcript, follow new output again.                          |
| `I`                                  | Toggle Info without losing your place in the transcript.                        |
| `T` or Pi's tool-expand key          | Expand/collapse settled successful tool cards. Running/error cards remain open. |
| `.` / **. more**                     | Open the page and tool actions. Use `↑` / `↓` or `Tab`, then `Enter`.           |
| `Esc`                                | Back out one layer: actions menu, armed Stop, draft, Info, then the pane.       |

The transcript renders recorded tools, retries and compaction summaries. `From user`
identifies direct live steering, `From parent` the envelope the parent sent, and
`Alehouse input` internal input. Messages from the parent sit on the left;
updates and questions to the parent sit on the right, with their receipts on
the same side outside the card. Update and question cards show what was
recorded, not that the parent read it. See [UI limits](limitations.md#ui-scope).

Use **Info** for the admitted slot, model and effort, full diagnostics,
current tool observations, usage and bounded **Retained result** previews
(**Preview clipped** means the pane shows less than Hearth retained; **Owner
retention truncated** means Hearth may not hold the full result). Inspection
never consumes updates or completion notices.

In Agent Detail and Lantern's Cost view, `0` means a reported zero and `?`
means unknown. `N+?` is a rounded token count plus an unknown part. For
example, 1,960 known tokens with missing usage read `2.0k+?`, not `≥2.0k`.
The `↑` figure keeps known input and cache tokens even if one is missing;
only a complete, nonempty prompt can show a cache hit percentage.

### Stop a task

1. On the intended Agent, press `S` or click **stop**. Read the inline
   `best-effort · Ctrl+S · Esc cancel · confirm stop` prompt.
2. Press `Ctrl+S` or make a separate single click on **confirm stop**. `Enter`,
   repeated `S`, and rapid double/triple clicks do not confirm. `Esc` cancels.

The confirmation lasts up to ten seconds and applies only to the Run you saw.
Scrolling, switching Agents, resizing, an approval prompt or replacement work
cancels it. Stop requests a cooperative stop of that Run without
releasing the Agent or closing the Owner; see
[stop limits](limitations.md#lifecycle-and-stop).

### Send a message to a running task

Press `M` or click **message** while the task is running and not stopping. Type
one line and press `Enter`; `Esc` discards the draft. Paste is normalized to
one line (up to 16,236 UTF-16 units after normalization and trimming). An
accepted message is admitted, **not confirmed delivered**: a child blocked in a
tool cannot read it until the tool returns. This is not an answer to a pending
question; have the parent use [`agent_answer`](tool-contract.md#run-send-and-explicit-answer)
for settled questions.

## Delegation panel

In fullscreen Pi, `Alt+S`, `/alehouse-delegation` without arguments, or a click
on the footer's `alehouse-delegation` status opens **Delegation** in the
bottom-right [dock](#context-panel), so the conversation stays in view. It takes
the keyboard when it opens and when you click its title or one of its controls.
`Alt+S` or `Esc` closes it. It changes how this session delegates from now on.
Each change applies at once to new Agents; running and idle Agents keep the
slot, model and effort they were admitted with. Resuming this session or
switching branches restores only the [selected preset name](contract-steward.md#session-preset).
New sessions, forks and clones start from `alehouse.yaml`. A command of your
own, such as `/clear`, can start a new session that keeps the unsaved choices through
Steward's [session handoff](contract-steward.md#session-handoff). Session
choices do not write YAML; [saving startup defaults](#save-startup-defaults)
is a separate action.

```text
╭─ Delegation ───────────────────────────────────────────────────────────────── ✕ ─╮
│ ○ Off ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ ○ Manual ────────────── ● Lead ────────────── ○ Supervisor │
│                                                                                  │
│ ▎ Lead the work: own key decisions and the core hands-on work, and keep doing    │
│ ▎ your part while Agents run. Hand off independent pieces that would take you    │
│ ▎ longer to do than to explain, then check and integrate their results.          │
│                                                                                  │
├──────────────────────────────────────────────────────────────────────────────────┤
│ PRESETS           │ SLOTS · team                                settings default │
│ ▸ team          ● │ d5  anthropic/d5                                        high │
│   wide            │ d4  anthropic/d4  unavailable                           high │
│                   │ d3  anthropic/d3                                        high │
│                   │ d2  anthropic/d2                                        high │
│                   │ d1  anthropic/d1                                        high │
├──────────────────────────────────────────────────────────────────────────────────┤
│ ←→ mode · ↑↓ preset · Enter use · E slots · O off · G/W save                     │
╰─ Esc close · changes apply now, for this session ────────────────────────────────╯
```

| Key                     | Mouse                               | Action                                                                                                                                                                                                   |
| ----------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `O`                     | Click `O off` / `O on`              | Turn delegation [Off](routing.md#off), or on again in the mode it had.                                                                                                                                   |
| `←` / `→`               | Click a stop, or drag along the row | Move along the slider: Off, then each [mode](routing.md#delegation-mode) in settings order (Manual, Lead and Supervisor unless your settings define modes). A mode chosen while Off turns delegation on. |
| `↑` / `↓`, then `Enter` | Click a preset                      | Use the preset as this session's default. The wheel moves the highlight without using it.                                                                                                                |
| `E` or `Tab`            | Click a slot                        | Edit the highlighted preset's slots.                                                                                                                                                                     |
| `↑` / `↓` or `1`–`5`    | Wheel over the slots                | In slots: choose a slot.                                                                                                                                                                                 |
| `←` / `→`               | Click `‹` or `›`                    | In slots: change its effort, among `inherit` and the levels its model accepts.                                                                                                                           |
| `M`                     | Click a slot's model                | Choose a model Pi has credentials for; type to filter, then `Enter` or click one.                                                                                                                        |
| `R`                     | Click `R reset`                     | In slots: return the slot to its settings.                                                                                                                                                               |
| `G` / `W`               | Click `G` / `W` in `G/W save`       | Review a save to user settings / trusted workspace settings.                                                                                                                                             |
| `Esc` or `Alt+S`        | Click `✕`                           | Close the panel.                                                                                                                                                                                         |

The top row is a full-width slider: Off, then every mode, with the current stop
filled (`●`). The dashed track from Off switches the `agent_*` tools; the steps
between modes change only guidance. Under the slider is a callout of what the
shown stop means: the mode's guideline as the parent model gets it with
`agent_spawn`, or what Off does. Pressing on the slider previews the stop under
the pointer (`◉`) and its text; dragging moves the preview to the nearest stop,
and releasing chooses it. A key during the drag chooses nothing. `←` and `→`
stop at the ends, so Off is never one step past the last mode. While any task is
unfinished, Off is dimmed and its preview says why it would be refused. The text
keeps the rows of the longest one, up to six, so the panel keeps its height as
the stop changes; a longer one ends in `…`. When the stops do not fit on one
row, the slider shows as `Mode ‹ Lead ›` or `Mode ‹ Off ›`, whose arrows step
it. The hints in the last row act as their keys when clicked.

Below the divider, **PRESETS** and **SLOTS** sit side by side (stacking on
narrow or very short terminals). The preset list marks the current default `●`
and presets with slot changes `*`; the slots header tags `settings default`,
`changed` and `editing`, and changed slot cells carry `*`. A slot whose model Pi
does not list with credentials is tagged `unavailable` (`!` when the panel is
narrow): work routed to it is refused if Pi does not know the model, and fails
at the provider without credentials. Pi's model scope (`enabledModels`,
`--models`) does not limit slots. Roles with their own [role preset](routing.md#role-presets)
keep it whatever default you choose. On a short terminal the panel keeps the
highlighted row, the key hints and the last note, and shows as much of the rest
as fits. A key or click changes only a row that was on screen; otherwise the
note asks you to enlarge the panel. The `G` or `W` hint must fit before that
key can open a save review. An interrupted press or drag changes nothing;
start a new gesture after the panel returns. The model filter accepts typed or pasted
text. A press anywhere else in the panel selects text as usual.

If a slot uses `inherit` after an edit or reset, the panel warns when the
listed model cannot inherit the parent's current thinking level. Steward
checks again when spawning an Agent.

**Off** hides the whole `agent_*` tool group from the parent model and admits
no new work. It is refused while any task is running, queued, finishing or
waiting for an answer. Wait or stop active work in Agent Detail (`Alt+A`).
For pending questions, ask the parent to answer (`agent_answer`) or release
the Agent (`agent_kill`). Unread results wait until you turn delegation on
again. Choosing a preset does not turn it on. If the session starts Off, the
panel shows Off filled. Choose a mode or press `O` to turn delegation on. Changing the
mode updates the parent's `agent_spawn` guidance before its next turn.

With a [custom footer](joinery-footer.md), add `status:alehouse-delegation` to
a row to show the current choice, for example `lead/team`, `supervisor/team*`
or `off`. The default preset shows while a role follows it, and `*` marks a
slot changed in a preset new Agents use. In regular mode,
`/alehouse-delegation on|off|NAME` toggles delegation or selects a default
preset without the panel; mode changes, slot changes and save review need the
fullscreen panel.

### Save startup defaults

In the Steward plugin's Delegation panel on fullscreen Pi 1.10.0, press `G` to
review a save to the user's `<Pi agent directory>/alehouse.yaml`, or `W` for
`<cwd>/.pi/alehouse.yaml` when Pi trusts the workspace. Leave the model filter
first if it's open. The separate review shows the file and every proposed
change to mode, default preset and preset slots (models and efforts). It also
identifies any proposed user values that the trusted workspace still overrides.
On/Off is never part of a save.

```text
╭────────────────────────────────────────────────╮
│ Review delegation settings                     │
│                                                │
│ Save to ~/.pi/agent/alehouse.yaml:             │
│                                                │
│ mode: lead → supervisor                        │
│                                                │
│ Tab: select Save   Enter / Esc: cancel         │
╰────────────────────────────────────────────────╯
```

1. Review the target and changes. `Esc` cancels; `Enter` also cancels by default.
2. To save, press `Tab` to select **Save**, then `Enter` once the full review
   shows Save selected. Press `G` or `W` to start over if the review is
   clipped, resized, obscured, loses keyboard focus in Pi, or is interrupted
   by a native or approval dialog. A terminal focus loss reported to Pi also
   cancels the review. If Steward cannot observe these reports, edit the YAML
   directly instead.

A save rechecks trust and the reviewed files before writing. The panel will
not write a final symlink, hard-linked file or read-only destination. You can
also [edit the YAML directly](contract-steward.md#settings-changes). A saved
value is for future Owners; no watcher applies it to the open Owner.

If the panel reports that the save succeeded but cleanup failed, it still
clears `*` for saved slots that the workspace does not override. `R` resets
those slots to their newly saved values. A leftover [save marker](limitations.md#release-position)
blocks settings reads. Before removing it, confirm no save is active and
check both the settings file and the marker.

## Settings inspection

Steward's `/alehouse-delegation settings` and Lantern's `/stats footer` print
read-only notifications of saved `alehouse.yaml` values and their source layers.
Neither command writes `alehouse.yaml`.

### Approval-dialog yield

While a dialog in the editor's place has the keyboard (an approval prompt, or
an extension's `select`, `confirm`, `input` or `editor`), every open Alehouse
panel steps aside: Steward's Delegation panel and a fullscreen Agent Detail
with its draft, and Lantern's Context, Cost and Stats. Each comes back in place
when the dialog is answered, and a panel the dialog took the keyboard from has
it again. Pi gives a dialog the keyboard before it paints it, so until the next
frame a key is dropped rather than sent to a dialog the screen does not show
yet. A press on a panel meanwhile does nothing, and one a panel already held
ends. Lantern's footer clicks neither pin nor unpin Context or Cost then;
`/context` and `/cost` pin their panel, which shows once the dialog is
answered. In regular mode Pi shows the dialog in Agent Detail's place: Agent
Detail closes for it and returns with its draft for the same Run.

When any permission integration emits [`pi-alehouse:shared:approval-ui:v1`](third-party-integrations.md#connecting-a-permission-plugin)
on the foreground session, or a Pi dialog is pending, Agent Detail cancels any
armed Stop and Steward cancels any save review. Until every such dialog is
answered, neither the Delegation panel, Agent Detail nor Stats opens, and a
Subagents row click neither closes Agent Detail nor switches its Agent. Stats
records approval wait duration.

## Session replacement confirmation

While an Owner has running or queued work, Hearth asks before `/new`,
`/resume`, `/fork`, `/clear` or a session binding replaces the session (**Stop delegated work?**). Confirming
stops the work and waits up to 10 seconds for it to settle; work still running
then keeps the session. The Owner closes when the session shuts down, so if
another extension cancels the replacement, delegation stays usable. Declining
keeps the session. Without a UI the replacement is cancelled with a notice.
If the work stops but closing an Agent's child session is still unconfirmed,
Hearth keeps the session without a second prompt. Retry the same session action
if you still want to leave. With no unfinished work but unconfirmed cleanup,
Hearth asks **Leave without confirmed cleanup?**; that child may still be
running. Declining, or no UI, keeps the session. Idle Agents are released when
the session shuts down. Never use Pi's `/reload` with an open Owner. See
[lifecycle limits](limitations.md#lifecycle-and-stop).

## Footer and Cost panel

Lantern leaves Pi's footer alone by default. Set the
[user YAML footer recipe](joinery-footer.md) in `<agentDir>/alehouse.yaml` to
mount a custom one-row footer, or `ui.footer: false` to keep it disabled; start
a new interactive session to apply changes.

In fullscreen, run `/cost` or click the footer's cost figures to pin the
per-model **Cost** table without taking keyboard focus. Repeating `/cost` keeps
it pinned. Click the figures again or `✕` to close it. `/cost close` and
`/alehouse cost close` work even when the panel is hidden.
In regular mode `/cost` prints a text summary. Both `/context` and `/cost` work
without a custom footer.

During compaction, the footer and Context indicator show elapsed time and, when
reliable, elapsed time as a percentage of estimated duration (which can exceed
100% until compaction ends), cycling `⣿ → ⣶ → ⣤ → ⣀ → ⣿` at 250 ms per frame
and pausing redraws while fully covered in fullscreen.

Cost groups responses and child usage entries by answering provider/model.
Unattributed tool usage on the parent goes in `tools`. Hearth's child tool
remainder stays separate as `unknown/tools`, not an answering model. The
fullscreen table shortens it to `tools` only when that label is unambiguous.
`↑` shows input tokens with cache share and `↓` output tokens.
`≥` marks a **partial observed cost**, rounded down. Complete costs round to
the nearest thousandth of a dollar; `<$0.001` distinguishes a small positive
amount that would round to zero from `$0.000`. `>$0.000` means a positive
subtotal below one thousandth with some cost unknown. Incomplete token counts use
the same `N+?` and `?` notation as [Agent Detail](#agent-detail-and-transcript).
See [accounting](architecture.md#accounting).

Extension statuses (`ctx.ui.setStatus`) appear in the footer according to the
[recipe rules](joinery-footer.md#compose-a-row).

## Context panel

Click the footer's context area to pin **Context** without moving focus from
the editor, or run `/context` for keyboard inspection (`Tab` / `Shift+Tab` or
`←` / `→` for categories, `↑` / `↓` and paging to navigate, `Enter` for source
details, `N` for the estimate note, `Esc` or `✕` to close). Context shows
estimated main-session occupancy, keeping its pre-compaction snapshot while
compaction runs. If occupancy is unknown after compaction, the footer omits
the bar. Raw estimates in the text summary are not measured occupancy.

In fullscreen, Joinery docks (such as Context, Cost and Steward's
[Delegation panel](#delegation-panel)) share the bottom-right column above the
footer in opening order. Replacing the footer leaves Context
and Cost pinned; switching Pi renderers retires those pins without resetting
session observations.

## Health and Stats

Run `/stats` (or click the health dot when placed in the footer) for
**Overview**, **Models** and **Tools** (`Tab` / `Shift+Tab` or `1` / `2` / `3`
to switch, arrows/paging to scroll, `Esc` or `✕` to close; text summary in
regular mode, or from `/stats` while another dialog owns the UI, when a click on
the health dot does nothing). Stats covers the current session window, starting main-only
until a compatible producer [attaches a source](../packages/lantern/README.md#attach-a-source).
The title then reads **Stats · main session + sources** (short:
**Stats · main + sources**), separating main activity from **Attached sources**
(**Open connections** and **Active runs**). Disconnecting reduces the open
count while keeping observed timings in the session window.

**Reported cost** (`Rpt. $` on narrow screens) sums the prices reported for
that model, rounded to the nearest thousandth of a dollar. `<$0.001` means a
positive subtotal that would round to zero, not a limit on the cost of
unpriced requests.
`$0.000` means a reported zero and `—` means no price was reported. A `*`
can flag missing data other than cost.
Stats observations are not added to the session total in `/cost`.

`/stats footer` prints a read-only report of saved `ui.footer` and
`ui.borderLabels` settings along with the user `alehouse.yaml` path to edit.
Model and tool durations can overlap and exclude approval wait time; see
[UI limits](limitations.md#ui-scope).
