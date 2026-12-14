import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { SessionRouting } from "./session-routing.ts";

const SESSION_PRESET = "pi-alehouse:steward:session-preset:v1";

/** Pi copies entries on fork and clone. Only this session's latest choice on
 * the active branch counts. A reset or a removed preset masks older choices. */
function branchPreset(ctx: ExtensionContext, sessionId: string): unknown {
  const branch = ctx.sessionManager.getBranch();
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.type !== "custom" || entry.customType !== SESSION_PRESET) continue;
    if (!entry.data || typeof entry.data !== "object") continue;
    const data = entry.data as Record<string, unknown>;
    if (!Object.hasOwn(data, "sessionId") || data.sessionId !== sessionId) continue;
    return Object.hasOwn(data, "preset") ? data.preset : null;
  }
  return null;
}

export interface SessionPreset {
  readonly restore: () => void;
  readonly unsubscribe: () => void;
}

/** Remember only a named default override, never a model, slot, mode or On/Off.
 * Both the command and the panel change the same routing object. */
export function bindSessionPreset(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  sessionId: string,
  routing: SessionRouting,
  handedOff: boolean,
  warn: (message: string) => void,
): SessionPreset | undefined {
  if (!routing.followsDefault) return undefined;
  const override = (name: string | undefined) =>
    name === routing.savedPreset ? null : (name ?? null);
  let last: string | null = null;
  const restore = () => {
    let preset: unknown;
    try {
      preset = branchPreset(ctx, sessionId);
    } catch {
      warn("Could not read this session's delegation preset.");
      return;
    }
    const name =
      typeof preset === "string" && routing.presets.includes(preset) ? preset : routing.savedPreset;
    // Set the baseline first: navigating the tree must not append another entry.
    last = override(name);
    if (name !== undefined) routing.usePreset(name);
  };
  const record = () => {
    const preset = override(routing.preset);
    if (preset === last) return;
    last = preset;
    try {
      pi.appendEntry(SESSION_PRESET, { sessionId, preset });
    } catch {
      warn("Could not record the delegation preset. It may not be restored on resume.");
    }
  };
  // A handoff supplied a choice in memory, not an entry in the new session.
  if (handedOff) record();
  else restore();
  return { restore, unsubscribe: routing.subscribe(record) };
}
