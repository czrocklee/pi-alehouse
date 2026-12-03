import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import {
  AgentSession,
  createAgentSession,
  getAgentDir,
  SessionManager,
  type CreateAgentSessionResult,
  type EventBus,
  type ExtensionContext,
  type ExtensionFactory,
  type ModelRuntime,
  type ResourceLoader,
  type SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { SessionInitializationError } from "../core/ports.ts";
import {
  requireSync,
  type ChildHandle,
  type ChildOpener,
  type ChildRequest,
} from "./child-opener.ts";

export interface PiChildIdentity {
  readonly parentSessionId: string;
  readonly sessionId: string;
}

/** Optional integration checks for the original parent/child pair. Throw on failure. */
export interface PiChildLifecycle {
  /** Finish linking the allocated IDs before the child's session_start, if needed. */
  beforeBind?(binding: PiChildIdentity): void | Promise<void>;
  assertBound(binding: PiChildIdentity): void;
  /** After SDK disposal, retire and verify any remaining link, including partial setup. */
  assertReleased(binding: PiChildIdentity): void;
}

export interface PiChildResources {
  settingsManager: SettingsManager;
  /** A fresh, already loaded child loader with the required guards, literal
   * instructions and request.runGate installed last. Never the parent's loader. */
  resourceLoader: ResourceLoader;
  /** Exact host definitions not already registered by a child extension. No
   * implicit SDK built-ins. This opener adds request.communicationTools itself. */
  tools: readonly ToolDefinition[];
}

export interface PiChildHost {
  /** Recheck a host-owned resource generation, including from the live child Run gate. */
  assertParentCurrent?: () => void;
  /** Publish child lifecycle events on this Pi bus, when requested. */
  parentEvents?: Pick<EventBus, "emit">;
  /** Optional checks supplied by the embedding for its child extensions. */
  lifecycle?: PiChildLifecycle;
  /** The parent's existing model/auth runtime; never constructed here. */
  modelRuntime: ModelRuntime;
  /** Prepare resources only, not a running session or a second lease. */
  prepare(request: ChildRequest): PiChildResources | Promise<PiChildResources>;
}

/** Child lifecycle events on the parent's Pi bus, by phase. Each goes out under
 * Hearth's name, then under pi-subagents' name with the same payload: a
 * permission plugin that links a child to its parent by that convention then
 * recognizes Hearth's children too. */
const CHILD_EVENTS = Object.freeze({
  created: ["pi-alehouse:hearth:child-session-created:v1", "subagents:child:session-created"],
  bound: ["pi-alehouse:hearth:child-bound:v1", "subagents:child:bound"],
  disposed: ["pi-alehouse:hearth:child-disposed:v1", "subagents:child:disposed"],
} as const);

/** Tools a Pi child never gets: MCP stays with the parent. */
const EXCLUDED_CHILD_TOOLS = Object.freeze([
  "mcp__*",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);

export function isExcludedChildTool(name: string): boolean {
  return name.startsWith("mcp__") || EXCLUDED_CHILD_TOOLS.includes(name);
}

// A loader can acquire a new runtime on reload; neither it nor a mutable
// settings manager may be handed to a second child, even after disposal.
const usedChildResources = new WeakSet<object>();

type Loaded = ReturnType<ResourceLoader["getExtensions"]>;

function diagnostic(error: unknown): string {
  try {
    return String(error).slice(0, 512);
  } catch {
    return "Unprintable child failure";
  }
}

function checkSync(result: unknown, operation: string): void {
  requireSync(result, `${operation} must return synchronous undefined`);
}

/** Capture one Pi parent context and verify its live physical model route on demand. */
export function capturePiParentRoute(ctx: ExtensionContext) {
  const parent = ctx.sessionManager;
  const parentSessionId = parent.getSessionId();
  const parentFile = parent.getSessionFile();
  const cwd = ctx.cwd;
  const registry = ctx.modelRegistry;
  const projectTrusted = ctx.isProjectTrusted();
  const agentDir = resolve(getAgentDir());
  return {
    parentSessionId,
    parentFile,
    cwd,
    registry,
    projectTrusted,
    agentDir,
    selectModel(
      request: Pick<
        ChildRequest,
        "parentSessionId" | "cwd" | "projectTrusted" | "provider" | "model" | "thinking"
      >,
    ) {
      if (
        ctx.sessionManager !== parent ||
        parent.getSessionId() !== parentSessionId ||
        parent.getSessionFile() !== parentFile ||
        ctx.modelRegistry !== registry ||
        ctx.cwd !== cwd ||
        ctx.isProjectTrusted() !== projectTrusted ||
        resolve(getAgentDir()) !== agentDir ||
        request.parentSessionId !== parentSessionId ||
        request.cwd !== cwd ||
        request.projectTrusted !== projectTrusted
      )
        throw new Error("Pi child parent context changed");
      const matches = registry
        .getAll()
        .filter(({ provider, id }) => provider === request.provider && id === request.model);
      const model = matches.length === 1 ? matches[0] : undefined;
      if (!model || model.api === "pi-virtual")
        throw new Error("Pi child physical model unavailable");
      const thinking = getSupportedThinkingLevels(model).find(
        (level) => level === request.thinking,
      );
      if (thinking === undefined) throw new Error("Pi child thinking level unavailable");
      return { model, thinking };
    },
  };
}

/** Only retire a runtime we proved belongs to this unopened child. A marker
 * in the wrong position still identifies it for rollback, not for use. */
function withPreparedLoader<T>(
  { resourceLoader, settingsManager }: PiChildResources,
  marker: string,
  witness: () => undefined,
  configure: (loaded: Loaded) => T,
): T {
  let owned: Loaded["runtime"] | undefined;
  try {
    const loaded = resourceLoader.getExtensions();
    const { extensions, runtime } = loaded;
    if (
      usedChildResources.has(resourceLoader) ||
      usedChildResources.has(runtime) ||
      !extensions.some((ext) => ext.messageRenderers.get(marker) === witness)
    )
      throw new Error("Pi child requires a fresh loader with its Run gate last");
    runtime.assertActive();
    // Pi documents createContext as throwing before binding. Never invalidate
    // an already bound runtime, even on its first use here.
    let bound = true;
    try {
      runtime.createContext();
    } catch {
      bound = false;
    }
    if (bound) throw new Error("Pi child loader was already bound");
    owned = runtime;
    usedChildResources.add(resourceLoader);
    usedChildResources.add(runtime);
    if (extensions.at(-1)?.messageRenderers.get(marker) !== witness)
      throw new Error("Pi child requires a fresh loader with its Run gate last");
    if (!settingsManager || usedChildResources.has(settingsManager))
      throw new Error("Pi child requires fresh loader and settings resources");
    usedChildResources.add(settingsManager);
    if (loaded.errors.length) throw new Error("Pi child extension load failed");
    // Pi flushes these into the shared model runtime before session_start.
    if (
      runtime.pendingProviderRegistrations.length ||
      runtime.pendingNativeProviderRegistrations.length ||
      runtime.pendingVirtualModelRegistrations.length
    )
      throw new Error("Pi child extensions must not register model providers");
    return configure(loaded);
  } catch (error) {
    if (!owned)
      throw new SessionInitializationError(error, new Error("Child loader ownership unconfirmed"));
    try {
      owned.invalidate();
    } catch (cleanup) {
      throw new SessionInitializationError(error, cleanup);
    }
    throw error;
  }
}

function toolBindings(
  request: ChildRequest,
  extensions: ReturnType<ResourceLoader["getExtensions"]>["extensions"],
  provided: readonly ToolDefinition[],
) {
  const requested = new Set(request.tools);
  const definitions = new Map<string, ToolDefinition>();
  const add = (def: ToolDefinition) => {
    if (!requested.has(def.name) || definitions.has(def.name) || typeof def.execute !== "function")
      throw new Error(`Unexpected or duplicate Pi child tool: ${def.name}`);
    definitions.set(def.name, def);
  };
  for (const def of provided) add(def);
  for (const def of request.communicationTools) add(def);
  for (const extension of extensions) {
    // Unrequested tools from host guard/resource extensions are not activated.
    for (const name of requested) {
      const registered = extension.tools.get(name);
      if (registered) add(registered.definition);
    }
  }
  for (const name of requested)
    if (!definitions.has(name)) throw new Error(`Host did not provide Pi child tool: ${name}`);
  return [...definitions].map(([name, definition]) => ({
    name,
    definition,
    // eslint-disable-next-line @typescript-eslint/unbound-method -- identity witness only; never invoked detached from the definition
    execute: definition.execute,
  }));
}

/** Takes ownership of a freshly constructed, not-yet-bound Pi child. */
async function bindPiChild(
  built: CreateAgentSessionResult,
  parentSessionId: string,
  parentEvents: Pick<EventBus, "emit"> | undefined,
  expectedSessionId: string,
  assertResources: () => void,
  lifecycle?: PiChildLifecycle,
): Promise<ChildHandle> {
  const binding: PiChildIdentity = Object.freeze({ parentSessionId, sessionId: expectedSessionId });
  const session = built?.session;
  if (!(session instanceof AgentSession))
    throw new SessionInitializationError(
      new Error("Child must be a Pi AgentSession"),
      new Error("No verified SDK session to clean up"),
    );

  const manager = session.sessionManager;
  const agent = session.agent;
  let runner: AgentSession["extensionRunner"] | undefined;
  let unobserve: (() => void) | undefined;
  let extensionError: string | undefined;
  let shutdownError: string | undefined;
  let bindStarted = false;
  let announceDisposed: readonly (() => void)[] = [];
  let disposing: ReturnType<ChildHandle["dispose"]> | undefined;

  const assertOwnedSession = () => {
    if (
      !parentSessionId.trim() ||
      !binding.sessionId.trim() ||
      binding.sessionId === parentSessionId ||
      session.sessionManager !== manager ||
      session.agent !== agent ||
      session.sessionId !== binding.sessionId ||
      manager.getSessionId() !== binding.sessionId
    )
      throw new Error("Child session identity is unsafe for binding or cleanup");
  };
  const assertOriginalRunner = () => {
    assertOwnedSession();
    if (
      !runner ||
      session.extensionRunner !== runner ||
      runner.createContext().sessionManager !== manager
    )
      throw new Error("Child extension runner changed");
    return runner;
  };
  const assertHealthy = () => {
    if (disposing) throw new Error("Child session is disposing");
    assertOriginalRunner();
    if (extensionError !== undefined) throw new Error(`Child extension failed: ${extensionError}`);
  };
  const assertBashExited = () => {
    // Pi's session/Agent idle waits do not cover user Bash. abortBash() only
    // signals cancellation; without the execution promise, retain the guards.
    if (session.isBashRunning !== false) throw new Error("Child SDK user Bash exit not confirmed");
  };
  const assertIdle = () => {
    assertBashExited();
    if (session.isIdle !== true || agent.signal !== undefined)
      throw new Error("Child SDK execution has not exited (not idle)");
  };
  const hasQueuedInput = () =>
    session.pendingMessageCount !== 0 || agent.hasQueuedMessages() !== false;
  const assertEmpty = () => {
    if (hasQueuedInput() || session.hasPendingBashMessages !== false)
      throw new Error("Child input queue is not empty");
  };

  const assertCurrent = () => {
    assertHealthy();
    assertResources();
    if (lifecycle) checkSync(lifecycle.assertBound(binding), "Child assertBound");
    assertHealthy();
  };
  const dispose = () => {
    // Publish before invoking SDK or host callbacks that could reenter disposal.
    return (disposing ??= Promise.resolve().then(async () => {
      let shutdownExited = false;
      const errors: string[] = [];
      try {
        const originalRunner = assertOriginalRunner();
        assertBashExited();
        // SDK abort waits for session idle; also drain its underlying Agent.
        // A rejection or an outstanding wait is not evidence of execution exit.
        await session.abort();
        assertOriginalRunner();
        assertBashExited();
        await agent.waitForIdle();
        assertOriginalRunner();
        assertIdle();
        if (hasQueuedInput()) session.clearQueue();
        assertOriginalRunner();
        assertEmpty();
        assertIdle();

        try {
          // A failed pre-bind hook never ran the extensions' session_start.
          if (bindStarted) await originalRunner.emit({ type: "session_shutdown", reason: "quit" });
          shutdownExited = true;
          if (typeof unobserve !== "function")
            errors.push("Child shutdown observation unavailable");
        } catch (error) {
          errors.push(diagnostic(error));
        }
        // dispose() invalidates the current runner and cleans the current SDK
        // session ID. Never tear down a replacement or an aliased parent.
        assertOriginalRunner();
        assertIdle();
        assertEmpty();
        checkSync(session.dispose(), "Pi child dispose");
        // A failed event never skips the other name.
        for (const announce of announceDisposed) {
          try {
            announce();
          } catch (error) {
            errors.push(diagnostic(error));
          }
        }
        if (lifecycle) checkSync(lifecycle.assertReleased(binding), "Child assertReleased");
      } catch (error) {
        errors.push(diagnostic(error));
      } finally {
        try {
          unobserve?.();
        } catch (error) {
          errors.push(diagnostic(error));
        }
        if (shutdownError !== undefined) errors.push(shutdownError);
      }
      Object.freeze(errors);
      return Object.freeze({ shutdownExited, errors });
    }));
  };

  try {
    assertOwnedSession();
    runner = session.extensionRunner;
    unobserve = runner.onError(({ error }) => {
      // Pi catches and reports hook failures. Keep one bounded diagnostic per
      // phase, never a growing list over the lifetime of a resident child.
      if (disposing) shutdownError ??= diagnostic(error);
      else extensionError ??= diagnostic(error);
    });
    if (typeof unobserve !== "function") throw new Error("Child error observation unavailable");
    assertHealthy();
    if (built.modelFallbackMessage !== undefined)
      throw new Error(`Child model fallback: ${diagnostic(built.modelFallbackMessage)}`);
    const loadErrors = built.extensionsResult?.errors;
    if (!Array.isArray(loadErrors)) throw new Error("Child extension load diagnostics missing");
    if (loadErrors.length)
      throw new Error(`Child extension load failed: ${diagnostic(loadErrors[0]?.error)}`);
    assertIdle();
    assertEmpty();

    assertResources();
    if (lifecycle?.beforeBind) {
      // This hook may acquire a resource. Wait for it to exit before binding
      // or rolling back; a rejected/still-pending setup is not a clean release.
      if ((await lifecycle.beforeBind(binding)) !== undefined)
        throw new Error("Child beforeBind must complete without a value");
      assertHealthy();
      assertResources();
      assertIdle();
      assertEmpty();
    }

    // Listeners may publish a registration before a subsequent emit failure.
    // Retire only this recorded key, even if the SDK ID later changes.
    const emit = parentEvents?.emit.bind(parentEvents);
    if (emit) {
      const disposed = Object.freeze({ sessionId: binding.sessionId });
      announceDisposed = CHILD_EVENTS.disposed.map(
        (name) => () => checkSync(emit(name, disposed), "Child disposed event"),
      );
      for (const name of CHILD_EVENTS.created)
        checkSync(emit(name, binding), "Child created event");
      assertResources(); // A synchronous listener can invalidate the parent.
    }
    // No suspension between synchronous creation notification and invoking Pi.
    assertHealthy();
    assertIdle();
    assertEmpty();
    bindStarted = true;
    await session.bindExtensions({});
    assertHealthy();
    assertIdle();
    assertEmpty();
    if (emit)
      for (const name of CHILD_EVENTS.bound) checkSync(emit(name, binding), "Child bound event");
    assertCurrent();
    assertIdle();
    assertEmpty();
    return { session, assertCurrent, dispose };
  } catch (original) {
    const { shutdownExited, errors } = await dispose();
    if (!shutdownExited || errors.length)
      throw new SessionInitializationError(
        original,
        new Error(
          [
            !shutdownExited ? "Child shutdown did not exit" : "Child cleanup failed",
            ...errors,
          ].join("; "),
        ),
      );
    throw original;
  }
}

/** Construct a real ephemeral child on an explicitly provisioned Pi host. No
 * default loader, settings manager, model runtime, tool implementation or
 * permission backend. The lifecycle broadcasts are notifications, not grants. */
export function createPiChildOpener(ctx: ExtensionContext, host: PiChildHost): ChildOpener {
  const parentRoute = capturePiParentRoute(ctx);
  if (typeof host.prepare !== "function") throw new Error("Missing Pi child resource preparer");
  const prepare = host.prepare.bind(host);
  const events = host.parentEvents;
  const modelRuntime = host.modelRuntime;
  const parentCheck = host.assertParentCurrent;
  if ("assertParentCurrent" in host && typeof parentCheck !== "function")
    throw new Error("Invalid Pi parent resource assertion");
  const assertCurrent = parentCheck?.bind(host);
  const checkHost = () => checkSync(assertCurrent?.(), "Pi parent resource assertion");
  checkHost();
  let lifecycle: PiChildLifecycle | undefined;
  if ("lifecycle" in host) {
    const hooks = host.lifecycle;
    if (typeof hooks?.assertBound !== "function" || typeof hooks.assertReleased !== "function")
      throw new Error("Pi child lifecycle requires assertBound and assertReleased");
    if ("beforeBind" in hooks && typeof hooks.beforeBind !== "function")
      throw new Error("Invalid Pi child lifecycle beforeBind");
    lifecycle = {
      beforeBind: hooks.beforeBind?.bind(hooks),
      assertBound: hooks.assertBound.bind(hooks),
      assertReleased: hooks.assertReleased.bind(hooks),
    };
  }
  if ("parentEvents" in host && typeof events?.emit !== "function")
    throw new Error("Invalid parent Pi event bus");
  if (typeof modelRuntime?.getModel !== "function")
    throw new Error("Missing host Pi model runtime");

  return async (request) => {
    const currentModel = () => {
      checkHost();
      const { model, thinking } = parentRoute.selectModel(request);
      // Runtime provenance belongs to the host; catalogue equality alone is
      // not proof. A provider may materialize fresh objects on every lookup.
      const registered = modelRuntime.getModel(model.provider, model.id);
      if (
        registered?.provider !== model.provider ||
        registered.id !== model.id ||
        registered.api !== model.api ||
        !getSupportedThinkingLevels(registered).includes(thinking)
      )
        throw new Error("Pi child runtime does not supply the parent's selected model");
      // The child's runtime owns its request metadata. With Pi's default runtime
      // the transport holds no copy of the parent provider's request headers.
      return { model: registered, thinking };
    };
    currentModel();
    // Confirm that prepare loaded THIS request's gate on the last extension
    // before giving Pi a runtime to bind. Never rebind a parent/old loader.
    const marker = `pi-alehouse:hearth:prepared-child:${randomUUID()}`;
    const witness = () => undefined;
    const runGate: ExtensionFactory = (pi) => {
      pi.registerMessageRenderer(marker, witness);
      return request.runGate(pi);
    };
    const resources = await prepare(Object.freeze({ ...request, runGate }));
    const { resourceLoader, settingsManager, tools } = resources;
    const { provided, definitions, manager, childId, model, thinking, runtime } =
      withPreparedLoader(resources, marker, witness, (loaded) => {
        const { model, thinking } = currentModel();
        if (settingsManager.isProjectTrusted() !== parentRoute.projectTrusted)
          throw new Error("Pi child settings have different project trust");
        if (!request.childSkills && resourceLoader.getSkills().skills.length)
          throw new Error("Pi child skills were not disabled");
        const provided = [...tools];
        const definitions = toolBindings(request, loaded.extensions, provided);
        const manager = SessionManager.inMemory(parentRoute.cwd, {
          parentSession: parentRoute.parentFile,
        });
        return {
          provided,
          definitions,
          manager,
          childId: manager.getSessionId(),
          model,
          thinking,
          runtime: loaded.runtime,
        };
      });
    const built = await createAgentSession({
      cwd: parentRoute.cwd,
      agentDir: parentRoute.agentDir,
      modelRuntime,
      model,
      thinkingLevel: thinking,
      settingsManager,
      resourceLoader,
      sessionManager: manager,
      tools: [...request.tools],
      customTools: [...provided, ...request.communicationTools],
      excludeTools: [...EXCLUDED_CHILD_TOOLS],
    }).catch((error: unknown) => {
      // The SDK did not return a session that we can inspect or shut down.
      throw new SessionInitializationError(
        error,
        new Error("Pi child construction did not return a handle"),
      );
    });
    return bindPiChild(
      built,
      parentRoute.parentSessionId,
      events,
      childId,
      () => {
        currentModel();
        if (built.session.sessionManager !== manager) throw new Error("Pi child manager changed");
        if (
          resourceLoader.getExtensions().runtime !== runtime ||
          built.session.extensionRunner.getMessageRenderer(marker) !== witness
        )
          throw new Error("Pi child resource binding changed");
        if (!request.childSkills && resourceLoader.getSkills().skills.length)
          throw new Error("Pi child skills were not disabled");
        for (const { name, definition, execute } of definitions) {
          if (
            built.session.getToolDefinition(name) !== definition ||
            definition.execute !== execute
          )
            throw new Error(`Pi child tool implementation changed: ${name}`);
        }
      },
      lifecycle,
    );
  };
}
