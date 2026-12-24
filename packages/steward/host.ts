import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { openHearthSession, reserveParentForHost, type HearthHost } from "../hearth/index.ts";
import { createStewardRouter } from "./router.ts";
import { readStewardSessionOptions } from "./runtime/delegation-settings.ts";
import { workGuideline } from "./settings/delegation.ts";

export { createStewardRouter };

/** `no_roles`: no roles configured. Otherwise `off` means delegation starts
 * Off, and `no_routes` means every role needs a tool outside `supportedTools`.
 * Only `open` gives the host an Owner to shut down. */
export type StewardSession =
  | { state: "no_roles" | "off" | "no_routes" }
  | {
      state: "open";
      tools: readonly ToolDefinition<TSchema, undefined, unknown>[];
      /** Seal calls immediately. Only `closed: true` confirms release; a timeout ends the wait. */
      shutdown(timeoutMs?: number): Promise<{ closed: boolean }>;
    };

/** Explicit host integration with Steward's saved roles and preset routing.
 * Reserves this parent session ID against plugin delegation for this Pi
 * runtime, even on rejection or a return without an Owner. Reads one
 * alehouse.yaml snapshot. Supply either `sdk` or `openChild`; import
 * `createPiChildOpener` and the child types from `@pi-alehouse/hearth`.
 * The host reserves names, registers and activates the returned tools only on
 * this parent, and confirms shutdown before releasing or replacing it. */
export async function openStewardSession(
  ctx: ExtensionContext,
  host: HearthHost,
): Promise<StewardSession> {
  reserveParentForHost(ctx);
  const saved = readStewardSessionOptions(ctx);
  if (saved.state !== "configured") return { state: saved.state };
  if (!saved.settings.enabled) return { state: "off" };
  const session = await openHearthSession(
    ctx,
    {
      ...saved.options,
      router: createStewardRouter(saved.settings),
      policy: { guideline: () => workGuideline(saved.settings.modes, saved.settings.mode) },
    },
    host,
  );
  if (session.state !== "open")
    return { state: session.state === "no_roles" ? "no_roles" : "no_routes" };
  return { state: "open", tools: session.tools, shutdown: session.shutdown };
}
