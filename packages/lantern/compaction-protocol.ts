import { types } from "node:util";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { summaryOutputTokens } from "./compaction-progress.ts";

export const COMPACTION_PROGRESS = "pi-alehouse:lantern:compaction-progress:v1";
const ATTEMPT = "pi-alehouse:lantern:compaction-attempt:v1";

/** Other extensions own these objects. Read data fields without invoking their code. */
function field(raw: unknown, key: string): unknown {
  if (!raw || typeof raw !== "object" || types.isProxy(raw)) return;
  const prototype: unknown = Object.getPrototypeOf(raw);
  if (prototype === Object.prototype || prototype === null)
    return Object.getOwnPropertyDescriptor(raw, key)?.value;
}

function text(value: unknown): value is string {
  return typeof value === "string" && value.length <= 1024 && value.trim().length > 0;
}

export function readProgress(raw: unknown, sessionId: string) {
  if (field(raw, "sessionId") !== sessionId) return;
  const signal = field(raw, "signal");
  const attemptId = field(raw, "attemptId");
  if (
    !text(attemptId) ||
    types.isProxy(signal) ||
    !(signal instanceof AbortSignal) ||
    signal.aborted
  )
    return;
  const kind = field(raw, "kind");
  if (kind === "fallback" && !Object.hasOwn(raw as object, "target"))
    return { kind, signal, attemptId } as const;
  if (kind !== "start") return;
  const target = field(raw, "target");
  const provider = field(target, "provider");
  const id = field(target, "id");
  const api = field(target, "api");
  const thinkingLevel = field(target, "thinkingLevel");
  if (text(provider) && text(id) && text(api) && text(thinkingLevel))
    return { kind, signal, attemptId, target: { provider, id, api, thinkingLevel } } as const;
}

/** Pi 1.10.0 reports the first matching summary text across all branches, not
 * necessarily the entry just saved. Other hooks can also append non-summary entries. */
export function savedOutputTokens(
  branch: readonly SessionEntry[] | undefined,
  beforeLeaf: string | null | undefined,
  fromExtension: boolean,
  attemptId: string | undefined,
): number | undefined {
  if (!branch || !beforeLeaf || fromExtension !== (attemptId !== undefined)) return;
  let saved: Extract<SessionEntry, { type: "compaction" }> | undefined;
  for (let i = branch.length - 1; i >= 0; i--) {
    const entry = branch[i]!;
    if (entry.id === beforeLeaf) {
      if (!saved || saved.fromHook !== fromExtension) return;
      if (fromExtension && field(saved.details, ATTEMPT) !== attemptId) return;
      return summaryOutputTokens(saved);
    }
    if (entry.type === "compaction") {
      if (saved) return; // More than one new checkpoint: the timing is ambiguous.
      saved = entry;
    }
  }
}
