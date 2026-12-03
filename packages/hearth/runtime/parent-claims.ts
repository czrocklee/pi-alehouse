import { randomUUID } from "node:crypto";
import { closeLease } from "../core/owner-controller.ts";
import { OrchestrationError, type OwnerLease } from "../core/ports.ts";

// Pi can reload an extension while a child is draining, and separately packed
// copies of this module must agree. Keep only IDs here, never sessions, tools
// or authority. Separate processes do not share these maps. The key literals
// are compatibility contracts: do not rename them.
const parentsKey = Symbol.for("pi-alehouse:hearth:open-parents:v1");
const reservedKey = Symbol.for("pi-alehouse:hearth:host-reserved-parents:v1");
const waitersKey = Symbol.for("pi-alehouse:hearth:parent-release-waiters:v1");

const runtime = globalThis as unknown as Record<symbol, unknown>;
function slot<T>(key: symbol, create: () => T): T {
  return (runtime[key] ??= create()) as T;
}
const parents = () => slot(parentsKey, () => new Map<string, string>());
const reserved = () => slot(reservedKey, () => new Set<string>());
const waiters = () => slot(waitersKey, () => new Map<string, Set<() => void>>());

function released(parentId: string): void {
  const pending = waiters().get(parentId);
  if (!pending) return;
  waiters().delete(parentId);
  for (const wake of pending) {
    try {
      wake();
    } catch {
      // A waiter cannot block release notification for the others.
    }
  }
}

/** An explicit host intends to own this parent. The mark outlives a failed
 * open for the rest of this JavaScript runtime, so plugin delegation never fills
 * in for a host that could not bind its guards. */
export function markParentHostReserved(parentId: string): void {
  reserved().add(parentId);
}

export function isParentHostReserved(parentId: string): boolean {
  return reserved().has(parentId);
}

export function isParentClaimed(parentId: string): boolean {
  return parents().has(parentId);
}

/** Resolve once no Owner holds this parent in this runtime. */
export function whenParentReleased(parentId: string, signal?: AbortSignal): Promise<void> {
  if (!parents().has(parentId)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const set = waiters().get(parentId) ?? new Set<() => void>();
    waiters().set(parentId, set);
    const abort = () => {
      set.delete(wake);
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Wait aborted"));
    };
    const wake = () => {
      signal?.removeEventListener("abort", abort);
      resolve();
    };
    set.add(wake);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
  });
}

/** One in-memory Owner per parent session ID in this runtime, optionally
 * combined with a host lease. Reject only when no acquisition remains outstanding. */
export async function claimParent(
  parentId: string,
  acquireLease?: (parentSessionId: string) => OwnerLease | Promise<OwnerLease>,
  receiver?: object,
): Promise<OwnerLease> {
  const claims = parents();
  if (claims.has(parentId)) throw new OrchestrationError("OWNER_LOCKED");
  const token = randomUUID();
  claims.set(parentId, token); // Reserve before invoking any async host hook.
  let external: OwnerLease | undefined;
  try {
    if (acquireLease !== undefined) {
      external = await acquireLease.call(receiver, parentId);
      if (!external) throw new OrchestrationError("INVALID_OWNER_LEASE");
    }
  } catch (error) {
    // No lease was transferred. The host owns any provisional cleanup.
    claims.delete(parentId);
    released(parentId);
    throw error;
  }
  return {
    get owner_id() {
      return external ? external.owner_id : parentId;
    },
    get generation() {
      return external ? external.generation : token;
    },
    assertHeld() {
      if (claims.get(parentId) !== token) throw new OrchestrationError("STALE_OWNER_CONTEXT");
      return external?.assertHeld(); // Hearth requires a synchronous, result-free check.
    },
    close() {
      if (claims.get(parentId) !== token) return;
      if (external) closeLease(external);
      claims.delete(parentId); // Only after Hearth drains and any external close succeeds.
      released(parentId);
    },
  };
}
