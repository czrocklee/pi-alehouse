import type { ToolRenderers } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { reported, terminal, type InputOrigin, type RunView } from "../../hearth/core/index.ts";
import type { HearthReader, HearthRunView } from "../../hearth/index.ts";
import { discardDisplayResult, observeDisplay } from "../presentation/observe-display.ts";
import type {
  ActivityHistoryState,
  ActivityObservationSource,
  ChildActivityObservation,
  ChildActivitySnapshot,
} from "../runtime/activity-observer.ts";
import type { ActiveTool, GenerationPreview } from "../runtime/activity-types.ts";
import type { Theme, UsageThresholds } from "./format.ts";
import type { PresentedRun } from "./run-fields.ts";
import {
  active,
  questionFacts,
  type ActivityState,
  type QuestionFacts,
} from "./run-presentation.ts";
import { lineBudget, renderWidget, type WidgetFrame } from "./widget-render.ts";

export { renderWidget, type WidgetFrame } from "./widget-render.ts";

/** One rendered Agent row: the Agent's latest Run plus its ephemeral activity. */
export interface WidgetRun extends GenerationPreview, ActivityState, QuestionFacts {
  agent_id: string;
  task: number;
  resident: boolean;
  name: string;
  role: string;
  model: string;
  /** The router's creation-time rating, if any; displayed only when valid. */
  difficulty: unknown;
  /** Effective creation-time effort/thinking level. */
  effort: string;
  description: string;
  turns: number;
  max_turns: number;
  elapsed_ms: number;
  /** Provider-reported Run cost in USD, or undefined when nothing was reported. */
  cost?: number;
  cost_partial?: boolean;
  /** Observed Agent cost through the displayed Run. */
  agent_cost?: RunView["agent_cost"];
  tool_uses: number;
  active_tools: readonly ActiveTool[];
  /** Task ordinal for a still-pending question on an earlier Run. */
  reopenedQuestionTask?: number;
  limit_reached: boolean;
  error?: string;
  reason?: string;
  /** Accepted updates still pending from this Run; not a delivery-loss count. */
  pending_updates: number;
  /** Recorded cleanup/input/output issues, not proof that resources remain held. */
  has_run_warnings: boolean;
}
export interface WidgetOwner {
  blocked: boolean;
  error?: string;
  resident: number;
  resident_limit: number;
}

type ActivityRun = Pick<WidgetRun, "agent_id" | "task">;

/** Both surfaces tick from their own sample time, never from a previous paint.
 * Execution time is Detail-only and freezes at exit, before Run settlement. */
function projectedClocks(
  run: Pick<RunView, "status" | "elapsed_ms" | "turn_elapsed_ms" | "drain">,
  delta: number,
) {
  const clocks: Pick<RunView, "elapsed_ms" | "turn_elapsed_ms" | "drain"> = {
    elapsed_ms: run.elapsed_ms + (active(run) ? delta : 0),
  };
  if (run.turn_elapsed_ms !== undefined) clocks.turn_elapsed_ms = run.turn_elapsed_ms + delta;
  if (run.drain) clocks.drain = { ...run.drain, elapsed_ms: run.drain.elapsed_ms + delta };
  return clocks;
}

export interface WidgetTui {
  readonly terminal: { readonly columns: number; readonly rows?: number };
  /** "regular" or "fullscreen"; absent on a host that predates the field. */
  readonly mode?: string;
  requestRender(): void;
}
/** Structural subset of pi-tui's normalized mouse event. `y` is already local to
 * this component, which is exactly the widget row that was clicked. */
export interface WidgetMouseEvent {
  type: string;
  button: string;
  x: number;
  y: number;
  screenX?: number;
  screenY?: number;
}
export interface WidgetComponent {
  render(width: number): string[];
  invalidate(): void;
  handleMouse?(event: WidgetMouseEvent): { handled?: boolean; render?: boolean } | undefined;
}
/**
 * Agent activity and capacity stay in the widget above the editor rather than
 * being duplicated in a footer entry; `/alehouse-delegation settings` reports
 * saved routing on demand, including for hosts with no widget.
 */
export interface WidgetUi {
  /** Optional: a headless host may carry no widget surface at all. */
  setWidget?(
    key: string,
    content: ((tui: WidgetTui, theme: Theme) => WidgetComponent) | undefined,
    options?: { placement?: "aboveEditor" | "belowEditor" },
  ): void;
}
/** UI-only annotations on the latest Run snapshot. An earlier question does
 * not change the latest Run's status, identity, or action target. */
