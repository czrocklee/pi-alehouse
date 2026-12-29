# Inspect retained Runs in Steward

`oak #1` reports a failing test. The parent reuses `oak` for `#2` to fix it,
then releases the Agent. The roster is now empty. Can the user still check
exactly what `oak` reported the first time, without asking the parent to do
anything?

**Runs** answers that question inside Steward's `Alt+A` Agents panel,
as a sibling view to Agent Detail. It is a reader for work Hearth has already recorded, not a plan the model
has to maintain. See the [product philosophy](../philosophy.md) and
[controls](../interface.md#runs).

## Two ways into the same list

Agent Detail remains the default while the roster has an Agent to inspect.
`R` opens Runs on that Agent's displayed task. The shortcut is also in
**. more** and, when space permits, on the bottom edge. With an empty roster,
`Alt+A` opens Runs directly if there are retained Runs. With neither, keep
the existing empty state. Don't prolong an Agent's time on the roster just
to keep a result reachable.

```text
Runs
    Agent     Task                           Cost  Time
  ✓ oak #2    Fix parser                    $0.08   44s
  ✓ elm #1    Review logs                   $0.03   21s
▸ ✓ oak #1    Check parser                  $0.04   32s
───────────────────────────────────────────────────────
✓ completed · worker/d3 model/high · ↻2/80 · $0.04 · 32s
↑↓ choose · Enter open · Esc back                3 of 3
```

This sketch shows a _completed_ Run whose **result reports a failing test**.
The mark describes execution, not acceptance. Order rows by admission, newest
first, never by finish time. On a narrow screen drop cost and time before
shortening the task label. Keep the Agent and task number together.

```text
Run · oak #1 · Check parser
FAIL parser.test.ts: expected 7, got 3.

───────────────────────────────────────────────────────
✓ completed · worker/d3 model/high · ↻2/80 · $0.04 · 32s
✓ #1  ✓ #2          ←→ run · ↑↓ scroll · info · Esc back
```

`Enter` or a fullscreen row click opens the retained text. The bottom tabs
show **only this Agent's tasks**, oldest on the left. Going right from `oak
#1` opens `oak #2`, never `elm #1`. Neither end wraps. `I` switches between
result and Info at the same depth. `Esc` from either returns to the list on
the last task viewed. Another `Esc` returns to Agent Detail if available and
previously open, otherwise it closes the panel.

## What the reader can know

- [Hearth](../contract-hearth.md#allowed-interactions) owns admission and
  retention. `reader.listRuns()` returns detached summaries in one pass;
  `listAgents()` remains the latest Run per Agent. There is no second store,
  parent tool, model message or new event for the UI.
- [Steward](../contract-steward.md#retained-runs) binds the selection to the
  Owner generation and Run ID. A new admission, reuse or release does not
  change the reading target. A new Owner starts without the old selection
  or results. The two views share a panel, not input authority: no Stop,
  messages or retries in Runs.
- Only the selected Run needs `view(run_id)`. Its Info shows its own cost,
  not the Agent's cumulative cost. Show explicit dependencies, not inferred
  relationships. A recorded question is not necessarily answerable now.
- Only the result page needs `getResult(run_id, …)`. Scroll through stable
  pages using `next_cursor`. A page's `truncated` flag alone does not prove
  loss. Distinguish more retained text, a known cut, uncertain retention,
  a live preview, no text and a read failure. Display terminal-safe text,
  not a reconstructed transcript or a generated summary.

## Validation and next decisions

The [SDK scenarios](../../test/steward/sdk/runs.test.mjs) exercise both Pi
renderers with scripted inputs. The [result tests](../../test/steward/unit/runs-results.test.mjs)
cover pagination, retention, queueing and questions. [Input tests](../../test/steward/unit/runs-input.test.mjs)
cover stale clicks, drafts and Stop isolation. The [installed preview gates](../validation-evidence.md)
check the public reader and that the parent can still collect its notices.
These checks are separate from physical terminal trials.

With explicit authorization, try real tasks in a physical terminal. Note why
users go back to a result and where they get stuck. Don't add telemetry.
Keep the [existing retention limits](../limitations.md#retention-history-and-accounting)
and defer filters, a dedicated copy command and a permanent status row.

- If a wait or refusal is confusing, explain it beside the affected task
  or Delegation control. Don't add a separate Runtime panel.
- If users hunt for a particular command or failure, try a jump to it before
  building full transcript search. If users compare routes by cost, first
  establish which usage can be attributed without double counting.
- Before broader distribution, run the [installed setup, upgrade and removal checks](../validation-evidence.md#first-setup-replacement-and-removal)
  with the previous and candidate builds. Record the results separately from
  the Runs trial.
