// Compile only, against the installed preview packages and their Pi peers.
import type {
  ExtensionAPI,
  ExtensionContext,
  ExtensionFactory,
} from "@earendil-works/pi-coding-agent";
import {
  createPiChildOpener,
  type ChildOpener,
  type HearthHost,
  type openHearthSession,
  type openPluginSession,
  type PiChildHost,
} from "@pi-alehouse/hearth";
import type { OwnerControllerOptions } from "@pi-alehouse/hearth/core";
import steward from "@pi-alehouse/steward";
import { openStewardSession, type StewardSession } from "@pi-alehouse/steward/host";

// Assignment alone would also accept a zero-argument declaration.
export const plugin: ExtensionFactory = (pi) => steward(pi);
// @ts-expect-error The Pi API is required, not optional.
steward();
// @ts-expect-error An empty object is not a Pi API.
steward({});

export async function runWithDelegation(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  sdk: PiChildHost,
  acquireLease: (parentSessionId: string) => Promise<OwnerControllerOptions["owner"]>,
  runParent: () => Promise<void>,
) {
  const openChild: ChildOpener = createPiChildOpener(ctx, sdk);
  const host: HearthHost = { openChild, acquireLease };
  const session: StewardSession = await openStewardSession(ctx, host);
  if (session.state !== "open") return runParent();
  try {
    for (const tool of session.tools) pi.registerTool(tool);
    await runParent();
  } finally {
    const { closed }: { closed: boolean } = await session.shutdown();
    if (!closed) throw new Error("Keep parent guards active: shutdown unconfirmed");
  }
}

// Test assignability directly: an unrelated call-site error must not count
// as proof that the host rejects two bindings.
type Accepts<T> = T extends Parameters<typeof openStewardSession>[1] ? true : false;
export const sdkOnly: Accepts<{ sdk: PiChildHost }> = true;
export const bothBindings: Accepts<{ sdk: PiChildHost; openChild: ChildOpener }> = false;

// Plain keyof on a union would miss a leak confined to one session state.
type SessionKeys<T> = T extends unknown ? keyof T : never;
type HasToolIssues<T> = "toolIssues" extends SessionKeys<T> ? true : false;
type HostResult = Awaited<ReturnType<typeof openHearthSession>>;
type PluginResult = Awaited<ReturnType<typeof openPluginSession>>;
export const hostIssues: HasToolIssues<HostResult> = false;
export const emptyPluginIssues: HasToolIssues<PluginResult & { state: "no_roles" }> = false;
export const filteredPluginIssues: HasToolIssues<PluginResult & { state: "no_routes" }> = true;
export const openPluginIssues: HasToolIssues<PluginResult & { state: "open" }> = true;