export interface AgentDetailRun extends PresentedRun {
  reopenedQuestion?: { task: number; text: string };
}
/** One Agent's latest Run, live activity and lazy transcript for the Agents panel. */
export interface AgentDetailSource {
  thresholds?: UsageThresholds;
  agent_id: string;
  view: AgentDetailRun;
  live: ChildActivitySnapshot;
  cwd: string;
  entries(): unknown[] | undefined;
  historyState?(): ActivityHistoryState | undefined;
  inFlight(): unknown;
  /** Display callbacks only, never an executable tool definition or session. */
  toolRenderers?(name: string): ToolRenderers | undefined;
  /** Stable opaque binding token; unlike streaming activity it changes rarely. */
  toolRenderersRevision?(): unknown;
  /** Provenance the child's observation recorded for this exact message, or
   * undefined when it has none. Absence is unknown, never inferred from text. */
  inputOrigin?(message: unknown): InputOrigin | undefined;
}
interface WidgetReader extends Partial<Pick<HearthReader, "pendingQuestion">> {
  /** Presentation hint only. Commands and explicit inspection remain fresh. */
  readonly presentationRevision?: number;
  listAgents(options: { include_released?: boolean }): HearthRunView[];
  view?(run_id: string): HearthRunView | undefined;
  stats(): {
    resident: number;
    limits?: { resident: number };
    parent_error?: string;
    internal_error?: string;
    cleaning?: number;
    cleanup_uncertain: boolean;
  };
}
/** Each setter attempt is an identity token and possible host ownership, even
 * after a partial failure. Absence means there is no widget left to remove. */
interface WidgetMount {
  phase: "installing" | "ready" | "retry";
  pendingWake: boolean;
  instance?: WidgetInstance;
}
interface WidgetSnapshot {
  ids: ReadonlySet<string>;
  runs: WidgetRun[];
  owner: WidgetOwner;
  refresh: "animate" | "cleanup" | "idle";
}
/** A factory may be invoked more than once. Only its current instance owns the
 * renderer and hit geometry; replacing either identity retires old callbacks. */
interface WidgetInstance {
  tui: WidgetTui;
  page: number;
  /** Pure comparison work, never evidence that its hit geometry was painted. */
  pending?: { key: unknown[]; frame: WidgetFrame };
  paint?: { frame: WidgetFrame; columns: number; rows?: number; width: number; theme: Theme };
}
/**
 * The main-screen display: a tree above the editor, and nothing in the footer
 * (see WidgetUi). Detached UI snapshots refresh on explicit ticks/inspection,
 * never editor renders. This cache is presentation only; agents() stays fresh.
 */
export class SubagentsWidget {
  private ui?: WidgetUi;
  private mount?: WidgetMount;
  private frame = 0;
  private timer?: ReturnType<typeof setInterval>;
  private repaint?: { timer: ReturnType<typeof setTimeout>; remount?: WidgetMount };
  private snapshot?: WidgetSnapshot;
  private sampled?: WidgetSnapshot;
  private sampledAt = 0;
  private revision?: number;
  private rosterEpoch = 0;
  private detailIds: string[] = [];
  private detailCache?: { revision: number; epoch: number; at: number; views: AgentDetailRun[] };
  private version = 0;
  private versionKey: unknown[] = [];
  private readonly liveCache = new Map<
    string,
    { child: ChildActivityObservation; revision: number; live: ChildActivitySnapshot }
  >();
  private expanded = false;
  private beerMugs = false;
  private thresholds?: UsageThresholds;
  private open?: (agent_id: string) => void;
  private inputRevision?: () => number | null;
  private rosterUpdate?: (ids: ReadonlySet<string>) => void;
  /** Latest Run's linger per Agent. Expired ages remain as small tombstones so
   * reading a retained released result cannot start its linger over again. */
  private readonly age = new Map<string, { run_id: string; turns: number }>();
  private static readonly LINGER = { normal: 1, error: 3 };

  constructor(
    private readonly controller: WidgetReader,
    private readonly activities: ActivityObservationSource = { get: () => undefined },
    private readonly onVisibleAgents?: (ids: ReadonlySet<string>) => void,
  ) {}

