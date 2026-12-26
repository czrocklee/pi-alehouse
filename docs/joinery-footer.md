# Configure the one-row footer

**1. Load Lantern in Pi.** Pi has one `setFooter()` slot. Choose one footer
extension; two full footers cannot be merged. Add the
[installed Lantern preview](products.md#pack-and-install-locally) to Pi's
`settings.json` `packages` list (replace the example path):

```json
{ "packages": ["/absolute/path/to/consumer/node_modules/@pi-alehouse/lantern"] }
```

Install the matching `@pi-alehouse/joinery` library and `yaml@2.9.1` alongside
Lantern; do not register Joinery as an extension.

**2. Choose what to show.** Edit `alehouse.yaml` in your **Pi agent directory**
(normally `~/.pi/agent/`, or `$PI_CODING_AGENT_DIR`). For example, to display
only the model, context, cost and health:

```yaml
version: 1
ui:
  footer:
    left: [model, context]
    right: [cost, health]
```

Lantern reads the recipe at the start of each interactive session, in regular
and fullscreen Pi. RPC and headless modes do not mount it. To apply an edit,
start a new interactive session; there is no watcher or settings writer.
`ui.footer` is **user-only**. If Pi trusts the current workspace, its
`.pi/alehouse.yaml` is checked and must not contain `ui.footer`, even `false`.
If Pi does not trust the workspace, its file is not read. The user path may be
a symlink to a regular file; a trusted workspace path must be symlink-free and
must not refer to the same file as the user path. On Linux the settings reader
verifies opened file descriptors through `/proc/self/fd`.

| Settings                                                             | Lantern behavior                |
| -------------------------------------------------------------------- | ------------------------------- |
| No `ui.footer` (including no settings files)                         | Leave the existing footer alone |
| `ui.footer: false`                                                   | Leave the existing footer alone |
| Valid user `ui.footer` recipe                                        | Mount that recipe               |
| Bad or unreadable YAML root, bad recipe, or trusted workspace footer | Warn; do not mount              |

**Optional inspection.** Run `/alehouse-stats footer` to print a read-only report of
saved `ui.footer`, `ui.borderLabels` and [usage colors](design/settings/README.md#usage-colors),
plus the user `alehouse.yaml` path to edit. It shows file values, not the live
row; it never writes or applies the recipe.

If a different extension replaces this row, Lantern yields
without restoring itself, removing its replacement or closing the monitoring
panels. `/alehouse-stats`, `/alehouse-context` and `/alehouse-cost` work even with no custom footer.

## Compose a row

See [`examples/alehouse.yaml`](../examples/alehouse.yaml) for a full recipe
with all named slots:

```yaml
version: 1
ui:
  footer:
    left: [location, model, context]
    right: [cost, otherStatuses, approval, health]
```

List both sides, in paint order. Either side may be empty, but not both. Name
each part at most once across the row. Unknown fields and unrecognized part
names are errors; use `status:KEY` for an extension's own key. The settings
file must be regular UTF-8 YAML, at most 1 MiB, with `version: 1`. Nothing in
the recipe loads an extension, polls a provider, grants permission, changes
accounting or enables a command. Clicks require fullscreen Pi with mouse support.

| Part                 | What it displays                                                                                                                                                                       |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `location`           | Working directory and Git branch, when known.                                                                                                                                          |
| `model`              | Selected model and thinking level when applicable. A virtual selection shows `→` and the physical route only if the latest reply on this branch confirms it.                           |
| `context`            | Occupancy and compaction progress; click for Context.                                                                                                                                  |
| `cost`               | Pi-accounted session totals: `↑` prompt tokens (including cache reads and writes), cache-read share, `↓` output tokens and cost. Click for [Cost](interface.md#footer-and-cost-panel). |
| `approval`, `health` | Published `approval` and `session-health` statuses. Put `health` last on the right to keep its mark at the far edge. An absent status leaves no placeholder.                           |
| `status:KEY`         | One Pi extension status, by its exact, case-sensitive key. For `ctx.ui.setStatus("build", "3/5")`, put `"status:build"` on either side.                                                |
| `otherStatuses`      | Remaining Pi statuses, in Pi's order. A status explicitly placed on either side never appears twice. Unplaced approval and health statuses also appear here, as ordinary statuses.     |

A `status:` key is 1–128 UTF-16 code units, without whitespace, control or
format characters. A colon within the key is fine. Use the named parts rather
than `status:` aliases for `approval` and `session-health`. To hide a published
status, omit both its placement and `otherStatuses`.

## Fitting and interaction

The right side fits first; the left gets the remaining terminal cells. When the
right has content, one cell separates the sides even if that content is
subsequently dropped for lack of room. A right side with no data reserves no
gap. Later groups on a side have priority under pressure. Within a run of
adjacent statuses and cost figures, Lantern can omit the cache-read share
before dropping items from the left until the remaining suffix fits. If the
last status is too wide and cannot shorten, that entire run disappears; use
a short published label for a status that must stay visible. A final explicit
`health` label has a one-cell fallback. Adjacent location/model labels can
shorten together; numeric controls use compact alternatives or disappear
rather than show partial amounts. Groups use `·`,
related figures use spaces, and the gap between sides is unpainted space.
Widths are not configurable. A status or Context hit covers only its painted
cells.

In regular mode, Lantern pads short screens to keep the row at the bottom
without changing Pi's cached rows. In fullscreen, click Context to toggle its
panel or the health mark to toggle Stats. Lantern takes the click targets
from the same paint as the row. A stale press or drag does not activate a
replacement target. Pi retains native text selection and dialog priority.

For a status click, Lantern emits `pi-alehouse:lantern:footer-click:v1` with
`{ key, sessionId, handled: false }`. A receiver should check both the status
key and session ID and set `handled` to `true` synchronously to claim the
click. An unclaimed click anywhere in the row, including the gap, toggles
Cost **only if `cost` is configured**.

A plugin can publish a value, such as an account quota, with
`ctx.ui.setStatus(key, text)`. Place it with `status:KEY` or `otherStatuses`;
the recipe defines no new action. The `approval` part places a published
status, not an approval setting or policy. Steward owns task details and
supervision, Lantern owns metric details, and Hearth has no footer dependency.
While plugin delegation is open, Steward publishes this session's choice
under `alehouse-delegation` (for
example `lead/team`, `supervisor/team*` or `off`) and claims a click on
it to open the [Delegation panel](interface.md#delegation-panel).
