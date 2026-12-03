import assert from "node:assert/strict";
import test from "node:test";

const root = await import("../../../dist/packages/hearth/index.js");
const core = await import("../../../dist/packages/hearth/core/index.js");

test("Hearth's root and core entries export exactly their documented runtime values", () => {
  assert.deepEqual(Object.keys(root).sort(), [
    "OrchestrationError",
    "SessionInitializationError",
    "USER_STEER_MAX_UNITS",
    "bindAgentTools",
    "communicationToolNames",
    "createPiChildOpener",
    "isSessionInitializationError",
    "openHearthSession",
    "openPluginSession",
    "parentToolNames",
    "reserveParentForHost",
    "userSteerLead",
  ]);
  assert.deepEqual(Object.keys(core).sort(), [
    "COMMUNICATION_LIMITS",
    "OrchestrationError",
    "OwnerController",
    "ParentHistoryError",
    "SessionInitializationError",
    "SessionUnavailableError",
    "boundedOutput",
    "closeLease",
    "isSessionInitializationError",
    "reported",
    "terminal",
  ]);
});

test("the tool name lists are frozen and never overlap", () => {
  assert.deepEqual(root.communicationToolNames, ["tell_parent", "ask_parent"]);
  assert(Object.isFrozen(root.communicationToolNames));
  assert(Object.isFrozen(root.parentToolNames));
  for (const name of root.communicationToolNames)
    assert(!root.parentToolNames.includes(name), name);
});
