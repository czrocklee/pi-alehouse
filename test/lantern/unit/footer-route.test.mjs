import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs, { readFileSync } from "node:fs";
import http, * as httpNamed from "node:http";
import https, * as httpsNamed from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net, * as netNamed from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import tls, * as tlsNamed from "node:tls";
import { withTestFooter } from "../../support/footer-recipe.mjs";
import { widgetSetter } from "../../../scripts/checks/ui-fixture.mjs";

if (process.argv[2] !== "--worker") {
  // Isolated process: this fixture replaces native IO and HOME for its lifetime.
  test("footer virtual-route display uses no credential or network IO", () => {
    const run = spawnSync(process.execPath, [import.meta.filename, "--worker"], {
      encoding: "utf8",
      timeout: 60_000,
    });
    assert.ifError(run.error);
    assert.equal(run.signal, null, run.stderr);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /PASS: footer route/);
  });
} else {
  const directory = fs.mkdtempSync(
    join(fs.realpathSync.native(tmpdir()), "alehouse-footer-route-"),
  );
  const cwd = join(directory, "project");
  const agentDir = join(directory, "custom-agent");
  fs.mkdirSync(cwd);
  fs.mkdirSync(agentDir);
  Object.assign(process.env, {
    HOME: directory,
    PI_CODING_AGENT_DIR: agentDir,
    XDG_CONFIG_HOME: join(directory, ".config"),
    XDG_CACHE_HOME: join(directory, ".cache"),
    XDG_DATA_HOME: join(directory, ".local", "share"),
    XDG_STATE_HOME: join(directory, ".local", "state"),
  });

  const ioAttempts = [];
  const restoreIO = [];
  const deniedMessage = (operation) => `footer route test must not use ${operation}`;
  const denyIO = (operation) => {
    ioAttempts.push(operation);
    throw new Error(deniedMessage(operation));
  };
  const intercept = (owner, key, makeGuard) => {
    const original = owner[key];
    const guard = makeGuard(original);
    owner[key] = guard;
    restoreIO.push(() => {
      owner[key] = original;
    });
    return guard;
  };

  const probes = [];
  for (const [module, target, aliases, methods] of [
    ["node:http", http, [httpNamed], ["request", "get"]],
    ["node:https", https, [httpsNamed], ["request", "get"]],
    ["node:net", net, [netNamed], ["connect", "createConnection"]],
    ["node:tls", tls, [tlsNamed], ["connect"]],
    [
      "node:net.Socket.prototype",
      net.Socket.prototype,
      [netNamed.Socket.prototype, tls.TLSSocket.prototype, tlsNamed.TLSSocket.prototype],
      ["connect"],
    ],
  ]) {
    for (const method of methods) {
      const operation = `${module}.${method}`;
      const guard = intercept(target, method, () => () => denyIO(operation));
      probes.push(() => {
        for (const binding of [target, ...aliases]) {
          assert.equal(binding[method], guard, `${operation} binding is not guarded`);
          assert.throws(() => binding[method](), { message: deniedMessage(operation) });
          assert.deepEqual(ioAttempts.splice(0), [operation]);
        }
      });
    }
  }
  const authRead = "node:fs.readFileSync(auth.json)";
  const guardedRead = intercept(fs, "readFileSync", (original) => {
    return function (path, ...args) {
      if (/(?:^|[/\\])auth\.json$/.test(String(path))) denyIO(authRead);
      return original.call(this, path, ...args);
    };
  });
  const guardedFetch = intercept(globalThis, "fetch", () => async () => denyIO("fetch"));
  syncBuiltinESMExports();

  const forbidden = [];
  const registry = {
    getApiKeyForProvider(id) {
      forbidden.push(["getApiKeyForProvider", id]);
      throw new Error("footer must not read provider keys");
    },
    getProviderAuth(id) {
      forbidden.push(["getProviderAuth", id]);
      throw new Error("footer must not resolve provider auth");
    },
    getApiKeyAndHeaders(model) {
      forbidden.push(["getApiKeyAndHeaders", model?.provider]);
      throw new Error("footer must not resolve request auth");
    },
  };

  const branch = [];
  const abandoned = [];
  let branchReads = 0;
  const ctx = {
    cwd,
    hasUI: true,
    mode: "tui",
    isProjectTrusted: () => true,
    model: undefined,
    thinkingLevel: "off",
    modelRegistry: registry,
    sessionManager: {
      getSessionId: () => "synthetic-footer-route",
      getLeafId: () => branch.at(-1)?.id ?? null,
      getEntryCount: () => abandoned.length + branch.length,
      getEntries: () => [...abandoned, ...branch],
      getBranch() {
        branchReads++;
        return branch;
      },
    },
    getContextUsage: () => ({ tokens: 10, contextWindow: 1000, percent: 1 }),
    ui: {
      notify: (message, level) => assert.fail(`Unexpected ${level} notification: ${message}`),
    },
  };
  const handlers = new Map();
  const statuses = new Map();
  let footer;
  const theme = { fg: (_color, text) => text, bold: (text) => text };
  const tui = {
    mode: "fullscreen",
    render: () => [],
    requestRender() {},
    terminal: { rows: 24, columns: 120 },
  };

  ctx.ui.setStatus = (key, text) => {
    if (text === undefined) statuses.delete(key);
    else statuses.set(key, text);
  };
  ctx.ui.setWidget = widgetSetter(new Map(), tui, theme);
  ctx.ui.setFooter = (factory) => {
    footer?.dispose();
    footer = factory?.(tui, theme, {
      getGitBranch: () => undefined,
      getExtensionStatuses: () => statuses,
      onBranchChange: () => () => {},
    });
  };
  const emit = async (event, payload) => {
    for (const handler of handlers.get(event) ?? []) await handler(payload, ctx);
  };
  const line = () => footer.render(160)[0];
  const useModel = (provider, id, extra = {}) => {
    ctx.model = { provider, id, reasoning: true, ...extra };
    ctx.thinkingLevel = extra.thinkingLevel ?? "high";
  };
  const assistant = (id, model, stopReason, extra = {}) => ({
    type: "message",
    id,
    message: {
      role: "assistant",
      api: extra.api ?? "openai-responses",
      provider: extra.provider ?? "openai",
      model,
      thinkingLevel: extra.thinkingLevel,
      stopReason,
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
    },
  });
  const select = (id, provider, modelId) => ({ type: "model_change", id, provider, modelId });
  const replaceBranch = (entries) => {
    branch.length = 0;
    branch.push(...entries);
  };

  try {
    for (const probe of probes) probe();
    assert.equal(fs.readFileSync, guardedRead);
    assert.equal(readFileSync, guardedRead);
    assert.throws(() => readFileSync(join(directory, "auth.json")), {
      message: deniedMessage(authRead),
    });
    assert.deepEqual(ioAttempts.splice(0), [authRead]);
    assert.equal(globalThis.fetch, guardedFetch);
    await assert.rejects(globalThis.fetch("https://footer.invalid/"), {
      message: deniedMessage("fetch"),
    });
    assert.deepEqual(ioAttempts.splice(0), ["fetch"]);

    const { createJiti } = await import("jiti");
    const { visibleWidth } = await import("@earendil-works/pi-tui");
    const root = resolve(import.meta.dirname, "../../..");
    const jiti = createJiti(import.meta.url);
    const { registerFooter, registerLanternSettings } = await jiti.import(
      join(root, "packages/lantern/footer.ts"),
    );
    const { registerMonitoring } = await jiti.import(join(root, "packages/lantern/monitoring.ts"));
    const extension = (pi) =>
      registerLanternSettings(pi, (settings) => {
        registerFooter(pi, registerMonitoring(pi), withTestFooter(settings));
      });
    extension({
      on(event, handler) {
        const callbacks = handlers.get(event) ?? new Set();
        callbacks.add(handler);
        handlers.set(event, callbacks);
        return () => callbacks.delete(handler);
      },
      registerCommand() {},
      events: {
        on() {
          return () => {};
        },
        emit() {},
      },
    });
    await emit("session_start", {});
    assert.equal(typeof footer?.render, "function");

    useModel("router", "auto", { api: "pi-virtual", thinkingLevel: "high" });
    replaceBranch([
      assistant("stale-before", "pre-selection-model", "stop", { thinkingLevel: "low" }),
      select("selection", "router", "auto"),
      assistant("routed", "gpt-5.6-luna", "stop", { thinkingLevel: "medium", provider: "openai" }),
    ]);
    abandoned.push(
      assistant("abandoned", "stale-abandoned-model", "stop", { thinkingLevel: "max" }),
    );
    const routed = line();
    assert.match(routed, /auto \(high\) → gpt-5\.6-luna \(medium\)/);
    assert.doesNotMatch(routed, /pre-selection-model|stale-abandoned-model/);
    const readsAfterRoute = branchReads;
    for (let frame = 0; frame < 100; frame++) assert.equal(line(), routed);
    assert.equal(
      branchReads,
      readsAfterRoute,
      "virtual route is read once per branch revision, not per animation frame",
    );
    await emit("session_tree", {});
    assert.equal(line(), routed);
    assert.equal(
      branchReads,
      readsAfterRoute + 1,
      "tree lifecycle invalidates the cached virtual route",
    );

    replaceBranch([
      select("selection", "router", "auto"),
      assistant("older", "gpt-5.6-luna", "stop", { thinkingLevel: "medium" }),
      assistant("failed", "failed-route-model", "error", { thinkingLevel: "high" }),
    ]);
    assert.doesNotMatch(
      line(),
      /→|failed-route-model|gpt-5\.6-luna/,
      "a failed latest call is not the current route",
    );

    replaceBranch([
      select("selection", "router", "auto"),
      assistant("aborted", "aborted-route-model", "aborted"),
    ]);
    assert.doesNotMatch(line(), /→|aborted-route-model/);

    replaceBranch([
      select("selection", "router", "auto"),
      assistant("pending", "pending-route-model", "pending"),
    ]);
    assert.doesNotMatch(line(), /→|pending-route-model/);

    replaceBranch([
      select("selection", "router", "auto"),
      assistant("unrouted", "auto", "stop", { api: "pi-virtual" }),
    ]);
    assert.doesNotMatch(line(), /→/, "a virtual response is not a physical route");

    replaceBranch([
      select("other", "router", "other-auto"),
      assistant("foreign", "foreign-route-model", "stop", { thinkingLevel: "low" }),
    ]);
    assert.doesNotMatch(
      line(),
      /→|foreign-route-model/,
      "a selection the branch has not recorded has no route",
    );

    replaceBranch([
      assistant("unscoped", "unscoped-route-model", "stop", { thinkingLevel: "low" }),
    ]);
    assert.doesNotMatch(
      line(),
      /→|unscoped-route-model/,
      "without this selection's model_change the call is not its route",
    );

    replaceBranch([
      select("selection", "router", "auto"),
      assistant("omitted-fail", "omitted-fail-model", "error", { thinkingLevel: "low" }),
      { type: "context_edit", id: "omit-fail", targetId: "omitted-fail", replacement: null },
      assistant("after-omit", "gpt-5.6-sol", "toolUse", { thinkingLevel: "high" }),
    ]);
    assert.match(line(), /auto \(high\) → gpt-5\.6-sol \(high\)/);
    assert.doesNotMatch(line(), /omitted-fail-model/);

    replaceBranch([
      select("selection", "router", "auto"),
      assistant("previous", "previous-route-model", "stop", { thinkingLevel: "low" }),
      assistant("omitted-latest", "omitted-latest-model", "stop"),
    ]);
    assert.match(line(), /→ omitted-latest-model/);
    branch.push({
      type: "context_edit",
      id: "omit-latest",
      targetId: "omitted-latest",
      replacement: null,
    });
    assert.doesNotMatch(
      line(),
      /→|previous-route-model|omitted-latest-model/,
      "omitting the current response neither keeps it nor revives an older route",
    );

    const active = [
      select("selection", "router", "auto"),
      assistant("leaf", "branch-leaf-model", "length", { thinkingLevel: "minimal" }),
    ];
    const other = [
      select("selection-b", "router", "auto"),
      assistant("other-leaf", "other-leaf-model", "stop", { thinkingLevel: "xhigh" }),
    ];
    replaceBranch(active);
    assert.match(line(), /→ branch-leaf-model \(minimal\)/);
    replaceBranch(other);
    const switched = line();
    assert.match(switched, /→ other-leaf-model \(xhigh\)/);
    assert.doesNotMatch(
      switched,
      /branch-leaf-model/,
      "tree navigation follows the active branch, not a stale leaf",
    );

    useModel("openai", "gpt-5.6", { api: "openai-responses" });
    replaceBranch([
      select("physical", "openai", "gpt-5.6"),
      assistant("physical-answer", "different-physical-model", "stop", { thinkingLevel: "low" }),
    ]);
    const physical = line();
    assert.match(physical, /gpt-5\.6 \(high\)/);
    assert.doesNotMatch(
      physical,
      /→|different-physical-model/,
      "a physical selection does not borrow another call as its route",
    );

    for (const mode of ["regular", "fullscreen"]) {
      tui.mode = mode;
      for (const width of [20, 40, 80, 160]) {
        const rows = footer.render(width);
        assert.equal(rows.length, 1, `${mode} footer remains one row at width ${width}`);

        const painted = rows[0];
        assert(visibleWidth(painted) <= width, `${mode} footer stays within width ${width}`);
      }
    }

    ctx.ui.setStatus("fixture-quota", "External quota 73%");
    assert.match(
      line(),
      /External quota 73%/,
      "another extension's status appears as an ordinary status",
    );
    useModel("fixture", "unrelated-model", { api: "fixture-api" });
    assert.match(line(), /External quota 73%/, "ordinary statuses are not provider-gated");
    ctx.ui.setStatus("fixture-quota", undefined);
    assert.doesNotMatch(line(), /External quota/, "clearing an ordinary status removes it");
  } finally {
    try {
      await emit("session_shutdown", {});
      footer?.dispose();
    } finally {
      for (const restore of restoreIO.reverse()) restore();
      syncBuiltinESMExports();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  }
  assert.deepEqual(forbidden, []);
  assert.deepEqual(ioAttempts, [], "footer must not attempt credential or network IO");
  console.log("PASS: footer route");
}
