import type { ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import {
  attributeUsage,
  childUsageSource,
  CHILD_TOOL_KEY,
  COMPACTION_MODEL_PREFIX,
  type UsageTotals,
} from "../../src/shared/usage-attribution.mjs";
import { usageWarnings, type UsageWarnings } from "../../src/shared/usage-figures.mjs";

export type UsageSum = UsageTotals & UsageWarnings;

/** One row of the Cost panel: what a single model, or one of the buckets below,
 * spent across the whole session. */
export type ModelUsage = UsageSum & { key: string; kind?: "model" | "bucket" | "compaction" };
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

export function bucketKey(key: string): boolean {
  return key === TOOL_USAGE_KEY || key === SUMMARY_USAGE_KEY || key === CHILD_TOOL_KEY;
}

/** An explicit model overrides the historical meaning of a reserved key. */
export function usageKind({ key, kind }: ModelUsage) {
  if (kind) return kind;
  if (bucketKey(key)) return "bucket";
  return key.startsWith(COMPACTION_MODEL_PREFIX) ? "compaction" : "model";
}

function newTotals(): UsageSum {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
}

function addTotals(totals: UsageSum, other: UsageTotals, warnings: UsageWarnings): void {
  totals.input += other.input;
  totals.output += other.output;
  totals.cacheRead += other.cacheRead;
  totals.cacheWrite += other.cacheWrite;
  totals.cost += other.cost;
  // usageWarnings only sets true flags, so a later charge cannot clear one.
  Object.assign(totals, warnings);
}

const tokenCount = (totals: UsageTotals): number =>
  totals.input + totals.output + totals.cacheRead + totals.cacheWrite;

const hasAmount = (totals: UsageTotals): boolean => totals.cost > 0 || tokenCount(totals) > 0;

/** Sum Pi's flat charges in journal order. Regrouping or sorting model shares
 * before addition can change the last displayed decimal of a cost or floor. */
function accrueEntries(
  byKey: Map<string, ModelUsage>,
  total: UsageSum,
  entries: readonly SessionEntry[],
): void {
  const addUsage = (
    usage: Usage | undefined,
    model?: string,
    origin: "model" | "bucket" | "compaction" = "model",
  ): void => {
    if (!usage) return;
    // Valid legacy shares always have nonempty names. Only a remainder gets "".
    const { rows, totals, partial } = attributeUsage(usage, model, "");
    const warnings = usageWarnings(partial);
    addTotals(total, totals, warnings);
    for (const row of rows) {
      const key = row.model || TOOL_USAGE_KEY;
      const kind = !row.model
        ? "bucket"
        : model === undefined && key.startsWith(COMPACTION_MODEL_PREFIX)
          ? "compaction"
          : origin;
      const id = `${kind}:${key}`;
      let bucket = byKey.get(id);
      if (!bucket) {
        bucket = { key, ...newTotals() };
        if (usageKind(bucket) !== kind) bucket.kind = kind;
        byKey.set(id, bucket);
      }
      addTotals(bucket, row, warnings);
    }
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
      const key = `${entry.provider}/${entry.model}`;
      const source = entry.kind === "subagent" ? childUsageSource(key, entry.usage) : "model";
      addUsage(entry.usage, key, source === "tools" ? "bucket" : source);
    } else if (entry.type === "compaction" || entry.type === "branch_summary") {
      addUsage(entry.usage, SUMMARY_USAGE_KEY, "bucket");
    }
  }
}

function usageRows(byKey: Map<string, ModelUsage>, total: UsageSum): ModelUsage[] {
  const rows = [...byKey.values()]
    .map((row) => ({ ...row }))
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

interface UsageIndex {
  manager: SessionSource["manager"];
  id: string;
  count: number;
  seen: Set<string>;
  byKey: Map<string, ModelUsage>;
  snapshot: SessionUsage;
}

/** A parent walk is usable only if it accounts for every newly appended entry,
 * including abandoned branches. Return the suffix in journal order. */
function journalSuffix(
  { manager, seen }: UsageIndex,
  leaf: string | null,
  delta: number,
): SessionEntry[] | undefined {
  if (typeof manager.getEntry !== "function") return;
  try {
    const pending: SessionEntry[] = [];
    let id = leaf;
    while (id && !seen.has(id) && pending.length < delta) {
      const entry = manager.getEntry(id);
      if (!entry || entry.id !== id) return;
      pending.push(entry);
      id = entry.parentId;
    }
    if (pending.length === delta && (id === null || (id !== undefined && seen.has(id))))
      return pending.reverse();
  } catch {
    /* Unknown traversal: use the complete public entry list. */
  }
}

/** Without a full-journal revision the leaf cannot distinguish A → paid B → A
 * from an unchanged session. Don't retain an index we can't reuse. */
export function usageReader(): (source: SessionSource) => SessionUsage {
  let cached: UsageIndex | undefined;
  return ({ manager, stamp }) => {
    let added: SessionEntry[] | undefined;
    if (cached?.manager === manager && stamp?.count !== undefined && cached.id === stamp.id) {
      const delta = stamp.count - cached.count;
      if (delta === 0) return cached.snapshot;
      if (delta > 0) added = journalSuffix(cached, stamp.leaf, delta);
    }
    const previous = added ? cached : undefined;
    const entries = added ?? manager.getEntries();
    const byKey = previous?.byKey ?? new Map<string, ModelUsage>();
    const total = previous ? { ...previous.snapshot.total } : newTotals();
    accrueEntries(byKey, total, entries);
    const snapshot = { rows: usageRows(byKey, total), total };
    if (stamp?.count !== undefined) {
      const seen = previous?.seen ?? new Set<string>();
      for (const entry of entries) seen.add(entry.id);
      cached = { manager, id: stamp.id, count: stamp.count, seen, byKey, snapshot };
    } else cached = undefined;
    return snapshot;
  };
}
