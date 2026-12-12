// Copied into the installed product consumer; no checkout or Steward host API is loaded.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import * as ai from "@earendil-works/pi-ai";
import { controlledProvider } from "./controlled-provider.mjs";

const providerName = "plugin-steward-fixture";
const agent = "finch";
const role = "reader";
const label = "Read ordinary fixture";
const instructions = "Use only the admitted ordinary read tool.";
const childPrompt = "Read the supplied fixture file and report its exact text.";
const readId = "plain-child-read";
const marker = "Steward plugin fixture finished.";
const parentCalls = [
  [
    "agent_spawn",
    { agent, role, label, prompt: childPrompt, reasoning_difficulty: 1, wait: false },
  ],
  ["agent_wait", { agents: [agent], timeout_sec: 10 }],
  ["agent_read", { agent, task: 1 }],
  ["agent_kill", { agent }],
  ["agent_list", {}],
];
const parentCallId = (i) => `plugin-parent-${i + 1}`;
const call = (id, name, args) => ({ tools: [{ type: "toolCall", id, name, arguments: args }] });
const finalText = (value) => `Read fixture: ${value}`;

function resultText(content) {
  assert.equal(content.length, 1);
  assert.equal(content[0].type, "text");
  assert.equal(typeof content[0].text, "string");
  return content[0].text;
}

function modelToolResult(messages, id, name) {
  const results = messages.filter(
    ({ role, toolCallId }) => role === "toolResult" && toolCallId === id,
  );
  assert.equal(results.length, 1, `Model must receive one ${name} result`);
  const [result] = results;
  assert.equal(result.toolName, name);
  assert.equal(result.isError, false, JSON.stringify(result.content));
  return result;
}

// The user extension registers only a test provider. It supplies no child
// opener, tools, or permission hooks.
export function registerPluginFixtureProvider(pi, { mode, readPath, evidencePath, sessionsPath }) {
  // Each session this extension runs a model turn in, and whether Steward
  // loaded there too (its commands are registered by then).
  let recorded = false;
  pi.on("before_agent_start", (_event, ctx) => {
    if (recorded) return;
    recorded = true;
    const steward = pi.getCommands().some(({ name }) => name === "alehouse-delegation");
    appendFileSync(
      sessionsPath,
      `${JSON.stringify({ id: ctx.sessionManager.getSessionId(), steward })}\n`,
    );
  });
  const provider = controlledProvider(ai);
  const [template] = provider.config.models;
  pi.registerProvider(providerName, {
    ...provider.config,
    models: ["parent", "worker"].map((id) => ({ ...template, name: id, id })),
  });
  let parentStep = 0;
  let childStep = 0;
  let observedReadText;
  function childReadText() {
    if (observedReadText === undefined) {
      // If the provider runs separately from the child, use only the
      // recorded native tool result, never the fixture file itself.
      assert(existsSync(evidencePath), "Child read evidence must precede the parent Run result");
      const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
      observedReadText = resultText(modelToolResult([evidence], readId, "read").content);
    }
    return observedReadText;
  }
  provider.respond(({ model, context }) => {
    assert.equal(model.provider, providerName);
    const toolNames = context.tools.map(({ name }) => name);
    if (model.id === "worker") {
      assert.equal(mode, "configured");
      assert.deepEqual(
        toolNames.sort(),
        ["ask_parent", "read", "tell_parent"],
        "Only the requested plain tool and the communication tools reach the child",
      );
      assert(
        context.systemPrompt.includes(instructions),
        "Child received literal role instructions",
      );
      if (childStep++ === 0) {
        assert(
          context.messages.some(
            ({ role, content }) => role === "user" && JSON.stringify(content).includes(childPrompt),
          ),
          "Child received the parent's delegated prompt",
        );
        return call(readId, "read", { path: readPath });
      }
      assert.equal(childStep, 2, "Unexpected repeat child request");
      const observed = modelToolResult(context.messages, readId, "read");
      const text = resultText(observed.content);
      // Record what Pi actually supplied to the child model. Neither the
      // provider nor the prompt is given the nonce anywhere else.
      writeFileSync(evidencePath, JSON.stringify(observed), { flag: "wx" });
      observedReadText = text;
      return { text: finalText(text) };
    }
    assert.equal(model.id, "parent");
    assert(toolNames.includes("read"), `${mode}: the parent must keep Pi's native read tool`);
    if (mode !== "configured") {
      assert.deepEqual(
        toolNames.filter((name) => name.startsWith("agent_")),
        [],
      );
      assert.equal(parentStep++, 0);
      return { text: marker };
    }
    const i = parentStep++;
    assert(i <= parentCalls.length, "Unexpected repeat parent request");
    if (i > 0) {
      const [name] = parentCalls[i - 1];
      const message = modelToolResult(context.messages, parentCallId(i - 1), name);
      const result = JSON.parse(resultText(message.content));
      switch (name) {
        case "agent_spawn":
          assert.deepEqual(result.action, { type: "agent_spawn", agent, task: 1 });
          assert.equal(result.reason, "not_waited");
          break;
        case "agent_wait":
        case "agent_read":
          assert.equal(result.reason, name === "agent_wait" ? "done" : "snapshot", name);
          assert.deepEqual(result.tasks, [
            { agent, task: 1, status: "completed", label, result: finalText(childReadText()) },
          ]);
          break;
        case "agent_kill":
          assert.deepEqual(result, { agent, agent_status: "released", label });
          break;
        case "agent_list":
          assert.deepEqual(result, { agents: [], released: [agent] });
          break;
      }
    }
    if (i === parentCalls.length) return { text: marker };
    const [name, args] = parentCalls[i];
    assert(toolNames.includes(name), `Installed Steward did not expose ${name} to the parent`);
    return call(parentCallId(i), name, args);
  });
}

