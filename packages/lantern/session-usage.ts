import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import { attributeUsage, type UsageTotals } from "../../src/shared/usage-attribution.mjs";
import { usageWarnings, type UsageWarnings } from "../../src/shared/usage-figures.mjs";

export type UsageSum = UsageTotals & UsageWarnings;

/** One row of the Cost panel: what a single model, or one of the buckets below,
 * spent across the whole session. */
export type ModelUsage = UsageSum & { key: string };
export type SessionUsage = { rows: ModelUsage[]; total: UsageSum };

/** Usage no assistant message of this session claims. `tools` is what an
 * extension put on a tool result -- Pi fills that for no built-in tool, so it
 * means a third-party extension (or a session persisted before delegated
 * child usage became session usage entries) billing its parent through a bare
 * Usage with no model on it; a backend that names its models gets rows
 * instead and only the remainder lands here. Pi's
 * `/session` lumps these two together as "Tools/summaries"; they answer
 * different questions, so they stay apart. */
export const TOOL_USAGE_KEY = "tools";
export const SUMMARY_USAGE_KEY = "main · compact/summaries";

function newTotals(): UsageSum {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function addTotals(totals: UsageSum, other: UsageTotals, warnings: UsageWarnings): void {
  totals.input += other.input;
  totals.output += other.output;
  totals.cacheRead += other.cacheRead;
  totals.cacheWrite += other.cacheWrite;
  totals.cost += other.cost;
  if (warnings.costPartial) totals.costPartial = true;
  if (warnings.promptPartial) totals.promptPartial = true;
  if (warnings.cacheReadPartial) totals.cacheReadPartial = true;
  if (warnings.outputPartial) totals.outputPartial = true;
}

const tokenCount = (totals: UsageTotals): number =>
  totals.input + totals.output + totals.cacheRead + totals.cacheWrite;

const hasAmount = (totals: UsageTotals): boolean => totals.cost > 0 || tokenCount(totals) > 0;

/** Sum Pi's flat charges in journal order. Regrouping or sorting model shares
 * before addition can change the last displayed decimal of a cost or floor. */
function accrueEntries(
  byKey: Map<string, UsageSum>,
  total: UsageSum,
  entries: readonly SessionEntry[],
): void {
  const bucket = (key: string): UsageSum => {
    const existing = byKey.get(key);
    if (existing) return existing;
    const totals = newTotals();
    byKey.set(key, totals);
    return totals;
  };
  const addUsage = (usage: Usage | undefined, model?: string): void => {
    if (!usage) return;
    const { rows, totals, partial } = attributeUsage(usage, model, TOOL_USAGE_KEY);
    const warnings = usageWarnings(partial);
    addTotals(total, totals, warnings);
    for (const row of rows) addTotals(bucket(row.model), row, warnings);
  };

  for (const entry of entries) {
    if (entry.type === "message" && entry.message.role === "assistant") {
      // A router alias is not a model: bill the one that answered, when known.
      const message = entry.message;
      const model = message.responseModel ?? message.model;
      addUsage(message.usage, `${message.provider}/${model}`);
    } else if (entry.type === "message" && entry.message.role === "toolResult") {
      addUsage(entry.message.usage);
    } else if (entry.type === "usage") {
      // SDK cache warming and Hearth's child usage (and future kinds) are
      // independently billed usage, not a conversation message or a second
      // copy of tool/summary usage.
      addUsage(entry.usage, `${entry.provider}/${entry.model}`);
    } else if (entry.type === "compaction" || entry.type === "branch_summary") {
      addUsage(entry.usage, SUMMARY_USAGE_KEY);
    }
  }
}

function usageRows(byKey: Map<string, UsageSum>, total: UsageSum): ModelUsage[] {
  const rows = [...byKey]
    .map(([key, totals]) => ({ key, ...totals }))
    .filter((row) => hasAmount(row) || row.costPartial || row.promptPartial || row.outputPartial)
    .sort((a, b) => b.cost - a.cost || tokenCount(b) - tokenCount(a) || a.key.localeCompare(b.key));
  // A lone row doubles as Total, even when a split left a sub-epsilon remainder.
  if (rows.length === 1) rows[0]!.cost = total.cost;
  return rows;
}

type SessionStamp = { id: string; leaf: string | null; count?: number };
export type SessionSource = { manager: ExtensionContext["sessionManager"]; stamp?: SessionStamp };
export type ContextSource = SessionSource & { key?: string };

/** Public branch identity; count is an optional FULL journal revision. A leaf
 * identifies immutable branch context, not all billed/abandoned entries. */
function sessionStamp(manager: ExtensionContext["sessionManager"]): SessionStamp | undefined {
  try {
    const id = manager.getSessionId?.();
    const leaf = manager.getLeafId?.();
    // Public on SessionManager, but optional/not in every host's read-only
    // extension view. Never reach into fileEntries/byId to synthesize it.
    const count = (manager as typeof manager & { getEntryCount?: () => number }).getEntryCount?.();
    if (typeof id !== "string" || !id || !(leaf === null || typeof leaf === "string"))
      return undefined;
    return {
      id,
      leaf,
      ...(typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? { count } : {}),
    };
  } catch {
    return undefined;
  }
}

export function sessionSource(ctx: ExtensionContext): SessionSource {
  const manager = ctx.sessionManager;
  return { manager, stamp: sessionStamp(manager) };
}

/** Presentation-only memo, including valid undefined results (no route). An
 * unavailable public key NEVER reuses data. Each consumer owns its own memo. */
export function presentationMemo<T>() {
  let cached: { manager: SessionSource["manager"]; key: string; value: T } | undefined;
  return {
    read(source: ContextSource, collect: () => T, key = source.key): T {
      if (key === undefined) return collect();
      if (cached?.manager === source.manager && cached.key === key) return cached.value;
      const value = collect();
      cached = { manager: source.manager, key, value };
      return value;
    },
    clear() {
      cached = undefined;
    },
  };
}

/** Full-session accounting, not a branch projection. A parent walk is usable
 * only when it accounts for EVERY newly appended entry; otherwise rebuild from
 * all entries, including abandoned branches. No SDK-owned arrays are retained. */
export function usageReader(): (source: SessionSource) => SessionUsage {
  let manager: ExtensionContext["sessionManager"] | undefined;
  let identity: string | undefined;
  let count: number | undefined;
  let snapshot: SessionUsage = { rows: [], total: newTotals() };
  const seen = new Set<string>();
  const byKey = new Map<string, UsageSum>();
  return (source) => {
    const { stamp } = source;
    const sameSession = manager === source.manager && identity === stamp?.id;
    let added: SessionEntry[] | undefined;
    // Without a reliable full-journal revision, A → unobserved paid B → A
    // cannot be detected from the leaf. Read all usage freshly in that case.
    if (sameSession && stamp?.count !== undefined && count !== undefined && stamp.count >= count) {
      const delta = stamp.count - count;
      if (delta === 0) return snapshot; // Tree navigation never subtracts session usage.
      if (typeof source.manager.getEntry === "function") {
        try {
          const pending: SessionEntry[] = [];
          let id = stamp.leaf;
          while (id && !seen.has(id) && pending.length < delta) {
            const entry = source.manager.getEntry(id);
            if (!entry || entry.id !== id) break;
            pending.push(entry);
            id = entry.parentId;
          }
          if (pending.length === delta && (id === null || (id !== undefined && seen.has(id)))) {
            added = pending.reverse();
          }
        } catch {
          /* Unknown traversal: use the complete public entry list. */
        }
      }
    }
    const total = added ? { ...snapshot.total } : newTotals();
    if (!added) {
      added = source.manager.getEntries();
      byKey.clear();
      seen.clear();
    }
    accrueEntries(byKey, total, added);
    // Only a full-journal revision allows the next read to use this index.
    if (stamp?.count !== undefined) for (const entry of added) seen.add(entry.id);
    snapshot = { rows: usageRows(byKey, total), total };
    manager = source.manager;
    identity = stamp?.id;
    count = stamp?.count;
    return snapshot;
  };
}

export { cacheHitRate } from "../../src/shared/usage-figures.mjs";
