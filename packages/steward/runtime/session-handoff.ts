import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { SessionChoices } from "./session-routing.ts";

type NewSessionOptions = Parameters<ExtensionCommandContext["newSession"]>[0];

/** Steward's session handoff, shared by every Steward instance in this Pi
 * process. Another extension's command, such as a `/clear`, starts a new
 * session that keeps this session's delegation choices with
 * `globalThis[Symbol.for("pi-alehouse:steward:session-handoff:v1")]?.newSession(ctx, options)`,
 * and calls `ctx.newSession(options)` itself when Steward is not loaded. */
export interface SessionHandoff {
  /** `ctx.newSession(options)`, keeping the choices of `ctx`'s session when it
   * has an open Owner. Only the session it starts can take them, and only
   * while it starts. */
  newSession(
    ctx: ExtensionCommandContext,
    options?: NewSessionOptions,
  ): Promise<{ cancelled: boolean }>;
}

/** What Steward instances share behind the handoff. */
interface HandoffState {
  /** Each open Owner's choices, by its session ID. */
  readonly offered: Map<string, () => SessionChoices>;
  /** Choices on their way to a starting session, by its session ID. */
  readonly carried: Map<string, SessionChoices>;
}

const HANDOFF = Symbol.for("pi-alehouse:steward:session-handoff:v1");
const STATE = Symbol.for("pi-alehouse:steward:session-choices:v1");

function state(): HandoffState {
  const scope = globalThis as { [STATE]?: HandoffState };
  return (scope[STATE] ??= { offered: new Map(), carried: new Map() });
}

/** Whether `choices` change anything. */
const empty = (choices: SessionChoices) =>
  choices.enabled === undefined &&
  choices.mode === undefined &&
  choices.preset === undefined &&
  Object.keys(choices.slots).length === 0;

async function newSession(
  ctx: ExtensionCommandContext,
  options: NewSessionOptions = {},
): Promise<{ cancelled: boolean }> {
  const { offered, carried } = state();
  // Pi closes this session's Owner before the new one opens: take the
  // choices now. Only the new session, by its ID, receives them.
  const choices = offered.get(ctx.sessionManager.getSessionId())?.();
  if (!choices || empty(choices)) return ctx.newSession(options);
  let to: string | undefined;
  try {
    return await ctx.newSession({
      ...options,
      // Pi runs this on the new session before binding its extensions, whose
      // Owner takes the choices as it opens, before this call returns.
      setup: async (manager) => {
        await options.setup?.(manager);
        to = manager.getSessionId();
        carried.set(to, choices);
      },
    });
  } finally {
    if (to !== undefined) carried.delete(to);
  }
}

/** This process's handoff; Steward installs it when it loads. */
export function sessionHandoff(): SessionHandoff {
  const scope = globalThis as { [HANDOFF]?: SessionHandoff };
  return (scope[HANDOFF] ??= Object.freeze({ newSession }));
}

/** Offer an open Owner's choices to a new session started from `session`.
 * Returns the withdrawal, for when that Owner closes. */
export function offerSessionChoices(session: string, choices: () => SessionChoices): () => void {
  const { offered } = state();
  offered.set(session, choices);
  return () => {
    if (offered.get(session) === choices) offered.delete(session);
  };
}

/** The choices carried to `session`, once. */
export function takeCarriedChoices(session: string): SessionChoices | undefined {
  const { carried } = state();
  const choices = carried.get(session);
  carried.delete(session);
  return choices;
}
