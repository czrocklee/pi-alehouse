import { observeApprovalUi } from "../../../src/shared/ui-prompt-observer.mjs";
import { OverlayRequest } from "./overlay-request.ts";

/**
 * Watches `pi-alehouse:shared:approval-ui:v1` spans so the detail pane can get out of the
 * way of an approval dialog on this session. A docked pane holds Pi's prompt
 * queue, and mounting over a dialog abandons its ask, which a forwarding
 * permission integration may record as a denial.
 *
 * Two facts this file depends on and cannot check:
 * - An integration emits `open` synchronously, immediately before it shows the
 *   dialog, so a pane that closes here leaves the queue free for the ask.
 * - A span carries no decision, and an integration may never send `close`.
 *   Payloads are read defensively: a watcher that threw inside a bus handler
 *   would break the dialog it exists to protect.
 */
/** At most this many simultaneous open dialog IDs are tracked. Beyond that the
 * pane stays out of the way until this session ends. */
export const MAX_OPEN_APPROVALS = 128;
type ApprovalBus = Parameters<typeof observeApprovalUi>[0];

export interface ApprovalHandlers {
  /** A dialog is about to be shown: release anything holding the prompt queue. */
  onPrompt(): void;
  /** Every shown ask has been decided or its UI operation has settled. */
  onIdle(): void;
}
/**
 * A docked detail pane that closed to make way for an approval dialog, kept
 * across the close itself.
 *
 * Docked, the pane holds Pi's prompt queue, so it is torn down outright -- and
 * `done()` settles `ui.custom` on a microtask, so the mount's own cleanup runs
 * long before the user answers the dialog. An intent that cleanup cleared would
 * always be gone by the time the decision arrives, and the pane would never
 * come back. Keeping it here, where only `end()` clears it, survives that race.
 * A floating pane needs none of this: Joinery steps it aside for the dialog.
 */
export class PaneYield {
  private closed = false;
  /** True while the pane is out of the way. */
  get active(): boolean {
    return this.closed;
  }
  /** Claim the yield. False when the pane has already closed for one, so the
   * second ask of a batch does not close anything twice. */
  begin(): boolean {
    if (this.closed) return false;
    this.closed = true;
    return true;
  }
  /** Consume it: whether the pane had closed to make way. */
  end(): boolean {
    const was = this.closed;
    this.closed = false;
    return was;
  }
}

/**
 * Everything the yield protocol touches, so the protocol itself can live in one
 * function instead of being spelled out at the call site and then again, from
 * memory, in a test. Every member is read at handler time, never captured.
 */
export interface YieldHost {
  /** The pane floats: Joinery steps it aside for a dialog. */
  floating(): boolean;
  /** Includes an opening request still waiting in the prompt queue. */
  open(): boolean;
  /** Cancels an opening request or settles a mounted pane's `ui.custom`. */
  close(): (() => void) | undefined;
  /** How many asks are on screen right now. */
  pending(): number;
  /** Build the docked pane again. */
  reopen(): void;
  /** Run this past the closing mount's own teardown -- `setTimeout(_, 0)` in
   * production, whatever a test can drive by hand. */
  defer(task: () => void): void;
}
/**
 * May the pane mount right now?
 *
 * `showExtensionCustom` clears the editor container without settling what was
 * in it, so mounting over a live permission dialog abandons that ask -- which
 * the forwarding path turns into a denial written back to the child. `pending`
 * is an ask on screen; an active yield is the window after a docked pane has
 * closed to step aside but before the decision lands, where nothing is on
 * screen yet and the dialog is still coming.
 */
export const mountable = (yielding: PaneYield, pending: number): boolean =>
  !yielding.active && !pending;

/** One mount attempt for the detail pane: a docked `ui.custom` or a floating
 * overlay. See `OverlayRequest` for the settlement contract. */
export class PaneRequest extends OverlayRequest {
  constructor(beforeSettle: () => void = () => {}) {
    super(beforeSettle);
  }

  mount(done: () => void, yielding: PaneYield, pending: number): boolean {
    // An ask that landed while this attempt was queued must find the prompt
    // queue free, so re-arm the yield before settling empty-handed.
    return this.attach(done, !mountable(yielding, pending), () => {
      if (pending) yielding.begin();
    });
  }
}

/**
 * How a docked pane steps out of a permission dialog's way and comes back.
 *
 * Docked, it holds the Pi prompt queue, so it must close outright -- and
 * reopening is deferred, because `done()` settles `ui.custom` on a microtask
 * and the mount's own teardown has to finish first. A fresh ask landing in that
 * gap re-arms the yield rather than reopening over it, which would hold the
 * queue again. A floating pane stays: Joinery steps it aside.
 */
export const paneYieldHandlers = (yielding: PaneYield, host: YieldHost): ApprovalHandlers => ({
  onPrompt: () => {
    if (host.floating()) return;
    const close = host.close();
    if (close && yielding.begin()) close();
  },
  onIdle: () => {
    // A queued attempt may outlive even the decision. Do not consume its
    // reopen intent until its own finally has run; that teardown calls us again.
    if (yielding.active && host.open()) return;
    if (!yielding.end()) return;
    host.defer(() => {
      if (!mountable(yielding, host.pending())) {
        yielding.begin();
        return;
      }
      host.reopen();
    });
  },
});

export class ApprovalWatch {
  /** Dialogs shown on this session whose span has not closed, by request ID. */
  private readonly shown = new Set<string>();
  private saturated = false;
  constructor(private readonly handlers: ApprovalHandlers) {}
  get pending(): number {
    return this.shown.size + (this.saturated ? 1 : 0);
  }
  /** Observe spans for the session that displays the dialog, even when another
   * session requested the action. Spans for any other session are ignored.
   * `open`: the dialogs already open on it, which count as pending. */
  bind(
    bus: ApprovalBus,
    sessionId: () => string | undefined,
    open: readonly string[] = [],
  ): () => void {
    for (const requestId of open)
      if (this.shown.size < MAX_OPEN_APPROVALS) this.shown.add(requestId);
      else this.saturated = true;
    const off = observeApprovalUi(bus, sessionId, (phase, requestId) =>
      phase === "open" ? this.prompt(requestId) : this.complete(requestId),
    );
    // Forgetting the dialogs too: unbound, no close can ever arrive to clear
    // them, and a watch that still reports `pending` would refuse every mount
    // for the rest of the process.
    return () => {
      try {
        off();
      } finally {
        this.shown.clear();
        this.saturated = false;
      }
    };
  }
  private prompt(requestId: string): void {
    if (this.shown.has(requestId)) return;
    if (this.shown.size < MAX_OPEN_APPROVALS) this.shown.add(requestId);
    else this.saturated = true;
    // A throwing observer must not take the dialog down with it.
    try {
      this.handlers.onPrompt();
    } catch {
      /* the dialog still shows */
    }
  }
  private complete(requestId: string): void {
    // Only a dialog seen opening can end a yield; `close` is not a decision.
    if (!this.shown.delete(requestId) || this.pending > 0) return;
    try {
      this.handlers.onIdle();
    } catch {
      /* nothing left to release */
    }
  }
}
