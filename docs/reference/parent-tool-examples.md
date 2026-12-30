# Parent tool examples

These are calls a parent model makes. You don't type them. They're here for people who
build on Hearth or change the [tools](parent-tools.md).

To try them, turn delegation **on** and replace `local-task` with a role `agent_spawn`
offers: one that can read for a review, edit for an implementation and use a shell for the
unit check. Agents share your directory, so coordinate edits and Git writes.

Each JSON array is a separate walkthrough, not a batch API. Use fresh Agent
names if you try several in one session: even released names stay taken.
Submit tool calls in order unless noted. Replace `<INVALID_QUESTION_ID>` and
`<INVALID_RESULT_CURSOR>` with the exact tokens returned for that Agent; never
send the placeholders. Adapt names and paths to the task.

## 1. Independent work → wait → collect

If acceptance is unclear, check `agent_list` before spawning again. Even
`mode: "all"` can return early, so check each task's status, handle questions
and failures, wait again for unfinished work and follow any `next_cursor`. This
applies to every walkthrough.

```json
[
  {"tool":"agent_spawn","arguments":{"agent":"alpha","role":"local-task","reasoning_difficulty":3,"label":"Review parser source risks","prompt":"Review src/parser.ts without edits. Return findings, evidence and gaps."}},
  {"tool":"agent_spawn","arguments":{"agent":"beta","role":"local-task","reasoning_difficulty":2,"label":"Review parser documentation risks","prompt":"Review docs/parser.md without edits. Return findings, evidence and gaps."}},
  {"tool":"agent_wait","arguments":{"agents":["alpha","beta"],"mode":"all","timeout_sec":240}},
  {"tool":"agent_read","arguments":{"agent":"alpha"}},
  {"tool":"agent_read","arguments":{"agent":"beta"}}
]
```

## 2. Ask → settle → answer → bind the continuation

If alpha asks, wait for `needs_input` with a `question_id`, not just question
text. Answer explicitly; steering isn't an answer. Check that `agent_answer`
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

Put the files, the check and what to report in the prompt. A report isn't
evidence that the check passed.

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
answer. `after` passes completed results as reference to a new task; it doesn't
answer a pending question. Release the researcher explicitly when no
follow-up is needed.
