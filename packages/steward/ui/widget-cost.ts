import type { RunView } from "../../hearth/core/index.ts";
import { formatCost } from "../../joinery/format.ts";

/** What this Run cost and, where it says more, its Agent's total so far:
 * `$0.40 ($1.25 total)`. Nothing if neither was reported. `short` is the Run's
 * own cost, for a row without room for the total. */
export function widgetCosts(
  cost: number | undefined,
  partial: boolean | undefined,
  total: RunView["agent_cost"],
): { text: string; short: string } {
  const mark = (text: string): string => (text === "?" ? "$?" : text);
  const run = mark(formatCost(cost, { partial }));
  const agent = mark(
    formatCost(total?.amount, { partial: total?.partial || (run !== "$?" && partial) }),
  );
  const short = run === "$?" ? "" : run;
  return { text: run === agent ? short : `${run} (${agent} total)`, short };
}
