import {
  OwnerController,
  OrchestrationError,
  boundedOutput,
  type AgentSessionPort,
  type AgentSpec,
  type ContextChange,
  type HistoryPort,
  type OwnerLease,
  type OwnerControllerOptions,
  type OwnerReader,
  type ResultPage,
  type RunSummary,
  type SendOptions,
  type SubmitRequest,
} from "@pi-alehouse/hearth/core";
import * as hearth from "@pi-alehouse/hearth/core";

function check(value: unknown, message: string): asserts value {
  if (!value) throw new Error(message);
}

// A structural view can hide an option without removing it at runtime.
function signalOnlyOptions(): { signal: AbortSignal } {
  const options = { signal: new AbortController().signal, deferIfUpdates: true };
  return options;
}

// Compile-only coverage of the installed generic API; never opens an Owner.
async function descriptorTyping(
  options: OwnerControllerOptions,
  request: SubmitRequest,
  journalSpec: Parameters<HistoryPort["begin"]>[1],
) {
  const described = await OwnerController.open({
    ...options,
    describeSpec: (spec) => ({ label: spec.provider }),
  });
  const submitted = await described.submit("typed-request", request);
  const fromSubmit: string = submitted.spec.label;
  const ordinary: hearth.Delivery = (await described.send("ordinary", submitted.agent_id, "Go"))
    .delivery;
  const explicitUndefined: hearth.Delivery = (
    await described.send("explicit-undefined", submitted.agent_id, "Go", undefined)
  ).delivery;
  const guardedOptions: SendOptions = { deferIfUpdates: true };
  const guarded = await described.send("guarded", submitted.agent_id, "Go", guardedOptions);
  if (guarded.delivery === "updates_pending") {
    const refused: "updates_pending" = guarded.delivery;
    void refused;
  }
  // @ts-expect-error A guarded caller must handle the unsent outcome first.
  const cannotAssumeDelivery: hearth.Delivery = guarded.delivery;
  const signalOnly = await described.send(
    "signal-only",
    submitted.agent_id,
    "Go",
    signalOnlyOptions(),
  );
  const signalOnlyDisposition: hearth.Delivery | "updates_pending" = signalOnly.delivery;
  // @ts-expect-error A signal-only view can hide the deferral flag.
  const cannotAssumeSignalDelivery: hearth.Delivery = signalOnly.delivery;
  const emptyOptions = await described.send("empty-options", submitted.agent_id, "Go", {});
  // @ts-expect-error Providing any options object widens the return type.
  const cannotAssumeObjectDelivery: hearth.Delivery = emptyOptions.delivery;
  void [
    ordinary,
    explicitUndefined,
    cannotAssumeDelivery,
    signalOnlyDisposition,
    cannotAssumeSignalDelivery,
    cannotAssumeObjectDelivery,
  ];
  const reader: OwnerReader<{ label: string }> = described.reader;
  const fromView: string = reader.view(submitted.run_id).spec.label;
  const fromList: string = reader.listAgents()[0]!.spec.label;
  const fromResult: string = reader.getResult(submitted.run_id).snapshot.spec.label;
  const updates: readonly { message: string; source?: "host" }[] = reader.pendingUpdates(
    submitted.run_id,
  );
  const pending = reader.pendingQuestion(submitted.agent_id);
  if (pending) {
    const question: string = pending.text;
    await described.answer(
      "reply",
      submitted.agent_id,
      pending.question_id,
      `Reply to: ${question}`,
    );
  }
  // @ts-expect-error The reader cannot submit or otherwise effect commands.
  void reader.submit;
  // @ts-expect-error The reader cannot publish model results.
  void reader.publishModelResult;
  // @ts-expect-error Neither can the controller.
  void described.publishModelResult;
  // @ts-expect-error Model publication belongs to Hearth's parent tools, not the core API.
  void described.bindModelCommunication;
  // @ts-expect-error Waiting registers listeners/timers and is Owner-only.
  void reader.waitForRuns;
  const journalProvider: string = journalSpec.provider;
  // @ts-expect-error The writer receives a spec snapshot, never raw context.
  void journalSpec.context_snapshot;

  const forged: SubmitRequest = {
    resume: submitted.agent_id,
    prompt: "Not an answer command",
    // @ts-expect-error Continuations require the explicit answer command and its token.
    answer_to_run_id: submitted.run_id,
  };

  const plain = await OwnerController.open(options);
  // @ts-expect-error Plain specs have no host descriptor field.
  plain.reader.view("run").spec.label;

  const explicit: OwnerControllerOptions<{ label: string }> = {
    ...options,
    describeSpec: (spec) => ({ label: spec.provider }),
  };
  const explicitlyDescribed = await OwnerController.open(explicit);
  const explicitLabel: string = explicitlyDescribed.reader.view("run").spec.label;

  // @ts-expect-error Descriptors must be synchronous.
  await OwnerController.open({ ...options, describeSpec: async () => ({ label: "fixture" }) });
  const asyncDescriptor = async () => ({ label: "fixture" });
  // @ts-expect-error A variable holding an async descriptor is also rejected.
  await OwnerController.open({ ...options, describeSpec: asyncDescriptor });
  void [
    fromSubmit,
    fromView,
    fromList,
    fromResult,
    updates,
    forged,
    journalProvider,
    explicitLabel,
  ];
}
void descriptorTyping;
for (const name of [
  "packIndependentCommunication",
  "isModelAgentName",
  "discardNativePromise",
  "OutputBuffer",
  "describeResult",
  "isId",
  "addToLedger",
  "normalizeLedger",
  "normalizeUsage",
  "USAGE_COMPONENTS",
  "DEFAULT_OWNER_LIMITS",
])
  check(!(name in hearth), `the installed core keeps ${name} internal`);

