// Copied beside product-smoke.mjs in the installed consumer. Its reader role uses
// the consumer's package.json; Pi supplies the editor and built-in footer.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import * as ai from "@earendil-works/pi-ai";
import * as sdk from "@earendil-works/pi-coding-agent";
import { sliceByColumn, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { controlledProvider } from "./controlled-provider.mjs";

const fixture = join(import.meta.dirname, "package.json");
const agent = "finch";
const prompt = "Delegate the read and release the Agent.";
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

function scriptedProvider(firstReply) {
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
  provider.respond(async () => {
    if (provider.requests.length === 1) await firstReply;
    const reply = steps.shift();
    assert(reply, "Unexpected model request");
    // Both providers answer under the same short name. Cost must keep them separate.
    return { responseModel: "answered", usage: usage(11, 3, 8, 1, 0.125), ...reply };
  });
  return provider;
}

function checkJournal(entries, held) {
  assert.deepEqual(entries.slice(0, held.length), held, "The held journal changed");
  const added = entries.slice(held.length);
  // Pi can settle the child charge separately from the parent messages.
  assert.deepEqual(
    added
      .filter((e) => e.type !== "usage")
      .map((e) => (e.type === "message" ? e.message.role : e.type)),
    ["assistant", "toolResult", "assistant", "toolResult", "assistant"],
    "Unexpected journal entries after the streaming commands",
  );
  const replies = entries.filter((e) => e.type === "message" && e.message.role === "assistant");
  assert.equal(replies.length, 3);
  for (const { message } of replies) {
    assert.equal(`${message.provider}/${message.responseModel}`, "main-preview/answered");
    const { input, output, cacheRead, cacheWrite, totalTokens, cost } = message.usage;
    assert.deepEqual(
      [input, output, cacheRead, cacheWrite, totalTokens, cost.total],
      [11, 3, 8, 1, 23, 0.125],
    );
  }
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

function screenLines(tui) {
  tui.renderNow();
  return tui.getScreenLines().map((line) => stripTerminalSequences(line).trimEnd());
}

async function submitWhileStreaming(session, ui, notices) {
  const { renderer: tui, editor } = ui;
  const before = structuredClone(session.sessionManager.getEntries());
  // At this height the empty Cost panel fits only after Enter clears the menu.
  Object.assign(tui.terminal, { columns: 40, rows: 10 });
  for (const char of "/alehouse-cost") tui.handleTerminalInput(char);
  await tick();
  assert.match(screenLines(tui).join("\n"), /→ alehouse-cost/u);
  tui.handleTerminalInput("\r");
  await tick();
  assert.match(screenLines(tui).join("\n"), /No usage yet\./u);
  assert(tui.getFocusedComponent() === editor, "Cost took focus during streaming");
  assert.equal(editor.getText(), "");
  assert.deepEqual(notices, [], "Cost fits after the completion menu closes");
  await session.prompt("/alehouse-cost close");
  assert.equal(tui.hasOverlayEntries, false);
  assert.deepEqual(session.sessionManager.getEntries(), before, "Cost changed the live journal");
  Object.assign(tui.terminal, { columns: 132, rows: 40 });
  return before;
}

async function inspect(session, ui, notices) {
  const { renderer: tui, editor } = ui;
  async function command(text) {
    const dispositions = [];
    await session.prompt(text, { preflightResult: (result) => dispositions.push(result) });
    assert.deepEqual(dispositions, ["handled"], text);
  }

  function paint(key) {
    if (key) tui.handleTerminalInput(key);
    // The dock measures its height before its first full paint.
    tui.renderNow();
    const screen = screenLines(tui);
    assert.equal(tui.renderedOverlayLayouts.length, 1);
    const [{ row, col, width, height }] = tui.renderedOverlayLayouts;
    const panel = screen
      .slice(row, row + height)
      .map((line) => sliceByColumn(line, col, width).trim().replace(/\s+/gu, " "));
    const text = panel.join("\n");
    assert.doesNotMatch(text, /Recent errors|! notes/u);
    const rows = panel.map((line) => line.match(/^│(.*)│$/u)?.[1].trim()).filter(Boolean);
    return { text, rows, screen, bottom: row + height };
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
  assert.match(models.pop(), /requested model.*Cost panel.*model that answered/u);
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
  assert(tui.getFocusedComponent() === editor, "Cost must leave focus in the editor");
  const [costHeader, ...costs] = cost.rows;
  assert.equal(costHeader, "Model ↑ CHR ↓ Cost");
  assert.equal(costs.pop(), "Total 160 27.5% 23 $0.875");
  assert.deepEqual(costs.sort(), [
    "main-preview/answered 60 40.0% 9 $0.375",
    "products-preview/answered 100 20.0% 14 $0.500",
  ]);
  await tick();
  assert(tui.getFocusedComponent() === editor, "Cost must not take focus on the next tick");

  for (const [columns, rows, draft] of [
    [80, 24, "next question: which model read the fixture and how much did it cost?"],
    [32, 16, "next question"],
  ]) {
    Object.assign(tui.terminal, { columns, rows });
    for (const char of draft) tui.handleTerminalInput(char);
    const { text, screen, bottom } = paint();
    assert.match(text, /Total .*\$0\.875/u);
    assert(tui.getFocusedComponent() === editor);
    assert.equal(editor.getText(), draft);
    assert(screen.includes(draft), screen.join("\n"));
    await command("/alehouse-cost close");
    assert.equal(tui.hasOverlayEntries, false);
    const unpinned = screenLines(tui);
    // Pi leaves one spacer above the top editor border, with or without a pin.
    const spacer = unpinned.indexOf(draft) - 2;
    assert.equal(unpinned[spacer], "");
    assert.equal(bottom, spacer, "Cost must end immediately above Pi's spacer");
    assert.deepEqual(screen.slice(spacer), unpinned.slice(spacer));
    assert.equal(editor.getText(), draft);
    editor.setText("");
    await command("/alehouse-cost");
  }
  const close = "/alehouse-cost close";
  for (const char of close) tui.handleTerminalInput(char);
  await tick();
  const typing = paint();
  assert.match(typing.text, /Usage · estimated cost/u);
  assert(typing.screen.includes(close));
  const input = ui.getUserInput();
  tui.handleTerminalInput("\r");
  const submitted = await Promise.race([input, tick()]);
  assert.equal(submitted, close);
  await command(submitted);
  assert.equal(tui.hasOverlayEntries, false);

  // Only Cost fits. Pressing 2 before the resize must cancel an otherwise live focus request.
  await command("/alehouse-cost");
  for (const typeWhileHidden of [false, true]) {
    tui.terminal.rows = 16;
    assert.match(paint().text, /Usage/u);
    assert.deepEqual(notices, []);
    await command("/alehouse-stats");
    assert.equal(notices.length, 1);
    assert.match(notices.pop(), /Stats is pinned but needs at least 4 free rows/u);
    assert.match(paint().text, /Usage · estimated cost/u);
    assert(tui.getFocusedComponent() === editor, "Stats cannot take focus while hidden");
    if (typeWhileHidden) {
      tui.handleTerminalInput("2");
      assert.equal(editor.getText(), "2");
    }
    tui.terminal.rows = 26;
    tui.renderNow();
    await tick();
    const recovered = screenLines(tui);
    assert.match(recovered.join("\n"), /Stats .*Usage · estimated cost/su);
    if (typeWhileHidden) {
      assert(recovered.includes("2"));
      assert(tui.getFocusedComponent() === editor, "Stats took focus after typing");
    } else {
      assert(tui.getFocusedComponent() !== editor, "Stats did not take focus after resize");
      tui.handleTerminalInput("2");
      assert.match(screenLines(tui).join("\n"), /Attached sources/u, "Stats must open Models");
      assert.equal(editor.getText(), "");
      tui.handleTerminalInput("\x1b");
      assert(tui.getFocusedComponent() === editor, "Closing Stats must return focus");
    }
  }
}

function checkDraftFocus(session, ui) {
  const { renderer: tui, editor } = ui;
  const key = (data) => tui.handleTerminalInput(data);
  const state = () => [editor.getText(), session.getActiveToolNames().includes("agent_spawn")];
  function click(text, offset = 0) {
    const screen = screenLines(tui);
    const y = screen.findIndex((line) => line.includes(text));
    assert(y >= 0, `Missing ${text}`);
    const x = visibleWidth(screen[y].slice(0, screen[y].indexOf(text))) + offset;
    for (const action of ["M", "m"]) key(`\x1b[<0;${x + 1};${y + 1}${action}`);
  }

  for (const char of "my nte") key(char);
  tui.renderNow();
  key("\x1bs"); // Alt+S
  tui.renderNow();
  assert.deepEqual(state(), ["my nte", true]);
  key("o");
  assert.deepEqual(state(), ["my nte", false], "Delegation did not turn off");
  click("my nte", 4);
  assert(tui.getFocusedComponent() === editor);
  tui.renderNow();
  key("o");
  assert.deepEqual(state(), ["my note", false], "Typing in the draft must leave delegation off");
  click("Delegation · this session");
  tui.renderNow();
  assert.deepEqual(state(), ["my note", false], "A title click only requests focus");
  key("o");
  assert.deepEqual(state(), ["my note", true], "The refocused panel must receive the key");
  key("\x1b");
  assert(tui.getFocusedComponent() === editor);
  editor.setText("");
}

export async function checkDelegatedUsage({ cwd, agentDir, settingsManager }) {
  const firstReply = Promise.withResolvers();
  const provider = scriptedProvider(firstReply.promise);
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
  const services = { cwd, agentDir, settingsManager, resourceLoader, modelRuntime };
  const { session, extensionsResult } = await sdk.createAgentSession({
    ...services,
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
    setTitle() {},
    setProgress() {},
    setProgramStatus() {},
  };
  const runtime = new sdk.AgentSessionRuntime(session, services, () =>
    assert.fail("Unexpected session switch"),
  );
  const ui = new sdk.InteractiveMode(runtime, { terminal, tuiMode: "fullscreen" });
  const errors = [];
  const notices = [];
  ui.showExtensionError = (path, error) => errors.push({ path, error });
  ui.showExtensionNotify = (message) => notices.push(message);
  function checkUiReleased() {
    assert.equal(ui.renderer.hasOverlayEntries, false, "Shutdown must release all overlays");
    assert.equal(
      ui.extensionWidgetsAbove.size + ui.extensionWidgetsBelow.size,
      0,
      "Shutdown must release all widgets",
    );
  }
  try {
    assert.deepEqual(extensionsResult.errors, []);
    assert.deepEqual(extensionsResult.warnings, []);
    let journal;
    try {
      await ui.init();
      checkDraftFocus(session, ui);
      // Pi's tool_result and turn_end deliver child usage. Direct tool.execute skips both.
      const requested = provider.requested();
      const work = session.prompt(prompt);
      let held;
      try {
        await Promise.race([requested, work]);
        assert(session.isStreaming);
        held = await submitWhileStreaming(session, ui, notices);
        assert(!session.agent.hasQueuedMessages(), "Cost queued a steering or follow-up message");
      } finally {
        firstReply.resolve();
        await work;
      }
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
      journal = structuredClone(session.sessionManager.getEntries());
      checkJournal(journal, held);
      assert.equal(session.messages.at(-1).stopReason, "stop");
      await inspect(session, ui, notices);
      await tick();
      assert(ui.renderer.getFocusedComponent() === ui.editor, "Lost focus after resize");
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
    for (const { model, context } of provider.requests) {
      if (model.provider !== "main-preview") continue;
      const users = context.messages.filter((message) => message.role === "user");
      assert.deepEqual(
        users.map((message) => message.content),
        [[{ type: "text", text: prompt }]],
        "Unexpected user input in a parent request",
      );
    }
    const read = provider.requests[2].context.messages.at(-1);
    assert.equal(read.role, "toolResult");
    assert.equal(read.toolCallId, "call-read");
    assert.equal(read.toolName, "read");
    assert.equal(read.isError, false);
    assert.deepEqual(read.content, [{ type: "text", text: readFileSync(fixture, "utf8") }]);
  } finally {
    // Pi's transcript exit swaps renderers. Check delayed callbacks on the same one.
    ui.stop("resume-hint");
    session.dispose();
  }
  // A queued callback must not remount a widget or overlay after teardown.
  await tick();
  checkUiReleased();
  assert.deepEqual(errors, []);
  assert.deepEqual(notices, []);
  return extensionsResult.extensions.map(({ resolvedPath }) => resolvedPath);
}