  /** Bound at session_start; a different context means the old widget is gone. */
  setUi(ui: WidgetUi, thresholds?: UsageThresholds): void {
    if (ui === this.ui && thresholds === this.thresholds) return;
    this.detachMount();
    this.ui = ui;
    this.thresholds = thresholds;
    this.snapshot = undefined;
    this.sampled = undefined;
    this.detailCache = undefined;
    this.expanded = false;
  }
  /** Appearance only: retire hit geometry without refreshing Owner projections. */
  setBeerMugs(enabled: boolean): void {
    if (this.beerMugs === enabled) return;
    this.beerMugs = enabled;
    const mount = this.mount,
      instance = mount?.instance;
    if (!mount || !instance) return;
    instance.pending = undefined;
    instance.paint = undefined;
    this.requestRender(mount);
  }
  /** A null input revision blocks roster gestures; a change cancels a held press. */
  onOpen(
    handler: ((agent_id: string) => void) | undefined,
    inputRevision?: () => number | null,
  ): void {
    this.open = handler;
    this.inputRevision = inputRevision;
  }
  /** Update projections notify the panel coordinator, never paint/inspection reads. */
  onRosterUpdate(handler: ((ids: ReadonlySet<string>) => void) | undefined): void {
    this.rosterUpdate = handler;
  }
  /** Inspectable Agents in creation order, independent of widget recency. */
  agents(): AgentDetailSource[] {
    return this.details(this.roster().views);
  }
  /** Panel animation reads detached presentation data, never admission evidence. */
  presentationAgents(): AgentDetailSource[] {
    const revision = this.controller.presentationRevision;
    if (revision === undefined) return this.agents();
    let cached = this.detailCache;
    if (!cached || cached.revision !== revision || cached.epoch !== this.rosterEpoch) {
      const { views } = this.roster();
      cached = this.detailCache ?? {
        revision,
        epoch: this.rosterEpoch,
        at: performance.now(),
        views,
      };
    }
    const delta = Math.max(0, performance.now() - cached.at);
    return this.details(
      cached.views.map((view) =>
        terminal(view.status)
          ? view
          : {
              ...view,
              ...projectedClocks(view, delta),
              ...(view.execution_elapsed_ms === undefined || view.execution_exited
                ? {}
                : { execution_elapsed_ms: view.execution_elapsed_ms + delta }),
            },
      ),
    );
  }
  /** Cheap panel wake key. Undefined asks structural sources to project fresh. */
  presentationVersion(): number | undefined {
    const revision = this.controller.presentationRevision;
    if (revision === undefined) return undefined;
    const key: unknown[] = [revision, this.rosterEpoch];
    for (const id of this.detailIds) {
      const child = this.activities.get(id);
      const history = child?.historyState?.();
      if (child && (child.presentationRevision === undefined || !history)) return undefined;
      key.push(id, child, child?.presentationRevision, history, child?.toolRenderersRevision);
    }
    if (
      key.length !== this.versionKey.length ||
      key.some((part, i) => part !== this.versionKey[i])
    ) {
      this.versionKey = key;
      this.version++;
    }
    return this.version;
  }
  private details(views: AgentDetailRun[]): AgentDetailSource[] {
    this.detailIds = views.map((view) => view.agent_id);
    return views.map((view) => {
      return {
        agent_id: view.agent_id,
        thresholds: this.thresholds,
        view,
        live: this.live(view),
        cwd: view.spec.cwd,
        // Resolve observations lazily as sessions start and retain diagnostics.
        entries: () => this.activities.get(view.agent_id)?.entries(),
        historyState: () => this.activities.get(view.agent_id)?.historyState?.(),
        inFlight: () => this.activityFor(view)?.inFlight(),
        toolRenderers: (name) => this.activities.get(view.agent_id)?.toolRenderers?.(name),
        toolRenderersRevision: () => this.activities.get(view.agent_id)?.toolRenderersRevision,
        // Resolved per message, so retained history still answers after a
        // session retires; an absent observation is simply unknown.
        inputOrigin: (message) => this.activities.get(view.agent_id)?.inputOrigin?.(message),
      };
    });
  }
  // A queued reuse may never begin. Keep the Agent's history, but show only
  // this task's activity when the observation identifies its Run.
  private activityFor({ agent_id, task }: ActivityRun): ChildActivityObservation | undefined {
    const child = this.activities.get(agent_id);
    return child?.task === undefined || child.task === task ? child : undefined;
  }
  private live(run: ActivityRun): ChildActivitySnapshot {
    const id = run.agent_id;
    const child = this.activityFor(run);
    if (!child) {
      this.liveCache.delete(id);
      return { active_tools: [], tool_uses: 0, preview: "" };
    }
    const revision = child.presentationRevision,
      cached = this.liveCache.get(id);
    if (revision !== undefined && cached?.child === child && cached.revision === revision)
      return cached.live;
    const snapshot = child.snapshot(),
      live = { ...snapshot, active_tools: snapshot.active_tools.map((tool) => ({ ...tool })) };
    if (revision !== undefined) this.liveCache.set(id, { child, revision, live });
    return live;
  }
  /** A parent tool call may wake an idle widget before there is work to
   * animate. Admission wakes it again once the Run exists. */
  wake(): void {
    this.update();
  }
  /** Hearth serializes admissions across microtasks. Read the roster once per burst. */
  wakeOnAdmission(): void {
    if (this.ui) this.deferRepaint();
  }
  private deferRepaint(remount?: WidgetMount): void {
    if (this.repaint) {
      // Share the timer, but a paint already in progress cannot consume this newer request.
      this.repaint = { timer: this.repaint.timer, remount: remount ?? this.repaint.remount };
      return;
    }
    const timer = setTimeout(() => {
      if (this.repaint?.timer !== timer) return;
      const { remount } = this.repaint;
      this.repaint = undefined;
      if (remount && this.mount !== remount) return;
      observeDisplay(() => this.update(!!remount));
    }, 0);
    this.repaint = { timer, remount };
  }
  private cancelRepaint(): void {
    if (this.repaint) clearTimeout(this.repaint.timer);
    this.repaint = undefined;
  }
  onTurnStart(): void {
    this.rosterEpoch++;
    for (const age of this.age.values())
      age.turns = Math.min(age.turns + 1, SubagentsWidget.LINGER.error);
    this.update();
  }

