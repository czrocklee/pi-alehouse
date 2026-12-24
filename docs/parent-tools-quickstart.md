# Parent tools quickstart

Start a Steward session with a [routed role](routing.md#agent-roles) and
delegation **on**. Choosing a preset does not turn delegation on. Replace
`local-task` with an ID offered by `agent_spawn` for each task. Use a role
with read tools for review, editing tools for implementation (including
alpha's continuation in example 2) and a shell for the unit check. Every
child can `ask_parent`. In plugin delegation a role can list the parent's
active tools: Pi's own (such as `read`,
`bash` or `edit`) and those from extensions a child also loads, but not MCP
tools; see [role tools](contract-steward.md#plugin-installation-target). Review-only instructions are not
access controls. See the [tool contract](tool-contract.md) for exact fields
and [security](security.md) for boundaries. Agents share your cwd; coordinate
edits and Git writes.

Each JSON array is a separate walkthrough, not a batch API. Use fresh Agent
names if you try several in one session: even released names stay taken.
Submit tool calls in order unless noted. Replace `<INVALID_QUESTION_ID>` and
`<INVALID_RESULT_CURSOR>` with the exact tokens returned for that Agent; never
send the placeholders. Adapt names and paths to the task.

## 1. Independent work → wait → collect

Start these reviews independently. Give each task a short `label` and put its
instructions in `prompt`. If acceptance is unclear, check `agent_list` before
spawning again. Even `mode: "all"` can return early. In every walkthrough,
check each task's status, handle updates, questions or failures, and wait again
for unfinished work. Read both settled results and follow any `next_cursor`
with its Agent.

```json
[
  {"tool":"agent_spawn","arguments":{"agent":"alpha","role":"local-task","reasoning_difficulty":3,"label":"Review parser source risks","prompt":"Review src/parser.ts without edits. Return findings, evidence and gaps."}},
  {"tool":"agent_spawn","arguments":{"agent":"beta","role":"local-task","reasoning_difficulty":2,"label":"Review parser documentation risks","prompt":"Review docs/parser.md without edits. Return findings, evidence and gaps."}},
  {"tool":"agent_wait","arguments":{"agents":["alpha","beta"],"mode":"all","timeout_sec":240}},
  {"tool":"agent_read","arguments":{"agent":"alpha"}},
  {"tool":"agent_read","arguments":{"agent":"beta"}}
]
```

If you wait only on `alpha`, its update can arrive alongside a completion
notice from `beta`. Neither needs an answer. Read `beta`'s result and keep
waiting on `alpha`. See the [example reply](tool-contract.md#unified-observation-envelope).

## 2. Ask → settle → answer → bind the continuation

If alpha asks, wait for `needs_input` with a `question_id`, not just question
text. Answer explicitly; steering is not an answer. Check that `agent_answer`
returned a new task for alpha **before** submitting beta so `after` binds to
the continuation. If alpha completed without asking, skip `agent_answer`.

```json
[
  {"tool":"agent_spawn","arguments":{"agent":"alpha","role":"local-task","reasoning_difficulty":3,"label":"Implement agreed parser format","prompt":"If the format is undecided, ask_parent for the required choice. Otherwise implement the agreed parser format."}},
  {"tool":"agent_wait","arguments":{"agents":["alpha"],"timeout_sec":240}},
  {"tool":"agent_answer","arguments":{"agent":"alpha","question_id":"<INVALID_QUESTION_ID>","answer":"Use the existing format; preserve compatibility."}},
  {"tool":"agent_spawn","arguments":{"agent":"beta","role":"local-task","reasoning_difficulty":3,"label":"Review completed parser changes","prompt":"Review the completed parser work and report remaining risks; do not edit.","after":["alpha"]}},
  {"tool":"agent_wait","arguments":{"agents":["alpha","beta"],"timeout_sec":240}}
]
```

## 3. Reuse → read an older task → page that same result

Continue alpha's specific earlier work once it is idle. `max_turns: 32` applies
only to the follow-up. Read task 1 explicitly to get its first page after reuse.
If there is no `next_cursor`, omit the final call; otherwise copy it without
`task` and keep the same Agent.

```json
[
  {"tool":"agent_spawn","arguments":{"agent":"alpha","role":"local-task","reasoning_difficulty":3,"label":"Investigate parser edge cases","prompt":"Investigate parser edge cases. Return detailed findings and evidence."}},
  {"tool":"agent_wait","arguments":{"agents":["alpha"],"timeout_sec":240}},
  {"tool":"agent_run","arguments":{"agent":"alpha","continues":"Parser edge-case findings in this conversation","label":"Prioritize remaining parser issue","prompt":"Continue that investigation: summarize the highest-priority remaining issue.","max_turns":32}},
  {"tool":"agent_wait","arguments":{"agents":["alpha"],"timeout_sec":240}},
  {"tool":"agent_read","arguments":{"agent":"alpha","task":1,"max_chars":32}},
  {"tool":"agent_read","arguments":{"agent":"alpha","cursor":"<INVALID_RESULT_CURSOR>"}}
]
```

## 4. Work and check → inspect

Name the files, the assigned check and what to report in the prompt. Replace
the example command with the check for your project. Do not assign the same
files to a concurrent task. Inspect the reported command, result and blockers;
a report is not evidence that the check passed.

```json
[
  {"tool":"agent_spawn","arguments":{"agent":"alpha","role":"local-task","reasoning_difficulty":2,"label":"Fix and verify parser","prompt":"Fix src/parser.ts and run only node --test test/parser.test.mjs. Report the exact command, result, platform/tool versions and any unrun checks. Do not install dependencies; if unavailable, report the blocker."}},
  {"tool":"agent_wait","arguments":{"agents":["alpha"],"timeout_sec":240}},
  {"tool":"agent_read","arguments":{"agent":"alpha"}}
]
```

## Illustration: research an Agent's question

If alpha's settled question needs research, spawn a separate Agent with an
appropriate role, wait for it and read its findings. Assess the findings,
then use `agent_answer` with alpha's exact `question_id` and the relevant
answer. `after` passes completed results as reference to a new task; it does
not answer a pending question. Release the researcher explicitly when no
follow-up is needed.

## Guardrails and recovery

- To defer a repeating question, wait explicitly on other Agents. Ending a
  wait doesn't stop child work.
- To stop work but keep the conversation, call `agent_stop`, then wait/read
  for settlement. To free capacity when no further follow-up is planned, call
  `agent_kill` (which can precede `agent_spawn` in the same batch); only
  `agent_status: "released"` confirms release. If cleanup stays uncertain, tell
  the user rather than retrying.
- To inspect the roster without draining messages, use `agent_list({})`.
  When delegation is Off, the plugin hides all nine tools, including the
  roster. Do the work yourself, without Agents. If no roles are configured,
  the user must configure one and open a new Owner.
