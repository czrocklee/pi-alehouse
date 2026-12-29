import { resolve } from "node:path";
import { getSupportedThinkingLevels, type Api, type Model } from "@earendil-works/pi-ai";
import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { isSettledRecord } from "../core/communication-state.ts";
import type { AgentSpec, RunView } from "../core/contracts.ts";
import { discardNativePromise } from "../core/discard-async-result.ts";
import { OwnerController, type OwnerReader } from "../core/owner-controller.ts";
import { OrchestrationError, type OwnerLease } from "../core/ports.ts";
import type { UsageLedger } from "../core/usage-ledger.ts";
import type { SpawnFields } from "../tools/parent-schemas.ts";
import { communicationToolNames } from "../tools/communication-tools.ts";
import { createOwnerTools } from "../tools/parent-tools.ts";
import { isRouteValue } from "../tools/replies.ts";
import { parentToolNames } from "../tools/tool-names.ts";
import { observe, requireDecision, requireGuideline } from "./callbacks.ts";
import {
  openAgentSessionPort,
  type HearthChildObserver,
  type ChildOpener,
} from "./child-opener.ts";
import { physicalModel } from "./child-spec.ts";
import { findChildExtensions, openPlainChild, plainChildTools } from "./plain-child.ts";
import { requestUserSteer } from "./user-steer.ts";
import { claimParent, isParentHostReserved, markParentHostReserved } from "./parent-claims.ts";
import { createPiChildOpener, type PiChildHost } from "./pi-child-opener.ts";
import { attachSessionBinding, type BoundSession } from "./session-binding.ts";

/** What an Agent of this role is told and which tools its child session gets,
 * besides the `tell_parent` and `ask_parent` every child has. Neither the role
 * ID nor its text is permission policy. */
export interface HearthRole {
  readonly description: string;
  readonly instructions: string;
  readonly tools: readonly string[];
}

/** Owner-wide limits. Omitted fields use Hearth's defaults. */
export interface HearthCapacity {
  readonly concurrencyPerProvider?: number;
  readonly byProvider?: Readonly<Record<string, number>>;
  readonly maxResidentAgents?: number;
  readonly maxQueuedRuns?: number;
}

export interface RouteRequest {
  readonly role: string;
  /** Validated values of the router's own agent_spawn fields. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Parent thinking captured with this spawn request. */
  readonly parentThinking: string | undefined;
  /** Parent model captured with this spawn request. */
  readonly parentModel: { readonly provider: string; readonly id: string } | undefined;
  /** Every model in the parent's Pi registry. Pi's model scope
   * (`enabledModels`, `--models`) does not limit it. */
  readonly models: readonly Model<Api>[];
}

export type RouteValue = string | number | boolean;

export interface Route {
  readonly provider: string;
  readonly model: string;
  readonly thinking: string;
  /** Plain values kept with the Agent's spec, such as a rating. */
  readonly fields?: Readonly<Record<string, RouteValue>>;
}

/** Model selection policy for new Agents. Hearth admits and runs them. */
export interface HearthRouter {
  /** Model-facing agent_spawn fields this router needs. */
  readonly spawnFields?: SpawnFields;
  /** Whether new Agents of this role can be routed now. Others are not offered. */
  readonly routable?: (role: string) => boolean;
  /** Synchronously choose an exact physical model and thinking level. Throw
   * an OrchestrationError with a model-facing resolution to refuse. */
  readonly route: (request: RouteRequest) => Route;
}

/** Live delegation policy for an open Hearth session. Omitted members stay
 * static: admission stays enabled, parent tools stay offered, and no guideline
 * is added to agent_spawn. */
