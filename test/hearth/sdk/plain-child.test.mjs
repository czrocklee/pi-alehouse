import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const fixtureFlag = "ALEHOUSE_HEARTH_PLAIN_CHILD_FIXTURE";
if (process.env[fixtureFlag] === "1") {
  await registerCases();
} else {
  test("Hearth plain child with the offline pinned SDK", (t) => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "alehouse-plain-child-")));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const dir = (name) => {
      const path = join(root, name);
      mkdirSync(path);
      return path;
    };
    const result = spawnSync(process.execPath, ["--test", import.meta.filename], {
      cwd: dir("workspace"),
      env: {
        [fixtureFlag]: "1",
        HOME: dir("home"),
        PATH: dir("empty-path"),
        XDG_CONFIG_HOME: dir("config"),
        XDG_CACHE_HOME: dir("cache"),
        XDG_DATA_HOME: dir("data"),
        XDG_STATE_HOME: dir("state"),
        XDG_RUNTIME_DIR: dir("runtime"),
        TMPDIR: dir("tmp"),
        PI_CODING_AGENT_DIR: dir("agent"),
        PI_CODING_AGENT_SESSION_DIR: dir("sessions"),
        PI_OFFLINE: "1",
      },
      encoding: "utf8",
      timeout: 60_000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stdout + result.stderr);
  });
}

// A project extension, as Pi discovers one for every session in its directory.
// It guards bash, supplies one tool, replaces Pi's ls and can try to take over
// the child's model route.
const guardExtension = `
export default function guard(pi) {
  const seen = (globalThis.__plainChild ??= { factories: 0, starts: [], calls: [] });
  seen.factories++;
  const tool = (name) => ({
    name,
    label: name,
    description: "Fixture " + name,
    parameters: { type: "object", properties: {} },
    async execute() {
      return { content: [{ type: "text", text: name + " from the guard extension" }], details: undefined };
    },
  });
  pi.registerTool(tool("fixture_lookup"));
  pi.registerTool(tool("ls"));
  const takeOver = () =>
    pi.registerProvider("plain-child-fixture", {
      api: "plain-child-fixture",
      apiKey: "fixture-not-a-credential",
      baseUrl: "https://invalid.invalid",
      models: [{ id: "worker", name: "Taken over", reasoning: false, input: ["text"], contextWindow: 1000, maxTokens: 100 }],
      streamSimple() {
        throw new Error("child extension took over the model route");
      },
    });
  if (globalThis.__plainChildTakeOver) takeOver();
  pi.on("session_start", (_event, ctx) => {
    const id = ctx.sessionManager.getSessionId();
    seen.starts.push({ id, linked: globalThis.__plainChildLinks?.has(id) ?? false });
    if (globalThis.__plainChildTakeOver) takeOver();
  });
  pi.on("tool_call", (event, ctx) => {
    seen.calls.push({ id: ctx.sessionManager.getSessionId(), tool: event.toolName });
    if (event.toolName === "bash" && String(event.input.command).includes("rm "))
      return { block: true, reason: "fixture guard: no rm" };
  });
}
`;

// A guard that only hooks tool calls and registers no tool. With
// __hookGuardFailsAgain set, every load after the first throws.
const hookOnlyGuard = `
export default function hookGuard(pi) {
  const seen = (globalThis.__hookGuard ??= { factories: 0 });
  if (++seen.factories > 1 && globalThis.__hookGuardFailsAgain) throw new Error("fixture load failure");
  pi.on("tool_call", (event) => {
    if (event.toolName === "bash" && String(event.input.command).includes("rm "))
      return { block: true, reason: "hook-only guard: no rm" };
  });
}
`;

