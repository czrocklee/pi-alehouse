import {
  getMarkdownTheme,
  type EventBus,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  getKeybindings,
  matchesKey,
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
import {
  DetailPane,
  FLOATING_PANE_HEIGHT_PCT,
  FLOATING_PANE_MIN_WIDTH,
  type DetailDraft,
  type DetailInput,
  type DetailPaneOptions,
} from "./agent-detail.ts";
import { SubagentsWidget, type AgentDetail } from "./subagents-widget.ts";
import {
  ApprovalWatch,
  mountable,
  PaneRequest,
  PaneYield,
  paneYieldHandlers,
} from "./permission-dialog-yield.ts";
import { createTranscriptMessageCache, createTranscriptMounts } from "./detail-transcript-cache.ts";
import type { DelegationSave, DelegationSaveReceipt } from "../runtime/delegation-save.ts";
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
            ? `the message is empty or longer than ${USER_STEER_MAX_UNITS} characters`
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
  /** Whether this session's Owner is open; a closed one opens no pane and sends nothing. */
  ready(): boolean;
  readRetainedResult?: DetailPaneOptions["readRetainedResult"];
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
/** The host's key registry, if any: Pi passes one to `ui.custom` and registers
 * the same one with pi-tui for components it mounts itself. */
type HostKeys = { matches(data: string, binding: string): boolean } | null | undefined;
const inert = (): Component => ({ render: () => [], invalidate() {} });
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
  private detailPane: DetailPane | undefined;
  /** The pane floats on the fullscreen renderer, where Joinery steps it aside
   * for a dialog; otherwise it docks through ui.custom and must close. */
  private paneFloats = false;
  private readonly yielding = new PaneYield();
  private host: Pick<ExtensionContext, "ui" | "mode" | "sessionManager"> | undefined;
  private hostAttached = false;
  private tui: TUI | undefined;
  private clearHostWidget: (() => void) | undefined;
  private paneAgent: string | undefined;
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
  private delegationPanel: { handle: PanelHandle; panel: DelegationPanel } | undefined;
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
      close: () => (this.detailPane?.isOpen() === false ? undefined : this.closePane),
      pending: () => this.dialogs(),
      reopen: () => {
        // A permission yield is not a new user request. If the last Agent left
        // while the dialog was open, there is no pane to restore or announce.
        if (this.options.widget.agents().length)
          this.mount(this.paneAgent).catch((error: unknown) => this.observeDetailError(error));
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
            this.observeDetailError(error);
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
        this.observeDetailError(error);
      }
    });
    options.pi.registerShortcut("alt+a", {
      description: "Open the Agents detail pane",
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
    if (this.delegationPanel) this.delegationPanel.handle.close();
    else this.openDelegation(ctx);
  }

  /** Open the Delegation panel unless it is already open. Returns whether it
   * is open; otherwise explains why, unless `quiet`. */
  openDelegation(
    ctx: Pick<ExtensionContext, "ui"> | undefined = this.host,
    quiet = false,
  ): boolean {
    if (this.delegationPanel) return true;
    const notice = (message: string) => {
      if (!quiet) observeDisplay(() => ctx?.ui.notify(message, "info"));
    };
    const host = this.host;
    const delegation = this.delegation;
    if (!host || !delegation || !this.options.ready()) {
      notice(
        "Delegation is not open in this session; run /alehouse-delegation settings for its settings.",
      );
      return false;
    }
    const tui = this.floatingTui();
    if (!tui) {
      notice("The Delegation panel needs fullscreen Pi. Use /alehouse-delegation <on|off|name>.");
      return false;
    }
    if (dialogHasKeyboard(tui) || !mountable(this.yielding, this.dialogs())) {
      notice("Answer the open dialog first.");
      return false;
    }
    const { source, save } = delegation;
    const blocked = () =>
      this.host !== host ||
      this.delegationPanel?.handle !== handle ||
      !this.options.ready() ||
      dialogHasKeyboard(tui) ||
      !mountable(this.yielding, this.dialogs());
    const panel = new DelegationPanel(
      source,
      save && canReviewDelegationSave(tui)
        ? (scope) =>
            this.reviewDelegationSave(tui, save, scope, blocked, (message, level) =>
              this.detailNotice(message, level, host),
            )
        : undefined,
    );
    // Docked: the conversation stays in view while the mode and its guideline change.
    const handle: PanelHandle = openDockedPanel(tui, host.ui.theme, {
      title: "Delegation",
      width: 84,
      footer: "Esc close · changes apply now, for this session",
      renderBody: (width, rows) => panel.render(width, rows),
      handleInput: (data, paintedBodyRows) => {
        // Pi runs extension shortcuts from its editor only: Alt+S here closes as it opened.
        if (matchesKey(data, "alt+s")) handle.close();
        else if (blocked()) panel.cancelGesture();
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
        if (this.delegationPanel?.handle !== handle) return;
        this.delegationPanel = undefined;
        this.cancelDelegationSave?.();
      },
      onError: (error) => this.observeDetailError(error, host),
    });
    this.delegationPanel = { handle, panel };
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
  attachHost(ctx: Pick<ExtensionContext, "ui" | "mode" | "sessionManager">, bus: EventBus): void {
    // One coordinator belongs to one host lifetime, even after disposal. Reject
    // before changing widget callbacks or orphaning the previous subscriptions.
    if (this.hostAttached) throw new Error("PANEL_HOST_ALREADY_ATTACHED");
    this.hostAttached = true;
    this.host = ctx;
    this.options.widget.onOpen((agent_id) => {
      this.activateFromWidget(agent_id).catch((error: unknown) => this.observeDetailError(error));
    });
    this.options.widget.onRosterUpdate?.((count) => {
      if (!count) this.closeEmptyDetail();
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
        this.observeDetailError(error, ctx);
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
              this.observeDetailError(error, ctx);
            }
          };
        },
      },
      () => ctx.sessionManager.getSessionId(),
      // Dialogs already open when this host binds, from Pi's load on.
      this.openApprovals.open(ownSession()),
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
        return { render: () => [], invalidate() {} };
      });
      discardDisplayResult(result);
    }
  }

  /** A dialog is coming or has the keyboard. Joinery steps the Delegation
   * panel and a floating pane aside for it; a docked pane closes. An armed
   * Stop or close hover does not survive it. */
  private yieldToDialog(): void {
    this.cancelDelegationSave?.("interrupted");
    // Approval spans can start and end without Pi moving the keyboard.
    if (this.delegationPanel?.panel.cancelGesture())
      observeDisplay(() => this.tui?.requestRender());
    this.detailPane?.resetStopInteraction();
    this.detailPane?.resetCloseHover();
    this.yieldHandlers.onPrompt();
  }

  /** Every dialog is gone: Agent Detail comes back, or closes if empty. */
  private dialogsIdle(): void {
    this.yieldHandlers.onIdle();
    this.closeEmptyDetail();
  }

  /** A Pi prompt span other than the docked pane's own. Just after the docked
   * pane closes, its span counts until Pi reports the end. */
  private piDialog(): boolean {
    return this.sdkPrompts.held && !this.dockedSpan;
  }

  /** Dialogs on screen besides the docked pane: approval asks, plus one for
   * a Pi dialog. */
  private dialogs(): number {
    return this.approvals.pending + (this.piDialog() ? 1 : 0);
  }

  /** The renderer Agent Detail floats on and the Delegation panel opens on:
   * the captured fullscreen TUI. Without one, Agent Detail docks. */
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
      () => delegationPanel?.handle.close(),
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
    this.detailPane = undefined;
    this.paneFloats = false;
    this.paneAgent = undefined;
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
        this.reportDetailError(error, ctx);
      }
    }
  }

  private async openDetail(agent_id?: string): Promise<void> {
    if (this.closePane || !this.options.ready() || !this.host) return;
    const ctx = this.host;
    if ((this.tui && dialogHasKeyboard(this.tui)) || !mountable(this.yielding, this.dialogs()))
      return;
    const agents = this.options.widget.agents();
    if (!agents.length) {
      discardDisplayResult(ctx.ui.notify("No agents are available to inspect.", "info"));
      return;
    }
    const floatingTui = this.floatingTui();
    if (ctx.mode !== "tui" || (!floatingTui && typeof ctx.ui.custom !== "function")) {
      discardDisplayResult(
        ctx.ui.notify("The agent detail pane needs the interactive TUI.", "warning"),
      );
      return;
    }
    // A new opening supersedes an older permission-reopen intent. Otherwise
    // its timer could resurrect this pane after the user has already closed it.
    if (this.yieldTimer) {
      clearTimeout(this.yieldTimer);
      this.yieldTimer = undefined;
    }
    let keepDraft: boolean | undefined;
    const request = new PaneRequest(() => {
      // Latch the cause of this attempt's first close, not the approval state
      // when its asynchronous teardown runs. Host teardown can bypass close.
      keepDraft ??= this.yielding.active;
    });
    this.closePane = request.close;
    this.paneFloats = floatingTui !== undefined;
    const ownsMount = () => this.host === ctx && this.closePane === request.close;
    const mounts = createTranscriptMounts<TranscriptContent>();
    let currentAgents = new Map<string, AgentDetail>();
    // Keep live getters on the options object: Pi calls the options factory
    // only at mount but reads this object's dimensions on every paint.
    let paneColumns: (() => number) | undefined;
    let mountedPane: DetailPane | undefined;
    try {
      const floating = floatingTui !== undefined;
      let markdownTheme = getMarkdownTheme();
      this.paneAgent = agent_id ?? agents[0]!.agent_id;
      // Opening another Agent supersedes a permission-yield restore, even if
      // that restore's deferred mount has not run yet.
      if (this.paneDraft && this.paneDraft.target.agent_id !== this.paneAgent)
        this.paneDraft = undefined;
      const build = (tui: TUI, theme: PaneTheme, keybindings: HostKeys, done: () => void) => {
        if (!ownsMount()) {
          done();
          return inert();
        }
        paneColumns = () => tui.terminal.columns;
        if (!request.mount(done, this.yielding, this.dialogs())) return inert();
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
        const pane = new DetailPane({
          tui,
          theme,
          done: request.close,
          initial: this.paneAgent!,
          snapshot: () => {
            const agents =
              this.options.widget.presentationAgents?.() ?? this.options.widget.agents();
            currentAgents = new Map(agents.map((agent) => [agent.agent_id, agent]));
            mounts.dropAbsent(new Set(currentAgents.keys()));
            return agents.map((agent) => ({
              agent_id: agent.agent_id,
              input: { view: agent.view, live: agent.live } satisfies DetailInput,
            }));
          },
          freshSnapshot: () =>
            this.options.widget.agents().map((agent) => ({
              agent_id: agent.agent_id,
              input: { view: agent.view, live: agent.live } satisfies DetailInput,
            })),
          revision: () => this.options.widget.presentationVersion?.(),
          visible: () => ownsMount() && mountable(this.yielding, this.dialogs()),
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
            if (this.paneAgent !== id) this.paneDraft = undefined;
            this.paneAgent = id;
          },
          ...(this.options.steerRun
            ? {
                draft: this.paneDraft,
                onDraft: (draft: DetailDraft | undefined) => {
                  if (ownsMount() && keepDraft === undefined) this.paneDraft = draft;
                },
                onSteer: (run_id: string, message: string): boolean => {
                  // Same retirement rule as Stop: a superseded pane sends nothing.
                  if (
                    this.host !== ctx ||
                    this.closePane !== request.close ||
                    this.detailPane !== pane ||
                    !pane.isOpen()
                  )
                    return false;
                  try {
                    if (!this.options.ready()) {
                      this.detailNotice(
                        "Message not sent: delegation is not open.",
                        "warning",
                        ctx,
                      );
                      return false;
                    }
                    if (!mountable(this.yielding, this.approvals.pending)) {
                      this.detailNotice(
                        "Message not sent while a permission dialog is active.",
                        "warning",
                        ctx,
                      );
                      return false;
                    }
                    try {
                      this.options.steerRun!(run_id, message);
                    } catch (error) {
                      this.detailNotice(steerFailure(error), "warning", ctx);
                      return false;
                    }
                    // Admission cannot be undone or retried by a display failure.
                    if (this.host !== ctx || this.closePane !== request.close) return true;
                    let refreshFailed = false;
                    try {
                      this.options.widget.wake();
                    } catch {
                      refreshFailed = true;
                    }
                    this.detailNotice(
                      "Message queued for the Agent's next input opportunity; delivery is not confirmed" +
                        (refreshFailed ? "; display refresh failed" : ""),
                      refreshFailed ? "warning" : "info",
                      ctx,
                    );
                    return true;
                  } catch (error) {
                    this.observeDetailError(error, ctx);
                    return true; // Admitted above or unknowable: never invite a resend.
                  }
                },
              }
            : {}),
          ...(this.options.stopRun
            ? {
                onStop: (run_id: string) => {
                  // Retired callbacks are inert, including their notifications. A
                  // current but blocked action instead explains why it did nothing.
                  if (
                    this.host !== ctx ||
                    this.closePane !== request.close ||
                    this.detailPane !== pane ||
                    !pane.isOpen()
                  )
                    return;
                  try {
                    if (!this.options.ready()) {
                      this.detailNotice(
                        "Stop unavailable: delegation is not open.",
                        "warning",
                        ctx,
                      );
                      return;
                    }
                    if (!mountable(this.yielding, this.approvals.pending)) {
                      this.detailNotice(
                        "Stop unavailable while a permission dialog is active.",
                        "warning",
                        ctx,
                      );
                      return;
                    }
                    let result: UserStopResult;
                    try {
                      result = this.options.stopRun!(run_id);
                    } catch (error) {
                      this.detailNotice(`Stop request failed: ${String(error)}`, "error", ctx);
                      return;
                    }
                    // Acceptance cannot be undone or retried by a display failure.
                    if (this.host !== ctx || this.closePane !== request.close) return;
                    let refreshFailed = false;
                    try {
                      this.options.widget.wake();
                    } catch {
                      refreshFailed = true;
                    }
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
                    this.detailNotice(
                      `${message}${refreshFailed ? "; display refresh failed" : ""}${warnings}`,
                      refreshFailed || result.warnings?.length ? "warning" : "info",
                      ctx,
                    );
                  } catch (error) {
                    this.observeDetailError(error, ctx);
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
        mountedPane = pane;
        if (ownsMount()) this.detailPane = pane;
        return request.own(pane);
      };
      if (floatingTui) {
        await this.floatPane(floatingTui, ctx.ui.theme, build, {
          options: () =>
            centeredPanelOptions(() => mountedPane?.resize, {
              get width() {
                return floatingPaneWidth(paneColumns?.());
              },
              minWidth: FLOATING_PANE_MIN_WIDTH,
              maxHeight: `${FLOATING_PANE_HEIGHT_PCT}%`,
            }),
          placed: (handle) => {
            const pane = this.detailPane;
            if (this.closePane !== request.close || !pane?.isOpen()) return;
            pane.attachBackdrop(handle);
          },
        });
      } else {
        this.dockedSpan = request;
        await ctx.ui.custom<void>(
          (tui, theme, keybindings, done) => build(tui, theme, keybindings, () => done(undefined)),
          { overlay: false },
        );
      }
    } finally {
      if (this.dockedSpan === request) this.dockedSpan = undefined;
      try {
        request.dispose();
      } catch (error) {
        this.observeDetailError(error, ctx);
      }
      mounts.disposeEach((error) => this.observeDetailError(error, ctx));
      if (ownsMount()) {
        if (!keepDraft) this.paneDraft = undefined;
        this.closePane = undefined;
        this.detailPane = undefined;
        this.paneFloats = false;
        if (this.options.ready() && !this.dialogs()) this.yieldHandlers.onIdle();
      }
    }
  }

  /** Widget refreshes run outside painting, including after release while the
   * terminal is too narrow to render the pane. Permission UI retains priority;
   * its idle notification retries an empty pane that stepped aside. */
  private closeEmptyDetail(): void {
    if (!this.host || !this.closePane || this.dialogs()) return;
    try {
      if (!this.options.widget.agents().length) this.closePane?.();
    } catch (error) {
      this.observeDetailError(error);
    }
  }

  /**
   * Show the floating pane on the renderer itself. Through `ui.custom` it
   * would be Pi's prompt span, and Pi reports no dialog opened inside one, so
   * the pane could not step aside for it. Settles when `build`'s `done` runs.
   */
  private floatPane(
    tui: TUI,
    theme: PaneTheme,
    build: (tui: TUI, theme: PaneTheme, keys: HostKeys, done: () => void) => Component,
    overlay: {
      options: () => Parameters<TUI["showOverlay"]>[1];
      placed: (handle: OverlayHandle) => void;
    },
  ): Promise<void> {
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
        const component = build(tui, theme, getKeybindings(), done);
        if (settled) return;
        // A throw after Pi inserted the pane removes that entry, not another.
        // Joinery steps the pane aside while a dialog has the keyboard.
        handle = mountOverlay(tui, component, overlay.options());
        // A close while Pi focused the overlay leaves it settled but shown.
        if (settled) handle.hide();
        else overlay.placed(handle);
      } catch (error) {
        if (settled) {
          // Closed already; a failed removal is the only thing left to say.
          this.observeDetailError(error);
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

  private mount(agent_id?: string): Promise<void> {
    // Shortcut callers return this to Pi, including synchronous notification failures.
    return this.openDetail(agent_id).catch((error: unknown) => {
      discardDisplayResult(
        this.host?.ui.notify(`The agent detail pane could not open: ${String(error)}`, "error"),
      );
    });
  }

  /** Last observer at mouse/timer boundaries, which have no Promise consumer.
   * Formatting and notification are both fallible; nothing may escape here. */
  private detailNotice(message: string, kind: "info" | "warning" | "error", ctx = this.host): void {
    if (ctx !== this.host) return;
    observeDisplay(() => ctx?.ui.notify(message, kind));
  }

  private observeDetailError(error: unknown, ctx = this.host): void {
    if (ctx !== this.host) return;
    this.reportDetailError(error, ctx);
  }

  private reportDetailError(error: unknown, ctx = this.host): void {
    observeDisplay(() => ctx?.ui.notify(`Steward panel failed: ${String(error)}`, "error"));
  }

  private async activateFromWidget(agent_id: string): Promise<void> {
    if (this.closePane && agent_id) {
      // A pane that stepped aside for a dialog keeps its Agent and draft.
      if (!mountable(this.yielding, this.dialogs())) return;
      // A normal centered backdrop click is consumed before it reaches the
      // roster. If a row callback does arrive, the current row closes outright
      // and another row selects it; either action discards the previous draft.
      this.paneDraft = undefined;
      if (this.detailPane) this.detailPane.activate(agent_id);
      else if (agent_id === this.paneAgent) this.closePane?.();
      else this.paneAgent = agent_id;
      return;
    }
    await this.mount(agent_id);
  }
}
