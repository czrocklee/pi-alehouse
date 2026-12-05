import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { terminal, type AgentSpec, type RunView, type SubmitRequest } from "../core/contracts.ts";
import { discardNativePromise } from "../core/discard-async-result.ts";
import {
  AGENT_EXISTS_RESOLUTION,
  MODEL_WAIT_MAX_MS,
  taskMetadata,
  type CommunicationToolResult,
  type ModelPublicationRequest,
} from "../core/model-tools.ts";
import type { OwnerController } from "../core/owner-controller.ts";
import { OrchestrationError } from "../core/ports.ts";
import { digest, textSnapshot } from "../runtime/context-snapshot.ts";
import { agentRow, taskReply, type AgentToolSpec } from "./replies.ts";
import { bindParentToolContext, type ParentToolBinding } from "./parent-tool-context.ts";
import {
  agentAnswerDescription,
  agentStopDescription,
  agentKillDescription,
  agentListDescription,
  agentOnlySchema,
  agentReadDescription,
  agentRunDescriptionFor,
  agentSendDescription,
  agentSpawnDescription,
  agentWaitDescription,
  answerSchema,
  listSchema,
  readSchema,
  runSchema,
  sendSchema,
  createSpawnSchema,
  spawnFieldNames,
  waitSchema,
  type SpawnFields,
} from "./parent-schemas.ts";

// Preserve distinct UTF-16 host IDs (including lone surrogates) before hashing.
const callIdDigest = (id: string): string => digest(JSON.stringify(id));
const RELEASED_SHOWN = 32;
// Keep original targets for the Owner lifetime, including after tool reassembly.
// Never evict: an old ID whose target was forgotten could stop a newer task.
const STOP_REQUEST_LIMIT = 4096;
type StopTarget = { readonly agent: string; readonly run_id: string };
const stopRequests = new WeakMap<OwnerController, Map<string, StopTarget>>();

export type { AgentToolSpec } from "./replies.ts";
export type SpawnAgentSpec = AgentSpec & AgentToolSpec;
export interface PrepareSpawnInput {
  role: string;
  /** Validated values of the router-contributed agent_spawn fields. */
  fields: Readonly<Record<string, unknown>>;
  /** The parent's thinking level and model when the call arrived, captured
   * together before it can wait for admission. */
  parentThinking: ExtensionContext["thinkingLevel"];
  parentModel: { readonly provider: string; readonly id: string } | undefined;
  ctx: ExtensionContext;
  cwd: string;
}

export interface OwnerToolsOptions<Spec extends AgentToolSpec = AgentToolSpec> {
  controller: OwnerController<Spec>;
  /** Actual context of the fixed parent runner, not a model-supplied identity. */
  context: ExtensionContext;
  /** An embedding can also retire its session or observe a change of workspace trust. */
  assertCurrent?: (context: ExtensionContext) => void;
  roles: Readonly<Record<string, { description: string; tools: readonly string[] }>>;
  /** Router-contributed agent_spawn fields (for example a difficulty rating). */
  spawnFields?: SpawnFields;
  /** Synchronous host preparation for new admission, never accepted replay.
   * Return the admitted spec for the given role, route fields and cwd. The
   * adapter, not the host, supplies any inherited parent text snapshot. */
  prepareSpawn: (input: PrepareSpawnInput) => SpawnAgentSpec;
  /** The delegation guideline is rendered only while agent_spawn is active. */
  guideline?: string;
}

type Publish = (
  request: ModelPublicationRequest,
  ctx: ExtensionContext,
  signal?: AbortSignal,
) => Promise<CommunicationToolResult>;

interface AgentLookup {
  readonly nameOf: (run_id: string) => string;
  readonly find: (name: string, key?: string) => { agent_id: string; run_id: string };
  readonly notFound: (name: string, key?: string) => OrchestrationError;
  readonly afterRuns: (self: string, agents: string[] | undefined) => string[] | undefined;
}