  private lingering(agent_id: string, status: RunView["status"]): boolean {
    // Keep needs-input Runs inspectable beyond normal linger. During release,
    // the status can outlive the question, so status alone cannot reserve a
    // question slot in the compact widget.
    if (status === "needs_input") return true;
    const limit =
      status === "failed" ? SubagentsWidget.LINGER.error : SubagentsWidget.LINGER.normal;
    return (this.age.get(agent_id)?.turns ?? 0) < limit;
  }
  // Keep Detail-only badges out of widget rows. On a tick even omitted fields
  // must overwrite the sampled row, or a cleared preview would reappear.
  private widgetActivity(run: ActivityRun) {
    const { active_tools, tool_uses, preview, thinking, channel, preparing_tool } = this.live(run);
    return { active_tools, tool_uses, preview, thinking, channel, preparing_tool };
  }
  private project(view: AgentDetailRun): WidgetRun {
    return {
      agent_id: view.agent_id,
      task: view.task,
      resident: view.resident,
      name: view.name,
      role: view.spec.role,
      difficulty: view.spec.difficulty,
      model: view.spec.model,
      effort: view.spec.thinking,
      description: view.description,
      status: view.status,
      finishing: view.finalization_pending,
      execution_exited: view.execution_exited,
      turns: view.turns,
      max_turns: view.max_turns,
      elapsed_ms: view.elapsed_ms,
      turn_elapsed_ms: view.turn_elapsed_ms,
      cost: reported(view.usage, "cost"),
      cost_partial: view.usage?.partial.includes("cost"),
      agent_cost: view.agent_cost ? { ...view.agent_cost } : undefined,
      runtime: view.runtime
        ? {
            ...view.runtime,
            context: view.runtime.context ? { ...view.runtime.context } : undefined,
          }
        : undefined,
      drain: view.drain ? { ...view.drain } : undefined,
      ...questionFacts(view),
      reopenedQuestionTask: view.reopenedQuestion?.task,
      limit_reached: view.limit_reached || !!view.outcome?.limit_reached,
      error: view.outcome?.error,
      reason: view.outcome?.reason,
      pending_updates: view.pending_updates,
      has_run_warnings: view.cleanup_errors.length > 0,
      ...this.widgetActivity(view),
    };
  }
  private roster() {
    // Always take a fresh Owner read, including for Stop and inspection.
    // Retire the wake hint even without an Owner revision edge; the same fresh
    // detached batch becomes the panel's next presentation baseline below.
    this.detailCache = undefined;
    this.versionKey = [];
    const revision = this.controller.presentationRevision;
    const all = this.controller.listAgents({ include_released: true });
    const at = performance.now();
    const known = new Set(all.map((view) => view.agent_id));
    for (const id of this.age.keys()) if (!known.has(id)) this.age.delete(id);
    for (const view of all) {
      if (!terminal(view.status)) this.age.delete(view.agent_id);
      else if (this.age.get(view.agent_id)?.run_id !== view.run_id) {
        // Even a Run that started AND settled between paints gets a fresh linger.
        this.age.set(view.agent_id, { run_id: view.run_id, turns: 0 });
      }
    }
    // Preserve the Owner's Agent creation order for stable detail navigation.
    let byRun: Map<string, HearthRunView> | undefined;
    const views = all
      .filter(
        (view) =>
          view.resident ||
          ((view.status === "failed" || view.outcome?.status === "failed") &&
            this.lingering(view.agent_id, "failed")),
      )
      .map((view): AgentDetailRun => {
        // Unsettled blockers are still their Agents' latest Runs. Resolve
        // names and task ordinals in this roster, without extra Reader scans.
        const dependencyLabels = view.blocked_by?.length
          ? view.blocked_by.map((id) => {
              byRun ??= new Map(all.map((run) => [run.run_id, run]));
              const run = byRun.get(id);
              return run ? `${run.name} #${run.task}` : id;
            })
          : undefined;
        // A reserved answer that never entered can leave its earlier question
        // pending. Only a resident Agent with a later settled Run can need
        // this extra snapshot read; never keep or publish the answer token.
        const pending =
          view.resident && view.task > 1 && terminal(view.status) && !view.has_question
            ? this.controller.pendingQuestion?.(view.agent_id)
            : undefined;
        const earlier = pending && this.controller.view?.(pending.run_id);
        if (pending && earlier && earlier.run_id !== view.run_id)
          return {
            ...view,
            dependencyLabels,
            reopenedQuestion: { task: earlier.task, text: pending.text },
          };
        return dependencyLabels ? { ...view, dependencyLabels } : view;
      });
    this.detailCache =
      revision === undefined ? undefined : { revision, epoch: this.rosterEpoch, at, views };
    // Report presentation retention without owning observers or SDK sessions.
    // Released failure transcripts survive only their diagnostic linger.
    const ids = new Set(views.map((view) => view.agent_id));
    for (const id of this.liveCache.keys()) if (!ids.has(id)) this.liveCache.delete(id);
    this.onVisibleAgents?.(ids);
    return { views, ids };
  }
  private rows(): WidgetSnapshot {
    // Only the overview follows recent Runs. Owner admission sequence is exact
    // even with equal or backward wall clocks; do not reorder the detail cache.
    const roster = this.roster();
    const views = roster.views.toSorted((a, b) => b.enqueue_sequence - a.enqueue_sequence);
    const stats = this.controller.stats();
    const error =
      stats.parent_error ??
      stats.internal_error ??
      (stats.cleanup_uncertain ? "cleanup uncertain" : undefined);
    return {
      ids: roster.ids,
      runs: views.map((view) => this.project(view)),
      refresh: views.some(active) ? "animate" : stats.cleaning ? "cleanup" : "idle",
      owner: {
        blocked: !!error,
        error,
        resident: stats.resident,
        // Only a closed Owner reports no limits, and it admits no Agents.
        resident_limit: stats.limits?.resident ?? 0,
      },
    };
  }

