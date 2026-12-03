import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  AgentSession,
  type ExtensionContext,
  type ExtensionAPI,
  type ExtensionFactory,
  type ToolDefinition,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import type { ExecutionFacts } from "../core/contracts.ts";
import { discardNativePromise } from "../core/discard-async-result.ts";
import {
  SessionInitializationError,
  type AgentSessionPort,
  type InputOrigin,
  type RunCallbacks,
} from "../core/ports.ts";
import { communicationToolNames, createCommunicationTools } from "../tools/communication-tools.ts";
import { ChildRunGate, PiAgentSessionAdapter } from "./agent-session.ts";
import { requireChildSpec } from "./child-spec.ts";
import { createChildToolRendererLookup } from "./child-tool-renderers.ts";

export interface ChildSpec {
  parentSessionId: string;
  agentId: string;
  name: string;
  role: string;
  instructions: string;
  cwd: string;
  projectTrusted: boolean;
  provider: string;
  model: string;
  thinking: string;
  /** The role's tools. Hearth adds `tell_parent` and `ask_parent` itself. */
  tools: readonly string[];
  childSkills: boolean;
}

export type ChildRequest = ChildSpec & {
  /** Install last on the actual child and bind extensions before returning. */
  runGate: ExtensionFactory;
  /** Always `tell_parent` and `ask_parent`, whose names also end `tools`. */
  communicationTools: readonly ToolDefinition[];
};

export interface ChildHandle {
  session: AgentSession;
  /** Verify the binding and protections under this child ID. Return only synchronous undefined. */
  assertCurrent(): void;
  /** Clean up the actual child and its host binding, including after a failed handoff. */
  dispose(): Promise<{ shutdownExited: boolean; errors: string[] }>;
}

/** The trusted host constructs the child, supplies the role instructions and
 * establishes its parent linkage and protections before handoff. If it throws
 * before returning a handle, it owns provisional cleanup and must throw
 * SessionInitializationError when that cleanup cannot be confirmed. */
export type ChildOpener = (request: ChildRequest) => Promise<ChildHandle>;

/** Display-only observation of one actual child, for a supervision UI. It
 * never receives the session and cannot prompt, steer or dispose the child.
 * Every hook is best effort: a throwing observer only loses its view. */
export interface HearthChildObserver {
  /** Installed with Hearth's Run gate on the actual child, before the gate's
   * own handlers, so the gate stays the last word on each event. Synchronous. */
  readonly extension?: ExtensionFactory;
  /** Which side supplied each message delivered to the child. */
  readonly recordInput?: (message: object, origin: InputOrigin) => void;
  /** A fresh lookup of the child's live tool renderers, bound after handoff.
   * Return an unbind; Hearth calls it when the child is disposed. */
  readonly bindToolRenderers?: (
    lookup: (name: string) => ToolRenderers | undefined,
  ) => (() => void) | void;
  /** A Run was handed to this child, before it can report that Run's activity. */
  readonly beginRun?: () => void;
  /** That Run's execution settled. `error` includes a Run refused before SDK work. */
  readonly endRun?: (kind: ExecutionFacts["kind"]) => void;
  /** The child's disposal was confirmed, or its handoff failed. No later hook
   * follows. An Agent whose cleanup is uncertain is never released. */
  readonly release?: () => void;
}

/** Call one synchronous observer hook. A broken observer loses its view, never
 * the child, and an async hook's later work is not awaited. */
function observe(hook: () => unknown): void {
  try {
    const result = hook();
    if (result !== undefined) discardNativePromise(result);
  } catch {
    // Observation is display only.
  }
}

function observeExtension(observer: HearthChildObserver | undefined, pi: ExtensionAPI): void {
  const extension = observer?.extension;
  if (typeof extension === "function") observe(() => extension(pi));
}

export function requireSync(result: unknown, message: string): void {
  if (result === undefined) return;
  discardNativePromise(result);
  throw new Error(message);
}

/** Open the Agent's child through the child opener, check it, and bind it to
 * Hearth's existing Run and communication adapters as the Owner's
 * AgentSessionPort. An observer's release follows confirmed disposal or any
 * failure to open, at most once. */
export async function openAgentSessionPort(
  spec: ChildSpec,
  openChild: ChildOpener,
  assertParentCurrent: () => void,
  observer?: HearthChildObserver,
): Promise<AgentSessionPort> {
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    const hook = observer?.release;
    if (typeof hook === "function") observe(() => hook.call(observer));
  };
  try {
    return await bindAgentSessionPort(spec, openChild, assertParentCurrent, observer, release);
  } catch (error) {
    release();
    throw error;
  }
}

