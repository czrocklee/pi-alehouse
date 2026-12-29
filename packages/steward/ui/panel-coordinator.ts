import {
  getMarkdownTheme,
  type EventBus,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  type Component,
  type OverlayHandle,
  type TUI,
} from "@earendil-works/pi-tui";
import { centeredPanelOptions, dialogHasKeyboard, mountOverlay } from "../../joinery/controls.ts";
import { openDockedPanel, type PanelHandle } from "../../joinery/index.ts";
import {
  DELEGATION_INDICATOR,
  FOOTER_INDICATOR_CLICK_EVENT,
  type FooterIndicatorClick,
} from "../../../src/shared/overlay-protocol.mjs";
import {
  approvalLedger,
  observeSdkPrompts,
  type ApprovalLedger,
  type SdkPromptObserver,
} from "../../../src/shared/ui-prompt-observer.mjs";
import { USER_STEER_MAX_UNITS } from "../../hearth/index.ts";
import { discardDisplayResult, observeDisplay } from "../presentation/observe-display.ts";
import type { DetailDraft } from "./agent-detail.ts";
import {
  AgentsPanel,
  FLOATING_PANEL_HEIGHT_PCT,
  FLOATING_PANEL_MIN_WIDTH,
  type AgentsPanelOptions,
} from "./agents-panel.ts";
import type { RunsSource, RunsView } from "./runs.ts";
import { SubagentsWidget, type AgentDetailSource } from "./subagents-widget.ts";
import {
  ApprovalWatch,
  mountable,
  PaneRequest,
  PaneYield,
  paneYieldHandlers,
} from "./permission-dialog-yield.ts";
import {
  createTranscriptMessageCache,
  createTranscriptMounts,
} from "./agent-detail-transcript-cache.ts";
import type { DelegationSave, DelegationSaveReceipt } from "../runtime/delegation-save.ts";
import { closedDelegation, type DelegationStartupIssue } from "./delegation-layout.ts";
import { DelegationPanel, type DelegationPanelSource } from "./delegation-panel.ts";
import { canReviewDelegationSave, openDelegationSaveReview } from "./delegation-save-review.ts";
import { TranscriptContent } from "./transcript.ts";

/** Why an explicit user message was not admitted, in the user's terms. */
function steerFailure(error: unknown): string {
  const code = error instanceof Error ? error.message : "";
  const reason =
    code === "DELEGATION_OFF"
      ? "delegation is off"
      : code === "RUN_INPUT_CLOSED"
        ? "the task is not accepting input right now"
        : code === "INPUT_LIMIT"
          ? "this task has reached its input limit"
          : code === "INVALID_MESSAGE"
            ? `the message is empty or longer than ${USER_STEER_MAX_UNITS} UTF-16 code units`
            : String(error);
  return `Message not sent: ${reason}. Your text is kept.`;
}

export interface UserStopResult {
  result: "stop_requested" | "already_terminal" | "already_exited";
  already_stopping: boolean;
  warnings?: readonly string[];
}

export interface PanelCoordinatorOptions {
  pi: ExtensionAPI;
  widget: SubagentsWidget;
  /** Whether this session's Owner is open; a closed one opens no panel and sends nothing. */
  ready(): boolean;
  startupIssue?(): DelegationStartupIssue | undefined;
  readRetainedResult?: AgentsPanelOptions["readRetainedResult"];
  /** Host core command only. Display refresh is a separate best-effort effect. */
  stopRun?: (run_id: string) => UserStopResult;
  /** Host core command only: admits one user message to that exact Run, or throws. */
  steerRun?: (run_id: string, message: string) => { accepted: true };
}

interface DelegationSavePort {
  plan(scope: DelegationSave["scope"]): DelegationSave;
  write(save: DelegationSave): DelegationSaveReceipt;
}

type PaneTheme = ExtensionContext["ui"]["theme"];
type PendingRuns = "direct" | RunsView;
/** The host's key registry, if any: Pi passes one to `ui.custom` and registers
 * the same one with pi-tui for components it mounts itself. */
type HostKeys = { matches(data: string, binding: string): boolean } | null | undefined;
const inert = (): Component => ({ render: () => [], invalidate() {} });
const detailEntry = ({ agent_id, view, live, thresholds }: AgentDetailSource) => ({
  agent_id,
  input: { view, live, thresholds },
});
/** Floating pane width: 88% of the live terminal width, capped at 164 columns
 * so ultrawide terminals stay readable. Falls back to the plain percentage
 * when the terminal size is unknown. */
