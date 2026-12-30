import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createReadToolDefinition, getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { createJiti } from "jiti";
import { format, scenario } from "./exhibit.mjs";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const { AgentsPanel } = await load("../../packages/steward/ui/agents-panel.ts");
const { TranscriptContent } = await load("../../packages/steward/ui/transcript.ts");
const { userSteerLead } = await load("../../packages/hearth/presentation/user-steer-text.ts");
const { createCommunicationTools } = await load(
  "../../packages/hearth/tools/communication-tools.ts",
);

export const detailKeys = { toolsKey: "T", messageKey: "M", infoKey: "I", runsKey: "R" };
const cwd = `/work/${scenario.project}`;
const identity = { owner_id: "gallery", generation: "1" };
const testPath = "test/lantern/sdk/lantern-monitor-host.test.mjs";
const focusExcerpt = `/** Context and Stats pin passively from the footer. Only a command requests the keyboard. */
export function createInspectorDock<T extends { view: InspectorView }>(options: {
  ctx: ExtensionContext;`;
const testExcerpt = `        f.text();
        await tick();
        assert.ok(upper.bounds?.height);
        const owner = scenario === "typing" ? lower : upper;
        assert.equal(renderer.getFocusedComponent(), owner.component);`;

// Keep line numbers current without copying any unreviewed lines into the artwork.
function quotedRead(path, text) {
  const source = readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
  const at = `\n${source}\n`.indexOf(`\n${text}\n`);
  assert(at >= 0, `Review the focus example against ${path}`);
  const offset = source.slice(0, at).split("\n").length;
  const limit = text.split("\n").length;
  return card("read", { path, offset, limit }, text);
}

function card(name, args, text) {
  const id = name === "read" ? args.path : name;
  const call = { role: "assistant", content: [{ type: "toolCall", id, name, arguments: args }] };
  if (text === undefined) return [call];
  return [
    call,
    { role: "toolResult", toolCallId: id, toolName: name, content: [{ type: "text", text }] },
  ];
}

// Let Hearth produce its receipts; the callbacks have no Owner or delivery channel.
async function communication(agent, name, args) {
  const callbacks = { update: () => 1, question: () => "recorded" };
  const tools = createCommunicationTools(() => ({ callbacks, task: agent.task }), {
    accepting: true,
    stopped: false,
  });
  const tool = tools.find((item) => item.name === name);
  const receipt = await tool.execute(name, args);
  return card(name, args, receipt.content[0].text);
}

function transcript(tui, theme, parent, history, steer) {
  const task = { role: "user", content: parent };
  const messages = [task, ...history];
  const { renderCall, renderResult } = createReadToolDefinition(cwd);
  return new TranscriptContent({
    tui,
    theme,
    cwd,
    markdownTheme: getMarkdownTheme(),
    source: {
      messages: () => messages,
      inFlight: () => undefined,
      inputOrigin: (message) =>
        message === task ? "parent" : message === steer ? "user" : undefined,
      toolDefinition: (name) => (name === "read" ? { renderCall, renderResult } : undefined),
    },
  });
}

function detailEntry(agent) {
  const { agent_id, role, difficulty, provider, model, effort, cost, status } = agent;
  const queued = status === "queued";
  const view = {
    ...identity,
    ...agent,
    spec: { cwd, role, difficulty, provider, model, thinking: effort },
    phase: queued ? "queued" : status === "running" ? "executing" : "settled",
    execution_exited: !queued && status !== "running",
    execution_elapsed_ms: queued ? undefined : agent.elapsed_ms,
    usage: agent.usage
      ? { total: { ...agent.usage, cache_write: 0, cost }, partial: [] }
      : undefined,
    outcome: agent.question ? { question: agent.questionText } : undefined,
    question_id: agent.answerable ? "question" : undefined,
    cleanup_errors: [],
    discarded_inputs: [],
  };
  const live = { active_tools: agent.active_tools, preview: "", tool_uses: agent.turns };
  return { agent_id, input: { view, live } };
}

