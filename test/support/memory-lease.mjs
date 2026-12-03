import { randomUUID } from "node:crypto";

/** An in-memory OwnerLease for core fixtures. `held` reports whether the Owner
 * still holds it: an uncertain shutdown must leave it held. */
export function memoryLease(owner_id = randomUUID()) {
  let held = true;
  let lost = false;
  return {
    owner_id,
    generation: randomUUID(),
    get held() {
      return held;
    },
    assertHeld() {
      if (!held) throw new Error("OWNER_LEASE_CLOSED");
      if (lost) throw new Error("OWNER_LEASE_LOST");
    },
    close() {
      held = false;
    },
    /** Simulate a temporary loss of exclusivity; the returned function restores it. */
    lose() {
      lost = true;
      return () => {
        lost = false;
      };
    },
  };
}

/** Hearth's own projection of admitted spec, for core fixtures that stand
 * in for an open Hearth session. */
export { describeHearthSpec as hearthView } from "../../dist/packages/hearth/runtime/session.js";
