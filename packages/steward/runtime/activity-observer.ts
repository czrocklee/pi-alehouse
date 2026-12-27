import type { EventBus, ExtensionFactory, ToolRenderers } from "@earendil-works/pi-coding-agent";
import type { InputOrigin } from "../../hearth/core/index.ts";
import { identifyingToolArgs } from "../presentation/tool-identity.ts";
import { observeDisplay } from "../presentation/observe-display.ts";
import { singleLineText } from "../presentation/plain-text.ts";
import type { ActiveTool, GenerationPreview } from "./activity-types.ts";
import { boundedPreview, LinePreview } from "./line-preview.ts";
import { RunBadges } from "./run-badges.ts";

export interface SessionEntries {
  getEntries(): unknown[];
  getSessionId?(): string;
  getLeafId?(): string | null;
  getEntryCount?(): number;
}
/** Opaque history identity, not a model projection or execution capability. */
export interface ActivityHistoryState {
  /** Stable across history revisions for the same session binding. */
  readonly sessionKey: symbol;
  readonly session_id: string;
  readonly leaf: string | null;
  readonly count: number;
}
export interface ChildActivitySnapshot extends GenerationPreview {
  active_tools: readonly ActiveTool[];
  tool_uses: number;
  badges?: readonly string[];
}
/** A live per-session renderer resolver; the bound session is never handed on. */
export type ToolRendererLookup = (name: string) => ToolRenderers | undefined;

export interface ChildActivityObservation {
  /** Agent-local ordinal of the Run that produced the live activity. */
  readonly task?: number;
  /** Pure invalidation hints; optional for structural observation sources. */
  readonly presentationRevision?: number;
  /** Rebuild callback-bearing cards on renderer binding changes, not stream updates. */
  readonly toolRenderersRevision?: unknown;
  historyState?(): ActivityHistoryState | undefined;
  snapshot(): ChildActivitySnapshot;
  entries(): unknown[] | undefined;
  inFlight(): unknown;
  /** Exact live message identity, never inferred from its body or position. */
  inputOrigin?(message: unknown): InputOrigin | undefined;
  /** Live renderer projection for one tool name, or undefined for the UI's
   * own raw fallback (unknown tool, missing API, closed session). */
  toolRenderers?(name: string): ToolRenderers | undefined;
}
export interface ActivityObservationSource {
  get(agent_id: string): ChildActivityObservation | undefined;
}

/** Names are public identifying metadata, not an unbounded raw provider field. */
const observedToolName = (name: string): string => boundedPreview(singleLineText(name), 256);

/** Per-child activity observer. It does not own the SDK session. */
export class ChildActivity implements ChildActivityObservation {
  // Pi can execute several calls with the same provider ID in parallel.
  private readonly running = new Map<string, ActiveTool[]>();
  private streaming: unknown;
  private readonly prose = new LinePreview();
  private readonly thought = new LinePreview();
  private channel: GenerationPreview["channel"];
  private preparingTool?: string;
  private uses = 0;
  private currentTask?: number;
  get task(): number | undefined {
    return this.currentTask;
  }
  private sessions?: SessionEntries;
  private badgeBus?: EventBus;
  private badges?: RunBadges;
  private revision = 0;
  private historySessionKey = Symbol();
  private history?: ActivityHistoryState;
  /** Presentation-only sidecar: retained history keeps its original labels
   * after disposal, without serializing metadata or retaining message objects. */
  private readonly inputOrigins = new WeakMap<object, InputOrigin>();
  private rendererLookup?: ToolRendererLookup;
  private rendererToken = Object.freeze({});
  constructor(private readonly cwd: string) {}

  private clearPreviews(): void {
    this.prose.clear();
    this.thought.clear();
    this.channel = undefined;
    this.preparingTool = undefined;
  }
  private clearGeneration(): void {
    this.clearPreviews();
    this.streaming = undefined;
    this.revision++;
  }

