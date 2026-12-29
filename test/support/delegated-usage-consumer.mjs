// Copied beside product-smoke.mjs in the installed consumer. Its reader role uses
// the consumer's package.json; screen checks assume Inlaid labels and no footer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import * as ai from "@earendil-works/pi-ai";
import * as sdk from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, TuiAltScreen } from "@earendil-works/pi-tui";
import { controlledProvider } from "./controlled-provider.mjs";

const fixture = join(import.meta.dirname, "package.json");
const agent = "finch";
const tool = (name, args) => ({
  tools: [{ type: "toolCall", id: `call-${name}`, name, arguments: args }],
});

function usage(input, output, cacheRead, cacheWrite, total) {
  return {
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens: input + output + cacheRead + cacheWrite,
    // The billed total differs from the zero catalogue price.
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total, totalFromProvider: true },
  };
}

function scriptedProvider() {
  const provider = controlledProvider(ai);
  const [template] = provider.config.models;
  provider.config.models = ["parent", "physical"].map((id) => ({ ...template, id, name: id }));
  const steps = [
    tool("agent_spawn", {
      agent,
      role: "reader",
      label: "Read fixture",
      prompt: "Read the fixture.",
      reasoning_difficulty: 1,
      wait: true,
    }),
    { ...tool("read", { path: fixture }), usage: usage(29, 5, 8, 4, 0.125) },
    { text: "Read complete.", usage: usage(41, 9, 12, 6, 0.375) },
    tool("agent_kill", { agent }),
    { text: "Released." },
  ];
  provider.respond(() => {
    const reply = steps.shift();
    assert(reply, "Unexpected model request");
    // Both providers answer under the same short name. Cost must keep them separate.
    return { responseModel: "answered", usage: usage(11, 3, 8, 1, 0.125), ...reply };
  });
  return provider;
}

function checkJournal(entries) {
  const charges = entries.filter((entry) => entry.type === "usage");
  assert.equal(charges.length, 1, "One settled child charge after release");
  const [{ kind, provider, model, usage }] = charges;
  assert.deepEqual([kind, provider, model], ["subagent", "products-preview", "answered"]);
  assert.deepEqual(usage, {
    input: 70,
    output: 14,
    cacheRead: 20,
    cacheWrite: 10,
    totalTokens: 114,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 },
  });
}

async function inspect(session, tui, editor) {
  async function command(text) {
    const dispositions = [];
    await session.prompt(text, { preflightResult: (result) => dispositions.push(result) });
    assert.deepEqual(dispositions, ["handled"], text);
  }

  function paint(key) {
    if (key) tui.handleTerminalInput(key);
    // The dock measures its height before its first full paint.
    tui.renderNow();
    tui.renderNow();
    const screen = tui
      .getScreenLines()
      .map((line) => stripTerminalSequences(line).trim().replace(/\s+/gu, " "));
    const text = screen.join("\n");
    assert.doesNotMatch(text, /Recent errors|! notes/u);
    const rows = screen.map((line) => line.match(/^│(.*)│$/u)?.[1].trim()).filter(Boolean);
    return { text, rows };
  }

  await command("/alehouse-stats");
  const overview = paint().text;
  assert.match(overview, /Open connections — 0\b/u);
  assert.match(overview, /Active runs — 0\b/u);
  assert.match(overview, /Stats · main session \+ sources .*○ idle\b/u);
  assert.match(overview, /Requests 0 0\b/u);
  assert.match(overview, /Tracked tool calls 0 0\b/u);
  const [modelHeader, ...models] = paint("2").rows;
  assert.match(modelHeader, /^Model Req Err .* Out Reported cost$/u);
  assert.equal(models.length, 4, models.join("\n"));
  assert.equal(models[0], "Main");
  assert.match(models[1], /^main-preview\/answered 3 0 .* 9 \$0\.375$/u);
  assert.equal(models[2], "Attached sources");
  assert.match(models[3], /^products-preview\/physical 2 0 .* 14 \$0\.500$/u);
  const [toolHeader, ...tools] = paint("3").rows;
  assert.match(toolHeader, /^Tool Calls Err /u);
  const calls = tools.map((row) => row.split(" ", 3).join(" "));
  assert.equal(calls[0], "Main");
  assert.deepEqual(calls.slice(1, 3).sort(), ["agent_kill 1 0", "agent_spawn 1 0"]);
  assert.deepEqual(calls.slice(3), ["Attached sources", "read 1 0"]);
  await command("/alehouse-stats close");
  assert.equal(tui.hasOverlayEntries, false, "Closing Stats must retire the overlay");

  await command("/alehouse-cost");
  const cost = paint();
  assert.match(cost.text, /Usage · estimated cost/u);
  assert.equal(tui.getFocusedComponent(), editor, "Cost must leave focus in the editor");
  const [costHeader, ...costs] = cost.rows;
  assert.equal(costHeader, "Model ↑ CHR ↓ Cost");
  assert.equal(costs.pop(), "Total 160 27.5% 23 $0.875");
  assert.deepEqual(costs.sort(), [
    "main-preview/answered 60 40.0% 9 $0.375",
    "products-preview/answered 100 20.0% 14 $0.500",
  ]);
}

