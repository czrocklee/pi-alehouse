import { Type, type Static, type TObject, type TSchema } from "typebox";
import { Check } from "typebox/value";
import {
  isModelAgentName,
  MODEL_AGENT_NAME_PATTERN,
  MODEL_WAIT_MAX_MS,
  QUESTION_ID_PATTERN,
} from "../core/model-tools.ts";
import { OrchestrationError } from "../core/ports.ts";
import { parentSchemaFailure } from "./schema-diagnostics.ts";
import {
  checkParentTextArguments,
  MODEL_TASK_TITLE_UNITS,
  PARENT_TEXT_LIMITS,
} from "./argument-limits.ts";

// The model's whole vocabulary: an Agent (named, with its own conversation)
// does one task at a time. Agents are addressed by name; no Run ID is model-facing.

const text = (maxLength: number, description?: string) =>
  Type.String({ minLength: 1, maxLength, pattern: "\\S", ...(description ? { description } : {}) });
// Pi's pi-ai root StringEnum returns a pi-schema schema, while its extension
// loader aliases that import to a TypeBox view. Keep local enums TypeBox-backed
// for Static/Check under either resolution, with the same {type, enum} wire shape.
const stringEnum = <T extends readonly string[]>(
  values: T,
  options?: { description?: string; default?: T[number] },
) => Type.Unsafe<T[number]>({ type: "string", enum: values, ...options });
const optional = Type.Optional;
const agentName = (description?: string) =>
  Type.String({ pattern: MODEL_AGENT_NAME_PATTERN, ...(description ? { description } : {}) });
const agentNames = (maxItems: number, description: string, unique = false) =>
  Type.Array(agentName(), {
    minItems: 1,
    maxItems,
    description,
    ...(unique ? { uniqueItems: true } : {}),
  });
const MODEL_WAIT_MAX_SEC = MODEL_WAIT_MAX_MS / 1000;
const timeoutSec = (description: string, defaultValue = MODEL_WAIT_MAX_SEC) =>
  Type.Integer({ minimum: 0, maximum: MODEL_WAIT_MAX_SEC, default: defaultValue, description });

const labelField = text(
  MODEL_TASK_TITLE_UNITS,
  `Short task title in the task's language, not instructions or background; at most ${MODEL_TASK_TITLE_UNITS} characters.`,
);
const afterField = optional(
  agentNames(
    4,
    "Start only after each named Agent's current or latest task completes, with its result attached; fails if any ends otherwise (turn_budget_reached still counts). For a pending question, wait until agent_answer returns before naming that Agent.",
    true,
  ),
);
const waitField = optional(
  Type.Boolean({
    default: false,
    description: `Default false (returns at once). True waits up to ${MODEL_WAIT_MAX_SEC} s for this single task; for several tasks, submit all then call one agent_wait. Timeout/abort never stops work.`,
  }),
);
type RoleChoices = Readonly<Record<string, { description: string; tools: readonly string[] }>>;

/** Model-facing agent_spawn fields contributed by a router, such as Steward's
 * reasoning_difficulty. Hearth owns every other field of the tool contract. */
export interface SpawnFields {
  /** Extra agent_spawn properties. Names must not collide with Hearth's own. */
  readonly schema: Readonly<Record<string, TSchema>>;
  /** Targeted validation before generic schema diagnostics. Throw OrchestrationError. */
  readonly check?: (raw: Readonly<Record<string, unknown>>) => void;
  /** Model-facing agent_list fields from an Agent's spec. */
  readonly row?: (spec: Readonly<Record<string, unknown>>) => Readonly<Record<string, unknown>>;
}

/** Hearth's own agent_spawn fields and model-facing reply keys. */
const reservedSpawnFields = new Set([
  "agent",
  "prompt",
  "label",
  "role",
  "inherit_context",
  "after",
  "wait",
  "max_turns",
  // Error and roster reply keys.
  "error",
  "code",
  "parameter",
  "path",
  "surface",
  "reason",
  "message",
  "resolution",
  "requested",
  "allowed",
  "allowed_omitted",
  "releasable",
  "parent_thinking",
  "task",
  "status",
]);

/** Validated names of router-contributed spawn fields, in declaration order. */
export function spawnFieldNames(fields?: SpawnFields): string[] {
  if (fields === undefined) return [];
  const names = Object.keys(fields.schema);
  for (const name of names) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(name) || reservedSpawnFields.has(name))
      throw new OrchestrationError("INVALID_SPAWN_FIELD", { key: name });
  }
  return names;
}

function roleChoice(roles: RoleChoices) {
  const entries = Object.entries(roles);
  if (!entries.length) throw new OrchestrationError("INVALID_ROLE_DEFINITION");
  const names = entries.map(([name]) => name);
  for (const name of names) {
    if (!isModelAgentName(name) || name === "prototype" || Object.hasOwn(Object.prototype, name))
      throw new OrchestrationError("INVALID_ROLE_DEFINITION", { key: name });
  }
  return stringEnum(names, {
    description: entries
      .map(
        ([name, role]) => `${name}: ${role.description} Tools: ${role.tools.join(", ") || "none"}.`,
      )
      .join("\n"),
  });
}

