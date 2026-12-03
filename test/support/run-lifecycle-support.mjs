// Sample the real gate's result in-place, not via another SDK hook or await.
export function observeGateInput(observations, handler, ...args) {
  const result = handler(...args);
  try {
    const action = result?.action;
    if (action === "transform" || action === "handled") {
      const admitted = action === "transform";
      observations.push({
        admitted,
        reason: admitted ? "fixture_guard_passed" : "input_closed_or_unowned",
      });
      if (observations.length > 128) observations.shift();
    }
  } catch {
    // A broken trace must not change the result Pi receives, especially a denial.
  }
  return result;
}
