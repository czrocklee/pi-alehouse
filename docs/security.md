# Security and authority boundaries

Pi Alehouse packages run under the host Pi process and user account. None of
the four packages (**Hearth**, **Steward**, **Lantern**, **Joinery**)
is an OS sandbox, a network firewall, or protection against opaque programs or
in-process extension code. Do not delegate work that requires those guarantees.

## Steward plugin delegation versus guarded host integration

Steward does not choose whether Pi runs tools directly or enforces a permission
policy, and this repository ships no vendored permission backend or web-access
plugin. `alehouse.yaml` holds no permission policy.

- **Read-only settings inspection (`/alehouse-delegation settings [--json]`):** reads
  fresh `alehouse.yaml` on explicit invocation and reports saved delegation values,
  their source layers, sorted role names and presets. It probes no authority, opens
  no Owner and registers no model tools.
- **[Pi delegation](contract-steward.md#plugin-installation-target) (`@pi-alehouse/steward`):**
  reads one startup `alehouse.yaml` snapshot per Owner. Each child loads the
  extensions Pi loads for every session in that directory (settings packages
  and entries and the extension directories, under the parent's project trust),
  without Alehouse's own plugins. Hearth announces the child on the parent's
  event bus before binding it. The [permission plugin](third-party-integrations.md#connecting-a-permission-plugin)
  must support child sessions and any required approval forwarding; the
  announcement does not verify either. **An extension passed with `-e` or by an SDK host loads only
  in the parent, so a guard loaded that way does not bind children.** A role
  picks from the parent's active tools; a child gets Pi's own tool only where
  the parent has it, never in place of an extension's. Every child also has
  `tell_parent` and `ask_parent`. Model calls use the current parent's
  canonical provider transport through its public model registry without
  copying credentials, and a child's extensions cannot replace that route.
  Hearth finds the child's extension files once, when delegation opens, and
  refuses a child whose recorded file changed, is gone or fails to load, so a
  guard that registers no tool is not dropped silently. Pi lists no session's
  loaded files, so this is not proof that a child runs exactly the parent's
  set; a deployment that must prove a guard binds every child uses the
  explicit host integration.
- **[Explicit host integration](contract-steward.md#explicit-host-integration) (`@pi-alehouse/steward/host`):**
  trusted host code calls `openStewardSession` (with `sdk` /
  `createPiChildOpener` or a custom `openChild`) to bind each actual child
  `AgentSession`, install Steward's `runGate` last, keep the host's required
  permission and resource guards active on that child through drain and
  disposal, and own parent tool registration and `shutdown()`. If a host
  selects guards or parent/child `lifecycle` checks (`beforeBind`,
  `assertBound`, `assertReleased`), a missing or failed binding blocks child
  work rather than falling back to unguarded execution.
- **Site permission assembly:** site-specific permission backends, hard-deny
  policies, web-tool wrappers, account routing and Nix/Home Manager
  configurations live outside this repository.

## Process, role and working-directory boundaries

- **Shared working directory:** children inherit the parent's admitted `cwd`
  and `isProjectTrusted()` decision. Parent and children share the same
  working tree, build outputs and Git state; Alehouse creates no worktrees and
  provides no filesystem isolation. Review-only prompt instructions do not make
  a role with editing or shell tools read-only.
- **Explicit role tool lists:** each role in user `delegation.roles`
  declares literal inline `instructions` and an exact `tools` list (which may
  be empty; every child also has `tell_parent` and `ask_parent`).
  Neither the role ID nor its instructions is a permission policy. Children
  never receive parent tools or nested delegation.
- **Skill discovery (`childSkills`):** controls whether a child resource loader
  exposes discovered skills when the child session is created, not permission
  to read files on disk. Treat skill contents as untrusted input, not
  authority.
- **Host credentials and model catalogue:** children use the host's existing
  `ModelRuntime` and authentication; Steward never copies Pi's stored API keys
  or OAuth tokens (its auth storage) into child settings, context snapshots or
  journals. Opening Pi's native model selector or issuing a model request can
  contact providers and refresh host auth state. Pi's `--offline` disables
  startup network operations, not network access by model requests or tools.
- **Bounded context and journals:** opt-in `inherit_context` (off by default)
  copies at most 64 KiB of user and assistant message text and compaction and
  branch summaries verbatim, without redaction: a secret typed, pasted or
  echoed in that text reaches the child. It never copies tool calls or
  results, images, reasoning, Pi's auth storage or permissions. SDK session journals, transcripts and cached
  results are unredacted; keep them private.

## Scoped settings and trust

Settings files configure behavior and presentation, never credentials or
permission grants.

- **Admitted `alehouse.yaml` paths (`src/shared/settings-files.mjs`):**
  consumers read `<Pi agent directory>/alehouse.yaml` and, **only when
  `ctx.isProjectTrusted()` is `true`**, `<cwd>/.pi/alehouse.yaml`. There is no
  parent-directory or Git-root search. Withheld trust means the workspace file
  is never probed or read. On Linux the reader verifies opened descriptors and
  metadata via `/proc/self/fd` (1 MiB cap per regular file). The user file may
  be a symlink to a regular file; a trusted workspace `cwd`, `.pi` directory
  and `alehouse.yaml` must be symlink-free and distinct from the user inode.
- **User-only YAML sections:** `ui.footer`, `ui.contextUsage`,
  `ui.cacheHitRate`, `delegation.capacity`,
  `delegation.roles`, `delegation.modes` and `delegation.models.rolePresets`
  are rejected on presence in a trusted workspace file
  (even `{}` or `false`). Role instructions and mode guidelines reach a model
  prompt, so only the user file (or Steward's packaged `defaults.yaml`)
  supplies them; a workspace can only pick a defined mode.
  In Pi 1.10.0, `.pi/alehouse.yaml` alone does not trigger a project-trust
  prompt; pass `pi --no-approve` to withhold workspace settings for a session.
- **Settings inspection and writes:** `/alehouse-delegation settings` and
  Lantern's `/alehouse-stats footer` only inspect YAML; live session choices and the
  explicit host entry never write it. Users can edit `alehouse.yaml` directly.
  Only the Steward plugin's [fullscreen save review](contract-steward.md#settings-changes)
  can write its limited routing fields (never `delegation.enabled`). Current
  Pi trust gates workspace access; it grants no delegation authority and is
  not consent to save. The user must explicitly confirm the complete review
  after Pi has composed it on screen with **Save** selected. Interruption,
  clipping, and loss of visibility or focus invalidate it.
- **Save destination:** confirmation rechecks current trust, the reviewed
  destination's identity (or absence) and the exact reviewed settings bytes.
  The final user symlink can be read but neither destination can be written
  through a final symlink. The writer refuses hard-linked and read-only
  destinations. The checks do not defend against hostile concurrent edits
  or provide an OS sandbox.
- **Session preset:** the [Pi custom entry](contract-steward.md#session-preset)
  can select only an existing preset by name in the current settings. The
  session ID distinguishes copies, not trusted authors. Treat imported session
  files as untrusted and check the selected preset before delegating. No
  recorded slot, model, mode or On/Off value is applied.
- **Session handoff:** any extension in the Pi process can call
  `pi-alehouse:steward:session-handoff:v1` to start a new session that keeps
  the current session's unsaved delegation choices. It carries only what the
  user chose in Steward, read from Steward's own state; a caller cannot pass
  choices, models or roles. The in-memory handoff reaches only the session
  Pi creates for that call. It checks the choices against its own settings
  and records only its own preset override. No Agent, work or permission carries.

## Communication and operational recovery

An `ask_parent` `question_id` or `agent_read` `cursor` addresses retained
in-memory Owner state for that Owner and generation; neither is a transferable
credential.

[Host runtime feedback](runtime-feedback.md) surfaces optional host summaries;
it is not an access-control boundary or proof that child processes stopped. Because Pi's `session_shutdown` hook cannot veto
exit or `/reload`, release Agents and confirm `shutdown()` (`{ closed: true }`
in host integrations) before replacing a session or exiting; never `/reload` with live child work. In Pi,
switching or forking a session with running delegated work asks first and is
cancelled if you decline, cannot be asked, or the work does not stop in time.
If work stops but closing a child session is still unconfirmed, Hearth cancels
without a second prompt. Retry the same session action to decide whether to
leave anyway. With no unfinished work but unconfirmed cleanup, Hearth asks
whether to leave and cancels if you decline or cannot be asked.
