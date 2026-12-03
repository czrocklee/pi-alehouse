import { createHash } from "node:crypto";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
type AgentMessage = AgentSession["messages"][number];

export const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** No tools, tool results, images or reasoning blocks; no silent truncation. */
export function textSnapshot(messages: readonly AgentMessage[], maxBytes = 64 * 1024): string {
  const lines: string[] = [];
  for (const message of messages) {
    if (message.role === "user" || message.role === "assistant") {
      const text =
        typeof message.content === "string"
          ? message.content
          : message.content
              .filter((part) => part.type === "text")
              .map((part) => part.text)
              .join("\n");
      if (text) lines.push(`[${message.role}]\n${text}`);
    } else if (message.role === "compactionSummary" || message.role === "branchSummary") {
      lines.push(`[${message.role}]\n${message.summary}`);
    }
  }
  const snapshot = lines.join("\n\n");
  const bytes = Buffer.byteLength(snapshot);
  if (bytes > maxBytes) throw new Error(`CONTEXT_SNAPSHOT_TOO_LARGE: ${bytes} > ${maxBytes}`);
  return snapshot;
}
