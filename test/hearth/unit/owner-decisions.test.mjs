import assert from "node:assert/strict";
import test from "node:test";
import {
  captureRequest,
  hostSpecView,
  readAdmissionState,
  validateModelName,
  validateSubmit,
} from "../../../dist/packages/hearth/core/owner-admission.js";
import {
  classifyOwnerFault,
  ownerFaultError,
} from "../../../dist/packages/hearth/core/owner-fault.js";
import { inputRefusal, sendPath } from "../../../dist/packages/hearth/core/owner-input.js";
import {
  dependencies,
  dependencyFailure,
  nextQueuedIndex,
  providerActivity,
  queueWait,
} from "../../../dist/packages/hearth/core/owner-scheduling.js";
import { recoverUsage, settledUsage } from "../../../dist/packages/hearth/core/owner-usage.js";
import { addToLedger } from "../../../dist/packages/hearth/core/usage-ledger.js";

test("fault priority preserves even an empty diagnostic and never invents a fault", () => {
  const healthy = { closed: false, cleanupUncertain: false };
  assert.equal(classifyOwnerFault(healthy), undefined);
  const parent = { ...healthy, parentError: "history" };
  assert.equal(classifyOwnerFault(parent).code, "OWNER_PARENT_UNAVAILABLE");
  const both = { ...parent, internalError: "" };
  const error = ownerFaultError(classifyOwnerFault(both));
  assert.equal(error.code, "OWNER_INTERNAL_ERROR");
  assert.equal(error.details.error, "");
  const uncertain = { ...both, cleanupUncertain: true };
  assert.deepEqual(classifyOwnerFault(uncertain), { code: "OWNER_CLEANUP_UNCERTAIN" });
  assert.deepEqual(classifyOwnerFault({ ...uncertain, closed: true }), { code: "OWNER_CLOSED" });
});

test("capture canonicalizes before preparation and binds the admission kind", () => {
  const shared = { text: "first" };
  const input = { left: shared, right: shared, missing: undefined };
  const captured = captureRequest("submit", input);
  assert.deepEqual(captured, captureRequest("submit", { right: shared, left: shared }));
  assert.notEqual(captured.request_digest, captureRequest("answer", input).request_digest);
  shared.text = "later";
  assert.equal(captured.request.left.text, "first");
  assert.notEqual(captured.request.left, captured.request.right);
});

test("a broken admission reader is not an Off choice", () => {
  const off = Object.freeze({ enabled: false, revision: 0 });
  assert.deepEqual(
    readAdmissionState(() => off),
    off,
  );
  assert.throws(() => readAdmissionState(() => ({ ...off, revision: -1 })), {
    code: "INVALID_ADMISSION_STATE",
  });
});

test("creation and reuse diagnostics expose detached, immutable public fields only", () => {
  const spec = { provider: "local", cwd: "/fixture", context_snapshot: "private" };
  const request = { description: "Inspect", prompt: "Check", spec, name: "oak" };
  validateSubmit(request, "owner");
  validateModelName(request.name, []);
  const specView = hostSpecView(spec, () => ({ route: { name: "local" } }));
  assert.throws(() => validateModelName(request.name, [request]), { code: "AGENT_EXISTS" });
  assert.throws(() => hostSpecView(spec, () => ({ context_snapshot: "leak" })), {
    code: "INVALID_AGENT_SPEC",
  });
  const resume = { prompt: "Continue", resume: "a" };
  validateSubmit(resume, "owner", specView);
  assert.throws(
    () => validateSubmit({ ...resume, route: {} }, "owner", specView),
    (error) => {
      assert.equal(error.code, "IMMUTABLE_SPEC");
      assert.equal(Object.hasOwn(error.details.spec, "context_snapshot"), false);
      error.details.spec.route.name = "changed";
      assert.equal(specView.route.name, "local");
      return true;
    },
  );
  assert.throws(() => validateSubmit({ ...resume, resume: "missing", name: "oak" }, "owner"), {
    code: "AGENT_NOT_FOUND",
    details: { agent_id: "missing", owner_id: "owner" },
  });
});

function queued(provider, fields) {
  return { record: { status: "queued", phase: "queued", spec: { provider }, ...fields } };
}

