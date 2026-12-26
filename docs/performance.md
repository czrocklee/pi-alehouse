# Performance and safe cache boundaries

A faster projection must not change the [tool contract](tool-contract.md),
[security boundaries](security.md) or [support limits](limitations.md). Measure
source changes; never edit `dist/` or staged artifacts. Use the
[single validation owner](development.md#task-floor-and-validation-ownership)
for shared `dist/` builds and full gates.

## Streaming and Owner projections

The SDK adapter and Owner use an append/reset output seam. Retain bounded
chunks and materialize text only for readers and final results. A new assistant
attempt resets the candidate, so commentary and failed attempts do not become
part of the final result. Preserve prefix checks at full-output ports, Unicode
boundary handling and observed versus retained lengths. Retention limits are
not heap or RSS limits and do not imply immediate garbage collection.

Cache immutable facts or reuse projections within a known revision. Do not
cache admission, lease health, task ordinals or original-Run validation across
independent reads. Retained Runs still support replay, questions and cursors;
there is no automatic eviction or journal-backed replacement.

## UI caches

Animation can reuse detached display data without reprojecting history. Model,
branch, compaction, theme, width and lifecycle changes invalidate affected
views. Without a reliable whole-journal count or revision, footer usage falls
back to fresh reads; a stable branch leaf does not prove nothing was spent
elsewhere. The fullscreen Cost panel reads usage and rebuilds layout and
styling; only fitting an identical styled row at the same position and width
can be reused. Preserve the terminal-protocol filter and Unicode width
behavior; an ASCII fast path is not valid for all styled text. UI caches never
authorize a Stop or consume a notification.

Lantern refreshes Stats once a second only when Joinery reports a nonempty
Stats frame in the last dock composition. An unrelated overlay can still cover
it. A clock tick alone lets fullscreen Pi reuse the transcript. The health
indicator updates independently, even with Stats hidden or closed. Stats sizes
the body to the longest table, stopping once a table fills the available rows
or reaches the 16-row cap.

The [panel column fixture](../test/repo/sdk/panel-column.test.mjs) opens Cost,
Context and Delegation in all six orders, and those panels plus Stats in all
24 orders. It checks both border styles and freezes the Stats clock and refresh
timer during focus and resize tests. For each stable input it drives one Pi
paint, then allows at most four further render requests, counting deferred
focus work and coalescing requests per pass. An extra paint must reproduce the
screen without requesting another. This is a fixture bound, not a timing target
or a guarantee for arbitrary extensions.

## Reproducible offline benchmark

For the fullscreen Cost panel benchmark, install locked
development dependencies (`npm ci --ignore-scripts`) in the checkout (and in
any comparison checkout if supplied):

```sh
node scripts/bench-cost-panel.mjs --check  # compare frames without timing
node scripts/bench-cost-panel.mjs
node scripts/bench-cost-panel.mjs /path/to/other/checkout
node scripts/bench-cost-panel.mjs --compare /path/to/baseline
```

The synthetic compositor measures stable and changing usage in wide and tight
viewports. It does not exercise the footer. Before timing, it compares complete
styled rows with a fresh painter using the same layout code. It checks that
the same bill paints identically twice in a row. For changing usage it also
restarts the sequence at the first bill without resetting the painter. This
can catch stale rows, not a wrong figure both painters produce. Preferred
width uses the full viewport; only the painted table loses the rows reserved
by the dock.
Each workload's `frameSha256` covers one full frame per variant in order.
Frame comparisons and hashing are not timed.

Use `--compare` for a change that should preserve output. By default it tests
the checkout containing the script against the baseline. Pass a second path
to test a different candidate. The script requires matching Pi TUI versions
and frame hashes for each workload. After 1,500 warmup frames per checkout,
it times 13 pairs of 600-frame batches, alternating which checkout goes first.

`ms` is wall time per batch and `cpuMs` is main-thread CPU time per batch,
both in milliseconds. `medianCpuSavingsPercent`
is the median of `100 × (1 − candidate / baseline)` across CPU sample pairs,
not the change between two medians. Use `--check --compare` to check frames
alone. For intentional output changes, run each checkout separately and
explain the differences; single-checkout timings use seven 2,000-frame batches.

Save JSON output outside the checkout, recording revisions, commands, Node and
SDK/TUI versions, CPU, workload sizes and cache conditions. Prefer regression
tests for data identity, invalidation and bounded retention (such as
`test/hearth/unit/core-performance.test.mjs` and
`test/steward/unit/ui-performance.test.mjs`) to wall-time thresholds. Synthetic
benchmarks use no saved sessions, credentials, host CLI or network, and do not
establish end-to-end latency, live model quality or human UI acceptance.
