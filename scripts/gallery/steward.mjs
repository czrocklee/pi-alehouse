import assert from "node:assert/strict";
import { getSupportedThinkingLevels, isModelType } from "@earendil-works/pi-ai";
import { sliceByColumn } from "@earendil-works/pi-tui";
import { createJiti } from "jiti";
import { panelHost } from "../../test/support/panel-host.mjs";
import { format, modelId, scenario } from "./exhibit.mjs";

const load = createJiti(import.meta.url, { fsCache: false }).import;
const { SessionRouting } = await load("../../packages/steward/runtime/session-routing.ts");
const { packagedModes } = await load("../../packages/steward/runtime/packaged-modes.ts");
const { renderWidget, lineBudget } = await load("../../packages/steward/ui/widget-render.ts");
const { DelegationPanel } = await load("../../packages/steward/ui/delegation-panel.ts");

// A display fixture, not a role map or a check of which models a user can run.
const { MODELS } = await import(
  new URL("./models.generated.js", import.meta.resolve("@earendil-works/pi-ai"))
);
const { agents: cast, preset, slots } = scenario;
const presetNames = scenario.presets.map((label) => format(label, { preset }));
assert(presetNames.includes(preset), "The selected Gallery preset is missing from the list");

function resolveModel(ref, effort) {
  const slash = ref.indexOf("/");
  const entry = MODELS[ref.slice(0, slash)]?.[modelId(ref)];
  assert(
    slash > 0 &&
      entry?.id &&
      isModelType(entry, "chat") &&
      getSupportedThinkingLevels(entry).includes(effort),
    `Check the Gallery model and effort: ${ref} (${effort})`,
  );
  return entry;
}

export const parentModel = resolveModel(scenario.parentModel, scenario.parentEffort);
const routes = new Map(
  Object.values(slots).map(({ model, effort }) => [model, resolveModel(model, effort)]),
);
const catalogue = Array.from(routes, ([ref, entry]) => ({
  ref,
  levels: getSupportedThinkingLevels(entry),
}));

function agent(
  { name, role, description },
  difficulty,
  status,
  { turns, tokens, cost, seconds, task = 1, ...extra },
) {
  const slot = slots[`d${difficulty}`];
  const { provider, id: model, contextWindow: context_window } = routes.get(slot.model);
  return {
    name,
    role,
    difficulty,
    description,
    status,
    turns,
    cost,
    agent_id: name,
    run_id: `${name}-${task}`,
    task,
    provider,
    model,
    effort: slot.effort,
    max_turns: 80,
    elapsed_ms: seconds * 1000,
    runtime: tokens
      ? {
          activity: status === "running" ? "tool" : "generating",
          context: { tokens, context_window },
        }
      : undefined,
    agent_cost:
      cost === undefined
        ? undefined
        : { amount: cost + (extra.earlier?.cost ?? 0), partial: false },
    active_tools: [],
    resident: true,
    question: status === "needs_input",
    answerable: status === "needs_input",
    pending_updates: 0,
    ...extra,
  };
}

// The widget lists the most recently admitted Run first.
export const agents = {
  lead: agent(cast.lead, 4, "running", {
    task: 2,
    turns: 3,
    tokens: 18000,
    usage: { input: 6600, cache_read: 42600, output: 1440 },
    cost: 0.13,
    seconds: 32,
    turn_elapsed_ms: 3200,
    active_tools: [{ name: "read", detail: scenario.activeFile }],
    earlier: { cost: 0.08, usage: { input: 3400, cache_read: 18600, output: 850 } },
  }),
  waiting: agent(cast.waiting, 3, "needs_input", {
    turns: 4,
    tokens: 9840,
    usage: { input: 4800, cache_read: 35200, output: 1200 },
    cost: 0.07,
    seconds: 27,
    questionText: scenario.transcript.question,
  }),
  queued: agent(cast.queued, 5, "queued", {
    turns: 0,
    seconds: 38,
    queued_for: "dependencies",
    blocked_by: [`${cast.busy.name}-1`],
    dependencyLabels: [`${cast.busy.name} #1`],
  }),
  busy: agent(cast.busy, 1, "running", {
    turns: 3,
    tokens: 14600,
    usage: { input: 1200, cache_read: 66800, output: 400 },
    cost: 0.01,
    seconds: 41,
    turn_elapsed_ms: 5400,
    active_tools: [
      { name: "grep", detail: scenario.search },
      { name: "read", detail: "packages/joinery/internal/dock.mjs" },
    ],
  }),
  done: agent(cast.done, 2, "completed", {
    turns: 2,
    tokens: 6200,
    usage: { input: 3600, cache_read: 8400, output: 800 },
    cost: 0.03,
    seconds: 14,
  }),
};
const latest = Object.values(agents);
assert.equal(
  new Set(latest.map(({ name }) => name)).size,
  latest.length,
  "Gallery Agent names must be unique",
);

