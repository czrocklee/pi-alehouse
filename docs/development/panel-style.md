# Panel style

How every Alehouse panel looks, speaks and responds. The rules cover Cost,
Context, Stats, the Agents panel, the Delegation panel, the save review and
resize mode. The Subagents widget and the footer have no frame, but share the
[marks](#marks), [figures](#figures), [colors](#color) and [words](#words).

Joinery's [contract](../system/joinery.md) decides mechanics, and the
[glossary](glossary.md) decides terms.

User guides: [Agents and Delegation](../user/follow-agents.md) · [Stats, Context and
Cost](../user/monitor-session.md) · [shared keys](../user/panels.md)

## Principles

1. **Content first.** Give rows to facts. The frame carries the title, keys
   and position, so the body doesn't repeat them.
2. **One meaning, one form.** In the same place, a mark, color or word means the
   same thing in every panel. If two panels show one fact, they print it the
   same way.
3. **Quiet until it matters.** Most text is plain or muted. Accent marks panel
   names, selections and actions. The corners show which panel takes keys.
   Warning and error colors report trouble.
4. **Honest.** Never show an unknown as zero, a floor as a total or a request
   as a result.
5. **Whole or absent.** Under pressure, drop a whole column, hint or figure.
   Clip names and prose with `…`, never numbers or keys.

Give a panel at most one feature of its own, such as the Delegation slider or
the Context bar.

Alehouse's own UI uses no emoji except the opt-in [beer
mugs](../reference/settings/README.md#display-settings). Extensions may report emoji as [Run
badges](../reference/protocols.md#run-badges) within the icon limits.

## Anatomy

```text
╭─ Title · scope ──────────────────────────────────── □ ✕ ─╮
│   Name                                      Out     Cost │
│ ▸ selected row                             8.0k   $1.234 │
│   another row                              1.2k   $0.200 │
├──────────────────────────────────────────────────────────┤
│   Total                                    9.2k   $1.434 │
╰─ ↑↓ choose · Enter open · Esc close ───────── 1–2 of 9 ──╯
```

| Part            | Rule                                                                                                                                    |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| **Frame**       | Joinery's rounded frame. Double lines mean resizing and nothing else.                                                                   |
| **Title**       | A noun in bold `accent`, with an optional `dim` scope in regular weight: `Stats · main session`. Shorten or drop the scope first.       |
| **Top right**   | `✕` closes. Centered panels put `□` / `▣` before it.                                                                                    |
| **Body**        | One cell of padding on each side. No blank first or last row, except to hold a stable height.                                           |
| **Divider**     | Joined to the frame (`├─┤`). It separates kinds of content, such as rows from their total. Within one kind, use a blank row or nothing. |
| **Bottom edge** | Keys on the left, position on the right. Without either, a plain edge.                                                                  |

Both [label placements](../../packages/joinery/README.md#two-label-placements) must show the
same text.

**Tabs.** Views of a docked panel sit on the top edge after the title, because
rows are scarce. A centered panel gives them the first body row, with a
divider below. The **Agents** panel is the exception and keeps its tabs on the
bottom edge. In Agent Detail they name Agents, with actions on the right.
The title is never a tab: `Context · All  System`.

In the [Runs](../user/follow-agents.md#runs) list, keep the Agent name and task
number together: different Agents can both have a `#1`.

**Too narrow.** Joinery decides how [tabs](../../packages/joinery/README.md#tabs) shorten and
which [key hints](../../packages/joinery/README.md#key-hints) give way to the position. On an
edge that also holds names, keep, in this order: a confirmation, the keys the panel can't
do without, the selected name, a count of hidden ones that need attention, the other names.

**Size.** Hug the content up to a stated maximum. Changing a tab, a stop or a
digit must not move the frame. Keep both edges when the frame fits. At extreme
widths, Stats drops the frame to show `Esc` when focused, or `…` if even
`Esc` won't fit. Without focus it shows `…` instead.

## Focus

Several docks can be on screen, but keys go to one, and Joinery shows which: see its
[focus controls](../../packages/joinery/README.md#focus-and-controls) and
[parts](../../packages/joinery/README.md#parts-for-consistent-panels). A custom view passes
`focused` on to those parts. A panel without the keyboard keeps the colors of its figures
and warnings.

## Selection

| State                | Form                                                                                                                                                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Selected tab         | As Joinery's [tabs](../../packages/joinery/README.md#tabs) paint it, never by color alone. No brackets or fill.                                                                                                                                       |
| Selected row         | `▸` in the [list cursor](../../packages/joinery/README.md#lists-groups-and-keys) column, with the name in accent and bold. In a panel with several lists, only the one taking keys has a `▸` and an accent heading; the others keep the column empty. |
| Cursor without focus | `▸` in the same column, dim, with a plain name.                                                                                                                                                                                                       |
| Current value        | `●`; other choices on a track are `○`, and one under a held pointer is `◉`.                                                                                                                                                                           |
| Adjustable value     | `‹ high ›`. The arrows always step a value or page, and only show where there is one; they never mark a tab.                                                                                                                                          |

Don't rely on color alone: a mark, bold or underline must also show it.

## Keys

- Paint every key with Joinery's `shortcutHint`. A letter found in its label is
  highlighted in place (**m**essage, **s**top). Any other key comes first:
  `Enter use`, `Esc close`. Never show both `O` and `off`.
- Choose a label that contains its letter: **e**dit, not `E slots`. Keep the
  frame whole around it: no notches, superscripts or underlines.
- Separate hints with `·`. Write no colons, `Press` or brackets.
- Order: move, act, switch view, save, then `Esc` last. `Esc` says what it does
  next: `close`, `back`, `cancel` or `discard`.
- Keep a label to one lowercase verb or noun unless that would mislead:
  `G/W save as default`, because the change already applies. Arrows are `↑↓` and
  `←→`.
- Say how important each hint is; Joinery's [key hints](../../packages/joinery/README.md#key-hints)
  drop the least important first and keep `Esc` longest.
- A hint appears only while its key would do something: `G/W save as default`
  waits until a choice differs from settings.

`Esc` closes one layer at a time. `Tab` moves to the next view or area,
`Enter` acts on the selection, and arrows never save or stop anything.

**Moving.** Every panel that scrolls or has a list accepts the same
[moving keys](../../packages/joinery/README.md#lists-groups-and-keys). While a panel takes
typed text, letters, `←` `→`, `Home` and `End` belong to the text. An open menu or
confirmation takes keys before the list behind it.

**Confirming.** A destructive or permanent action needs a second, different
input. The safe choice is the default, and the prompt names what it affects.

- Acting on live work, such as Stop: confirm [in place](#temporary-states). The
  prompt expires, and ends if its target changes. It never shrinks like a hint:
  offer the action only where its whole prompt fits.
- Writing a file: open a separate review of the target and every change.

## Temporary states

Each takes the place of something, and the frame doesn't move.

| State               | Form                                                                                                                                |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Notes page          | Replaces the body. `Esc back` returns to the same row.                                                                              |
| Filter              | The first body row: `filter: text▏`, with the number of matches on the right.                                                       |
| Menu                | Lies over the body beside the hint that opened it. It works like a list. `Esc`, or the first click beside it, closes only the menu. |
| Confirming in place | Replaces the key hints, in `warning`: `Stop elm? · Ctrl+S stop · Esc cancel`.                                                       |

## Separators and groups

**A space joins a group, a dot separates groups, a line separates areas.**

```text
⠋ opus/high · ↻4/80 ctx ≈42k/200k · ↑422k (97.0%) ↓8.0k $0.40 ($1.25 total) · 1m04s turn 9s
Stats · main session
Enter use · edit · Esc close
```

The footer, titles, key hints and metric rows all follow it. Table columns and
tabs line up on their own, so they need only two spaces.

Group figures by the question they answer:

| Order | Question             | Nature                            | Figures                  |
| ----- | -------------------- | --------------------------------- | ------------------------ |
| 1     | What state is it in? | Applies to the whole line         | `⠋`, `? needs answer`    |
| 2     | What is running?     | Fixed at creation                 | Model and effort         |
| 3     | Will it hit a limit? | Has a ceiling; colored when close | Turns, context           |
| 4     | What has it used?    | Only adds up                      | Tokens, cost             |
| 5     | How long has it run? | Ticks, so it comes last           | Elapsed time, turn clock |

- A status mark takes one space before what follows. With a word, the status is
  a group of its own.
- Every figure in a group carries its own mark or label (`↻`, `ctx`, `↑`, `$`,
  `turn`). Without one, a single space can't keep two figures apart.
- Parentheses qualify the figure just before them: `↑422k (97.0%)` is the cached
  share of that input.
- Group monitoring figures; don't remove them to look simpler. Only a lack of
  width drops them, one figure at a time and least urgent first. What may be
  tucked away is explanation.
- Don't mix figures, caveats and keys in one line of groups.
- A dot is never a cursor, a bullet or a state, and sentences use commas and
  periods. Joinery's [`joinGroups`](../../packages/joinery/README.md#lists-groups-and-keys)
  paints it and drops it with its neighbor.

### Subagents roster

Keep the heading, the status counts and each Agent's status mark and name on the left. Task
text comes last. Only the expanded table has column labels: they are `dim` and aren't
controls. Leave model and effort unlabeled.

Group costs as `$0.40 ($1.25)`: this Run's, then the Agent's total. Drop the total when both
read alike, marks for [unknowns and floors](../user/follow-agents.md#subagents-widget)
included. As space shrinks, columns go with their headings, and the total can give way to the
model. The `test/steward/unit/widget-*` tests pin the rest.

## Marks

| Mark            | Meaning                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `·`             | Separates groups; see [Separators and groups](#separators-and-groups)                                                                                         |
| `…`             | Text was clipped, or work is in progress. One cell, never `...`                                                                                               |
| `▸` / `▾`       | On a heading: collapsed / expanded. In a list, `▸` is the cursor                                                                                              |
| `*`             | Changed from settings, and nothing else                                                                                                                       |
| `!`             | Needs attention: before a hint or an entry (`! notes`), after a name (`elm !`)                                                                                |
| `✓` `✗` `■` `◦` | Completed, failed, stopped, queued                                                                                                                            |
| spinner / `▹`   | Running: one task / a count of tasks. Compaction has its own animation                                                                                        |
| `●` / `○`       | A whole session or all Agents: busy / idle. Waiting is `?` and an error is `✗`, so color is never the only sign. On a track, the current value and the others |
| `?`             | On an Agent, a question. In place of a figure, unknown                                                                                                        |
| `—`             | Doesn't apply. In the [Subagents roster](../user/follow-agents.md#subagents-widget), also marks a missing observation                                         |
| `≈` `≥` `N+?`   | Estimate, including an average over only some requests; floor, always rounded down; and a known count plus an unknown part                                    |
| `→`             | From one value to another                                                                                                                                     |
| `▎`             | Guidance for the current choice                                                                                                                               |

## Figures

Right-align figures in tables; left-align names. Print them with
[`@pi-alehouse/joinery/format`](../../packages/joinery/README.md#figures), one formatter per
kind. Panels also follow these rules:

- **Tokens:** input `↑`, output `↓`.
- **Cost:** three digits in Lantern, where small amounts compare, and two for Agents. `$`
  stays on the figure.
- **Run and total:** `$0.40 ($1.25 total)`. Omit the total if both read alike or space is
  tight.
- **Turns:** `↻4/80` inline, `4/80` in the roster table. `/` means a limit.
- **Model:** add the provider only where models are chosen or names collide.
- **Position:** `1–12 of 60`; `+3 more` for rows that can't be reached here.

Show position only when something is out of view: a [scroll
thumb](../../packages/joinery/README.md#lists-groups-and-keys) (`┃`) on the frame for
running text, a range on the bottom edge for lists. See the [usage
notation](../user/follow-agents.md#subagents-widget) for partial and unknown amounts.

## Color

Use the host theme's names (`theme.fg`). Only explicit [usage color
overrides](../reference/settings/README.md#usage-colors) may select indexed terminal colors
(Base16) or sRGB (`theme.style`). Never look up private theme variables.

| Color      | Use                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| plain text | Names, figures and prose the panel exists to show                                                     |
| `muted`    | Unselected tabs, hint labels, guidance, empty states and providers that distinguish names             |
| `dim`      | Title scopes, column labels, separators, caveats and the Subagents table's Agent total in parentheses |
| `accent`   | Panel names, model labels in Cost, selection, focused controls, keys, changes and live work           |
| `success`  | Something finished or was accepted                                                                    |
| `warning`  | Needs a look: a question, high occupancy, a refused choice                                            |
| `error`    | Something failed or is blocked                                                                        |

For known context occupancy and cache-hit rate, use the plugin's [usage
colors](../user/panels.md#usage-colors), not a fixed Joinery level. Choose normal, warning
or critical from the raw percentage, never the rounded label. Show whole percentages for
context and one decimal place for cache-hit rate. Never round across a threshold. Color must
not change priority. Keep amounts and other core figures neutral. The Context bar shows
composition, not alert levels.

In panels, use bold `dim` for column headers and plain bold for section headings.
For example, in Stats, `Main` is a column label next to `Time` but a section
heading above a group of models. The Subagents widget keeps its column labels
in regular weight. In a panel with [several lists](#selection), only the one
taking keys gets an accent heading. Keys, the selection and totals also use bold.

## Words

- Short, calm, sentence case. Titles, tabs, section headings and column
  headers start with a capital: `Cost`, `Presets`, `Model`. Reserve all-caps
  for abbreviations.
- Field labels in a definition list, hint labels and states are lowercase:
  `effort`, `close`, `running`.
- Whole sentences end with a period. Labels and states don't.
- Prefer familiar words. In a tight table, `Err`, `Avg`, `TTFT` and `CHR`
  (cache-hit rate) are fine.
- Say `panel`, never `pane`, and capitalize `Agent`.
- Don't explain the implementation. Standing caveats and legends go on a page
  behind a **n**otes hint, not under the figures. If data is incomplete, the
  hint becomes `! notes` in `warning` and stays without focus. It only leads to
  the reason: each affected figure still carries its own mark.

| Situation     | Pattern                                  | Example                                             |
| ------------- | ---------------------------------------- | --------------------------------------------------- |
| Nothing yet   | `No … yet.`                              | `No usage yet.`                                     |
| No match      | `No matching ….`                         | `No matching model.`                                |
| Not available | `… is unavailable.`                      | `The transcript is unavailable.`                    |
| Too small     | `Enlarge the terminal to ….`             | `Enlarge the terminal to change this.`              |
| Done          | What is true now                         | `New Agents use wide.`                              |
| Refused       | `Cannot …: reason.` Then the way forward | `Cannot turn off: 2 unfinished. Wait or stop them.` |
| Uncertain     | What is known, then what is not          | `Steer accepted, delivery unconfirmed`              |

## Without a panel

In regular mode, commands print text instead of opening a panel; only the Agents panel still
opens, in place of the editor. In that text, use the panel's title, words, row
order and figures, with no frame, color or key hints. There is no notes page to
open, so say what the figures leave out. End with one sentence on how to see the
full panel. Notifications follow [Words](#words) too.

## The save review

The save review compares its exact text with the screen before it can write, so it stays
unstyled, with its labels always on the frame. It still follows the layout, marks and words.

## Shared code

Joinery owns every rule that code can keep, so that a panel can't drift from it. A panel
decides what to show, in which order and words, and lays out its own body. Add a shared part
only when two places need it.

Check a new panel with `assertPanelRules` and `assertHintsAct` in
`test/support/panel-rules.mjs`, at many widths and low heights in both label placements.

When you build a shared part, move its rule to the [Joinery
guide](../../packages/joinery/README.md), which ships with the package, and leave a link
here.
