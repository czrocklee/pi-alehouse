import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { ended, errorCode, fixture, spec, task, until } from "../../support/controller-fixture.mjs";

test("plain Hearth accepts minimal spec and does not project Steward extras", async (t) => {
  const { controller: c, ports } = await fixture(t, { family: "plain" });
  const base = { provider: spec.provider, cwd: spec.cwd };
  const minimal = await c.submit("minimal", task("minimal", { spec: base }));
  assert.deepEqual(minimal.spec, { ...base, context_mode: "none" });
  await until(() => ports[0]?.streaming);
  ports[0].finish();
  await ended(c, minimal);

  const context_snapshot = "private snapshot: 甲😀";
  const run = await c.submit(
    "plain-extras",
    task("plain extras", {
      spec: {
        ...spec,
        strength: "not a Steward slot",
        internal_only: { private_text: "not for callers" },
        context_snapshot,
        context_mode: "none",
        context_digest: "forged",
        context_bytes: 1,
      },
    }),
  );
  const expected = {
    ...base,
    role: spec.role,
    context_mode: "text_snapshot",
    context_digest: createHash("sha256").update(context_snapshot).digest("hex"),
    context_bytes: Buffer.byteLength(context_snapshot),
  };
  const { run_id, agent_id } = run;
  await until(() => ports[1]?.streaming);
  ports[1].finish();
  await ended(c, run);
  for (const view of [
    run,
    c.view(run_id),
    c.listAgents().find((row) => row.run_id === run_id),
    c.getResult(run_id).snapshot,
  ])
    assert.deepEqual(view.spec, expected);

  const resume = { resume: agent_id, prompt: "again" };
  for (const key of ["model", "tools", "internal_only"]) {
    await assert.rejects(
      c.submit(`unsupported-${key}`, { ...resume, [key]: "change" }),
      errorCode("UNSUPPORTED_PARAMETER"),
    );
  }
  for (const key of ["spec", "name", "provider", "cwd", "role", "context_snapshot"]) {
    await assert.rejects(c.submit(`immutable-${key}`, { ...resume, [key]: "change" }), (error) => {
      assert.equal(error.code, "IMMUTABLE_SPEC");
      assert.deepEqual(error.details, { key, spec: expected });
      return true;
    });
  }
});

test("Hearth spec project role, model, effort and flat route facts, not private data", async (t) => {
  const { controller: c, ports } = await fixture(t);
  const context_snapshot = "private snapshot: 甲😀";
  const expected = {
    ...spec,
    context_mode: "text_snapshot",
    context_digest: createHash("sha256").update(context_snapshot).digest("hex"),
    context_bytes: Buffer.byteLength(context_snapshot),
  };
  const submitted = await c.submit(
    "config",
    task("project spec", {
      spec: {
        ...spec,
        context_snapshot,
        context_mode: "none",
        context_digest: "not the snapshot digest",
        context_bytes: -1,
      },
    }),
  );
  const { run_id, agent_id } = submitted;
  await until(() => ports[0]?.streaming);
  for (const view of [submitted, c.view(run_id), c.listAgents()[0], c.getResult(run_id).snapshot]) {
    assert.deepEqual(view.spec, expected);
    view.spec.difficulty = 1;
  }
  const rejectOverride = () =>
    assert.rejects(
      c.submit("override-config", { resume: agent_id, prompt: "again", model: "other" }),
      (error) => {
        assert.equal(error.code, "IMMUTABLE_SPEC");
        assert.deepEqual(error.details, { key: "model", spec: expected });
        error.details.spec.difficulty = 1;
        return true;
      },
    );
  await rejectOverride();
  await rejectOverride();

  ports[0].finish("done");
  await ended(c, { run_id });
  assert.deepEqual(c.getResult(run_id).snapshot.spec, expected);
});

test("Hearth spec reject nested or private route data before allocation", async (t) => {
  const { controller: c, ports } = await fixture(t);
  for (const [key, value] of [
    ["tools", ["read"]],
    ["internal_only", { private_text: "not for callers" }],
    ["Invalid-Key", "x"],
    ["long", "x".repeat(129)],
  ]) {
    await assert.rejects(
      c.submit(`invalid-${key}`, task("invalid", { spec: { ...spec, [key]: value } })),
      errorCode("INVALID_AGENT_SPEC"),
      key,
    );
  }
  for (const key of ["role", "model", "thinking"]) {
    const { [key]: _omitted, ...missing } = spec;
    await assert.rejects(
      c.submit(`missing-${key}`, task("missing", { spec: missing })),
      errorCode("INVALID_AGENT_SPEC"),
      key,
    );
  }
  assert.deepEqual(c.listAgents(), []);
  assert.equal(ports.length, 0);
});

test("Hearth spec omit absent options and distinguish an empty snapshot", async (t) => {
  const { controller: c } = await fixture(t);
  const { difficulty: _difficulty, ...fixed } = spec;
  const noContext = await c.submit(
    "no-context",
    task("no context", {
      spec: {
        ...fixed,
        context_mode: "text_snapshot",
        context_digest: "forged",
        context_bytes: 1,
      },
    }),
  );
  assert.deepEqual(noContext.spec, { ...fixed, context_mode: "none" });
  const empty = await c.submit(
    "empty-context",
    task("empty context", { spec: { ...fixed, context_snapshot: "" } }),
  );
  assert.deepEqual(empty.spec, {
    ...fixed,
    context_mode: "text_snapshot",
    context_digest: createHash("sha256").update("").digest("hex"),
    context_bytes: 0,
  });
});

