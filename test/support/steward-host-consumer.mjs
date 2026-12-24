// Copied beside product-smoke.mjs into the isolated installed preview consumer.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import * as ai from "@earendil-works/pi-ai";
import {
  createAgentSession,
  createBashToolDefinition,
  createReadToolDefinition,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { openStewardSession } from "@pi-alehouse/steward/host";
import { controlledProvider } from "./controlled-provider.mjs";

const role = "scout";
const agent = "finch";
const prompt =
  "Check the allowed and denied fixture reads and printf calls, and report the outcome.";
const label = "Check fixture policy";
const childTools = ["read", "bash"];
const allowedText = "Synthetic allowed fixture content.";
const deniedText = "Synthetic denied fixture content; never returned by the model's read.";
const bashOutput = "host-scout-ok";
const deniedBashOutput = "host-scout-denied";
const allowedBash = { command: `builtin printf '%s' '${bashOutput}'`, timeout: 2 };
const deniedBash = { command: `builtin printf '%s' '${deniedBashOutput}'`, timeout: 2 };
const denial = "Fixture host policy denies this tool call.";
const update = "Observed the fixture read and Bash policy.";
const final = "The allowed read and printf succeeded. The other read and printf were refused.";

const call = (id, name, args) => ({
  tools: [{ type: "toolCall", id, name, arguments: args }],
});
const toolNames = (tools) => tools.map(({ name }) => name).sort();

function modelToolResult(request, toolCallId, name, isError = false) {
  const results = request.context.messages.filter(
    (message) => message.role === "toolResult" && message.toolCallId === toolCallId,
  );
  assert.equal(results.length, 1, `Model must see one ${name} result (${toolCallId})`);
  assert.equal(results[0].toolName, name);
  assert.equal(results[0].isError, isError, JSON.stringify(results[0].content));
  return results[0].content
    .map(({ type, text }) => {
      assert.equal(type, "text");
      return text;
    })
    .join("");
}

export async function checkStewardHostConsumer({ cwd, agentDir, yamlPath }) {
  const saved = readFileSync(yamlPath, "utf8");
  const sessionDir = join(agentDir, "host-sessions");
  const allowedPath = join(cwd, "host-policy-allow.txt");
  const deniedPath = join(cwd, "host-policy-deny.txt");
  // A pathname in the role is literal text, not a source of prompt content.
  const instructions = deniedPath;
  const configured = `version: 1
delegation:
  enabled: true
  childSkills: false
  roles:
    ${role}:
      description: Scout local fixtures with scoped reads and Bash
      instructions: ${JSON.stringify(instructions)}
      tools: [${childTools.join(", ")}]
  models:
    defaultPreset: team
    presets:
      team:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: host-bound-child/controlled, effort: off }`).join("\n")}
