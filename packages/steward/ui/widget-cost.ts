import type { RunView } from "../../hearth/core/index.ts";
import { formatPrice, hasUsageValue } from "../../../src/shared/usage-figures.mjs";

export const widgetCost = (cost: number, partial = false): string => formatPrice(cost, partial, 2);
export const formatCost = (cost: number, partial = false): string => formatPrice(cost, partial, 3);

/** Keep the Run and its Agent total together as one layout metric. */
export function widgetCostPair(
  cost: number | undefined,
  partial: boolean | undefined,
  total: RunView["agent_cost"],
  format = widgetCost,
): string {
  const knownRun = cost !== undefined && hasUsageValue(cost, partial);
  const runPartial = knownRun && partial === true;
  const run = knownRun ? format(cost, partial) : "?";
  const agentPartial = runPartial || total?.partial;
  const agent =
    total && hasUsageValue(total.amount, agentPartial) ? format(total.amount, agentPartial) : "?";
  if (!knownRun) return agent === "?" ? "" : `?/${agent}`;
  // A leading ≥ covers both sides; < and > qualify only their own side.
  const bothFloors = run.startsWith("≥") && agent.startsWith("≥");
  return `${run}/${agent.replace(bothFloors ? "≥$" : "$", "")}`;
}
