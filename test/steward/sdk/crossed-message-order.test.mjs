// Real parent and communication tools, Owner, input gate and Pi session. The lease and
// child assembly/readiness are fixture substitutes; no approval, live model or network.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { controlledProvider } from "../../support/controlled-provider.mjs";

// Isolate resource discovery before loading Pi. The sentinel bounds ancestor
// discovery even if TMPDIR itself is inside another project.
const home = await mkdtemp(join(tmpdir(), "alehouse-crossed-message-"));
Object.assign(process.env, {
  HOME: home,
  PI_CODING_AGENT_DIR: join(home, "agent"),
  XDG_CONFIG_HOME: join(home, "config"),
  XDG_STATE_HOME: join(home, "state"),
  XDG_DATA_HOME: join(home, "data"),
  XDG_CACHE_HOME: join(home, "cache"),
});
test.after(() => rm(home, { recursive: true, force: true }));
await mkdir(join(home, ".git"));
const sdk = await import("@earendil-works/pi-coding-agent");
const ai = await import("@earendil-works/pi-ai");
const { OwnerController } = await import("../../../dist/packages/hearth/core/owner-controller.js");
const { hearthView } = await import("../../support/memory-lease.mjs");
const { ChildRunGate, PiAgentSessionAdapter } =
  await import("../../../dist/packages/hearth/runtime/agent-session.js");
const { disposeChildSession } = await import("../../support/child-disposal.mjs");
const { createCommunicationTools } =
  await import("../../../dist/packages/hearth/tools/communication-tools.js");
const { create, send, toolsFor } = await import("../../support/owner-tools-fixture.mjs");

const agent = "orca";
const prompt = "Compare checksums.";
const report = '  A changes the checksum.\nKeep these "report bytes". 🚀\n';
const priorReport = "Comparison started.";
const instruction = 'Choose A.\n\nKeep "this exact line".';
const update = (message) => ({ agent, task: 1, label: "comparison", message });
const receipt = (n) => `Task #1, Update #${n} queued. Continue working.`;
const tellCall = (id, message) => ({
  tools: [{ type: "toolCall", id, name: "tell_parent", arguments: { message } }],
});

function barrier() {
  const reached = Promise.withResolvers();
  const release = Promise.withResolvers();
  return {
    reached: reached.promise,
    release: release.resolve,
    async hold() {
      reached.resolve();
      await release.promise;
    },
  };
}

