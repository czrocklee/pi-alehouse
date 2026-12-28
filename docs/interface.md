# Interface

This guide covers the terminal views across **Lantern** (`/alehouse-stats`, `/alehouse-context`,
`/alehouse-cost` and the optional `ui.footer`) and **Steward's** supervision view
(Subagents widget and Agents panel) and Delegation panel.

In Pi's fullscreen renderer, Joinery-backed panels float and support mouse
input. In regular mode, monitoring commands print text summaries and the
Agents panel docks in the editor area. The Delegation panel requires fullscreen;
use `/alehouse-delegation on|off|NAME` for session choices without it. Use
keyboard shortcuts if mouse input is unavailable. Short or narrow terminals
can withhold controls: enlarge the terminal if an action or its confirmation
does not fit.

[Slash command index](commands.md) · [Documentation home](README.md) · [Agents, tasks and sessions](orchestration.md)

Type `/alehouse-` in Pi to see which commands are available:

- **Lantern** provides `/alehouse-stats`, `/alehouse-context` and `/alehouse-cost` (plus `/alehouse-stats footer` for read-only footer and panel-label settings inspection).
- **Steward** provides [`/alehouse-delegation`](commands.md#alehouse-delegation) (including `settings [--json]` for read-only YAML inspection) and, once [plugin delegation](contract-steward.md#plugin-installation-target) opens in the TUI, the Subagents widget, Agents panel and Delegation panel below. Its explicit host entry has no UI.

## Subagents widget

Steward's **Subagents** roster shows active work and recent outcomes. The
compact view omits column labels. In fullscreen, click **Subagents** or the
status counts to expand the roster. Where the table fits, the labels appear
on the same line. They aren't controls. Use **Prev** / **Next** to change
pages and click **Subagents** again to collapse the roster.

The overview puts Agents with newly accepted tasks first. When space is
tight, the compact view reserves a row for one unanswered question (`?`) and,
if space permits, one row with live activity. The remaining rows show the most
recently accepted tasks. The widget uses at most a third of the terminal
height, up to 16 lines.

Each row starts with a status mark and the Agent's name in accent color,
bold for live work. Next come `role/dN` and the model and admitted effort.
Read the figures on a wide screen from left to right:

- `3/256` (**Turns**) means turns used/allowed. If the activity line doesn't
  fit, the current turn's clock (**This turn**) follows here.
- `8%` (**Ctx**) is observed context usage.
- `$0.01 ($0.11)` (**Run (Total)**) shows this Run's cost in USD, then the
  Agent's total across all its Runs in this session. When the amounts read
  the same, the cost appears once. If earlier Runs incurred costs, the roster
  keeps room for the total while the current Run is live.
- `6m25s` (**Time**) is elapsed Run time. **Task** comes last, with any
  attention notes.

Cost marks:

- `$?` means unknown. It can appear alone when **Total** is hidden. If neither
  amount is reported, `—` fills the **Run** cell when other rows have prices.
- `≥$0.40` is a floor, distinct from `$0.40`. Known amounts round to the
  nearest cent; floors round down.
- `<$0.01` is a known positive cost that rounds to zero. `>$0.00` is a positive
  subtotal below one cent with more cost unknown.

A missing total does **not** mean the amounts match. Narrow views may hide
it to keep the model visible. To check the Agent's total, open
[Agent Detail](#agent-detail-and-transcript), press `I` for **Info** and
look for `cost`.

When the table no longer fits, costs appear inline as `$0.40 ($1.25 total)`.
The total or a clock may be omitted for space. When both clocks appear,
turn time comes before elapsed Run time.

The role name comes from the [user role map](routing.md#agent-roles). Opening
Agent Detail can show pending updates and questions without consuming or answering
them. `needs answer` means the parent can answer now. After release starts,
`asked` refers to the earlier question, whose text remains in **Info** while
the row is visible. A turn-limit note alone does not mean work stopped. Use
**Info** for details when a row says `run warning`, `failed` or `draining`.

An activity line can show a running tool, tool preparation, or a short public
thinking or reply preview. `preparing` does not mean a tool ran, and
`thinking…` does not imply the provider exposed reasoning text. The activity
clock is time in the current **turn**, not the displayed tool's runtime. Failed
Runs can stay on the roster for three parent turns after their Agent is released
without keeping a resident slot occupied or making the Agent reusable. Once a
row disappears, you can still [read retained results](#runs) with `Alt+A`.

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

In either layout, a highlighted name identifies the panel, not the keyboard
focus. Look for emphasized corners and key hints to see which panel takes keys.
Cost never takes the keyboard.

In Pi, Lantern reads `ui.borderLabels` from user and trusted workspace
`alehouse.yaml` at interactive session start, and Steward reads it when it
opens the session's Owner. Each applies it to every Joinery panel in the
process, including the Agents panel. A trusted workspace value takes precedence,
including `false`; absent a setting, labels are Inlaid, and an invalid value
leaves the current placement. Edit the file to change it; the change applies
in a future interactive session.
`/alehouse-stats footer` shows the saved value and its source.

### Usage colors

The [usage color settings](design/settings/README.md#usage-colors) apply wherever
you see context occupancy or cache-read share: Lantern's footer, Context panel
and **CHR** column in Cost, plus Steward's Subagents widget and Agents panel.
By default, normal, warning and critical levels use Pi's `success`, `warning`
and `error` colors, respectively. You can change each color independently.
These colors say nothing about prices or savings.
Cost amounts stay neutral and text reports stay plain.

The unrounded percentage decides the color. Context uses whole percentages
and cache share uses one decimal place. Neither rounds up across a threshold:
with the defaults, 94.99% cached shows as `94.9%`, still a warning. At the
extremes, `<0.1%` and `>99.9%` distinguish small differences from an actual
`0.0%` or `100.0%` cache share. An unknown share disappears inline and shows
as a dim `?` in the CHR column.

### Resize a centered panel

In fullscreen, you can resize centered panels such as **Agents** without
moving their center.
Drag a bare left or right border to change width, a top or bottom border to
change height, or a corner for both. Start on the frame itself, not on a label,
button or scroll thumb. While the mouse is held, the grabbed edge turns double
(both adjacent edges for a corner).

- **Keyboard:** Press `F2`: the whole frame turns double and the title shows
  the resize keys. Use `h`/`l` (or `←`/`→`) for narrower/wider and `k`/`j` (or
  `↑`/`↓`) for shorter/taller. `z` previews maximize/restore. `Enter` keeps the
  result; `Esc` or `F2` cancels without closing the panel. Letters work in either case.
- **Mouse:** Click `□` to maximize with a one-cell margin. Click `▣` to restore.
  In resize mode, you can click the zoom, keep and undo hints in the title.
  A double-click acts once, even if the frame moves between clicks.

In **Agents**, adjusting only the width leaves an automatic height free to grow
as transcript output arrives, and adjusting only the height leaves width
responsive to the terminal. Sizes belong to the open panel, not to a saved
setting. Docked panels do not expose resize controls.

### Panel text selection

With supported fullscreen mouse input, drag inside a panel's reading area to
select its body text without capturing the borders or controls. In Agents,
scroll up to stop following live output before dragging. Pi's **copy on select**
controls automatic copying on release. Close a floating panel by pressing and
releasing on its `✕`, or with an unmodified left click on the empty backdrop
while a centered panel has focus (dragging or clicking another panel does not
dismiss it).

## Agent detail and transcript

Press `Alt+A` in regular or fullscreen Pi to open the **Agents** panel.
The panel hosts **Agent Detail** and the read-only [Runs](#runs) view.
With Agents on the roster, it opens in Agent Detail. In fullscreen you
can also click a roster row. With an empty roster, `Alt+A` opens [Runs](#runs)
directly if there are retained Runs. Otherwise Pi reports that there are no
Agents to inspect.

The Agent Detail title names the Agent, then its
task after `#N` or a shortened Run ID. Tabs on the bottom edge follow Agent
creation order. `+N` stands for tabs without room, counting those with a
question (`?1`) or a problem (`!1`); click it to reach them. `!` after a name
means that Agent has something to look at; the rows above its figures say what.

| Control                              | Action                                                                                          |
| ------------------------------------ | ----------------------------------------------------------------------------------------------- |
| `←` / `→`, `h` / `l`, `Tab` or a tab | Select an Agent.                                                                                |
| `↑` / `↓`, `k` / `j`, or wheel       | Scroll the current page without moving the parent conversation.                                 |
| `PgUp` / `PgDn` or `Shift+↑` / `↓`   | Scroll by a page.                                                                               |
| `Home`                               | Go to the start and stop following new output.                                                  |
| `End` or the `↓ N more` cue          | Go to the end; on Transcript, follow new output again.                                          |
| `I`                                  | Toggle Info without losing your place in the transcript.                                        |
| `T` or Pi's tool-expand key          | Expand/collapse settled successful tool cards. Running/error cards remain open.                 |
| `R`                                  | Open [Runs](#runs) on the selected Agent's current task.                                        |
| `.` / **. more**                     | Open the menu, including Runs. Use `↑` / `↓` or `Tab`, then `Enter`.                            |
| `Esc`                                | Back out one layer: actions menu, armed Stop, draft, Info, then the panel. Its hint says which. |

The transcript renders recorded tools, retries and compaction summaries. `From user`
identifies direct live steering, `From parent` the envelope the parent sent, and
`Alehouse input` internal input. Messages from the parent sit on the left;
updates and questions to the parent sit on the right, with their receipts on
the same side outside the card. Update and question cards show what was
recorded, not that the parent read it. See [UI limits](limitations.md#ui-scope).

Use **Info** for the admitted slot, model and effort, full diagnostics,
current tool observations, usage and bounded **Retained result** previews
(**Preview clipped** means the panel shows less than Hearth retained; **Owner
retention truncated** means Hearth may not hold the full result). Inspection
never consumes updates or completion notices.

In the bottom row, an icon after the model and effort, such as
`gpt-6.3-astra/high ⚡⚡`, is a [Run badge](contract-steward.md#run-badges)
reported by a child extension. Its meaning comes from that extension, not
from Steward. It does not confirm a provider's service tier. The last icons
stay with that task when it finishes, not with the next task on the Agent.

Steward fits the row without badges first. If a narrow panel drops a figure,
its space goes back to the model first. Badges can use what's left, so you
may see a badge even when a figure is hidden. If the model name is shortened,
missing or takes up no visible cells, Steward hides all badges. The row shows
whole icons in order up to the first that won't fit: a single `⚡⚡` badge
never shrinks to `⚡`. The Subagents widget doesn't show badges.

In Agent Detail and Lantern's Cost view, `0` means a reported zero and `?`
means unknown. `N+?` is a rounded token count plus an unknown part. For
example, 1,960 known tokens with missing usage read `2.0k+?`, not `≥2.0k`.
The `↑` figure keeps known input and cache tokens even if one is missing;
only a complete, nonempty prompt can show a cache hit percentage.

### Stop a task

1. On the intended Agent, press `S` or click **stop**. The bottom edge asks
   `Stop elm? · Ctrl+S stop · Esc cancel`, naming the Agent.
2. Press `Ctrl+S` or make a separate single click on **Ctrl+S stop**. `Enter`,
   repeated `S`, and rapid double/triple clicks do not confirm. `Esc` cancels.
   A panel too narrow for the whole prompt does not offer Stop.

The confirmation lasts up to ten seconds and applies only to the Run you saw.
Scrolling, switching Agents, resizing, an approval prompt or replacement work
cancels it. Typing in a draft also cancels Stop. While the screen still says
`Esc cancel`, `Esc` keeps the draft and `Enter` cannot send it, even just after `Ctrl+S`.
Stop requests a cooperative stop of that Run without
releasing the Agent or closing the Owner; see
[stop limits](limitations.md#lifecycle-and-stop).

### Send a message to a running task

Press `M` or click **message** while the task is running and not stopping. Type
one line and press `Enter`. **Switching Agents or closing the panel discards
an unsent draft**, even during a paste. `Esc` discards the draft when its hint
says **discard**.

Paste is normalized to one line. The message limit is 16,223 UTF-16 code units
after normalization and trimming. An emoji such as `🍺` uses two units. While
a paste is arriving, **Enter send** and **Esc discard** are inactive. If a
paste stalls, the hints return after half a second without input. `Alt+[` can
cause the same pause. If Send reveals buffered text, check it and send again.
After sending, `Esc` does not close the panel while the draft is still on screen.

An accepted message is admitted, **not confirmed delivered**: a child blocked
in a tool cannot read it until the tool returns. This is not an answer to a pending
question; have the parent use [`agent_answer`](tool-contract.md#run-send-and-explicit-answer)
for settled questions.

## Runs

To revisit a result after an Agent is reused or released, press `Alt+A`,
then `R` in Agent Detail or choose **Runs** from **. more**. A separate
**runs** hint appears when space permits. If the roster is empty but Runs
remain, `Alt+A` takes you straight to the list.

The list shows all tasks the current Owner admitted, newest first. From Agent
Detail, you start on the selected Agent's current task. New tasks and Agent
release don't move your selection. Cost and time refer to that task alone.
`?` in the cost column means unknown, not free; `≥` marks a lower bound.
For questions, **needs answer** means the parent can answer now. **Asked**
records the question without saying whether it was answered.

- **List:** Use `↑` / `↓` to choose a row and `Enter` to read its result.
  In fullscreen you can also click a row.
- **Result or Info:** `I` switches between the two. Info shows the role,
  model, usage, dependencies and diagnostics. The numbered tabs at the
  bottom are tasks of **the same Agent**. Use `←` for the previous task or `→`
  for the next, without wrapping. For example, from `oak #2`, `←` opens
  `oak #1` even if another Agent worked between those tasks.
- **Back:** `Esc` from either page returns to the list on the last task you
  viewed. From the list, `Esc` returns to Agent Detail if you came from there
  and it's still available. Otherwise `Esc` closes the panel.

Scroll to read the original result as plain text. Steward makes it safe to
show in a terminal and loads more pages as you scroll. It doesn't redact
secrets. Check warnings for incomplete results or uncertain outcomes:
scrolling can't recover text Hearth didn't retain. Live output is a preview,
not a transcript. For queued work, Runs shows why the task is waiting.
Check the task's status if there's no result text: an empty result alone
doesn't tell you whether the task failed.

**The Runs view is read-only.** Reading a result doesn't consume anything
the parent can collect. Stop and messages stay in Agent Detail. Results are
[bounded](limitations.md#retention-history-and-accounting) and belong to
this Owner only. Restarting Pi doesn't restore them.

## Delegation panel

In fullscreen Pi, `Alt+S`, `/alehouse-delegation` without arguments, or a click
on the footer's `alehouse-delegation` status opens **Delegation** in the
bottom-right [dock](#shared-dock), so the conversation stays in view. It takes
the keyboard when it opens and when you click its title or one of its controls.
Without the keyboard its edges are quiet, its `▸` is dim and no keys show.
`Alt+S` or `Esc` closes it. If an approval leaves the panel on screen, edits
pause. You can still close it with `✕` or, while it has the keyboard, `Esc` or
`Alt+S`. Closing the panel does not answer the approval. If the host never
reports the end of an approval, the panel stays unavailable for this session.

The panel changes how this session delegates from now on.
Each change applies at once to new Agents; running and idle Agents keep the
slot, model and effort they were admitted with. Resuming restores only the
branch's [selected preset name](contract-steward.md#session-preset) over the
saved settings. Switching branches with `/tree` changes only that selection;
your current On/Off, mode and slot edits stay in effect. New sessions, forks
and clones start from `alehouse.yaml`. A command of your
own, such as `/clear`, can start a new session that keeps the unsaved choices through
Steward's [session handoff](contract-steward.md#session-handoff). Session
choices do not write YAML; [saving startup defaults](#save-startup-defaults)
is a separate action.

```text
╭─ Delegation · this session ────────────────────────────────────────────────── ✕ ─╮
│ ○ Off ╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌ ○ Manual ────────────── ● Lead ────────────── ○ Supervisor │
│                                                                                  │
│ ▎ Lead the work: own key decisions and the core hands-on work, and keep doing    │
│ ▎ your part while Agents run. Hand off independent pieces that would take you    │
│ ▎ longer to do than to explain, then check and integrate their results.          │
│                                                                                  │
├──────────────────────────────────────────────────────────────────────────────────┤
│ Presets          │ Slots · wide                                                  │
│   team         ● │ d5  openai/d5                                            high │
│ ▸ wide           │ d4  openai/d4  unavailable                               high │
│                  │ d3  openai/d3                                            high │
│                  │ d2  openai/d2                                            high │
│                  │ d1  openai/d1                                            high │
╰─ ←→ mode · ↑↓ preset · Enter use · edit · off · Esc close ───────────────────────╯
```

| Key                     | Mouse                                      | Action                                                                                                                                                                                                   |
| ----------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `O`                     | Click **off** / **on**                     | Turn delegation [Off](routing.md#off), or on again in the mode it had.                                                                                                                                   |
| `←` / `→`               | Click a stop, or drag along the row        | Move along the slider: Off, then each [mode](routing.md#delegation-mode) in settings order (Manual, Lead and Supervisor unless your settings define modes). A mode chosen while Off turns delegation on. |
| `↑` / `↓`, then `Enter` | Click a preset                             | Choose the default for roles without a role preset. The wheel only moves the highlight.                                                                                                                  |
| `E` or `Tab`            | Click a slot                               | Edit the highlighted preset's slots. `Tab` returns to the presets.                                                                                                                                       |
| `↑` / `↓` or `1`–`5`    | Wheel over the slots                       | In slots: choose a slot.                                                                                                                                                                                 |
| `←` / `→`               | Click `‹` or `›`                           | In slots: change the effort. For a listed model, choose `inherit` or a supported level.                                                                                                                  |
| `M`                     | Click a slot's model                       | Choose a model Pi has credentials for; type to filter, then `Enter` or click one.                                                                                                                        |
| `R`                     | Click **reset**                            | In slots: return a changed slot to its settings.                                                                                                                                                         |
| `G` / `W`               | Click `G` / `W` before **save as default** | Review a save to user settings / trusted workspace settings.                                                                                                                                             |
| `Esc`                   | Click **back**                             | In the model list: return to the slot.                                                                                                                                                                   |
| `Esc` or `Alt+S`        | Click `✕` or **close**                     | Close the panel.                                                                                                                                                                                         |

The top row is a full-width slider: Off, then every mode, with the current stop
filled (`●`). The dashed track from Off switches the `agent_*` tools; the steps
between modes change only guidance. Under the slider is a callout of what the
shown stop means: the mode's guideline as the parent model gets it with
`agent_spawn`, or what Off does. Pressing on the slider previews the stop under
the pointer (`◉`) and its text; dragging moves the preview to the nearest stop,
and releasing chooses it. A key during the drag chooses nothing. `←` and `→`
stop at the ends, so Off is never one step past the last mode. `H` `J` `K` `L`
move like the arrows, and `Home` / `End` go to the first and last preset or slot. While any task is
unfinished, Off is dimmed and its preview says why it would be refused. The text
keeps the rows of the longest one, up to six, so the panel keeps its height as
the stop changes; a longer one ends in `…`. When the stops do not fit on one
row, the slider shows as `Mode ‹ Lead ›` or `Mode ‹ Off ›`, whose arrows step
it. What a key changed, or why it was refused, takes the callout's place until the
next key.

The bottom edge shows the keys that do something now: **use** on a different
preset if an offered role follows the default, **reset** on a changed slot, and
**save as default** once a choice differs from the settings. Click a hint to use
its key. A narrow panel drops labels and then hints, but the keys still work.

Below the divider, **Presets** and **Slots** sit side by side (stacking on
narrow or very short terminals). The list with the `▸` takes the keys. The preset
list marks the current default `●` and presets with slot changes `*`; the slots
header tags `settings default` and `changed`, and changed slot cells carry `*`. A list
that does not fit says which part shows, such as `1–8 of 12`. A slot whose model Pi
does not list with credentials is tagged `unavailable` (`!` when the panel is
narrow): work routed to it is refused if Pi does not know the model, and fails
at the provider without credentials. Pi's model scope (`enabledModels`,
`--models`) does not limit slots. Roles with their own [role preset](routing.md#role-presets)
keep it whatever default you choose. If every offered role has one, the panel
still lets you edit slots, but neither it nor the command offers a default preset
choice. On a short terminal the panel keeps the highlighted row and the last
note, and shows as much of the rest as fits. A key or click changes only a row
that was on screen; otherwise the note asks you to enlarge the terminal. An
interrupted press or drag changes nothing; start a new gesture after the panel
returns. The model filter accepts typed or pasted text. A press anywhere else
in the panel selects text as usual.

For an unavailable model the panel cannot filter the effort list, so seeing a
level there does not mean the model accepts it. Choosing a model that cannot
use the slot's fixed effort changes the effort to `inherit` and shows a warning.
If a listed model cannot inherit the parent's current thinking level after an
edit or reset, choose a supported fixed effort or another model. Steward checks
again when spawning an Agent.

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
╭─ Save delegation settings ─────────────────────╮
│ ~/.pi/agent/alehouse.yaml                      │
│                                                │
│ mode: lead → supervisor                        │
╰─ Tab choose Save · Enter/Esc cancel ───────────╯
```

1. Review the target and changes. `Esc` cancels; `Enter` also cancels by default.
2. To save, press `Tab` to choose Save, then `Enter` once the full review
   shows `Enter save`. `Tab` again goes back. If the [review is interrupted](contract-steward.md#settings-changes),
   including when the terminal reports losing focus, press `G` or `W` to
   start over. If Steward cannot observe focus reports, edit the file named
   in the warning directly.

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

Steward's `/alehouse-delegation settings` and Lantern's `/alehouse-stats footer` print
read-only notifications of saved `alehouse.yaml` values and their source layers.
Neither command writes `alehouse.yaml`.

### Approval-dialog yield

While a dialog in the editor's place has the keyboard (an approval prompt, or
an extension's `select`, `confirm`, `input` or `editor`), every open Alehouse
panel steps aside: Steward's Delegation panel and fullscreen Agents panel
(with any Agent Detail draft), and Lantern's Context, Cost and Stats. Each comes back in place
when the dialog is answered. The previously focused panel normally regains
the keyboard, but typing before a dock returns leaves it passive.

Pi gives a dialog the keyboard before painting it. While a panel still covers
the dialog, Joinery drops keys rather than sending them to a prompt you cannot
see. Panel presses do nothing and held gestures end. Lantern's footer clicks
do not pin or unpin Stats, Context or Cost then;
`/alehouse-context` and `/alehouse-cost` pin their panel, which shows once the dialog is
answered, while `/alehouse-stats` prints a text summary. In regular mode Pi shows the
dialog in the Agents panel's place: the panel closes for it and returns,
including any Agent Detail draft for the same Run.

When any permission integration emits [`pi-alehouse:shared:approval-ui:v1`](third-party-integrations.md#connecting-a-permission-plugin)
on the foreground session, or a Pi dialog is pending, Agent Detail cancels any
armed Stop and Steward cancels any save review. Until every such dialog is
settled, neither the Delegation panel, Agents panel nor Stats opens, and a
Subagents row click neither closes the Agents panel nor switches its Agent. Stats
counts overlapping reported approvals once, from when it starts observing.
If too many approvals overlap to track, those panels cannot reopen until a
fresh session. `/alehouse-stats` still gives a text summary.

## Session replacement confirmation

In plugin delegation, Hearth asks **Stop delegated work?** before Pi switches
or forks a session with running, queued or finalizing work. This includes `/new`,
`/resume`, `/fork` and an extension's `/clear` if it starts a new session
through Pi. Alehouse does not install `/clear`. Confirming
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

## Shared dock

In fullscreen, Stats, Context, Cost and Steward's [Delegation panel](#delegation-panel)
share the bottom-right column above the footer in opening order. Panels that
don't fit wait for room. Replacing the footer leaves the monitoring panels
pinned; switching Pi renderers retires those pins without resetting session
observations.

If a focused Stats or Context panel closes or runs out of room, the keyboard
returns to the editor or panel it displaced, if still available. Even the
first key goes there, not to the hidden panel. Closing a passive pin leaves
the keyboard where it is.

All three monitoring commands work without a custom footer. To unpin a hidden
panel, add `close` to its [command](commands.md#shipped-plugin-commands),
for example `/alehouse-context close`.

## Footer and Cost panel

Lantern leaves Pi's footer alone by default; the built-in footer is not
interactive. Set the [user YAML footer recipe](joinery-footer.md) in
`<agentDir>/alehouse.yaml` to mount a custom one-row footer, or `ui.footer: false`
to keep it disabled; start a new interactive session to apply changes. Footer
clicks require the corresponding part in the configured Lantern footer.

In fullscreen, run `/alehouse-cost` or click the footer's cost figures to pin the
Cost panel without taking keyboard focus. Its title is **Usage · estimated cost**
(**Usage** when space is tight). Pi may record a provider price or a catalogue
estimate, not necessarily what you paid. Repeating `/alehouse-cost` keeps the
panel pinned. Click the figures again, click `✕` or run `/alehouse-cost close`
to close it. In regular mode `/alehouse-cost` prints a text summary with the
same full title, adding the cache-read token count when positive.

During compaction the footer replaces the six-cell occupancy bar with a
folding animation. `96k/128k >====< ≈42% 9s` means the session held 96k tokens
before compaction and 9 seconds have elapsed on the current clock. Lantern
starts timing when it first observes compaction. Each newly announced summary
attempt starts its own clock. `≈42%` compares elapsed time with the estimated
duration, **not** tokens processed or space used. It can exceed 100%.
An estimate needs a previous summary and observed throughput
for the requested provider, model, API and thinking level. Virtual routes
show elapsed time without an estimate.

A narrow footer can use a single animated cell, as in `96k/128k ⠶ 8s`, or
show just the estimate or animation. The Context panel keeps its category
bar and adds the small indicator only when the token count and progress fit.
Both hide the occupancy percentage while showing progress. The animations
advance every 125 ms. Lantern pauses animation redraws when it can confirm
that a fullscreen overlay covers the progress display.

If a [summary extension](../packages/lantern/README.md#announce-compaction-progress)
announces a different model, the footer uses spare room for its name, as in
`96k/128k >====< ≈42% 9s → brief`. The name never hides or shortens existing
controls, but their click targets can move within the same side of the footer.
A matching model ID on another provider appears as `provider/id`. Click the
name to open Context.

If the extension hands back to Pi, the name disappears and the clock restarts
for the model selected when compaction began. Switching models mid-request
changes the label comparison, not Pi's choice for that fallback. Context keeps
its original snapshot throughout.

Cost groups responses and child usage entries by answering provider/model.
Unattributed tool usage on the parent goes in `tools`. Hearth's child tool
remainder stays separate as `unknown/tools`, not an answering model. A model
named `tools` keeps its provider or gets a `Model ·` prefix. When names still
look alike after clipping, numeric prefixes distinguish the displayed rows
where space permits.
`↑` shows input tokens, cached ones included, **CHR** (cache-hit rate) the share
of them read from the cache, and `↓` output tokens.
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
the editor, or run `/alehouse-context` for keyboard inspection (`Tab` / `Shift+Tab` or
`←` / `→` for categories, `↑` / `↓`, paging and `Home` / `End` to navigate,
`Enter` for source details, `N` for notes). `Esc` returns from details or notes
before it closes the panel. Click the current tab to return to the same list
position without taking focus from the editor. Another tab starts at the top
of its list. `✕` or `/alehouse-context close` closes the panel directly. `h` `j` `k` `l`
work as the arrows do, and the hints on the bottom edge can be clicked. Context
shows estimated main-session occupancy, keeping its pre-compaction snapshot while
compaction runs. The notes say how the estimates relate to Pi's own total; the
hint reads `! notes`, also without focus, when some sources could not be
estimated. If occupancy is unknown after compaction, the footer omits
the bar. Raw estimates in the text summary are not measured occupancy.

## Health and Stats

With a configured Lantern `ui.footer` showing `health`, click its health
indicator to pin or unpin **Stats** without taking the keyboard from the
editor. Click **Overview**, **Models** or **Tools** in the title to change
views, and use the wheel to scroll. Clicking outside the panel leaves it pinned.

Run `/alehouse-stats` to open Stats with the keyboard or focus an existing pin. If Stats
already has the keyboard, `/alehouse-stats` closes it. Use `Tab` / `Shift+Tab` or
`1` / `2` / `3` to switch views, the [usual moving keys](#context-panel) to
scroll and `N` for notes. `Esc` leaves notes before closing the panel. Click
the current tab to leave notes without taking focus. `✕` or `/alehouse-stats close`
closes the panel directly.

Typing while Stats waits for room cancels its request for the keyboard, not
the pin. A [reported prompt or foreground approval](#approval-dialog-yield)
also cancels pending focus and any click in progress, even if it ends before
you release the mouse. Until it ends, health clicks neither pin nor unpin
Stats. `/alehouse-stats close` still works. In regular mode or while a dialog owns
the keyboard, `/alehouse-stats` gives a text summary.

Stats covers the current session window, starting main-only
until a compatible producer [attaches a source](../packages/lantern/README.md#attach-a-source).
The title then reads **Stats · main session + sources**. A narrow panel may
show **Stats · main+sources** or omit the scope entirely. **Attached sources**
shows **Open connections** and **Active runs** separately from main activity.
Disconnecting reduces the open count while keeping observed timings in the
session window.

The notes page explains the figures of the current view. Its hint reads
`! notes` when some observations are missing. `?` was not reported, `0` is an
observed zero and `—` does not apply. `≈` marks a mean or rate based on only
some requests or calls. A model or tool marked `!` misses some of its data.
Before a recent error, `!` marks a warning that is still active. `main` is the
foreground session; `source:main` is an attached source named `main`.

Stats keeps up to 31 named rows per table for the main session and 31 for
attached sources together. Additional names, or provider, model or tool names
longer than 1,024 UTF-16 units, contribute to `(other)`. Numeric prefixes
distinguish rows whose labels would otherwise look the same.

In **Models**, `tok/s` divides reported output tokens by the corresponding total
SDK turn time, including preflight. Only requests with a positive duration and
reported output (including zero) contribute.

**Reported cost** sums the prices reported for that model, rounded to the
nearest thousandth of a dollar. `<$0.001` means a positive subtotal that would
round to zero, not a limit on the cost of unpriced requests.
`$0.000` means a reported zero.
Stats observations are not added to the session total in `/alehouse-cost`.

`/alehouse-stats footer` reports the saved footer, label placement and [usage colors](#usage-colors)
along with the user `alehouse.yaml` path to edit. It never applies edits.
Model and tool durations can overlap. Tool execution time excludes Pi's
permission gate; the age of a running tool includes that wait. See
[UI limits](limitations.md#ui-scope).