const effects: string[] = [];
let held = true;
const lease: OwnerLease = {
  owner_id: "local-owner",
  generation: "local-generation",
  assertHeld() {
    check(held, "lease has already been closed");
  },
  close() {
    check(held, "lease double close");
    held = false;
    effects.push("close");
  },
};
const context = "Synthetic executor context";
const spec: AgentSpec & { hostOnlyLabel: string } = {
  context_snapshot: context,
  hostOnlyLabel: "Not a journal or public spec field",
  provider: "local",
  cwd: "/synthetic-workspace",
};
const answer = "Local fixture result";
const notice = "Local fixture update";
const history: HistoryPort = {
  begin(identity, journalSpec) {
    check(!Object.hasOwn(identity, "task"), "execution ordinal is not a journal identity field");
    check(!Object.hasOwn(journalSpec, "context_snapshot"), "no raw context in history");
    check(!Object.hasOwn(journalSpec, "hostOnlyLabel"), "no host-only fields in history");
    check(journalSpec.cwd === spec.cwd, "history received the admitted cwd");
    Reflect.set(journalSpec, "cwd", "/writer-private-copy");
    effects.push("begin");
    return { ...identity, session_id: "fixture-session", start_entry_id: "start" };
  },
  finish(ref, outcome, output) {
    check(outcome.status === "completed" && output.text === answer, "history saw final result");
    effects.push("finish");
    return { ...ref, end_entry_id: "end" };
  },
};
const session: AgentSessionPort = {
  session_id: "fixture-session",
  history,
  canInput: () => false,
  async run(prompt, callbacks, identity) {
    effects.push("run");
    check(
      reader.stats().providers.find((row) => row.provider === "local")?.limit === 1,
      "provider override in installed Hearth",
    );
    check(
      prompt.startsWith(`${context}\n\n`) &&
        prompt.includes("Echo a fixture") &&
        identity.generation === lease.generation &&
        identity.task === 1,
      "run input",
    );
    callbacks.inputEntered();
    callbacks.turnStart();
    callbacks.update(notice);
    callbacks.outputDelta({ type: "reset", revision: 1 });
    callbacks.outputDelta({ type: "append", revision: 1, text: answer });
    callbacks.turnEnd();
    return { kind: "success", output: { ...boundedOutput(answer, 256), revision: 1 } };
  },
  async steer() {
    return false;
  },
  async stop() {
    throw new Error("no active execution to stop");
  },
  clearInputs: () => [],
  async dispose() {
    check(held, "session cleanup precedes lease closure");
    effects.push("dispose");
    return { shutdownExited: true, errors: [] };
  },
};
class HostOptions implements OwnerControllerOptions<{ executor: string }> {
  readonly owner = lease;
  readonly clock = { mono: () => performance.now() };
  #session = session;
  #announced = false;
  get concurrency_by_provider() {
    return { local: 1 };
  }
  admission() {
    return { enabled: this.#session === session, revision: 1 };
  }
  describeSpec() {
    return { executor: this.#session.session_id };
  }
  onContextChange(event: ContextChange): undefined {
    if (event.kind === "submit") this.#announced = true;
  }
  async createSession(agent: Parameters<OwnerControllerOptions["createSession"]>[0]) {
    check(
      this.#announced && agent.spec.provider === spec.provider && agent.spec.cwd === spec.cwd,
      "factory follows the context callback",
    );
    effects.push("create");
    return this.#session;
  }
}
const host = new HostOptions();
const owner = await OwnerController.open(host);
host.createSession = async () => {
  throw new Error("cannot replace the captured class factory");
};
const request: SubmitRequest = {
  prompt: "Echo a fixture",
  description: "External Hearth consumer",
  spec,
};
// A generic host can run unnamed Agents without binding the model protocol.
const reader = owner.reader;
check(!("publishModelResult" in owner), "publisher method absent from the controller chain");
check(reader === owner.reader && Object.isFrozen(reader), "stable frozen reader capability");
const uncheckedReader = reader as unknown as Record<string, unknown>;
for (const name of [
  "submit",
  "submitPrepared",
  "answer",
  "waitForRuns",
  "publishModelResult",
  "drainUsage",
]) {
  check(!(name in uncheckedReader), `effect absent even after a cast: ${name}`);
}
check(reader.identity.owner_id === lease.owner_id, "reader Owner identity");
check(reader.identity.generation === lease.generation, "reader Owner generation");
let runId: string;
try {
  const run = await owner.submit("first-request", request);
  check(run.name === "", "generic execution keeps the Agent unnamed");
  runId = run.run_id;
  const wait = () => owner.waitForRuns([runId], { mode: "all", timeout_ms: 1000 });
  check((await wait()) === "ready", "run settled");
  const revision = reader.presentationRevision;
  const { view: readView, getResult } = reader;
  const view = readView(runId);
  check(view.phase === "settled" && view.status === "completed", "completed lifecycle");
  check(!Object.hasOwn(view.spec, "hostOnlyLabel"), "no host-only fields in view");
  check(view.spec.cwd === spec.cwd, "writer cannot change the projected cwd");
  check(view.spec.executor === session.session_id, "prototype descriptor applied");
  check(view.history_ref?.end_entry_id === "end" && view.resident, "history and residency");
  check(reader.listAgents()[0]?.run_id === runId && reader.stats().runs === 1, "reader snapshots");
  check(owner.listAgents()[0]?.run_id === runId, "Owner also lists Agents");
  const runs: RunSummary[] = reader.listRuns();
  const summary = runs[0];
  check(
    runs.length === 1 &&
      summary?.run_id === runId &&
      summary.generation === lease.generation &&
      summary.task === 1 &&
      summary.status === "completed" &&
      summary.cost === undefined &&
      !summary.question &&
      !summary.answerable,
    "installed reader lists the completed Run",
  );
  // @ts-expect-error Summary rows never expose an answer token.
  void summary.question_id;

  const first: ResultPage = getResult(runId, { limit: 6 });
  check(first.next_cursor && !first.complete, "first result page");
  const rest = getResult(runId, { cursor: first.next_cursor });
  check(rest.complete && first.text + rest.text === answer, "remaining result page");
  check(getResult(runId).text === answer && (await wait()) === "ready", "repeatable reads");
  const updates = reader.pendingUpdates(runId);
  check(updates.length === 1 && updates[0]?.message === notice, "reader sees original update");
  check(!Object.hasOwn(updates[0], "source"), "ordinary update has no host source");
  check(owner.pendingUpdates(runId)[0]?.message === notice, "Owner also reads pending updates");
  check(reader.view(runId).pending_updates === 1, "passive reads did not consume the update");
  check(reader.presentationRevision === revision, "passive reads did not change presentation");
} finally {
  const report = await owner.shutdown();
  check(report.closed && !report.cleanup_uncertain && !held, "owner closed cleanly");
}
check(
  effects.join(",") === "create,begin,run,finish,dispose,close",
  `unexpected port lifecycle: ${effects.join(",")}`,
);
check((await owner.shutdown()).closed, "closing twice is safe");
check(reader === owner.reader, "reader identity survives Owner closure");
check(reader.getResult(runId).text === answer, "retained result remains readable after close");
await owner.submit("after-close", request).then(
  () => {
    throw new Error("closed Owner accepted a new Run");
  },
  (error: unknown) =>
    check(error instanceof OrchestrationError && error.code === "OWNER_CLOSED", "closed error"),
);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function checkDrainOwnership() {
  const entered = deferred();
  const stopCompleted = deferred();
  const exit = deferred();
  const lifecycle: string[] = [];
  let leaseHeld = true;
  const partial = "Synthetic output before execution rejection";
  const rejection = "Synthetic execution rejection";
  const drainPort: AgentSessionPort = {
    session_id: "drain-session",
    canInput: () => false,
    async run(_prompt, callbacks) {
      callbacks.inputEntered();
      callbacks.output(boundedOutput(partial, 256));
      entered.resolve();
      await stopCompleted.promise;
      callbacks.drain?.("sdk_idle");
      await exit.promise;
      lifecycle.push("reject");
      throw new Error(rejection);
    },
    async steer() {
      return false;
    },
    stop() {
      lifecycle.push("stop");
      stopCompleted.resolve();
      return stopCompleted.promise;
    },
    clearInputs: () => [],
    async dispose() {
      check(leaseHeld, "draining session cleanup precedes lease closure");
      lifecycle.push("dispose");
      return { shutdownExited: true, errors: [] };
    },
  };
  const drainOwner = await OwnerController.open({
    owner: {
      owner_id: "drain-owner",
      generation: "drain-generation",
      assertHeld() {
        check(leaseHeld, "drain lease is held");
      },
      close() {
        check(leaseHeld, "drain lease double close");
        leaseHeld = false;
        lifecycle.push("close");
      },
    },
    concurrency: 1,
    createSession: async () => drainPort,
  });
  try {
    const { run_id } = await drainOwner.submit("drain-request", {
      name: "drain",
      prompt: "Wait for synthetic execution exit",
      description: "External Hearth drain fixture",
      spec,
    });
    await entered.promise;
    // This bounded shutdown triggers stop but must not close while run() is pending.
    const pending = await drainOwner.shutdown(0);
    const view = drainOwner.view(run_id);
    check(view.status === "stopping" && !view.execution_exited, "stop did not prove exit");
    check(view.drain?.waiting_for === "sdk_idle", "drain is reported without exit");
    check(!pending.closed && leaseHeld && lifecycle.join(",") === "stop", "no early cleanup");
    const slot = pending.providers.find((row) => row.provider === spec.provider);
    check(slot?.active === 1 && slot.limit === 1 && pending.resident === 1, "capacity held");

    exit.resolve();
    const wait = await drainOwner.waitForRuns([run_id], { mode: "all", timeout_ms: 1000 });
    check(wait === "ready" && drainOwner.stats().active === 0, "rejection released execution");
    const result = drainOwner.getResult(run_id);
    const settled = result.snapshot;
    check(settled.phase === "settled" && settled.execution_exited && !settled.drain, "actual exit");
    check(
      settled.outcome?.status === "stopped" && settled.outcome.error?.includes(rejection),
      "stop and rejection are retained",
    );
    check(result.complete && result.text === partial, "output retained after rejection");
  } finally {
    exit.resolve();
    const closed = await drainOwner.shutdown();
    check(closed.closed && !closed.cleanup_uncertain && !leaseHeld, "drain owner closed cleanly");
  }
  check(lifecycle.join(",") === "stop,reject,dispose,close", "exit precedes disposal and closure");
}

await checkDrainOwnership();
