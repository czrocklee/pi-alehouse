// Test-only helpers for the isolated P1 fixture.
import { renameSync, rmdirSync } from "node:fs";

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

// Return the original setImmediate promise: no extra async hop in polling loops.
export function pollStep(phase, snapshot, timeoutMs = 10000) {
  const deadline = performance.now() + timeoutMs;
  return () => {
    if (performance.now() >= deadline) {
      throw new Error(
        `LIFECYCLE_POLL_TIMEOUT: ${phase}; last state: ${JSON.stringify(snapshot())}`,
      );
    }
    return new Promise((resolve) => setImmediate(resolve));
  };
}

// Only fixture-created faults, and only after confirmed drain. Attempt every
// restoration independently so one failure cannot hide the other damaged log.
export function restoreFaultedLogs(files, closed) {
  return files.filter(Boolean).map((file) => {
    if (closed !== true) return { file, restored: false, skipped: "OWNER_NOT_CLOSED" };
    try {
      rmdirSync(file);
      renameSync(file + ".before-fault", file);
      return { file, restored: true };
    } catch (error) {
      return { file, restored: false, error: String(error) };
    }
  });
}
