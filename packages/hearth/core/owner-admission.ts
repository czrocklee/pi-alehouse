import { AGENT_EXISTS_RESOLUTION, isModelAgentName } from "./communication-envelope.ts";
import {
  TASK_LIMITS,
  validSpec,
  type AgentSpec,
  type RunView,
  type SubmitRequest,
} from "./contracts.ts";
import { synchronousObservationPort } from "./observation-scheduler.ts";
import { positive, specView, stable } from "./owner-helpers.ts";
import { OrchestrationError } from "./ports.ts";
import { sha256 } from "./result-text.ts";

export type AdmissionState = { enabled: boolean; revision: number };

/** The Owner guards this read and decides whether failure means a refused
 * command or a rejected observation. An unreadable choice is never Off. */
export function readAdmissionState(reader?: () => AdmissionState): AdmissionState {
  if (reader === undefined) return { enabled: true, revision: 0 };
  if (typeof reader !== "function") throw new OrchestrationError("INVALID_ADMISSION_STATE");
  const state = synchronousObservationPort(reader());
  if (!state || typeof state !== "object" || Array.isArray(state))
    throw new OrchestrationError("INVALID_ADMISSION_STATE");
  const { enabled, revision } = state;
  if (
    typeof enabled !== "boolean" ||
    typeof revision !== "number" ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    throw new OrchestrationError("INVALID_ADMISSION_STATE");
  return { enabled, revision };
}

/** Prepare the same normalized value whose identity was hashed. Omitted and
 * undefined properties, or shared references, cannot distinguish replays. */
export function captureRequest<T extends object>(kind: "submit" | "answer", input: T) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error();
  const encoded = stable(structuredClone(input));
  return { request: JSON.parse(encoded) as T, request_digest: sha256(`${kind}\n${encoded}`) };
}

// structuredClone flattens class instances, drops hidden keys, and retains
// shared memory (including buffer views). Neither hidden fields nor mutable
// backing stores are suitable for a typed, detached public description.
function plainSpecData(root: object): boolean {
  const pending: object[] = [root],
    seen = new Set<object>();
  while (pending.length) {
    const value = pending.pop()!;
    if (seen.has(value)) continue;
    seen.add(value);
    const array = Array.isArray(value),
      proto: unknown = Object.getPrototypeOf(value);
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
      return false;
    for (const key of Reflect.ownKeys(value)) {
      if (array && key === "length") continue;
      const desc = Object.getOwnPropertyDescriptor(value, key);
      if (typeof key !== "string" || !desc?.enumerable || !("value" in desc)) return false;
      const child: unknown = desc.value;
      if (typeof child === "symbol" || typeof child === "function") return false;
      if (child !== null && typeof child === "object") pending.push(child);
    }
  }
  return true;
}

/** Called under the Owner's synchronous read guard, before allocation. Only
 * this explicit allowlist decorates views, never execution or history. */
export function hostSpecView<Extra extends object>(
  spec: AgentSpec,
  describe: (spec: AgentSpec) => Extra,
): RunView<Extra>["spec"] {
  const publicFields = synchronousObservationPort(describe(structuredClone(spec)));
  if (
    !publicFields ||
    typeof publicFields !== "object" ||
    Array.isArray(publicFields) ||
    !plainSpecData(publicFields)
  )
    throw new OrchestrationError("INVALID_AGENT_SPEC");
  const extra = structuredClone(publicFields);
  if (
    !plainSpecData(extra) ||
    ["context_snapshot", "context_mode", "context_digest", "context_bytes"].some((key) =>
      Object.hasOwn(extra, key),
    ) ||
    (["provider", "cwd", "role"] as const).some(
      (key) => Object.hasOwn(extra, key) && Reflect.get(extra, key) !== spec[key],
    )
  )
    throw new OrchestrationError("INVALID_AGENT_SPEC");
  return { ...extra, ...specView(spec) };
}

export const agentNotFound = (agent_id: string, owner_id: string) =>
  new OrchestrationError("AGENT_NOT_FOUND", { agent_id, owner_id });

/** Validate detached request data only. The Owner still resolves dependencies
 * and performs the guarded creation projection, in that order. */
export function validateSubmit(
  request: SubmitRequest,
  owner_id: string,
  resumeSpec?: RunView["spec"],
): void {
  const reuse = "resume" in request;
  const allowed = reuse
    ? ["resume", "prompt", "description", "max_turns", "after"]
    : ["prompt", "description", "max_turns", "name", "spec", "after"];
  for (const key of Object.keys(request)) {
    if (allowed.includes(key)) continue;
    if (
      reuse &&
      (["spec", "name", "role", "context_snapshot"].includes(key) ||
        (resumeSpec && Object.hasOwn(resumeSpec, key)))
    ) {
      if (!resumeSpec) throw agentNotFound(request.resume, owner_id);
      throw new OrchestrationError("IMMUTABLE_SPEC", { key, spec: structuredClone(resumeSpec) });
    }
    throw new OrchestrationError("UNSUPPORTED_PARAMETER", { key, allowed });
  }
  for (const [key, value, required, max] of [
    ["prompt", request.prompt, true, TASK_LIMITS.prompt],
    ["description", request.description, !reuse, 4096],
    ["name", reuse ? undefined : request.name, false, 256],
  ] as const) {
    if (
      (required || value !== undefined) &&
      (typeof value !== "string" || !value.trim() || value.length > max)
    )
      throw new OrchestrationError("INVALID_PARAMETERS", { key });
  }
  if (
    request.max_turns !== undefined &&
    (!positive(request.max_turns) || request.max_turns > TASK_LIMITS.maxTurns)
  )
    throw new OrchestrationError("INVALID_PARAMETERS", { key: "max_turns" });
  if (!reuse && (!validSpec(request.spec) || !plainSpecData(request.spec)))
    throw new OrchestrationError("INVALID_AGENT_SPEC");
  const ids = request.after;
  if (
    ids !== undefined &&
    (!Array.isArray(ids) ||
      !ids.length ||
      ids.length > TASK_LIMITS.dependencies ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== "string" || !id))
  )
    throw new OrchestrationError("INVALID_PARAMETERS", {
      key: "after",
      resolution: `after must contain 1-${TASK_LIMITS.dependencies} unique task dependencies; remove duplicate entries.`,
    });
}

export function validateModelName(
  name: string | undefined,
  agents: Iterable<{ readonly name: string }>,
): void {
  if (!isModelAgentName(name))
    throw new OrchestrationError("INVALID_MODEL_AGENT_NAME", {
      key: "name",
      resolution:
        "This Owner is bound to model tools. Use a unique lowercase ASCII nickname of 1–24 characters (letters, digits and hyphens, starting with a letter).",
    });
  for (const agent of agents)
    if (agent.name === name)
      throw new OrchestrationError("AGENT_EXISTS", {
        agent: name,
        key: "agent",
        resolution: AGENT_EXISTS_RESOLUTION,
      });
}
