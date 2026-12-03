// A test host's disposal of an idle SDK child: one attempt per session, then
// the parent-bus notice a Pi child opener publishes. Not production cleanup.
const disposals = new WeakMap();

export function disposeChildSession(session, parentBus) {
  const existing = disposals.get(session);
  if (existing) return existing;
  if (!session.isIdle) return Promise.reject(new Error("EXECUTION_NOT_EXITED"));
  const disposing = Promise.resolve().then(async () => {
    const errors = [];
    const unsubscribe = session.extensionRunner.onError((error) => errors.push(error.error));
    try {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    } catch (error) {
      errors.push(String(error));
    } finally {
      try {
        session.dispose();
      } finally {
        unsubscribe();
      }
    }
    const cleanup = {
      shutdownExited: session.isIdle,
      disposed: true,
      resumable: false,
      errors,
    };
    const notice = { sessionId: session.sessionId, cleanup };
    for (const name of ["pi-alehouse:hearth:child-disposed:v1", "subagents:child:disposed"])
      parentBus.emit(name, notice);
    return cleanup;
  });
  disposals.set(session, disposing);
  return disposing;
}