  update(refresh = false): void {
    if (!this.ui) return;
    if (this.mount?.phase === "installing") {
      // Synchronous wakes share the outer setter. A competing nested factory
      // could otherwise be overwritten by the older one when that setter returns.
      this.mount.pendingWake = true;
      return;
    }
    const pending = this.repaint;
    let snapshot: WidgetSnapshot;
    // A closed or failing owner must not take the parent UI down with it.
    try {
      snapshot = this.rows();
    } catch {
      this.clear();
      return;
    }
    this.revision = this.controller.presentationRevision;
    this.sampledAt = performance.now();
    this.sampled = snapshot;
    this.snapshot = snapshot;
    if (this.mount?.instance) {
      this.mount.instance.pending = undefined;
      this.mount.instance.paint = undefined;
    }
    // Best-effort UI coordination uses this projection, including hidden idle
    // residents and lingering released failures, before any show/clear decision.
    try {
      this.rosterUpdate?.(snapshot.ids);
    } catch {
      /* Optional subscriber cannot break widget updates. */
    }
    const { runs, owner } = snapshot;
    // Keep the cached component available for renderer discovery/inspection.
    // Only fullscreen paints an ordinary idle heading; other modes retain
    // capacity/attention facts, not a mouse entry they cannot activate.
    const showing =
      snapshot.refresh !== "idle" ||
      owner.blocked ||
      owner.resident > 0 ||
      runs.some((run) => terminal(run.status) && this.lingering(run.agent_id, run.status));
    if (!showing) {
      this.clear();
      return;
    }
    this.syncTimer(snapshot);

    this.frame++;
    // RPC/print hosts can omit the widget and inspect /alehouse-delegation settings instead.
    const ui = this.ui;
    if (typeof ui.setWidget !== "function") return;
    const mount = this.mount;
    if (mount?.phase === "ready" && !refresh) this.requestRender(mount);
    else this.install(ui);
    // Only a successful replacement consumes the queued refresh. A theme change needs a remount.
    if (pending && this.repaint === pending && (refresh || !pending.remount)) this.cancelRepaint();
  }

