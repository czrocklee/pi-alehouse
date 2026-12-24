import assert from "node:assert/strict";
import test from "node:test";
import {
  sliceResultWindow,
  splitsSurrogatePair,
} from "../../../dist/packages/hearth/core/result-window.js";
import { encodeResultCursor } from "../../../dist/packages/hearth/core/result-cursor.js";
import { boundedOutput } from "../../../dist/packages/hearth/core/result-text.js";
import { ended, fixture, task, until } from "../../support/controller-fixture.mjs";

// Pure UTF-16 seams and controlled core ports only; no SDK/provider evidence.
test("result boundary detection distinguishes pairs from isolated surrogates and EOF", () => {
  for (const [text, expected] of [
    ["", []],
    ["abc", []],
    ["😀", [1]],
    ["a😀🚀z", [2, 4]],
    ["\ud800x\udfff", []],
    ["\ud800\ud800\udfff\udfff", [2]],
  ]) {
    for (let offset = 0; offset <= text.length; offset++)
      assert.equal(splitsSurrogatePair(text, offset), expected.includes(offset));
  }
});

test("shared result windows match the UTF-16 page rule at every valid offset and limit", () => {
  for (const text of ["", "abc", "a😀🚀z", "\ud800x\udfff", "😀\ud800x\udfff🚀"]) {
    for (let offset = 0; offset <= text.length; offset++) {
      if (splitsSurrogatePair(text, offset)) continue;
      for (let limit = 1; limit <= text.length + 1; limit++) {
        let end = Math.min(text.length, offset + limit);
        if (/[\uD800-\uDBFF]/.test(text[end - 1] ?? "") && /[\uDC00-\uDFFF]/.test(text[end] ?? ""))
          end++;
        const page = sliceResultWindow(text, offset, limit);
        assert.deepEqual(page, { text: text.slice(offset, end), end });
        assert.equal(splitsSurrogatePair(text, page.end), false);
        assert(page.text.length <= limit + 1);
        if (offset < text.length) assert(page.end > offset);
      }
    }
    for (let limit = 1; limit <= text.length + 1; limit++) {
      const parts = [];
      let offset = 0;
      while (offset < text.length) {
        const page = sliceResultWindow(text, offset, limit);
        assert(page.end > offset, "each nonempty page must advance");
        parts.push(page.text);
        offset = page.end;
      }
      assert.equal(parts.join(""), text, "paging neither loses nor repeats a UTF-16 unit");
    }
  }
  assert.deepEqual(sliceResultWindow("😀", 0, 1), { text: "😀", end: 2 });
});

const read = async (publisher, agent_id, rest = {}) =>
  JSON.parse(
    (
      await publisher.publishModelResult(
        { kind: "read", agent_id, max_chars: 1, ...rest },
        { validate() {} },
      )
    ).content[0].text,
  ).tasks[0];

