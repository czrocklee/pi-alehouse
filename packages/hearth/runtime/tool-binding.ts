import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { UsageLedger } from "../core/usage-ledger.ts";
import { registerCompactionReminder } from "./compaction-reminder.ts";
import { isParentClaimed, isParentHostReserved, whenParentReleased } from "./parent-claims.ts";
import { readSessionBinding, type SessionRuntimeBinding } from "./session-binding.ts";
import type { HearthPolicy, HearthSession, OpenHearthSession } from "./session.ts";
import { hostUsage } from "./tool-usage.ts";

type ParentTool = OpenHearthSession["tools"][number];
type ToolInfo = ReturnType<ExtensionAPI["getAllTools"]>[number];

/** A Hearth session result or an opener that chose to stay off. */
export type AgentToolsOpenResult = HearthSession | { readonly state: "off" };

const SPAWN = "agent_spawn";
const unconfirmed = "Delegation is disabled; Owner cleanup could not be confirmed.";
/** How long leaving waits for stopped Runs to settle. */
const LEAVE_STOP_MS = 10_000;
const sameTools = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((name, index) => name === b[index]);

function notify(ctx: ExtensionContext, message: string, level: "info" | "warning" = "warning") {
  try {
    ctx.ui.notify(message, level);
  } catch {
    // The UI may already be stale. Never publish underlying errors here.
  }
}

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error ? error.code : undefined;

/** Bind one Owner to one Pi extension lifetime and publish its parent tools as
 * a group, without reserving registry names. Shared by plugin delegation and any
 * host that registers the tools of an open session. */