`;
  writeFileSync(allowedPath, allowedText, { flag: "wx" });
  writeFileSync(deniedPath, deniedText, { flag: "wx" });

  const runtime = await ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(),
    modelsPath: null,
    modelsStore: new ai.InMemoryModelsStore(),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  const parentProvider = controlledProvider(ai);
  const childProvider = controlledProvider(ai);
  runtime.registerProvider("host-parent", parentProvider.config);
  runtime.registerProvider("host-bound-child", childProvider.config);
  const parentModel = runtime.getModel("host-parent", "controlled");
  assert(parentModel);

  async function exercise(expectedState) {
    const errors = [];
    const requests = [];
    const gateCalls = [];
    const hostReadPaths = [];
    const children = new Map();
    const lifecycle = [];
    const released = [];
    let checkedBinding;
    let open;
    let ownerClosed = false;
    let delegation;
    let parent;
    let parentContext;
    const bindings = { mode: "rpc", onError: (error) => errors.push(error) };
    const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
    const resourceLoader = new DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noSkills: true,
      extensionFactories: [
        (pi) => {
          for (const event of ["session-created", "bound", "disposed"]) {
            pi.events.on(`pi-alehouse:hearth:child-${event}:v1`, (data) =>
              lifecycle.push({ event, data }),
            );
            // A permission plugin following pi-subagents links children by these.
            const alias = `subagents:child:${event}`;
            pi.events.on(alias, (data) => lifecycle.push({ event: alias, data }));
          }
          pi.on("session_start", async (_event, ctx) => {
            parentContext = ctx;
            const host = {
              get sdk() {
                assert.equal(expectedState, "open", "Off/no roles must not read SDK inputs");
                return {
                  parentEvents: pi.events,
                  modelRuntime: runtime,
                  prepare,
                  lifecycle: { assertBound, assertReleased },
                };
              },
            };
            open = (openSession = openStewardSession) => openSession(ctx, host);
            delegation = await open();
            if (delegation.state === "open") {
              for (const tool of delegation.tools) pi.registerTool(tool);
            }
          });
        },
      ],
    });

    async function assertOwnerLocked(message, openSession) {
      let duplicate;
      try {
        await assert.rejects(
          async () => {
            duplicate = await open(openSession);
          },
          { code: "OWNER_LOCKED" },
          message,
        );
      } finally {
        if (duplicate?.state === "open")
          assert.equal((await duplicate.shutdown(5_000)).closed, true);
      }
    }

    function assertParentLink(parentSessionId) {
      assert.equal(parentContext.sessionManager, parent.sessionManager);
      assert.equal(parentContext.sessionManager.getSessionId(), parentSessionId);
    }

    function assertBound(binding) {
      assert.equal(binding.parentSessionId, parent.sessionId);
      const checkChild = children.get(binding.sessionId);
      assert(checkChild, "The fixture policy must have started on the bound child");
      checkChild();
      checkedBinding ??= { ...binding };
      assert.deepEqual(binding, checkedBinding);
    }

    function assertReleased(binding) {
      assertParentLink(binding.parentSessionId);
      assert.deepEqual(binding, checkedBinding);
      assert(!children.has(binding.sessionId), "Child shutdown must retire the fixture policy");
      assert.equal(lifecycle.at(-1)?.event, "subagents:child:disposed");
      assert.equal(lifecycle.at(-1).data.sessionId, binding.sessionId);
      released.push({ ...binding });
    }

    async function prepare({ runGate, communicationTools, agentId, ...spec }) {
      requests.push(agentId);
      assert.equal(typeof agentId, "string");
      assert(agentId && agentId !== parent.sessionId);
      assert.deepEqual(spec, {
        parentSessionId: parent.sessionId,
        name: agent,
        role,
        instructions,
        cwd,
        projectTrusted: false,
        provider: "host-bound-child",
        model: "controlled",
        thinking: "off",
        tools: [...childTools, "tell_parent", "ask_parent"],
        childSkills: false,
      });
      assert.deepEqual(toolNames(communicationTools), ["ask_parent", "tell_parent"]);
      assertParentLink(spec.parentSessionId);
      const parentFile = parent.sessionManager.getSessionFile();
      assert(parentFile);
      const childSettings = SettingsManager.inMemory(
        { cacheWarming: "off", compaction: { enabled: false }, retry: { enabled: false } },
        { projectTrusted: spec.projectTrusted },
      );
      let childManager;
      let binding;
      const assertLink = (ctx) => {
        assertParentLink(binding.parentSessionId);
        assert.equal(ctx.sessionManager, childManager);
        assert.notEqual(ctx.sessionManager, parent.sessionManager);
        assert.equal(childManager.getSessionId(), binding.sessionId);
        assert.notEqual(binding.sessionId, parent.sessionId);
        assert.equal(childManager.getSessionFile(), undefined);
        assert.equal(childManager.getHeader().parentSession, parentFile);
        assert.equal(parent.sessionManager.getSessionFile(), parentFile);
        assert.equal(ctx.cwd, spec.cwd);
        assert.equal(ctx.isProjectTrusted(), spec.projectTrusted);
      };
      // Real tool_call hook in the actual child runner. This is only a synthetic
      // host policy for one file and one literal command, not Alehouse authority.
      const fixturePolicy = (pi) => {
        pi.on("session_start", (_event, ctx) => {
          assert.equal(childManager, undefined, "The fixture policy must start once");
          childManager = ctx.sessionManager;
          binding = {
            parentSessionId: spec.parentSessionId,
            sessionId: childManager.getSessionId(),
          };
          assertLink(ctx);
          lifecycle.push({ event: "session_start", data: binding });
          children.set(binding.sessionId, () => assertLink(ctx));
        });
        pi.on("tool_call", (event, ctx) => {
          assertLink(ctx);
          assert(children.has(binding.sessionId), "Tool calls require a live fixture binding");
          const { toolCallId, toolName, input } = event;
          const allowed =
            toolName === "tell_parent" ||
            (toolName === "read" && input.path === allowedPath) ||
            (toolName === "bash" &&
              Object.keys(input).length === 2 &&
              input.command === allowedBash.command &&
              input.timeout === allowedBash.timeout);
          gateCalls.push({ toolCallId, toolName, input: structuredClone(input), allowed });
          if (!allowed) return { block: true, reason: denial };
        });
        pi.on("session_shutdown", (_event, ctx) => {
          assertLink(ctx);
          assert(children.delete(binding.sessionId));
          lifecycle.push({ event: "session_shutdown", data: binding });
        });
      };
      const childLoader = new DefaultResourceLoader({
        cwd: spec.cwd,
        agentDir,
        settingsManager: childSettings,
        noExtensions: true,
        noContextFiles: true,
        noSkills: !spec.childSkills,
        noThemes: true,
        noPromptTemplates: true,
        appendSystemPrompt: [],
        appendSystemPromptOverride: () => [spec.instructions],
        extensionFactories: [fixturePolicy, runGate],
      });
      await childLoader.reload();
      const read = createReadToolDefinition(spec.cwd);
      return {
        resourceLoader: childLoader,
        settingsManager: childSettings,
        tools: [
          {
            ...read,
            // Keep the SDK read behavior but observe this host definition, not a builtin fallback.
            execute(toolCallId, input, ...args) {
              hostReadPaths.push(input.path);
              return read.execute(toolCallId, input, ...args);
            },
          },
          createBashToolDefinition(spec.cwd),
        ],
      };
    }

    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    ({ session: parent } = await createAgentSession({
      cwd,
      agentDir,
      resourceLoader,
      settingsManager,
      sessionManager:
        expectedState === "open"
          ? SessionManager.create(cwd, sessionDir)
          : SessionManager.inMemory(cwd),
      modelRuntime: runtime,
      model: parentModel,
      thinkingLevel: "off",
      noTools: "builtin",
    }));
    try {
      await parent.bindExtensions(bindings);
      assert.deepEqual(errors, []);
      assert.equal(delegation?.state, expectedState);
      if (delegation.state !== "open") {
        assert.deepEqual(parent.getActiveToolNames(), []);
        assert.deepEqual(requests, []);
        assert.deepEqual(lifecycle, []);
        assert.equal(parentProvider.requests.length, 0);
        assert.equal(childProvider.requests.length, 0);
        return;
      }
      assert.deepEqual(requests, [], "Opening the parent must not prepare a child");
      assert.deepEqual(lifecycle, [], "Opening the parent must not create a child");
      assert.deepEqual([...parent.getActiveToolNames()].sort(), toolNames(delegation.tools));
      // The installed package's defaults.yaml supplies the starting mode.
      const spawnTool = delegation.tools.find(({ name }) => name === "agent_spawn");
      assert.equal(spawnTool?.promptGuidelines?.length, 1);
      assert.match(spawnTool.promptGuidelines[0], /^Lead the work: /);

      childProvider.respond(async () => {
        switch (childProvider.requests.length) {
          case 1:
            return call("host-allowed", "read", { path: allowedPath });
          case 2:
            return call("host-denied", "read", { path: deniedPath });
          case 3:
            return call("host-bash-allowed", "bash", allowedBash);
          case 4:
            return call("host-bash-denied", "bash", deniedBash);
          case 5:
            return call("host-update", "tell_parent", { message: update });
          case 6:
            return { text: final };
          default:
            throw new Error("Unexpected child fixture model request");
        }
      });
      async function callParent(name, args) {
        const start = parentProvider.requests.length;
        const id = `host-parent-${start + 1}`;
        parentProvider.respond(async () =>
          parentProvider.requests.length === start + 1 ? call(id, name, args) : { text: "Done." },
        );
        await parent.prompt(`Execute the scoped fixture step: ${name}.`);
        assert.deepEqual(errors, []);
        assert.equal(parentProvider.requests.length, start + 2, name);
        return JSON.parse(modelToolResult(parentProvider.requests[start + 1], id, name));
      }

      const spawn = await callParent("agent_spawn", {
        agent,
        role: role,
        reasoning_difficulty: 1,
        prompt,
        label,
        wait: false,
      });
      assert.deepEqual(spawn.action, { type: "agent_spawn", agent, task: 1 });
      assert.equal(spawn.reason, "not_waited");
      const wait = () => callParent("agent_wait", { agents: [agent], timeout_sec: 5 });
      const firstWait = await wait();
      const settled = firstWait.reason === "update" ? await wait() : firstWait;
      assert.equal(settled.reason, "done", JSON.stringify(settled));
      assert.deepEqual(settled.tasks, [
        { agent, task: 1, status: "completed", label, result: final },
      ]);
      const read = await callParent("agent_read", { agent, task: 1 });
      assert.equal(read.reason, "snapshot");
      assert.deepEqual(read.tasks, settled.tasks);
      assert(!Object.hasOwn(read.tasks[0], "next_cursor"), "The whole result fits in one page");
      assert.deepEqual(
        [spawn, firstWait, ...(settled === firstWait ? [] : [settled]), read].flatMap(
          ({ updates }) => updates ?? [],
        ),
        [{ agent, task: 1, label, message: update }],
        "Only one live update from the actual child reaches the parent model",
      );
      assert.equal(requests.length, 1);
      assert.equal(childProvider.requests.length, 6);
      const [initial, sawAllow, sawDeny, sawBashAllow, sawBashDeny, sawUpdate] =
        childProvider.requests;
      const exactTools = [...childTools, "tell_parent", "ask_parent"].sort();
      for (const request of childProvider.requests) {
        assert.equal(request.model.provider, "host-bound-child");
        assert.equal(request.model.id, "controlled");
        assert.deepEqual(toolNames(request.context.tools), exactTools);
      }
      assert(initial.context.systemPrompt.includes(instructions));
      assert(!initial.context.systemPrompt.includes(deniedText), "Never read role text as a path");
      assert(
        initial.context.messages.some(
          (message) => message.role === "user" && JSON.stringify(message.content).includes(prompt),
        ),
      );
      assert.equal(modelToolResult(sawAllow, "host-allowed", "read"), allowedText);
      assert.deepEqual(hostReadPaths, [allowedPath], "Only the allowed read used the host tool");
      assert.equal(modelToolResult(sawDeny, "host-denied", "read", true), denial);
      assert(!JSON.stringify(sawDeny.context.messages).includes(deniedText));
      assert.equal(modelToolResult(sawBashAllow, "host-bash-allowed", "bash"), bashOutput);
      assert.equal(modelToolResult(sawBashDeny, "host-bash-denied", "bash", true), denial);
      assert.equal(
        modelToolResult(sawUpdate, "host-update", "tell_parent"),
        "Task #1, Update #1 queued. Continue working.",
      );
      assert.deepEqual(gateCalls, [
        {
          toolCallId: "host-allowed",
          toolName: "read",
          input: { path: allowedPath },
          allowed: true,
        },
        {
          toolCallId: "host-denied",
          toolName: "read",
          input: { path: deniedPath },
          allowed: false,
        },
        { toolCallId: "host-bash-allowed", toolName: "bash", input: allowedBash, allowed: true },
        { toolCallId: "host-bash-denied", toolName: "bash", input: deniedBash, allowed: false },
        {
          toolCallId: "host-update",
          toolName: "tell_parent",
          input: { message: update },
          allowed: true,
        },
      ]);
      assert.deepEqual(
        lifecycle.map(({ event }) => event),
        [
          "session-created",
          "subagents:child:session-created",
          "session_start",
          "bound",
          "subagents:child:bound",
        ],
      );
      assert.equal(lifecycle[1].data, lifecycle[0].data);
      assert.equal(lifecycle[4].data, lifecycle[3].data);
      const childBinding = lifecycle[2].data;
      assert.deepEqual(checkedBinding, childBinding);
      for (const { data } of lifecycle) {
        assert.equal(data.parentSessionId, parent.sessionId);
        assert.equal(data.sessionId, childBinding.sessionId);
      }
      // A separately evaluated copy of the installed entry in this runtime
      // must see the same reservation. This isn't a Pi session reload.
      const secondEntry = await import(
        `${import.meta.resolve("@pi-alehouse/steward/host")}?second`
      );
      assert.notEqual(secondEntry.openStewardSession, openStewardSession);
      await assertOwnerLocked(
        "A second open cannot share the live parent Owner",
        secondEntry.openStewardSession,
      );
      assert.equal((await callParent("agent_kill", { agent })).agent_status, "released");
      assert.deepEqual(
        lifecycle.slice(5).map(({ event }) => event),
        ["session_shutdown", "disposed", "subagents:child:disposed"],
      );
      assert.deepEqual(lifecycle[5].data, childBinding);
      assert.deepEqual(lifecycle[6].data, { sessionId: childBinding.sessionId });
      assert.equal(lifecycle[7].data, lifecycle[6].data);
      assert.deepEqual(released, [childBinding]);
      assert.equal(children.size, 0);
      await assertOwnerLocked("Agent release does not unlock its Owner");
      ({ closed: ownerClosed } = await delegation.shutdown(5_000));
      assert.equal(ownerClosed, true);
      parent.setActiveToolsByName([]);
      const reopened = await open();
      assert.equal(reopened.state, "open");
      try {
        assert.deepEqual(toolNames(reopened.tools), toolNames(delegation.tools));
        assert(
          reopened.tools.every((tool) => !delegation.tools.includes(tool)),
          "Use fresh tools",
        );
        assert.deepEqual(parent.getActiveToolNames(), [], "Do not reuse the old Owner's tools");
      } finally {
        assert.equal((await reopened.shutdown(5_000)).closed, true);
      }
      assert.equal(requests.length, 1, "Duplicate opens and reopening must not prepare children");
      assert.equal(lifecycle.length, 8, "Only the original child has a lifecycle");
    } finally {
      try {
        if (delegation?.state === "open" && !ownerClosed) await delegation.shutdown(5_000);
        await parent.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        assert.deepEqual(errors, [], "No parent extension errors through shutdown");
      } finally {
        parent.dispose();
      }
    }
  }

  try {
    writeFileSync(yamlPath, "version: 1\n");
    await exercise("no_roles");
    writeFileSync(yamlPath, configured.replace("enabled: true", "enabled: false"));
    await exercise("off");
    writeFileSync(yamlPath, configured);
    await exercise("open");
    assert.equal(readFileSync(yamlPath, "utf8"), configured, "Host-bound work does not save YAML");
  } finally {
    writeFileSync(yamlPath, saved);
  }
  console.log(
    "Installed Steward host passed: no_roles/off without children; scout read and Bash allow/deny, tell, spawn/wait/read/release, duplicate open refused and reopen after shutdown",
  );
}