  private requestRender(mount: WidgetMount): void {
    const pending = this.repaint?.timer;
    try {
      discardDisplayResult(mount.instance?.tui.requestRender());
    } catch (error) {
      this.retryMount(mount, pending);
      throw error;
    }
  }

  private install(ui: WidgetUi): void {
    // Publish possible host ownership before a partially applying setter. The
    // token stays on failure for one eventual removal, but old callbacks die.
    const mount: WidgetMount = { phase: "installing", pendingWake: false };
    const pending = this.repaint?.timer;
    this.mount = mount;
    try {
      const result = ui.setWidget!(
        "alehouse-agents",
        (tui, theme) => this.createComponent(mount, tui, theme),
        {
          placement: "aboveEditor",
        },
      );
      discardDisplayResult(result);
      if (this.mount !== mount) return; // A setter may dispose/rebind synchronously.
      const pendingWake = mount.pendingWake;
      mount.phase = "ready";
      mount.pendingWake = false;
      if (pendingWake) this.update(); // One ordinary projection, never a second factory.
    } catch (error) {
      this.retryMount(mount, pending);
      throw error;
    }
  }

  private createComponent(mount: WidgetMount, tui: WidgetTui, theme: Theme): WidgetComponent {
    if (this.mount !== mount || mount.phase === "retry")
      return { render: () => [], invalidate() {} };
    const instance: WidgetInstance = { tui, page: 0 };
    mount.instance = instance;
    const current = () => this.mount === mount && mount.instance === instance;
    type Hit =
      { kind: "heading" } | { kind: "prev" | "next"; page: number } | { kind: "agent"; id: string };
    type Paint = NonNullable<WidgetInstance["paint"]>;
    // undefined: click-only host may use the paint; null: observed or cancelled
    // press without a target. Keep the gesture local to this renderer instance.
    let pressed:
      | { event: WidgetMouseEvent; paint: Paint; hit: Hit; revision?: number; released: boolean }
      | null
      | undefined;
    const hitAt = (paint: Paint, { x, y }: WidgetMouseEvent): Hit | undefined => {
      const { frame } = paint;
      if (!Number.isInteger(y) || !Number.isFinite(x) || x < 0) return;
      if (y === 0 && x < (frame.headingWidth ?? 0)) return { kind: "heading" };
      const nav = frame.pagination;
      if (nav && y === nav.row) {
        const inside = (range?: [number, number]) => range && x >= range[0] && x < range[1];
        if (inside(nav.prev)) return { kind: "prev", page: nav.page };
        if (inside(nav.next)) return { kind: "next", page: nav.page };
        return;
      }
      const id = frame.hits[y];
      if (id && this.open && x < visibleWidth(frame.lines[y]!)) return { kind: "agent", id };
    };
    const sameHit = (expected: Hit, hit: Hit | undefined) =>
      hit?.kind === expected.kind &&
      (!("id" in expected) || ("id" in hit && expected.id === hit.id)) &&
      (!("page" in expected) || ("page" in hit && expected.page === hit.page));
    return {
      render: (width: number) => {
        if (!current() || !this.snapshot) return [];
        const frame = this.renderFrame(
          instance,
          this.snapshot,
          width || tui.terminal.columns,
          theme,
        );
        instance.pending = undefined;
        instance.page = frame.pagination?.page ?? 0;
        const paint: Paint = {
          frame,
          columns: tui.terminal.columns,
          rows: tui.terminal.rows,
          width: width || tui.terminal.columns,
          theme,
        };
        if (pressed) {
          const { paint: before, event, hit } = pressed;
          // Pi can dispatch a captured click at the old local origin after a
          // dock reflow. Cancel across any painted row-layout change, even if
          // the original geometry returns before release. Content can repaint.
          if (
            pressed.revision !== this.inputRevision?.() ||
            before.columns !== paint.columns ||
            before.rows !== paint.rows ||
            before.width !== paint.width ||
            before.frame.lines.length !== frame.lines.length ||
            before.frame.hits.some((id, y) => id !== frame.hits[y]) ||
            !sameHit(hit, hitAt(paint, event))
          )
            pressed = null;
        }
        instance.paint = paint;
        return frame.lines;
      },
      // Pi normalizes `y` to this component. Regular mode leaves the mouse to
      // the terminal; its keyboard inspection entry is Alt+A.
      handleMouse: (event) => {
        if (!current() || mount.phase !== "ready") return;
        if (event.type !== "press" && event.type !== "release" && event.type !== "click") {
          if (pressed && (event.type === "drag" || event.type === "wheel")) pressed = null;
          return;
        }
        const paint = instance.paint;
        const revision = this.inputRevision?.();
        const hit =
          paint &&
          tui.mode === "fullscreen" &&
          paint.columns === tui.terminal.columns &&
          paint.rows === tui.terminal.rows
            ? hitAt(paint, event)
            : undefined;
        if (event.type === "press") {
          if (event.button !== "left" || !hit || !paint) {
            pressed = null;
            return;
          }
          // A blocked control still claims the press so Pi cannot start text selection.
          pressed =
            revision === null
              ? null
              : { event: { ...event }, hit, paint, revision, released: false };
          return { handled: true, render: false };
        }
        if (revision === null) {
          pressed = event.type === "click" ? undefined : null;
          return;
        }
        const matchesPress = () => {
          if (!pressed || !paint || !hit) return false;
          const { event: first, hit: expected } = pressed;
          return (
            pressed.revision === revision &&
            first.x === event.x &&
            first.y === event.y &&
            first.screenX === event.screenX &&
            first.screenY === event.screenY &&
            sameHit(expected, hit)
          );
        };
        if (event.type === "release") {
          if (pressed && (event.button === "left" || event.button === "none") && matchesPress())
            pressed.released = true;
          else if (pressed) pressed = null;
          return;
        }
        // Pi's stable reference forwards the native gesture capability; full
        // screen coordinates alone also occur on structural widget hosts.
        const native =
          "mousePressTarget" in tui && (event.screenX !== undefined || event.screenY !== undefined);
        const accepted = pressed
          ? matchesPress() && (!native || pressed.released)
          : pressed === undefined && !native;
        pressed = undefined;
        if (!accepted || !hit || event.button !== "left") return;
        if (hit.kind === "agent") {
          // A fresh read may itself replace the widget or its painted row.
          const open = this.open;
          try {
            if (!open || !this.roster().ids.has(hit.id)) return;
          } catch {
            return;
          }
          if (
            !current() ||
            instance.paint !== paint ||
            this.open !== open ||
            this.inputRevision?.() !== revision
          )
            return;
          open(hit.id);
          return { handled: true };
        }
        if (hit.kind === "heading") {
          // Explicit inspection refreshes presentation, never model-facing ACKs.
          try {
            this.snapshot = this.rows();
            this.sampled = this.snapshot;
            this.sampledAt = performance.now();
            this.revision = this.controller.presentationRevision;
          } catch {
            this.clear();
            return undefined;
          }
          if (
            !this.snapshot.runs.length &&
            !this.snapshot.owner.blocked &&
            !this.snapshot.owner.resident
          ) {
            this.clear();
            return undefined;
          }
          this.syncTimer(this.snapshot);
          this.expanded = !this.expanded;
          instance.page = 0;
        } else instance.page += hit.kind === "prev" ? -1 : 1;
        instance.pending = undefined;
        instance.paint = undefined;
        this.requestRender(mount);
        return { handled: true, render: true };
      },
      invalidate: () => {
        if (!current()) return;
        mount.instance = undefined;
        // Theme replacement must leave pi-tui's invalidation walk first. Idle
        // widgets have no animation tick to perform this refresh for them.
        this.deferRepaint(mount);
      },
    };
  }