export interface SpawnSchemaOptions {
  /** Router-contributed fields, inserted after role. */
  fields?: SpawnFields;
}

/** Rebuild an object schema in place order, adding router fields after
 * role. The static type stays the full Hearth shape; router fields are read
 * by name. */
function arrange<S extends TObject>(schema: S, options: SpawnSchemaOptions): S {
  const properties: Record<string, TSchema> = {};
  for (const [key, value] of Object.entries(schema.properties)) {
    properties[key] = value;
    if (key === "role") Object.assign(properties, options.fields?.schema);
  }
  return Type.Object(properties, { additionalProperties: false }) as unknown as S;
}

const spawnShape = (roles: RoleChoices) =>
  Type.Object(
    {
      agent: agentName(
        "Unique short nickname from one theme, not a task name; stays taken after kill.",
      ),
      prompt: text(
        PARENT_TEXT_LIMITS.prompt,
        "Task instructions: deliverable, scope, stopping conditions, needed context, cwd-relative or absolute paths, and output format as relevant. Agents share your cwd and Git state: assign disjoint files and avoid branch/stash/reset changes while they work.",
      ),
      label: labelField,
      role: roleChoice(roles),
      inherit_context: optional(
        Type.Boolean({
          default: false,
          description:
            "Default false. Include this conversation's text before the task (no tool calls/results, max 64 KiB). Use when prompt would otherwise repeat needed discussion.",
        }),
      ),
      after: afterField,
      wait: waitField,
      max_turns: optional(
        Type.Integer({
          minimum: 1,
          maximum: 10000,
          description:
            "First task's soft turn budget and Agent default (default 256). Near it the Agent is asked to wrap up, then stopped cooperatively after a grace. No task wall-clock deadline; may leave partial results.",
          default: 256,
        }),
      ),
    },
    { additionalProperties: false },
  );

export const createSpawnSchema = (roles: RoleChoices, options: SpawnSchemaOptions = {}) => {
  spawnFieldNames(options.fields);
  return arrange(spawnShape(roles), options);
};

export const runSchema = Type.Object(
  {
    agent: agentName("An existing, idle Agent."),
    continues: text(
      PARENT_TEXT_LIMITS.continues,
      "Specific earlier work in this Agent's context that this task builds on (not sent to it). If none, use agent_spawn (after if only output is needed).",
    ),
    prompt: text(
      PARENT_TEXT_LIMITS.prompt,
      "Follow-up instructions: deliverable, scope, stopping conditions, cwd-relative or absolute paths, and output format as relevant; earlier conversation is retained.",
    ),
    label: labelField,
    after: afterField,
    wait: waitField,
    max_turns: optional(
      Type.Integer({
        minimum: 1,
        maximum: 10000,
        description:
          "Per-task override of the soft turn budget; omit for spawn default, not last override. Near it the Agent is asked to wrap up, then stopped cooperatively after a grace; may leave partial results.",
      }),
    ),
  },
  { additionalProperties: false },
);
export const sendSchema = Type.Object(
  {
    agent: agentName(
      "Agent whose current task, fixed at this call, receives the message; a later task never does.",
    ),
    message: text(
      PARENT_TEXT_LIMITS.message,
      "A correction or extra instruction for the current task. Never an answer (use agent_answer) or another task.",
    ),
    wait: waitField,
  },
  { additionalProperties: false },
);
export const answerSchema = Type.Object(
  {
    agent: agentName("The Agent with the pending question."),
    question_id: Type.String({
      minLength: 34,
      maxLength: 34,
      pattern: QUESTION_ID_PATTERN,
      description: "Copy the pending question_id exactly from wait/read.",
    }),
    answer: text(PARENT_TEXT_LIMITS.answer, "Answer to this pending question."),
    wait: waitField,
  },
  { additionalProperties: false },
);
export const agentOnlySchema = Type.Object(
  { agent: agentName("An existing Agent by name.") },
  { additionalProperties: false },
);
export const waitSchema = Type.Object(
  {
    agents: optional(
      agentNames(
        16,
        `Bind now: each Agent's active (running/queued) task, else pending question, else latest finished task. Duplicate names are ignored. Updates span those Agents. Omit for unfinished tasks, answerable questions and all Agents' updates.`,
      ),
    ),
    mode: optional(
      stringEnum(["all", "any"] as const, {
        default: "all",
        description:
          "all (default): every selected task ends; any: one ends. Other events may return earlier.",
      }),
    ),
    timeout_sec: optional(
      timeoutSec(`Wait limit in seconds; default and max ${MODEL_WAIT_MAX_SEC} (0 checks once).`),
    ),
  },
  { additionalProperties: false },
);
export const readSchema = Type.Object(
  {
    agent: agentName(
      `Agent to read. Without task or cursor, selects its active task, else its pending question, else its latest finished task.`,
    ),
    task: optional(
      Type.Integer({
        minimum: 1,
        maximum: Number.MAX_SAFE_INTEGER,
        description:
          "Returned task number; starts its first page. Mutually exclusive with cursor; read-only selector.",
      }),
    ),
    cursor: optional(
      text(
        PARENT_TEXT_LIMITS.cursor,
        "Copy next_cursor with its Agent to continue that original task. Do not also supply task.",
      ),
    ),
    max_chars: optional(
      Type.Integer({
        minimum: 1,
        maximum: 16384,
        default: 16384,
        description:
          "Result page size; default/max 16384 characters. Reply limits may shorten it; the recorded question is returned separately.",
      }),
    ),
  },
  { additionalProperties: false },
);
export const listSchema = Type.Object({}, { additionalProperties: false });