for (const steerFirst of [false, true]) {
  test(
    steerFirst
      ? "a steer admitted before a child report crosses it exactly once with its admission timing"
      : "a report admitted before a parent send is published once and the instruction stays unsent",
    { timeout: 10_000 },
    async (t) => {
      const proceed = Promise.withResolvers();
      const beforeReport = barrier(),
        afterReport = barrier(),
        beforeSteer = barrier();
      t.after(() => {
        proceed.resolve();
        beforeReport.release();
        afterReport.release();
        beforeSteer.release();
      });
      const network = t.mock.method(globalThis, "fetch", () =>
        assert.fail("unexpected network IO"),
      );
      const cwd = await mkdtemp(join(home, "run-"));
      const provider = controlledProvider(ai);
      let attempts = 0;
      provider.respond(async () => {
        const attempt = ++attempts;
        if (steerFirst && attempt === 1) {
          await proceed.promise;
          return tellCall("baseline", priorReport);
        }
        if (attempt === (steerFirst ? 2 : 1)) {
          await beforeReport.hold();
          return tellCall("crossing", report);
        }
        return { text: "Finished the comparison." };
      });
      const runtime = await sdk.ModelRuntime.create({
        credentials: new ai.InMemoryCredentialStore(),
        modelsPath: null,
        modelsStore: new ai.InMemoryModelsStore(),
        allowModelNetwork: false,
        refreshOnCreate: false,
      });
      runtime.registerProvider("fixture", provider.config);
      const gate = new ChildRunGate();
      const settingsManager = sdk.SettingsManager.inMemory({
        compaction: { enabled: false },
        cacheWarming: "off",
        retry: { enabled: false },
      });
      const resourceLoader = new sdk.DefaultResourceLoader({
        cwd,
        agentDir: cwd,
        settingsManager,
        noExtensions: true,
        noSkills: true,
        noThemes: true,
        noPromptTemplates: true,
        noContextFiles: true,
        extensionFactories: [
          (pi) =>
            pi.on("tool_result", async (event) => {
              // The real tell_parent has returned; hold Pi before the next request.
              if (event.toolCallId === "crossing") await afterReport.hold();
            }),
          gate.extension,
        ],
      });
      await resourceLoader.reload();
      assert.deepEqual(resourceLoader.getExtensions().errors, []);
      let activeRun;
      const { session } = await sdk.createAgentSession({
        cwd,
        agentDir: cwd,
        settingsManager,
        sessionManager: sdk.SessionManager.inMemory(cwd),
        resourceLoader,
        modelRuntime: runtime,
        model: runtime.getModel("fixture", "controlled"),
        tools: ["tell_parent"],
        customTools: createCommunicationTools(() => activeRun, gate),
      });
      const parentBus = sdk.createEventBus();
      const adapter = new PiAgentSessionAdapter({
        session,
        dispose: () => disposeChildSession(session, parentBus),
        gate,
        readiness() {},
      });
      let controller,
        childClaimed = false;
      t.after(async () => {
        if (controller) assert.equal((await controller.shutdown(3000)).closed, true);
        if (!childClaimed) assert.equal((await adapter.dispose()).shutdownExited, true);
        assert.equal(network.mock.callCount(), 0);
      });
      await session.bindExtensions({});
      const owner_id = randomUUID();
      const queued = Promise.withResolvers();
      let steers = 0;
      controller = await OwnerController.open({
        describeSpec: hearthView,
        owner: { owner_id, generation: randomUUID(), assertHeld() {}, close() {} },
        async createSession() {
          childClaimed = true;
          return {
            session_id: adapter.session_id,
            async run(text, callbacks, identity) {
              activeRun = { callbacks, task: identity.task };
              try {
                return await adapter.run(text, callbacks, identity);
              } finally {
                activeRun = undefined;
              }
            },
            canInput: () => adapter.canInput(),
            async steer(...args) {
              steers++;
              if (steerFirst) await beforeSteer.hold();
              const admitted = await adapter.steer(...args);
              queued.resolve(admitted);
              return admitted;
            },
            stop: () => adapter.stop(),
            clearInputs: () => adapter.clearInputs(),
            dispose: () => adapter.dispose(),
          };
        },
      });
      const { call } = toolsFor({ controller, owner_id });
      const sendInstruction = () =>
        call("agent_send", send(agent, { message: instruction }), "crossed-send");
      await call("agent_spawn", create({ agent, prompt, label: "comparison" }));
      proceed.resolve();
      await beforeReport.reached;

      let initial;
      if (steerFirst) {
        // A published report still counts toward timing, but no longer gates a send.
        assert.deepEqual((await call("agent_read", { agent })).updates, [update(priorReport)]);
        initial = await sendInstruction();
        assert.equal(initial.action.delivery, "steered");
        assert.equal(initial.updates, undefined);
        await beforeSteer.reached;
      }
      beforeReport.release();
      await afterReport.reached;

      // An accepted send replay snapshots the live FIFO (default wait=false).
      // A fresh refusal with queued updates reports reason "update" instead.
      const published = await sendInstruction();
      assert.equal(published.reason, steerFirst ? "not_waited" : "update");
      assert.deepEqual(published.updates, [update(report)]);
      const replay = await sendInstruction();
      assert.equal(replay.reason, "not_waited");
      assert.equal(replay.updates, undefined);
      assert.equal(
        (await call("agent_wait", { agents: [agent], timeout_sec: 0 })).updates,
        undefined,
      );
      for (const reply of [published, replay]) {
        assert.equal(Object.hasOwn(reply, "sent"), false);
        if (steerFirst) assert.deepEqual(reply.action, initial.action);
        else
          assert.deepEqual(reply.action, {
            type: "agent_send",
            agent,
            task: 1,
            delivery: "refused_unread_updates",
          });
      }
      if (steerFirst) {
        beforeSteer.release();
        assert.equal(await queued.promise, true);
      }
      afterReport.release();
      const { run_id } = controller.findAgent(agent);
      assert.equal(
        await controller.waitForRuns([run_id], { mode: "all", timeout_ms: 2500 }),
        "ready",
      );
      assert.equal(controller.view(run_id).status, "completed");
      assert.equal(steers, steerFirst ? 1 : 0);
      assert.equal(provider.requests.length, steerFirst ? 3 : 2);

      const visible = provider.requests
        .at(-1)
        .context.messages.filter(({ role }) => role === "user" || role === "toolResult")
        .map(({ role, content }) => ({
          role,
          text:
            typeof content === "string"
              ? content
              : content
                  .filter(({ type }) => type === "text")
                  .map(({ text }) => text)
                  .join(""),
        }));
      const expected = [
        { role: "user", text: prompt },
        { role: "toolResult", text: receipt(1) },
      ];
      if (steerFirst) {
        const steer = visible.pop();
        assert.equal(steer?.role, "user");
        const [note, ...body] = steer.text.split("\n\n");
        assert.match(note, /accepted for task #1, child updates queued on that task: 1\./);
        assert.match(note, /does not acknowledge or approve later updates/);
        assert.equal(body.join("\n\n"), instruction);
        expected.push({ role: "toolResult", text: receipt(2) });
      }
      assert.deepEqual(visible, expected);
    },
  );
}
