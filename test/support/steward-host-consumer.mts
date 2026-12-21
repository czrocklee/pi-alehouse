// Compile only, against the installed preview packages and their Pi peers.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  createPiChildOpener,
  type ChildOpener,
  type HearthHost,
  type PiChildHost,
} from "@pi-alehouse/hearth";
import type { OwnerControllerOptions } from "@pi-alehouse/hearth/core";
import { openStewardSession, type StewardSession } from "@pi-alehouse/steward/host";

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
