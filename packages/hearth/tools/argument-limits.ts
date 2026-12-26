import { TASK_LIMITS } from "../core/contracts.ts";
import { OrchestrationError } from "../core/ports.ts";
import { userSteerLead } from "../presentation/user-steer-text.ts";

/** Model task titles are narrower than the communication projection's label bound. */
export const MODEL_TASK_TITLE_UNITS = 72;
export const PARENT_TEXT_LIMITS = Object.freeze({
  label: MODEL_TASK_TITLE_UNITS,
  prompt: TASK_LIMITS.prompt,
  continues: 512,
  message: TASK_LIMITS.message,
  answer: TASK_LIMITS.answer,
  cursor: 1024,
});

type TextField = keyof typeof PARENT_TEXT_LIMITS;
const fieldsByTool: Readonly<Record<string, readonly TextField[]>> = {
  agent_spawn: ["label", "prompt"],
  agent_run: ["label", "prompt", "continues"],
  agent_send: ["message"],
  agent_answer: ["answer"],
  agent_read: ["cursor"],
};

/** Parent-authored text that reaches a child. Only the detail pane's user
 * input may carry the user steering lead, so the parent cannot present its
 * own text as the user's. */
const childFacing: ReadonlySet<TextField> = new Set(["prompt", "message", "answer"]);

function checkText(value: unknown, field: TextField): void {
  const limit = PARENT_TEXT_LIMITS[field];
  if (typeof value === "string" && childFacing.has(field) && value.includes(userSteerLead))
    throw new OrchestrationError("INVALID_PARAMETERS", {
      key: field,
      resolution: `${field} must not contain Alehouse's user steering lead; only messages the user sends from the Agents pane carry it.`,
    });
  // JSON Schema validators disagree about astral maxLength. The public contract
  // is JavaScript UTF-16 units, not code points, graphemes or encoded bytes.
  if (typeof value === "string" && value.length <= limit && /\S/.test(value)) return;
  throw new OrchestrationError("INVALID_PARAMETERS", {
    key: field,
    resolution:
      field === "label"
        ? `${value === undefined ? "label is required: supply a" : "label must be a"} nonblank task title of at most ${limit} characters, not instructions or background.`
        : `${field} must be a nonblank string of at most ${limit} characters.`,
  });
}

/** Raw, SDK-free checks shared by preparation and execution, before cloning or
 * action. Leave unidentifiable structural failures to the closed schema. */
export function checkParentTextArguments(name: string, raw: unknown): void {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const fields = raw as Record<string, unknown>;
  for (const field of fieldsByTool[name] ?? []) {
    if (name === "agent_read" && fields[field] === undefined) continue;
    checkText(fields[field], field);
  }
}
