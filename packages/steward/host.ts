import type { ExtensionContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import { openHearthSession, reserveParentForHost, type HearthHost } from "../hearth/index.ts";
import { createStewardRouter } from "./router.ts";
import { readStewardSessionOptions } from "./runtime/delegation-settings.ts";
import { workGuideline } from "./settings/delegation.ts";

export { createStewardRouter };

/** `off`: the settings start delegation off, and a host has no session switch.
 * `no_routes`: every role needs a tool this host's binding does not supply.
 * Neither opens an Owner. */
export type StewardSession =
  | { state: "no_roles" | "off" | "no_routes" }
  | {
      state: "open";
      tools: readonly ToolDefinition<TSchema, undefined, unknown>[];
      /** Stop new calls immediately. A false result is not confirmed resource release. */
      shutdown(timeoutMs?: number): Promise<{ closed: boolean }>;
    };

/** Explicit host integration with Steward's saved roles and preset routing.
 * Reads one alehouse.yaml snapshot and opens a Hearth session for this parent.
 * `host` is Hearth's binding (`HearthHost`); import `createPiChildOpener` and
 * the child types from `@pi-alehouse/hearth`. The host reserves names,
 * registers the returned tools on this parent, and shuts down the handle
 * before releasing or replacing it. */
export async function openStewardSession(
  ctx: ExtensionContext,
  host: HearthHost,
): Promise<StewardSession> {
  // Even a failed open below keeps plugin delegation away from this parent.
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
