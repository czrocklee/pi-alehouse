// Cache reads out of 10,000 prompt tokens, the displayed share and its default role.
export const cacheShares = [
  [0, "0.0%", "error"],
  [1, "<0.1%", "error"],
  [8_999, "89.9%", "error"],
  [9_000, "90.0%", "warning"],
  [9_499, "94.9%", "warning"],
  [9_500, "95.0%", "success"],
  [9_727, "97.3%", "success"],
  [9_999, ">99.9%", "success"],
  [10_000, "100.0%", "success"],
];

// Layout fixtures supply independent charges in display order. Real session
// totals come from the journal, not from adding up the displayed shares.
export function costBill(rows) {
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  for (const row of rows) {
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "cost"])
      total[field] += row[field];
    for (const flag of ["promptPartial", "outputPartial", "cacheReadPartial", "costPartial"])
      if (row[flag]) total[flag] = true;
  }
  return { rows, total };
}
