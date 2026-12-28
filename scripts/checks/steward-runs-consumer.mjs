// Copied beside the scripted provider into the verified plugin installation.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import * as ai from "@earendil-works/pi-ai";
import * as sdk from "@earendil-works/pi-coding-agent";
import steward from "@pi-alehouse/steward";
import { controlledProvider } from "./controlled-provider.mjs";

const cwd = process.cwd();
const agentDir = process.env.PI_CODING_AGENT_DIR;
writeFileSync(
  join(agentDir, "alehouse.yaml"),
  `version: 1
delegation:
  enabled: true
  childSkills: false
  roles:
    tester: { description: Check tests, instructions: Report test results., tools: [] }
  models:
    defaultPreset: team
    presets:
      team:
        version: fixture-v1
        slots:
${[1, 2, 3, 4, 5].map((slot) => `          d${slot}: { model: fixture/controlled, effort: off }`).join("\n")}
`,
  { flag: "wx" },
);

const first = "FAIL parser.test.ts: expected 7, got 3.";
const second = "PASS parser.test.ts: all 7 cases passed.";
const message = "The retest ran on the patched parser.";
const admitted = Promise.withResolvers();
const child = controlledProvider(ai);
child.respond(async () => {
  if (child.requests.length === 1) return { text: first };
  if (child.requests.length === 2) {
    // Keep the update and completion out of agent_run's own reply.
    await admitted.promise;
    return {
      tools: [{ type: "toolCall", id: "report", name: "tell_parent", arguments: { message } }],
    };
  }
  return { text: second };
});
const modelRuntime = await sdk.ModelRuntime.create({
  credentials: new ai.InMemoryCredentialStore(),
  modelsPath: null,
  modelsStore: new ai.InMemoryModelsStore(),
  allowModelNetwork: false,
  refreshOnCreate: false,
});
modelRuntime.registerProvider("fixture", child.config);
const settingsManager = sdk.SettingsManager.inMemory(
  { cacheWarming: "off", retry: { enabled: false } },
  { projectTrusted: false },
);
const resourceLoader = new sdk.DefaultResourceLoader({
  cwd,
  agentDir,
  settingsManager,
  noExtensions: true,
  extensionFactories: [steward],
});
await resourceLoader.reload();
const { session, extensionsResult } = await sdk.createAgentSession({
  cwd,
  agentDir,
  modelRuntime,
  model: modelRuntime.getModel("fixture", "controlled"),
  resourceLoader,
  settingsManager,
  sessionManager: sdk.SessionManager.inMemory(cwd),
});
const runner = session.extensionRunner;
let sequence = 0;
async function call(name, args = {}) {
  const id = `parent-${++sequence}`;
  const tool = session.getToolDefinition(name);
  assert(tool, `Missing ${name}`);
  const ctx = runner.createToolContext(id, undefined);
  const result = await tool.execute(id, args, undefined, undefined, ctx);
  return JSON.parse(result.content[0].text);
}

const errors = [];
let mounts = 0;
async function openPanel(expectedMounts) {
  await runner.getShortcuts({}).get("alt+a").handler(runner.createContext());
  assert.deepEqual(errors, []);
  assert.equal(mounts, expectedMounts);
}
try {
  assert.deepEqual(extensionsResult.errors, []);
  sdk.initTheme("dark", false);
  const tui = { mode: "regular", terminal: { columns: 120, rows: 40 }, requestRender() {} };
  const theme = { fg: (_color, text) => text, bold: (text) => text };
  await session.bindExtensions({
    mode: "tui",
    onError: (error) => errors.push(error),
    uiContext: {
      theme,
      setWidget(_key, factory) {
        factory?.(tui, theme);
      },
      setStatus() {},
      notify: (text) => errors.push(text),
      async custom(factory) {
        const pane = factory(tui, theme, undefined, () => {});
        const paint = (key) => {
          if (key) pane.handleInput(key);
          return stripVTControlCharacters(pane.render(tui.terminal.columns).join("\n"));
        };
        const resident = mounts === 0;
        let list = paint();
        if (resident) {
          assert.match(list, /oak.*tester.*#2 Retest/);
          list = paint("R");
        }
        assert.match(list, /Runs[\s\S]*▸.*oak #2.*Retest[\s\S]*oak #1.*Check parser/);
        const latest = paint("\r");
        assert.match(latest, /Run · oak #2/);
        assert(latest.includes(second) && !latest.includes(first), latest);
        if (!resident) {
          paint("\x1b");
          paint("\x1b[B");
          const original = paint("\r");
          assert(original.includes(first) && !original.includes(second), original);
        }
        mounts++;
      },
    },
  });
  const agent = "oak";
  const spawn = await call("agent_spawn", {
    agent,
    role: "tester",
    reasoning_difficulty: 1,
    label: "Check parser",
    prompt: "Report the failing test.",
    wait: true,
  });
  assert.equal(spawn.tasks[0].result, first);
  const reuse = await call("agent_run", {
    agent,
    label: "Retest",
    continues: "the parser failure",
    prompt: "Retest after the fix.",
    wait: false,
  });
  admitted.resolve();
  assert.equal(reuse.action.task, 2);
  // agent_wait would consume the update and completion before the panel opens.
  const deadline = Date.now() + 10_000;
  for (;;) {
    const [row] = (await call("agent_list")).agents;
    if (row.status === "completed") break;
    assert(Date.now() < deadline && row.status !== "failed", JSON.stringify(row));
    await delay(10);
  }
  await openPanel(1);
  assert.equal((await call("agent_kill", { agent })).agent_status, "released");
  assert.deepEqual((await call("agent_list")).agents, []);
  await openPanel(2);

  const read = await call("agent_read", { agent, task: 1 });
  assert.equal(read.tasks[0].result, first);
  assert.equal(read.updates[0].message, message);
  assert.equal(read.also_finished[0].task, 2);
  assert.equal(child.requests.length, 3, "inspection must not start work");
} finally {
  admitted.resolve();
  try {
    await runner.emit({ type: "session_shutdown", reason: "quit" });
  } finally {
    session.dispose();
  }
}
assert.deepEqual(errors, []);
console.log(
  "Installed Steward Runs: Alt+A then R while resident, direct Alt+A after release, both results and unconsumed notices (scripted regular TUI)",
);