async function bindAgentSessionPort(
  spec: ChildSpec,
  openChild: ChildOpener,
  assertParentCurrent: () => void,
  observer: HearthChildObserver | undefined,
  release: () => void,
): Promise<AgentSessionPort> {
  const checkParent = () =>
    requireSync(assertParentCurrent(), "The parent assertion must return synchronous undefined");
  checkParent();
  assert(
    !spec.tools.some((tool) => communicationToolNames.includes(tool)),
    "A role's tools never list the communication tools Hearth adds",
  );
  const admitted = { ...spec, tools: Object.freeze([...spec.tools, ...communicationToolNames]) };
  const instructions = admitted.instructions.trim();
  assert(instructions, "Child requires role instructions");
  const gate = new ChildRunGate();
  let activeRun: { callbacks: RunCallbacks; task: number } | undefined;
  const communicationTools = Object.freeze(createCommunicationTools(() => activeRun, gate));

  let installs = 0;
  let starts = 0;
  let observed: { manager: ExtensionContext["sessionManager"]; id: string } | undefined;
  // The startup context identifies the manager, not which runner has the gate.
  // Use a private runner lookup token as well: no message is sent or rendered.
  const markerName = `pi-alehouse:hearth:run-gate:${randomUUID()}`;
  const marker = () => undefined;
  const runGate: ExtensionFactory = (pi) => {
    assert(++installs === 1, "Child Run gate loaded more than once");
    pi.registerMessageRenderer(markerName, marker);
    pi.on("session_start", (_event, ctx) => {
      if (++starts === 1) {
        const manager = ctx.sessionManager;
        observed = { manager, id: manager.getSessionId() };
      }
    });
    observeExtension(observer, pi);
    return gate.extension(pi);
  };
  let unbindRenderers: (() => void) | undefined;
  const releaseObserver = () => {
    const unbind = unbindRenderers;
    unbindRenderers = undefined;
    // Display cleanup cannot change disposal.
    if (unbind) observe(unbind);
    release();
  };
  const recordInput = observer?.recordInput;

  // If opening throws, no handle has transferred. Do not guess at cleanup
  // or replace an uncertain initialization error from the host.
  const handle = await openChild(Object.freeze({ ...admitted, runGate, communicationTools }));
  let dispose: ChildHandle["dispose"] | undefined;
  try {
    const disposeChild = handle.dispose.bind(handle);
    dispose = async () => {
      const { shutdownExited, errors } = await disposeChild();
      if (
        typeof shutdownExited !== "boolean" ||
        !Array.isArray(errors) ||
        errors.some((error) => typeof error !== "string")
      )
        throw new Error("Invalid child cleanup report");
      return { shutdownExited, errors: [...errors] };
    };
    const { session } = handle;
    const checkHost = handle.assertCurrent.bind(handle);
    assert(session instanceof AgentSession, "Child must be a Pi AgentSession");
    const sessionId = session.sessionId;
    assert(
      typeof sessionId === "string" &&
        sessionId.trim().length > 0 &&
        sessionId !== admitted.parentSessionId,
      "Child requires a distinct nonempty session ID",
    );
    const runner = session.extensionRunner;
    const context = runner.createContext();
    const expected = { ...admitted, sessionId };
    const readiness = () => {
      checkParent();
      requireSync(checkHost(), "The child assertion must return synchronous undefined");
      assert(session.sessionId === sessionId, "Child session identity changed");
      assert(
        installs === 1 &&
          starts === 1 &&
          observed?.manager === session.sessionManager &&
          observed.id === sessionId &&
          session.extensionRunner === runner &&
          runner.getMessageRenderer(markerName) === marker,
        "Child Run gate did not start on the returned session",
      );
      assert(context.cwd === admitted.cwd, "Child working directory changed");
      assert(context.isProjectTrusted() === admitted.projectTrusted, "Child project trust changed");
      requireChildSpec(session, expected);
      // Instruction presence is a spec check, never a protection verdict.
      assert(session.systemPrompt.includes(instructions), "Child role instructions missing");
    };
    readiness();
    assert(session.isIdle && !session.pendingMessageCount, "Child is not idle");
    const adapter = new PiAgentSessionAdapter({
      session,
      gate,
      readiness,
      dispose,
      ...(typeof recordInput === "function" && {
        observeInput(message: object, origin: InputOrigin) {
          try {
            recordInput(message, origin);
          } catch {
            // Attribution is display only.
          }
        },
      }),
    });
    assert(adapter.session_id === sessionId, "Child session identity changed");
    const bindRenderers = observer?.bindToolRenderers;
    if (typeof bindRenderers === "function")
      try {
        const unbind = bindRenderers(createChildToolRendererLookup(session));
        if (typeof unbind === "function") unbindRenderers = unbind;
      } catch {
        // The UI falls back to its own raw tool rendering.
      }
    return {
      session_id: sessionId,
      run: async (prompt, callbacks, identity) => {
        if (activeRun) throw new Error("SESSION_NOT_IDLE");
        activeRun = { callbacks, task: identity.task };
        const beginRun = observer?.beginRun,
          endRun = observer?.endRun;
        if (typeof beginRun === "function") observe(() => beginRun.call(observer));
        let kind: ExecutionFacts["kind"] = "error";
        try {
          const facts = await adapter.run(prompt, callbacks, identity);
          kind = facts.kind;
          return facts;
        } finally {
          activeRun = undefined;
          if (typeof endRun === "function") observe(() => endRun.call(observer, kind));
        }
      },
      canInput: () => adapter.canInput(),
      steer: (...args) => adapter.steer(...args),
      stop: () => adapter.stop(),
      clearInputs: () => adapter.clearInputs(),
      // Unbind display only after confirmed disposal: a refused attempt, an
      // unconfirmed exit or a cleanup error keeps the live view of a child
      // that may still be running.
      dispose: async () => {
        const report = await adapter.dispose();
        if (report.shutdownExited && !report.errors.length) releaseObserver();
        return report;
      },
    };
  } catch (original) {
    releaseObserver();
    try {
      assert(dispose, "Child disposal unavailable");
      const { shutdownExited, errors } = await dispose();
      if (!shutdownExited || errors.length)
        throw new Error(
          [
            !shutdownExited ? "Child shutdown did not exit" : "Child cleanup failed",
            ...errors,
          ].join("; "),
          { cause: original },
        );
    } catch (cleanup) {
      throw new SessionInitializationError(original, cleanup);
    }
    throw original;
  }
}