export interface HearthPolicy {
  /** Whether the Owner admits new work now. While disabled, it refuses new
   * Agents, tasks, answers and user messages; accepted work continues.
   * Increase `revision` whenever `enabled` changes: an admission that began
   * under another revision is refused. Called without the policy receiver;
   * use a closure or bound method. Default: always enabled. */
  readonly admission?: () => { enabled: boolean; revision: number };
  /** Whether `bindAgentTools` offers the group now. Does not guard direct
   * calls to the returned tool definitions. Default: true. */
  readonly offered?: () => boolean;
  /** Organization guidance shown with agent_spawn, never authority. Read at
   * open and again after each notification. */
  readonly guideline?: () => string | undefined;
  /** Call `listener` after `offered()` or `guideline()` changes. Returns an unsubscribe. */
  readonly subscribe?: (listener: () => void) => () => void;
}

export type HearthChildBinding =
  { sdk: PiChildHost; openChild?: never } | { openChild: ChildOpener; sdk?: never };

/** The child an observer is asked about, before its session opens. */
export interface HearthChildIdentity {
  readonly agentId: string;
  readonly name: string;
  readonly role: string;
  readonly cwd: string;
  /** The role's admitted tool names, including communication tools. */
  readonly tools: readonly string[];
}

export interface HearthSessionOptions {
  readonly roles: Readonly<Record<string, HearthRole>>;
  readonly capacity?: HearthCapacity;
  /** Whether child resource loaders may expose discovered skills. Default true. */
  readonly childSkills?: boolean;
  /** Default: the parent's current model and thinking level. */
  readonly router?: HearthRouter;
  /** Live admission, visibility and agent_spawn guideline policy. Default:
   * always enabled, always offered, no extra guideline. */
  readonly policy?: HearthPolicy;
  /** Optional display observer for each actual child, such as a supervision
   * UI. Return undefined to leave a child unobserved. Never authority. */
  readonly observeChild?: (child: HearthChildIdentity) => HearthChildObserver | undefined;
  /** Display-only wake after a Run is admitted, including queued work. The
   * observer may read the roster without waiting for a parent tool result. */
  readonly onRunAdmitted?: () => void;
}

/** Each Agent's spec as projected to readers: the role and route,
 * plus the router's own plain fields. Never role instructions. */
export type HearthAgentSpec = {
  readonly role: string;
  readonly model: string;
  readonly thinking: string;
  readonly [field: string]: RouteValue;
};
export type HearthRunView = RunView<HearthAgentSpec>;
/** Read-only Owner projection. Reads never consume communication. */
export type HearthReader = OwnerReader<HearthAgentSpec>;
export type HearthStopResult = ReturnType<OwnerController<HearthAgentSpec>["stop"]>;

/** The trusted host's child binding. Hearth calls its methods with this object
 * as the receiver. */
export type HearthHost = HearthChildBinding & {
  /** Optional extra exclusion. Reject only when no acquisition remains outstanding. */
  acquireLease?: (parentSessionId: string) => OwnerLease | Promise<OwnerLease>;
  /** Role tools this binding can supply, besides the communication tools Hearth
   * adds. Roles needing others are not offered. Default: any. */
  supportedTools?: readonly string[];
};

export interface OpenHearthSession extends BoundSession {
  readonly state: "open";
  readonly tools: readonly ToolDefinition<TSchema, undefined, unknown>[];
  /** Roles offered by agent_spawn, in the supplied role map's key order. */
  readonly roles: readonly string[];
  /** Stop new calls immediately. Only `{ closed: true }` confirms resource release. */
  readonly shutdown: (timeoutMs?: number) => Promise<{ closed: boolean }>;
  /** This Owner's Agents and Runs, for a supervision UI. */
  readonly reader: HearthReader;
  /** A user Stop of one Run: cooperative stop, not confirmed exit. */
  readonly stopRun: (runId: string) => HearthStopResult;
  /** Admit one user message to one Run. Admission is not delivery. */
  readonly steerRun: (runId: string, message: string) => { accepted: true };
}

/** `no_roles`: none configured. `no_routes`: none routable with this router
 * and binding. Neither opens an Owner, acquires a lease or returns tools. */
export type HearthSession = { readonly state: "no_roles" | "no_routes" } | OpenHearthSession;

