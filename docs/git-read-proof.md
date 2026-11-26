# Git commands in cooperative workers

Use ordinary Git in the parent or a `worker` (internal `editor`). A review-only
task is not a read-only Git environment. Scouts have no model-facing Bash;
see [scout web access](security.md#researcher-web-access) for separate web helper
effects.

## Original command and normal permission

Repository queries and mutations use normal Bash approval. The neutral seed
asks for `git status --short`, `git log -1` and `git diff --stat` in both the
parent and worker. Only bounded literal Git version queries can qualify for
the automatic fixed-query lane; repository queries do not. There is no blanket
Git allow, worker-only blanket mutation deny, or second authorization matrix.
The Git command, environment, executable selection and leading `cd` are not
rewritten, except for the exact commit-message editor choice below. Hardening a
non-Git command does not rewrite a `cd` shared with Git.

Selected denies and specific asks in the raw global, project, agent and
project-agent Bash scopes remain relevant before session composition. A
selected deny survives session grants and yolo. Directional path checks,
external-directory approval and [safety floors](security.md#model-tool-policy)
still apply. Invalid configuration can leave a fail-closed ask which yolo
cannot satisfy.

**Review broad allows before using them.** An applicable allow does not reach
Jev or its checkpoints. Yolo also skips Jev on ordinary asks, including Git
writes. For eligible asks, Jev defers assignment-bearing or high-impact Git
requests to a human; a checkpoint is not a deny. The separate deny-only guard
can block selected execution-environment prefixes explicitly requested by the
model. It is not a check of the operator's inherited environment.

### Continue a rebase without editing its message

When authorized to continue an **already in-progress** rebase and keep the
existing commit message, use this exact standalone Bash command:

```sh
GIT_EDITOR=true git rebase --continue
```

The Bash tool guidance tells the parent and workers this spelling when Bash is
visible. Alehouse also accepts the complete literal
`GIT_EDITOR=/bin/true git rebase --continue`. The exception requires the matched
static guard as well as the authority. It substitutes only the editor value,
using the first trusted Linux entry point among `/bin/true`, `/usr/bin/true`,
and `/run/current-system/sw/bin/true` (NixOS). It checks
root ownership, link targets, non-replaceable directories and executable
metadata before and after permission checks. The root-owned, sticky Nix store
may be group-writable; each traversed entry must still be root-owned. This
trusts the OS-provided program; it never looks up the editor on `PATH`, runs
it as a probe, or falls back to a builtin. If no candidate can be verified,
report that the exception is unavailable rather than trying another spelling.

This is still a Git write. The permission check keeps the original and actual
spelling, preserves denies, and shows the actual command when asking. A Bash
allow or session grant does not cover this request. An ordinary ask is
one-time and eligible Jev review defers to a human; explicit yolo still
answers ordinary asks, never a deny. Before prompting, after an affirmative
answer, and at the final guard, the authority checks the current policy for
explicit denies of the original, actual and bare Git spellings. A static hard
deny of the actual spelling also blocks before any prompt. Policy checks cover
the applicable global, project, agent and project-agent scopes; a serving
parent also checks its own applicable scopes before and after a forwarded
Bash ask and again at the worker's final guard. These checks use the ordinary
agent frontmatter extractor
but reject ambiguous boundaries, including `---` followed immediately by
`---` when no later closing marker can be verified. Unreadable, invalid,
changing, non-regular or oversized policy files (over 1 MiB per file) block
these checks. If detected before approval, no prompt is shown. These bounded
reads apply to this exception, not general config loads (including session
startup) or a later pathname replacement before an ordinary loader runs.

A human or yolo approval is provisional until the final guard. If a check
vetoes it, Alehouse records one terminal policy block on the original Bash
request, not an approval followed by a second verdict or a gate error. For a
forwarded ask from an in-process worker, the parent's answer hands off
permission to the worker; both report the final outcome under the original
request ID. No second prompt is needed. These checks are not an atomic lock
across policy files, the prompt and execution.

Leading/trailing text (even whitespace), wrappers, redirections, extra
assignments or arguments, compound commands, other editor
values including `:`, and starting an interactive or autosquash rebase do not
qualify. Git still controls message cleanup, hooks and the remaining rebase
steps; keeping the message does not constrain the rest of Git's behavior.

#### Target an explicit worktree

To continue an authorized rebase in a different worktree, use the same Bash
call with one literal absolute `-C` operand:

```sh
GIT_EDITOR=true git -C '/absolute/linked worktree' rebase --continue
```

Use an existing worktree root with a direct `.git` directory or regular
`.git` file. Use a safe bare path or quote it as shown; double quotes are also
accepted without expansions or backslashes. Omit any trailing slash, empty
component, `.` or `..` component, extra flag or command. The editor is the
only substitution; `-C` and its operand stay intact and the session cwd does
not change. Ordinary Bash approval and denies still apply, as do read and
write checks on the target, including external-directory policy when applicable.
A new deny found while rechecking an answer stops the call without further
path or Bash prompts.

This is ordinary host Bash, not an isolated Git runner. Trust the shell and
its setup (including Pi's configured command prefix), inherited environment,
`PATH`, Git configuration and hooks. Alehouse does not attest those inputs or
bind the repository against concurrent changes. Stop and report a refusal.

## Limited literal inventory, not historical provenance

The classifier recognizes bounded literal file operands, historical `rev:path`
spellings and explicit output files. It can use safely observed conventional
repository-root aliases; an unknown root stays unknown. These facts add
restrictions, not grants. Actual redirects, output writes and sibling commands
are checked independently. Arguments recovered after a redirect can add an ask
or deny, never an allow based on an incomplete command. A dynamic `cd` leaves
an unknown base for ordinary external-directory checks.

Classification does not run Git, walk objects or attribute content to historical
files. Path denies are useful for identifiable files, but do not track arbitrary
history, bare objects, patch output or batch input. They do not govern all
internal Git IO or helper behavior. **Do not delegate a repository that needs
file-by-file separation of historical content.**

## Index locks and limits

Parent and children share the working directory. Coordinate edits, staging and
other repository writes; Alehouse does not create or manage worktrees. Separate
worktrees can reduce same-index contention, but share objects, most refs and
configuration.

Native Git can refresh index caches and take locks, even during queries. There
is no zero-write promise, automatic retry or safe lock deletion. An operator
can choose `GIT_OPTIONAL_LOCKS=0` at launch; Alehouse does not inject it. It does
not disable required writer locks or all IO. If a lock is present, inspect and
coordinate with the potential writer rather than deleting it to make work proceed.

The optional [execution-start source observation](task-dispatch.md#execution-start-observations)
for declared checks uses trusted absolute Git in a separate bounded process.
It is advisory metadata, not command classification, execution proof or an
atomic repository snapshot.