// The registered descriptions identify the panels, not the order Pi received them in.
function shortcut(shortcuts, panel) {
  const matches = [...shortcuts].filter(([, spec]) => spec.description.includes(`${panel} panel`));
  assert.equal(matches.length, 1, `Expected one shortcut for the ${panel} panel`);
  return matches[0][0].replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function delegation(theme) {
  const defaults = packagedModes();
  const routing = new SessionRouting(
    {
      enabled: true,
      modes: defaults.modes,
      mode: scenario.mode ?? defaults.mode,
      models: {
        defaultPreset: preset,
        rolePresets: {},
        // Only the highlighted preset is inspected. The other rows are labels, not routes.
        presets: Object.fromEntries(
          presetNames.map((name) => [name, name === preset ? { slots } : {}]),
        ),
      },
    },
    [...new Set(latest.map(({ role }) => role))],
  );
  const initialMode = routing.mode;
  const delegationStatus = routing.status();
  const guideline = routing.guideline();
  const modeLabel = (name) => name[0].toUpperCase() + name.slice(1);
  const controls = new DelegationPanel({ routing }, () => assert.fail("Hints cannot save"));
  let dispose;
  const host = panelHost(
    { after: (fn) => (dispose = fn) },
    {
      manualPaint: true,
      routing,
      models: () => catalogue,
      save: {
        plan: () => ({
          path: "~/.pi/agent/alehouse.yaml",
          lines: [{ label: "mode", from: initialMode, to: routing.mode }],
          overridden: [],
        }),
        write: () => assert.fail("Never save from a gallery scene"),
      },
    },
  );
  function frame() {
    host.tui.renderNow();
    const { row, col, width, height } = host.tui.renderedOverlayLayouts.at(-1);
    return host.tui
      .getScreenLines()
      .slice(row, row + height)
      .map((line) => sliceByColumn(line, col, width, true));
  }
  try {
    host.ctx.ui.theme = theme;
    host.terminal.columns = 84;
    assert(host.panels.openDelegation(host.ctx));
    const delegation = frame();
    const editKey = controls.hints().find(({ label }) => label === "edit")?.key;
    assert(editKey, "Missing Delegation edit hint");
    host.input(editKey);
    frame();
    const picks = {};
    for (const id of Object.keys(slots)) {
      host.input(id.slice(1));
      picks[id] = frame();
    }
    const leadSlot = `d${agents.lead.difficulty}`;
    host.input("\t");
    frame();
    host.input(routing.modes.at(-1) === initialMode ? "\x1b[D" : "\x1b[C");
    frame();
    const save = controls.hints().find((hint) => hint.also);
    assert(save?.key && save.also?.key, "Missing Delegation save hints");
    host.input(save.key);
    const review = frame();
    host.input("\x1b");
    return {
      delegation,
      slot: picks[leadSlot],
      review,
      picks,
      labels: {
        slot: leadSlot,
        agentsKey: shortcut(host.shortcuts, "Agents"),
        delegationKey: shortcut(host.shortcuts, "Delegation"),
        editKey,
        saveUserKey: save.key,
        saveWorkspaceKey: save.also.key,
        mode: modeLabel(initialMode),
        reviewMode: modeLabel(routing.mode),
        delegationStatus,
        guideline,
      },
    };
  } finally {
    dispose();
  }
}

function roster(theme, width) {
  return renderWidget({
    runs: latest,
    owner: { resident: latest.length, resident_limit: 8, blocked: false },
    spinnerFrame: 0,
    width,
    maxLines: lineBudget(36),
    expanded: true,
    shouldShowFinished: () => true,
    theme,
  }).lines;
}

export function stewardScenes(theme) {
  return { ...delegation(theme), subagents: roster(theme, 120), narrow: roster(theme, 78) };
}