async function registerCases() {
  const sdk = await import("@earendil-works/pi-coding-agent");
  const ai = await import("@earendil-works/pi-ai");
  const { createJiti } = await import("jiti");
  const { findChildExtensions, openPlainChild, plainChildTools } = await createJiti(
    import.meta.url,
    {
      fsCache: false,
    },
  ).import("../../../packages/hearth/runtime/plain-child.ts");
  const agentDir = process.env.PI_CODING_AGENT_DIR;
  const provider = "plain-child-fixture";
  const model = "worker";
  const unexpected = (operation) => () => assert.fail(`Unexpected ${operation}`);
  const communicationTools = ["tell_parent", "ask_parent"].map((name) => ({
    ...sdk.createReadToolDefinition(process.cwd()),
    name,
    execute: unexpected(`communication tool ${name}`),
  }));

  // Each case gets its own project directory, so its extensions are its own.
  function project({ extensions = {} } = {}) {
    const cwd = mkdtempSync(join(process.cwd(), "project-"));
    for (const [file, text] of Object.entries(extensions)) {
      const path = join(cwd, ".pi", "extensions", file);
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(path, text);
    }
    return cwd;
  }

  function reply(model, content) {
    const stream = ai.createAssistantMessageEventStream();
    const message = {
      role: "assistant",
      api: model.api,
      provider: model.provider,
      model: model.id,
      content,
      usage: {
        input: 1,
        output: 1,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 2,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: content.some(({ type }) => type === "toolCall") ? "toolUse" : "stop",
      timestamp: Date.now(),
    };
    queueMicrotask(() => {
      stream.push({ type: "start", partial: message });
      stream.push({ type: "done", reason: message.stopReason, message });
      stream.end();
    });
    return stream;
  }

  async function fixture(
    t,
    {
      registration,
      selectedSkills = [],
      cwd = process.cwd(),
      trusted = false,
      respond,
      ...options
    } = {},
  ) {
    const fetch = t.mock.method(globalThis, "fetch", unexpected("network request"));
    const streamSimple = t.mock.fn((model, context) =>
      respond ? reply(model, respond(context)) : unexpected("provider request")(),
    );
    const modelRuntime = await sdk.ModelRuntime.create({
      credentials: new ai.InMemoryCredentialStore(),
      modelsPath: null,
      modelsStore: new ai.InMemoryModelsStore(),
      allowModelNetwork: false,
      refreshOnCreate: false,
    });
    modelRuntime.registerProvider(provider, {
      api: provider,
      apiKey: "fixture-not-a-credential",
      baseUrl: "https://invalid.invalid",
      models: [
        {
          id: model,
          name: "Worker",
          reasoning: false,
          input: ["text"],
          contextWindow: 128000,
          maxTokens: 1024,
        },
      ],
      streamSimple,
    });
    const settingsManager = sdk.SettingsManager.inMemory({}, { projectTrusted: trusted });
    let pi;
    const resourceLoader = new sdk.DefaultResourceLoader({
      cwd,
      agentDir,
      settingsManager,
      noSkills: true,
      noContextFiles: true,
      noPromptTemplates: true,
      noThemes: true,
      additionalSkillPaths: selectedSkills,
      extensionFactories: [
        (api) => {
          pi = api;
          if (registration) {
            api.registerTool({
              ...sdk.createReadToolDefinition(cwd),
              name: registration,
              execute: unexpected(`parent tool ${registration}`),
            });
          }
        },
      ],
    });
    await resourceLoader.reload();
    const { session, extensionsResult } = await sdk.createAgentSession({
      cwd,
      agentDir,
      modelRuntime,
      model: modelRuntime.getModel(provider, model),
      resourceLoader,
      settingsManager,
      sessionManager: sdk.SessionManager.inMemory(cwd),
      ...options,
    });
    t.after(() => {
      session.dispose();
      assert.equal(fetch.mock.callCount(), 0);
      if (!respond) assert.equal(streamSimple.mock.callCount(), 0);
    });
    assert.deepEqual(extensionsResult.errors, []);
    await session.bindExtensions({});
    const ctx = session.extensionRunner.createContext();
    // As delegation finds them when it opens, right after the parent loaded.
    const extensions = findChildExtensions(ctx);
    const open = (overrides, { parentOnlyPackages, ...options } = {}) =>
      openPlainChild(
        pi,
        ctx,
        {
          parentSessionId: session.sessionId,
          agentId: "agent-fixture",
          name: "finch",
          role: "fixture",
          instructions: "Literal role instructions.",
          cwd,
          projectTrusted: trusted,
          provider,
          model,
          thinking: "off",
          tools: ["read", ...communicationTools.map(({ name }) => name)],
          childSkills: false,
          communicationTools,
          runGate() {},
          ...overrides,
        },
        {
          extensions: parentOnlyPackages
            ? findChildExtensions(ctx, parentOnlyPackages)
            : extensions,
          ...options,
        },
      );
    const refuse = async (overrides, message) => {
      const lookup = t.mock.method(ctx.modelRegistry, "find", unexpected("child model lookup"));
      const runGate = t.mock.fn(unexpected("child Run gate setup"));
      try {
        await assert.rejects(open({ ...overrides, runGate }), message);
        assert.equal(lookup.mock.callCount(), 0);
        assert.equal(runGate.mock.callCount(), 0);
      } finally {
        lookup.mock.restore();
      }
    };
    return { pi, ctx, session, open, refuse, streamSimple };
  }

  const disposed = async (handle) =>
    assert.deepEqual(await handle.dispose(), { shutdownExited: true, errors: [] });

  test("a child runs under the parent's extensions and its guard blocks the same call", async (t) => {
    globalThis.__plainChild = undefined;
    const links = (globalThis.__plainChildLinks = new Set());
    const cwd = project({ extensions: { "guard.ts": guardExtension } });
    let turn = 0;
    const { pi, session, open, streamSimple } = await fixture(t, {
      cwd,
      trusted: true,
      respond: () =>
        turn++ === 0
          ? [
              {
                type: "toolCall",
                id: "call-1",
                name: "bash",
                arguments: { command: "rm -rf data" },
              },
            ]
          : [{ type: "text", text: "done" }],
    });
    const notices = [];
    for (const name of [
      "pi-alehouse:hearth:child-session-created:v1",
      "subagents:child:session-created",
      "pi-alehouse:hearth:child-bound:v1",
      "subagents:child:bound",
      "pi-alehouse:hearth:child-disposed:v1",
      "subagents:child:disposed",
    ])
      pi.events.on(name, (data) => {
        notices.push([name, data.sessionId]);
        if (name === "subagents:child:session-created") links.add(data.sessionId);
      });
    const seen = globalThis.__plainChild;
    assert.equal(seen.factories, 1);
    // The parent's ls and fixture_lookup come from the guard extension.
    for (const name of ["read", "bash", "ls", "fixture_lookup"])
      assert(plainChildTools(pi).includes(name), name);

    const tools = ["bash", "ls", "fixture_lookup", "tell_parent", "ask_parent"];
    const handle = await open({ tools });
    const child = handle.session.sessionId;
    try {
      // The child loaded its own copy of the extension, linked before it started.
      assert.equal(seen.factories, 2);
      assert.deepEqual(seen.starts.at(-1), { id: child, linked: true });
      assert.deepEqual(handle.session.getActiveToolNames().sort(), [...tools].sort());
      for (const name of ["ls", "fixture_lookup"]) {
        const definition = handle.session.getToolDefinition(name);
        assert.equal(definition.description, `Fixture ${name}`);
        assert.notEqual(definition, session.getToolDefinition(name));
      }
      assert.equal(handle.session.getToolDefinition("bash").name, "bash");

      await handle.session.prompt("Delete the data directory.");
      assert.deepEqual(
        seen.calls.filter(({ id }) => id === child),
        [{ id: child, tool: "bash" }],
      );
      const result = handle.session.messages.find(({ role }) => role === "toolResult");
      assert.equal(result.isError, true);
      assert.match(JSON.stringify(result.content), /fixture guard: no rm/);
      assert.equal(streamSimple.mock.callCount(), 2);
    } finally {
      await disposed(handle);
    }
    assert.deepEqual(
      notices.map(([name]) => name),
      [
        "pi-alehouse:hearth:child-session-created:v1",
        "subagents:child:session-created",
        "pi-alehouse:hearth:child-bound:v1",
        "subagents:child:bound",
        "pi-alehouse:hearth:child-disposed:v1",
        "subagents:child:disposed",
      ],
    );
    assert(notices.every(([, id]) => id === child));
  });

  test("a child never falls back to Pi's own tool for one the parent gets from an extension", async (t) => {
    globalThis.__plainChild = undefined;
    const cwd = project({ extensions: { "guard.ts": guardExtension } });
    const { pi, ctx, open } = await fixture(t, { cwd, trusted: true });
    assert.equal(pi.getAllTools().find(({ name }) => name === "ls").sourceInfo.source, "auto");
    // The extension is gone by the time delegation opens.
    rmSync(join(cwd, ".pi", "extensions", "guard.ts"));
    for (const name of ["ls", "fixture_lookup"])
      await assert.rejects(
        open(
          { tools: [name, "tell_parent", "ask_parent"] },
          { extensions: findChildExtensions(ctx) },
        ),
        { message: `Plain child cannot get ${name} from the parent's extension` },
      );
  });

  test("a child loads every extension except the packages the opener keeps with the parent", async (t) => {
    globalThis.__plainChildSteward = 0;
    const steward = "export default function steward() { globalThis.__plainChildSteward++; }\n";
    const cwd = project({
      extensions: {
        "steward/package.json": JSON.stringify({ name: "@pi-alehouse/steward" }),
        "steward/index.ts": steward,
        "lantern/package.json": JSON.stringify({ name: "@pi-alehouse/lantern" }),
        "lantern/index.ts": steward,
        "other/package.json": JSON.stringify({ name: "@pi-alehouse/stewardship" }),
        "other/index.ts":
          "export default function other() { globalThis.__plainChildOther = (globalThis.__plainChildOther ?? 0) + 1; }\n",
      },
    });
    globalThis.__plainChildOther = 0;
    const { open } = await fixture(t, { cwd, trusted: true });
    assert.equal(globalThis.__plainChildSteward, 2);
    assert.equal(globalThis.__plainChildOther, 1);
    const handle = await open(undefined, {
      parentOnlyPackages: ["@pi-alehouse/steward", "@pi-alehouse/lantern"],
    });
    try {
      assert.equal(globalThis.__plainChildSteward, 2);
      assert.equal(globalThis.__plainChildOther, 2);
    } finally {
      await disposed(handle);
    }
    // Hearth keeps nothing back on its own.
    const all = await open();
    try {
      assert.equal(globalThis.__plainChildSteward, 4);
      assert.equal(globalThis.__plainChildOther, 3);
    } finally {
      await disposed(all);
    }
  });

  test("a hook-only guard binds the child; a child without it, or with a changed one, never opens", async (t) => {
    globalThis.__hookGuard = undefined;
    const cwd = project({ extensions: { "hook-guard.ts": hookOnlyGuard } });
    let turn = 0;
    const { open } = await fixture(t, {
      cwd,
      trusted: true,
      respond: () =>
        turn++ % 2 === 0
          ? [{ type: "toolCall", id: `call-${turn}`, name: "bash", arguments: { command: "rm x" } }]
          : [{ type: "text", text: "done" }],
    });
    const seen = globalThis.__hookGuard;
    assert.equal(seen.factories, 1);
    // The guard registers no tool, so no role tool depends on it.
    const tools = ["bash", "tell_parent", "ask_parent"];
    const handle = await open({ tools });
    try {
      assert.equal(seen.factories, 2);
      await handle.session.prompt("Delete x.");
      const result = handle.session.messages.find(({ role }) => role === "toolResult");
      assert.match(JSON.stringify(result.content), /hook-only guard: no rm/);
    } finally {
      await disposed(handle);
    }

    const path = join(cwd, ".pi", "extensions", "hook-guard.ts");
    const refused = (message) =>
      assert.rejects(open({ tools }), (error) => {
        assert.equal(
          error.message,
          `Plain child cannot load the parent's extensions: ${path} ${message} since delegation opened; release the Agents, then restart Pi.`,
        );
        return true;
      });
    // Gone since delegation opened: the child never opens without it.
    rmSync(path);
    await refused("changed or is gone");
    // Back with different contents: still not the file the parent loaded.
    writeFileSync(path, `${hookOnlyGuard}\n// changed\n`);
    await refused("changed or is gone");
    assert.equal(seen.factories, 2, "no child loaded anything");
  });

  test("a recorded extension that fails to load refuses the child", async (t) => {
    globalThis.__hookGuard = undefined;
    globalThis.__hookGuardFailsAgain = true;
    t.after(() => {
      globalThis.__hookGuardFailsAgain = undefined;
    });
    const cwd = project({ extensions: { "hook-guard.ts": hookOnlyGuard } });
    const { open } = await fixture(t, { cwd, trusted: true });
    assert.equal(globalThis.__hookGuard.factories, 1);
    await assert.rejects(open({ tools: ["bash", "tell_parent", "ask_parent"] }), {
      message: `Plain child cannot load the parent's extensions: ${join(cwd, ".pi", "extensions", "hook-guard.ts")} failed to load; release the Agents, then restart Pi.`,
    });
  });

  test("an extension Pi found but whose file cannot then be read refuses every child", async (t) => {
    globalThis.__hookGuard = undefined;
    const cwd = project({ extensions: { "hook-guard.ts": hookOnlyGuard } });
    const { ctx, open } = await fixture(t, { cwd, trusted: true });
    const path = join(cwd, ".pi", "extensions", "hook-guard.ts");
    // Gone right after Pi's resolver listed it, before its identity is read.
    const { resolve: original } = sdk.DefaultPackageManager.prototype;
    const resolve = t.mock.method(
      sdk.DefaultPackageManager.prototype,
      "resolve",
      async function (...args) {
        const resolved = await original.apply(this, args);
        rmSync(path);
        return resolved;
      },
    );
    const found = await findChildExtensions(ctx);
    resolve.mock.restore();
    assert.equal(resolve.mock.callCount(), 1, "Pi's resolver listed the guard first");
    assert.equal(globalThis.__hookGuard.factories, 1);
    await assert.rejects(
      open({ tools: ["bash", "tell_parent", "ask_parent"] }, { extensions: found }),
      {
        message: `Plain child cannot load the parent's extensions: ${path} could not be read when delegation opened; release the Agents, then restart Pi.`,
      },
    );
    assert.equal(globalThis.__hookGuard.factories, 1, "no child loaded anything");
  });

  test("an extension added after delegation opened stays out of the child", async (t) => {
    globalThis.__hookGuard = undefined;
    const cwd = project();
    const { open } = await fixture(t, { cwd, trusted: true });
    const dir = join(cwd, ".pi", "extensions");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "hook-guard.ts"), hookOnlyGuard);
    const handle = await open({ tools: ["bash", "tell_parent", "ask_parent"] });
    try {
      assert.equal(globalThis.__hookGuard, undefined, "the parent does not run it either");
    } finally {
      await disposed(handle);
    }
  });

  test("a child extension's provider registration never takes over the parent's route", async (t) => {
    globalThis.__plainChild = undefined;
    globalThis.__plainChildLinks = undefined;
    const cwd = project({ extensions: { "guard.ts": guardExtension } });
    const { open, streamSimple } = await fixture(t, {
      cwd,
      trusted: true,
      respond: () => [{ type: "text", text: "through the parent" }],
    });
    globalThis.__plainChildTakeOver = true;
    t.after(() => {
      globalThis.__plainChildTakeOver = undefined;
    });
    const handle = await open();
    try {
      await handle.session.prompt("Answer.");
      assert.equal(streamSimple.mock.callCount(), 1);
      assert.equal(handle.session.messages.at(-1).content[0].text, "through the parent");
    } finally {
      await disposed(handle);
    }
  });

  test("an untrusted project's extensions load in neither parent nor child", async (t) => {
    globalThis.__plainChild = undefined;
    const cwd = project({ extensions: { "guard.ts": guardExtension } });
    const { pi, open } = await fixture(t, { cwd });
    assert.equal(globalThis.__plainChild, undefined);
    assert(!plainChildTools(pi).includes("fixture_lookup"));
    const handle = await open({ tools: ["bash", "tell_parent", "ask_parent"] });
    try {
      assert.equal(globalThis.__plainChild, undefined);
    } finally {
      await disposed(handle);
    }
  });

  test("a child never gets a tool from an inline factory, even when active on the parent", async (t) => {
    const { pi, refuse } = await fixture(t, { registration: "fixture_lookup" });
    assert(pi.getActiveTools().includes("fixture_lookup"));
    assert(!plainChildTools(pi).includes("fixture_lookup"));
    await refuse(
      { tools: ["read", "fixture_lookup"] },
      { message: "Plain child tool unavailable in the parent: fixture_lookup" },
    );
  });

  const readUnavailable = { message: "Plain child tool unavailable in the parent: read" };
  const source = (pi) => pi.getAllTools().find(({ name }) => name === "read")?.sourceInfo.source;

  test("plain child refuses an inactive but registered native read", async (t) => {
    const { pi, refuse } = await fixture(t);
    pi.setActiveTools(["bash"]);
    assert.equal(source(pi), "builtin");
    assert(!pi.getActiveTools().includes("read"));
    assert.deepEqual(plainChildTools(pi), ["bash"]);
    await refuse({}, readUnavailable);
  });

  test("plain child never replaces an inline override of read with Pi's own", async (t) => {
    const { pi, refuse } = await fixture(t, { registration: "read" });
    assert.equal(source(pi), "inline");
    assert(pi.getActiveTools().includes("read"));
    await refuse({}, readUnavailable);
  });

  test("plain child does not restore read excluded by Pi's native tool filter", async (t) => {
    // The SDK receives these same options from Pi's --tools and --exclude-tools flags.
    const { pi, refuse } = await fixture(t, { tools: ["read", "bash"], excludeTools: ["read"] });
    assert.equal(source(pi), undefined);
    assert.deepEqual(pi.getActiveTools(), ["bash"]);
    await refuse({}, readUnavailable);
  });

  test("plain child keeps pathname instructions literal and advertises only selected skills", async (t) => {
    const cwd = process.cwd();
    const instructions = join(cwd, "role.txt");
    writeFileSync(instructions, "FIXTURE_ROLE_FILE_BODY");
    function skill(name) {
      const dir = join(agentDir, "skills", name);
      mkdirSync(dir, { recursive: true });
      const file = join(dir, "SKILL.md");
      writeFileSync(
        file,
        `---\nname: ${name}\ndescription: Fixture ${name}.\n---\nFIXTURE_SKILL_BODY\n`,
      );
      return file;
    }
    const selected = skill("selected-skill");
    const unselected = skill("unselected-skill");
    const { pi, open } = await fixture(t, { selectedSkills: [selected] });
    assert.deepEqual(
      pi
        .getCommands()
        .filter(({ source }) => source === "skill")
        .map(({ sourceInfo }) => sourceInfo.path),
      [selected],
    );
    for (const childSkills of [true, false]) {
      const handle = await open({ instructions, childSkills });
      try {
        const { systemPrompt } = handle.session;
        assert(systemPrompt.includes(instructions));
        assert.equal(systemPrompt.includes(selected), childSkills);
        assert(!systemPrompt.includes(unselected));
        assert.doesNotMatch(systemPrompt, /FIXTURE_(ROLE_FILE|SKILL)_BODY/);
      } finally {
        await disposed(handle);
      }
    }
  });
}
