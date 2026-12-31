# Events, records and shared symbols

The sections below describe protocols other extensions can use. The
[index](#compatibility-index) at the end lists every name Alehouse defines on a shared channel,
internal ones included. Names may change before the first release and are frozen from then on.

## Child sessions

Hearth announces each child on the parent's event bus. Plugin delegation always does; host
code opts in with [`parentEvents`](../system/hearth.md#sdk-child-opener).

| Event                                         | Payload                          | Sent                       |
| --------------------------------------------- | -------------------------------- | -------------------------- |
| `pi-alehouse:hearth:child-session-created:v1` | `{ parentSessionId, sessionId }` | Before the child starts.   |
| `pi-alehouse:hearth:child-bound:v1`           | `{ parentSessionId, sessionId }` | After Pi has bound it.     |
| `pi-alehouse:hearth:child-disposed:v1`        | `{ sessionId }`                  | After the SDK disposes it. |

Each is repeated with the same payload under pi-subagents' name
(`subagents:child:session-created`, `bound` or `disposed`), for permission plugins that link
children that way. New listeners use Hearth's names. Hearth doesn't wait for listeners, and
an event isn't proof that a guard is bound.

## Approval dialogs

Panels already step aside for a dialog in the editor's place. **Report each approval dialog
as well,** on the session that shows it, even if a child asked. The report keeps Agents,
Delegation and Stats from opening while the dialog is pending, cancels an armed Stop or save
review, and counts toward Stats' approval wait. Send `open` just before you show the dialog:

```ts
const span = { sessionId: ctx.sessionManager.getSessionId(), requestId: crypto.randomUUID() };
pi.events.emit("pi-alehouse:shared:approval-ui:v1", { ...span, phase: "open" });
try {
  return await showDialog();
} finally {
  pi.events.emit("pi-alehouse:shared:approval-ui:v1", { ...span, phase: "close" });
}
```

Use a new opaque ID each time, up to 256 UTF-16 units, and never send a path, prompt or
verdict. `close` doesn't mean approved. This only affects display: a missing `close`, or
more than 128 open at once, keeps some panels shut for the rest of the session but never
blocks work or changes a permission.

## Run badges

An extension running in a plain child can report an icon for the executing Run, with a
meaning the extension defines. Steward shows it in [Agent
Detail](../user/follow-agents.md#agent-detail-and-transcript).

Emit `pi-alehouse:steward:run-badge:v1` on **the child's** `pi.events` with a
fresh, extensible plain object. Give it own data properties `sessionId` (the
child's `ctx.sessionManager.getSessionId()`) and `key` (matching
`^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$`). Omit `setIcon`. Steward adds
`setIcon(icon: string | null): void` synchronously. See the
[producer example](../../packages/steward/README.md#report-a-run-badge).

- No setter is normal. Steward ignores a different session ID, a proxy,
  an accessor in place of either field, an existing `setIcon` or any other
  invalid request. There is no observer on the parent bus, between Runs,
  in the explicit host entry or when the parent has no UI context. The child
  itself doesn't need a UI.
- The setter addresses one key in one Run. Up to four keys can hold icons,
  in order of first successful write. Replacing a value keeps its place.
  `null` removes it and frees the place. An invalid value or a fifth key's
  write changes nothing; it isn't queued.
- An icon occupies 1–4 cells by Pi's `visibleWidth` and at most 32 UTF-16
  code units. It can't start with a combining mark or contain Unicode
  controls, format characters, unpaired surrogates, separators or the blank
  Braille character (`U+2800`). This rules out ANSI, bidi controls, spaces and
  emoji sequences with a zero-width joiner. The icon must not join with the space
  on either side: `👍🏽` is valid, a lone skin tone modifier isn't.
  Right-to-left letters are allowed, but some terminals then move nearby figures.
- A response ending or retrying doesn't end the Run. At execution exit,
  Steward keeps the final icons while that Run is shown and ignores later
  writes. Shutdown and release also retire the setter. Reusing an Agent doesn't
  carry icons to the next task, even while it is queued.

## Session handoff

Steward installs one object per Pi process at
`globalThis[Symbol.for("pi-alehouse:steward:session-handoff:v1")]`. Its only
member, `newSession(ctx, options)`, is public: a command in another extension,
such as a user's own `/clear`, calls it in place of `ctx.newSession(options)`
and calls `ctx.newSession(options)` itself when the key is absent (Steward not
loaded):

```ts
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

const key = Symbol.for("pi-alehouse:steward:session-handoff:v1");
type Options = Parameters<ExtensionCommandContext["newSession"]>[0];
type Handoff = {
  newSession(ctx: ExtensionCommandContext, options?: Options): Promise<{ cancelled: boolean }>;
};

export function clearSession(ctx: ExtensionCommandContext, options?: Options) {
  const handoff = (globalThis as { [key]?: Handoff })[key];
  return handoff ? handoff.newSession(ctx, options) : ctx.newSession(options);
}
```

- **What it carries:** what the calling session changed from its settings:
  delegation On or Off, the mode, the default preset and each changed slot.
  Values the session didn't change aren't carried, so the new session takes
  them from the files as they are now.
- **How:** the choices travel in memory, never through YAML. A cancelled switch
  keeps nothing. Without an open Owner, or with nothing changed, the call is
  plain `ctx.newSession(options)`.
- **In the new session:** the Owner reads its own YAML snapshot and determines which roles
  it can offer before applying the carried choices. Steward drops a default preset override
  if no offered role follows the default. It also drops any mode, preset or slot the
  settings no longer define. A notice names the dropped choices. A carried value that the
  settings now give anyway no longer counts as a change. The new session records its own
  [preset override](../system/steward.md#session-preset) if any. If delegation doesn't open
  there, a notice says the choices were not kept. Agents and their work don't carry.
- **Callers** pass only `ctx` and Pi's own `newSession` options, so they can't
  add choices or route models. `/new`, resume, fork and clone don't use the
  handoff.

## Compatibility index

- **One namespace:** every name Alehouse defines on a shared channel (events on Pi's bus,
  session message and record types, and `Symbol.for` keys) is
  `pi-alehouse:<owner>:<name>:v<N>`. The owner is the package that defines the shape or
  `shared` for a neutral protocol in `src/shared`. A shape change takes a new version. Two
  values are not new names: `kind: "subagent"` is Pi's documented `appendUsage` example for
  child usage, and usage records may carry the existing session-file `alehousePartial`
  annotation from `src/shared/usage-attribution`. The one exception is the
  `subagents:child:*` alias of each [child event](#child-sessions).
- **Child usage:** for `kind: "subagent"` records with a `compaction/` prefix
  or the key `unknown/tools`, Hearth sets `pi-alehouse:shared:usage-source:v1`
  on `usage` to `model`, `compaction` or `tools`. Without a marker, readers
  count `compaction/…` as summaries and `unknown/tools` as tool usage. If your
  extension records usage it couldn't fully measure, list the missing parts in
  `usage.alehousePartial`: `input`, `output`, `cache_read`, `cache_write` or
  `cost`. An unmarked zero is shown as a measured zero.
- **Session entries:** `pi-alehouse:steward:session-preset:v1` is Steward's
  [default preset override](../system/steward.md#session-preset) for one Pi
  session: `{ sessionId, preset }`, with `null` for a reset. It is a custom
  entry, not a model message.
- **[Run badges](#run-badges):** `pi-alehouse:steward:run-badge:v1`, on the
  child's Pi event bus.
- **Compaction progress:** [summary
  extensions](../../packages/lantern/README.md#announce-compaction-progress) can emit
  `pi-alehouse:lantern:compaction-progress:v1` on Pi's bus and put
  `pi-alehouse:lantern:compaction-attempt:v1` in checkpoint `details` for timing
  attribution.
- **Parent messages:** `pi-alehouse:steward:user-stop:v1` and
  `pi-alehouse:hearth:compaction-reminder:v1`.
- **Events:** the [child events](#child-sessions)
  `pi-alehouse:hearth:child-session-created:v1`, `pi-alehouse:hearth:child-bound:v1` and
  `pi-alehouse:hearth:child-disposed:v1`; Lantern's source handshake
  `pi-alehouse:lantern:stats-source-attach:v1`; [approval dialog](#approval-dialogs)
  reports `pi-alehouse:shared:approval-ui:v1`; and the footer click
  `pi-alehouse:lantern:footer-click:v1`.
- **Shared symbols** (`Symbol.for`, one process). Only the [session handoff](#session-handoff)
  is for other extensions. The rest are internal: separately bundled copies of a package share
  state through them.
  - Hearth: `pi-alehouse:hearth:open-parents:v1`,
    `pi-alehouse:hearth:host-reserved-parents:v1` and
    `pi-alehouse:hearth:parent-release-waiters:v1`.
  - Joinery: `pi-alehouse:joinery:dock:v1`,
    `pi-alehouse:joinery:reveal-entry:v1`, `pi-alehouse:joinery:dock-host:v1`,
    `pi-alehouse:joinery:dock-focus:v1`,
    `pi-alehouse:joinery:centered-dismiss:v1`,
    `pi-alehouse:joinery:panel-appearance:v1`,
    `pi-alehouse:joinery:panel-close-hover:v1`,
    `pi-alehouse:joinery:panel-text-selection:v1` and
    `pi-alehouse:joinery:panel-text-selection-anchor:v1`.
  - Lantern: `pi-alehouse:lantern:bottom-footer:v1`,
    `pi-alehouse:lantern:compaction-history:v1` and
    `pi-alehouse:lantern:compaction-evidence:v1`.
  - Steward: `pi-alehouse:steward:session-handoff:v1` and
    `pi-alehouse:steward:session-choices:v1`.