export function floatingPaneWidth(columns: number | undefined): number | `${number}%` {
  return typeof columns === "number" && Number.isFinite(columns) && columns > 0
    ? Math.min(164, Math.floor(columns * 0.88))
    : "88%";
}

/** Owns only parent UI mounting, selection and approval-yield state. */
export class PanelCoordinator {
  /** Present from the mount request through teardown, even while queued. */
  private closePane: (() => void) | undefined;
  private agentsPanel: AgentsPanel | undefined;
  /** The Agents panel floats on the fullscreen renderer, where Joinery steps it aside
   * for a dialog; otherwise it docks through ui.custom and must close. */
  private paneFloats = false;
  private readonly yielding = new PaneYield();
  private dialogEpoch = 0;
  private host: Pick<ExtensionContext, "ui" | "mode" | "sessionManager"> | undefined;
  private hostAttached = false;
  private tui: TUI | undefined;
  private clearHostWidget: (() => void) | undefined;
  /** Empty for direct Runs: even a later admission gives Esc no Detail layer. */
  private selectedAgentId = "";
  private runsSource?: RunsSource;
  /** Keep the direct entry while queued; after a yield restore the mounted view itself. */
  private pendingRuns?: PendingRuns;
  private hasAgents = false;
  /** Unsent message text, carried across a permission yield that closes the pane. */
  private paneDraft: DetailDraft | undefined;
  private unwatchApprovals: (() => void) | undefined;
  private yieldTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly approvals: ApprovalWatch;
  /** Pi dialogs (`ui.select`, `confirm`, `input`, `editor`, `custom`), which
   * an approval span need not announce. Pi reports only the outermost one. */
  private readonly sdkPrompts: SdkPromptObserver;
  /** Approval dialogs by session since Pi loaded this extension, so a host
   * binding later still sees one that opened first. */
  private readonly openApprovals: ApprovalLedger;
  /** The docked pane's `ui.custom` attempt while it is Pi's prompt span. Pi
   * stacks a later dialog over it and reports nothing more until it ends. */
  private dockedSpan: object | undefined;
  private readonly yieldHandlers;
  private delegation: { source: DelegationPanelSource; save?: DelegationSavePort } | undefined;
  private delegationPanel: PanelHandle | undefined;
  private cancelDelegationSave: ReturnType<typeof openDelegationSaveReview>;
  private unwatchDelegation: (() => void) | undefined;
  private unwatchFooter: (() => void) | undefined;

  constructor(private readonly options: PanelCoordinatorOptions) {
    // Bound while Pi loads the extension, before any dialog can open.
    this.sdkPrompts = observeSdkPrompts(options.pi);
    this.openApprovals = approvalLedger(options.pi.events);
    this.yieldHandlers = paneYieldHandlers(this.yielding, {
      open: () => this.closePane !== undefined,
      floating: () => this.paneFloats,
      // A host dismissal (e.g. the inline queue watchdog) can dispose the
      // component before ui.custom settles. It is not a permission yield.
      close: () => (this.agentsPanel?.isOpen() === false ? undefined : this.closePane),
      pending: () => this.dialogs(),
      reopen: () => {
        // A retained result can outlive the last Agent while the dialog is open.
        const resume = this.pendingRuns;
        this.pendingRuns = undefined;
        if (resume || this.agents().length)
          this.mount(this.selectedAgentId, resume).catch((error: unknown) =>
            this.observePanelError(error),
          );
      },
      // One pending pane-reopen intent, not a general deferred-task queue.
      // Repeated idle notifications coalesce; disposal cancels the last intent.
      defer: (task) => {
        if (this.yieldTimer) clearTimeout(this.yieldTimer);
        this.yieldTimer = setTimeout(() => {
          this.yieldTimer = undefined;
          try {
            task();
          } catch (error) {
            this.observePanelError(error);
          }
        }, 0);
      },
    });
    this.approvals = new ApprovalWatch({
      onPrompt: () => this.yieldToDialog(),
      onIdle: () => {
        // The dialog a span announced can still be on screen as a Pi prompt.
        if (!this.piDialog()) this.dialogsIdle();
      },
    });
    this.sdkPrompts.subscribe((held) => {
      // The docked pane's own span, or a dialog Pi stacked over it.
      if (this.dockedSpan) return;
      try {
        if (held) this.yieldToDialog();
        else if (!this.approvals.pending) this.dialogsIdle();
      } catch (error) {
        this.observePanelError(error);
      }
    });
    options.pi.registerShortcut("alt+a", {
      description: "Open the Agents panel to inspect Agents and Runs",
      handler: () => this.mount(),
    });
    options.pi.registerShortcut("alt+s", {
      description: "Open the Delegation panel: mode, preset and slots for new Agents",
      handler: (ctx) => this.toggleDelegation(ctx),
    });
  }

