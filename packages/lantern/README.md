# Alehouse Lantern

Lantern adds a health indicator and three monitoring commands without replacing Pi’s built-in footer by default:

- `/alehouse-stats` shows foreground model and tool timings observed since the session opened. There is no historical timing backfill; missing measurements are not zero.
- `/alehouse-context` shows Pi’s current main-session occupancy and an estimated breakdown. During compaction it keeps the pre-compaction snapshot.
- `/alehouse-cost` shows Pi-accounted cost and tokens by model across **all branches** of the session journal, including recorded child usage, summaries and unattributed tool usage left by third-party extensions or older sessions. This is not an invoice; attached-source observations are not added again. `?` marks an unknown token count, `N+?` a partial count. Only a complete, nonempty prompt gives a cache-hit rate (`CHR`).

Type `/alehouse-` in Pi and look for **Lantern** in the picker description. Use the full command name, but don't hard-code a `:N` suffix in scripts: it can change during the session. Lantern does not register bare aliases or `/alehouse`.

Lantern skips a command if Pi lists a prompt template with its exact unsuffixed name at session start. Even `--help` on a template can send a prompt to the model. Avoid template names like `alehouse-stats:2.md`: if Pi assigns that name to an extension, selecting the template runs the command instead.

In fullscreen, Stats, Context and Cost can stay pinned together in the bottom-right dock. `/alehouse-stats` opens or focuses Stats. If Stats already has the keyboard, `/alehouse-stats` closes it. `/alehouse-context` requests keyboard focus; `/alehouse-cost` pins the Cost panel titled **Usage · estimated cost** (or **Usage** at narrow widths) without taking focus. Click `health` in a [configured Lantern footer](#optional-one-row-footer) to pin Stats without requesting focus, or click again to unpin it. Pi’s built-in footer does not handle these clicks. In regular mode the commands report text instead of painting overlays into scrollback.

Use `✕` to close a panel. `/alehouse-stats close`, `/alehouse-context close` and `/alehouse-cost close` work even when the panel is hidden and do nothing if it is absent. `--help` and invalid arguments show usage without changing the panel.

While a dialog replaces the editor and has the keyboard, footer clicks do nothing. `/alehouse-stats` reports a text summary; `/alehouse-context` and `/alehouse-cost` pin their panels for after the dialog.

Stats also ignores health clicks during a reported Pi prompt or foreground approval. An interruption cancels a held click and any pending focus request, not the pin. `/alehouse-stats close` still works. Typing while Stats waits for room also cancels delayed focus.

Lantern creates no agents and registers no tools. The host supplies Pi AI, the coding agent SDK and TUI. Lantern uses the matching Joinery library for its fullscreen panels and `yaml@2.9.1` for settings. Neither Hearth, Steward nor a routing preset is required.

Lantern starts with the main session only. A compatible in-process producer, such as Steward, can attach a source to that session. Stats then shows source observations alongside the main session. Disconnecting leaves measurements in that session's totals; a new Pi session starts a fresh window. Source timings can overlap and do not measure main-session wall time.

## Optional one-row footer

Run `/alehouse-stats footer` to print a read-only report of saved `ui.footer`, `ui.borderLabels` and usage colors, including validation messages and the path to user `alehouse.yaml`. This inspection never writes or applies settings.

To mount the footer, put this recipe in `alehouse.yaml` in the Pi agent directory (usually `~/.pi/agent`, or `$PI_CODING_AGENT_DIR`) and start a new interactive session:

```yaml
version: 1
ui:
  footer:
    left: [model, context]
    right: [cost, health]
```

Lantern's Linux settings reader verifies opened file descriptors through `/proc/self/fd`.

Choose either side and order for `location`, `model`, `context`, `cost`, `approval`, `health`, an individual `status:KEY` or `otherStatuses`. The last collects only statuses not explicitly placed. Both arrays are required; use at least one part and no duplicates. Missing statuses are omitted. The `approval` part displays a status only if another extension publishes it; it does not configure approval. Lantern does not provide account quota (another extension can publish one as a status), enable delegation or decide permissions.

Set `ui.footer: false` or omit the key to keep your existing footer. `ui.footer` is user-only; it is invalid in a trusted `.pi/alehouse.yaml`. A malformed or unreadable settings document or invalid footer setting warns instead of mounting. The old `alehouse-footer.json` is left untouched and is never a fallback. Pi has one footer slot; if a different extension takes it, Lantern does not take it back. The three commands remain available. See the [full recipe and fitting rules](https://github.com/czrocklee/pi-alehouse/blob/main/docs/joinery-footer.md).

## Panel label placement

Lantern also reads `ui.borderLabels` when an interactive session starts and applies it to every Joinery panel in the process; Steward applies the same value when it opens an Owner. The default is `true` (Inlaid); `false` selects Inset, and an invalid value warns and leaves the current placement. A trusted workspace value can override the user value. Edit the YAML to change it; `/alehouse-stats footer` shows the saved value and its source. Start a new interactive session to apply it: there is no watcher or live reload, and Lantern never writes settings.

## Usage colors

By default, context occupancy reaches warning at 70% and critical at 90%; cache share reaches warning below 95% and critical below 90%. In each group, `colors` lets you choose a Pi theme name, Base16 slot or alias, or quoted hex color for each level (`normal`, `warning`, `critical`). Cost amounts stay neutral. Set [usage colors](https://github.com/czrocklee/pi-alehouse/blob/main/docs/design/settings/README.md#usage-colors) in user `ui.contextUsage` and `ui.cacheHitRate` for the next interactive session, with or without a footer. An invalid or workspace group falls back to its own defaults.

## Announce compaction progress

If your `session_before_compact` handler generates a summary, it may report its
requested model to Lantern. Pi awaits handlers in order, so Lantern's own hook
might not run until your request finishes. The following protocol is optional:
never wait for an observer, and don't change compaction if reporting fails.

For an interactive session, after preflight and immediately before the first
summary dispatch, emit on Pi's in-process event bus:

```js
const channel = "pi-alehouse:lantern:compaction-progress:v1";
const attemptId = crypto.randomUUID();
const attempt = { sessionId: ctx.sessionManager.getSessionId(), signal: event.signal, attemptId };
pi.events.emit(channel, {
  ...attempt,
  kind: "start",
  target: { provider: model.provider, id: model.id, api: model.api, thinkingLevel },
});
```

Use Pi's **original hook signal**, not a derived signal. Generate a fresh opaque
ID even if a previous request used the same model. Use plain data objects and
nonblank strings of at most 1024 UTF-16 code units for the ID and target fields;
`thinkingLevel` is the effective level for this request. Do not send prompts,
results, file lists, credentials, headers or raw errors. The signal stays in memory.

- Keep one ID and clock across retries and both parts of a split turn. Another
  producer's new ID on the same signal takes over; duplicates do not restart it.
- If you hand a dispatched request back to Pi for native compaction, emit
  `pi.events.emit(channel, { ...attempt, kind: "fallback" })` once. Don't send
  a fallback for cancellation or a model rejected before dispatch.
- On success, never carry over a prior attempt marker. Omit the marker after
  a retry so backoff time doesn't distort future estimates.

For an eligible result, put the marker on a new plain `details` object. If
`details` is already a plain data object (ordinary or null prototype),
shallow-copy its fields. For example, if your extension returns file lists:

```js
const marker = "pi-alehouse:lantern:compaction-attempt:v1";
result.details = { ...result.details, [marker]: attemptId };
```

This also works when `details` is absent. If you cannot safely copy `details`
(for example, it is an array, a scalar, `null` or an object with getters),
preserve it unchanged and omit the marker. Progress still works, but Lantern
won't learn from that result.

Pi's terminal hooks end the display. Lantern only learns from a matching saved
checkpoint with positive reported `usage.output`. The marker grants no access
and does not change how Pi accounts for usage.

## Attach a source

Emit `pi-alehouse:lantern:stats-source-attach:v1` (the shared `STATS_SOURCE_ATTACH` constant) on Pi's event bus. Set `sessionId` to the Pi session **receiving** the metrics and `sourceId` to an opaque ID for the stream in that session, not a Steward role. Pass a plain, mutable `{ sessionId, sourceId }` data object so the observer can put a `sink` on it synchronously. Proxy or accessor payloads are not accepted. If no matching observer accepts it, continue without reporting metrics. This handshake grants no execution rights and does not accept earlier event names or field names.

```js
// pi is the extension API; ctx belongs to the session receiving the metrics.
const request = { sessionId: ctx.sessionManager.getSessionId(), sourceId: "indexer" };
pi.events.emit("pi-alehouse:lantern:stats-source-attach:v1", request);
const sink = request.sink;

// Forward the source's observed boundaries, not estimates.
sink?.beginRun();
sink?.startActivity();
sink?.toolStart("scan-1", "scan");
sink?.toolEnd("scan-1", false, 37); // observed execution time in milliseconds
sink?.settleActivity();
sink?.endRun("success");
sink?.dispose(); // disconnect when the source is done reporting
```

Send only metrics and producer-authored, safe diagnostic summaries. A bounded string is not necessarily safe: do not send raw provider errors, headers, prompts or response bodies. Steward labels requests with the configured child model, not a provider-supplied response label, and reports provider failures without forwarding their diagnostic text.

Use local tool call IDs, not raw provider IDs. If overlapping calls cannot be told apart, send the same local ID for their starts and ends. Lantern marks tracking partial and omits those calls, errors and times from tool rows. Once all calls in the group end, the ID can be reused. An empty ID reports an untrackable start.

Attaching the same ID while it is open returns the same sink. Reattaching after disposal opens a new connection and increments the session's total.

This is a local, private preview, not a registry release. Install the prebuilt tarball as described in [the product guide](https://github.com/czrocklee/pi-alehouse/blob/main/docs/products.md#pack-and-install-locally); load the installed directory, not this source directory. Do not load a second Stats extension into the same Pi session.
