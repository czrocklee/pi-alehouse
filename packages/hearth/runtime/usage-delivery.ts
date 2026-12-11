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

/** One record per ledger row, in insertion order, keyed for the remainder
 * split on partial delivery. An attempted Run that reported nothing has no
 * rows at all; its empty ledger still owes the completeness warning, so it
 * becomes one unattributed record rather than nothing. */
export function childUsageRecords(
  ledger: UsageLedger,
): { readonly key: string; readonly record: UsageRecord }[] {
  const rows = Object.entries(ledger.byModel).map(([key, row]) => ({
    key,
    record: {
      kind: KIND,
      ...splitModelKey(key),
      usage: reportedUsage(ledger, row),
    } satisfies UsageRecord,
  }));
  if (rows.length || !ledger.partial.length) return rows;
  return [
    {
      key: "unknown/unknown",
      record: {
        kind: KIND,
        provider: "unknown",
        model: "unknown",
        // The empty ledger's own totals: nothing was reported, so nothing
        // is invented. The core's zero row, not a second copy of it.
        usage: reportedUsage(ledger, emptyLedger().total),
      },
    },
  ];
}

/** A ledger holding only what a partial delivery never reached, so a failed
 * handover hands back exactly the undelivered money. */
const remainderLedger = (ledger: UsageLedger, deliveredKeys: readonly string[]): UsageLedger => {
  const byModel = { ...ledger.byModel };
  for (const key of deliveredKeys) delete byModel[key];
  return { byModel, total: totalOf(byModel), partial: [...ledger.partial] };
};

/** Delivery needs the session leaf to tell a stored row from a refused
 * one: Pi's `appendUsage` persists the entry and only then emits
 * `entry_appended` to listeners, and a throwing listener throws after the
 * write. */
export type SessionLeaf = Pick<ExtensionContext["sessionManager"], "getLeafId" | "getLeafEntry">;

/** True when Pi already stored this record: the leaf moved onto a usage
 * entry with this record's identity. Without a session to read, a throw is
 * treated as a refusal, which either under-reports a refused row or re-bills
 * a stored one; production callers always pass the session leaf. */
const storedRow = (
  session: SessionLeaf | undefined,
  record: UsageRecord,
  leafBefore: string | null | undefined,
): boolean => {
  if (!session) return false;
  try {
    if (session.getLeafId() === leafBefore) return false;
    const entry = session.getLeafEntry();
    return (
      entry?.type === "usage" &&
      entry.kind === record.kind &&
      entry.provider === record.provider &&
      entry.model === record.model
    );
  } catch {
    return false;
  }
};

/** Drain the Owner's settled, unreported child usage and record each row on
 * the parent session through Pi's `appendUsage`. Pi's footer and session
 * totals count `usage` entries; Lantern's Cost panel groups them by
 * `provider/model`, which is the ledger's row key split. Delivery never
 * reaches the model: usage entries stay out of the LLM context. A Pi that
 * refuses mid-delivery gets the remainder back, so the Owner retries at the
 * next drain; a closed Owner keeps what it was given. */
export function recordChildUsage(
  pi: ExtensionAPI,
  binding: SessionRuntimeBinding,
  session?: SessionLeaf,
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
  const delivered: string[] = [];
  let produced = 0;
  try {
    for (const { key, record } of childUsageRecords(ledger)) {
      produced++;
      const leafBefore = session?.getLeafId();
      try {
        pi.appendUsage(record);
      } catch (error) {
        // A throw after the write still delivered the row; only a refusal
        // gives it back.
        if (storedRow(session, record, leafBefore)) delivered.push(key);
        throw error;
      }
      delivered.push(key);
    }
  } catch {
    // Pi stopped taking rows, or a hostile ledger row stopped the mapping:
    // hand the Owner back exactly what was not delivered. A mapping that
    // never produced records returns the ledger whole.
    try {
      const remainder = remainderLedger(ledger, delivered);
      // Every delivered record carries the bill-wide warning, so once all
      // produced records landed, nothing is owed: not even the remainder's
      // markers, and an empty hand-back would arm a phantom drain.
      const complete = produced > 0 && delivered.length === produced;
      if (Object.keys(remainder.byModel).length || (remainder.partial.length && !complete))
        binding.returnUsage(remainder);
    } catch {
      // The remainder could not be returned: a closed Owner, or a ledger
      // that cannot even be copied. It is lost with this drain.
    }
  }
}