export async function checkDelegatedUsage({ cwd, agentDir, settingsManager }) {
  const provider = scriptedProvider();
  const modelRuntime = await sdk.ModelRuntime.create({
    credentials: new ai.InMemoryCredentialStore(),
    modelsPath: null,
    modelsStore: new ai.InMemoryModelsStore(),
    allowModelNetwork: false,
    refreshOnCreate: false,
  });
  modelRuntime.registerProvider("main-preview", provider.config);
  modelRuntime.registerProvider("products-preview", provider.config);
  const resourceLoader = new sdk.DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noSkills: true,
    noContextFiles: true,
  });
  await resourceLoader.reload();
  const { session, extensionsResult } = await sdk.createAgentSession({
    cwd,
    agentDir,
    settingsManager,
    resourceLoader,
    modelRuntime,
    model: modelRuntime.getModel("main-preview", "parent"),
    sessionManager: sdk.SessionManager.inMemory(cwd),
    tools: ["read", "agent_*"],
  });
  const terminal = {
    columns: 132,
    rows: 40,
    start() {},
    stop() {},
    write() {},
    showCursor() {},
    hideCursor() {},
  };
  const tui = new TuiAltScreen(terminal, false);
  const editor = { render: () => [">"], invalidate() {}, getText: () => "", setText() {} };
  const theme = { fg: (_color, text) => text, bold: (text) => text };
  const errors = [];
  const widgets = new Map();
  function checkUiReleased() {
    assert.equal(tui.hasOverlayEntries, false, "Shutdown must release all overlays");
    assert.equal(widgets.size, 0, "Shutdown must release all widgets");
  }
  try {
    assert.deepEqual(extensionsResult.errors, []);
    assert.deepEqual(extensionsResult.warnings, []);
    tui.setLayoutRoot(editor);
    tui.setFocus(editor);
    tui.start();
    let journal;
    try {
      await session.bindExtensions({
        mode: "tui",
        onError: (error) => errors.push(error),
        uiContext: {
          theme,
          setStatus() {},
          notify: (text) => errors.push(text),
          setWidget(key, factory) {
            widgets.get(key)?.dispose?.();
            widgets.delete(key);
            if (factory) widgets.set(key, factory(tui, theme));
          },
        },
      });
      // Pi's tool_result and turn_end deliver child usage. Direct tool.execute skips both.
      await session.prompt("Delegate the read and release the Agent.");
      const results = session.messages.filter((message) => message.role === "toolResult");
      assert.deepEqual(
        results.map((message) => message.toolName),
        ["agent_spawn", "agent_kill"],
      );
      const spawn = JSON.parse(results[0].content[0].text);
      assert.equal(spawn.reason, "done");
      assert.equal(spawn.tasks[0].status, "completed");
      assert.equal(spawn.tasks[0].result, "Read complete.");
      assert.equal(JSON.parse(results[1].content[0].text).agent_status, "released");
      assert.equal(session.messages.at(-1).stopReason, "stop");
      journal = structuredClone(session.sessionManager.getEntries());
      checkJournal(journal);
      await inspect(session, tui, editor);
      // Let queued callbacks run while the extension context is still live.
      await tick();
      assert.equal(tui.getFocusedComponent(), editor, "Cost must not take focus on the next tick");
      assert.deepEqual(
        session.sessionManager.getEntries(),
        journal,
        "Inspection changed the journal",
      );
    } finally {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    }
    checkUiReleased();
    assert.deepEqual(session.sessionManager.getEntries(), journal, "Shutdown changed the journal");
    const { tokens, cost } = session.getSessionStats();
    assert.deepEqual(tokens, { input: 103, output: 23, cacheRead: 44, cacheWrite: 13, total: 183 });
    assert.equal(cost, 0.875);
    const parent = "main-preview/parent";
    const child = "products-preview/physical";
    assert.deepEqual(
      provider.requests.map(({ model }) => `${model.provider}/${model.id}`),
      [parent, child, child, parent, parent],
    );
    const read = provider.requests[2].context.messages.at(-1);
    assert.equal(read.role, "toolResult");
    assert.equal(read.toolCallId, "call-read");
    assert.equal(read.toolName, "read");
    assert.equal(read.isError, false);
    assert.deepEqual(read.content, [{ type: "text", text: readFileSync(fixture, "utf8") }]);
  } finally {
    session.dispose();
    tui.stop({ preserveScreen: true });
  }
  // A queued callback must not remount a widget or overlay after teardown.
  await tick();
  checkUiReleased();
  assert.deepEqual(errors, []);
  return extensionsResult.extensions.map(({ resolvedPath }) => resolvedPath);
}