function agentLookup(
  controller: Pick<OwnerController, "view" | "listAgents" | "findAgent">,
): AgentLookup {
  const nameOf = (run_id: string) => controller.view(run_id).name;
  const knownNames = () =>
    controller
      .listAgents()
      .map((view) => view.name)
      .filter(Boolean);
  const notFound = (name: string, key = "agent") => {
    const allowed = knownNames();
    return new OrchestrationError("AGENT_NOT_FOUND", {
      agent: name,
      key,
      ...(allowed.includes(name)
        ? {
            resolution:
              "This Agent did not exist when this call began. Check agent_list before addressing it again.",
          }
        : {
            allowed,
            resolution:
              key === "agent"
                ? "Use a listed name; agent_spawn creates an Agent."
                : "Use listed Agent names.",
          }),
    });
  };
  const find = (name: string, key = "agent") => {
    const found = controller.findAgent(name);
    if (!found) throw notFound(name, key);
    return found;
  };
  const afterRuns = (self: string, agents: string[] | undefined) =>
    agents?.map((name) => {
      if (name === self)
        throw new OrchestrationError("INVALID_PARAMETERS", {
          key: "after",
          resolution: "An Agent cannot wait for itself.",
        });
      const { run_id } = find(name, "after"),
        view = controller.view(run_id);
      // A task that settled without completing can never satisfy after. Reject it
      // here instead of accepting a task that would fail at once.
      if (terminal(view.status) && view.status !== "completed") {
        const status = view.status;
        throw new OrchestrationError("DEPENDENCY_NOT_COMPLETED", {
          agent: name,
          key: "after",
          reason: status,
          resolution: view.has_question
            ? `${name}'s task ended with a question, so it cannot complete. Answer it with agent_answer first; wait until agent_answer returns, then after: ["${name}"] waits for the answering task.`
            : `${name}'s latest task ended ${status}, so it cannot complete. Omit after, or name ${name} only once it has a new task.`,
        });
      }
      return run_id;
    });
  return { nameOf, find, notFound, afterRuns };
}