/** A role tool that prevented a routable role from being offered at plugin open. */
export type PluginToolIssue = {
  readonly role: string;
  readonly tool: string;
  readonly reason: "not_registered" | "inactive" | "parent_only";
};

type PluginSession =
  | { readonly state: "no_roles" }
  | (({ readonly state: "no_routes" } | OpenHearthSession) & {
      readonly toolIssues?: readonly PluginToolIssue[];
    });

// Core and Hearth own these names; a route field cannot claim one.
const reservedFields = new Set([
  "provider",
  "cwd",
  "role",
  "model",
  "thinking",
  "context_snapshot",
  "context_mode",
  "context_digest",
  "context_bytes",
]);

function plainRouteFields(value: unknown): Record<string, RouteValue> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new OrchestrationError("INVALID_AGENT_SPEC");
  const result: Record<string, RouteValue> = {};
  for (const [key, field] of Object.entries(value)) {
    if (reservedFields.has(key) || !/^[a-z][a-z0-9_]{0,63}$/.test(key) || !isRouteValue(field))
      throw new OrchestrationError("INVALID_AGENT_SPEC");
    result[key] = field;
  }
  return result;
}

/** Project only these admitted fields. Role instructions never enter parent tool replies. */
export function describeHearthSpec(spec: AgentSpec): HearthAgentSpec {
  const value = spec as AgentSpec & Record<string, unknown>;
  const { role, model, thinking } = value;
  if (typeof role !== "string" || typeof model !== "string" || typeof thinking !== "string")
    throw new OrchestrationError("INVALID_AGENT_SPEC");
  const extras: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value))
    if (!reservedFields.has(key)) extras[key] = field;
  return { role, model, thinking, ...plainRouteFields(extras) };
}

function validRoles(roles: unknown): Record<string, HearthRole> {
  if (!roles || typeof roles !== "object" || Array.isArray(roles))
    throw new OrchestrationError("INVALID_ROLE_DEFINITION");
  const result = Object.create(null) as Record<string, HearthRole>;
  for (const [name, role] of Object.entries(roles as Record<string, unknown>)) {
    const { description, instructions, tools } = (role ?? {}) as Partial<HearthRole>;
    if (
      typeof description !== "string" ||
      !description.trim() ||
      typeof instructions !== "string" ||
      !instructions.trim() ||
      !Array.isArray(tools) ||
      // A child never gets the parent's parent tools, and always gets the
      // communication tools without listing them.
      tools.some(
        (tool) =>
          typeof tool !== "string" ||
          parentToolNames.includes(tool) ||
          communicationToolNames.includes(tool),
      ) ||
      new Set(tools).size !== tools.length
    )
      throw new OrchestrationError("INVALID_ROLE_DEFINITION", { key: name });
    const names = tools as readonly string[];
    result[name] = Object.freeze({ description, instructions, tools: Object.freeze([...names]) });
  }
  return result;
}

/** The child opener for this host: Hearth's Pi opener for `{ sdk }`, or the
 * host's own `openChild`. */
function childOpenerFor(ctx: ExtensionContext, host: HearthChildBinding): ChildOpener {
  if (!host || typeof host !== "object") throw new OrchestrationError("INVALID_CHILD_HOST");
  const useSdk = "sdk" in host;
  const useOpener = "openChild" in host;
  if (useSdk === useOpener) throw new OrchestrationError("INVALID_CHILD_HOST");
  if (useSdk) {
    const sdk = host.sdk;
    if (!sdk || typeof sdk !== "object") throw new OrchestrationError("INVALID_CHILD_HOST");
    return createPiChildOpener(ctx, sdk);
  }
  const open = host.openChild;
  if (typeof open !== "function") throw new OrchestrationError("INVALID_CHILD_HOST");
  return open.bind(host);
}

