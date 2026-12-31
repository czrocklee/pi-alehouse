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
opened them. A panel that doesn't fit waits for room.

## While a dialog is open

When Pi or an extension asks you something, every Alehouse panel steps aside. Once you
answer, each comes back in place, drafts included. A pending Stop or save review is
cancelled, and keys pressed before the question is visible are dropped.

For dialogs a permission plugin [reports](../reference/protocols.md#approval-dialogs),
Agents, Delegation and Stats also won't open until the last one is settled. If one never
reports that it closed, they stay shut for the rest of the session.

## Usage colors

High context use and a low cache-hit rate change color; cost stays neutral. See
[the levels, and how to change them](../reference/settings/README.md#usage-colors).

To move titles inside the frame, see [display
settings](../reference/settings/README.md#display-settings).
