import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OwnerController } from "../../dist/packages/hearth/core/owner-controller.js";
import { boundedOutput } from "../../dist/packages/hearth/core/result-text.js";
import { memoryLease, hearthView } from "./memory-lease.mjs";
import { assertOwnerInvariants } from "./owner-invariants.mjs";

export const deferred = () => Promise.withResolvers();
export const spec = {
  provider: "fixture",
  model: "controlled",
  thinking: "off",
  role: "worker",
  difficulty: 3,
  cwd: "/tmp",
};
export const task = (prompt, rest = {}) => ({ prompt, description: prompt, spec, ...rest });
export const errorCode = (code) => (error) => error.code === code;
export class FakePort {
  session_id = randomUUID();
  calls = [];
  inputs = [];
  stopped = 0;
  disposed = 0;
  streaming = false;
  async run(prompt, callbacks, identity) {
    const done = deferred();
    this.callbacks = callbacks;
    this.streaming = true;
    this.calls.push({ prompt, done, identity });
    callbacks.inputEntered();
    callbacks.turnStart();
    try {
      return await done.promise;
    } finally {
      this.streaming = false;
    }
  }
  canInput() {
    return this.streaming;
  }
  finish(text = "done", kind = "success", error, model_stop_reason) {
    this.callbacks.output(boundedOutput(text, 1_048_576));
    this.callbacks.turnEnd();
    this.calls
      .at(-1)
      .done.resolve({ kind, error, model_stop_reason, output: boundedOutput(text, 1_048_576) });
  }
  origins = [];
  async steer(message, valid, origin) {
    await this.deliveryGate?.promise;
    if (!valid()) return false;
    this.inputs.push(message);
    this.origins.push(origin);
    return true;
  }
  async stop() {
    this.stopped++;
    if (this.autoStop) this.finish("partial", "aborted");
  }
  clearInputs() {
    return this.inputs.splice(0);
  }
  async dispose() {
    this.disposed++;
    return { shutdownExited: true, errors: [] };
  }
}
function cleanupFailure(errors) {
  if (errors.length === 1) return errors[0];
  if (errors.length > 1)
    return new AggregateError(
      errors,
      errors.map((error) => (error instanceof Error ? error.message : String(error))).join("; "),
    );
  return undefined;
}
// One teardown: node:test after hooks are FIFO, so a gate release registered
// after fixture() runs too late and an init/history failure is reported as a
// retained owner. beforeShutdown runs first, then the live invariant, and
// shutdown still drains if either throws. Do not unlock a truly uncertain owner.
async function releaseFixture({
  controller,
  owner,
  ports,
  beforeShutdown,
  cleanupUncertainExpected,
}) {
  const errors = [];
  const capture = (error) => {
    errors.push(error);
  };
  try {
    try {
      await beforeShutdown?.();
    } catch (error) {
      capture(error);
    }
    try {
      assertOwnerInvariants(controller, "pre-shutdown");
    } catch (error) {
      capture(error);
    }
  } finally {
    try {
      for (const port of ports) {
        port.deliveryGate?.resolve();
        if (port.streaming) port.finish("test cleanup", "aborted");
      }
    } catch (error) {
      capture(error);
    }
    let report;
    try {
      report = await controller.shutdown(1000);
    } catch (error) {
      capture(error);
    }
    try {
      assertOwnerInvariants(controller);
    } catch (error) {
      capture(error);
    }
    try {
      if (report && !report.closed) {
        if (
          !cleanupUncertainExpected ||
          !report.cleanup_uncertain ||
          report.active ||
          report.finalizing ||
          report.cleaning ||
          ports.some((port) => port.streaming)
        ) {
          capture(new Error(`fixture retained owner: ${JSON.stringify(report)}`));
        } else {
          // Test-only cleanup of a simulated uncertain report, with no live child.
          // The controller is required to REFUSE unlocking in the assertions.
          owner.close();
        }
      }
    } catch (error) {
      capture(error);
    }
  }
  const error = cleanupFailure(errors);
  if (error) throw error;
}
export async function fixture(t, options = {}) {
  const owner_id = options.owner_id ?? randomUUID();
  const ports = [];
  const events = [];
  const owner = memoryLease(owner_id);
  const pinned = options.omitLimits ? {} : { concurrency: 1, resident_limit: 8, queue_limit: 16 };
  // Most fixtures exercise Steward's flat projection. Plain Hearth tests
  // opt out explicitly and get no Steward tool vocabulary by default.
  const plain = options.family === "plain";
  const controller = await OwnerController.open({
    ...(plain ? {} : { describeSpec: hearthView }),
    owner,
    ...pinned,
    createSession: async () => {
      const port = new FakePort();
      ports.push(port);
      if (options.history)
        port.history = {
          begin: async (run) => {
            await options.history("begin", run);
            return { ...run, session_id: port.session_id, start_entry_id: "aaaaaaaa" };
          },
          finish: async (ref, record, output) => {
            await options.history("finish", record, output);
            return { ...ref, end_entry_id: "bbbbbbbb" };
          },
        };
      return port;
    },
    onContextChange: (event) => {
      events.push(event);
    },
    ...options.controller,
  });
  t.after(() =>
    releaseFixture({
      controller,
      owner,
      ports,
      beforeShutdown: options.beforeShutdown,
      cleanupUncertainExpected: options.cleanupUncertainExpected,
    }),
  );
  return { controller, owner, owner_id, ports, events };
}
export async function tick() {
  await new Promise((resolve) => setImmediate(resolve));
}
export async function until(predicate) {
  const deadline = performance.now() + 3000;
  while (!predicate()) {
    if (performance.now() > deadline) throw new Error("fixture condition timed out");
    await tick();
  }
}
// Lifecycle assertion helper only: never publishes updates, finished reminders or faults.
export async function ended(controller, run) {
  assert.equal(
    await controller.waitForRuns([run.run_id], { mode: "all", timeout_ms: 3000 }),
    "ready",
  );
  return { snapshots: [controller.view(run.run_id)], results: [controller.getResult(run.run_id)] };
}
