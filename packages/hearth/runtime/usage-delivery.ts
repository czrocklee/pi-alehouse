import type { ExtensionAPI, ExtensionContext, UsageRecord } from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import {
  emptyLedger,
  modelShare,
  pendingUsage,
  setModelShare,
  USAGE_COMPONENTS,
  warningScope,
  type UsageComponent,
  type UsageLedger,
} from "../core/usage-ledger.ts";
import type { SessionRuntimeBinding } from "./session-binding.ts";

/** Pi's `kind` for usage this runtime records on the parent's behalf. Pi's
 * documented example for `appendUsage`; only `cache_warm` renders a transcript
 * notice, so this adds no transcript block. */
const KIND = "subagent";
/** Ledger rows always key `${provider}/${model}` (compaction keeps the same
 * prefix), so a row without a separator can only come from a custom host's
 * validated-but-unusual port. Repeat the key on both sides rather than
 * inventing a provider split nobody reported. */
const splitModelKey = (key: string): { provider: string; model: string } => {
  const separator = key.indexOf("/");
  return separator === -1
    ? { provider: key, model: key }
    : { provider: key.slice(0, separator), model: key.slice(separator + 1) };
};

/** Missing measurements qualify the bill; an uncertain delivery qualifies
 * only the affected model. Lantern reads their union on each session row. */
type ReportedUsage = Usage & { alehousePartial?: UsageComponent[] };

const reportedUsage = (
  ledger: UsageLedger,
  key: string,
  row: Record<UsageComponent, number>,
): ReportedUsage => {
  const usage: ReportedUsage = {
    input: row.input,
    output: row.output,
    cacheRead: row.cache_read,
    cacheWrite: row.cache_write,
    totalTokens: row.input + row.output + row.cache_read + row.cache_write,
    // Only the total is ours to report; a per-component cost split nobody
    // measured would be an invented number.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: row.cost },
  };
  const warnings = warningScope(ledger);
  const own = warnings?.byModel.get(key);
  const partial = warnings
    ? USAGE_COMPONENTS.filter((part) => warnings.bill.includes(part) || own?.includes(part))
    : ledger.partial;
  if (partial.length) usage.alehousePartial = [...partial];
  return usage;
};

type ChildUsageRow = { readonly key: string; readonly record: UsageRecord };

/** One record per model, in insertion order. An attempted Run with no
 * reported figures still owes one unattributed completeness warning. */
export function childUsageRecords(ledger: UsageLedger): ChildUsageRow[] {
  const rows = Object.entries(ledger.byModel);
  if (!rows.length && ledger.partial.length) rows.push(["unknown/unknown", emptyLedger().total]);
  return rows.map(([key, row]) => ({
    key,
    record: { kind: KIND, ...splitModelKey(key), usage: reportedUsage(ledger, key, row) },
  }));
}

type UsageJournal = Pick<ExtensionContext["sessionManager"], "getEntries">;

/** Pi 1.10.0 stores the exact fresh usage object before emitting entry_appended.
 * A listener may have moved the leaf again before throwing. Check the journal
 * only on failure; another row for the same model is not a receipt. */
function checkAppend(session: UsageJournal, record: UsageRecord): "stored" | "absent" | "unknown" {
  try {
    const stored = session
      .getEntries()
      .some((entry) => entry.type === "usage" && entry.usage === record.usage);
    return stored ? "stored" : "absent";
  } catch {
    return "unknown";
  }
}

/** Append settled child charges to the parent session, outside model context.
 * The Owner retries only the undelivered suffix on its next drain. */
export function recordChildUsage(
  pi: Pick<ExtensionAPI, "appendUsage">,
  binding: Pick<SessionRuntimeBinding, "drainUsage" | "returnUsage">,
  session: UsageJournal,
): void {
  let ledger: UsageLedger | undefined;
  try {
    ledger = binding.drainUsage();
  } catch {
    // A drain that cannot run now (for example, re-entrant observation) leaves
    // the ledger with the Owner; a later drain point retries.
    return;
  }
  if (!ledger) return;
  let rows: ChildUsageRow[] = [];
  let retryFrom = 0;
  let disputed: string | undefined;
  try {
    rows = childUsageRecords(ledger);
    for (const { record } of rows) {
      pi.appendUsage(record);
      retryFrom++;
    }
    return;
  } catch {
    // Mapping can fail before the first append. Otherwise check the one row
    // whose append threw: the listener may have failed after storage.
    const pending = rows[retryFrom];
    if (pending) {
      const result = checkAppend(session, pending.record);
      if (result !== "absent") retryFrom++;
      if (result === "unknown") disputed = pending.key;
    }
  }
  try {
    const byModel = { ...ledger.byModel };
    const scope = warningScope(ledger);
    const bill = scope?.bill ?? ledger.partial;
    const warnings = new Map(scope?.byModel);
    for (const { key } of rows.slice(0, retryFrom)) {
      delete byModel[key];
      if (key !== disputed) warnings.delete(key);
    }
    if (disputed !== undefined) {
      // An unreadable receipt is not a refusal. Queue a warning after the
      // unattempted rows, never the disputed amount. Measured zeroes stand.
      const row = modelShare(ledger.byModel, disputed);
      if (row) {
        const prior = warnings.get(disputed);
        const affected = USAGE_COMPONENTS.filter((key) => row[key] > 0 || prior?.includes(key));
        if (affected.length) warnings.set(disputed, affected);
        if (affected.length || bill.length) setModelShare(byModel, disputed, emptyLedger().total);
      }
    }
    // A synthetic, unattributed warning has no model share to put back.
    if (Object.keys(byModel).length || (bill.length && (!retryFrom || disputed !== undefined)))
      binding.returnUsage(pendingUsage(byModel, bill, warnings));
  } catch {
    // A closed Owner or an unreadable ledger cannot take the remainder back.
  }
}