  /** The session routing this host's Delegation panel changes. */
  attachDelegation(source: DelegationPanelSource, save?: DelegationSavePort): void {
    this.delegation = { source, save };
    // A command can change routing outside the panel. A custom host's repaint
    // may reject after the synchronous routing notification has returned.
    this.unwatchDelegation = source.routing.subscribe(() =>
      discardDisplayResult(this.tui?.requestRender()),
    );
  }

  /** Open the Delegation panel, or close it if it is open. */
  toggleDelegation(ctx: Pick<ExtensionContext, "ui"> | undefined = this.host): void {
    if (this.delegationPanel) this.delegationPanel.close();
    else this.openDelegation(ctx);
  }

  /** Open the Delegation panel unless it is already open. Returns whether it
   * is open; otherwise explains why, unless `quiet`. */
  openDelegation(
    ctx: Pick<ExtensionContext, "ui"> | undefined = this.host,
    quiet = false,
  ): boolean {
    if (this.delegationPanel) return true;
    const notice = (message: string, level: "info" | "warning" = "info") => {
      if (!quiet) observeDisplay(() => ctx?.ui.notify(message, level));
    };
    const host = this.host;
    const delegation = this.delegation;
    if (!this.options.ready()) {
      const { message, level } = closedDelegation(this.options.startupIssue?.());
      notice(message, level);
      return false;
    }
    const tui = this.floatingTui();
    if (!host || !delegation || !tui) {
      const reason =
        host && delegation
          ? "The Delegation panel needs fullscreen Pi."
          : "The Delegation panel is unavailable in this session.";
      notice(
        `${reason} If Pi's picker lists Steward's Delegation command, select it and add "on", "off" or a preset name.`,
      );
      return false;
    }
    if (this.inputBlocked(tui)) {
      notice(
        this.approvals.saturated
          ? "Too many simultaneous approvals to track. Delegation panel unavailable until a new session."
          : "Answer the open dialog first.",
      );
      return false;
    }
    const { source, save } = delegation;
    const blocked = () =>
      this.host !== host ||
      this.delegationPanel !== handle ||
      !this.options.ready() ||
      this.inputBlocked(tui);
    const panel = new DelegationPanel(
      source,
      save && canReviewDelegationSave(tui)
        ? (scope) =>
            this.reviewDelegationSave(tui, save, scope, blocked, (message, level) =>
              this.panelNotice(message, level, host),
            )
        : undefined,
    );
    // Docked: the conversation stays in view while the mode and its guideline change.
    const handle: PanelHandle = openDockedPanel(tui, host.ui.theme, {
      title: "Delegation",
      scope: "this session",
      width: 84,
      // A host may never announce the end of an approval. Leave a way out
      // without resuming edits or claiming that the approval is over.
      allowCloseWhileBlocked: true,
      closeKey: "alt+s",
      hints: () => panel.hints(blocked),
      back: () => panel.back(),
      renderBody: (width, rows, focused) => panel.render(width, rows, focused),
      handleInput: (data, paintedBodyRows) => {
        if (blocked()) panel.cancelGesture();
        else panel.handleInput(data, paintedBodyRows);
      },
      pointerRevision: (paintedBodyRows) => panel.pointerRevision(paintedBodyRows),
      handlePointer: (event, paintedBodyRows) => {
        if (event.type !== "cancel" && blocked()) {
          panel.cancelGesture();
          return false;
        }
        return panel.handlePointer(event, paintedBodyRows);
      },
      onClose: () => {
        if (this.delegationPanel !== handle) return;
        this.delegationPanel = undefined;
        this.cancelDelegationSave?.();
      },
      onError: (error) => this.observePanelError(error, host),
    });
    this.delegationPanel = handle;
    return true;
  }

