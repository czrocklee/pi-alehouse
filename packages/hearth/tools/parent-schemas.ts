import { Type, type Static, type TObject, type TSchema } from "typebox";
import { Check } from "typebox/value";
import {
  isModelAgentName,
  MODEL_AGENT_NAME_PATTERN,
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
const waitMs = (description: string, defaultValue = 0) =>
  Type.Integer({ minimum: 0, maximum: 300000, default: defaultValue, description });

const labelField = text(
  MODEL_TASK_TITLE_UNITS,
  `Short task title in the task's language, not instructions or background; at most ${MODEL_TASK_TITLE_UNITS} characters.`,
);
const afterField = optional(
  agentNames(
    4,
    "Bind each Agent's current or latest task now; wait for completed and pass its result as reference. Other final statuses fail; completed with limit_reached still passes. Later tasks/answers are not followed: wait until agent_answer returns before naming that Agent.",
    true,
  ),
);
const waitField = optional(
  waitMs("Wait for events; default 0 returns now. Timeout/abort never stops work."),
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
  "wait_ms",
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
        "Task instructions: deliverable, scope, stopping conditions, needed context, cwd-relative or absolute paths; source/version/date constraints and output format as relevant.",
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
      wait_ms: waitField,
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
      "Follow-up instructions: deliverable, scope, stopping conditions, cwd-relative or absolute paths; source/version/date constraints and output format as relevant; earlier conversation is retained.",
    ),
    label: labelField,
    after: afterField,
    wait_ms: waitField,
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
    wait_ms: waitField,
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
    wait_ms: waitField,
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
    wait_ms: optional(waitMs("Wait duration; default 300000 ms. 0 checks once.", 300000)),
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
  "Create an Agent and submit its first task: the default for any new work or independent review. Execution may queue. Model, role and context stay fixed; no nested delegation. If acceptance is unclear, check agent_list before repeating. Queued work is accepted; wait, do not respawn.";
export const agentRunDescriptionFor = (routeFields: readonly string[] = []) =>
  `Continue or iterate on an idle Agent's own earlier work; each turn re-reads its retained conversation. New work (even on a related topic or role), a reasoning impasse, or different ${["role", ...routeFields, "context"].join("/")}: agent_spawn. max_turns overrides this task only. Busy: agent_send/agent_wait; pending question: agent_answer.`;
export const agentRunDescription = agentRunDescriptionFor();
export const agentSendDescription =
  "Add instructions to the current task, fixed at this call; not an answer or new task. If a send depends on a report, wait/read first; do not batch them. sent:false=blocked by queued updates; review before a new send. joined=queued for the brief, steered=accepted asynchronously, not_delivered=nothing sent. Delivery does not prove action.";
export const agentAnswerDescription = `Answer the exact pending question_id and submit a continuation. First wait for status="needs_input" and a current question_id from agent_wait or agent_read; historical text alone cannot be answered. Keeps the Agent's fixed spec and the asking task's label. Soft turn budget: Agent default, not the asking task's override.`;
export const agentWaitDescription = `Wait for selected tasks; questions, issues or updates return early. Prefer long waits. Questions stay pending; name other Agents to defer one. Wait fits a whole update; read for the full question. Returns immediately if nothing is pending; timeout/abort never stops work. Consumes only updates and Owner-wide completion notices shown.`;
export const agentReadDescription = `Read a task's result/question and this Agent's updates, including after reuse or kill. Prioritizes the full question. next_cursor means more of that result remains: pass it back to continue the original task. Consumes only this Agent's updates and Owner-wide completion notices shown in this reply.`;
export const agentStopDescription =
  "Request a stop; the task has stopped only once wait/read shows a final status. An already ending task keeps its outcome. Retrying the same call ID reads its original task without another stop; it cannot target a different Agent. Keeps the conversation for follow-ups; consumes no updates or completion notices.";
export const agentKillDescription =
  "Permanently end an Agent (stops active work) to free its slot when no further follow-up is planned; may precede agent_spawn in the same batch. exiting or cleanup_uncertain does not confirm release; released does. Check residency with agent_list. Name stays taken, results stay readable; consumes no updates or completion notices.";
export const agentListDescription =
  "Read-only roster of Agents still occupying slots, with current/latest task labels. released lists up to 32 newest-created released Agents, not release order. Get pending questions through wait/read. Consumes no updates or completion notices.";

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
