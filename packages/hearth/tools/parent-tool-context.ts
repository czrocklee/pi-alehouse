import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { Static, TObject, TSchema } from "typebox";
import { packIndependentCommunication, type CommunicationToolResult } from "../core/model-tools.ts";
import type { OwnerController } from "../core/owner-controller.ts";
import { OrchestrationError } from "../core/ports.ts";
import { errorReply, type ErrorNames } from "./replies.ts";
import { checkParentToolArguments, spawnFieldNames, type SpawnFields } from "./parent-schemas.ts";

export interface ParentToolBinding {
  readonly cwd: string;
  assertCurrent(ctx: ExtensionContext): void;
  assertPrepared(ctx: ExtensionContext, signal?: AbortSignal): void;
  independent(ctx: ExtensionContext, read: () => object): CommunicationToolResult;
  define<S extends TObject>(
    name: string,
    description: string,
    schema: S,
    action: (
      args: Static<S>,
      ctx: ExtensionContext,
      id: string,
      signal?: AbortSignal,
    ) => CommunicationToolResult | Promise<CommunicationToolResult>,
  ): ToolDefinition<TSchema, undefined, unknown>;
}

/** Capture the fixed parent identity once, then recheck it at entry and before
 * publication. Tool actions stay outside this binding. */
export function bindParentToolContext(
  controller: OwnerController,
  input: {
    context: ExtensionContext;
    guideline?: string;
    assertCurrent?: (context: ExtensionContext) => void;
    /** Router-contributed agent_spawn fields, validated and shown in errors. */
    spawnFields?: SpawnFields;
  },
): ParentToolBinding {
  controller.assertEffectAllowed();
  const spawnFields = input.spawnFields;
  const routeFields = spawnFieldNames(spawnFields);
  const { boundContext, identity, manager, cwd, registry } = controller.validateObservationEntry(
    () => {
      const boundContext = input.context,
        identity = controller.identity,
        manager = boundContext.sessionManager,
        cwd = boundContext.cwd;
      const registry = boundContext.modelRegistry;
      if (manager.getSessionId() !== identity.owner_id)
        throw new OrchestrationError("OWNER_CONTEXT_MISMATCH");
      return { boundContext, identity, manager, cwd, registry };
    },
  );
  const names: ErrorNames = {
    agent: (id) => controller.agentName(id),
    run: (run_id) => controller.view(run_id).name,
  };
  const toolError = (error: unknown) =>
    new Error(
      JSON.stringify(
        errorReply(
          error instanceof OrchestrationError
            ? error
            : new OrchestrationError("TOOL_ERROR", { error: String(error) }),
          names,
          routeFields,
        ),
      ),
      { cause: error },
    );
  const assertCurrent = (ctx: ExtensionContext) => {
    try {
      input.assertCurrent?.(ctx);
      // Read BOTH contexts through SDK guarded getters. Equal session IDs alone
      // do not detect reload of the same session or a captured stale closure.
      if (
        boundContext.sessionManager !== manager ||
        ctx.sessionManager !== manager ||
        manager.getSessionId() !== identity.owner_id ||
        boundContext.cwd !== cwd ||
        ctx.cwd !== cwd ||
        boundContext.modelRegistry !== registry ||
        ctx.modelRegistry !== registry ||
        controller.identity.owner_id !== identity.owner_id ||
        controller.identity.generation !== identity.generation
      )
        throw new Error();
    } catch {
      throw new OrchestrationError("STALE_OWNER_CONTEXT", {
        resolution:
          "The parent Pi context or delegation Owner changed during this call; it may or may not have been accepted. Check agent_list before repeating it.",
      });
    }
  };
  const assertPrepared = (ctx: ExtensionContext, signal?: AbortSignal) => {
    assertCurrent(ctx);
    if (signal?.aborted) throw new OrchestrationError("TOOL_INTERRUPTED");
  };
  /** Only non-observation tools use this serializer, inside their own guarded
   * projection. No communication state or presentation references are touched. */
  const independent = (ctx: ExtensionContext, read: () => object): CommunicationToolResult =>
    controller.validateObservationEntry(() => {
      assertCurrent(ctx);
      return packIndependentCommunication(read() as Record<string, unknown>);
    });
  const define: ParentToolBinding["define"] = (name, description, schema, action) => {
    const checked = (raw: unknown) => checkParentToolArguments(name, schema, raw, spawnFields);
    const guideline = name === "agent_spawn" ? input.guideline : undefined;
    return {
      name,
      label: name,
      description,
      parameters: schema,
      ...(guideline === undefined ? {} : { promptGuidelines: [guideline] }),
      prepareArguments(raw) {
        controller.assertEffectAllowed();
        try {
          return checked(raw);
        } catch (error) {
          throw toolError(error);
        }
      },
      // The synchronous facade rejects nested work before any Promise/queue or
      // callback begins. A swallowed rejection still taints the source frame.
      execute(id, raw, signal, _update, ctx) {
        controller.assertEffectAllowed();
        try {
          const args = controller.validateObservationEntry(() => {
            assertCurrent(ctx);
            return checked(raw);
          });
          if (typeof id !== "string" || !id) throw new OrchestrationError("INVALID_REQUEST_ID");
          if (name !== "agent_wait" && name !== "agent_read" && signal?.aborted)
            throw new OrchestrationError("TOOL_INTERRUPTED");
          // A published model result is already serialized and committed. Only rejection
          // conversion is allowed here: no success-side check, UI, or wrapper.
          return Promise.resolve(action(args, ctx, id, signal)).catch((error: unknown) => {
            throw toolError(error);
          });
        } catch (error) {
          return Promise.reject(toolError(error));
        }
      },
    };
  };
  return { cwd, assertCurrent, assertPrepared, independent, define };
}