  /** Share pure timer comparison work with the ensuing paint only while every
   * presentation input still matches. Commands/inspection never read this cache. */
  private renderFrame(
    instance: WidgetInstance,
    snapshot: WidgetSnapshot,
    width: number,
    theme: Theme,
  ): WidgetFrame {
    const { tui } = instance;
    const key: unknown[] = [
      snapshot,
      this.frame,
      this.controller.presentationRevision,
      width,
      theme,
      this.beerMugs,
      this.expanded,
      instance.page,
      tui.terminal.columns,
      tui.terminal.rows,
      tui.mode,
      this.rosterEpoch,
    ];
    const pending = instance.pending;
    if (pending && key.every((part, i) => part === pending.key[i])) return pending.frame;
    const frame = renderWidget({
      ...snapshot,
      spinnerFrame: this.frame,
      expanded: this.expanded && tui.mode === "fullscreen",
      maxLines: lineBudget(tui.terminal.rows),
      page: instance.page,
      disclosure: tui.mode === "fullscreen",
      beerMugs: this.beerMugs,
      thresholds: this.thresholds,
      width,
      theme,
      shouldShowFinished: (id, status) => this.lingering(id, status),
    });
    instance.pending = { key, frame };
    return frame;
  }

  /** Keep an admission already queued before a failed render, but never let
   * the failing host schedule its own retry. */
  private retryMount(mount: WidgetMount, pending: ReturnType<typeof setTimeout> | undefined): void {
    if (this.mount !== mount) return;
    mount.phase = "retry";
    mount.pendingWake = false;
    mount.instance = undefined;
    this.stopTimer();
    if (this.repaint?.timer !== pending) this.cancelRepaint();
  }

