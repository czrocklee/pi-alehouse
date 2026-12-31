import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { createJiti } from "jiti";
import { DELEGATION_INDICATOR, HEALTH_INDICATOR } from "../../src/shared/overlay-protocol.mjs";
import { standaloneStatsHost } from "../../test/support/stats-view.mjs";
import { scenario } from "./exhibit.mjs";
import { parentModel as model } from "./steward.mjs";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const lantern = (name) => load(`../../packages/lantern/${name}.ts`);
const statsKeys = { modelsKey: "2", statsToolsKey: "3" };

function usage(input, cacheRead, output, total) {
  return { input, cacheRead, cacheWrite: 0, output, cost: { total } };
}

async function activity({ lead, waiting, queued, busy, done }) {
  const { SessionStats } = await lantern("session-stats");
  const { SourceStats } = await lantern("source-stats");
  const { usageReader } = await lantern("session-usage");
  let now = 0;
  const main = new SessionStats(() => now);
  const sources = new SourceStats(() => now);
  const entries = [{ type: "compaction", usage: usage(4000, 96_000, 2000, 0.048) }];

  function observe(sink, provider, model, ttft, duration, totals, calls) {
    const requests = calls.length + 1;
    const charge = usage(
      totals.input / requests,
      totals.cacheRead / requests,
      totals.output / requests,
      totals.cost.total / requests,
    );
    sink.beginRun?.();
    sink.startActivity();
    for (let i = 0; i < requests; i++) {
      sink.requestStart(model, provider);
      now += ttft;
      sink.delta("text_delta", "Payment");
      now += duration - ttft;
      const call = calls[i];
      const stopReason = call ? "toolUse" : "stop";
      const message = { role: "assistant", provider, model, usage: charge, stopReason };
      sink.messageEnd(message);
      entries.push(
        sink === main
          ? { type: "message", message }
          : { type: "usage", kind: "subagent", provider, model, usage: charge },
      );
      if (call) {
        const [tool, ms] = call;
        sink.toolStart(String(i), tool);
        now += ms;
        sink.toolEnd(String(i), false, ms);
      }
    }
    sink.settleActivity();
    sink.endRun?.("success");
  }

  function source(agent, ttft, duration, calls) {
    const total = (field) => agent.usage[field] + (agent.earlier?.usage[field] ?? 0);
    const totals = usage(
      total("input"),
      total("cache_read"),
      total("output"),
      agent.agent_cost.amount,
    );
    observe(sources.attach(agent.name), agent.provider, agent.model, ttft, duration, totals, calls);
  }

  observe(main, model.provider, model.id, 720, 9000, usage(15_600, 404_400, 7200, 0.252), [
    ["agent_spawn", 42],
    ["read", 22],
    ["agent_wait", 8100],
    ["agent_spawn", 38],
    ["agent_spawn", 44],
    ["agent_spawn", 32],
    ["agent_spawn", 39],
    ["agent_run", 24],
    ["agent_wait", 4200],
    ["read", 18],
    ["read", 32],
  ]);
  source(lead, 550, 8000, [
    ["grep", 32],
    ["read", 12],
    null,
    ["read", 14],
    ["tell_parent", 3],
    ["read", 24],
  ]);
  source(waiting, 600, 7000, [
    ["grep", 42],
    ["read", 22],
    ["ask_parent", 4],
  ]);
  source(done, 390, 7000, [["read", 18]]);
  source(busy, 340, 9000, [
    ["grep", 28],
    ["read", 14],
    ["grep", 26],
    ["read", 18],
  ]);
  // By now the busy Agent has finished, so the queued one has had its turn.
  source(
    {
      ...queued,
      usage: { input: 5200, cache_read: 42_800, output: 2400 },
      agent_cost: { amount: 0.12 },
    },
    640,
    9000,
    [
      ["read", 20],
      ["grep", 30],
      ["read", 16],
    ],
  );
  return {
    stats: { ...main.snapshot(), sources: sources.snapshot() },
    bill: usageReader()({ manager: { getEntries: () => entries } }),
  };
}

