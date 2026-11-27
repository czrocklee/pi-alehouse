import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { ExtensionRunner, initTheme } from "@earendil-works/pi-coding-agent";
import orchestrationExtension from "../../dist/orchestration/extension.js";
import { OwnerController } from "../../dist/orchestration/core/owner-controller.js";
import { FileOwnerLease } from "../../dist/orchestration/runtime/owner-lease.js";
import { ChildActivityRegistry } from "../../dist/orchestration/runtime/activity-observer.js";
import { PreferencesControls } from "../../dist/orchestration/ui/preferences-controls.js";
import { settingsStoreForSession } from "../../src/shared/settings-store.mjs";
import { ended, fixture, task, tick, until } from "../support/controller-fixture.mjs";
import { writePresetConfig } from "../support/preset-config.mjs";

initTheme(undefined, false);

for (const kind of ["rejected Promise", "custom thenable"]) {
  test(`Owner lease probes and release reject a ${kind} without adopting it`, async () => {
    let thenCalls = 0;
    const invalid = () =>
      kind === "rejected Promise"
        ? Promise.reject(new Error("ASYNC_LEASE_FIXTURE"))
        : { then: () => thenCalls++ };
    const open = (lease) =>
      OwnerController.open({
        owner: { owner_id: "aaaaaaaa", generation: "bbbbbbbb", ...lease },
        createSession: () => assert.fail("invalid authority must not create a child"),
      });

    let rollbackCalls = 0;
    await assert.rejects(
      open({
        assertHeld: invalid,
        close() {
          rollbackCalls++;
          return invalid();
        },
      }),
      (error) => {
        assert(error instanceof AggregateError);
        assert.equal(error.errors[0]?.code, "INVALID_LEASE_ASSERT_HELD_RESULT");
        assert.equal(error.cause?.code, "INVALID_LEASE_CLOSE_RESULT");
        return true;
      },
    );
    assert.equal(rollbackCalls, 1);

    let miswired = false,
      successfulCloses = 0;
    const admission = await open({
      assertHeld: () => (miswired ? invalid() : undefined),
      close() {
        successfulCloses++;
      },
    });
    miswired = true;
    await assert.rejects(admission.submit("blocked", task("No lease proof")), {
      code: "INVALID_LEASE_ASSERT_HELD_RESULT",
    });
    assert.equal(admission.stats().runs, 0);
    miswired = false;
    await assert.rejects(admission.submit("still-blocked", task("Sticky lease fault")), {
      code: "OWNER_INTERNAL_ERROR",
    });
    const closed = await Promise.all([admission.shutdown(), admission.shutdown()]);
    assert(
      closed.every((report) => report.closed),
      "ordinary void close still works",
    );
    assert.equal(successfulCloses, 1, "overlapping shutdowns close a confirmed lease only once");

    let closeCalls = 0;
    const closure = await open({
      assertHeld() {},
      close: () => (++closeCalls === 1 ? invalid() : undefined),
    });
    await assert.rejects(closure.shutdown(), { code: "INVALID_LEASE_CLOSE_RESULT" });
    const report = await closure.shutdown();
    assert.equal(report.closed, false);
    assert.equal(report.cleanup_uncertain, true);
    assert.match(report.internal_error, /INVALID_LEASE_CLOSE_RESULT/);
    assert.equal(closeCalls, 1, "later shutdown cannot retry its way into confirmed closure");
    await tick(); // node:test also fails an unsunk rejection on this turn.
    assert.equal(thenCalls, 0);
  });
}