test("listRuns detaches each Run's own cost and status through reuse and release", async (t) => {
  let now = 10;
  const { controller: c, ports } = await fixture(t, {
    family: "plain",
    controller: { clock: { mono: () => now } },
  });
  const { listRuns } = c.reader;
  const first = await c.submit(
    "first",
    task("private prompt", { name: "oak", description: "Check" }),
  );
  await until(() => ports[0]?.streaming);
  ports[0].callbacks.runtime({
    activity: "generating",
    usage: { byModel: { "local/one": { cost: 0.5 } }, partial: ["cost"] },
  });
  now = 15;
  const [live] = listRuns();
  assert.deepEqual(live, {
    ...c.reader.identity,
    agent_id: first.agent_id,
    run_id: first.run_id,
    name: "oak",
    task: 1,
    description: "Check",
    enqueue_sequence: 1,
    status: "running",
    elapsed_ms: 5,
    finalization_pending: false,
    cost: { amount: 0.5, partial: true },
    question: false,
    answerable: false,
  });
  live.name = "changed";
  live.cost.amount = 42;
  ports[0].finish("original failure");
  await ended(c, first);
  assert.equal(live.status, "running", "earlier snapshots stay detached");

  const peer = await c.submit("peer", task("other"));
  await until(() => ports[1]?.streaming);
  const next = await c.submit("reuse", {
    resume: first.agent_id,
    prompt: "fix",
    description: "Fix",
  });
  now = 22;
  const queued = listRuns()[2];
  assert.equal(queued.run_id, next.run_id);
  assert.equal(queued.status, "queued");
  assert.equal(queued.elapsed_ms, 7);
  assert(!Object.hasOwn(queued, "cost"), "a queued Run does not inherit prior cost");
  ports[1].calls[0].done.resolve({
    kind: "success",
    output: { text: "", total_chars: 0, truncated: false },
    usage: { byModel: { "local/one": { cost: 2 } } },
  });
  await ended(c, peer);
  await until(() => ports[0].streaming);
  ports[0].callbacks.runtime({
    activity: "tool",
    usage: { byModel: { "local/one": { cost: 0 } } },
  });
  ports[0].finish("fixed");
  await ended(c, next);
  for (const run of [first, peer]) assert.equal((await c.release(run.agent_id)).released, true);
  assert.deepEqual(c.reader.listAgents({ include_released: false }), []);

  const scans = t.mock.method(c.runs, "values");
  const rows = listRuns();
  assert(scans.mock.callCount() <= 1, "do not rescan retained Runs for each row");
  assert.deepEqual(
    rows.map(({ run_id, task, enqueue_sequence, cost }) => [run_id, task, enqueue_sequence, cost]),
    [
      [first.run_id, 1, 1, { amount: 0.5, partial: true }],
      [peer.run_id, 1, 2, { amount: 2, partial: false }],
      [next.run_id, 2, 3, { amount: 0, partial: false }],
    ],
  );
  assert.equal(rows[0].name, "oak");
  assert.equal(rows[0].elapsed_ms, 5);
  assert.equal(rows[2].description, "Fix");
  assert.equal(c.reader.getResult(rows[0].run_id).text, "original failure");
});

test("getResult detaches allowlisted refs without changing cursors or consuming communication", async (t) => {
  const { controller: c, ports } = await fixture(t, { family: "plain" });
  const publisher = c.bindModelCommunication();
  const { run_id } = await c.submit("result", task("result", { name: "otter" }));
  await until(() => ports[0]?.streaming);
  const preview = c.getResult(run_id);
  for (const view of [preview, preview.snapshot]) {
    assert(Object.hasOwn(view, "result_ref"));
    assert.equal(view.result_ref, undefined);
  }
  ports[0].callbacks.update("pending update");
  const text = "abcdefghij";
  ports[0].finish(text);
  await ended(c, { run_id });

  // Simulate added internal metadata to catch spread/clone of the whole record ref.
  c.runs.get(run_id).record.result.internal_only = "not a public ref field";
  const revision = c.presentationRevision;
  const expected = {
    scope: "owner_memory",
    run_id,
    digest: createHash("sha256").update(text).digest("hex"),
    chars: text.length,
    total_chars: text.length,
    truncated: false,
  };
  const first = c.getResult(run_id, { limit: 3 });
  assert.equal(first.text, "abc");
  assert(first.next_cursor);
  assert.deepEqual(first.result_ref, expected);
  first.result_ref.digest = "changed by caller";
  first.result_ref.chars = 0;
  assert.deepEqual(first.snapshot.result_ref, expected);
  first.snapshot.result_ref.digest = "changed on snapshot";

  const tail = c.getResult(run_id, { cursor: first.next_cursor });
  assert.equal(tail.text, "defghij");
  assert.equal(tail.complete, true);
  assert.deepEqual(tail.result_ref, expected);
  const again = c.getResult(run_id, { limit: 3 });
  assert.deepEqual(again.result_ref, expected);
  assert.deepEqual(again.snapshot.result_ref, expected);
  assert.equal(again.next_cursor, first.next_cursor);
  assert.equal(c.presentationRevision, revision);

  const observation = await publisher.publishModelResult(
    { kind: "wait", wait_ms: 0 },
    { validate() {} },
  );
  const { updates, also_finished } = JSON.parse(observation.content[0].text);
  assert.deepEqual(
    updates.map(({ message }) => message),
    ["pending update"],
  );
  assert.deepEqual(
    also_finished.map(({ agent, task }) => [agent, task]),
    [["otter", 1]],
  );
});
