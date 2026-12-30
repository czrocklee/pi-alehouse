# Security

**Alehouse is not a sandbox.** All four packages run in Pi's process, under your user
account. They do not isolate files, the network, other programs or other extensions. Do not
delegate work that needs that.

## Before you turn delegation on

- **Agents work in your directory.** They see and change the same files, build outputs and
  Git state as the parent. There are no separate worktrees.
- **Only the tool list restricts a role.** Its name and instructions do not. "Review only"
  does not stop a role that has `bash`, `edit` or `write`. Every child also gets
  `tell_parent` and `ask_parent`, never the parent tools.
- **A guard passed with `-e` does not bind Agents.** Neither does one loaded by an SDK host.
  Children load the extensions Pi loads for every session in the directory, without
  Alehouse's own plugins.
- **Nothing is redacted.** `inherit_context` is off by default. When the parent uses it, up
  to 64 KiB of user and assistant text and summaries is copied word for word, secrets
  included. Tool calls and results, images, reasoning and permissions are not copied.
  Transcripts, session journals and retained results are unredacted too.

Children use Pi's existing models and sign-in. Steward never copies stored API keys or
OAuth tokens, and a child's extensions cannot replace its model route. Pi's `--offline`
only disables network use at startup, not model requests or tools.

`delegation.childSkills` controls whether children discover skills, not whether they can read
the files. Pi's `--no-skills` does not change it, and a child can still get a skill you gave
the parent with `--skill`. Treat a skill's contents as untrusted input.

## Which path enforces what

Alehouse ships no permission backend and has no permission settings. Policy, approval UI
and site assembly belong to the host, outside this repository.

- **In Pi (`@pi-alehouse/steward`):** delegation works without a permission plugin. If you
  rely on one, [check that it covers children](#connect-a-permission-plugin). Hearth
  [refuses a child](hearth.md#allowed-interactions) whose recorded extension file changed, is
  gone or fails to load, so a guard is not dropped silently. Pi cannot list what a session
  loaded, so this does not prove a child runs exactly the parent's set.
- **From host code (`@pi-alehouse/steward/host`):** use this when you must prove that a
  guard binds every child. The host binds each child, installs Hearth's `runGate` last and
  keeps its guards active until the child is disposed. A missing or failed required binding
  blocks the work. See the [host contract](steward.md#explicit-host-integration).

## Connect a permission plugin

Install it where Pi loads it for every session, not with `-e`. **Installing the plugin proves
none of the following,** so check that it:

1. handles the [child session events](../reference/protocols.md#child-sessions)
2. applies the rules you expect inside each child
3. forwards approval requests to the parent's dialog, if you need that

Host code instead adds it in [`prepare`](hearth.md#sdk-child-opener), before `request.runGate`.

Have the plugin [report each approval dialog](../reference/protocols.md#approval-dialogs) too,
so that Alehouse's panels do not open over one.

## Scoped settings and trust

`alehouse.yaml` never holds credentials or permissions.

- **Two files, no search.** Alehouse reads `<Pi agent directory>/alehouse.yaml` and, only
  while Pi trusts the project, `<cwd>/.pi/alehouse.yaml`. Without trust it does not even
  check whether the second one exists.
- **Trust may come without a prompt.** Pi 1.10.0 does not ask because of `.pi/alehouse.yaml`
  alone, even with `defaultProjectTrust: never`. Use `pi --no-approve` to leave workspace
  settings out of a session.
- **Text that reaches a model comes from you.** A workspace can turn delegation on, pick a
  mode or replace a preset, but it cannot define roles, modes, role presets or capacity. A
  file that tries is rejected.
- **Only a confirmed review writes.** That is Steward's [save
  review](steward.md#settings-changes) in fullscreen Pi. It rechecks trust, the file and the
  exact text you reviewed. It is not protection from someone editing the file at the same
  moment.
- **A session file can pick a preset by name.** It cannot define one or turn delegation on.
  Check the preset before you delegate in a session you imported.
- **Any extension can start a [session handoff](../reference/protocols.md#session-handoff).**
  It carries only what you chose in Steward. The caller cannot add choices, Agents or
  permissions.

The [settings reference](../reference/settings/README.md) has the path and symlink rules.

## Leave safely

Pi cannot veto exit or `/reload`. Before you exit, finish or stop the work and release the
Agents. **Never use `/reload` while an Owner is open:** releasing every Agent does not close
it. Host code waits for `shutdown()` to return `{ closed: true }`. An `ask_parent` question
ID or an `agent_read` cursor works only in the Owner that issued it and grants nothing. Host
feedback is not proof that a process stopped. See [leaving a
session](../user/follow-agents.md#leave-a-session).
