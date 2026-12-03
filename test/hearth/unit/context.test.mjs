import assert from "node:assert/strict";
import test from "node:test";
import { textSnapshot } from "../../../dist/packages/hearth/runtime/context-snapshot.js";

test("H16 text-only snapshot, summary preservation, explicit byte bound", () => {
  const messages = [
    { role: "user", content: "user message 🚀" },
    {
      role: "assistant",
      content: [
        { type: "text", text: "answer" },
        { type: "thinking", thinking: "EXCLUDED" },
        { type: "toolCall", name: "EXCLUDED" },
      ],
    },
    { role: "toolResult", content: [{ type: "text", text: "EXCLUDED" }] },
    { role: "compactionSummary", summary: "summary" },
  ];
  const text = textSnapshot(messages);
  assert.match(text, /user message 🚀/u);
  assert.match(text, /summary/);
  assert.doesNotMatch(text, /EXCLUDED/);
  assert.throws(
    () => textSnapshot(messages, Buffer.byteLength(text) - 1),
    /CONTEXT_SNAPSHOT_TOO_LARGE/,
  );
});
