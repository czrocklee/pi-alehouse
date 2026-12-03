/** The parent tools Hearth publishes. No child receives them, and
 * a child's tool renderers are never resolved under these names. */
export const parentToolNames: readonly string[] = Object.freeze([
  "agent_spawn",
  "agent_run",
  "agent_send",
  "agent_answer",
  "agent_wait",
  "agent_read",
  "agent_stop",
  "agent_kill",
  "agent_list",
]);