function runPi({ cliPath, guard, workspace, env, mode }) {
  const result = spawnSync(
    process.execPath,
    [
      "--import",
      guard,
      cliPath,
      "--mode",
      "json",
      "--model",
      `${providerName}/parent`,
      "--thinking",
      "off",
      "--offline",
      "--no-session",
      "--no-approve",
      "--no-mcp",
      "--no-skills",
      "--no-context-files",
      "--no-prompt-templates",
      "--no-themes",
      "Run the scripted Steward plugin fixture.",
    ],
    {
      cwd: workspace,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      timeout: 45_000,
      maxBuffer: 2 * 1024 * 1024,
    },
  );
  const diagnostics = `${mode}: Pi CLI exit ${result.error?.message ?? result.signal ?? result.status}\n${result.stderr ?? ""}\n${result.stdout?.slice(-4000) ?? ""}`;
  assert(!result.error && result.status === 0, diagnostics);
  assert.equal(result.stderr.trim(), "", diagnostics);
  const events = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const messages = events
    .filter(({ type, message }) => type === "message_end" && message.role === "assistant")
    .map(({ message }) => message);
  assert(messages.length, `${mode}: no parent assistant message`);
  const errors = messages.filter(({ stopReason }) => ["aborted", "error"].includes(stopReason));
  assert.deepEqual(
    errors.map(({ errorMessage }) => errorMessage),
    [],
    mode,
  );
  assert.deepEqual(messages.at(-1).content, [{ type: "text", text: marker }], mode);
  return events.filter(({ type }) => type === "tool_execution_end");
}

function checkPluginDelegation() {
  assert.equal(process.env.PI_OFFLINE, "1");
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const cwd = process.cwd();
  const consumer = import.meta.dirname;
  const modules = join(consumer, "node_modules");
  const host = join(modules, "@earendil-works/pi-coding-agent");
  const manifest = JSON.parse(readFileSync(join(host, "package.json"), "utf8"));
  // The consumer runs the plugin against the exact Pi its own peer pin names.
  const pinnedPi = JSON.parse(
    readFileSync(join(modules, "@pi-alehouse/steward/package.json"), "utf8"),
  ).peerDependencies["@earendil-works/pi-coding-agent"];
  assert.equal(manifest.version, pinnedPi);
  const cliPath = join(host, manifest.bin.pi);
  assert(isAbsolute(cwd) && isAbsolute(agentDir) && cwd !== agentDir);
  const guard = join(consumer, "product-offline-guard.mjs");
  const steward = join(modules, "@pi-alehouse/steward");
  const scratch = mkdtempSync(join(dirname(agentDir), "plugin-delegation-"));
  try {
    const workspace = join(scratch, "workspace");
    const home = join(scratch, "home");
    const isolatedAgent = join(home, "agent");
    const extensions = join(isolatedAgent, "extensions");
    const bin = join(scratch, "empty-bin");
    const tmp = join(scratch, "tmp");
    mkdirSync(extensions, { recursive: true });
    for (const dir of [workspace, tmp, bin]) mkdirSync(dir);
    const env = {
      // Deliberately no inherited credentials or executable search path (including Git).
      PATH: bin,
      HOME: home,
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_DATA_HOME: join(home, ".local/share"),
      XDG_STATE_HOME: join(home, ".local/state"),
      TMPDIR: tmp,
      PI_CODING_AGENT_DIR: isolatedAgent,
      PI_OFFLINE: "1",
    };
    writeFileSync(
      join(isolatedAgent, "settings.json"),
      JSON.stringify({
        packages: [steward],
        extensions: [
          "-builtin:mcp",
          "-builtin:llama.cpp",
          "-builtin:codemode",
          "-builtin:tool-search",
        ],
        defaultProjectTrust: "never",
        cacheWarming: "off",
        compaction: { enabled: false },
        retry: { enabled: false },
      }),
      { flag: "wx" },
    );
    const nonce = `plain-read-${randomUUID()}`;
    const readPath = join(workspace, "fixture.txt");
    const evidencePath = join(scratch, "worker-tool-result.json");
    const sessionsPath = join(scratch, "extension-sessions.jsonl");
    writeFileSync(readPath, nonce, { flag: "wx" });
    const yamlPath = join(isolatedAgent, "alehouse.yaml");
    const extension = join(extensions, "fixture-provider.ts");
    const configured = `version: 1
delegation:
  enabled: true
  childSkills: false
  roles:
    ${role}:
      description: Read a local fixture
      instructions: ${instructions}
      tools: [read]
  models:
    defaultPreset: team
    presets:
      team:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: ${providerName}/worker, effort: off }`).join("\n")}
