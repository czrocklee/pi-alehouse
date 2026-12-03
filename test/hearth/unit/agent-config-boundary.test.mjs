import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { OwnerController } from "../../../dist/packages/hearth/core/owner-controller.js";

async function fixture(t, options = {}) {
  const sessionConfig = [],
    historyStarts = [];
  let closed = false;
  const controller = await OwnerController.open({
    owner: {
      owner_id: "fixture owner",
      generation: "fixture generation",
      assertHeld: () => assert.equal(closed, false),
      close() {
        closed = true;
      },
    },
    async createSession({ spec }) {
      sessionConfig.push(spec);
      const session_id = `fixture session ${sessionConfig.length}`;
      return {
        session_id,
        history: {
          begin(run, config) {
            historyStarts.push({ run_id: run.run_id, config });
            return { ...run, session_id, start_entry_id: `fixture start ${historyStarts.length}` };
          },
          finish: (ref) => ref,
        },
        canInput: () => false,
        async run(_prompt, callbacks) {
          callbacks.inputEntered();
          return { kind: "success", output: { text: "", total_chars: 0, truncated: false } };
        },
        steer: async () => false,
        stop: async () => {},
        clearInputs: () => [],
        dispose: async () => ({ shutdownExited: true, errors: [] }),
      };
    },
    ...options,
  });
  t.after(async () => assert.equal((await controller.shutdown()).closed, true));
  return { controller, sessionConfig, historyStarts };
}

const base = { provider: "synthetic", cwd: "/fixture" };
const task = (spec) => ({ prompt: "first task", description: "first task", spec });

async function settle(controller, run) {
  assert.equal(
    await controller.waitForRuns([run.run_id], { mode: "all", timeout_ms: 1000 }),
    "ready",
  );
  assert.equal(controller.view(run.run_id).status, "completed");
}

function assertUnaccepted({ controller, sessionConfig }) {
  assert.equal(controller.hasAcceptedRuns, false);
  assert.equal(controller.stats().resident, 0);
  assert.deepEqual(sessionConfig, []);
}

test("plain Owner without a descriptor exposes only generic config", async (t) => {
  const { controller, sessionConfig, historyStarts } = await fixture(t);
  const config = { ...base, host_config: { credential_alias: "synthetic private value" } };
  const run = await controller.submit("plain", task(config));
  await settle(controller, run);
  assert.deepEqual(controller.view(run.run_id).spec, {
    ...base,
    context_mode: "none",
  });
  assert.deepEqual(sessionConfig, [config]);
  assert.deepEqual(historyStarts, [{ run_id: run.run_id, config: base }]);
});

test("host projection is detached, public-only and retained across reads, replay and reuse", async (t) => {
  const generic = { ...base, role: "synthetic principal" };
  const context_snapshot = "甲😀";
  const request = task({
    ...generic,
    context_snapshot,
    host_config: { label: "public label", private_options: ["original private value"] },
  });
  const original = structuredClone(request);
  const descriptorConfig = [];
  let projected;
  const { controller, sessionConfig, historyStarts } = await fixture(t, {
    describeSpec(config) {
      descriptorConfig.push(structuredClone(config));
      projected = { display: { label: config.host_config.label } };
      config.provider = "mutated by descriptor";
      config.host_config.private_options[0] = "mutated by descriptor";
      return projected;
    },
  });
  const accepted = controller.submit("create", request);
  request.spec.host_config.private_options[0] = "mutated by caller";
  const run = await accepted;
  const expected = {
    ...generic,
    context_mode: "text_snapshot",
    context_digest: createHash("sha256").update(context_snapshot).digest("hex"),
    context_bytes: 7,
    display: { label: "public label" },
  };
  assert.deepEqual(run.spec, expected);
  projected.display.label = "mutated descriptor result";
  run.spec.display.label = "mutated returned view";
  assert.deepEqual(controller.view(run.run_id).spec, expected);
  assert.deepEqual(controller.listAgents()[0].spec, expected);
  const replay = await controller.submit("create", original);
  assert.equal(replay.run_id, run.run_id);
  assert.deepEqual(replay.spec, expected);

  await settle(controller, run);
  const reused = await controller.submit("reuse", { resume: run.agent_id, prompt: "next task" });
  assert.notEqual(reused.run_id, run.run_id);
  assert.equal(reused.agent_id, run.agent_id);
  await settle(controller, reused);
  assert.deepEqual(controller.view(reused.run_id).spec, expected);
  assert.deepEqual(descriptorConfig, [original.spec]);
  assert.deepEqual(sessionConfig, [original.spec]);
  assert.deepEqual(historyStarts, [
    { run_id: run.run_id, config: generic },
    { run_id: reused.run_id, config: generic },
  ]);

  const another = await controller.submit("create-again", original);
  assert.notEqual(another.agent_id, run.agent_id);
  await settle(controller, another);
  assert.deepEqual(another.spec, expected);
  assert.deepEqual(descriptorConfig, [original.spec, original.spec]);
});