test("getResult and model read use the same compact cursor and page boundaries", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const publisher = c.bindModelCommunication();
  const run = await c.submit("pages", task("pages", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  const text = "a😀b🚀c";
  ports[0].finish(text);
  await ended(c, run);
  let cursor;
  // A one-unit request yields one code point, including a complete surrogate pair.
  for (const expected of text) {
    const page = c.getResult(run.run_id, { limit: 1, cursor });
    const row = await read(publisher, run.agent_id, cursor ? { cursor } : {});
    assert.equal(page.text, expected);
    assert.equal(row.result, expected);
    assert.equal(page.retained_chars, text.length);
    assert.equal(page.total_chars, text.length);
    assert.equal(page.complete, page.next_cursor === undefined);
    assert.equal(page.truncated, page.next_cursor !== undefined);
    assert.equal(row.next_cursor, page.next_cursor);
    cursor = page.next_cursor;
    if (cursor !== undefined) {
      assert.match(cursor, /^r1_/);
      assert.equal(cursor.length, 37);
    }
  }
  assert.equal(cursor, undefined);

  const first = c.getResult(run.run_id, { limit: 1 });
  const identity = {
    owner: c.identity.owner_id,
    generation: c.identity.generation,
    run: run.run_id,
    version: first.result_ref.digest,
  };
  const unsupported = Buffer.from(
    JSON.stringify({
      owner: identity.owner,
      run: identity.run,
      version: identity.version,
      offset: 1,
    }),
  ).toString("base64url");
  const before = c.presentationRevision;
  for (const cursor of [
    "",
    unsupported,
    encodeResultCursor(identity, 2),
    encodeResultCursor(identity, text.length + 1),
    encodeResultCursor({ ...identity, generation: "different" }, 0),
  ]) {
    assert.throws(() => c.getResult(run.run_id, { cursor }), { code: "INVALID_CURSOR" });
    await assert.rejects(read(publisher, run.agent_id, { cursor }), { code: "INVALID_CURSOR" });
  }
  assert.equal(c.presentationRevision, before, "invalid cursors publish no communication");
});

for (const truncated of [false, true]) {
  test(`settled model pages preserve ${truncated ? "uncertain" : "complete"} retention independently of EOF`, async (t) => {
    const { controller: c, ports } = await fixture(t);
    const publisher = c.bindModelCommunication();
    const run = await c.submit("result", task("result", { name: "otter" }));
    await until(() => ports[0]?.streaming);
    ports[0].calls[0].done.resolve({
      kind: "success",
      output: { text: "xy", total_chars: 2, truncated },
    });
    await ended(c, run);
    const page = c.reader.getResult(run.run_id);
    assert.equal(page.complete, !truncated);
    assert.equal(page.next_cursor, undefined);
    const first = await read(publisher, run.agent_id);
    assert.equal(first.result, "x");
    assert(first.next_cursor);
    const last = await read(publisher, run.agent_id, { cursor: first.next_cursor });
    assert.equal(last.result, "y");
    assert.equal(last.next_cursor, undefined);
    for (const row of [first, last]) {
      assert.equal(row.result_uncertain, truncated || undefined);
      assert.equal(row.result_truncated, undefined);
      assert.equal(row.lost_chars, undefined);
    }
  });
}

test("live windows have no cursor and retained EOF preserves never-retained omission", async (t) => {
  const { controller: c, ports } = await fixture(t, { controller: { output_chars: 3 } });
  const publisher = c.bindModelCommunication();
  const run = await c.submit("retained", task("retained", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.output(boundedOutput("😀z!", 16384));
  const preview = c.getResult(run.run_id, { limit: 1 });
  assert.equal(preview.text, "😀");
  assert.equal(preview.complete, false);
  assert.equal(preview.next_cursor, undefined);
  const live = await read(publisher, run.agent_id);
  assert.equal(live.result, "😀");
  assert.equal(live.result_truncated, true);
  assert.equal(live.result_uncertain, undefined);
  assert.equal(live.next_cursor, undefined);

  ports[0].finish("😀z!");
  await ended(c, run);
  const page = c.getResult(run.run_id, { limit: 3 });
  assert.equal(page.text, "😀z");
  assert.equal(page.retained_chars, 3);
  assert.equal(page.total_chars, 4);
  assert.equal(page.complete, false);
  assert.equal(page.truncated, true);
  assert.equal(page.next_cursor, undefined);
  const row = await read(publisher, run.agent_id, { max_chars: 3 });
  assert.equal(row.result, page.text);
  assert.equal(row.lost_chars, 1);
  assert.equal(row.result_uncertain, undefined);
  assert.equal(row.result_omitted, undefined, "retention loss is lost_chars, not page omission");
  assert.equal(row.next_cursor, undefined);
});

for (const { name, cap, next = [], finalText, tail, finalLoss } of [
  {
    name: "the pair fills the cap and a later high cannot fit",
    cap: 4,
    next: [
      ["\ude80", "ab🚀", undefined],
      ["\ud83d", "ab🚀", 1],
      ["\ude80z", "ab🚀", 3],
    ],
    finalText: "ab🚀🚀z",
    tail: "b🚀",
    finalLoss: 3,
  },
  {
    name: "the pair does not fit the last slot and retention stays closed",
    cap: 3,
    next: [
      ["\ude80", "ab", 2],
      ["z\ud83d", "ab", 4],
    ],
    finalText: "ab🚀z\ud83d",
    tail: "b",
    finalLoss: 4,
  },
  {
    name: "the final snapshot retains an isolated high at EOF",
    cap: 3,
    finalText: "ab\ud83d",
    tail: "b\ud83d",
  },
  {
    name: "the final snapshot confirms the high was not retained",
    cap: 3,
    finalText: "ab",
    tail: "b",
    finalLoss: 1,
  },
])
  test(`stream retention counts only discarded UTF-16 units when ${name}`, async (t) => {
    const { controller: c, ports } = await fixture(t, {
      family: "plain",
      controller: { output_chars: cap },
    });
    const publisher = c.bindModelCommunication();
    const run = await c.submit("stream", task("stream", { name: "otter" }));
    await until(() => ports[0]?.streaming);
    const port = ports[0];
    const revision = 1;
    port.callbacks.outputDelta({ type: "reset", revision });

    const deltas = [["ab\ud83d", "ab", undefined], ...next];
    let total = 0;
    for (const [delta, expected, lost] of deltas) {
      port.callbacks.outputDelta({ type: "append", revision, text: delta });
      total += delta.length;
      const page = c.getResult(run.run_id);
      const row = await read(publisher, run.agent_id, { max_chars: cap });
      assert.equal(page.text, expected);
      assert.equal(page.total_chars, total, "holdback must not change observed units");
      assert.equal(row.result, expected);
      assert.equal(row.lost_chars, lost, "a withheld high is not lost unless past the cap");
    }

    // Reconcile same-revision final facts without FakePort.finish's extra output callback.
    port.callbacks.turnEnd();
    port.calls[0].done.resolve({
      kind: "success",
      output: {
        text: finalText,
        total_chars: total,
        truncated: finalText.length < total,
        revision,
      },
    });
    await ended(c, run);

    const { next_cursor: cursor } = await read(publisher, run.agent_id);
    assert(cursor, "retained suffix must remain pageable");
    const page = c.getResult(run.run_id, { cursor });
    const row = await read(publisher, run.agent_id, { cursor, max_chars: cap });
    assert.equal(page.text, tail);
    assert.equal(page.total_chars, total);
    assert.equal(page.next_cursor, undefined);
    assert.equal(row.result, tail);
    assert.equal(row.next_cursor, undefined);
    assert.equal(row.lost_chars, finalLoss);
  });
