// Test-only FIFO inline prompt serializer and 10-minute stall watchdog for
// Steward panel yield, draft preservation, and SDK dialog stack tests.
const STALL_TIMEOUT_MS = 10 * 60 * 1000;

function stallError() {
  const error = new Error(
    `Inline prompt did not settle within ${STALL_TIMEOUT_MS}ms; the prompt queue abandoned it.`,
  );
  error.name = "PromptQueueStallError";
  return error;
}

class PromptQueue {
  tail = Promise.resolve();

  enqueue(operation, cancel) {
    let release = () => {};
    const slot = new Promise((resolve) => {
      release = () => resolve();
    });
    const previous = this.tail;
    this.tail = slot;

    const run = () =>
      new Promise((resolve, reject) => {
        let settled = false;
        const settle = (finish) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try {
            finish();
          } finally {
            release();
          }
        };
        const fail = (error) =>
          settle(() => {
            try {
              cancel?.();
            } catch (cleanup) {
              error = new AggregateError(
                [error, cleanup],
                `${String(error)}; prompt cleanup: ${String(cleanup)}`,
                { cause: error },
              );
            }
            reject(error);
          });
        const timer = setTimeout(() => fail(stallError()), STALL_TIMEOUT_MS);
        timer.unref?.();
        try {
          operation().then((value) => settle(() => resolve(value)), fail);
        } catch (error) {
          fail(error);
        }
      });

    return previous.then(run, run);
  }
}

const QUEUE_KEY = Symbol.for("nixos-config.pi.ui-prompt-queue.v1");
const WRAPPED_KEY = Symbol.for("nixos-config.pi.ui-prompt-queue.wrapped.v1");

function sharedQueue() {
  const existing = globalThis[QUEUE_KEY];
  if (existing) return existing;
  const queue = new PromptQueue();
  globalThis[QUEUE_KEY] = queue;
  return queue;
}

const isWrapped = (value) => typeof value === "function" && value[WRAPPED_KEY] === true;

function markWrapped(wrapper) {
  Object.defineProperty(wrapper, WRAPPED_KEY, { value: true });
  return wrapper;
}

const queued = (call, queue) => markWrapped((...args) => queue.enqueue(() => call(...args)));

function queuedDialog(call, queue) {
  return markWrapped((...args) => {
    const controller = new AbortController();
    let detach = () => {};
    return queue.enqueue(
      () => {
        const options = args[2];
        const signal = options?.signal;
        const onAbort = () => controller.abort(signal?.reason);
        if (signal?.aborted) onAbort();
        else if (signal) {
          signal.addEventListener("abort", onAbort, { once: true });
          detach = () => signal.removeEventListener("abort", onAbort);
        }
        args[2] = { ...options, signal: controller.signal };
        return call(...args).finally(() => detach());
      },
      () => {
        detach();
        controller.abort();
      },
    );
  });
}

function installPromptQueue(ui) {
  const queue = sharedQueue();
  if (!isWrapped(ui.select)) ui.select = queuedDialog(ui.select.bind(ui), queue);
  if (!isWrapped(ui.confirm)) ui.confirm = queuedDialog(ui.confirm.bind(ui), queue);
  if (!isWrapped(ui.input)) ui.input = queuedDialog(ui.input.bind(ui), queue);
  if (!isWrapped(ui.editor)) ui.editor = queued(ui.editor.bind(ui), queue);
  if (!isWrapped(ui.custom)) {
    const custom = ui.custom.bind(ui);
    const queuedCustom = (factory, options) => {
      if (options?.overlay) return custom(factory, options);
      let cancel;
      const guardedFactory = (tui, theme, keybindings, done) => {
        let closed = false;
        const finish = (value) => {
          if (closed) return;
          closed = true;
          done(value);
        };
        cancel = () => finish(undefined);
        return factory(tui, theme, keybindings, finish);
      };
      return queue.enqueue(
        () => custom(guardedFactory, options),
        () => cancel?.(),
      );
    };
    ui.custom = markWrapped(queuedCustom);
  }
}

export default function promptQueue(pi) {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui" || !ctx.hasUI) return;
    installPromptQueue(ctx.ui);
  });
}