test("async context-change results are discarded without dispatching the accepted Runs", async () => {
  let thenCalls = 0,
    sessionStarts = 0,
    usePromise = false;
  const controller = await OwnerController.open({
    owner: { owner_id: "aaaaaaaa", generation: "bbbbbbbb", assertHeld() {}, close() {} },
    createSession() {
      sessionStarts++;
      throw new Error("unexpected child session");
    },
    onContextChange: () =>
      usePromise ? Promise.reject(new Error("ASYNC_CONTEXT_FIXTURE")) : { then: () => thenCalls++ },
  });
  for (const kind of ["thenable", "promise"]) {
    usePromise = kind === "promise";
    const run = await controller.submit(kind, task(`Refused context notification: ${kind}`));
    await ended(controller, run);
    const settled = controller.view(run.run_id);
    assert.equal(settled.status, "failed");
    assert.equal(settled.outcome.reason, "context_change_failed");
  }
  assert.equal((await controller.shutdown()).closed, true);
  await tick();
  assert.equal(sessionStarts, 0);
  assert.equal(thenCalls, 0);
});

// Real extension, Owner state machine/lease and SDK event dispatch. Child IO is
// FakePort; the authority locator below is deliberately NOT a permission test.
// No provider, user configuration, terminal or managed policy is loaded.
for (const [fault, beerMugs] of [
  ["widget", undefined],
  ["panel", true],
  ["all", false],
  ["quit-close", undefined],
  ["open-probe", undefined],
  ["startup", undefined],
  ["startup-drain", undefined],
]) {
  const openProbeFails = fault === "open-probe";
  const failedStartup = fault.startsWith("startup");
  const startupDrainFails = fault === "startup-drain";
  const quitCloseFails = fault === "quit-close";
  const description = openProbeFails
    ? "a real Owner.open probe failure releases the acquired lease once across startup and quit"
    : failedStartup
      ? `late startup preserves its original error despite settings close${startupDrainFails ? " and drain" : ""} failure`
      : quitCloseFails
        ? "quit reports lease-close uncertainty and checkpoints usage without masking the SDK error"
        : `quit drains before later SDK teardown despite ${fault} UI faults (beerMugs: ${beerMugs ?? "missing"})`;
  test(description, async (t) => {
    const h = await fixture(t, { cleanupUncertainExpected: quitCloseFails }),
      log = [],
      errors = [],
      checkpoints = [],
      handlers = new Map(),
      shortcuts = new Map(),
      commands = new Map();
    const beerMugSelections = [];
    const selectTitles = [];
    const statusKeys = [];
    const root = h.directory,
      agentDir = join(root, "agent"),
      permissionRoot = join(root, "permission");
    const envKeys = [
      "PI_CODING_AGENT_DIR",
      "PI_ALEHOUSE_PERMISSION_ROOT",
      "PI_ALEHOUSE_POLICY_ROOT",
      "PI_ALEHOUSE_FLOCK",
    ];
    const previous = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
    t.after(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    process.env.PI_CODING_AGENT_DIR = agentDir;
    process.env.PI_ALEHOUSE_PERMISSION_ROOT = permissionRoot;
    process.env.PI_ALEHOUSE_POLICY_ROOT = join(root, "unused-policy");
    process.env.PI_ALEHOUSE_FLOCK = "/unused-fixture-flock"; // The already-held real fixture lease is injected below.
    await mkdir(join(agentDir, "agents"), { recursive: true });
    await writePresetConfig(join(agentDir, "alehouse-presets.json"));
    const preferencesPath = join(agentDir, "extensions/pi-alehouse/config.json");
    const preferencesBytes =
      JSON.stringify(
        { version: 2, ...(beerMugs === undefined ? {} : { ui: { beerMugs } }) },
        null,
        2,
      ) + "\n";
    await mkdir(join(agentDir, "extensions/pi-alehouse"), { recursive: true });
    await writeFile(preferencesPath, preferencesBytes);
    for (const name of ["editor"]) {
      await writeFile(
        join(agentDir, "agents", `${name}.md`),
        "---\ntools: [read]\n---\nFixture only.\n",
      );
    }
    await writeFile(
      join(agentDir, "agents", "researcher.md"),
      "---\ntools: [read, web_search, source_check, fetch_content, get_search_content]\n---\nFixture only.\n",
    );
    await mkdir(permissionRoot, { recursive: true });
    await writeFile(
      join(permissionRoot, "index.ts"),
      'throw new Error("Orchestration must reuse the explicitly injected permission interface");\n',
    );
    const permission = {
      getPermissionsService: () => ({}),
      subscribeManagedBlocks() {
        throw new Error("FakePort shutdown fixture must not observe an SDK child");
      },
    };
    t.mock.method(globalThis, "fetch", () => {
      assert.fail("shutdown fixture attempted network IO");
    });
    const probeError = new Error("OWNER_OPEN_PROBE_FAILED");
    const leaseSteps = [];
    if (!openProbeFails) t.mock.method(OwnerController, "open", async () => h.controller);
    t.mock.method(FileOwnerLease, "open", async ({ owner_id }) => {
      if (!openProbeFails) return h.owner;
      // Inject only at filesystem acquisition: real Owner.open owns this lease's
      // rollback. Keep it separate from the shared fixture's own cleanup handle.
      leaseSteps.push("acquire");
      return {
        owner_id,
        generation: h.owner.generation,
        assertHeld() {
          leaseSteps.push("probe");
          throw probeError;
        },
        close() {
          leaseSteps.push("release");
        },
      };
    });
    let closeAttempts = 0;
    if (quitCloseFails) {
      const close = h.owner.close.bind(h.owner);
      t.mock.method(h.owner, "close", () => {
        if (++closeAttempts === 1) throw new Error("LOCK_CLEANUP_UNCERTAIN");
        close(); // Only the fixture owns final release in this simulated fault.
      });
    }
    let drainFault = startupDrainFails;
    const shutdown = h.controller.shutdown.bind(h.controller);
    t.mock.method(h.controller, "shutdown", async (timeout) => {
      log.push("owner-shutdown");
      if (drainFault) {
        drainFault = false;
        throw new Error("OWNER_DRAIN_FAILED");
      }
      return shutdown(timeout);
    });
    // A host model-picker close callback can throw out of settings disposal.
    const cancelPicker = PreferencesControls.prototype.cancelModelSelection;
    t.mock.method(PreferencesControls.prototype, "cancelModelSelection", function () {
      log.push("settings-close");
      cancelPicker.call(this);
      if (failing && (failedStartup || fault === "all")) throw new Error("SETTINGS_CLOSE_FAILED");
    });
    const clear = ChildActivityRegistry.prototype.clear;
    t.mock.method(ChildActivityRegistry.prototype, "clear", function () {
      log.push("activities-clear");
      clear.call(this);
      if (failing && fault === "all") throw new Error("ACTIVITIES_CLEAR_FAILED");
    });
    const timers = new Set(),
      schedule = globalThis.setInterval,
      cancel = globalThis.clearInterval;
    t.mock.method(globalThis, "setInterval", (...args) => {
      const timer = schedule(...args);
      timers.add(timer);
      return timer;
    });
    t.mock.method(globalThis, "clearInterval", (timer) => {
      timers.delete(timer);
      cancel(timer);
    });
    // Rescue only after assertions: a regression must fail, not keep node:test
    // alive indefinitely with the very redraw timers it failed to clear.
    t.after(() => {
      for (const timer of timers) cancel(timer);
    });

    let failing = false,
      component,
      pane,
      registeredSettings,
      authorityPresent = true;
    const startupError = new Error("STARTUP_STATUS_FAILED");
    const assertSettingsRetired = () => {
      assert(registeredSettings, "settings were published during startup");
      assert.equal(settingsStoreForSession(h.owner_id), undefined, "settings were unregistered");
      assert.throws(() => registeredSettings.setScope("global"), /sealed after shutdown/);
    };
    const listeners = new Map();
    const bus = {
      on(channel, handler) {
        const set = listeners.get(channel) ?? new Set();
        set.add(handler);
        listeners.set(channel, set);
        return () => {
          set.delete(handler);
          log.push(`off:${channel}`);
          if (failing && fault === "all") throw new Error("UNSUBSCRIBE_FAILED");
        };
      },
      emit(channel, data) {
        for (const handler of listeners.get(channel) ?? []) handler(data);
      },
    };
    const tui = { terminal: { columns: 100, rows: 40 }, requestRender() {} };
    const theme = { fg: (_color, text) => text, bold: (text) => text };
    const ctx = {
      cwd: root,
      mode: "tui",
      hasUI: true,
      isProjectTrusted: () => false,
      sessionManager: {
        getSessionId: () => h.owner_id,
        getBranch: () => [],
        getSessionFile: () => undefined,
      },
      modelRegistry: { runtime: { getModel() {}, getPhysicalModel() {}, streamSimple() {} } },
      ui: {
        async select(title, items) {
          selectTitles.push(title);
          const action = items.find((item) => /^Beer mugs: (on|off)$/.test(item));
          beerMugSelections.push(action);
          return action;
        },
        setStatus(key, value) {
          statusKeys.push(key);
          if (value !== undefined) {
            if (failedStartup) {
              registeredSettings = settingsStoreForSession(h.owner_id);
              assert(registeredSettings);
              registeredSettings.stage("global", ["childSkills"], false);
              failing = true;
              throw startupError;
            }
            return;
          }
          log.push("status-clear");
          if (failing && fault === "all") throw new Error("STATUS_CLEAR_FAILED");
        },
        setWidget(_key, factory) {
          if (factory) {
            component = factory(tui, theme);
            return;
          }
          log.push("widget-clear");
          if (failing && fault !== "panel") throw new Error("WIDGET_CLEAR_FAILED");
          component = undefined;
        },
        custom(factory) {
          return new Promise((resolve) => {
            pane = factory(tui, theme, {}, () => {
              log.push("pane-close");
              resolve();
              if (failing && fault !== "widget") throw new Error("PANE_CLOSE_FAILED");
            });
          });
        },
        notify(message) {
          if (failing && fault === "all") throw new Error("NOTIFY_FAILED");
          if ((failedStartup || quitCloseFails) && failing) log.push(message);
          if (quitCloseFails && message.startsWith("Child usage not merged"))
            throw new Error("USAGE_NOTICE_FAILED");
        },
      },
    };
    let activeTools = [];
    orchestrationExtension(
      {
        events: bus,
        on: (event, handler) => {
          const list = handlers.get(event) ?? [];
          list.push(handler);
          handlers.set(event, list);
        },
        registerShortcut: (name, spec) => shortcuts.set(name, spec),
        registerCommand: (name, spec) => commands.set(name, spec),
        registerTool() {},
        getAllTools: () => [],
        getActiveTools: () => [...activeTools],
        setActiveTools: (names) => {
          activeTools = [...names];
        },
        appendEntry(type, data) {
          if (type === "alehouse:unreported-usage:v1") {
            assert.equal(authorityPresent, true);
            log.push("usage-checkpoint");
            checkpoints.push(data);
          }
        },
      },
      { permission, parentWebTools: () => [] },
    );
    t.after(async () => {
      failing = false;
      for (const stop of handlers.get("session_shutdown")) await stop({ reason: "quit" }, ctx);
    });
    const start = async () => {
      for (const handler of handlers.get("session_start"))
        await handler({ reason: "startup" }, ctx);
    };
    if (openProbeFails) {
      await assert.rejects(start, (error) => error === probeError);
      assert.deepEqual(leaseSteps, ["acquire", "probe", "release"]);
      for (const stop of handlers.get("session_shutdown")) await stop({ reason: "quit" }, ctx);
      assert.deepEqual(leaseSteps, ["acquire", "probe", "release"], "quit must not release again");
      return;
    }
    if (failedStartup) {
      await assert.rejects(start, (error) => error === startupError);
      assertSettingsRetired();
      for (const step of ["settings-close", "status-clear", "widget-clear", "activities-clear"]) {
        assert(log.includes(step), `startup rollback skipped ${step}`);
        assert(log.indexOf(step) < log.indexOf("owner-shutdown"));
      }
      assert([...listeners.values()].every((set) => set.size === 0));
      assert.equal(h.controller.stats().closed, !startupDrainFails);
      if (startupDrainFails) {
        assert(log.some((entry) => entry.includes("could not confirm Owner cleanup")));
        h.owner.assertHeld();
      } else {
        assert.throws(() => h.owner.assertHeld(), /OWNER_LOCK_CLOSED/);
      }
      assert.equal(await readFile(preferencesPath, "utf8"), preferencesBytes);
      failing = false;
      for (const stop of handlers.get("session_shutdown")) await stop({ reason: "quit" }, ctx);
      assert.equal(await readFile(preferencesPath, "utf8"), preferencesBytes);
      return;
    }
    await start();
    registeredSettings = settingsStoreForSession(h.owner_id);
    // Exactly the seven public alehouse commands exist, and the footer status
    // key carries the Alehouse name.
    assert.deepEqual(
      [...commands.keys()].filter((name) => name.startsWith("alehouse-")).toSorted(),
      [
        "alehouse-close",
        "alehouse-history",
        "alehouse-mode",
        "alehouse-preset",
        "alehouse-preset-edit",
        "alehouse-settings",
        "alehouse-status",
      ],
      "the real extension registers exactly the seven public alehouse commands",
    );
    assert(
      statusKeys.includes("alehouse-preset"),
      "the worker-preset footer uses the alehouse-preset status key",
    );
    assert.equal(
      await readFile(preferencesPath, "utf8"),
      preferencesBytes,
      "startup must not rewrite existing preferences",
    );
    // session_start assembled the model tools and bound their naming contract.
    const run = await h.controller.submit(
      "shutdown-ui",
      task("Hold until quit", { name: "otter" }),
    );
    await until(() => h.ports[0]?.streaming);
    const child = h.ports[0],
      dispose = child.dispose.bind(child);
    t.mock.method(child, "dispose", async () => {
      assert.equal(
        authorityPresent,
        true,
        "the original parent authority must still exist during child disposal",
      );
      log.push("child-dispose");
      return dispose();
    });
    for (const turn of handlers.get("turn_start")) turn({}, ctx);
    const lines = component.render(100);
    assert.match(lines.join("\n"), /Hold until quit/);
    // This regular/unknown-mode host has no disclosure control: defaults retain
    // status dots, while only an explicit saved true enables the mug branding.
    assert.match(lines[0], beerMugs === true ? /^🍺 Subagents(?: ·|$)/u : /^● Subagents(?: ·|$)/u);
    assert.doesNotMatch(lines[0], /🍻|▸|▾|\btotal\b/u);
    const toolsBeforeToggle = [...activeTools],
      portsBeforeToggle = h.ports.length;
    const settings = commands.get("alehouse-settings");
    assert(settings, "the real extension registers /alehouse-settings");
    for (const enabled of [beerMugs !== true, beerMugs === true]) {
      await settings.handler("", ctx);
      assert.match(
        selectTitles.at(-1) ?? "",
        /^Alehouse settings · /,
        "the standalone settings dialog carries the Alehouse title",
      );
      assert.equal(
        beerMugSelections.at(-1),
        `Beer mugs: ${enabled ? "off" : "on"}`,
        "settings label reflects the live state before toggling",
      );
      const toggled = component.render(100);
      assert.match(
        toggled[0],
        enabled ? /^🍺 Subagents(?: ·|$)/u : /^● Subagents(?: ·|$)/u,
        "settings selection updates the mounted widget immediately",
      );
      assert.match(toggled.join("\n"), /Hold until quit/);
      assert.equal(
        await readFile(preferencesPath, "utf8"),
        preferencesBytes,
        "session-only toggles must not write preferences",
      );
      assert.equal(h.ports.length, portsBeforeToggle);
      assert.equal(child.streaming, true);
      assert.equal(child.stopped, 0);
      assert.equal(child.disposed, 0);
      assert.equal(h.controller.view(run.run_id).status, "running");
      assert.deepEqual(
        activeTools,
        toolsBeforeToggle,
        "cosmetic settings must not change management tools",
      );
    }
    assert.equal(beerMugSelections.length, 2, "each command opens exactly one settings selection");
    if (fault === "all") registeredSettings.stage("global", ["childSkills"], false);
    const opening = shortcuts.get("alt+a").handler();
    assert(pane);
    assert.equal(timers.size, 2, "widget and pane redraw timers really started");
    t.after(() => {
      failing = false;
      pane?.dispose();
    });
    failing = true;
    const quitting = ExtensionRunner.prototype.emit.call(
      {
        createContext: () => ctx,
        extensions: [
          { path: "fixture:orchestration", handlers },
          {
            path: "fixture:later-authority",
            handlers: new Map([
              [
                "session_shutdown",
                [
                  () => {
                    log.push("authority-teardown");
                    authorityPresent = false;
                  },
                ],
              ],
            ]),
          },
        ],
        isSessionBeforeEvent: () => false,
        emitError: (error) => errors.push(error.error),
      },
      { type: "session_shutdown", reason: "quit" },
    );
    await until(() => child.stopped > 0 || !authorityPresent);
    assert.equal(child.stopped, 1, "UI failure must not skip the core stop request");
    assert.equal(authorityPresent, true, "SDK teardown still awaits actual child exit");
    assert.equal(timers.size, 0, "redraw timers stop even while core is draining");
    assertSettingsRetired();
    if (fault === "all") {
      assert.deepEqual(
        JSON.parse(await readFile(preferencesPath, "utf8")),
        { version: 2, childSkills: false, ui: { beerMugs } },
        "pending edits flush before child exit even when settings close fails",
      );
    }
    if (quitCloseFails)
      child.callbacks.runtime({
        activity: "generating",
        usage: { byModel: { "p/m": { cost: 0.5 } } },
      });
    child.finish("stopped", "aborted");
    await quitting;
    await opening;
    assert.equal(h.controller.view(run.run_id).status, "cancelled");
    assert.equal(h.controller.stats().closed, !quitCloseFails);
    assert.equal(child.disposed, 1);
    for (const step of [
      "settings-close",
      "status-clear",
      "off:permissions:ui_prompt",
      "off:permissions:decision",
      "pane-close",
      "widget-clear",
      "activities-clear",
    ]) {
      assert(log.includes(step), `cleanup was skipped: ${step}`);
      assert(
        log.indexOf(step) < log.indexOf("owner-shutdown"),
        `${step} must be attempted before drain`,
      );
    }
    assert(log.indexOf("child-dispose") < log.indexOf("authority-teardown"));
    assert.equal(authorityPresent, false);
    assert([...listeners.values()].every((set) => set.size === 0));
    if (quitCloseFails) {
      assert.deepEqual(
        errors,
        ["LOCK_CLEANUP_UNCERTAIN"],
        "Pi still sees the original drain error",
      );
      assert(log.some((entry) => entry.startsWith("Alehouse cleanup is incomplete")));
      assert(log.includes("Child usage reporting failed during Alehouse shutdown."));
      assert.equal(checkpoints.length, 1);
      assert.equal(checkpoints[0].closed, false);
      assert.equal(checkpoints[0].usage.total.cost, 0.5);
      assert(log.indexOf("usage-checkpoint") < log.indexOf("authority-teardown"));
      assert.equal(h.controller.stats().cleanup_uncertain, true);
      assert.equal((await h.controller.shutdown()).closed, false);
      assert.equal(closeAttempts, 1);
      h.owner.assertHeld();
    } else assert.deepEqual(errors, [], "best-effort UI failure does not escape SDK shutdown");
    if (fault !== "all")
      assert.equal(
        await readFile(preferencesPath, "utf8"),
        preferencesBytes,
        "shutdown after session-only toggles must not rewrite preferences",
      );
  });
}
