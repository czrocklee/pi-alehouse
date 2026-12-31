# Alehouse Hearth

Hearth is a Pi subagent runtime. It owns the lifecycle of one parent session's
Agents and Runs: admission, scheduling, cooperative stop, bounded results and
cleanup. This is a **private local preview** for trusted Node.js ESM hosts, not
a Pi extension, service or published package. Importing it doesn't start an
Owner, register anything with Pi or read user settings. It has no package
dependencies.

It has two entries; internal files aren't package entry points.

- **`@pi-alehouse/hearth`** (the root) runs subagents in Pi. It opens Pi child
  sessions for an Owner, builds the parent tools and the
  `tell_parent` and `ask_parent` communication tools, and binds them to a Pi session. It
  needs the host's Pi 1.10.0 (`@earendil-works/pi-ai`,
  `@earendil-works/pi-coding-agent`) and `typebox` 1.3.27, declared as optional peers.
- **`@pi-alehouse/hearth/core`** is the SDK-free Owner itself, for a host with
  its own executor. It needs none of those peers.

[Steward](https://github.com/czrocklee/pi-alehouse/blob/main/packages/steward/README.md)
is one caller: it reads saved roles and presets and gives Hearth a router. Hearth
itself never reads `alehouse.yaml` or chooses a preset.

## Run subagents in Pi

`bindAgentTools(pi, open)` manages one Owner per Pi session: Hearth calls
`open(ctx)` in Pi's `resources_discover` and registers the returned parent tools.
That is after every `session_start` handler, so an explicit host can open first.
`openPluginSession` opens an Owner with plain children. Each loads the extensions
Pi loads for every session in that directory, except those of the npm packages
listed in `parentOnlyPackages` (list your own plugin, so a child doesn't delegate
again; Steward lists Alehouse's plugins). A guard must support child sessions to
enforce its rules there. Extensions passed with `-e` stay with the parent. Hearth
finds the extension files once, when the Owner opens; a child whose recorded file
changed, is gone or fails to load is refused. A role picks from the parent's
active tools; a child gets each from Pi or from its own copy of the same
extension. Every child, plain or host-bound, also gets `tell_parent` and
`ask_parent`; roles never list them. Credentials stored in Pi aren't
copied.

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { bindAgentTools, openPluginSession } from "@pi-alehouse/hearth";

export default function scouts(pi: ExtensionAPI): void {
  bindAgentTools(pi, (ctx) =>
    openPluginSession(pi, ctx, {
      // This plugin stays with the parent, so a child does not delegate again.
      parentOnlyPackages: ["@example/pi-scouts"],
      roles: {
        scout: {
          description: "Find the files relevant to a question",
          instructions: "Report paths with line numbers. Do not edit anything.",
          tools: ["read"],
        },
      },
    }),
  );
}
```

Each role has a one-line `description`, literal `instructions` and an exact
`tools` list; no tool is implicit. A role that lists a parent tool
(`parentToolNames`, such as `agent_spawn`) or a communication tool
(`communicationToolNames`: `tell_parent` and `ask_parent`, which every child
already has) is rejected with `INVALID_ROLE_DEFINITION`. An empty role map
returns `{ state: "no_roles" }`. Hearth filters configured roles by the router
and the tools available at open. If none remain, the result has
`state: "no_routes"`. Neither result registers tools.
`capacity` and `childSkills` are optional; skills are enabled by default.

Only `openPluginSession` reports `toolIssues`, on `open` or `no_routes` when
role tools blocked at least one role the router accepted. Each `PluginToolIssue`
contains only `role`, `tool` and `reason`, in role map order and then tool list
order. Check every issue for a role:

- `not_registered`: Pi didn't list the tool in the parent session.
- `inactive`: the tool was registered but not active.
- `parent_only`: the tool was active but its source or exposure ruled it out
  for plain children, as with an inline extension.

This is a snapshot, not a live check or permission decision. An offered role
isn't proof that a child can open: for example, a role tool from a package in
`parentOnlyPackages` can't be supplied by that extension in a child.

### Routing and live policy

Router and policy hooks must be **synchronous functions**. Omit an optional
hook to use its default. A Promise is never a valid result, even if already
fulfilled. The result checks below cover what a hook returns, not exceptions
or non-callable hooks.

Without a `router`, new Agents use the parent's current model and thinking
level. A `HearthRouter` can contribute validated `agent_spawn` fields
(`spawnFields`) and filter roles at open with `routable(role)` (default `true`).
Session open rejects with `INVALID_ROUTER` if `routable` returns anything
but a boolean (even `undefined`) or the router lacks a callable `route`.
A Promise from `spawnFields.check` rejects the spawn with `INVALID_ROUTER`
before admission. A Promise from `spawnFields.row` omits the router's extra
fields from `agent_list`, not the Agent itself.

For each new Agent, `route(request)` returns `{ provider, model, thinking }`
for an exact physical model, optionally with `fields`. Throw an
`OrchestrationError` to refuse. A Promise or a result missing any required
string makes `agent_spawn` fail with `INVALID_AGENT_SPEC` before admission.
An admitted Agent keeps its route when reused.

All `policy` (`HearthPolicy`) hooks are optional. `admission()` returns `{
enabled, revision }` (default enabled). Use a closure or a bound function: Hearth
calls it without the policy object as `this`. Increase the nonnegative safe
integer `revision` whenever `enabled` changes. A disabled or unreadable decision,
or a revision change during admission, blocks new work, answers and messages with
`DELEGATION_OFF`. Accepted work continues.

The following hooks control presentation, not admission. **Only `bindAgentTools`
keeps the parent tool group and its guidance up to date.** Registering `session.tools`
yourself gives you the initial guideline but no visibility checks or subscription.

- `offered()` returns a boolean (default `true`). `false` keeps the parent
  tools hidden across Pi registry refreshes without closing the Owner.
- `guideline()` returns a string for `agent_spawn` or `undefined` for no guidance
  (the default). This is work guidance for the parent model, not authority.
  Session open rejects any other result with `INVALID_POLICY`. When the guidance
  changes, the binding re-registers `agent_spawn` with the same parameters so Pi
  updates the parent's system prompt before its next turn.
- `subscribe(listener)` returns an unsubscribe function. Call `listener()`
  after `offered()` or `guideline()` changes.

During initial publication, `bindAgentTools` rechecks the guideline, reads
`offered()` and subscribes if requested. If any of these hooks throws or
returns an invalid result (including a missing unsubscribe function), the
binding warns, disables the group and requests Owner shutdown.

After publication, the binding keeps the Owner open on a failed refresh and
retries on the next notification or `before_agent_start`. An unreadable offer
hides the group. A failed guideline read preserves the previous guidance and
can't activate a hidden group.

### Tool group and session lifecycle

With `bindAgentTools`, the group executes only while all its tools are active.
Disabling some of them withdraws the rest without stopping accepted work; enabling
the whole set restores them. Another extension replacing one of them closes the
Owner. Switching or forking the session with running work asks the user first, and
a declined or unanswerable prompt, or work that hasn't settled within 10 seconds
of the stop, cancels the switch. If work stops but child cleanup is still
unconfirmed, the session stays. Retry the same session action to decide whether to
leave anyway; declining or being unable to answer keeps the session. A confirmed
stop keeps the Owner open until `session_shutdown`. Pi doesn't let
`session_shutdown` veto `/reload` or exit. Release Agents before you exit, and don't
`/reload` while the Owner is open: releasing every Agent doesn't close it.

The binding records settled child usage on the parent as Pi `kind: "subagent"`
entries at each tool result and turn end, and again when closing the Owner.
On `session_compact`, if an Owner-scope `agent_wait` would still present
something, the binding queues one fixed, non-triggering reminder
(`pi-alehouse:hearth:compaction-reminder:v1`) without consuming anything.

### Supervise an open session

An open session also gives a supervision UI what it needs without a second
copy of Run state. `reader` (`HearthReader`) is the Owner's [read-only
projection](#observe-runs-and-results). Use `listAgents()` for a roster,
`listRuns()` for all admitted Runs and `presentationRevision` as a repaint
hint. Reading never consumes communication.
`stopRun(runId)` is a user Stop: a cooperative stop of that Run, not
confirmed exit. `steerRun(runId, message)` admits one bounded user message to
that Run; admission isn't delivery, and a Run that can't take input refuses
it. Neither sends the parent a notification. Later tool replies can show
`stopped_by: "user"` or `user_steered: true`, not the message text.

Use the `onRunAdmitted` session option to refresh the roster from `reader`.
Hearth notifies you after the synchronous admission step, even for queued Runs.
Shutdown suppresses pending notifications. A notification confirms neither
execution nor delivery.

Pass `observeChild` in the session options to watch each actual child. Hearth
calls it with the child's frozen identity (Agent ID, name, role, cwd and the
admitted tools, including `tell_parent` and `ask_parent`) after spec validation
and before the child opens. A returned observer can install a synchronous `extension` (run
with Hearth's Run gate, before the gate's own handlers), and bind a fresh
lookup of live tool renderers (`bindToolRenderers`). `recordInput` labels an
exact SDK message object when Hearth can identify its origin. A queued message
can still be discarded; a label isn't a delivery receipt.

`beginRun(task)` and `endRun(kind)` bracket each Run handed to the child;
`task` counts admissions on that Agent from 1, including tasks that never ran.
`kind` is the settled execution kind, and `error` includes a Run refused before
SDK work. After a successful handoff, Hearth unbinds renderers and calls
`release()` only on confirmed disposal. A failed open also ends observation
with `release()`, even if cleanup is uncertain. No later observer hook follows
this one call. It doesn't certify resource release. The observer never receives
the session, and a throwing observer only loses its view.

### Host-bound children

`openHearthSession(ctx, options, host)` first reserves the parent ID for the
host for the rest of this Pi runtime. `openPluginSession` then refuses with
`HOST_RESERVED` even if the host's open fails or returns no tools. Hearth
rejects a second configured Owner with `OWNER_LOCKED`; `acquireLease` adds an
optional host lease. Set `supportedTools` to the role tools the host can
supply; omitting it advertises support for any role tool.

Choose exactly one child binding. In both cases, include the literal role
instructions in the system prompt, install `request.runGate` last and bind
any required guards on the actual child. `request.tools` already includes
`tell_parent` and `ask_parent`.

- **`{ sdk }`**: supply the parent's `modelRuntime` and a `prepare(request)` that
  returns fresh settings, a preloaded child resource loader and concrete tools not
  supplied by child extensions. Hearth builds the session with
  `createPiChildOpener` and installs `request.communicationTools` itself. See the
  [opener
  contract](https://github.com/czrocklee/pi-alehouse/blob/main/docs/system/hearth.md#sdk-child-opener)
  for isolation, exact tools, rollback and the optional `lifecycle` checks.
- **`{ openChild }`**: install `request.communicationTools` yourself. Resolve
  to `{ session, assertCurrent, dispose }` with an idle, bound Pi `AgentSession`
  and exactly the requested tools. `assertCurrent()` checks the live binding
  and returns synchronous `undefined` or throws. Async `dispose()` confirms
  cleanup with `{ shutdownExited: true, errors: [] }`.

If `prepare` or `openChild` throws before handoff, it owns rollback. Throw
`SessionInitializationError(original, cleanup)` if cleanup can't be confirmed.

If you publish the returned `tools` yourself, register and activate them only
on this parent. The group, usage and session hooks above are installed by
`bindAgentTools`, not by opening the session. Call `shutdown()` even if
registration fails. Check `{ closed: true }` before replacing the session or
tearing down its guards.

## Embed an Owner without Pi

Import `OwnerController`, `OwnerReader`, Run types and host ports from
`@pi-alehouse/hearth/core`. The core has no model-tool API: Hearth's own parent
tools and communication tools are the only model-facing surface.

A host supplies:

- An `OwnerLease` with synchronous, result-free `assertHeld()` and `close()`.
  Hearth takes responsibility for closing that acquired lease, including on
  failed open. It captures `owner_id` and `generation` at open but checks live
  ownership through `assertHeld()`. Don't rebind the lease object to a new
  acquisition; the host supplies the actual exclusivity guarantees.
- A `createSession` factory returning an `AgentSessionPort`. The port runs and
  steers work, reports progress via `RunCallbacks`, and confirms actual exit
  and cleanup. `run` receives the Run identity and its `task` number: the
  1-based admission ordinal on that Agent, even if an earlier task never ran.
  The Agent spec needs only `provider` (the key for execution capacity) and an
  absolute `cwd`. `role` and `context_snapshot` are optional.
  The factory receives a detached copy of the host's submitted spec.
- Optionally, a `HistoryPort` on the session for history boundaries. It is a
  host adapter, not a permission grant or durability guarantee. The journal gets
  detached data: `begin` receives the declared spec without the raw context
  snapshot or extra host fields. For a given Run, Hearth calls `finish` on the
  writer that returned its start reference, even if the session later exposes
  another writer. Return a reference directly or via a `Promise`. Its Run and
  session must match, and `finish` must preserve the start entry ID.

On a plain options object, use closures or bound functions for `admission` and
`describeSpec`: Hearth calls them without an options receiver. Plain-object
`createSession` and `onContextChange` receive a snapshot receiver, not the
original object. On a class-based options instance, these four methods use the
original instance as `this`, including access to private fields.

```ts
import { OwnerController, type OwnerControllerOptions } from "@pi-alehouse/hearth/core";

// Your adapter supplies hostOptions (including the lease and createSession).
const owner = await OwnerController.open(hostOptions satisfies OwnerControllerOptions);
try {
  const run = await owner.submit("request-1", {
    prompt: "Summarize the local fixture",
    description: "Fixture summary",
    spec: { provider: "local", cwd: process.cwd() },
  });
  const wait = await owner.waitForRuns([run.run_id], { mode: "all", timeout_ms: 5000 });
  if (wait !== "ready") throw new Error(`Run observation: ${wait}`);
  const view = owner.reader.view(run.run_id);
  if (view.phase !== "settled" || view.outcome?.status !== "completed") {
    throw new Error(`Run did not complete: ${view.outcome?.reason ?? view.status}`);
  }

  const chunks: string[] = [];
  let cursor: string | undefined;
  do {
    const page = owner.reader.getResult(run.run_id, { cursor });
    chunks.push(page.text);
    cursor = page.next_cursor;
  } while (cursor !== undefined);
  console.log(chunks.join(""));
  if (view.result_ref?.truncated) console.warn("Some output may not have been retained");
} finally {
  const report = await owner.shutdown();
  if (!report.closed) throw new Error("Owner closure was not confirmed");
}
```

### Set Owner capacity

The embedding host can pass `concurrency: 4, concurrency_by_provider: { local: 1
}` when opening an Owner. `local` then has one execution slot; every other
provider has four **each**. Supply a plain record with own, enumerable data
entries: keys match `spec.provider` exactly and limits are positive safe integers.
Hearth copies the entries at open; later changes don't retune a running Owner.
This isn't an account quota or a requests-per-minute limit.
`reader.stats().providers` shows the effective `limit` for each active or queued
provider; `limits.concurrency` is the fallback.

`resident_limit` and `queue_limit` are separate, Owner-wide limits (both default
to 16). Idle Agents still occupy a resident place. Initializing and stopping Runs
hold their provider slot until execution actually exits; queued Runs hold none.
Hearth doesn't read these options from disk. The optional host `clock` needs only
`mono()`, which must return finite monotonic readings at admission and start.
Later timing is diagnostic: if a sample fails, Hearth measures that interval with
the native monotonic clock at both ends. A timer never confirms a stop, exit or
release.

### Observe Runs and results

Give observers **`owner.reader`**, not the controller. This frozen handle exposes
synchronous snapshots, not execution controls.

- `listAgents()` returns the latest Run for each Agent, including released
  Agents by default. Use `{ include_released: false }` for the resident roster.
- `listRuns()` returns a detached `RunSummary[]` in admission order, oldest
  first. It includes queued work, each reuse or answer and Runs of released
  Agents. A new Owner doesn't restore these rows. Use `run_id` with the same
  reader to inspect `view(run_id)` or page through `getResult(run_id)` for one
  selection. The list carries no prompt, transcript or result text.

A summary's `cost` is the observed USD for that Run alone, not the Agent's
running total. An absent cost is unknown, `amount: 0` is an observed zero and
`partial: true` marks an incomplete amount.

In a summary, `question` means the Run recorded a question, even if answered
or abandoned. `answerable` means `pendingQuestion(agent_id)` can currently
return it. While an answer reserves the question, `RunView.has_question` stays
true but `answerable` is false. The summary carries no answer token.

`view(run_id)` reads an exact Run; its `pending_updates` counts that Run's
queued updates, not the model reply's scoped `updates_pending`.
`pendingUpdates(run_id)` returns those updates in FIFO order without consuming
them, even if the Agent has no name. The queue isn't a durable history.
Even without a bound model adapter, `RunCallbacks.update` can queue only 64
pending ordinary updates per Owner and 16 per Agent across Runs. It returns the
accepted child report's number, starting at 1 per Run. Host feedback shares
the FIFO but not that count; it has its own quota (16 per Owner, one per Agent).
Exhausting the ordinary quota rejects new ordinary updates with `UPDATE_QUEUE_FULL`,
without eviction. There is no generic API to consume these entries, so a
read-only integration can't free quota.

`waitForRuns` stays on the controller. It captures the Run IDs and `any`/`all`
mode, consumes no notifications and never stops work on timeout or abort.
`"ready"` means the selected settlement condition was met, not success or,
for `any`, that every Run settled. Invalid IDs or wait options reject the
promise; illegal reentry during a read-only observation throws synchronously
before argument inspection. A view can expose `outcome` early for diagnostics;
use `phase === "settled"` before relying on it as final. `RunView.limit_reached`
appears as `true` when the Run reaches its turn budget. The Run may still be
wrapping up; the flag alone doesn't mean it stopped.

`reader.getResult(run_id)` previews live output without a cursor. For a settled
Run, follow `next_cursor` until absent to read all retained text. `page.truncated`
means text remains beyond this page or the output wasn't fully retained. In a live
preview it can also mean a trailing high surrogate is waiting for the next delta;
that alone isn't retention loss. `page.complete` is true only at the end of a
settled, untruncated result; it isn't a loop condition. `result_ref.truncated`
signals permanent retention loss or uncertainty, not pagination. The default page
limit is 4096 UTF-16 code units, the maximum is 16384, and a page may add one unit
to keep a surrogate pair intact.

By default, `spec` exposes only the execution group, cwd, optional
role and computed context metadata. Raw context and private factory spec fields
aren't published. A host that needs extra public facts can supply a synchronous
`describeSpec` at open. During creation admission it receives a detached
spec copy and returns a plain record of fields safe for **all** readers.
Hearth doesn't interpret those fields as execution instructions or pass them to
history. Resume, replay and reads use the captured projection. Keep specs
and projections plain data, without shared memory.

### Host feedback

A host can add a fact about a Run with `callbacks.hostFeedback?.(message)`. It
takes a nonblank string of up to 8192 UTF-16 units. Blank text throws
`INVALID_HOST_FEEDBACK` and longer text `UPDATE_TOO_LARGE`. Keep raw paths,
secrets, prompts and provider payloads out.

The parent sees it as an update with `source: "host"`, which a child's
`tell_parent` can't set. Once its quota is full or the Run no longer takes input,
Hearth silently drops it. Waiting feedback blocks a send to that Run, as a child's
update does. It never starts a turn, stops work or grants anything. Hearth's Pi
child opener, and so Steward, sends none.

### Input, stop and release

Continue ordinary work on an idle Agent with `submit(id, { resume: agent_id, prompt })`.
For a settled question, read `reader.pendingQuestion(agent_id)` and use its
`question_id` in `answer(id, agent_id, question_id, text)`. Reading neither
reserves the question nor grants permission; a Run ID alone can't answer it.
The answer Run reserves the question and consumes it when its input enters the
executor. If the answer is stopped before input enters and the Agent and
Owner remain healthy, the original question can reopen after settlement. Owner
closure or failure can make a question ineligible without answering it. Submit
and answer share an admission ID namespace: replay the same kind and input, or
use a new ID for new work (including another answer to a reopened question).

Use `steer(run_id, message)` for a specific Run's open input path or `send(id,
agent_id, message)` to join an uncomposed prompt or steer the Run that was
addressed at the call. Once that Run records a question, a fresh `send` returns
`not_delivered` even while the executor is still running. Wait for settlement
before using `answer`; earlier accepted sends aren't retracted. New input needs a
held lease. Acceptance isn't delivery: deferred input can be discarded before the
port queues it. Joined messages count toward `delivered_updates` only when the
executor confirms entry of that Run's prompt; on exit without entry they appear in
`discarded_inputs`. `send` keeps a FIFO of the last 512 distinct request IDs with
recorded dispositions across the Owner, including `not_delivered` and
`updates_pending`. Within this window replay returns the original disposition
without resending or refreshing its position; changed command input conflicts.
After eviction an old ID can act as a new request, possibly on a later Run. This
isn't lifetime deduplication or a delivery guarantee. `@pi-alehouse/hearth/core`
exports `SendOptions`; no options (or `undefined`) returns a `delivery` of type
`Delivery`. With any options object, handle `"updates_pending"` too: a narrower
static type can hide the guard flag.

`stop(run_id)` requests a cooperative stop. A queued Run can settle without
calling the executor; a running one must still exit and finalize. The first
accepted stop reason wins; a settled `needs_input` isn't withdrawn by `stop`.
`release(agent_id)` rejects a busy Agent with `AGENT_BUSY`; look for
`released: true` after idle cleanup. `kill(agent_id)` ends an Agent, requesting
stop if busy and waiting for release within its deadline. Only `state: "released"`
confirms release in that reply; `"exiting"` or `"cleanup_uncertain"` doesn't.
Release or kill to abandon a pending question; there is no operation to discard
just the question and keep the Agent for ordinary follow-up.

### Host adapter responsibilities

Call `callbacks.inputEntered()` for each Run at actual input entry, including
answers and input that enters despite a stop race. Calling `run()`, starting a
turn or producing text isn't that acknowledgement. A success without it
quarantines the Agent and, absent an accepted stop, fails the Run with
`input_not_observed`. Don't acknowledge input skipped by a stop. For
an executor with a synchronous handoff:

```ts
import type { AgentSessionPort } from "@pi-alehouse/hearth/core";

const run: AgentSessionPort["run"] = async (prompt, callbacks) => {
  const job = executor.acceptInput(prompt); // Returns only after input entry, not queueing.
  callbacks.inputEntered();
  return job.exited; // Promise<ExecutionFacts> that settles only after exit.
};
```

**Settling `AgentSessionPort.run()` acknowledges execution exit**, whether it
returns facts or rejects. Keep it pending while the executor can still run,
even if `stop()` returned or an idle wait timed out. `stop()` requests stop;
`callbacks.drain` reports progress. Neither proves exit. Hearth can reuse the
execution slot on exit even while finalization continues. `dispose()` must
return `{ shutdownExited: true, errors: [] }` to confirm session shutdown.

`clearInputs()` must synchronously return an array of discarded message
strings. If even one element is invalid, Hearth adds nothing from that array
to `discarded_inputs` (not even a valid prefix), records a cleanup error and
never reuses that Agent.

Report ordinary execution errors as `kind: "error"` or reject after exit;
neither is an Owner fault by itself. Ordinary session history failures are
local to the affected Agent. The exported error classes have specific scopes:

- `SessionUnavailableError`: the Agent's session is unsafe to reuse. Its
  `reason` is diagnostic; it neither confirms nor prevents clean disposal.
- `SessionInitializationError`: partial initialization could not be cleaned
  up with certainty; the Owner is blocked and uncertain resources stay held.
- `ParentHistoryError` from `HistoryPort.begin` or `finish`: a shared parent
  history write failed, blocking new work Owner-wide. Clean drain can still close it.

A permanent Owner fault also settles unstarted queued Runs as failed with
`outcome.reason: "owner_blocked"` and the Owner error code. It doesn't start
their executors, overwrite accepted stops or release genuinely uncertain
resources. Temporary cleanup or disabled admission isn't such a fault.

`submitPrepared` is for synchronous adapter preparation. A command `signal`
can prevent new admission, not stop an accepted Run; matching replay still
returns the accepted Run. Adapters sharing parent-side writes use
`assertOwnerAvailable()` before the write and `latchParentHistoryFailure(error)`
for a failed shared append, not ordinary errors. `assertEffectAllowed()` and
`validateObservationEntry()` support guarded adapter entry, not ordinary
lifecycle commands. `closeLease`, `boundedOutput` and `reported` are low-level
building blocks; don't close an open Owner's lease yourself.

### Shut down

Settling a Run or releasing all Agents doesn't by itself close the Owner.
`shutdown(timeout_ms)` seals admission and starts one shared stop and drain. Each
call waits up to its own finite duration (0–2,147,483,647 ms). A timeout only ends
that wait: the drain continues and closes the lease once if safe. Check `closed:
true` in the returned report or `reader.stats()` before replacing the Owner. A
lease-close exception rejects callers still waiting and latches cleanup
uncertainty even if every caller has timed out. Later checks report `closed:
false` for that failure, without retrying cleanup or lease release. If closure is
unconfirmed, report and inspect it rather than looping or force-unlocking. Results
and replay are Owner-local, in memory, and never restored from history. Hearth
doesn't sandbox host code or provide model, permission or filesystem policy.