  // Kill can return before disposal finishes. Watch the Owner revision until
  // cleanup settles, even if the last Run is already terminal.
  private syncTimer(snapshot: WidgetSnapshot): void {
    if (snapshot.refresh === "idle") this.stopTimer();
    else this.timer ??= setInterval(() => this.updateFromTimer(), 80);
  }

  private updateFromTimer(): void {
    try {
      if (
        !this.sampled ||
        this.controller.presentationRevision === undefined ||
        this.controller.presentationRevision !== this.revision
      ) {
        this.update();
        return;
      }
      if (this.sampled.refresh !== "animate") return;
      // No list/stats/clones on an animation tick. Clocks and activity have
      // independent invalidation; an unchanged Owner revision cannot hide them.
      const delta = Math.max(0, performance.now() - this.sampledAt);
      this.snapshot = {
        ...this.sampled,
        runs: this.sampled.runs.map((run) => ({
          ...run,
          ...this.widgetActivity(run),
          ...projectedClocks(run, delta),
        })),
      };
      this.frame++;
      const mount = this.mount,
        instance = mount?.instance;
      if (!mount || !instance || mount.phase !== "ready") return;
      const paint = instance.paint;
      if (paint) {
        const next = this.renderFrame(instance, this.snapshot, paint.width, paint.theme);
        if (
          next.lines.length === paint.frame.lines.length &&
          next.lines.every((line, i) => line === paint.frame.lines[i])
        )
          return;
      }
      instance.paint = undefined;
      this.requestRender(mount);
    } catch {
      /* The failing setter/render request retired its own mount before throwing. */
    }
  }

  /** Retire before host removal/rebinding, including when that host throws. */
  private detachMount(): WidgetMount | undefined {
    const mount = this.mount;
    this.mount = undefined;
    this.stopTimer();
    this.cancelRepaint();
    return mount;
  }
  /** Empty or unavailable: drop the widget and timer, but keep the binding. */
  private clear(): void {
    const mount = this.detachMount();
    this.snapshot = undefined;
    this.sampled = undefined;
    this.expanded = false;
    if (mount) discardDisplayResult(this.ui?.setWidget?.("alehouse-agents", undefined));
  }
  private stopTimer(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }
  dispose(): void {
    try {
      this.clear();
    } finally {
      this.ui = undefined;
      this.open = undefined;
      this.inputRevision = undefined;
      this.rosterUpdate = undefined;
      this.age.clear();
      this.liveCache.clear();
      this.detailCache = undefined;
      this.detailIds = [];
      this.versionKey = [];
    }
  }
}