function runs(lead, entries) {
  const first = detailEntry({
    ...lead,
    task: 1,
    run_id: `${lead.name}-1`,
    description: scenario.earlier,
    status: "completed",
    turns: 3,
    elapsed_ms: 17000,
    turn_elapsed_ms: undefined,
    active_tools: [],
    runtime: { activity: "generating", context: { ...lead.runtime.context, tokens: 11500 } },
    ...lead.earlier,
  }).input.view;
  const result = format(scenario.result, { testPath });
  const [current, ...peers] = entries.map(({ input }) => input.view);
  const history = [first, ...peers, current].map((run) => ({
    ...run,
    cost: run.cost === undefined ? undefined : { amount: run.cost, partial: false },
  }));
  return {
    identity,
    listRuns: () => history,
    view: (id) =>
      id === first.run_id
        ? first
        : entries.find(({ input }) => input.view.run_id === id)?.input.view,
    getResult(id) {
      assert.equal(id, first.run_id);
      return {
        snapshot: first,
        text: result,
        retained_chars: result.length,
        total_chars: result.length,
      };
    },
  };
}

export async function agentScenes(theme, { lead, waiting, queued, busy, done }) {
  const tui = { terminal: { columns: 120, rows: 48 }, requestRender() {} };
  // Agent tabs follow creation order. Only the lead has since taken a second task.
  const entries = [lead, done, busy, queued, waiting].map(detailEntry);
  const dialogue = scenario.transcript;
  const steer = {
    role: "user",
    content: `${userSteerLead}\n\n${dialogue.user}`,
  };
  const investigation = transcript(
    tui,
    theme,
    dialogue.parent,
    [
      ...quotedRead(testPath, testExcerpt),
      steer,
      ...(await communication(lead, "tell_parent", { message: dialogue.update })),
      ...card("read", { path: lead.active_tools[0].detail }),
    ],
    steer,
  );
  const question = transcript(tui, theme, dialogue.followUp, [
    ...quotedRead("packages/lantern/monitor-dock.ts", focusExcerpt),
    { role: "assistant", content: [{ type: "text", text: dialogue.finding }] },
    ...(await communication(waiting, "ask_parent", { question: waiting.questionText })),
  ]);
  const panel = new AgentsPanel({
    tui,
    theme,
    frame: true,
    centeredResize: true,
    initialAgentId: lead.agent_id,
    snapshot: () => entries,
    transcript: (id) =>
      id === lead.agent_id ? investigation : id === waiting.agent_id ? question : undefined,
    runsSource: { reader: runs(lead, entries) },
    onSteer: () => assert.fail("The gallery draft must never be sent"),
    onStop() {},
    done() {},
  });
  try {
    const folded = panel.render(104);
    panel.handleInput(detailKeys.toolsKey);
    const detail = panel.render(104);
    panel.handleInput(detailKeys.toolsKey);
    panel.render(104);
    panel.handleInput(detailKeys.messageKey);
    for (const key of dialogue.draft) panel.handleInput(key);
    tui.terminal.rows = 26;
    const draft = panel.render(104);
    panel.handleInput("\x1b");
    tui.terminal.rows = 36;
    panel.activate(waiting.agent_id);
    const ask = panel.render(104);
    panel.activate(queued.agent_id);
    panel.render(116);
    panel.handleInput(detailKeys.infoKey);
    const queue = panel.render(116);
    panel.activate(lead.agent_id);
    panel.render(116);
    panel.handleInput(detailKeys.infoKey);
    const info = panel.render(116);
    panel.handleInput(detailKeys.runsKey);
    tui.terminal.rows = 15;
    const runs = panel.render(104);
    panel.handleInput("\x1b[F");
    panel.render(104);
    panel.handleInput("\r");
    const result = panel.render(104);
    return { detail, folded, draft, ask, queue, info, runs, result };
  } finally {
    panel.dispose();
    investigation.dispose();
    question.dispose();
  }
}
