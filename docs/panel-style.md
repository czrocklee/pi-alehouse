# Panel style

How every Alehouse panel looks, speaks and responds. The rules cover Cost,
Context, Stats, the Agents panel, the Delegation panel, the save review and
resize mode. The Subagents widget and the footer have no frame, but share the
[marks](#marks), [figures](#figures), [colors](#color) and [words](#words).

Every panel follows it, and new and changed panels must too. Joinery's
[contract](contract-joinery.md) still decides mechanics, and the [glossary](glossary.md) decides terms.

[Documentation home](README.md) · [Interface](interface.md)

## Principles

1. **Content first.** Give rows to facts. The frame carries the title, keys
   and position, so the body does not repeat them.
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

The character comes from a few shared details: the rounded frame, a title and
keys set into its edge, the `●` on a track, and the `▎` stripe beside guidance.
Give a panel at most one feature of its own, such as the Delegation slider or
the Context bar.

Alehouse's own UI uses no emoji except the opt-in [beer mugs](interface.md#beer-mug-easter-egg).
Extensions may report emoji as [Run badges](contract-steward.md#run-badges)
within the icon limits.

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

Inset labels move the same title and keys inside the frame, level with the
body text on both sides. Both placements must show the same text.

**Tabs.** Views of a docked panel sit on the top edge after the title, because
rows are scarce. A centered panel gives them the first body row, with a
divider below. The **Agents** panel keeps tabs on the bottom edge. In Agent
Detail they name Agents, with actions on the right. In the sibling [Runs view](interface.md#runs),
a Run's Result or Info tabs show task numbers for that Agent only. Keep the Agent name and task
number together in the Runs list: different Agents can both have a `#1`.
The title is never a tab: `Context · All  System`.

**Too narrow.** Joinery decides how [tabs](../packages/joinery/README.md#tabs) shorten and
which [key hints](../packages/joinery/README.md#key-hints) give way to the position. On an
edge that also holds names, keep, in this order: a confirmation, the keys the panel cannot
do without, the selected name, a count of hidden ones that need attention, the other names.

**Size.** Hug the content up to a stated maximum. Changing a tab, a stop or a
digit must not move the frame. Keep both edges when the frame fits. At extreme
widths, Stats drops the frame to show `Esc` when focused, or `…` if even
`Esc` won't fit. Without focus it shows `…` instead.

## Focus

Several docks can be on screen, but keys go to one. Make it obvious which:

| Panel            | Corners             | Scroll thumb   | Key hints                |
| ---------------- | ------------------- | -------------- | ------------------------ |
| Has the keyboard | Bold `borderAccent` | `borderAccent` | Shown                    |
| Does not         | `border`            | `borderMuted`  | Hidden, except `! notes` |

Extend each corner's style one cell along the horizontal rule (`╭─` `─╮` `╰─` `─╯`),
never into a label or its padding. All other strokes and dividers stay
`borderMuted`. If the theme lacks `border`, unfocused corners also use
`borderMuted`. The panel name stays in bold `accent` either way.

Figures and warnings keep their colors. Without the keyboard, Delegation shows
its current mode, preset and model marks in plain text and dims the stripe
beside idle guidance. Drag previews and feedback keep their colors, and Off
keeps its warning color. Cost never takes the keyboard. In fullscreen, the
Agents panel and the save review are centered: they have the keyboard while
they show.

## Selection

| State                | Form                                                                                                                                                                                                                                               |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Selected tab         | As Joinery's [tabs](../packages/joinery/README.md#tabs) paint it, never by color alone. No brackets or fill.                                                                                                                                       |
| Selected row         | `▸` in the [list cursor](../packages/joinery/README.md#lists-groups-and-keys) column, with the name in accent and bold. In a panel with several lists, only the one taking keys has a `▸` and an accent heading; the others keep the column empty. |
| Cursor without focus | `▸` in the same column, dim, with a plain name.                                                                                                                                                                                                    |
| Current value        | `●`; other choices on a track are `○`, and one under a held pointer is `◉`.                                                                                                                                                                        |
| Adjustable value     | `‹ high ›`. The arrows always step a value or page, and only show where there is one; they never mark a tab.                                                                                                                                       |

Do not rely on color alone: a mark, bold or underline must also show it.

## Keys

- Paint every key with Joinery's `shortcutHint`. A letter found in its label is
  highlighted in place (**m**essage, **s**top). Any other key comes first:
  `Enter use`, `Esc close`. Never show both `O` and `off`.
- Choose a label that contains its letter: **e**dit, not `E slots`. Keep the
  frame whole around it: no notches, superscripts or underlines.
- Separate hints with `·`. Write no colons, `Press` or brackets.
- Order: move, act, switch view, save, then `Esc` last. `Esc` says what it does
  next: `close`, `back`, `cancel` or `discard`. Its key and its click do that and
  nothing else, also if what they would leave has just ended by itself.
- Keep a label to one lowercase verb or noun unless that would mislead:
  `G/W save as default`, because the change already applies. Arrows are `↑↓` and
  `←→`.
- Say how important each hint is; Joinery's [key hints](../packages/joinery/README.md#key-hints)
  drop the least important first. With focus, keep `Esc` as the last hint that
  fits. Without focus, show no keys (see [Focus](#focus)).
- A hint appears only while its key would do something: `G/W save as default`
  waits until a choice differs from settings.
- A clicked hint acts as its key, at every size where it shows. Where two keys share a
  label, each key is its own target and the label is none. A click needs its press on the
  same [target](../packages/joinery/README.md#clicks). A double click must not activate a
  different hint that replaces it. Only an open menu takes a click first.

`Esc` closes one layer at a time. `Tab` moves to the next view or area,
`Enter` acts on the selection, and arrows never save or stop anything.
In Runs, the result and Info share one layer: `I` switches pages and `Esc`
returns from either to the last task viewed in the list.

**Moving.** Every panel that scrolls or has a list accepts the same
[moving keys](../packages/joinery/README.md#lists-groups-and-keys). Letter keys ignore case.
While a panel takes typed text, letters, `←` `→`, `Home` and `End` belong to the
text. An open menu or confirmation takes keys before the list behind it.

**Confirming.** A destructive or permanent action needs a second, different
input. The safe choice is the default, and the prompt names what it affects.

- Acting on live work, such as Stop: confirm [in place](#temporary-states). The
  prompt expires, and ends if its target changes. It never shrinks like a hint:
  offer the action only where its whole prompt fits.
- Writing a file: open a separate review of the target and every change.

## Temporary states

Each takes the place of something, and the frame does not move.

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
  `turn`). Without one, a single space cannot keep two figures apart.
- Parentheses qualify the figure just before them: `↑422k (97.0%)` is the cached
  share of that input.
- Group monitoring figures; do not remove them to look simpler. Only a lack of
  width drops them, one figure at a time and least urgent first. What may be
  tucked away is explanation.
- Do not mix figures, caveats and keys in one line of groups.
- A dot is never a cursor, a bullet or a state, and sentences use commas and
  periods. Joinery's [`joinGroups`](../packages/joinery/README.md#lists-groups-and-keys)
  paints it and drops it with its neighbor.

### Subagents roster

Keep the **Subagents** heading and status counts on the left. Only the
expanded table adds column labels to that line: `Turns`, `This turn`, `Ctx`,
`Run (Total)`, `Time` and `Task` above the figures and task text that fit.
Use `dim` without bold. These labels aren't controls. In fullscreen, keep the
same alignment when the roster collapses. In regular mode the roster can't
expand, so size columns to their figures without reserving space for the
heading or labels. Leave model/effort unlabeled.

Keep the status mark beside each Agent's name. Use `accent` for names and add
bold for live work. When clipping a nickname, keep it recognizable where
possible. Task text comes last.

Group the USD amounts as `$0.40 ($1.25)`. Use `dim` for the parenthesized
Agent total and right-align each amount independently. Omit the parentheses
and total when both costs read alike, including marks for
[unknowns and floors](interface.md#subagents-widget). Reserve space for the
total during a live Run if the Agent incurred costs on earlier Runs.

As space shrinks, drop columns with their headings. `Total` can give way to
the model even when the costs differ. Inline, keep `↻`, `ctx` and `$` with
their figures. Clocks can go unlabeled; put turn time before
elapsed Run time when both appear.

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
| `—`             | Does not apply. In the [Subagents roster](interface.md#subagents-widget), also marks a missing observation                                                    |
| `≈` `≥` `N+?`   | Estimate, including an average over only some requests; floor, always rounded down; and a known count plus an unknown part                                    |
| `→`             | From one value to another                                                                                                                                     |
| `▎`             | Guidance for the current choice                                                                                                                               |

## Figures

Right-align figures in tables; left-align names. One formatter per kind,
shared by all products.

| Kind          | Form                                                                                                                                |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Tokens        | [`640`, `8.0k`, `42k`, `1.2M`](../packages/joinery/README.md#figures). Input `↑`, output `↓`                                        |
| Cost          | `$1.234` in Lantern, where small amounts compare; `$1.23` for Agents. `$` stays on the figure                                       |
| Run and total | Inline or in Agent Detail: `$0.40 ($1.25 total)`. Omit the total if both read alike or space is tight. `/` means a limit (`↻4/80`). |
| Percent       | `40%` via [`formatPercent`](../packages/joinery/README.md#figures). For [usage](interface.md#usage-colors), see below.              |
| Duration      | `850ms`, `9.4s`, `42s`, `1m04s`, `2h05m`. Time that is still counting uses whole seconds, `9s`, until it ends                       |
| Age           | `now`, `4s ago`, `3m ago`                                                                                                           |
| Turns         | `↻4/80` inline, `4/80` in the roster table                                                                                          |
| Model         | `opus/high`, the model and its effort. Add the provider only where models are chosen or names collide                               |
| Range         | `1–12 of 60` for position; `+3 more` for rows that cannot be reached here                                                           |

Show position only when something is out of view: a
[scroll thumb](../packages/joinery/README.md#lists-groups-and-keys) (`┃`) on the frame for
running text, a range on the bottom edge for lists. See the
[usage notation](interface.md#agent-detail-and-transcript) for partial and
unknown amounts.

## Color

Use the host theme's names (`theme.fg`). Only explicit [usage color overrides](design/settings/README.md#usage-colors)
may select indexed terminal colors (Base16) or sRGB (`theme.style`).
Never look up private theme variables.

| Color      | Use                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------- |
| plain text | Names, figures and prose the panel exists to show                                                     |
| `muted`    | Unselected tabs, hint labels, guidance, empty states and providers that distinguish names             |
| `dim`      | Title scopes, column labels, separators, caveats and the Subagents table's Agent total in parentheses |
| `accent`   | Panel names, model labels in Cost, selection, focused controls, keys, changes and live work           |
| `success`  | Something finished or was accepted                                                                    |
| `warning`  | Needs a look: a question, high occupancy, a refused choice                                            |
| `error`    | Something failed or is blocked                                                                        |

For frame and scroll thumb colors, see [Focus](#focus).

For known context occupancy and cache-read share, use the plugin's
[usage colors](interface.md#usage-colors), not a fixed Joinery level. Choose
normal, warning or critical from the raw percentage, never the rounded label.
Show whole percentages for context and one decimal place for cache hits.
Never round across a threshold. Color must not change priority. Keep amounts and other core figures neutral.

The Context bar shows composition, not alert levels. Blend the theme's accent
with its panel background only when both are concrete colors. If either is a
terminal index, use theme roles for the categories. When a category is selected,
use bold `accent` for its segment and dim its peers. The terminal resolves
its own palette.

In panels, use bold `dim` for column headers and plain bold for section headings.
For example, in Stats, `Main` is a column label next to `Time` but a section
heading above a group of models. The Subagents widget keeps its column labels
in regular weight. Only the list taking keys in a panel with [several](#selection)
gets an accent heading. Keys, the selection and totals also use bold.

## Words

- Short, calm, sentence case. Titles, tabs, section headings and column
  headers start with a capital: `Cost`, `Presets`, `Model`. Reserve all-caps
  for abbreviations.
- Field labels in a definition list, hint labels and states are lowercase:
  `effort`, `close`, `running`.
- Whole sentences end with a period. Labels and states do not.
- Prefer familiar words. In a tight table, `Err`, `Avg`, `TTFT` and `CHR`
  (cache-hit rate) are fine.
- Say `panel`, never `pane`, and capitalize `Agent`.
- Do not explain the implementation. Standing caveats and legends go on a page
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

In regular mode, commands print text instead. Use the panel's title, words, row
order and figures, with no frame, color or key hints. There is no notes page to
open, so say what the figures leave out. End with one sentence on how to see the
full panel. Notifications follow [Words](#words) too.

## The panels in this style

Cost and Context, as docks:

```text
╭─ Usage · estimated cost ────────── ✕ ─╮
│ Model          ↑    CHR     ↓    Cost │
│ opus        422k  97.0%  8.0k  $1.234 │
│ gpt          12k  25.0%  1.2k  $0.200 │
├───────────────────────────────────────┤
│ Total       434k  95.0%  9.2k  $1.434 │
╰───────────────────────────────────────╯

╭─ Context · All  System  Summary  Messages  Tools ────── ✕ ─╮
│ ████████████████████░░░░░░░░░░░░░░░░░░░░░░░░░ 90k/200k 45% │
│   Source                    Kind            ≈Tokens  Share │
│ ▸ Tool declarations         tool-declarat…      36k    40% │
│   read src/parser.ts        tool-result         27k    30% │
│   Effective system prompt   prompt              18k    20% │
│   Compaction summary        compaction         6.0k     7% │
╰─ Enter open · Tab view · notes · Esc close ─── 1–4 of 5 › ─╯
```

Delegation keeps its slider and stripe. Its scope moves into the title, so
the keys can take the bottom edge:

```text
╭─ Delegation · this session ─────────────────────────────────────────────── ✕ ─╮
│ ○ Off ╌╌╌╌╌╌╌╌╌╌╌╌╌ ○ Manual ───────────── ● Lead ────────────── ○ Supervisor │
│                                                                               │
│ ▎ Lead the work: own key decisions and the core hands-on work.                │
├───────────────────────────────────────────────────────────────────────────────┤
│ Presets          │ Slots · team                              settings default │
│ ▸ team         ● │ d5  anthropic/d5                                      high │
│   wide           │ d4  anthropic/d4  unavailable                         high │
╰─ ←→ mode · ↑↓ preset · edit · off · G/W save as default · Esc close ──────────╯
```

Agent Detail and the save review:

```text
╭─ elm (reviewer/d4) · #2 Review the parser ─────────────────────────── □ ✕ ─╮
│ …transcript…                                                               │
├────────────────────────────────────────────────────────────────────────────┤
│ ⠋ opus/high · ↻4/80 ctx ≈42k/200k · ↑422k ↓8.0k $0.40 · turn 9s            │
╰─ ⠋ elm  ? oak  ✓ fir ──────────────── . more · message · stop · Esc close ─╯

╭─ Save delegation settings ───────────────────────╮
│ ~/.pi/agent/alehouse.yaml                        │
│                                                  │
│ mode: lead → supervisor                          │
╰─ Tab choose Save · Enter/Esc cancel ─────────────╯
```

The save review compares its exact text with the screen before it can write,
so it stays unstyled, with its labels always on the frame. It still follows the
layout, marks and words. Once Save is chosen its keys read
`Tab back · Enter save · Esc cancel`.

## Shared code

Joinery owns every rule that code can keep, so that a panel cannot drift from it.

| Where                         | Owns                                                                                                                                                                          |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Joinery controls              | Frame and focus, tabs, key hints, click targets, sharing an edge, groups, list cursor, scroll thumb, moving keys                                                              |
| `@pi-alehouse/joinery/format` | Numbers to text: tokens, cost, duration, clock, age, percent, occupancy level, range, model and effort                                                                        |
| Each panel                    | What to show, in which order and words, and its one feature of its own. Calculation stays out of Joinery                                                                      |
| Tests                         | Every panel at many widths and low heights in both label placements: `Esc` when focused if it fits, equal row widths, no edge dots, no `...` of our own, and clicks that land |

- Fit hints, tabs and positions in terminal cells using Pi's width. The panel
  must [place the click areas](../packages/joinery/README.md#parts-for-consistent-panels)
  at the painted label's row and column in each placement.
- Key hints and figures say how important each one is, so what goes first is a
  decision and not a position.
- A formatter returns text and at most a named level, never a color.
- Add a part only when two places need it. These are parts, not a framework: a
  panel still lays out its own body.

**One home per rule.** Only a package's README ships with it, and plugins other
than Alehouse's can use Joinery. When a part is built, its rule moves to the
[Joinery guide](../packages/joinery/README.md) and leaves a link here. This page
keeps what needs judgment: the principles, which figures to show and in what
order, words, confirming, the marks for Agents, and how each panel looks.