  private reviewDelegationSave(
    tui: TUI,
    port: DelegationSavePort,
    scope: DelegationSave["scope"],
    blocked: () => boolean,
    notice: (message: string, level: "info" | "warning") => void,
  ): void {
    if (this.cancelDelegationSave) return;
    if (blocked()) return notice("Not saved: answer the open dialog first.", "warning");
    const detail = (error: unknown) => (error instanceof Error ? error.message : String(error));
    try {
      const save = port.plan(scope);
      if (!save.lines.length)
        return notice(
          `Nothing to save: ${save.path} already starts sessions with these choices.`,
          "info",
        );
      this.cancelDelegationSave = openDelegationSaveReview(
        tui,
        save,
        () => {
          this.cancelDelegationSave = undefined;
          if (blocked())
            return notice("Not saved: the review was interrupted. Press G or W again.", "warning");
          try {
            const { path, cleanupWarning } = port.write(save);
            const separator = cleanupWarning ? "\n" : " ";
            const overrides = save.overridden.length
              ? `${separator}Workspace settings still decide: ${save.overridden.join(", ")}.`
              : "";
            if (cleanupWarning) notice(`${cleanupWarning}${overrides}`, "warning");
            else notice(`Saved to ${path}.${overrides}`, "info");
          } catch (error) {
            // The writer knows whether a failed write was rolled back.
            notice(detail(error), "warning");
          }
        },
        (reason) => {
          this.cancelDelegationSave = undefined;
          if (reason) notice(`Not saved: ${reason}`, "warning");
        },
        blocked,
      );
    } catch (error) {
      notice(`Not saved: ${detail(error)}`, "warning");
    }
  }

  /** Bind this parent's UI. Approval spans count only for its session. */
  attachHost(
    ctx: Pick<ExtensionContext, "ui" | "mode" | "sessionManager">,
    bus: EventBus,
    runsSource?: RunsSource,
  ): void {
    // One coordinator belongs to one host lifetime, even after disposal. Reject
    // before changing widget callbacks or orphaning the previous subscriptions.
    if (this.hostAttached) throw new Error("PANEL_HOST_ALREADY_ATTACHED");
    this.hostAttached = true;
    this.host = ctx;
    this.runsSource = runsSource;
    this.options.widget.onOpen((agent_id) => {
      this.activateFromWidget(agent_id).catch((error: unknown) => this.observePanelError(error));
    }, this.rosterInputRevision);
    this.options.widget.onRosterUpdate?.((ids) => {
      this.hasAgents = ids.size > 0;
      this.agentsPanel?.retainTranscripts(ids);
      if (!ids.size) this.closeAgentsPanelIfEmpty();
    });
    const ownSession = (): string | undefined => {
      try {
        return ctx.sessionManager.getSessionId();
      } catch {
        return undefined;
      }
    };
    this.unwatchFooter = bus.on(FOOTER_INDICATOR_CLICK_EVENT, (data) => {
      const click = data as FooterIndicatorClick | undefined;
      if (click?.key !== DELEGATION_INDICATOR || click.sessionId !== ownSession()) return;
      // Claim synchronously, so the footer does not open its own panel.
      click.handled = true;
      try {
        this.toggleDelegation();
      } catch (error) {
        this.observePanelError(error, ctx);
      }
    });
    this.unwatchApprovals = this.approvals.bind(
      {
        on: (channel, handler) => {
          const unsubscribe = bus.on(channel, handler);
          // The watch must clear its pending dialogs even when a host callback
          // fails while unbinding.
          return () => {
            try {
              unsubscribe();
            } catch (error) {
              this.observePanelError(error, ctx);
            }
          };
        },
      },
      () => ctx.sessionManager.getSessionId(),
      this.openApprovals.snapshot(ownSession()),
    );
    // The Agent roster mounts only when there is activity. It cannot tell us
    // which renderer a fresh/Off session uses before its first Agent exists.
    // Capture the host independently, without a visible row, timer or roster.
    if (ctx.mode === "tui" && typeof ctx.ui.setWidget === "function") {
      // Own cleanup before invoking a setter that could partially apply.
      this.clearHostWidget = () =>
        discardDisplayResult(ctx.ui.setWidget("alehouse-panel-host", undefined));
      const result = ctx.ui.setWidget("alehouse-panel-host", (tui) => {
        if (this.host === ctx) this.tui = tui;
        return inert();
      });
      discardDisplayResult(result);
    }
  }

