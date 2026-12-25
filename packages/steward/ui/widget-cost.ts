import type { RunView } from "../../hearth/core/index.ts";
import { formatCost } from "../../joinery/format.ts";

/** Compare the displayed amounts, including partial markers. The grid and
 * the inline pair must agree on whether the Agent total adds information. */
export function widgetCosts(
  cost: number | undefined,
  partial: boolean | undefined,
  total: RunView["agent_cost"],
) {
  const mark = (text: string): string => (text === "?" ? "$?" : text);
  const run = mark(formatCost(cost, { partial }));
  const { amount, partial: agentPartial } = total ?? {};
  const runFloor = run !== "$?" && partial;
  const totalFloor = agentPartial || runFloor;
  const agent = mark(formatCost(amount, { partial: totalFloor }));
  const short = run === "$?" ? "" : run;
  const same = run === agent;
  return {
    run: same ? short : run,
    total: same ? "" : agent,
    text: same ? short : `${run} (${agent} total)`,
    short,
    runFloor,
    totalFloor,
    // A previous charge may be invisible at the current cent boundary.
    earlier: amount !== undefined && cost !== undefined && amount > cost,
  };
}
