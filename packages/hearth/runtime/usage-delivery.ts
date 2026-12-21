import type { ExtensionAPI, ExtensionContext, UsageRecord } from "@earendil-works/pi-coding-agent";
import type { Usage } from "@earendil-works/pi-ai";
import {
  emptyLedger,
  totalOf,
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

/** The bill-wide completeness annotation from the session-file attribution
 * contract: Lantern reads `alehousePartial` off any usage it accounts and
 * carries the warning to the row, so an unpriced component keeps saying
 * "cost is a floor". */
type ReportedUsage = Usage & { alehousePartial?: UsageComponent[] };

const reportedUsage = (ledger: UsageLedger, row: Record<UsageComponent, number>): ReportedUsage => {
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
  if (ledger.partial.length) usage.alehousePartial = [...ledger.partial];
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
    record: { kind: KIND, ...splitModelKey(key), usage: reportedUsage(ledger, row) },
  }));
}

type UsageJournal = Pick<ExtensionContext["sessionManager"], "getEntries">;

/** Pi 1.10.0 stores the exact fresh usage object before emitting entry_appended.
 * A listener may have moved the leaf again before throwing. Check the journal
 * only on failure; another row for the same model is not a receipt. */
const storedRow = (session: UsageJournal | undefined, record: UsageRecord): boolean => {
  try {
    return (
      session
        ?.getEntries()
        .some((entry) => entry.type === "usage" && entry.usage === record.usage) ?? false
    );
  } catch {
    return false;
  }
};

/** Append settled child charges to the parent session, outside model context.
 * The Owner retries only the undelivered suffix on its next drain. */
export function recordChildUsage(
  pi: Pick<ExtensionAPI, "appendUsage">,
  binding: Pick<SessionRuntimeBinding, "drainUsage" | "returnUsage">,
  session?: UsageJournal,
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
  let delivered = 0;
  try {
    rows = childUsageRecords(ledger);
    for (const { record } of rows) {
      pi.appendUsage(record);
      delivered++;
    }
    return;
  } catch {
    // Mapping can fail before the first append. Otherwise check the one row
    // whose append threw: the listener may have failed after storage.
    const pending = rows[delivered];
    if (pending && storedRow(session, pending.record)) delivered++;
  }
  try {
    const byModel = { ...ledger.byModel };
    for (const { key } of rows.slice(0, delivered)) delete byModel[key];
    // Every delivered row carries the warning, including the synthetic row
    // for an empty, incomplete bill. Never retry that warning on its own.
    if (Object.keys(byModel).length || (!delivered && ledger.partial.length))
      binding.returnUsage({ byModel, total: totalOf(byModel), partial: [...ledger.partial] });
  } catch {
    // A closed Owner or an unreadable ledger cannot take the remainder back.
  }
}
