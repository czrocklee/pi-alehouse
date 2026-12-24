import assert from "node:assert/strict";
import test from "node:test";
import { textSnapshot } from "../../../dist/packages/hearth/runtime/context-snapshot.js";

test("text snapshots preserve dialogue and summaries up to the UTF-8 byte limit", () => {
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
    { role: "compactionSummary", summary: "compacted history" },
    { role: "branchSummary", summary: "branch history" },
  ];
  const text = textSnapshot(messages);
  assert.match(text, /user message 🚀/u);
  assert.match(text, /answer/);
  assert.match(text, /compacted history/);
  assert.match(text, /branch history/);
  assert.doesNotMatch(text, /EXCLUDED/);
  assert.equal(textSnapshot(messages, Buffer.byteLength(text)), text);
  assert.throws(
    () => textSnapshot(messages, Buffer.byteLength(text) - 1),
    /CONTEXT_SNAPSHOT_TOO_LARGE/,
  );
});
