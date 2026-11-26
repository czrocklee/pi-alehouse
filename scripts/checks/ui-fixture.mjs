// UI session checker theme. The entry initializes Pi/jiti/parser once and calls this in-process.
export function createUiFixture(createEventBus, ExtensionRunner) {
  function fixture(mode = "tui", sdkDispatch = false) {
    const handlers = new Map(),
      errors = [];
    const listeners = new Map();
    const titles = [];
    const widgets = new Map();
    const terminal = { setTitle: (title) => titles.push(title) };
    const originalSetTitle = terminal.setTitle;
    let name;
    let sessionNameReads = 0;
    let activeRun = false,
      compacting = false;
    const ctx = {
      mode,
      isIdle: () => !activeRun && !compacting,
      cwd: "/fixture/project",
      ui: {
        setTitle: (title) => terminal.setTitle(title),
        setWidget(key, factory) {
          widgets.get(key)?.dispose?.();
          widgets.delete(key);
          if (factory) widgets.set(key, factory({ terminal }));
        },
      },
    };
    const pi = {
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
        return () => {
          const index = list.indexOf(handler);
          if (index >= 0) list.splice(index, 1);
        };
      },
      getSessionName: () => {
        sessionNameReads++;
        return name;
      },
      events: {
        on(event, handler) {
          const list = listeners.get(event) ?? new Set();
          list.add(handler);
          listeners.set(event, list);
          return () => list.delete(handler);
        },
        emit(event, value) {
          for (const handler of listeners.get(event) ?? []) handler(value);
        },
      },
    };
    if (sdkDispatch) pi.events = createEventBus();
    return {
      pi,
      ctx,
      titles,
      listeners,
      terminal,
      originalSetTitle,
      widgets,
      errors,
      sessionNameReads: () => sessionNameReads,
      rename: (value) => {
        name = value;
      },
      async emit(event, value = {}) {
        // Bind a live host-state query even when using SDK event dispatch;
        // ExtensionRunner without AgentSession bindings defaults to idle.
        if (event === "session_start" || event === "session_shutdown")
          activeRun = compacting = false;
        if (event === "agent_start") activeRun = true;
        if (event === "agent_settled") activeRun = false;
        if (event === "session_before_compact") compacting = true;
        if (event === "session_compact" || event === "session_compact_failed") compacting = false;
        if (sdkDispatch) {
          const runner = {
            extensions: [{ path: "ui-fixture", handlers }],
            createContext: () => ctx,
            isSessionBeforeEvent: ExtensionRunner.prototype.isSessionBeforeEvent,
            emitError: (error) => errors.push(error),
          };
          if (event === "input")
            return ExtensionRunner.prototype.emitInput.call(
              runner,
              value.text,
              value.images,
              value.source,
              value.streamingBehavior,
            );
          return ExtensionRunner.prototype.emit.call(runner, { ...value, type: event });
        }
        for (const handler of [...(handlers.get(event) ?? [])]) await handler(value, ctx);
      },
    };
  }
  return fixture;
}
