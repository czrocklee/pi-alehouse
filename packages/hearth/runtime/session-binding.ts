import type { UsageLedger } from "../core/usage-ledger.ts";
import type { HearthPolicy } from "./session.ts";

/** Internal runtime hooks that link an open Hearth session to `bindAgentTools`.
 * Not part of `@pi-alehouse/hearth` or cross-copy shared state; stored under
 * an own enumerable symbol so `{ ...session, shutdown }` preserves it cleanly. */
export interface SessionRuntimeBinding {
  readonly hasActiveWork: () => boolean;
  /** Stops every unsettled Run as the user and waits up to `timeoutMs` for
   * them to settle. True only when no work is left active. The Owner stays
   * open. */
  readonly stopActiveWork: (timeoutMs: number) => Promise<boolean>;
  /** True while closing a child session is unconfirmed: still in progress,
   * or failed. Settled Runs alone do not make leaving safe. */
  readonly cleanupUnconfirmed: () => boolean;
  readonly drainUsage: () => UsageLedger | undefined;
  readonly returnUsage: (ledger: UsageLedger | undefined) => void;
  readonly hasOutstandingCommunication: () => boolean;
  readonly policy?: HearthPolicy;
}

const SESSION_BINDING: unique symbol = Symbol("pi-alehouse:hearth:session-binding");

export type BoundSession = { readonly [SESSION_BINDING]: SessionRuntimeBinding };

export function attachSessionBinding<T extends object>(
  session: T,
  binding: SessionRuntimeBinding,
): T & BoundSession {
  return Object.assign(session, { [SESSION_BINDING]: binding });
}

export function readSessionBinding(session: BoundSession): SessionRuntimeBinding | undefined {
  return Object.hasOwn(session, SESSION_BINDING) ? session[SESSION_BINDING] : undefined;
}