async function composition() {
  const { collectContextSnapshot } = await lantern("context-stats");
  const path = scenario.activeFile;
  const tokens = 32_000;
  const { contextWindow } = model;
  const messages = [
    { role: "compactionSummary", summary: "Second charges after timeouts. ".repeat(150) },
    {
      role: "assistant",
      content: [{ type: "toolCall", id: "retry", name: "read", arguments: { path } }],
    },
    {
      role: "toolResult",
      toolCallId: "retry",
      toolName: "read",
      content: [{ type: "text", text: "retry ".repeat(6200) }],
    },
    { role: "assistant", content: [{ type: "text", text: "Check retry. ".repeat(300) }] },
  ];
  const entries = messages.map((message, id) => ({
    sourceEntry: { id: String(id) },
    messages: [message],
  }));
  return collectContextSnapshot({
    model,
    sessionManager: { buildSessionProjection: () => ({ entries }) },
    getSystemPrompt: () => "Pi Alehouse. ".repeat(1500),
    getContextUsage: () => ({ tokens, contextWindow, percent: (tokens / contextWindow) * 100 }),
  });
}

// Joinery underlines only the selected tab in a focused panel's title.
function selectedTab([title]) {
  const [, selected] = title.split("\x1b[4m");
  assert(selected?.includes("\x1b[24m"), "Expected a selected tab in the Lantern panel title");
  return stripVTControlCharacters(selected.split("\x1b[24m")[0]);
}

// Context omits empty categories. Follow Tab until the panel wraps to its first view.
function panelTabs(panel, width) {
  const tabs = [];
  for (;;) {
    const lines = panel.render(width);
    const label = selectedTab(lines);
    if (label === tabs[0]?.label) return tabs;
    assert(!tabs.some((tab) => tab.label === label), `Repeated Lantern tab: ${label}`);
    tabs.push({ label, lines });
    panel.handleInput("\t");
  }
}

export async function lanternScenes(theme, agents, delegationStatus) {
  const { StatsView } = await lantern("stats-view");
  const { healthLabel } = await lantern("stats-rows");
  const { ContextView } = await lantern("context-view");
  const { costTable, createCostFramePainter } = await lantern("cost-view");
  const { paintFooter } = await lantern("footer-layout");
  const { stats, bill } = await activity(agents);
  const context = await composition();
  const width = 90;
  const host = standaloneStatsHost({ terminal: { rows: 24, columns: width }, requestRender() {} });
  const options = { ...host, theme, close() {} };
  const dashboard = new StatsView({ ...options, snapshot: () => stats });
  const inspector = new ContextView({
    ...options,
    snapshot: () => context,
    availableRows: host.place.available,
    requestRender() {},
  });
  // Keep the preview at one height across tabs; the standalone plates fit each table.
  const tabs = { stats: panelTabs(dashboard, width), context: panelTabs(inspector, width) };
  host.tui.terminal.rows = 14;
  dashboard.handleInput(statsKeys.modelsKey);
  const models = dashboard.render(width);
  host.tui.terminal.rows = 18;
  dashboard.handleInput(statsKeys.statsToolsKey);
  const tools = dashboard.render(width);
  const footer = paintFooter(
    {
      theme,
      width: 114,
      cwd: scenario.project,
      branch: scenario.branch,
      model,
      thinkingLevel: scenario.parentEffort,
      context: context.usage,
      totals: bill.total,
      statuses: [
        [DELEGATION_INDICATOR, delegationStatus],
        [HEALTH_INDICATOR, healthLabel(theme, stats.health, false)],
      ],
    },
    {
      left: ["location", "model", "context"],
      right: ["cost", `status:${DELEGATION_INDICATOR}`, "health"],
    },
  );
  return {
    controls: { ...statsKeys, modelsTab: selectedTab(models), statsToolsTab: selectedTab(tools) },
    tabs,
    stats: models,
    tools,
    context: tabs.context[0].lines,
    cost: createCostFramePainter().paint(costTable(bill, bill.rows.length), theme, width),
    footer: [footer.row],
  };
}
