import assert from "node:assert/strict";
import type { Api, Model } from "@earendil-works/pi-ai";
import type { AgentSession } from "@earendil-works/pi-coding-agent";

/** Reject ambiguous routes, even when only one of the matches is physical. */
export function physicalModel(models: readonly Model<Api>[], provider: string, id: string) {
  const matches = models.filter((model) => model.provider === provider && model.id === id);
  const match = matches.length === 1 ? matches[0] : undefined;
  return match?.api === "pi-virtual" ? undefined : match;
}

export type ChildRoute = { provider: string; model: string; thinking: string };

export function requireChildRoute(
  model: AgentSession["model"],
  thinking: string,
  expected: ChildRoute,
): void {
  assert(
    model?.provider === expected.provider &&
      model.id === expected.model &&
      model.api !== "pi-virtual",
    "Child model changed",
  );
  assert.equal(thinking, expected.thinking, "Child thinking level changed");
}

/** Check the SDK session at handoff. Tool names are not permission grants. */
export function requireChildSpec(
  session: AgentSession,
  expected: ChildRoute & { sessionId: string; tools: readonly string[] },
): void {
  assert.equal(session.sessionId, expected.sessionId, "Child session identity changed");
  requireChildRoute(session.model, session.thinkingLevel, expected);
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