`;
    for (const [mode, yaml] of [
      ["no_roles", null],
      ["off", configured.replace("enabled: true", "enabled: false")],
      ["configured", configured],
    ]) {
      if (yaml !== null) writeFileSync(yamlPath, yaml);
      writeFileSync(
        extension,
        `import { registerPluginFixtureProvider } from ${JSON.stringify(import.meta.filename)};\nexport default (pi) => registerPluginFixtureProvider(pi, ${JSON.stringify({ mode, readPath, evidencePath, sessionsPath })});\n`,
      );
      rmSync(sessionsPath, { force: true });
      const tools = runPi({ cliPath, guard, workspace, env, mode });
      const sessions = readFileSync(sessionsPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      if (yaml === null) assert(!existsSync(yamlPath), "No-role startup must not seed settings");
      else assert.equal(readFileSync(yamlPath, "utf8"), yaml, `${mode} must not change settings`);
      if (mode !== "configured") {
        assert.deepEqual(tools, [], mode);
        assert(!existsSync(evidencePath), `${mode} must not run a child`);
        assert.deepEqual(
          sessions.map(({ steward }) => steward),
          [true],
          `${mode}: only the parent session runs`,
        );
        continue;
      }
      assert.deepEqual(
        tools.map(({ toolName }) => toolName),
        parentCalls.map(([name]) => name),
      );
      const [spawn, wait, read, kill, list] = tools.map(({ toolCallId, isError, result }, i) => {
        assert.equal(toolCallId, parentCallId(i));
        assert.equal(isError, false, JSON.stringify(result));
        return JSON.parse(resultText(result.content));
      });
      assert.deepEqual(spawn.action, { type: "agent_spawn", agent, task: 1 });
      // The child loaded the parent's extensions (this one, whose provider
      // registration never replaced the parent's route), but not Steward.
      assert.deepEqual(
        sessions.map(({ steward }) => steward),
        [true, false],
        "The child loads the parent's extensions without Steward",
      );
      assert.notEqual(sessions[0].id, sessions[1].id);
      assert.equal(wait.reason, "done", JSON.stringify(wait));
      assert.deepEqual(wait.tasks, [
        { agent, task: 1, status: "completed", label, result: finalText(nonce) },
      ]);
      assert.equal(read.reason, "snapshot");
      assert.deepEqual(read.tasks, wait.tasks);
      assert.deepEqual(kill, { agent, agent_status: "released", label });
      assert.deepEqual(list, { agents: [], released: [agent] });
      const observed = JSON.parse(readFileSync(evidencePath, "utf8"));
      assert.equal(observed.role, "toolResult");
      assert.equal(observed.toolCallId, readId);
      assert.equal(observed.toolName, "read");
      assert.equal(observed.isError, false);
      assert.deepEqual(observed.content, [{ type: "text", text: nonce }]);
      assert.equal(readFileSync(readPath, "utf8"), nonce);
    }
    console.log(
      "Installed Steward plugin: no roles, Off, a child with the parent's extensions but not Steward, native child read, exact Run result and confirmed release",
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  checkPluginDelegation();