export function bindAgentTools(
  pi: ExtensionAPI,
  open: (ctx: ExtensionContext) => Promise<AgentToolsOpenResult>,
): void {
  let opening: Promise<void> | undefined;
  let owner: OpenHearthSession | undefined;
  let binding: SessionRuntimeBinding | undefined;
  let boundParentId: string | undefined;
  let closing: Promise<boolean> | undefined;
  let retry: AbortController | undefined;
  let sealed = false;
  let published = false;
  let incompleteNotice = false;
  const definitions = new Map<string, ParentTool>();
  let sourcePath: string | undefined;
  let policy: HearthPolicy | undefined;
  let unsubscribe: (() => void) | undefined;
  /** Whether the opener offers the group now. A hidden group refuses calls. */
  let offered = false;
  /** The guideline agent_spawn actually carries; a failed update is retried. */
  let publishedGuideline: string | undefined;
  let policyNotice = false;

  // Pi projects the winning schema in both getAllTools and prepareLoadout.
  // A fresh schema object distinguishes the wrapper even if a peer uses the
  // original schema. Use Pi's source metadata too when viewing the registry.
  const ownsSchema = ({ name, parameters }: { name: string; parameters: unknown }) =>
    parameters !== undefined && definitions.get(name)?.parameters === parameters;
  const owns = (info: ToolInfo) =>
    ownsSchema(info) && (sourcePath === undefined || sourcePath === info.sourceInfo.path);
  const activeMembers = () => {
    const active = new Set(pi.getActiveTools());
    return pi.getAllTools().filter((tool) => active.has(tool.name) && owns(tool)).length;
  };
  const ownedNames = () =>
    new Set(
      pi
        .getAllTools()
        .filter(owns)
        .map(({ name }) => name),
    );
  /** A peer took one of our names: the group can never be complete again. */
  const replaced = () => {
    const ours = ownedNames();
    return [...definitions.keys()].some((name) => !ours.has(name));
  };

  function withdraw(): void {
    if (definitions.size === 0) return;
    try {
      const ours = ownedNames();
      const active = pi.getActiveTools();
      const remaining = active.filter((name) => !ours.has(name));
      if (remaining.length !== active.length) pi.setActiveTools(remaining);
    } catch {
      // Pi has no public unregistration API. A wrapper stays sealed even if withdrawal fails.
    }
  }

  function close(ctx: ExtensionContext): Promise<boolean> {
    sealed = true;
    retry?.abort();
    try {
      unsubscribe?.();
    } catch {
      // A sealed binding ignores later notifications anyway.
    }
    unsubscribe = undefined;
    return (closing ??= Promise.resolve()
      .then(async () => {
        withdraw();
        await opening;
        if (!owner) return true;
        try {
          if ((await owner.shutdown()).closed === true) {
            owner = undefined;
            binding = undefined;
            boundParentId = undefined;
            return true;
          }
        } catch {
          // An exception, like a timed-out observation, is not evidence of closure.
        }
        notify(ctx, unconfirmed);
        return false;
      })
      .finally(() => {
        // A later lifecycle request can observe a drain that has since finished.
        closing = undefined;
      }));
  }

  /** The whole group must be active to execute. Deactivating members is a
   * reversible presentation choice: hide the rest and refuse, keeping accepted
   * work. A peer replacing a member is permanent: close the Owner. */
  function reconcile(ctx: ExtensionContext): boolean {
    if (sealed || !published) return false;
    try {
      if (replaced()) {
        close(ctx).catch(() => notify(ctx, unconfirmed));
        notify(ctx, "An agent_* tool was replaced by another extension; delegation is closed.");
        return false;
      }
      const active = activeMembers();
      if (!offered) {
        // Pi may have reactivated a member, for example from a --tools allowlist.
        if (active > 0) withdraw();
        return false;
      }
      if (active === definitions.size) {
        incompleteNotice = false;
        return true;
      }
      if (active === 0) return false;
    } catch {
      // A stale or unreadable registry cannot confirm the complete group.
    }
    withdraw();
    if (!incompleteNotice) {
      incompleteNotice = true;
      notify(ctx, "The agent_* tools are unavailable unless all of them are enabled together.");
    }
    return false;
  }

  /** Apply the opener's current policy. Pi announces the changed tools and
   * guideline to the model on its next request. A failed update is retried on
   * the next notification or agent start. */
  function present(ctx: ExtensionContext): void {
    if (sealed || !published || !policy) return;
    try {
      const wanted = policy.offered?.() ?? offered;
      if (!wanted) {
        offered = false;
        withdraw();
      }
      const spawn = definitions.get(SPAWN);
      if (policy.guideline && spawn) {
        const guideline = policy.guideline();
        if (guideline !== publishedGuideline) {
          const active = pi.getActiveTools();
          const previous = publishedGuideline;
          publishedGuideline = guideline;
          try {
            // Refresh Pi's cached guidance using the same definition and schema.
            pi.registerTool(spawn);
          } catch (error) {
            publishedGuideline = previous;
            throw error;
          }
          // A registry refresh can reactivate allowlisted tools.
          if (!sameTools(pi.getActiveTools(), active)) pi.setActiveTools(active);
        }
      }
      if (wanted && !offered) {
        offered = true;
        try {
          pi.setActiveTools([...new Set([...pi.getActiveTools(), ...definitions.keys()])]);
          if (activeMembers() !== definitions.size)
            throw new Error("Parent tools not active in Pi");
        } catch (error) {
          offered = false;
          withdraw();
          throw error;
        }
      }
      policyNotice = false;
    } catch {
      if (!policyNotice) {
        policyNotice = true;
        notify(ctx, "Delegation could not update its tools; it will retry before the next turn.");
      }
    }
  }

  async function publish(ctx: ExtensionContext): Promise<void> {
    if (sealed || !owner || published) return;
    try {
      binding = readSessionBinding(owner);
      if (!binding) throw new Error("Missing Hearth session binding");
      policy = binding.policy;
      const names = owner.tools.map(({ name }) => name);
      const visible = new Set(pi.getAllTools().map(({ name }) => name));
      if (
        !names.length ||
        new Set(names).size !== names.length ||
        names.some((name) => visible.has(name))
      )
        throw new Error("Parent tool group cannot be registered");

      publishedGuideline = policy?.guideline?.();
      for (const tool of owner.tools) {
        const prepareArguments = tool.prepareArguments;
        definitions.set(tool.name, {
          ...tool,
          parameters: { ...tool.parameters },
          defaultActive: false,
          // Pi's explicit allowlist can reactivate tools on any registry refresh.
          get exposure() {
            return offered && !sealed ? (tool.exposure ?? "direct") : "hidden";
          },
          get promptGuidelines() {
            if (tool.name !== SPAWN || !policy?.guideline) return tool.promptGuidelines;
            return publishedGuideline === undefined ? undefined : [publishedGuideline];
          },
          ...(prepareArguments && {
            prepareArguments(args: unknown) {
              if (sealed || !published || !offered) throw new Error("Parent tools unavailable");
              return prepareArguments.call(tool, args);
            },
          }),
          prepareLoadout(loadout) {
            if (
              sealed ||
              !offered ||
              loadout.declared.filter(ownsSchema).length !== definitions.size
            )
              return { hiddenDeclarations: [tool.name] };
            return tool.prepareLoadout?.(loadout);
          },
          execute(...args) {
            if (!reconcile(args[4])) return Promise.reject(new Error("Parent tools unavailable"));
            return tool.execute(...args);
          },
        });
      }
      for (const definition of definitions.values()) {
        if (sealed) return;
        if (pi.getAllTools().some(({ name }) => name === definition.name))
          throw new Error("Parent tool name collision");
        pi.registerTool(definition);
        sourcePath ??= pi.getAllTools().find(ownsSchema)?.sourceInfo.path;
      }
      if (sealed) return;
      if (pi.getAllTools().filter(owns).length !== definitions.size)
        throw new Error("Parent tools filtered by Pi");
      offered = policy?.offered?.() ?? true;
      if (offered) {
        pi.setActiveTools([...new Set([...pi.getActiveTools(), ...names])]);
        if (sealed) return;
        if (activeMembers() !== definitions.size) throw new Error("Parent tools not active in Pi");
      } else withdraw();
      published = true;
      if (policy?.subscribe) {
        unsubscribe = policy.subscribe(() => present(ctx));
        // Catch up with a change made while the group was being registered.
        present(ctx);
      }
    } catch {
      const cleanup = close(ctx);
      notify(ctx, "Delegation could not publish its complete tool set and is disabled.");
      await cleanup;
    }
  }

  async function attempt(ctx: ExtensionContext): Promise<void> {
    if (sealed) return;
    try {
      const result = await open(ctx);
      if (result.state === "open") {
        owner = result;
        try {
          boundParentId = ctx.sessionManager.getSessionId();
        } catch {
          boundParentId = undefined;
        }
      }
    } catch (error) {
      const code = codeOf(error);
      let parentId: string | undefined;
      try {
        parentId = ctx.sessionManager.getSessionId();
      } catch {
        // A stale context cannot be waited for.
      }
      if (code === "HOST_RESERVED") {
        // A host that holds the parent is working as intended. One that
        // reserved it without an Owner failed; say why no tools appear.
        if (parentId !== undefined && !isParentClaimed(parentId))
          notify(
            ctx,
            "A delegation host reserved this session but did not open; plugin delegation stays off.",
          );
        return;
      }
      if (code === "OWNER_LOCKED") {
        // An explicit host owns this parent: never retry, publish or touch its tools.
        if (parentId === undefined || isParentHostReserved(parentId)) return;
        // Otherwise an earlier Owner of this session (for example before /reload)
        // is still draining in this runtime. Open once it releases the parent.
        notify(
          ctx,
          "Delegation will start once this session's previous Owner finishes closing.",
          "info",
        );
        const waiting = new AbortController();
        retry = waiting;
        whenParentReleased(parentId, waiting.signal)
          .then(async () => {
            if (sealed || waiting.signal.aborted) return;
            await (opening = attempt(ctx));
            await publish(ctx);
            if (published) notify(ctx, "Delegation is available.", "info");
          })
          .catch(() => undefined);
        return;
      }
      notify(ctx, "Delegation could not open for this session.");
    }
  }

  // Pi dispatches this after all session_start handlers. Give explicit hosts
  // the first chance to acquire the Owner and publish tools for this parent.
  pi.on("resources_discover", async (_event, ctx) => {
    if (sealed) return;
    await (opening ??= attempt(ctx));
    await publish(ctx);
  });

  pi.on("before_agent_start", (_event, ctx) => {
    // Pi may have reactivated a named tool on registry refresh.
    if (sealed) withdraw();
    else {
      present(ctx);
      reconcile(ctx);
    }
  });

  // Pi adds the usage of calls a tool made through ctx.executeTool() to that
  // tool's own result with a sum that keeps only the standard fields. Child
  // usage on either result would lose its per-model rows and partial markers,
  // so it waits for a result Pi stores as returned.
  /** Nested call → the model-issued call it runs under. */
  const issuedBy = new Map<string, string>();
  /** Model-issued calls whose results Pi will add nested usage to. */
  const summed = new Set<string>();
  pi.on("tool_execution_start", (event) => {
    const { parentToolCallId: parent } = event;
    if (parent !== undefined) issuedBy.set(event.toolCallId, issuedBy.get(parent) ?? parent);
  });
  pi.on("tool_execution_end", (event) => {
    const { parentToolCallId: parent } = event;
    if (parent === undefined) return;
    const issued = issuedBy.get(event.toolCallId) ?? issuedBy.get(parent) ?? parent;
    issuedBy.delete(event.toolCallId);
    // The result after every tool_result handler: what Pi will add.
    if ((event.result as { usage?: unknown } | undefined)?.usage) summed.add(issued);
  });
  pi.on("agent_end", () => {
    issuedBy.clear();
    summed.clear();
  });

  // A tool result's usage is Pi's only seam for usage from sessions it cannot
  // see, so settled child usage rides out on the next tool result Pi stores
  // as returned. Returning usage alone is safe: Pi merges it into a copy of
  // the event.
  pi.on("tool_result", (event) => {
    if (event.parentToolCallId !== undefined) return undefined;
    if (summed.delete(event.toolCallId)) return undefined;
    const current = binding;
    if (!current) return undefined;
    let child: UsageLedger | undefined;
    try {
      child = current.drainUsage();
    } catch {
      return undefined;
    }
    if (!child) return undefined;
    try {
      return { usage: hostUsage(child, event.usage) };
    } catch {
      try {
        current.returnUsage(child);
      } catch {
        // A closed Owner cannot take the ledger back; it was never reported.
      }
      return undefined;
    }
  });

  registerCompactionReminder(pi, (ctx) =>
    !sealed &&
    owner &&
    binding &&
    boundParentId !== undefined &&
    ctx.sessionManager.getSessionId() === boundParentId
      ? binding
      : undefined,
  );

  /** The user's answer, or false when they cannot be asked. */
  const ask = async (
    ctx: ExtensionContext,
    title: string,
    message: string,
    refusal: string,
  ): Promise<boolean> => {
    if (!ctx.hasUI) {
      notify(ctx, refusal);
      return false;
    }
    try {
      return await ctx.ui.confirm(title, message);
    } catch {
      return false;
    }
  };
  /** An unreadable state counts as the unsafe one. */
  const holds = (read: () => boolean | undefined): boolean => {
    try {
      return read() ?? true;
    } catch {
      return true;
    }
  };

  // Leaving with unsettled Runs or unconfirmed child cleanup needs the user's
  // decision, before Pi replaces the session. Another handler may still cancel
  // this replacement, so a confirmed leave only stops the work; the Owner
  // stays open until session_shutdown, which Pi emits only when it replaces
  // the session.
  const beforeReplacement = async (_event: unknown, ctx: ExtensionContext) => {
    if (!owner) return undefined;
    const hadActiveWork = holds(() => binding?.hasActiveWork());
    if (hadActiveWork) {
      const stop = await ask(
        ctx,
        "Stop delegated work?",
        "Agents are still working in this session. Stop them? The session stays if cleanup is still unconfirmed.",
        "Agents are still working in this session; stop them or wait before leaving.",
      );
      if (!stop) return { cancel: true };
      let stopped = false;
      try {
        stopped = (await binding?.stopActiveWork(LEAVE_STOP_MS)) ?? false;
      } catch {
        // An unconfirmed stop keeps the session.
      }
      if (!stopped) {
        notify(
          ctx,
          "Agents did not stop in time; this session stays. Stop them in Agent Detail or wait.",
        );
        return { cancel: true };
      }
    }
    if (!holds(() => binding?.cleanupUnconfirmed())) return undefined;
    // Do not put a second confirmation behind the first one's Enter key.
    if (hadActiveWork) {
      notify(
        ctx,
        "Delegated work stopped, but child session cleanup is still unconfirmed. This session stays. Retry the same session action to decide whether to leave anyway.",
      );
      return { cancel: true };
    }
    const leave = await ask(
      ctx,
      "Leave without confirmed cleanup?",
      "Closing an Agent's child session is not confirmed, so it may still be running. Leave anyway?",
      "Closing an Agent's child session is not confirmed; this session stays.",
    );
    return leave ? undefined : { cancel: true };
  };
  pi.on("session_before_switch", beforeReplacement);
  pi.on("session_before_fork", beforeReplacement);
  pi.on("session_shutdown", async (_event, ctx) => {
    // Pi waits for the handler, but shutdown itself is not a veto.
    await close(ctx);
  });
}
