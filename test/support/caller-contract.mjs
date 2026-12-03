import assert from "node:assert/strict";

// Inspect provider-visible declarations. Guard schema and essential choices,
// not exact prose; scripted runtime tests cover mechanics, not model decisions.
export function assertCallerTools(tools) {
  const names = [
    "agent_answer",
    "agent_kill",
    "agent_list",
    "agent_read",
    "agent_run",
    "agent_send",
    "agent_spawn",
    "agent_stop",
    "agent_wait",
  ];
  const declarations = JSON.parse(JSON.stringify(tools)).filter((tool) =>
    names.includes(tool.name),
  );
  const byName = new Map(declarations.map((tool) => [tool.name, tool]));
  assert.equal(declarations.length, names.length);
  assert.deepEqual([...byName.keys()].sort(), names);
  const descriptionChars = (value) => {
    if (!value || typeof value !== "object") return 0;
    return Object.entries(value).reduce(
      (sum, [key, child]) =>
        sum +
        (key === "description" && typeof child === "string"
          ? child.length
          : descriptionChars(child)),
      0,
    );
  };
  assert(
    JSON.stringify(declarations).length <= 16000,
    "keep whole declarations concise, with headroom for existing delegation modes",
  );
  assert(
    declarations.reduce((sum, tool) => sum + descriptionChars(tool.parameters), 0) <= 6500,
    "schema copy budget is independent of the 65536-byte tool-result envelope cap",
  );
  for (const tool of declarations) {
    assert(tool.description.length > 0 && tool.description.length <= 340, tool.name);
    assert.equal(tool.parameters.additionalProperties, false);
    assert.doesNotMatch(
      JSON.stringify(tool),
      /run_id|agent_id|\bRun\b|\bcancel|\binterrupt|\bm1_|metadata-only|view:metadata/,
    );
  }
  const spawn = byName.get("agent_spawn"),
    fields = spawn.parameters.properties;
  assert.deepEqual(spawn.parameters.required.toSorted(), [
    "agent",
    "label",
    "prompt",
    "reasoning_difficulty",
    "role",
  ]);
  assert.deepEqual(Object.keys(fields).sort(), [
    "after",
    "agent",
    "inherit_context",
    "label",
    "max_turns",
    "prompt",
    "reasoning_difficulty",
    "role",
    "wait_ms",
  ]);
  assert.equal(fields.agent.pattern, "^[a-z][a-z0-9-]{0,23}$");
  assert.match(fields.agent.description, /[Uu]nique/);
  assert.match(fields.agent.description, /taken/);
  assert.match(fields.agent.description, /theme/);
  assert.match(fields.agent.description, /not a task name/);
  assert.doesNotMatch(fields.agent.description, /orca|otter/);
  assert.equal(fields.prompt.minLength, 1);
  assert.equal(fields.prompt.maxLength, 131072);
  for (const fact of [
    /Task instructions/,
    /deliverable/,
    /scope/,
    /stopping/,
    /needed context/,
    /cwd-relative or absolute paths/,
    /source\/version\/date/,
    /output format/,
    /as relevant/,
  ])
    assert.match(fields.prompt.description, fact);
  assert.equal(fields.label.minLength, 1);
  assert.equal(fields.label.maxLength, 72);
  assert.equal(fields.label.pattern, "\\S");
  assert.match(fields.label.description, /Short task title in the task's language/);
  assert.doesNotMatch(fields.label.description, /3[–-]8 word/);
  assert.match(fields.label.description, /not instructions or background/);
  assert.match(fields.label.description, /72 characters/);
  assert.doesNotMatch(fields.label.description, /default|first nonblank line/);
  assert.equal(fields.role.type, "string");
  assert(fields.role.enum.length > 0);
  for (const role of fields.role.enum) assert(fields.role.description.includes(`${role}: `));
  assert.equal(Object.hasOwn(fields, "workspace"), false);
  assert.equal(fields.reasoning_difficulty.type, "integer");
  assert.equal(fields.reasoning_difficulty.minimum, 1);
  assert.equal(fields.reasoning_difficulty.maximum, 5);
  const difficulty = fields.reasoning_difficulty.description;
  // Rate the reasoning, not the task type. Level 5 also applies on the first
  // attempt and does not require a separate Agent for implementation.
  for (const fact of [
    /not task kind, volume, cost, strictness, blockers or queueing/,
    /1=[^;]*mechanical[^;]*specified/,
    /2=[^;]*clear path[^;]*narrow scope/,
    /3=[^;]*reasoning steps[^;]*clear boundaries/,
    /4=[^;]*hypotheses[^;]*known patterns/,
    /5=[^;]*first-principles[^;]*or a reasoning impasse/,
  ])
    assert.match(difficulty, fact);
  assert.doesNotMatch(
    difficulty,
    /level-4 attempt|after substantive investigation|hand implementation/,
  );
  assert.equal(fields.inherit_context.type, "boolean");
  for (const fact of [/Default false/, /text/, /no tool calls\/results/, /64 KiB/])
    assert.match(fields.inherit_context.description, fact);
  assert.equal(Object.keys(fields).at(-1), "max_turns");
  assert.equal(fields.max_turns.type, "integer");
  assert.equal(fields.max_turns.minimum, 1);
  assert.equal(fields.max_turns.maximum, 10000);
  for (const fact of [
    /[Ff]irst task/,
    /Agent default/,
    /default 256/,
    /No task wall-clock deadline/,
    /[Mm]ay leave partial results/,
  ])
    assert.match(fields.max_turns.description, fact);
  assert.doesNotMatch(fields.max_turns.description, /fixed for follow-ups/);
  assert.match(spawn.description, /submit its first task/);
  assert.match(spawn.description, /Execution may queue/);
  assert.match(spawn.description, /default for any new work or independent review/);
  assert.match(spawn.description, /Model, role and context stay fixed/);
  assert.doesNotMatch(spawn.description, /turn limit/);
  assert.match(spawn.description, /no nested delegation/);
  assert.match(spawn.description, /agent_list/);
  assert.match(spawn.description, /Queued work is accepted.*do not respawn/);

  const run = byName.get("agent_run"),
    runFields = run.parameters.properties;
  assert.deepEqual(run.parameters.required.toSorted(), ["agent", "continues", "label", "prompt"]);
  assert.deepEqual(Object.keys(runFields).sort(), [
    "after",
    "agent",
    "continues",
    "label",
    "max_turns",
    "prompt",
    "wait_ms",
  ]);
  assert.equal(Object.keys(runFields).at(-1), "max_turns");
  assert.deepEqual(Object.keys(runFields).slice(0, 3), ["agent", "continues", "prompt"]);
  assert.equal(run.parameters.required.includes("max_turns"), false);
  assert.equal(runFields.max_turns.type, "integer");
  assert.equal(runFields.max_turns.minimum, 1);
  assert.equal(runFields.max_turns.maximum, 10000);
  for (const fact of [
    /[Pp]er-task override/,
    /omit for spawn default/,
    /not last override/,
    /[Mm]ay leave partial results/,
  ])
    assert.match(runFields.max_turns.description, fact);
  assert.equal(runFields.continues.minLength, 1);
  assert.equal(runFields.continues.maxLength, 512);
  assert.equal(runFields.continues.pattern, "\\S");
  for (const fact of [
    /[Ss]pecific earlier work in this Agent's context that this task builds on/,
    /not sent/,
    /If none, use agent_spawn/,
    /after if only output is needed/,
  ])
    assert.match(runFields.continues.description, fact);
  assert.equal(runFields.prompt.maxLength, 131072);
  for (const fact of [
    /Follow-up instructions/,
    /deliverable/,
    /scope/,
    /stopping/,
    /cwd-relative or absolute paths/,
    /source\/version\/date/,
    /output format/,
    /as relevant/,
    /earlier conversation is retained/,
  ])
    assert.match(runFields.prompt.description, fact);
  assert.deepEqual(runFields.label, fields.label);
  for (const fact of [
    /Continue or iterate on an idle Agent's own earlier work/,
    /re-reads its retained conversation/,
    /even on a related topic or role.*agent_spawn/,
    /a reasoning impasse[^.]*agent_spawn/,
    /different role\/reasoning_difficulty\/context/,
    /max_turns overrides this task only/,
    /pending question: agent_answer/,
  ])
    assert.match(run.description, fact);
  for (const tool of [spawn, run]) {
    const { after } = tool.parameters.properties;
    assert.equal(after.minItems, 1);
    assert.equal(after.maxItems, 4);
    assert.equal(after.items.pattern, fields.agent.pattern);
    for (const fact of [
      /current or latest task/,
      /Bind each Agent's.*now/,
      /wait for completed/,
      /Other final statuses fail/,
      /result as reference/,
      /until agent_answer returns/,
    ])
      assert.match(after.description, fact);
  }
  const send = byName.get("agent_send"),
    sendFields = send.parameters.properties;
  assert.deepEqual(send.parameters.required.toSorted(), ["agent", "message"]);
  assert.deepEqual(Object.keys(sendFields).sort(), ["agent", "message", "wait_ms"]);
  assert.equal(sendFields.message.minLength, 1);
  assert.equal(sendFields.message.maxLength, 16384);
  assert.match(sendFields.message.description, /Never an answer/);
  for (const fact of [
    /current task, fixed at this call/,
    /not an answer or new task/,
    /wait\/read first; do not batch/,
    /joined=queued for the brief/,
    /steered=/,
    /not_delivered=/,
    /does not prove action/,
  ])
    assert.match(send.description, fact);
  const answer = byName.get("agent_answer"),
    answerFields = answer.parameters.properties;
  assert.deepEqual(answer.parameters.required.toSorted(), ["agent", "answer", "question_id"]);
  assert.deepEqual(Object.keys(answerFields).sort(), ["agent", "answer", "question_id", "wait_ms"]);
  assert.equal(answerFields.question_id.pattern, "^q_[0-9a-f]{32}$");
  assert.equal(answerFields.question_id.minLength, 34);
  assert.equal(answerFields.question_id.maxLength, 34);
  assert.equal(answerFields.answer.minLength, 1);
  assert.equal(answerFields.answer.maxLength, 16384);
  assert.match(answerFields.question_id.description, /Copy.*exactly/);
  assert.match(answerFields.answer.description, /pending question/i);
  for (const fact of [
    /exact pending question_id/,
    /continuation/,
    /status="needs_input"/,
    /current question_id from agent_wait or agent_read/,
    /historical text alone cannot be answered/,
    /fixed spec/,
    /the asking task's label\./,
    /Soft turn budget: Agent default, not the asking task's override/,
  ])
    assert.match(answer.description, fact);
  // A delegation_off reply carries its own guidance; descriptions do not repeat it.
  for (const tool of [byName.get("agent_wait"), byName.get("agent_read"), answer])
    assert.doesNotMatch(tool.description, /delegation_off|workers_disabled/);
  for (const tool of [spawn, run, send, answer]) {
    const wait = tool.parameters.properties.wait_ms;
    assert.equal(wait.type, "integer");
    assert.equal(wait.minimum, 0);
    assert.equal(wait.maximum, 300000);
    assert.match(wait.description, /default 0/);
    assert.match(wait.description, /never stops work/);
  }
  const wait = byName.get("agent_wait"),
    waitFields = wait.parameters.properties;
  assert.deepEqual(Object.keys(waitFields).sort(), ["agents", "mode", "wait_ms"]);
  assert.equal(waitFields.agents.minItems, 1);
  assert.equal(waitFields.agents.maxItems, 16);
  assert.equal(waitFields.agents.items.pattern, fields.agent.pattern);
  assert.deepEqual(waitFields.mode.enum, ["all", "any"]);
  assert.equal(waitFields.mode.default, "all");
  assert.equal(waitFields.wait_ms.minimum, 0);
  assert.equal(waitFields.wait_ms.maximum, 300000);
  assert.match(waitFields.wait_ms.description, /default 300000/);
  for (const fact of [
    /active \(running\/queued\) task, else pending question, else latest finished task/,
    /Bind now/,
    /Omit for unfinished tasks/,
    /all Agents' updates/,
  ])
    assert.match(waitFields.agents.description, fact);
  // queued_for names its own reason in the reply; the parameter does not explain it.
  assert.doesNotMatch(waitFields.agents.description, /capacity|provider slot/);
  for (const fact of [
    /questions, issues or updates return early/,
    /long waits/,
    /Questions stay pending/,
    /defer one/,
    /Returns immediately if nothing is pending/,
    /never stops work/,
  ])
    assert.match(wait.description, fact);
  const read = byName.get("agent_read"),
    readFields = read.parameters.properties;
  assert.deepEqual(read.parameters.required, ["agent"]);
  assert.deepEqual(
    Object.keys(readFields).sort(),
    ["agent", "cursor", "max_chars", "task"],
    "no read mode or metadata transport",
  );
  assert.equal(readFields.task.minimum, 1);
  assert.equal(readFields.task.maximum, Number.MAX_SAFE_INTEGER);
  assert.match(readFields.task.description, /first page/);
  assert.match(readFields.task.description, /exclusive with cursor/);
  assert.equal(readFields.cursor.minLength, 1);
  assert.equal(readFields.cursor.maxLength, 1024);
  assert.equal(readFields.max_chars.minimum, 1);
  assert.equal(readFields.max_chars.maximum, 16384);
  assert.match(readFields.max_chars.description, /default\/max 16384/);
  for (const fact of [
    /result\/question/,
    /Agent's updates/,
    /after reuse or kill/,
    /full question/,
    /original task/,
  ])
    assert.match(read.description, fact);
  assert.match(
    readFields.agent.description,
    /active task, else its pending question, else its latest finished task/,
  );
  assert.match(readFields.cursor.description, /next_cursor.*Agent/);
  for (const declaration of declarations)
    assert.doesNotMatch(
      JSON.stringify(declaration),
      /workspace|worktree|retained_paths|source_cwd/,
    );
  assert.match(
    byName.get("agent_stop").description,
    /Request a stop; the task has stopped only once wait\/read shows a final status/,
  );
  assert.match(byName.get("agent_stop").description, /Keeps the conversation/);
  assert.match(byName.get("agent_kill").description, /Permanently end/);
  assert.match(
    byName.get("agent_kill").description,
    /free its slot when no further follow-up is planned/,
  );
  assert.match(byName.get("agent_kill").description, /precede agent_spawn in the same batch/);
  assert.match(byName.get("agent_kill").description, /Name stays taken, results stay readable/);
  assert.match(
    byName.get("agent_kill").description,
    /exiting or cleanup_uncertain does not confirm release/,
  );
  for (const name of ["agent_stop", "agent_kill", "agent_list"])
    assert.match(byName.get(name).description, /[Cc]onsumes no updates/);
  assert.deepEqual(Object.keys(byName.get("agent_list").parameters.properties), []);
  assert.match(byName.get("agent_list").description, /Read-only roster/);
  assert.match(byName.get("agent_list").description, /task labels/);
}
