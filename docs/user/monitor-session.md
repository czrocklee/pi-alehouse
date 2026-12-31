# Monitor the session

Lantern shows where the time went, what fills the context window and what the
session has cost. It works with or without Steward and never changes the session.

| I want to know…                     | Command             | In fullscreen                           |
| ----------------------------------- | ------------------- | --------------------------------------- |
| Where the time goes, what's failing | `/alehouse-stats`   | Opens Stats with the keyboard.          |
| What fills the context window       | `/alehouse-context` | Opens Context with the keyboard.        |
| What this session has cost          | `/alehouse-cost`    | Pins Cost and leaves you in the editor. |

In regular mode, each command prints a text summary. Add `close` to unpin a panel, even
a hidden one. With a [Lantern footer](../reference/footer.md), click the health mark,
context or cost to open the same panels without leaving the editor. Pi's own footer
isn't clickable.

**The marks mean the same everywhere:** `0` is a measured zero, `?` is unknown
and `—` doesn't apply. `N+?` is a known part plus an unknown one, `≥` is at least that
much, rounded down, and `≈` is an estimate. A known cost too small to print shows as `<$0.001`.

## Stats

Stats covers model and tool activity since the session opened. It has no history from
before that. Press `1`, `2` or `3` for **Overview**, **Models** and **Tools**, and `N`
for notes on the figures you see. `! notes` means some measurements are missing.

- **Main and attached sources are separate.** Steward's Agents are one attached source.
- **A source's row may name the requested model,** if the source doesn't report which answered.
- **Times overlap.** Don't add tool and model times to get the length of the session.
- **`tok/s`** divides reported output by the whole request time, including preparation.
- **Tool time** leaves out Pi's permission prompt. The age of a running tool includes it.
- **Reported cost** covers only what Stats saw. It isn't added to the total in Cost.
- **`(other)`** collects the names that don't fit.

## Context

Context estimates what the main session's window holds. Choose a category with `←` /
`→`, a source with `↑` / `↓`, and press `Enter` for its details. `N` explains how the
estimates relate to Pi's own total.

### During compaction

The panel keeps the picture from before compaction, and the footer shows progress:
`96k/128k >====< ≈42% 9s`. **`≈42%` compares elapsed time with an estimate**, not tokens
processed, so it can pass 100%. Without an earlier compaction to compare, you only see the
time.

A model named after `→` is the one an extension says writes the summary. Overlapping
compactions, retries, `/reload` or other extensions can skew the estimate.

## Cost

Cost lists what Pi recorded for the whole session, on every branch, by the model that
answered. Recorded usage from your Agents is included. **It isn't an invoice.** Pi may
record the provider's price or a catalogue estimate.

- **`↑`** is input, including cached tokens. **`↓`** is output.
- **CHR**, the cache-hit rate, is the share of input read from the cache. It needs a
  complete prompt count, or it shows `?`.
- **`tools`** and **`unknown/tools`** are charges from tools that no model could be
  matched to.

See [how usage is counted](../system/overview.md#accounting).
