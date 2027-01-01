# Work with panels

These keys and settings are the same in every Alehouse panel. Floating panels and the
mouse need fullscreen Pi. In regular mode you get text summaries, and the Agents panel
opens in place of the editor.

**Bright corners and key hints show which panel has the keyboard.** A title is highlighted
either way. Click a hint to use its key.

## Move and close

`↑` / `↓` or `k` / `j` scroll, `PgUp` / `PgDn` page, and `Home` / `End` jump to either end.
`Esc` goes back one step, then closes. `✕` closes at once. A centered panel also closes
when you click the empty space around it.

## Resize a centered panel

Drag a border or a corner, or press `F2` and use the arrow keys or `h` `j` `k` `l`. `Enter`
keeps the size and `Esc` cancels. `□` maximizes and `▣` restores. The size lasts until
you close the panel.

## Select text

Drag inside a panel to select its text without the frame. In Agents, scroll up first so
new output doesn't move the text. Pi's **copy on select** setting decides whether releasing
the mouse copies.

## When panels share a corner

Stats, Context, Cost and Delegation share the bottom-right corner in the order you
opened them, above the editor. A panel that doesn't fit waits for room.

## Where your keys go

A panel takes the keyboard when its command opens it. Cost is a plain table with no keys, so it
leaves you in the editor. Click in the editor to type there. Close a panel and the keyboard
goes back to where it was.

**In fullscreen, after an interruption your keys go to the editor, not back to the panel.**
That way, what you type next can't set off a panel's shortcuts. A question, Pi's transcript
search and another extension's popup all count:

- **Delegation, Stats and Context** stay on screen. To use one again, run its command. You can
  also click Delegation's title, but `Alt+S` closes it.
- **Agents** pauses and leaves the screen. `Alt+A` takes you back to the same Agent, or to Runs,
  with your unsent message if that task can still take it.

A Stop or save you hadn't confirmed is cancelled.

## While a dialog is open

When Pi or an extension asks a question in the editor's place, every Alehouse panel steps
aside until you answer.
Keys pressed before the question is visible are dropped. The exception is a form that works
like Pi's own editor: panels can stay beside it, and it takes keys at once, as it does without
Alehouse. In regular mode, Agents then comes back by itself, unsent message included.

For dialogs a permission plugin [reports](../reference/protocols.md#approval-dialogs),
Agents, Delegation and Stats also won't open until the last one is settled. If one never
reports that it closed, they stay shut for the rest of the session.

## Usage colors

High context use and a low cache-hit rate change color; cost stays neutral. See
[the levels, and how to change them](../reference/settings/README.md#usage-colors).

To move titles inside the frame, see [display
settings](../reference/settings/README.md#display-settings).
