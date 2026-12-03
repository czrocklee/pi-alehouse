import assert from "node:assert/strict";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

/** Check the SDK session at handoff. Tool names are not permission grants. */
export function requireChildSpec(
  session: AgentSession,
  expected: {
    sessionId: string;
    provider: string;
    model: string;
    thinking: string;
    tools: readonly string[];
  },
): void {
  assert.equal(session.sessionId, expected.sessionId, "Child session identity changed");
  const model = session.model;
  assert(
    model?.provider === expected.provider &&
      model.id === expected.model &&
      model.api !== "pi-virtual",
    "Child model changed",
  );
  assert.equal(session.thinkingLevel, expected.thinking, "Child thinking level changed");
  const names = [...expected.tools].sort();
  assert.deepEqual(
    session
      .getAllTools()
      .map(({ name }) => name)
      .sort(),
    names,
    "Child registered tools changed",
  );
  assert.deepEqual([...session.getActiveToolNames()].sort(), names, "Child active tools changed");
  // A model-only tool need not be callable by another tool. Never widen that
  // surface, but reject an undeclared tool reachable through ctx.executeTool().
  assert(
    session.getCallableToolNames().every((name) => names.includes(name)),
    "Child callable tools changed",
  );
}
