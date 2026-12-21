import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import {
  splitToolUsage,
  usagePartial,
  usageTotals,
  type UsageTotals,
} from "../../src/shared/usage-attribution.mjs";

/** Completeness of each displayed figure, independent of the observed amount. */
type UsageWarnings = {
  costPartial?: true;
  promptPartial?: true;
  cacheReadPartial?: true;
  outputPartial?: true;
};
export type UsageSum = UsageTotals & UsageWarnings;

/** One row of the Cost panel: what a single model, or one of the buckets below,
 * spent across the whole session. */
export type ModelUsage = UsageSum & { key: string };

/** Usage no assistant message of this session claims. `tools` is what an
 * extension put on a tool result -- Pi fills that for no built-in tool, so it
 * means a third-party extension (or a session persisted before delegated
 * child usage became session usage entries) billing its parent through a bare
 * Usage with no model on it; a backend that names its models (see
 * `splitToolUsage`) gets rows instead and only the remainder lands here. Pi's
 * `/session` lumps these two together as "Tools/summaries"; they answer
 * different questions, so they stay apart. */
export const TOOL_USAGE_KEY = "tools";
export const SUMMARY_USAGE_KEY = "main · compact/summaries";

function newTotals(): UsageSum {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function usageWarnings(usage: Usage): UsageWarnings {
  const partial = usagePartial(usage);
  const warnings: UsageWarnings = {};
  if (partial.includes("cost")) warnings.costPartial = true;
  if (partial.includes("output")) warnings.outputPartial = true;
  if (partial.includes("cache_read")) warnings.cacheReadPartial = true;
  if (warnings.cacheReadPartial || partial.includes("input") || partial.includes("cache_write"))
    warnings.promptPartial = true;
  return warnings;
}

function addTotals(totals: UsageSum, other: UsageSum, warnings: UsageWarnings = other): void {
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

/**
 * Session usage grouped by the model that actually answered, the way Pi's own
 * `/session` breakdown groups it. The footer line sums these rows rather than
 * walking the entries a second time, so the overlay can never disagree with the
 * totals the user clicked.
 */
function accrueEntries(byKey: Map<string, UsageSum>, entries: readonly SessionEntry[]): void {
  const bucket = (key: string): UsageSum => {
    const existing = byKey.get(key);
    if (existing) return existing;
    const totals = newTotals();
    byKey.set(key, totals);
    return totals;
  };
  const addUsage = (key: string, usage: Usage | undefined): void => {
    if (usage) addTotals(bucket(key), usageTotals(usage), usageWarnings(usage));
  };

  for (const entry of entries) {
    if (entry.type === "message" && entry.message.role === "assistant") {
      // A router alias is not a model: bill the one that answered, when known.
      const message = entry.message;
      const model = message.responseModel ?? message.model;
      addUsage(`${message.provider}/${model}`, message.usage);
    } else if (entry.type === "message" && entry.message.role === "toolResult") {
      const usage = entry.message.usage;
      if (!usage) continue;
      const warnings = usageWarnings(usage);
      for (const share of splitToolUsage(usage, TOOL_USAGE_KEY))
        addTotals(bucket(share.model), share, warnings);
    } else if (entry.type === "usage") {
      // SDK cache warming and Hearth's child usage (and future kinds) are
      // independently billed usage, not a conversation message or a second
      // copy of tool/summary usage.
      addUsage(`${entry.provider}/${entry.model}`, entry.usage);
    } else if (entry.type === "compaction" || entry.type === "branch_summary") {
      addUsage(SUMMARY_USAGE_KEY, entry.usage);
    }
  }
}

function usageRows(byKey: Map<string, UsageSum>): ModelUsage[] {
  return [...byKey]
    .map(([key, totals]) => ({ key, ...totals }))
    .filter((row) => hasAmount(row) || row.costPartial || row.promptPartial || row.outputPartial)
    .sort((a, b) => b.cost - a.cost || tokenCount(b) - tokenCount(a) || a.key.localeCompare(b.key));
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
export function usageReader(): (source: SessionSource) => ModelUsage[] {
  let manager: ExtensionContext["sessionManager"] | undefined;
  let identity: string | undefined;
  let count: number | undefined;
  let rows: ModelUsage[] = [];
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
      if (delta === 0) return rows; // Tree navigation never subtracts session usage.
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
    if (!added) {
      added = source.manager.getEntries();
      byKey.clear();
      seen.clear();
    }
    accrueEntries(byKey, added);
    for (const entry of added) seen.add(entry.id);
    rows = usageRows(byKey);
    manager = source.manager;
    identity = stamp?.id;
    count = stamp?.count;
    return rows;
  };
}

export function sumUsage(rows: readonly ModelUsage[]): UsageSum {
  const totals = newTotals();
  for (const row of rows) addTotals(totals, row);
  return totals;
}

/** Everything sent as prompt, cached or not. Output is not part of the rate. */
export const promptTokens = (totals: UsageTotals): number =>
  totals.input + totals.cacheRead + totals.cacheWrite;

/** No meaningful ratio without a complete, nonempty prompt count. */
export const cacheHitRate = (totals: UsageSum): number | null => {
  if (totals.promptPartial) return null;
  const prompt = promptTokens(totals);
  return prompt > 0 ? (totals.cacheRead / prompt) * 100 : null;
};
