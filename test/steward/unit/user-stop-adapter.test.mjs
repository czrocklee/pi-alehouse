import assert from "node:assert/strict";
import test from "node:test";
import {
  userStopMessage,
  requestUserStop,
} from "../../../dist/packages/steward/runtime/user-stop.js";

const snapshot = { run_id: "original-run", name: "otter", task: 3 };
const accepted = () => ({
  result: "stop_requested",
  already_stopping: false,
  snapshot: { ...snapshot },
});

test("a user stop records core origin and queues a non-triggering parent-model notice", () => {
  const calls = [],
    messages = [];
  const result = requestUserStop(
    (id) => {
      calls.push(id);
      return accepted();
    },
    {
      sendMessage(message, options) {
        messages.push({ message, options });
      },
    },
    snapshot.run_id,
  );
  assert.deepEqual(calls, [snapshot.run_id], "the session's user Stop records the origin");
  assert.deepEqual(result, { result: "stop_requested", already_stopping: false });
  assert.equal(messages.length, 1);
  const { message, options } = messages[0];
  assert.equal(message.customType, userStopMessage);
  assert.equal(message.display, true);
  assert.deepEqual(options, { triggerTurn: false });
  assert.deepEqual(message.details, {
    agent: "otter",
    task: 3,
    run_id: "original-run",
    stop_source: "user",
  });
  assert.match(message.content, /"agent":"otter","task":3/);
  assert.match(message.content, /Do not automatically resume or redelegate/);
  assert.match(message.content, /not confirmed execution exit/);
});

for (const [result, already_stopping] of [
  ["stop_requested", true],
  ["already_terminal", false],
  ["already_exited", false],
])
  test(`a no-op user stop does not announce a new stop (${result}, stopping=${already_stopping})`, () => {
    const reply = requestUserStop(
      () => ({ result, already_stopping, snapshot }),
      {
        sendMessage() {
          assert.fail("a no-op must not be misreported as a new user stop");
        },
      },
      snapshot.run_id,
    );
    assert.deepEqual(reply, { result, already_stopping });
  });

test("a command rejection is not announced or retried", () => {
  let requests = 0;
  assert.throws(
    () =>
      requestUserStop(
        () => {
          requests++;
          throw new Error("STOP_REJECTED");
        },
        {
          sendMessage() {
            assert.fail("rejected stop is not an accepted user action");
          },
        },
        snapshot.run_id,
      ),
    /STOP_REJECTED/,
  );
  assert.equal(requests, 1);
});

test("a parent-message failure cannot turn an accepted stop into a rejected command", () => {
  let requests = 0;
  const reply = requestUserStop(
    () => {
      requests++;
      return accepted();
    },
    {
      sendMessage() {
        throw new Error("MESSAGE_QUEUE_FAILED");
      },
    },
    snapshot.run_id,
  );
  assert.equal(requests, 1);
  assert.equal(reply.result, "stop_requested");
  assert.equal(reply.already_stopping, false);
  assert.deepEqual(reply.warnings, [
    "The stop request was accepted, but its parent-model notice could not be queued.",
  ]);
});