export const agentSpawnDescription =
  "Create an Agent and submit its first task (default for new work or independent review). Model, role and inherited context stay fixed; Agents can't delegate. Returns at once unless wait is true; collect later results with agent_wait or agent_read, never respawn. If the call errored or was aborted, check agent_list before retrying.";
export const agentRunDescriptionFor = (routeFields: readonly string[] = []) =>
  `Give an idle Agent a follow-up that builds on its own earlier work (its conversation is kept). New work, even if related, a reasoning impasse, or a different ${["role", ...routeFields, "context"].join("/")}: agent_spawn. Busy: agent_send or agent_wait; pending question: agent_answer.`;
export const agentRunDescription = agentRunDescriptionFor();
export const agentSendDescription =
  "Send instructions to an Agent's active task (not an answer or new task). added_to_brief=queued before start; steered=accepted mid-run. Never batch with agent_wait or agent_read. On refused_unread_updates, review shown updates first; on input_closed, use agent_run or agent_answer (agent_wait if active). Delivery does not prove action.";
export const agentAnswerDescription =
  "Answer an Agent's pending question (status needs_input) with the exact question_id from agent_wait or agent_read. The Agent idles until answered; this starts a continuation task—collect it with agent_wait or wait:true.";
export const agentWaitDescription =
  "Wait for Agent tasks to finish, ask or report; returns results, questions and updates (updates are shown once). Agents never notify you, so repeat while work remains. A pending question makes every wait without agents return at once: answer it, or name other Agents. Timeout/abort never stops work.";
export const agentReadDescription =
  "Read an Agent's task result, full question or updates (shown once; works after reuse or kill). Use when agent_wait truncated a question/result (pass next_cursor to page), for tasks listed only under also_finished, or to read an earlier task number.";
export const agentStopDescription =
  "Request a cooperative stop on an Agent's active task while keeping its conversation for follow-ups. It has stopped only once agent_wait or agent_read shows a final status.";
export const agentKillDescription =
  "Stop and permanently release an Agent to free its slot when no follow-up is planned (may precede agent_spawn in the same batch). Name stays taken; past results remain readable.";
export const agentListDescription =
  "Read-only roster of resident Agents and their latest task status, plus recently released names. Not a progress check: shows no results, questions or updates; use agent_wait.";

/** Schema and name checks shared by prepare and execute. Hooks can mutate
 * arguments, so execution repeats this rather than trusting preparation. */
export function checkParentToolArguments<S extends TObject>(
  name: string,
  schema: S,
  raw: unknown,
  spawnFields?: SpawnFields,
): Static<S> {
  if (raw && typeof raw === "object" && name === "agent_spawn") {
    const { role } = raw as Record<string, unknown>;
    const { enum: allowed } = schema.properties.role as { enum: readonly unknown[] };
    if (role !== undefined && !allowed.includes(role)) {
      throw new OrchestrationError("INVALID_ROLE", {
        key: "role",
        allowed: [...allowed],
      });
    }
    spawnFields?.check?.(raw as Record<string, unknown>);
  }
  checkParentTextArguments(name, raw);
  if (!Check(schema, raw)) throw parentSchemaFailure(schema, raw);
  const fields = raw as Record<string, unknown>;
  const addressedNames: (readonly [string, unknown])[] = [
    ...(fields.agent === undefined ? [] : [["agent", fields.agent] as const]),
    ...(Array.isArray(fields.agents)
      ? fields.agents.map((value: unknown, index: number) => [`agents.${index}`, value] as const)
      : []),
    ...(Array.isArray(fields.after)
      ? fields.after.map((value: unknown, index: number) => [`after.${index}`, value] as const)
      : []),
  ];
  // Keep core's complete-name admission rule as a defensive boundary check,
  // retaining the public field/index if it disagrees with schema validation.
  const invalidName = addressedNames.find(([, value]) => !isModelAgentName(value));
  if (invalidName)
    throw new OrchestrationError("INVALID_PARAMETERS", {
      key: invalidName[0],
      resolution: `${invalidName[0]} must be a complete Agent name matching the tool's naming pattern.`,
    });
  if (name === "agent_read" && fields.task !== undefined && fields.cursor !== undefined)
    throw new OrchestrationError("INVALID_PARAMETERS", {
      key: "task",
      resolution:
        "Choose task to start its first page, or cursor to continue the original page; do not supply both.",
    });
  return structuredClone(raw);
}
