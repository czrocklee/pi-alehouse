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
