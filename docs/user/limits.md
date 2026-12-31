# Limits

These are private previews for Linux and Pi 1.10.0, with Node `^22.19.0 || >=24`.
Public release is **PENDING**. Passing repository checks doesn't change that: see
[which check proves what](../development/validation.md).

What most often changes a plan:

- **Results don't survive a restart.** Agents, tasks and results live in memory until
  the session's Owner (its delegation runtime) closes.
- **Never use `/reload` with an open Owner,** even while delegation is Off or every
  Agent is released.
- **Agents share your files.** Nothing locks them. An Agent saying its checks passed
  isn't proof that they did.
- **Cost is what Pi recorded,** not a bill.

For files, settings, credentials and guards, read [security](../system/security.md).

## Lifecycle and stop

| If you need to…             | Do this                                                                                  | Don't assume                                        |
| --------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Stop waiting for a task     | Press `Esc` or let the wait time out.                                                    | The task stopped, or a message was used up.         |
| Stop the work               | Use [Stop](follow-agents.md#stop-a-task) or `agent_stop`, then check that it settled.    | It exited at once, rolled back or did nothing more. |
| Free an Agent's place       | Use `agent_kill`, then check for `released`.                                             | Finishing a task or asking for a kill freed it.     |
| Leave or switch the session | Release the Agents. Host code also waits for `shutdown()` to confirm `{ closed: true }`. | Being idle, Off or without Agents closed the Owner. |

- **There's no time limit.** A soft turn budget can't end one long tool call or cap the
  cost. If Pi doesn't confirm an abort within 30 seconds, the outcome stays uncertain.
- **A message can miss its task.** The task may finish first. Input cut off by a
  stop may already have been accepted, so don't resend blindly.
- **Uncertain cleanup keeps its place.** Alehouse won't force a release, and the Owner
  can't confirm that it closed. Waiting for a drain has no time limit.
- **One process per session.** Opening the same session in two Pi processes isn't
  supported.
- **Capacity isn't an account limit.** It counts running tasks per provider ID, per
  session. Two provider IDs on one account don't share it.

## Children and extensions

Each Agent runs its own copy of your installed extensions inside the parent's Pi process, so
their timers and file writes happen once per Agent too. Module state is shared. Agents have
no UI, so an extension's UI calls do nothing in them.

Extensions passed with `-e` and MCP tools stay with the parent. If an extension file can't
be read when delegation opens, or changes afterwards, new Agents are refused rather than
started without it. An Agent's extensions can't change its model.

## Retention, history and accounting

- **A session keeps up to 512 tasks** and 64 Mi UTF-16 units of result text. Nothing is
  evicted; when it's full, start a new session.
- **Some usage never shows up.** Pi doesn't expose every failed, stopped or retried request,
  or the model behind its own compaction. A recorded price may be a catalogue estimate. If
  Pi can't confirm that a charge was stored, the cost is marked incomplete. Usage still
  undelivered when the session closes is lost.

## UI scope

- **Another extension's editor or fullscreen layout can confuse panels.** They may step aside
  as if for a dialog, or the first key after a resize can go to the wrong view. Wait until you
  see the panel you want, then type.
- **Close another extension's editor before you open or click a panel.** Alehouse can mistake it
  for Pi's own editor, and then the panel takes your next key. In Delegation, `O` switches
  delegation on or off.
- **Inline images block a save review.** Scroll Kitty or iTerm2 images out of view, then
  press `G` or `W` again. The terminal must also report focus changes to Pi.

## Interrupted saves

A save that was interrupted can leave a file beside `alehouse.yaml`:

- **`alehouse.yaml.lock`** blocks the next save.
- **`alehouse.yaml.saving`** blocks reading **both** settings files, even if
  `alehouse.yaml` itself is missing.

Before you delete either one, make sure no save is running, then look at the YAML and the
marker. The marker may hold only part of a backup, or nothing.

Without a marker, "could not obtain a stable snapshot" means the files kept changing while
Alehouse read them. Try again.