  /** Joinery steps the Delegation panel and a floating Agents panel aside
   * for dialogs. A docked Agents panel closes to release Pi's prompt slot.
   * An armed Stop or close hover does not survive either transition. */
  private yieldToDialog(): void {
    // A whole dialog can pass between a roster press and its release without a paint.
    this.dialogEpoch++;
    this.cancelDelegationSave?.("interrupted");
    // Approval spans can start and end without Pi moving the keyboard.
    observeDisplay(() => this.delegationPanel?.setInputBlocked(true));
    this.agentsPanel?.resetStopInteraction();
    this.agentsPanel?.resetCloseHover();
    this.yieldHandlers.onPrompt();
  }

  /** Every dialog is gone: the Agents panel comes back, or closes if empty. */
  private dialogsIdle(): void {
    observeDisplay(() => this.delegationPanel?.setInputBlocked(false));
    this.yieldHandlers.onIdle();
    this.closeAgentsPanelIfEmpty();
  }

  /** A Pi prompt span other than the docked pane's own. Just after the docked
   * pane closes, its span counts until Pi reports the end. */
  private piDialog(): boolean {
    return this.sdkPrompts.held && !this.dockedSpan;
  }

  /** Holds besides the docked pane. Approval spans can precede the dialog
   * on screen, and lost tracking keeps a hold even after all known IDs close. */
  private dialogs(): number {
    return this.approvals.pending + (this.piDialog() ? 1 : 0);
  }

  /** Pi can focus a selector before reporting its prompt span. */
  private inputBlocked(tui: TUI | undefined): boolean {
    return (!!tui && dialogHasKeyboard(tui)) || !mountable(this.yielding, this.dialogs());
  }

  /** Without a fullscreen TUI the Agents panel docks and Delegation cannot open. */
  private floatingTui(): TUI | undefined {
    return this.tui?.mode === "fullscreen" ? this.tui : undefined;
  }

  dispose(): void {
    const ctx = this.host;
    const delegationPanel = this.delegationPanel;
    const cleanups = [
      this.sdkPrompts.dispose,
      this.openApprovals.dispose,
      this.cancelDelegationSave,
      () => delegationPanel?.close(),
      this.unwatchDelegation,
      this.unwatchFooter,
      this.unwatchApprovals,
      this.closePane,
      () => this.options.widget.onOpen(undefined),
      () => this.options.widget.onRosterUpdate?.(undefined),
      this.clearHostWidget,
    ];
    // Detach first: failed host cleanup and already-queued callbacks cannot
    // reopen a panel or keep the old UI binding alive through this coordinator.
    this.host = undefined;
    this.tui = undefined;
    this.clearHostWidget = undefined;
    this.unwatchApprovals = undefined;
    this.delegation = undefined;
    this.delegationPanel = undefined;
    this.cancelDelegationSave = undefined;
    this.unwatchDelegation = undefined;
    this.unwatchFooter = undefined;
    this.closePane = undefined;
    this.agentsPanel = undefined;
    this.paneFloats = false;
    this.selectedAgentId = "";
    this.runsSource = undefined;
    this.pendingRuns = undefined;
    this.paneDraft = undefined;
    this.yielding.end();
    if (this.yieldTimer) {
      clearTimeout(this.yieldTimer);
      this.yieldTimer = undefined;
    }
    for (const cleanup of cleanups) {
      // This synchronous teardown owns the captured host, even after detaching
      // callbacks. Report its cleanup failure without reviving retired input.
      try {
        cleanup?.();
      } catch (error) {
        this.reportPanelError(error, ctx);
      }
    }
  }

  /** A projection can get ahead of the next roster update. Keep the Runs
   * return hint current without projecting every Agent on each list paint. */
  private agents(presentation = false): AgentDetailSource[] {
    const { widget } = this.options;
    const snapshot = presentation ? widget.presentationAgents?.() : undefined;
    const agents = snapshot ?? widget.agents();
    this.hasAgents = agents.length > 0;
    return agents;
  }

