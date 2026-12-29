import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { DELEGATION_INDICATOR } from "../../src/shared/overlay-protocol.mjs";
import type { RunIdentity } from "../hearth/core/index.ts";
import {
  parentToolNames,
  type HearthChildIdentity,
  type HearthChildObserver,
  type OpenHearthSession,
} from "../hearth/index.ts";
import { applyPanelAppearance } from "../joinery/controls.ts";
import { observeDisplay } from "./presentation/observe-display.ts";
import { ChildActivityRegistry } from "./runtime/activity-observer.ts";
import { planDelegationSave, saveDelegation } from "./runtime/delegation-save.ts";
import { settingsLocation, type StewardPresentation } from "./runtime/delegation-settings.ts";
import { requestUserStop } from "./runtime/user-stop.ts";
import type { SessionRouting } from "./runtime/session-routing.ts";
import type { DelegationStartupIssue } from "./ui/delegation-layout.ts";
import type { PanelModel } from "./ui/delegation-panel.ts";
import { SourceStatsObserver } from "./runtime/source-stats.ts";
import type { RetainedRunResult } from "./ui/agent-detail-fields.ts";
import { SubagentsWidget } from "./ui/subagents-widget.ts";
import { PanelCoordinator } from "./ui/panel-coordinator.ts";

/** One Info preview page; the pane shows at most a few wrapped rows of it. */
const RESULT_PREVIEW_UNITS = 4096;

/** Physical models Pi has credentials for, as its own model picker lists
 * them. Pi's model scope picks the parent's startup and cycling models; it
 * does not limit Agents. */
function panelModels(ctx: Pick<ExtensionContext, "modelRegistry">): PanelModel[] {
  return ctx.modelRegistry
    .getAvailable()
    .filter(({ api }) => api !== "pi-virtual")
    .map((model) => ({
      ref: `${model.provider}/${model.id}`,
      levels: getSupportedThinkingLevels(model),
    }));
}

/** Accepted work that Off would strand: running, queued or finishing tasks
 * and unanswered questions. An unreadable Owner counts as unfinished. */
export function unfinishedWork(session: Pick<OpenHearthSession, "reader">): number {
  try {
    const { reader } = session;
    const { active, queued, finalizing } = reader.stats();
    const questions = reader
      .listAgents()
      .filter(({ agent_id }) => reader.pendingQuestion(agent_id) !== undefined).length;
    return active + queued + finalizing + questions;
  } catch {
    return 1;
  }
}

/** Steward's supervision for one plugin lifetime: the Subagents widget,
 * Agents panel, and child activity and Stats sources. It
 * reads the open Hearth session and never owns it. */
export class StewardSupervision {
  private session: OpenHearthSession | undefined;
  private attached = false;
  private readonly activities = new ChildActivityRegistry();
  private readonly widget: SubagentsWidget;
  private readonly panels: PanelCoordinator;
  private unwatchRouting: (() => void) | undefined;
  /** The UI that shows this Owner's delegation status. */
  private statusUi: Pick<ExtensionContext, "ui"> | undefined;

  /** Construct while Pi loads the extension: it registers Alt+A and events. */
  constructor(
    private readonly pi: ExtensionAPI,
    startupIssue?: () => DelegationStartupIssue | undefined,
  ) {
    const reader = () => this.session?.reader;
    this.widget = new SubagentsWidget(
      {
        get presentationRevision() {
          return reader()?.presentationRevision;
        },
        listAgents: (options) => reader()?.listAgents(options) ?? [],
        view: (run_id) => reader()?.view(run_id),
        pendingQuestion: (agent_id) => reader()?.pendingQuestion(agent_id),
        stats: () => reader()?.stats() ?? { resident: 0, cleanup_uncertain: false },
      },
      this.activities.observations,
      (ids) => this.activities.retain(ids),
    );
    this.panels = new PanelCoordinator({
      pi,
      widget: this.widget,
      startupIssue,
      ready: () => this.session !== undefined,
      readRetainedResult: (target) => this.readRetainedResult(target),
      stopRun: (run_id) => requestUserStop((id) => this.require().stopRun(id), pi, run_id),
      steerRun: (run_id, message) => this.require().steerRun(run_id, message),
    });
    // Refresh around parent actions (including non-admitting tools). A tool
    // waiting on newly accepted work may not return for several minutes.
    const refresh = ({ toolName }: { toolName: string }): undefined => {
      if (this.session && parentToolNames.includes(toolName))
        observeDisplay(() => this.widget.wake());
    };
    pi.on("tool_call", refresh);
    pi.on("tool_result", refresh);
    pi.on("turn_start", () => {
      if (this.session) observeDisplay(() => this.widget.onTurnStart());
    });
  }

  /** An idle widget has no animation timer. Wake it before a waiting parent
   * tool returns, even if the new Run is queued or still opening a child. */
  onRunAdmitted(): void {
    if (this.session) this.widget.wakeOnAdmission();
  }

