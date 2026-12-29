import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { bindAgentTools, openHearthSession } from "../../../dist/packages/hearth/index.js";

const roles = { worker: { instructions: "Fixture", description: "Fixture", tools: [] } };
const task = { agent: "finch", role: "worker", prompt: "Fixture task", label: "Fixture" };

function context() {
  const id = randomUUID();
  const model = { id: "fixture", provider: "local", reasoning: false };
  return {
    cwd: "/fixture",
    isProjectTrusted: () => false,
    sessionManager: { getSessionId: () => id },
    model,
    modelRegistry: { getAll: () => [model] },
  };
}

async function open(t, options, openChild = assert.fail) {
  const ctx = context();
  const session = await openHearthSession(ctx, { roles, ...options }, { openChild });
  assert.equal(session.state, "open");
  t.after(async () => assert.deepEqual(await session.shutdown(), { closed: true }));
  return { ctx, session };
}

function spawn(tools, ctx) {
  const tool = tools.find(({ name }) => name === "agent_spawn");
  return tool.execute("spawn", { ...task, wait: true }, undefined, undefined, ctx);
}

for (const [option, field] of [
  ["capacity", "maxQueuedRuns"],
  ["policy", "admission"],
]) {
  test(`a throwing ${option}.${field} cannot strand the parent or its lease`, async (t) => {
    const ctx = context();
    const close = t.mock.fn();
    const acquireLease = t.mock.fn((owner_id) => ({
      owner_id,
      generation: randomUUID(),
      assertHeld() {},
      close,
    }));
    const host = { openChild: assert.fail, acquireLease };
    const failure = new Error("configuration unavailable");
    const options = {
      roles,
      [option]: {
        get [field]() {
          throw failure;
        },
      },
    };
    await assert.rejects(openHearthSession(ctx, options, host), (error) => error === failure);
    assert.equal(acquireLease.mock.callCount(), 0);
    const retry = await openHearthSession(ctx, { roles }, host);
    assert.equal(retry.state, "open");
    assert.deepEqual(await retry.shutdown(), { closed: true });
    assert.equal(acquireLease.mock.callCount(), 1);
    assert.equal(close.mock.callCount(), 1);
  });
}

test("a child observer's late rejection does not replace the host's open failure", async (t) => {
  const late = Promise.withResolvers();
  const calls = [];
  const { ctx, session } = await open(
    t,
    {
      observeChild() {
        calls.push("observe");
        return late.promise;
      },
    },
    async () => {
      calls.push("open");
      throw new Error("host refused");
    },
  );
  await spawn(session.tools, ctx);
  assert.deepEqual(calls, ["observe", "open"]);
  assert.match(session.reader.listAgents()[0].outcome.error, /host refused/);
  late.reject(new Error("display retired"));
});

test("an explicit host filters roles by supported tools without plugin diagnostics", async (t) => {
  const options = {
    roles: {
      scout: { ...roles.worker, tools: ["read"] },
      editor: { ...roles.worker, tools: ["read", "edit"] },
    },
  };
  const host = { openChild: assert.fail, supportedTools: ["read"] };
  const partial = await openHearthSession(context(), options, host);
  assert.equal(partial.state, "open");
  t.after(async () => assert.deepEqual(await partial.shutdown(), { closed: true }));
  assert.deepEqual(partial.roles, ["scout"]);
  assert(!("toolIssues" in partial));

  const refused = await openHearthSession(context(), options, { ...host, supportedTools: [] });
  assert.deepEqual(refused, { state: "no_routes" });
  assert(!("toolIssues" in refused));
});

test("a pending role check cannot offer a role", async (t) => {
  const late = Promise.withResolvers();
  const router = { routable: () => late.promise, route: assert.fail };
  await assert.rejects(open(t, { router }), { code: "INVALID_ROUTER" });
  late.reject(new Error("late role check"));
});

test("a pending spawn check blocks preparation and direct execution before routing", async (t) => {
  const late = Promise.withResolvers();
  const route = t.mock.fn(assert.fail);
  const spawnFields = { schema: {}, check: async () => late.promise };
  const { ctx, session } = await open(t, { router: { spawnFields, route } });
  const tool = session.tools.find(({ name }) => name === "agent_spawn");
  assert.throws(() => tool.prepareArguments(task), /INVALID_ROUTER/);
  await assert.rejects(spawn(session.tools, ctx), /INVALID_ROUTER/);
  assert.equal(route.mock.callCount(), 0);
  assert.deepEqual(session.reader.listAgents(), []);
  late.reject(new Error("late spawn check"));
});

test("a pending model choice cannot admit work", async (t) => {
  const late = Promise.withResolvers();
  const { ctx, session } = await open(t, { router: { route: () => late.promise } });
  await assert.rejects(spawn(session.tools, ctx), /INVALID_AGENT_SPEC/);
  assert.deepEqual(session.reader.listAgents(), []);
  late.reject(new Error("late model choice"));
});