/** Route new Agents to the parent's current model and thinking level. */
export function parentModelRouter(): HearthRouter {
  return {
    route({ parentModel, parentThinking, models }) {
      const resolution =
        "Ask the user to select a physical parent model and a thinking level it supports.";
      const model = parentModel && physicalModel(models, parentModel.provider, parentModel.id);
      if (!model) throw new OrchestrationError("ADMITTED_MODEL_UNAVAILABLE", { resolution });
      const thinking = parentThinking ?? "off";
      if (!getSupportedThinkingLevels(model).some((level) => level === thinking))
        throw new OrchestrationError("THINKING_INCOMPATIBLE", { resolution });
      return { provider: model.provider, model: model.id, thinking };
    },
  };
}

async function openSession(
  ctx: ExtensionContext,
  options: HearthSessionOptions,
  children:
    | { host: HearthHost }
    | { tools: ReturnType<typeof plainChildTools>; prepare: () => Promise<ChildOpener> },
): Promise<PluginSession> {
  const manager = ctx.sessionManager;
  const parentSessionId = manager.getSessionId();
  const registry = ctx.modelRegistry;
  const location = {
    agentDir: resolve(getAgentDir()),
    cwd: ctx.cwd,
    projectTrusted: ctx.isProjectTrusted(),
  };
  let retired = false;
  const assertParentCurrent = () => {
    // A throwing Pi context getter also means this binding cannot be confirmed.
    // Retire it once; a later context with the same session ID cannot revive it.
    try {
      if (
        !retired &&
        ctx.sessionManager === manager &&
        manager.getSessionId() === parentSessionId &&
        ctx.modelRegistry === registry &&
        ctx.cwd === location.cwd &&
        ctx.isProjectTrusted() === location.projectTrusted &&
        resolve(getAgentDir()) === location.agentDir
      )
        return;
    } catch {
      // Stale SDK contexts can throw instead of exposing the replacement.
    }
    retired = true;
    throw new OrchestrationError("STALE_OWNER_CONTEXT");
  };

  const roles = validRoles(options.roles);
  if (!Object.keys(roles).length) return { state: "no_roles" };
  const router = options.router ?? parentModelRouter();
  if (!router || typeof router.route !== "function") throw new OrchestrationError("INVALID_ROUTER");
  const host = "host" in children ? children.host : undefined;
  const supported = host?.supportedTools && new Set(host.supportedTools);
  const routable = router.routable;
  const toolIssues: PluginToolIssue[] = [];
  const offered = Object.fromEntries(
    Object.entries(roles).filter(([role, { tools }]) => {
      if (routable !== undefined && !requireDecision(routable.call(router, role), "INVALID_ROUTER"))
        return false;
      if ("host" in children) return !supported || tools.every((tool) => supported.has(tool));
      let available = true;
      for (const tool of tools) {
        const reason = children.tools.get(tool) ?? "not_registered";
        if (reason === "supported") continue;
        available = false;
        toolIssues.push({ role, tool, reason });
      }
      return available;
    }),
  );
  const diagnostics = toolIssues.length ? { toolIssues } : {};
  if (!Object.keys(offered).length) return { state: "no_routes", ...diagnostics };
  assertParentCurrent();
  // Validate an explicit host before taking its lease. Only a claimed plugin
  // Owner discovers extensions, and no child can open until we publish it.
  let openChild: ChildOpener;
  if ("host" in children) openChild = childOpenerFor(ctx, children.host);
  // Pi's model scope picks the parent's startup and cycling models; Agents
  // route to any registered model their preset names.
  const catalogue = () => registry.getAll();
  const capacity = options.capacity ?? {};
  const childSkills = options.childSkills ?? true;
  const notifyAdmission = options.onRunAdmitted;
  const policy = options.policy;
  const admission = policy?.admission;
  const owner = await OwnerController.open({
    concurrency: capacity.concurrencyPerProvider,
    concurrency_by_provider: capacity.byProvider,
    resident_limit: capacity.maxResidentAgents,
    queue_limit: capacity.maxQueuedRuns,
    ...(admission && { admission }),
    // Never enter the UI inside the Owner's synchronous transition. Observation
    // failure cannot block execution or turn an accepted Run into a failure.
    onContextChange: notifyAdmission
      ? ({ kind }) => {
          if (kind === "submit" || kind === "resume")
            queueMicrotask(() => {
              if (!retired) observe(notifyAdmission);
            });
          return undefined;
        }
      : undefined,
    describeSpec: describeHearthSpec,
    createSession: async ({ agent_id, name, spec }) => {
      const admitted = describeHearthSpec(spec);
      const definition = offered[admitted.role];
      if (!definition || spec.cwd !== location.cwd)
        throw new OrchestrationError("INVALID_AGENT_SPEC");
      // Ask only once the child will be opened: openAgentSessionPort releases it.
      const observer = observe(() =>
        options.observeChild?.(
          Object.freeze({
            agentId: agent_id,
            name,
            role: admitted.role,
            cwd: location.cwd,
            tools: Object.freeze([...definition.tools, ...communicationToolNames]),
          }),
        ),
      );
      // The model may have left Pi's registry while queued or idle.
      const assertRouteCurrent = (): void => {
        assertParentCurrent();
        // A preceding async SDK hook can outlive the lease checked at Run admission.
        owner.assertOwnerAvailable();
        const model = physicalModel(catalogue(), spec.provider, admitted.model);
        if (
          !model ||
          !getSupportedThinkingLevels(model).some((level) => level === admitted.thinking)
        )
          throw new OrchestrationError("ADMITTED_MODEL_UNAVAILABLE");
      };
      return openAgentSessionPort(
        {
          parentSessionId,
          agentId: agent_id,
          name,
          role: admitted.role,
          instructions: definition.instructions,
          cwd: location.cwd,
          projectTrusted: location.projectTrusted,
          provider: spec.provider,
          model: admitted.model,
          thinking: admitted.thinking,
          tools: definition.tools,
          childSkills,
        },
        openChild,
        assertRouteCurrent,
        observer,
      );
    },
    // Acquire last: a throwing option getter must not strand a lease before open takes it.
    owner: await claimParent(parentSessionId, host?.acquireLease, host),
  });
  const shutdown = async (timeoutMs?: number) => {
    retired = true;
    const { closed } = await owner.shutdown(timeoutMs);
    return { closed };
  };
  try {
    assertParentCurrent();
    if ("prepare" in children) {
      openChild = await children.prepare();
      assertParentCurrent();
    }
    const tools = createOwnerTools({
      controller: owner,
      context: ctx,
      roles: offered,
      guideline: requireGuideline(policy?.guideline?.()),
      spawnFields: router.spawnFields,
      assertCurrent(current) {
        assertParentCurrent();
        if (current.isProjectTrusted() !== location.projectTrusted)
          throw new OrchestrationError("STALE_OWNER_CONTEXT");
      },
      prepareSpawn({ role, fields, parentThinking, parentModel, cwd }) {
        const route = router.route(
          Object.freeze({
            role,
            fields: Object.freeze({ ...fields }),
            parentThinking,
            parentModel,
            models: Object.freeze(catalogue()),
          }),
        );
        if (
          !route ||
          discardNativePromise(route) ||
          typeof route !== "object" ||
          typeof route.provider !== "string" ||
          typeof route.model !== "string" ||
          typeof route.thinking !== "string"
        )
          throw new OrchestrationError("INVALID_AGENT_SPEC");
        return {
          ...plainRouteFields(route.fields),
          provider: route.provider,
          model: route.model,
          thinking: route.thinking,
          role,
          cwd,
        };
      },
    });
    const hasActiveWork = (): boolean => {
      const { active, queued, finalizing } = owner.stats();
      return active > 0 || queued > 0 || finalizing > 0;
    };
    const binding = {
      hasActiveWork,
      async stopActiveWork(timeoutMs: number) {
        // An Agent has at most one unsettled Run: its latest.
        const unsettled = owner
          .listAgents()
          .filter((view) => !isSettledRecord(view))
          .map(({ run_id }) => run_id);
        for (const run_id of unsettled) owner.stop(run_id, { source: "user" });
        if (unsettled.length)
          await owner.waitForRuns(unsettled, { mode: "all", timeout_ms: timeoutMs });
        return !hasActiveWork();
      },
      cleanupUnconfirmed: () => {
        const { cleanup_uncertain, cleaning } = owner.stats();
        return cleanup_uncertain || cleaning > 0;
      },
      drainUsage: () => owner.drainUsage(),
      returnUsage: (ledger: UsageLedger | undefined) => owner.returnUsage(ledger),
      hasOutstandingCommunication: () =>
        owner.validateObservationEntry(() => owner.hasOutstandingCommunication()),
      ...(policy && { policy }),
    };
    return attachSessionBinding(
      {
        state: "open" as const,
        tools,
        roles: Object.keys(offered),
        ...diagnostics,
        shutdown,
        reader: owner.reader,
        stopRun(runId: string) {
          assertParentCurrent();
          return owner.stop(runId, { source: "user" });
        },
        steerRun(runId: string, message: string) {
          assertParentCurrent();
          return requestUserSteer(owner, runId, message);
        },
      },
      binding,
    );
  } catch (error) {
    let closed: boolean;
    try {
      ({ closed } = await shutdown());
    } catch (cleanup) {
      throw new AggregateError(
        [error, cleanup],
        "Hearth session setup failed; cleanup unconfirmed",
        {
          cause: cleanup,
        },
      );
    }
    if (!closed)
      throw new Error("Hearth session setup failed; cleanup unconfirmed", { cause: error });
    throw error;
  }
}

