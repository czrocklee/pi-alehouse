import type { EventBus, ExtensionFactory } from "@earendil-works/pi-coding-agent";
import {
  STATS_SOURCE_ATTACH,
  type SourceStatsAttachment,
  type SourceStatsMessage,
  type SourceStatsSink,
} from "../../../src/shared/stats-protocol.mjs";

type RunKind = "success" | "error" | "aborted";

type UntrustedMessage = {
  role?: unknown;
  stopReason?: unknown;
  usage?: unknown;
};

/** SDK outcome categories are metrics; arbitrary strings are not diagnostics. */
const stopReasons = new Set([
  "pending",
  "stop",
  "length",
  "toolUse",
  "error",
  "aborted",
  "deferred",
]);

type UntrustedUsage = {
  output?: unknown;
  cost?: unknown;
};

type UntrustedCost = {
  total?: unknown;
};

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Construct a new metadata-only object; never give the parent an SDK message. */
function assistantMetadata(
  message: unknown,
  configured: { id: string; provider: string } | undefined,
): SourceStatsMessage | undefined {
  if (typeof message !== "object" || message === null) return undefined;
  const source = message as UntrustedMessage;
  if (source.role !== "assistant") return undefined;

  const result: SourceStatsMessage = { role: "assistant" };
  // Use the child host's configured identity, not provider-controlled labels
  // from the response. Some adapters retain even a failed stream's model text.
  const provider = stringValue(configured?.provider);
  const model = stringValue(configured?.id);
  const stopReason = stringValue(source.stopReason);
  if (provider !== undefined) result.provider = provider;
  if (model !== undefined) result.model = model;
  if (stopReason !== undefined && stopReasons.has(stopReason)) result.stopReason = stopReason;
  // Never read the provider's free-form diagnostic. Even a short single line
  // can contain request headers, a prompt excerpt or a result body.
  if (stopReason === "error") result.errorMessage = "Provider request failed";

  const usageSource = source.usage;
  if (typeof usageSource !== "object" || usageSource === null) return result;
  const usage = usageSource as UntrustedUsage;
  const output = numberValue(usage.output);
  const costSource = usage.cost;
  const total =
    typeof costSource === "object" && costSource !== null
      ? numberValue((costSource as UntrustedCost).total)
      : undefined;
  if (output !== undefined || total !== undefined) {
    result.usage = {
      ...(output !== undefined ? { output } : {}),
      ...(total !== undefined ? { cost: { total } } : {}),
    };
  }
  return result;
}

/**
 * Optional, metadata-only bridge from one child SDK session to the owning
 * parent's Stats extension. It owns neither the child session nor Run state.
 */
export class SourceStatsObserver {
  private attached = false;
  private disposed = false;
  private sink: SourceStatsSink | undefined;
  private readonly tools: ReadonlySet<string>;
  // Provider call IDs are untrusted correlation keys, not public labels.
  private readonly calls = new Map<string, string | null>();
  private overflow = false;
  private ordinal = 0;

  constructor(
    private readonly parentBus: EventBus,
    private readonly parentId: string,
    private readonly sourceId: string,
    admittedTools: readonly string[],
  ) {
    this.tools = new Set(admittedTools);
  }

  private clearCalls(): void {
    this.calls.clear();
    this.overflow = false;
    this.ordinal = 0;
  }

  private observe(operation: (sink: SourceStatsSink) => void): void {
    if (this.disposed) return;
    try {
      const sink = this.sink;
      if (sink) operation(sink);
    } catch {
      // Stats is observational only, including across independently bundled code.
    }
  }

  private register(subscription: () => unknown): void {
    try {
      subscription();
    } catch {
      // A missing or hostile optional event channel cannot block child startup.
    }
  }

  readonly extension: ExtensionFactory = (pi) => {
    this.register(() => pi.on("agent_start", () => this.observe((sink) => sink.startActivity())));
    this.register(() =>
      pi.on("agent_settled", () => {
        this.clearCalls();
        this.observe((sink) => sink.settleActivity());
      }),
    );
    // turn_start is the SDK attempt boundary. before_provider_request also sees
    // cache warming, which is deliberately outside a Run.
    this.register(() =>
      pi.on("turn_start", (_event, ctx) =>
        this.observe((sink) => {
          const model = ctx.model;
          const id = stringValue(model?.id);
          if (id === undefined) return;
          const provider = stringValue(model?.provider);
          sink.requestStart(id, provider);
        }),
      ),
    );
    this.register(() =>
      pi.on("message_update", (event) =>
        this.observe((sink) => {
          const update = event.assistantMessageEvent;
          if (
            update.type !== "text_delta" &&
            update.type !== "thinking_delta" &&
            update.type !== "toolcall_delta"
          )
            return;
          if (typeof update.delta === "string" && update.delta.length > 0) sink.delta(update.type);
        }),
      ),
    );
    this.register(() =>
      pi.on("message_end", (event, ctx) =>
        this.observe((sink) => {
          const message = assistantMetadata(event.message, ctx.model);
          if (message) sink.messageEnd(message);
        }),
      ),
    );
    this.register(() =>
      pi.on("tool_execution_start", (event) =>
        this.observe((sink) => {
          const id = stringValue(event.toolCallId);
          const name = stringValue(event.toolName);
          const token = `call:${++this.ordinal}`;
          // Unknown or ambiguous calls still count as starts. Never match an
          // end speculatively; the sink settles unmatched starts as untimed.
          if (id && id.length <= 1024) {
            if (this.calls.has(id)) this.calls.set(id, null);
            else if (!this.overflow && this.calls.size < 128) this.calls.set(id, token);
            else this.overflow = true; // A dropped ID might recur before settlement.
          }
          sink.toolStart(token, name !== undefined && this.tools.has(name) ? name : "(unknown)");
        }),
      ),
    );
    // An unexecuted Pi tool has no timing sample; never average it as a timed zero.
    this.register(() =>
      pi.on("tool_execution_end", (event) =>
        this.observe((sink) => {
          const id = stringValue(event.toolCallId);
          if (!id || id.length > 1024) return;
          const token = this.calls.get(id);
          if (!token || typeof event.isError !== "boolean") return;
          this.calls.delete(id);
          sink.toolEnd(token, event.isError, numberValue(event.durationMs));
        }),
      ),
    );
    this.register(() => pi.on("session_shutdown", () => this.dispose()));
  };

  beginRun(): void {
    if (this.disposed) return;
    this.clearCalls();
    if (!this.attached) {
      this.attached = true;
      const attachment: SourceStatsAttachment = {
        sessionId: this.parentId,
        sourceId: this.sourceId,
      };
      try {
        this.parentBus.emit(STATS_SOURCE_ATTACH, attachment);
      } catch {
        // Stats may not be loaded, and its bus must never become Run authority.
      }
      try {
        const sink = attachment.sink;
        // The synchronous handoff may itself retire the child. Do not leave an
        // attached source behind after dispose() already completed.
        if (this.disposed) sink?.dispose();
        else this.sink = sink;
      } catch {
        // A hostile attachment getter is equivalent to no Stats extension.
      }
    }
    this.observe((sink) => sink.beginRun());
  }

  endRun(kind: RunKind): void {
    this.clearCalls();
    this.observe((sink) => sink.endRun(kind));
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearCalls();
    const sink = this.sink;
    this.sink = undefined;
    try {
      sink?.dispose();
    } catch {
      // Cleanup cannot replace child session teardown.
    }
  }
}