function registerAdmissionTools<Spec extends AgentToolSpec>(
  bound: ParentToolBinding,
  publish: Publish,
  controller: OwnerController<Spec>,
  options: OwnerToolsOptions<Spec>,
  roles: OwnerToolsOptions["roles"],
  lookup: AgentLookup,
): ToolDefinition<TSchema, undefined, unknown>[] {
  const { afterRuns, notFound } = lookup;
  const address = <T>(name: string, issue: (agentId: string) => Promise<T>): Promise<T> => {
    const target = controller.findAgent(name);
    if (target) return issue(target.agent_id);
    // No Agent has the empty ID. Let Hearth check its recorded disposition
    // first, without a second replay table or a later lookup that could retarget.
    return issue("").catch((error: unknown) => {
      if (error instanceof OrchestrationError && error.code === "AGENT_NOT_FOUND")
        throw notFound(name);
      throw error;
    });
  };
  const routeFields = spawnFieldNames(options.spawnFields);
  const defineSpawn = () =>
    bound.define(
      "agent_spawn",
      agentSpawnDescription,
      createSpawnSchema(roles, { fields: options.spawnFields }),
      async (args, ctx, id, signal) => {
        // Names stay taken for the Owner's lifetime. An existing name can only
        // replay or reject, so it needs no SDK defaults or context snapshot.
        const capture = controller.validateObservationEntry(() => {
          bound.assertCurrent(ctx);
          if (controller.findAgent(args.agent)) return { kind: "existing" } as const;
          // New names need a pre-queue snapshot. If this capture fails, let
          // Hearth check replay/conflict first (including for a changed name).
          // Catch inside the guard so any tainted read frame still fails here.
          try {
            const model = ctx.model;
            return {
              kind: "ready",
              parentThinking: ctx.thinkingLevel,
              parentModel: model
                ? Object.freeze({ provider: model.provider, id: model.id })
                : undefined,
              messages: args.inherit_context
                ? structuredClone(ctx.sessionManager.buildSessionProjection().messages)
                : undefined,
            } as const;
          } catch (error) {
            return { kind: "failed", error } as const;
          }
        });
        const { wait, ...submission } = args;
        const wait_ms = wait ? MODEL_WAIT_MAX_MS : 0;
        const view = await controller.submitPrepared(
          `tool:agent_spawn:${callIdDigest(id)}`,
          submission,
          (input): SubmitRequest =>
            controller.validateObservationEntry(() => {
              bound.assertPrepared(ctx, signal);
              if (capture.kind === "existing" || controller.findAgent(input.agent))
                throw new OrchestrationError("AGENT_EXISTS", {
                  agent: input.agent,
                  key: "agent",
                  resolution: AGENT_EXISTS_RESOLUTION,
                });
              if (capture.kind === "failed") throw capture.error;
              const { parentThinking, parentModel, messages } = capture;
              const after = afterRuns(input.agent, input.after);
              const role = input.role;
              if (!Object.hasOwn(roles, role))
                throw new OrchestrationError("INVALID_ROLE", {
                  key: "role",
                  allowed: Object.keys(roles),
                });
              // The raw and execution validators have already checked these fields.
              const raw = input as Record<string, unknown>;
              const routeValues = Object.fromEntries(
                routeFields
                  .filter((name) => Object.hasOwn(raw, name))
                  .map((name) => [name, raw[name]]),
              );
              const prepared = options.prepareSpawn({
                role,
                fields: routeValues,
                parentThinking,
                parentModel,
                ctx,
                cwd: bound.cwd,
              });
              if (
                discardNativePromise(prepared) ||
                (prepared && typeof prepared === "object" && "then" in prepared)
              )
                throw new OrchestrationError("ASYNC_PREPARE");
              if (!prepared || typeof prepared !== "object" || Array.isArray(prepared))
                throw new OrchestrationError("INVALID_AGENT_SPEC");
              const { context_snapshot: _hostSnapshot, ...fields } = prepared;
              const spec: SpawnAgentSpec = fields;
              if (spec.role !== role || spec.cwd !== bound.cwd)
                throw new OrchestrationError("INVALID_AGENT_SPEC");
              if (messages) {
                try {
                  spec.context_snapshot = textSnapshot(messages);
                } catch {
                  throw new OrchestrationError("CONTEXT_SNAPSHOT_TOO_LARGE");
                }
              }
              return {
                prompt: input.prompt,
                description: input.label,
                name: input.agent,
                ...(input.max_turns === undefined ? {} : { max_turns: input.max_turns }),
                ...(after ? { after } : {}),
                spec,
              };
            }),
          { signal },
        );
        return publish(
          { kind: "action", run_id: view.run_id, action: { type: "agent_spawn" }, wait_ms },
          ctx,
          signal,
        );
      },
    );
  return [
    ...(Object.keys(roles).length ? [defineSpawn()] : []),
    bound.define(
      "agent_run",
      agentRunDescriptionFor(routeFields),
      runSchema,
      async (args, ctx, id, signal) => {
        const target = controller.findAgent(args.agent);
        const { wait, ...submission } = args;
        const wait_ms = wait ? MODEL_WAIT_MAX_MS : 0;
        const view = await controller.submitPrepared(
          `tool:agent_run:${callIdDigest(id)}`,
          submission,
          (input): SubmitRequest =>
            controller.validateObservationEntry(() => {
              bound.assertPrepared(ctx, signal);
              if (!target) throw notFound(input.agent);
              const latest = controller.view(lookup.find(input.agent).run_id);
              if (!terminal(latest.status))
                throw new OrchestrationError("AGENT_BUSY", {
                  agent: input.agent,
                  resolution:
                    "Add to its running task with agent_send, or agent_wait for it first.",
                });
              if (latest.has_question)
                throw new OrchestrationError("PENDING_QUESTION", {
                  agent: input.agent,
                  resolution:
                    "Read its question_id with agent_wait or agent_read, then answer with agent_answer.",
                });
              const after = afterRuns(input.agent, input.after);
              return {
                resume: target.agent_id,
                prompt: input.prompt,
                description: input.label,
                ...(input.max_turns === undefined ? {} : { max_turns: input.max_turns }),
                ...(after ? { after } : {}),
              };
            }),
          { signal, settle: target && { agent_id: target.agent_id } },
        );
        return publish(
          { kind: "action", run_id: view.run_id, action: { type: "agent_run" }, wait_ms },
          ctx,
          signal,
        );
      },
    ),
    bound.define(
      "agent_send",
      agentSendDescription,
      sendSchema,
      async ({ agent, message, wait }, ctx, id, signal) => {
        const { delivery, view } = await address(agent, (agentId) =>
          controller.send(`tool:agent_send:${callIdDigest(id)}`, agentId, message, {
            signal,
            deferIfUpdates: true,
            prepare: () =>
              controller.validateObservationEntry(() => bound.assertPrepared(ctx, signal)),
          }),
        );
        if (delivery === "updates_pending")
          return publish({ kind: "unsent", run_id: view.run_id }, ctx, signal);
        return publish(
          {
            kind: "action",
            run_id: view.run_id,
            action: { type: "agent_send", delivery },
            wait_ms: wait ? MODEL_WAIT_MAX_MS : 0,
          },
          ctx,
          signal,
        );
      },
    ),
    bound.define(
      "agent_answer",
      agentAnswerDescription,
      answerSchema,
      async ({ agent, question_id, answer, wait }, ctx, id, signal) => {
        const view = await address(agent, (agentId) =>
          controller.answer(`tool:agent_answer:${callIdDigest(id)}`, agentId, question_id, answer, {
            signal,
            prepare: () =>
              controller.validateObservationEntry(() => bound.assertPrepared(ctx, signal)),
          }),
        );
        return publish(
          {
            kind: "action",
            run_id: view.run_id,
            action: { type: "agent_answer" },
            wait_ms: wait ? MODEL_WAIT_MAX_MS : 0,
          },
          ctx,
          signal,
        );
      },
    ),
  ];
}

