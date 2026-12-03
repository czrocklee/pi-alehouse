import type { HistoryRef, RunIdentity } from "./contracts.ts";

type HistoryIdentity = RunIdentity & { session_id: string };
const invalidRef = () => new Error("INVALID_HISTORY_REF");

function projectRef(value: unknown, expected: Readonly<HistoryIdentity>): HistoryRef {
  try {
    if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      // Snapshot only declared fields, once. Neither the adapter object nor its
      // getters should be consulted again after validation.
      const { owner_id, generation, agent_id, run_id, session_id, start_entry_id, end_entry_id } =
        value as Partial<Record<keyof HistoryRef, unknown>>;
      if (
        typeof owner_id === "string" &&
        owner_id === expected.owner_id &&
        typeof generation === "string" &&
        generation === expected.generation &&
        typeof agent_id === "string" &&
        agent_id === expected.agent_id &&
        typeof run_id === "string" &&
        run_id === expected.run_id &&
        typeof session_id === "string" &&
        session_id === expected.session_id &&
        typeof start_entry_id === "string" &&
        start_entry_id.length > 0 &&
        (end_entry_id === undefined ||
          (typeof end_entry_id === "string" && end_entry_id.length > 0))
      ) {
        return {
          owner_id,
          generation,
          agent_id,
          run_id,
          session_id,
          start_entry_id,
          ...(end_entry_id === undefined ? {} : { end_entry_id }),
        };
      }
    }
  } catch {
    // An unreadable returned value is a local contract failure, not evidence
    // of a parent write failure (even if an accessor throws ParentHistoryError).
  }
  throw invalidRef();
}

export function projectHistoryBegin(
  value: unknown,
  expected: Readonly<HistoryIdentity>,
): HistoryRef | undefined {
  if (value === undefined) return undefined;
  const ref = projectRef(value, expected);
  if (ref.end_entry_id !== undefined) throw invalidRef();
  return ref;
}

export function projectHistoryFinish(value: unknown, start: Readonly<HistoryRef>): HistoryRef {
  const ref = projectRef(value, start);
  if (ref.start_entry_id !== start.start_entry_id) throw invalidRef();
  return ref;
}