/** Mark this parent as owned by an explicit host for the rest of this
 * runtime, before the host reads any settings. Plugin delegation then stays
 * off for it, even if the host's own open fails. openHearthSession does this too. */
export function reserveParentForHost(ctx: ExtensionContext): void {
  try {
    markParentHostReserved(ctx.sessionManager.getSessionId());
  } catch {
    throw new OrchestrationError("STALE_OWNER_CONTEXT");
  }
}

/** Explicit host integration. The host reserves names, registers the returned
 * tools on this parent and shuts the session down before replacing it. */
export async function openHearthSession(
  ctx: ExtensionContext,
  options: HearthSessionOptions,
  host: HearthHost,
): Promise<HearthSession> {
  reserveParentForHost(ctx);
  return openSession(ctx, options, { host });
}

export interface PluginSessionOptions extends HearthSessionOptions {
  /** npm package names whose extensions stay with the parent; children load
   * every other extension Pi loads here. List the delegating plugin itself so
   * a child does not delegate again. Default: none. */
  readonly parentOnlyPackages?: readonly string[];
}

/** Pi delegation: children with the parent's environment (the extensions Pi
 * loads for every session here, without `parentOnlyPackages`), the role's
 * tools and the communication tools, using the parent's model transport.
 * Refuses with HOST_RESERVED when an explicit host reserved this parent, even
 * if that host failed to open. */
export async function openPluginSession(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  { parentOnlyPackages = [], ...options }: PluginSessionOptions,
): Promise<PluginSession> {
  if (isParentHostReserved(ctx.sessionManager.getSessionId()))
    throw new OrchestrationError("HOST_RESERVED");
  const parentOnlySnapshot = [...parentOnlyPackages];
  let active = true;
  const session = await openSession(ctx, options, {
    tools: plainChildTools(pi),
    async prepare() {
      const extensions = await findChildExtensions(ctx, parentOnlySnapshot);
      return (request) =>
        openPlainChild(pi, ctx, request, {
          extensions,
          assertSessionActive() {
            if (!active) throw new Error("Plugin parent session closed");
          },
        });
    },
  });
  if (session.state !== "open") return session;
  return {
    ...session,
    shutdown(timeoutMs?: number) {
      active = false;
      return session.shutdown(timeoutMs);
    },
  };
}