  readonly extension: ExtensionFactory = (pi) => {
    pi.on("session_start", (_event, ctx) => {
      const manager = ctx.sessionManager;
      if (this.sessions !== manager) this.historySessionKey = Symbol();
      this.sessions = manager;
      this.history = undefined;
      // Even a reload of the same history can replace the bus and renderer registry.
      this.retire();
      observeDisplay(() => {
        this.badgeBus = pi.events;
      });
      this.revision++;
    });
    const clearGeneration = () => this.clearGeneration();
    const settle = () => {
      this.clearGeneration();
      this.running.clear();
    };
    pi.on("turn_start", clearGeneration);
    pi.on("agent_start", clearGeneration);
    pi.on("agent_end", clearGeneration);
    pi.on("session_before_compact", clearGeneration);
    pi.on("agent_settled", settle);
    pi.on("session_shutdown", () => {
      settle();
      // Pi can signal shutdown before Hearth confirms disposal and calls unbind.
      // Retire callbacks now, but keep history for a lingering failed Run.
      this.retire();
    });
    pi.on("tool_execution_start", (event) => {
      this.revision++;
      const detail = identifyingToolArgs(event.toolName, event.args, this.cwd);
      this.preparingTool = undefined;
      const call = {
        name: observedToolName(event.toolName),
        detail: detail ? boundedPreview(detail, 4096) : undefined,
      };
      const group = this.running.get(event.toolCallId);
      if (group) group.push(call);
      else this.running.set(event.toolCallId, [call]);
    });
    pi.on("tool_execution_end", ({ toolCallId, toolName }) => {
      const group = this.running.get(toolCallId);
      if (!group) return;
      if (group.length === 1) this.running.delete(toolCallId);
      else {
        const name = observedToolName(toolName);
        const index = group.findIndex((call) => call.name === name);
        if (index < 0) return;
        group.splice(index, 1);
        // End events have no arguments. Don't guess which same-name call is left.
        for (const [i, call] of group.entries()) if (call.name === name) group[i] = { name };
      }
      this.uses++;
      this.revision++;
    });
    pi.on("message_start", (event) => {
      if (event.message.role !== "assistant") return;
      this.clearGeneration();
      this.streaming = event.message;
    });
    pi.on("message_update", (event) => {
      if (event.message.role !== "assistant") return;
      this.revision++;
      this.streaming = event.message;
      const update = event.assistantMessageEvent;
      if (
        update.type === "toolcall_start" ||
        update.type === "toolcall_delta" ||
        update.type === "toolcall_end"
      ) {
        // Draft arguments are not an executing tool; retain the native in-flight
        // message while showing only the tool's identifying name, never its body.
        this.clearPreviews();
        const block = update.partial.content[update.contentIndex];
        this.preparingTool = block?.type === "toolCall" ? observedToolName(block.name) : "";
        return;
      }
      const thinking =
        update.type === "thinking_start" ||
        update.type === "thinking_delta" ||
        update.type === "thinking_end";
      if (
        !thinking &&
        update.type !== "text_start" &&
        update.type !== "text_delta" &&
        update.type !== "text_end"
      )
        return;
      this.preparingTool = undefined;
      this.channel = thinking ? "thinking" : "text";
      (thinking ? this.thought : this.prose).update(update);
    });
    pi.on("message_end", (event) => {
      if (event.message.role === "assistant") this.clearGeneration();
    });
  };
  /** Execution boundary; admitted tasks that never execute have no activity. */
  begin(task: number): void {
    this.end();
    this.badges = undefined;
    this.currentTask = task;
    this.running.clear();
    this.clearGeneration();
    this.uses = 0;
    observeDisplay(() => {
      const id = this.sessions?.getSessionId?.();
      if (id && this.badgeBus)
        this.badges = new RunBadges(this.badgeBus, id, () => this.revision++);
    });
  }
  end(): void {
    this.badges?.freeze();
  }
  retire(): void {
    this.end();
    this.badgeBus = undefined;
    this.retireToolRenderers();
  }
  snapshot(): ChildActivitySnapshot {
    const thinking = this.thought.value();
    const badges = this.badges?.snapshot();
    return {
      active_tools: [...this.running.values()].flat(),
      tool_uses: this.uses,
      ...(badges && { badges }),
      preview: this.prose.value(),
      ...(thinking ? { thinking } : {}),
      ...(this.channel ? { channel: this.channel } : {}),
      ...(this.preparingTool !== undefined ? { preparing_tool: this.preparingTool } : {}),
    };
  }
  get presentationRevision(): number {
    return this.revision;
  }
  historyState(): ActivityHistoryState | undefined {
    const session = this.sessions;
    if (!session?.getSessionId || !session.getLeafId || !session.getEntryCount) return undefined;
    try {
      const session_id = session.getSessionId(),
        leaf = session.getLeafId(),
        count = session.getEntryCount();
      if (
        !this.history ||
        this.history.session_id !== session_id ||
        this.history.leaf !== leaf ||
        this.history.count !== count
      )
        this.history = { sessionKey: this.historySessionKey, session_id, leaf, count };
      return this.history;
    } catch {
      return undefined;
    }
  }
  entries(): unknown[] | undefined {
    try {
      return this.sessions?.getEntries();
    } catch {
      return undefined;
    }
  }
  inFlight(): unknown {
    return this.streaming;
  }
  /** Called only by the ticket-admitted SDK delivery observer. First binding
   * wins; the sidecar never changes recorded messages or execution authority. */
  recordInputOrigin(message: object, origin: InputOrigin): void {
    if (this.inputOrigins.has(message)) return;
    this.inputOrigins.set(message, origin);
    this.revision++;
  }
  inputOrigin(message: unknown): InputOrigin | undefined {
    return message !== null && typeof message === "object"
      ? this.inputOrigins.get(message)
      : undefined;
  }
  private replaceRenderers(lookup: ToolRendererLookup | undefined) {
    this.rendererLookup = lookup;
    this.rendererToken = Object.freeze({});
    this.revision++;
    return this.rendererToken;
  }
  /** A stale unbind must not retire a later binding, even of the same function. */
  bindToolRenderers(lookup: ToolRendererLookup): () => void {
    const binding = this.replaceRenderers(lookup);
    return () => {
      if (this.rendererToken === binding) this.retireToolRenderers();
    };
  }
  /** Keep history available for raw rendering after the child session closes. */
  retireToolRenderers(): void {
    if (this.rendererLookup !== undefined) this.replaceRenderers(undefined);
  }
  get toolRenderersRevision(): unknown {
    return this.rendererToken;
  }
  toolRenderers(name: string): ToolRenderers | undefined {
    const lookup = this.rendererLookup;
    try {
      return lookup?.(name);
    } catch {
      return undefined;
    }
  }
}

/** Owns activity observers independently from the widget's display lifetime. */
export class ChildActivityRegistry {
  private readonly activities = new Map<string, ChildActivity>();
  readonly observations: ActivityObservationSource = {
    get: (agent_id) => this.activities.get(agent_id),
  };
  track(agent_id: string, cwd: string): ChildActivity {
    const existing = this.activities.get(agent_id);
    if (existing) return existing;
    const created = new ChildActivity(cwd);
    this.activities.set(agent_id, created);
    return created;
  }
  retain(agent_ids: ReadonlySet<string>): void {
    for (const [id, activity] of this.activities) {
      if (agent_ids.has(id)) continue;
      // A held UI reference or badge setter must stop reaching the child.
      activity.retire();
      this.activities.delete(id);
    }
  }
  clear(): void {
    for (const activity of this.activities.values()) activity.retire();
    this.activities.clear();
  }
}