function registerObservationTools(
  bound: ParentToolBinding,
  publish: Publish,
  lookup: AgentLookup,
): ToolDefinition<TSchema, undefined, unknown>[] {
  const { find } = lookup;
  return [
    bound.define(
      "agent_wait",
      agentWaitDescription,
      waitSchema,
      ({ agents, mode = "all", timeout_sec = MODEL_WAIT_MAX_MS / 1000 }, ctx, _id, signal) => {
        const agent_ids = agents
          ? [...new Set(agents)].map((name) => find(name, "agents").agent_id)
          : undefined;
        return publish(
          { kind: "wait", ...(agent_ids ? { agent_ids } : {}), mode, wait_ms: timeout_sec * 1000 },
          ctx,
          signal,
        );
      },
    ),
    bound.define(
      "agent_read",
      agentReadDescription,
      readSchema,
      ({ agent, task, cursor, max_chars = 16384 }, ctx, _id, signal) =>
        publish(
          { kind: "read", agent_id: find(agent).agent_id, task, cursor, max_chars },
          ctx,
          signal,
        ),
    ),
  ];
}

function registerLifecycleTools(
  bound: ParentToolBinding,
  controller: OwnerController<AgentToolSpec>,
  lookup: AgentLookup,
  spawnFields?: SpawnFields,
): ToolDefinition<TSchema, undefined, unknown>[] {
  const { find, nameOf } = lookup;
  return [
    bound.define("agent_stop", agentStopDescription, agentOnlySchema, ({ agent }, ctx, id) => {
      const key = callIdDigest(id);
      let requests = stopRequests.get(controller);
      const prior = requests?.get(key);
      if (prior) {
        if (prior.agent !== agent) throw new OrchestrationError("REQUEST_CONFLICT");
        return bound.independent(ctx, () => taskReply(controller.view(prior.run_id), nameOf));
      }
      if (requests && requests.size >= STOP_REQUEST_LIMIT)
        throw new OrchestrationError("STOP_REQUEST_LIMIT", {
          error: "This Owner reached its stop request limit.",
          resolution:
            "Use the host Stop action if available; do not kill the Agent or retry blindly.",
        });
      const { run_id } = find(agent);
      if (!requests) {
        requests = new Map<string, StopTarget>();
        stopRequests.set(controller, requests);
      }
      // Bind before stop and packing: a throw cannot erase the target
      // or make retrying the effect safe.
      requests.set(key, { agent, run_id });
      const { snapshot } = controller.stop(run_id);
      return bound.independent(ctx, () => taskReply(snapshot, nameOf));
    }),
    bound.define("agent_kill", agentKillDescription, agentOnlySchema, async ({ agent }, ctx) => {
      const target = find(agent);
      const { state } = await controller.kill(target.agent_id);
      return bound.independent(ctx, () => ({
        agent,
        agent_status: state,
        label: taskMetadata(controller.view(target.run_id)).label,
        ...(state === "exiting"
          ? { resolution: "Release unconfirmed; check residency with agent_list." }
          : state === "cleanup_uncertain"
            ? { resolution: "Cleanup unconfirmed; tell the user, do not retry." }
            : {}),
      }));
    }),
    bound.define("agent_list", agentListDescription, listSchema, (_args, ctx) =>
      bound.independent(ctx, () => {
        const views = controller.listAgents(),
          live = views.filter((view) => view.resident);
        const released = views.filter((view) => !view.resident).map((view) => view.name);
        const addressed = (view: RunView<AgentToolSpec>) =>
          controller.view(controller.findAgent(view.name)?.run_id ?? view.run_id);
        return {
          agents: live.map((view) => agentRow(addressed(view), nameOf, spawnFields?.row)),
          ...(released.length ? { released: released.slice(-RELEASED_SHOWN) } : {}),
          ...(released.length > RELEASED_SHOWN
            ? { released_omitted: released.length - RELEASED_SHOWN }
            : {}),
        };
      }),
    ),
  ];
}

/** Explicit host assembly; the general-purpose core may have a larger resident
 * cap, but the model adapter must preserve every bound row within sixteen. */
export function createOwnerTools<Spec extends AgentToolSpec>(
  options: OwnerToolsOptions<Spec>,
): ToolDefinition<TSchema, undefined, unknown>[] {
  const { controller } = options;
  const bound = bindParentToolContext(controller, options);
  // Captured by the tool actions, which cannot run before assembly succeeds.
  const publish: Publish = (request, ctx, signal) =>
    publisher.publishModelResult(request, { validate: () => bound.assertCurrent(ctx), signal });
  const tools = controller.validateObservationEntry(() => {
    // Keep membership fixed for the lifetime of this advertised spawn schema.
    const roles = Object.fromEntries(Object.entries(options.roles));
    const lookup = agentLookup(controller);
    return [
      ...registerAdmissionTools(bound, publish, controller, options, roles, lookup),
      ...registerObservationTools(bound, publish, lookup),
      ...registerLifecycleTools(bound, controller, lookup, options.spawnFields),
    ];
  });
  // Last assembly step, before any tool is exposed. This lifetime opt-in also
  // protects against incompatible work admitted through other core callers.
  const publisher = controller.bindModelCommunication();
  return tools;
}