test("queue selection skips saturated providers and pending dependencies without moving either", () => {
  const runs = {
    live: { record: { status: "stopping", phase: "executing", spec: { provider: "a" } } },
    announcing: { ...queued("b"), announcing: true },
    stopped: queued("b", { after: ["live"], stop_reason: "stop_requested" }),
    full: queued("a"),
    waiting: queued("b", { after: ["live"] }),
    ready: queued("b"),
    finalizing: queued("a", { phase: "finalizing", execution_exited: true }),
  };
  const lookup = (id) => runs[id];
  const queue = Object.freeze(["announcing", "stopped", "full", "waiting", "ready"]);
  const limit = () => 1;
  const providers = providerActivity(Object.values(runs), queue, lookup, limit);
  assert.deepEqual(
    [...providers.values()],
    [
      { provider: "a", active: 1, queued: 1, limit: 1 },
      { provider: "b", active: 0, queued: 4, limit: 1 },
    ],
  );
  const before = structuredClone(providers);
  assert.equal(nextQueuedIndex(queue, lookup, providers, false), 4);
  assert.equal(nextQueuedIndex(queue, lookup, providers, true), 2);
  assert.deepEqual(providers, before);
  assert.deepEqual(queueWait(runs.full, true, providers, lookup), { queued_for: "capacity" });
  assert.deepEqual(queueWait(runs.waiting, true, providers, lookup), {
    queued_for: "dependencies",
    blocked_by: ["live"],
  });
  assert.deepEqual(queueWait(runs.waiting, false, providers, lookup), { blocked_by: ["live"] });
  assert.deepEqual(queueWait(runs.stopped, true, providers, lookup), { blocked_by: ["live"] });
  assert.deepEqual(queueWait(runs.finalizing, true, providers, lookup), {});
});

test("a doomed Run keeps pending IDs but waits for nothing; the first failure names an Agent", () => {
  const run = queued("a", { after: ["second", "failed", "first", "stopped"] });
  const lookup = (id) => ({
    record: { name: `agent-${id}`, status: ["failed", "stopped"].includes(id) ? id : "running" },
  });
  assert.deepEqual(queueWait(run, true, new Map(), lookup), { blocked_by: ["second", "first"] });
  assert.deepEqual(dependencyFailure(dependencies(run, lookup).failed), {
    reason: "dependency_not_completed",
    error: "DEPENDENCY_NOT_COMPLETED: agent-failed (failed)",
  });
});

test("send decisions cannot join a new Run or answer a question, and spend no inbox capacity", () => {
  // Three legal messages, one UTF-16 unit short of the inbox limit.
  const inbox = Object.freeze(["a".repeat(16_384), "😀", "b".repeat(16_381)]);
  const agent = { current: "r", inbox };
  const run = { record: { agent_id: "a", run_id: "r", status: "running", phase: "initializing" } };
  assert.equal(sendPath(agent, run, "x"), "join");
  assert.throws(() => sendPath(agent, run, "xx"), { code: "UPDATE_LIMIT" });
  const composed = { record: { ...run.record, phase: "executing" } };
  assert.equal(sendPath(agent, composed, "xx"), "steer");
  assert.equal(sendPath(agent, { ...composed, question: "Why?" }, "xx"), "closed");
  const unsafe = { ...composed, quarantine: "history_error" };
  assert.throws(() => sendPath(agent, unsafe, "xx"), { code: "AGENT_UNAVAILABLE" });
  assert.equal(sendPath({ ...agent, current: "new" }, unsafe, "xx"), "closed");
  assert.equal(inputRefusal("send", "a", false).code, "RUN_INPUT_NOT_READY");
  assert.equal(inputRefusal("send", "a", true).code, "AGENT_UNAVAILABLE");
  assert.equal(inputRefusal("steer", "a", true).code, "RUN_INPUT_CLOSED");
});

test("stop and execution exit close an uncomposed prompt before the full inbox check", () => {
  const agent = { current: "r", inbox: Object.freeze(Array(8).fill("update")) };
  const record = { agent_id: "a", run_id: "r", status: "queued", phase: "queued" };
  const send = (state) => sendPath(agent, { record: { ...record, ...state } }, "next");
  assert.throws(() => send({}), { code: "UPDATE_LIMIT" });
  assert.equal(send({ stop_reason: "stop_requested" }), "closed");
  assert.equal(send({ execution_exited: true }), "closed");
});

test("only attempted work contributes a missing bill; recovery preserves both observed floors", () => {
  const all = ["input", "output", "cache_read", "cache_write", "cost"];
  assert.equal(settledUsage(undefined, undefined, false).contribution, undefined);
  const unknown = settledUsage(undefined, undefined, true);
  assert.equal(unknown.usage, undefined);
  assert.deepEqual(unknown.contribution.partial, all);
  assert.deepEqual(unknown.contribution.byModel, {});
  const ledger = (input) =>
    addToLedger(
      undefined,
      { input, output: 0, cache_read: 0, cache_write: 0, cost: 0 },
      "local/model",
    );
  const observed = ledger(7),
    previous = ledger(3);
  assert.deepEqual(settledUsage(observed, ledger(5), true).contribution, observed);
  const recovered = recoverUsage(observed, previous);
  assert.equal(recovered.usage.total.input, 7);
  assert.equal(recovered.unreported.total.input, 10);
  assert.deepEqual(recovered.unreported.partial, all);
  assert.deepEqual(observed, ledger(7));
  assert.deepEqual(previous, ledger(3));
});