  private require(): OpenHearthSession {
    const session = this.session;
    if (!session) throw new Error("Delegation is closed for this session.");
    return session;
  }

  /** Non-consuming first page of the exact settled Run shown on Info. */
  private readRetainedResult(target: RunIdentity): RetainedRunResult | undefined {
    const reader = this.session?.reader;
    if (!reader) return undefined;
    const identity = reader.identity;
    if (identity.owner_id !== target.owner_id || identity.generation !== target.generation)
      return undefined;
    const page = reader.getResult(target.run_id, { limit: RESULT_PREVIEW_UNITS });
    if (page.snapshot.agent_id !== target.agent_id || page.snapshot.phase !== "settled")
      return undefined;
    return {
      text: page.text,
      moreRetained: page.next_cursor !== undefined,
      retentionTruncated: page.result_ref?.truncated ?? page.retained_chars < page.total_chars,
    };
  }

  /** Observe each actual child of this parent's Owner, for display only. */
  observer(parentId: string): (child: HearthChildIdentity) => HearthChildObserver {
    return (child) => {
      const activity = this.activities.track(child.agentId, child.cwd);
      const stats = new SourceStatsObserver(this.pi.events, parentId, child.agentId, child.tools);
      return {
        extension: (pi) =>
          observeDisplay(
            () => activity.extension(pi),
            () => stats.extension(pi),
          ),
        recordInput: (message, origin) => activity.recordInputOrigin(message, origin),
        bindToolRenderers: (lookup) => activity.bindToolRenderers(lookup),
        beginRun: (task) =>
          observeDisplay(
            () => activity.begin(task),
            () => stats.beginRun(),
          ),
        endRun: (kind) =>
          observeDisplay(
            () => activity.end(),
            () => stats.endRun(kind),
          ),
        release: () =>
          observeDisplay(
            () => activity.retire(),
            () => stats.dispose(),
          ),
      };
    };
  }

  /** Supervise this parent's open session. One plugin lifetime has one parent.
   * A UI-less host gets no widget or pane, but Stop's parent notice still
   * applies. With a UI, the Owner's snapshot sets the panel appearance every
   * Joinery panel shares and the widget's glyphs before anything mounts.
   * Returns false if the UI failed to start; that never closes the session. */
  attach(
    ctx: ExtensionContext,
    session: OpenHearthSession,
    presentation: Partial<StewardPresentation> = {},
    routing?: SessionRouting,
  ): boolean {
    if (this.attached) throw new Error("Steward supervision is already attached");
    this.attached = true;
    this.session = session;
    if (!ctx.hasUI) return true;
    try {
      if (presentation.appearance) applyPanelAppearance(presentation.appearance);
      if (presentation.beerMugs !== undefined) this.widget.setBeerMugs(presentation.beerMugs);
      if (presentation.warnings?.length) {
        const warning = `Invalid alehouse.yaml: ${presentation.warnings.join("; ")}`;
        observeDisplay(() => ctx.ui.notify(warning, "warning"));
      }
      this.widget.setUi(ctx.ui, presentation.thresholds);
      this.panels.attachHost(ctx, this.pi.events, {
        reader: session.reader,
        thresholds: presentation.thresholds,
      });
      if (routing) {
        this.statusUi = ctx;
        const publish = () => {
          if (this.session === session && this.statusUi === ctx)
            observeDisplay(() => ctx.ui.setStatus(DELEGATION_INDICATOR, routing.status()));
        };
        this.unwatchRouting = routing.subscribe(publish);
        publish();
        this.panels.attachDelegation(
          {
            routing,
            models: () => panelModels(ctx),
            parentThinking: () => this.pi.getThinkingLevel(),
            unfinished: () => unfinishedWork(session),
          },
          {
            plan: (scope) => planDelegationSave(routing, settingsLocation(ctx), scope),
            write: (save) => saveDelegation(save, routing, settingsLocation(ctx)),
          },
        );
      }
      this.widget.wake();
      return true;
    } catch {
      this.retireUi(ctx);
      return false;
    }
  }

  private retireUi(ctx = this.statusUi): void {
    // Invalidate the listener before unbinding. These views retire independently;
    // Hearth still owns child cleanup and confirmation of Owner shutdown.
    const unwatch = this.unwatchRouting;
    this.unwatchRouting = undefined;
    this.statusUi = undefined;
    observeDisplay(
      () => unwatch?.(),
      () => ctx?.ui.setStatus(DELEGATION_INDICATOR, undefined),
      () => this.panels.dispose(),
      () => this.widget.dispose(),
    );
  }

  /** Open the Delegation panel for this Owner. False if it cannot open here,
   * for example outside fullscreen. */
  openDelegation(ctx: Pick<ExtensionContext, "ui">): boolean {
    return this.panels.openDelegation(ctx, true);
  }

  /** Retire the UI before the Owner shuts down, while the host UI is current. */
  detach(): void {
    this.session = undefined;
    this.retireUi();
    observeDisplay(() => this.activities.clear());
  }
}
