import type { AgentSession, ToolRenderers } from "@earendil-works/pi-coding-agent";
import { discardNativePromise } from "../core/discard-async-result.ts";
import { parentToolNames } from "../tools/tool-names.ts";
import { observe } from "./callbacks.ts";

/** Public read methods only; the UI never receives this or the session. */
export type ChildRendererSessionPort = Pick<AgentSession, "getToolDefinition" | "extensionRunner">;

/** Project only the display fields, validating their shapes: renderer fields
 * must be functions, the shell mode one of the two known literals. Extra
 * fields such as `execute` are omitted. Malformed display fields and empty
 * renderer objects yield undefined, never a passthrough of the source. */
function projectToolRenderers(source: unknown): ToolRenderers | undefined {
  if (typeof source !== "object" || source === null || discardNativePromise(source))
    return undefined;
  const { renderCall, renderResult, renderShell } = source as Record<string, unknown>;
  if (renderCall !== undefined && typeof renderCall !== "function") return undefined;
  if (renderResult !== undefined && typeof renderResult !== "function") return undefined;
  if (renderShell !== undefined && renderShell !== "self" && renderShell !== "default")
    return undefined;
  if (renderCall === undefined && renderResult === undefined && renderShell === undefined)
    return undefined;
  const projected: ToolRenderers = {};
  if (renderCall !== undefined) projected.renderCall = renderCall as ToolRenderers["renderCall"];
  if (renderResult !== undefined)
    projected.renderResult = renderResult as ToolRenderers["renderResult"];
  if (renderShell !== undefined) projected.renderShell = renderShell;
  return projected;
}

/** Query Pi's public renderer chain afresh, even after a miss. The UI must
 * retire the lookup when unbound: it still closes over the original session.
 * Returning only display fields does not sandbox extension renderer code. */
export function createChildToolRendererLookup(
  session: ChildRendererSessionPort,
): (name: string) => ToolRenderers | undefined {
  return (name: string): ToolRenderers | undefined => {
    if (parentToolNames.includes(name)) return undefined;
    // Keep the definition lazy: a resolver can override it or recover from a
    // missing base. If the chain itself fails, never bypass it with the base.
    const base = () => observe(() => projectToolRenderers(session.getToolDefinition(name)));
    return observe(() =>
      projectToolRenderers(session.extensionRunner.resolveToolRenderers(name, base)),
    );
  };
}
