# Configure the one-row footer

**1. Load Lantern in Pi.** Add the [installed Lantern preview](products.md#pack-and-install-locally)
to Pi's `settings.json` `packages` list (replace the example path):

```json
{ "packages": ["/absolute/path/to/consumer/node_modules/@pi-alehouse/lantern"] }
```

Install the matching `@pi-alehouse/joinery` library and `yaml@2.9.0` alongside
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

**Optional inspection.** Run `/stats footer` to print a read-only report of
saved `ui.footer` and `ui.borderLabels` values and the user `alehouse.yaml`
path to edit. It shows file values, not the live row; it never writes or applies
the recipe.

Pi has one `setFooter()` slot. Choose one footer extension; two full footers
cannot be merged. If a different extension replaces this row, Lantern yields
without restoring itself, removing its replacement or closing the monitoring
panels. `/stats`, `/context` and `/cost` work even with no custom footer.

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
accounting or enables a command.

| Part                 | What it displays                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `location`           | Working directory and Git branch, when known.                                                                                                                                        |
| `model`              | Selected model, thinking level when applicable, and last observed physical route for a virtual selection.                                                                            |
| `context`            | Occupancy and compaction progress; click for Context.                                                                                                                                |
| `cost`               | Pi-accounted input, output, cache share and cost; click for Cost.                                                                                                                    |
| `approval`, `health` | Status values published by extensions under `approval` and `session-health`. Put `health` last on the right to keep the dot at the far edge. An absent status leaves no placeholder. |
| `status:KEY`         | One Pi extension status, by its exact, case-sensitive key. For `ctx.ui.setStatus("build", "3/5")`, put `"status:build"` on either side.                                              |
| `otherStatuses`      | Remaining Pi statuses, in Pi's order. A status explicitly placed on either side never appears twice. Unplaced approval and health statuses also appear here, as ordinary statuses.   |

A `status:` key is 1–128 UTF-16 code units, without whitespace, control or
format characters. A colon within the key is fine. Use the named parts rather
than `status:` aliases for `approval` and `session-health`. To hide a published
status, omit both its placement and `otherStatuses`.

## Fitting and interaction

The right side fits first; the left gets the remaining terminal cells. When the
right has content, one cell separates the sides even if that content is
subsequently dropped for lack of room. A right side with no data reserves no
gap. Later groups on a side have priority under pressure. Within a run of
adjacent statuses and cost figures, Lantern drops items from the left until
the remaining suffix fits. If the last status is too wide and cannot shorten,
that entire run disappears; use a short published label for a status that must
stay visible. A final explicit `health` label has a one-cell fallback. Adjacent
location/model labels can shorten together; numeric controls use compact
alternatives or disappear rather than show partial amounts. Groups use `·`,
related figures use spaces, and the gap between sides is unpainted space.
Widths are not configurable. A status or Context hit covers only its painted
cells.

Lantern's `paintFooter()` returns a styled row and its terminal-cell hits from
**one paint**, fitting status and cost runs and docking the footer row to the
bottom of short regular-mode screens without mutating Pi's cached rows. In fullscreen, a Context hit
toggles Context; a status hit offers its original key and the session ID
through the synchronous `pi-alehouse:lantern:footer-click:v1` event, and a
receiver claims only its own session's clicks. An unclaimed click anywhere in the row,
including the gap, falls back to Cost **only if `cost` is configured**. A
stale press or drag does not activate a replacement target. Pi retains native
text selection and dialog priority.

A plugin only needs `ctx.ui.setStatus(key, text)` to publish a value, such as
an account quota, and its own code may claim `pi-alehouse:lantern:footer-click:v1`; the
recipe defines no new action. Place it with `status:KEY` or `otherStatuses`. The `approval` part places a published status, not an approval setting
or policy. Steward owns task details and supervision, Lantern owns metric
details, and Hearth has no footer dependency. While plugin delegation is open,
Steward publishes this session's choice under `alehouse-delegation` (for
example `lead/team`, `supervisor/team*` or `off`) and claims a click on
it to open the [Delegation panel](interface.md#delegation-panel).
