import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { OrchestrationError } from "../../dist/packages/hearth/core/ports.js";
import { createOwnerTools } from "../../dist/packages/hearth/tools/parent-tools.js";
import { parentToolNames } from "../../dist/packages/hearth/tools/tool-names.js";
import { packagedModes } from "../../dist/packages/steward/runtime/packaged-modes.js";
import { workGuideline } from "../../dist/packages/steward/settings/delegation.js";
import { createStewardRouter } from "../../dist/packages/steward/router.js";
import { ended } from "./controller-fixture.mjs";
import { fixtureRoles } from "./fixture-roles.mjs";
export { fixtureRoles };

/** A YAML-shaped delegation snapshot whose default preset routes every rating
 * to the fixture model, inheriting the parent's thinking level. */
export const delegation = (modelId = "fixture/controlled", effort = "inherit") => ({
  mode: "lead",
  modes: packagedModes().modes,
  models: {
    defaultPreset: "fixture",
    presets: {
      fixture: {
        version: "v1",
        slots: Object.fromEntries(
          [1, 2, 3, 4, 5].map((n) => [`d${n}`, { model: modelId, effort }]),
        ),
      },
    },
    rolePresets: {},
  },
});

/** Hearth's parent tools as an open plugin session builds them: the roles as
 * given and Steward's router over `delegation`, or a custom `route`. */
export function createStewardOwnerTools(options) {
  const { controller } = options;
  let router;
  const current = () => (router ??= createStewardRouter(options.delegation ?? delegation()));
  return createOwnerTools({
    controller,
    get context() {
      return options.context;
    },
    get assertCurrent() {
      return options.assertCurrent;
    },
    get guideline() {
      const line = options.guideline;
      if (line !== undefined) return line;
      const { mode, modes = packagedModes().modes } = options.delegation ?? delegation();
      return workGuideline(modes, mode);
    },
    get roles() {
      // The same role checks as an open Hearth session.
      const roles = options.roles;
      if (!roles || typeof roles !== "object" || Array.isArray(roles))
        throw new OrchestrationError("INVALID_ROLE_DEFINITION");
      for (const [key, role] of Object.entries(roles))
        if (
          typeof role?.description !== "string" ||
          !role.description.trim() ||
          typeof role.instructions !== "string" ||
          !role.instructions.trim() ||
          !Array.isArray(role.tools) ||
          role.tools.some((tool) => typeof tool !== "string" || parentToolNames.includes(tool))
        )
          throw new OrchestrationError("INVALID_ROLE_DEFINITION", { key });
      return roles;
    },
    spawnFields: current().spawnFields,
    prepareSpawn({ role, fields, parentThinking, parentModel, ctx, cwd }) {
      const request = {
        role,
        fields,
        parentThinking,
        parentModel,
        models: ctx.modelRegistry.getAll(),
      };
      const route = options.route ? options.route(request) : current().route(request);
      return {
        ...route.fields,
        provider: route.provider,
        model: route.model,
        thinking: route.thinking,
        role,
        cwd,
      };
    },
  });
}

/** A physical fixture model: Pi's thinking levels from off through high. */
export const model = { provider: "fixture", id: "controlled", api: "fixture", reasoning: true };

export const code = (value) => (error) => JSON.parse(error.message).error.code === value;

// Replies name Agents only; tests reach the host-side view through the controller.
export const runOf = (f, agent) => f.controller.findAgent(agent).run_id;

export const viewOf = (f, agent) => f.controller.view(runOf(f, agent));

export const routed = (f, agent) => viewOf(f, agent).spec;

export const settle = (f, agent) => ended(f.controller, { run_id: runOf(f, agent) });

export function toolsFor(f, hooks = {}) {
  const state = {
    active: true,
    model,
    thinking: "off",
    catalog: [model],
    entries: [],
  };
  const manager = {
    getSessionId: () => f.owner_id,
    buildSessionProjection: () => ({ messages: state.entries.map((entry) => entry.message) }),
  };
  const registry = { getAll: () => state.catalog };
  const ctx = {
    get sessionManager() {
      if (!state.active) throw new Error("SDK stale context");
      return manager;
    },
    get modelRegistry() {
      return registry;
    },
    get cwd() {
      return "/tmp";
    },
    get model() {
      return state.model;
    },
    get thinkingLevel() {
      return state.thinking;
    },
  };
  const source = hooks.roles ?? fixtureRoles();
  const options = {
    controller: f.controller,
    context: ctx,
    roles: source,
    ...hooks,
  };
  const tools = createStewardOwnerTools(options);
  const tool = (name) => tools.find((item) => item.name === name);
  const call = async (name, args, id = name, context = ctx, signal) => {
    const result = await tool(name).execute(id, args, signal, undefined, context);
    assert.equal(result.details, undefined);
    assert.equal(result.content.length, 1);
    assert.equal(result.content[0].type, "text");
    const reply = JSON.parse(result.content[0].text);
    if (
      [
        "agent_spawn",
        "agent_run",
        "agent_send",
        "agent_answer",
        "agent_wait",
        "agent_read",
      ].includes(name)
    ) {
      assert(Array.isArray(reply.tasks));
      assert.equal(typeof reply.reason, "string");
      for (const key of ["updates_pending", "also_finished_pending"])
        if (Object.hasOwn(reply, key)) assert(reply[key] > 0);
      assert.equal(Object.hasOwn(reply, "pending"), false);
      for (const row of reply.tasks) {
        // Core context telemetry stays parent-side.
        assert.equal(Object.hasOwn(row, "context_tokens"), false);
        assert.notEqual(row.result, "", "empty results are absent");
      }
    }
    return reply;
  };
  return { state, ctx, source, options, tools, tool, call };
}

export const create = (rest = {}) => ({
  agent: "orca",
  prompt: "task",
  label: "task",
  role: "worker",
  reasoning_difficulty: 3,
  ...rest,
});

export const send = (agent, rest = {}) => ({ agent, message: "task", ...rest });

export const run = (agent, rest = {}) => ({
  agent,
  prompt: "task",
  continues: "its earlier findings",
  label: "task",
  ...rest,
});

export const quickstartFlows = [
  ...readFileSync(
    new URL("../../docs/reference/parent-tool-examples.md", import.meta.url),
    "utf8",
  ).matchAll(/```json\n([\s\S]*?)\n```/g),
].map((match) => JSON.parse(match[1]));