  private async openAgentsPanel(agent_id?: string, resume?: PendingRuns): Promise<void> {
    if (this.closePane || !this.options.ready() || !this.host) return;
    const ctx = this.host;
    if (this.inputBlocked(this.tui)) return;
    const agents = this.agents();
    let requestedRuns = resume;
    if (!agents.length && !requestedRuns) {
      if (!this.runsSource?.reader.listRuns().length) {
        discardDisplayResult(ctx.ui.notify("No agents are available to inspect.", "info"));
        return;
      }
      requestedRuns = "direct";
    }
    const floatingTui = this.floatingTui();
    if (ctx.mode !== "tui" || (!floatingTui && typeof ctx.ui.custom !== "function")) {
      discardDisplayResult(ctx.ui.notify("The Agents panel needs the interactive TUI.", "warning"));
      return;
    }
    // A new opening supersedes an older permission-reopen intent. Otherwise
    // its timer could resurrect this pane after the user has already closed it.
    if (this.yieldTimer) {
      clearTimeout(this.yieldTimer);
      this.yieldTimer = undefined;
    }
    this.pendingRuns = requestedRuns;
    let keepDraft: boolean | undefined;
    const request = new PaneRequest(() => {
      // Latch the cause of this attempt's first close, not the approval state
      // when its asynchronous teardown runs. Host teardown can bypass close.
      keepDraft ??= this.yielding.active;
      if (keepDraft && this.host === ctx && this.agentsPanel)
        this.pendingRuns = this.agentsPanel.runsView;
    });
    this.closePane = request.close;
    const floating = floatingTui !== undefined;
    this.paneFloats = floating;
    const ownsMount = () => this.host === ctx && this.closePane === request.close;
    const mounts = createTranscriptMounts<TranscriptContent>();
    let currentAgents = new Map<string, AgentDetailSource>();
    try {
      let markdownTheme = getMarkdownTheme();
      this.selectedAgentId =
        requestedRuns === "direct" ? "" : (agent_id ?? agents[0]?.agent_id ?? "");
      // Opening another Agent supersedes a permission-yield restore, even if
      // that restore's deferred mount has not run yet.
      if (this.paneDraft && this.paneDraft.target.agent_id !== this.selectedAgentId)
        this.paneDraft = undefined;
      const build = (tui: TUI, theme: PaneTheme, keybindings: HostKeys, done: () => void) => {
        if (!ownsMount()) {
          done();
          return;
        }
        if (!request.mount(done, this.yielding, this.dialogs())) return;
        // The SDK's public colors getter returns a frozen palette generation,
        // replaced on theme/terminal-color changes even though its Theme Proxy
        // is stable. Structural hosts without that capability stay conservative.
        const paletteGeneration = () => {
          const colors = theme.colors;
          return colors && typeof colors === "object" && Object.isFrozen(colors)
            ? colors
            : undefined;
        };
        let palette = paletteGeneration();
        // A retired pane is silent. A current but blocked one explains the refusal.
        const ownsPane = (): boolean => ownsMount() && this.agentsPanel === pane && pane.isOpen();
        const available = (failure: "Message not sent" | "Stop unavailable"): boolean => {
          if (!this.options.ready())
            this.panelNotice(`${failure}: delegation is not open.`, "warning", ctx);
          else if (!mountable(this.yielding, this.approvals.pending))
            this.panelNotice(`${failure} while a permission dialog is active.`, "warning", ctx);
          else return true;
          return false;
        };
        // A failed refresh cannot undo an admitted command or invite a retry.
        const refreshWarning = (): string => {
          try {
            this.options.widget.wake();
            return "";
          } catch {
            return "; display refresh failed";
          }
        };
        const pane = new AgentsPanel({
          tui,
          theme,
          done: request.close,
          initialAgentId: this.selectedAgentId,
          runsSource: this.runsSource,
          resumeRunsView: this.pendingRuns === "direct" ? undefined : this.pendingRuns,
          hasAgents:
            typeof this.options.widget.onRosterUpdate === "function"
              ? () => this.hasAgents
              : undefined,
          snapshot: () => {
            const agents = this.agents(true);
            currentAgents = new Map(agents.map((agent) => [agent.agent_id, agent]));
            mounts.dropAbsent(currentAgents);
            return agents.map(detailEntry);
          },
          retainTranscripts: (ids) => {
            for (const id of currentAgents.keys()) if (!ids.has(id)) currentAgents.delete(id);
            mounts.dropAbsent(ids);
          },
          freshSnapshot: () => this.agents().map(detailEntry),
          revision: () => this.options.widget.presentationVersion?.(),
          // Pi can still hit the old frame before it reports the prompt.
          // A docked pane itself occupies the editor's dialog slot.
          visible: () =>
            ownsMount() &&
            mountable(this.yielding, this.dialogs()) &&
            (!floating || !dialogHasKeyboard(tui)),
          readRetainedResult: this.options.readRetainedResult,
          invalidate: () => {
            const next = paletteGeneration();
            if (!next || next !== palette) {
              // Native components also retain literal ANSI/default-style prefixes;
              // dynamic Markdown callbacks alone cannot repair a palette change.
              markdownTheme = getMarkdownTheme();
              mounts.each((content) => content.setTheme(markdownTheme));
            } else {
              mounts.each((content) => content.invalidateLayout());
            }
            palette = next;
          },
          transcript: (id) => {
            const agent = currentAgents.get(id);
            if (!agent) return undefined;
            const existing = mounts.current(id, agent.cwd);
            if (existing) return existing;
            const cache = createTranscriptMessageCache();
            const content = new TranscriptContent({
              tui,
              cwd: agent.cwd,
              markdownTheme,
              theme,
              source: {
                messages: () => cache.messages(currentAgents.get(id)),
                inFlight: () => currentAgents.get(id)?.inFlight(),
                toolDefinition: (name) => currentAgents.get(id)?.toolRenderers?.(name),
                toolRenderersRevision: () => currentAgents.get(id)?.toolRenderersRevision?.(),
                // Forwarded lazily from the current projection, so a retained
                // pane reads the origin of the exact message it renders.
                inputOrigin: (message) => currentAgents.get(id)?.inputOrigin?.(message),
              },
            });
            mounts.remember(id, agent.cwd, content);
            return content;
          },
          onSelect: (id) => {
            if (!ownsMount() || keepDraft !== undefined) return;
            if (this.selectedAgentId !== id) this.paneDraft = undefined;
            this.selectedAgentId = id;
          },
          ...(this.options.steerRun
            ? {
                draft: this.paneDraft,
                onDraft: (draft: DetailDraft | undefined) => {
                  if (ownsMount() && keepDraft === undefined) this.paneDraft = draft;
                },
                onSteer: (run_id: string, message: string): boolean => {
                  if (!ownsPane()) return false;
                  try {
                    if (!available("Message not sent")) return false;
                    try {
                      this.options.steerRun!(run_id, message);
                    } catch (error) {
                      this.panelNotice(steerFailure(error), "warning", ctx);
                      return false;
                    }
                    if (!ownsMount()) return true;
                    const warning = refreshWarning();
                    this.panelNotice(
                      `Message queued for the Agent's next input opportunity; delivery is not confirmed${warning}`,
                      warning ? "warning" : "info",
                      ctx,
                    );
                    return true;
                  } catch (error) {
                    this.observePanelError(error, ctx);
                    return true; // Admitted above or unknowable: never invite a resend.
                  }
                },
              }
            : {}),
          ...(this.options.stopRun
            ? {
                onStop: (run_id: string) => {
                  if (!ownsPane()) return;
                  try {
                    if (!available("Stop unavailable")) return;
                    let result: UserStopResult;
                    try {
                      result = this.options.stopRun!(run_id);
                    } catch (error) {
                      this.panelNotice(`Stop request failed: ${String(error)}`, "error", ctx);
                      return;
                    }
                    if (!ownsMount()) return;
                    const refresh = refreshWarning();
                    const message =
                      result.result === "already_terminal"
                        ? "Task already finished; no stop needed"
                        : result.result === "already_exited"
                          ? "Task execution already exited; no stop needed"
                          : result.already_stopping
                            ? "Stop already requested; still stopping"
                            : "Stop requested";
                    const warnings = result.warnings?.length
                      ? `; ${result.warnings.join("; ")}`
                      : "";
                    this.panelNotice(
                      `${message}${refresh}${warnings}`,
                      refresh || result.warnings?.length ? "warning" : "info",
                      ctx,
                    );
                  } catch (error) {
                    this.observePanelError(error, ctx);
                  }
                },
              }
            : {}),
          frame: floating,
          centeredResize: floating,
          // Structural hosts may pass no keybinding registry at all; the
          // pane's own T binding must keep working without one.
          expandToolsKey: (data) =>
            !!keybindings &&
            typeof keybindings.matches === "function" &&
            keybindings.matches(data, "app.tools.expand"),
        });
        if (ownsMount() && keepDraft === undefined) {
          this.agentsPanel = pane;
          this.pendingRuns = undefined;
        }
        return request.own(pane);
      };
      if (floatingTui) {
        const theme = ctx.ui.theme;
        await this.floatPane(floatingTui, (done) =>
          build(floatingTui, theme, getKeybindings(), done),
        );
      } else {
        this.dockedSpan = request;
        await ctx.ui.custom<void>(
          (tui, theme, keybindings, done) =>
            build(tui, theme, keybindings, () => done(undefined)) ?? inert(),
          { overlay: false },
        );
      }
    } finally {
      if (this.dockedSpan === request) this.dockedSpan = undefined;
      try {
        request.dispose();
      } catch (error) {
        this.observePanelError(error, ctx);
      }
      mounts.disposeEach((error) => this.observePanelError(error, ctx));
      if (ownsMount()) {
        if (!keepDraft) {
          this.paneDraft = undefined;
          this.pendingRuns = undefined;
        }
        this.closePane = undefined;
        this.agentsPanel = undefined;
        this.paneFloats = false;
        if (this.options.ready() && !this.dialogs()) this.yieldHandlers.onIdle();
      }
    }
  }

