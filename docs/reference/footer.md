# Configure the one-row footer

Lantern mounts its own footer only if you ask for one. [Install Lantern](../user/install.md)
first. Pi has one footer slot, so choose one footer extension; two full footers can't be
merged.

Add a recipe to your **user** [`alehouse.yaml`](settings/README.md), then start a new
interactive session:

```yaml
version: 1
ui:
  footer:
    left: [model, context]
    right: [cost, health]
```

Lantern reads it at the start of each interactive session, in regular mode and fullscreen. RPC
and headless modes don't mount it. A trusted workspace file must not contain `ui.footer`,
even `false`.

| Settings                                                             | Lantern behavior                |
| -------------------------------------------------------------------- | ------------------------------- |
| No `ui.footer`, or `ui.footer: false`                                | Leave the existing footer alone |
| Valid user `ui.footer` recipe                                        | Mount that recipe               |
| Bad or unreadable YAML root, bad recipe, or trusted workspace footer | Warn; don't mount               |

`/alehouse-stats footer` [reports the saved values](commands.md#alehouse-stats), not the
live row.

If another extension replaces this row, Lantern leaves the replacement in place
and keeps its panels open.

## Compose a row

With every named part ([`examples/alehouse.yaml`](../../examples/alehouse.yaml)):

```yaml
version: 1
ui:
  footer:
    left: [location, model, context]
    right: [cost, otherStatuses, approval, health]
```

List both sides, in paint order. Either side may be empty, but not both. Name
each part at most once across the row. Unknown fields and part names are errors;
use `status:KEY` for an extension's own key. A recipe only places what is
already there.

| Part                 | What it displays                                                                                                                                                                   |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `location`           | Working directory and Git branch, when known.                                                                                                                                      |
| `model`              | Selected model and thinking level when applicable. A virtual selection shows `→` and the physical route only if the latest reply on this branch confirms it.                       |
| `context`            | Occupancy and compaction progress; click for Context.                                                                                                                              |
| `cost`               | Pi-accounted session totals: `↑` prompt tokens (including cache reads and writes), cache-hit rate, `↓` output tokens and cost. Click for [Cost](../user/monitor-session.md#cost).  |
| `approval`, `health` | Published `approval` and `session-health` statuses. Put `health` last on the right to keep its mark at the far edge. An absent status leaves no placeholder.                       |
| `status:KEY`         | One Pi extension status, by its exact, case-sensitive key. For `ctx.ui.setStatus("build", "3/5")`, put `"status:build"` on either side.                                            |
| `otherStatuses`      | Remaining Pi statuses, in Pi's order. A status explicitly placed on either side never appears twice. Unplaced approval and health statuses also appear here, as ordinary statuses. |

A `status:` key is 1–128 UTF-16 code units, without whitespace, control or
format characters. A colon within the key is fine. Use the named parts rather
than `status:` aliases for `approval` and `session-health`. To hide a published
status, omit both its placement and `otherStatuses`.

## Fitting and interaction

The right side fits first and the left gets what remains. On each side, later parts outlast
earlier ones.

- **Statuses and cost figures** next to each other fit as one run. Lantern first omits the
  cache-hit rate, then drops items from the left. If the last status is still too wide, the
  whole run disappears, so publish a short label for one that must stay visible.
- **An explicit `health`** at the end of a run keeps a one-cell mark.
- **Location and model** next to each other shorten together.
- **Numbers** use a shorter form or disappear. They never show partial amounts.

Widths aren't configurable. In fullscreen with mouse support, click the painted
text of Context to toggle its panel, or the health mark to toggle Stats.

For a status click, Lantern emits `pi-alehouse:lantern:footer-click:v1` with
`{ key, sessionId, handled: false }`. A receiver should check both the status
key and session ID and set `handled` to `true` synchronously to claim the
click. An unclaimed click anywhere in the row, including the gap, toggles
Cost **only if `cost` is configured**.

While plugin delegation is open, Steward publishes this session's choice under
`alehouse-delegation` (for example `lead/team`, `supervisor/team*` or `off`) and claims a
click on it to open the [Delegation panel](../user/follow-agents.md#delegation-panel).