const privateContext = "private context";
// Reserved context fields are rejected even when they match Hearth's own values.
for (const [field, value] of Object.entries({
  context_snapshot: privateContext,
  context_mode: "text_snapshot",
  context_digest: createHash("sha256").update(privateContext).digest("hex"),
  context_bytes: Buffer.byteLength(privateContext),
  provider: "not the admitted provider",
})) {
  test(`descriptor cannot supply reserved or conflicting ${field}`, async (t) => {
    const f = await fixture(t, { describeSpec: () => ({ [field]: value }) });
    await assert.rejects(
      f.controller.submit("invalid", task({ ...base, context_snapshot: privateContext })),
      { code: "INVALID_AGENT_SPEC" },
    );
    assertUnaccepted(f);
  });
}

test("descriptions cannot claim class or hidden fields that structured cloning would erase", async (t) => {
  class Label {
    get text() {
      return "from prototype";
    }
  }
  for (const display of [new Label(), Object.defineProperty({}, "text", { value: "hidden" })]) {
    const f = await fixture(t, { describeSpec: () => ({ display }) });
    await assert.rejects(f.controller.submit("invalid description", task(base)), {
      code: "INVALID_AGENT_SPEC",
    });
    assertUnaccepted(f);
  }
});

test("descriptor output cannot hide shared memory inside plain nested fields", async (t) => {
  const bytes = new Uint8Array(new SharedArrayBuffer(1));
  const f = await fixture(t, { describeSpec: () => ({ display: { segments: [{ bytes }] } }) });
  await assert.rejects(f.controller.submit("shared display", task(base)), {
    code: "INVALID_AGENT_SPEC",
  });
  assertUnaccepted(f);
});

test("trusted preparation cannot pass shared memory into the descriptor or session", async (t) => {
  const describeSpec = t.mock.fn(() => ({}));
  const f = await fixture(t, { describeSpec });
  const host_config = { cache: new Map([["data", new SharedArrayBuffer(1)]]) };
  // The raw identity is plain; only the trusted preparer adds the host data.
  await assert.rejects(
    f.controller.submitPrepared("shared config", {}, () => task({ ...base, host_config })),
    { code: "INVALID_AGENT_SPEC" },
  );
  assert.equal(describeSpec.mock.callCount(), 0);
  assertUnaccepted(f);
});

test("an asynchronous descriptor is refused before acceptance", async (t) => {
  const f = await fixture(t, { describeSpec: async () => ({ display: "not synchronous" }) });
  await assert.rejects(f.controller.submit("async", task(base)), {
    code: "ASYNC_OBSERVATION_PORT",
  });
  assertUnaccepted(f);
});

test("swallowing a descriptor's reentrant effect refusal cannot admit a Run", async (t) => {
  let reenter = true;
  const f = await fixture(t, {
    describeSpec() {
      if (reenter) assert.throws(() => f.controller.shutdown(), { code: "OBSERVATION_REENTRANCY" });
      return {};
    },
  });
  await assert.rejects(f.controller.submit("retry", task(base)), {
    code: "OBSERVATION_REENTRANCY",
  });
  assertUnaccepted(f);
  reenter = false;
  const corrected = await f.controller.submit("retry", task(base));
  await settle(f.controller, corrected);
});