  /** Widget refreshes run outside painting, including after release while the
   * terminal is too narrow to render the pane. Permission UI retains priority;
   * its idle notification retries an empty pane that stepped aside. */
  private closeAgentsPanelIfEmpty(): void {
    if (!this.host || !this.closePane || this.dialogs()) return;
    if (this.pendingRuns || this.agentsPanel?.runsView) return;
    try {
      if (!this.agents().length) this.closePane?.();
    } catch (error) {
      this.observePanelError(error);
    }
  }

  /**
   * Show the floating pane on the renderer itself. Through `ui.custom` it
   * would be Pi's prompt span, and Pi reports no dialog opened inside one, so
   * the pane could not step aside for it. Settles when `build`'s `done` runs.
   */
  private floatPane(tui: TUI, build: (done: () => void) => AgentsPanel | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let handle: OverlayHandle | undefined;
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        try {
          handle?.hide();
        } finally {
          resolve();
        }
      };
      try {
        const pane = build(done);
        if (!pane || settled) return done();
        // Pi reads these dimensions on every paint, including after a resize.
        const placement = centeredPanelOptions(() => pane.resize, {
          get width() {
            return floatingPaneWidth(tui.terminal.columns);
          },
          minWidth: FLOATING_PANEL_MIN_WIDTH,
          maxHeight: `${FLOATING_PANEL_HEIGHT_PCT}%`,
        });
        handle = mountOverlay(tui, pane, placement);
        // A close while Pi focused the overlay leaves it settled but shown.
        if (settled) handle.hide();
        else if (this.agentsPanel === pane && pane.isOpen()) pane.attachBackdrop(handle);
      } catch (error) {
        if (settled) {
          // Closed already; a failed removal is the only thing left to say.
          this.observePanelError(error);
          return;
        }
        settled = true;
        try {
          handle?.hide();
        } finally {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }
    });
  }

  private mount(agent_id?: string, resume?: PendingRuns): Promise<void> {
    // Shortcut callers return this to Pi, including synchronous notification failures.
    return this.openAgentsPanel(agent_id, resume).catch((error: unknown) => {
      discardDisplayResult(
        this.host?.ui.notify(`The Agents panel could not open: ${String(error)}`, "error"),
      );
    });
  }

  /** Last observer at mouse/timer boundaries, which have no Promise consumer.
   * Formatting and notification are both fallible; nothing may escape here. */
  private panelNotice(message: string, kind: "info" | "warning" | "error", ctx = this.host): void {
    if (ctx !== this.host) return;
    observeDisplay(() => ctx?.ui.notify(message, kind));
  }

  private observePanelError(error: unknown, ctx = this.host): void {
    if (ctx !== this.host) return;
    this.reportPanelError(error, ctx);
  }

  private reportPanelError(error: unknown, ctx = this.host): void {
    observeDisplay(() => ctx?.ui.notify(`Steward panel failed: ${String(error)}`, "error"));
  }

  private readonly rosterInputRevision = (): number | null =>
    this.inputBlocked(this.floatingTui()) ? null : this.dialogEpoch;

  private async activateFromWidget(agent_id: string): Promise<void> {
    if (this.closePane && agent_id) {
      // A pane that stepped aside for a dialog keeps its Agent and draft.
      if (this.rosterInputRevision() === null) return;
      // A normal centered backdrop click is consumed before it reaches the
      // roster. If a row callback does arrive, the current row closes outright
      // and another row selects it; either action discards the previous draft.
      this.paneDraft = undefined;
      if (this.agentsPanel) this.agentsPanel.activate(agent_id);
      else if (!this.pendingRuns && agent_id === this.selectedAgentId) this.closePane?.();
      else {
        this.pendingRuns = undefined;
        this.selectedAgentId = agent_id;
      }
      return;
    }
    await this.mount(agent_id);
  }
}