test("a pending guideline cannot be published as text", async (t) => {
  const late = Promise.withResolvers();
  const policy = { guideline: () => late.promise };
  await assert.rejects(open(t, { policy }), { code: "INVALID_POLICY" });
  late.reject(new Error("late guidance"));
});

// Keep dispatch synchronous so the policy can reenter during registration or removal.
async function binding(t, { offered = () => true, guideline, subscribe, notify = () => {} }) {
  const events = new Map();
  const tools = new Map();
  const shutdown = () => events.get("session_shutdown")({}, ctx);
  let refresh;
  const policy = {
    offered: t.mock.fn(offered),
    guideline,
    subscribe(listener) {
      refresh = listener;
      return subscribe ? subscribe(listener, shutdown) : () => {};
    },
  };
  const { ctx, session } = await open(t, { policy });
  ctx.ui = { notify };
  let active = [];
  const pi = {
    on: (name, handler) => events.set(name, handler),
    getAllTools: () => [...tools.values()],
    registerTool: (tool) => tools.set(tool.name, { ...tool, sourceInfo: { path: "fixture" } }),
    getActiveTools: () => active,
    setActiveTools: (names) => {
      active = names;
    },
  };
  bindAgentTools(pi, async () => session);
  await events.get("resources_discover")({}, ctx);
  return {
    active: pi.getActiveTools,
    closed: () => session.reader.stats().closed,
    names: session.tools.map((tool) => tool.name),
    guidance: () => tools.get("agent_spawn").promptGuidelines,
    reads: () => policy.offered.mock.callCount(),
    spawn: () => spawn(pi.getAllTools(), ctx),
    refresh,
    shutdown,
  };
}

test("a pending visibility check cannot offer tools or leave them callable", async (t) => {
  const late = Promise.withResolvers();
  let visible = false;
  const group = await binding(t, { offered: () => visible });
  for (const before of [false, true]) {
    visible = before;
    group.refresh();
    assert.equal(group.active().includes("agent_spawn"), before);
    visible = late.promise;
    group.refresh();
    assert.deepEqual(group.active(), []);
    await assert.rejects(group.spawn(), /Parent tools unavailable/);
  }
  late.reject(new Error("late visibility check"));
  await group.shutdown();
});

for (const hook of ["offered", "guideline"]) {
  test(`a newer policy notification supersedes an interrupted ${hook} read`, async (t) => {
    let visible = false,
      interrupt;
    const group = await binding(t, {
      offered() {
        const wanted = visible;
        if (hook === "offered") interrupt?.();
        return wanted;
      },
      guideline() {
        const text = visible ? "On" : "Off";
        if (hook === "guideline") interrupt?.();
        return text;
      },
    });
    for (const latest of [false, true]) {
      visible = !latest;
      interrupt = () => {
        interrupt = undefined;
        visible = latest;
        group.refresh();
      };
      group.refresh();
      assert.deepEqual(group.active(), latest ? group.names : []);
      assert.deepEqual(group.guidance(), [latest ? "On" : "Off"]);
      if (!latest) await assert.rejects(group.spawn(), /Parent tools unavailable/);
    }
    await group.shutdown();
  });
}

for (const reenter of ["subscribe", "unsubscribe"]) {
  test(`shutdown during policy ${reenter} detaches once and ignores stale refreshes`, async (t) => {
    const late = Promise.withResolvers();
    let nested,
      removals = 0;
    const group = await binding(t, {
      subscribe(listener, close) {
        if (reenter === "subscribe") nested = close();
        return () => {
          removals++;
          if (reenter === "unsubscribe" && removals === 1) nested = close();
          listener();
          return late.promise;
        };
      },
    });
    const before = group.reads();
    if (reenter === "unsubscribe") await group.shutdown();
    await nested;
    assert.equal(removals, 1);
    assert.equal(group.closed(), true, "the binding, not fixture teardown, closed the Owner");
    assert.equal(group.reads(), before);
    assert.deepEqual(group.active(), []);
    late.reject(new Error("late display cleanup"));
  });
}

test("a missing policy unsubscribe seals the tools before any late refresh", async (t) => {
  const late = Promise.withResolvers();
  const warning = Promise.withResolvers();
  const notify = t.mock.fn(() => warning.promise);
  const group = await binding(t, { subscribe: () => late.promise, notify });
  assert.equal(group.closed(), true, "failed publication closed the Owner");
  const before = group.reads();
  group.refresh();
  assert.equal(group.reads(), before);
  assert.deepEqual(group.active(), []);
  await assert.rejects(group.spawn(), /Parent tools unavailable/);
  assert.equal(notify.mock.callCount(), 1);
  late.reject(new Error("subscribe failed"));
  warning.reject(new Error("warning retired"));
});
