import {
  MAX_OPEN_APPROVALS,
  observeApprovalUi,
  type ApprovalSnapshot,
} from "../../../src/shared/ui-prompt-observer.mjs";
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
type ApprovalBus = Parameters<typeof observeApprovalUi>[0];

export interface ApprovalHandlers {
  /** A dialog is about to be shown: release anything holding the prompt queue. */
  onPrompt(): void;
  /** All reported approval spans have closed. This says nothing about decisions. */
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

/** Read live state again after teardown: a second dialog can arrive before reopen. */
export interface YieldHost {
  /** The pane floats: Joinery steps it aside for a dialog. */
  floating(): boolean;
  /** Includes an opening request still waiting in the prompt queue. */
  open(): boolean;
  /** Cancels an opening request or settles a mounted pane's `ui.custom`. */
  close(): (() => void) | undefined;
  /** Holds on reopening, including pending dialogs not yet on screen. */
  pending(): number;
  /** Build the docked pane again. */
  reopen(): void;
  /** Run after the closing mount's teardown. */
  defer(task: () => void): void;
}
/**
 * May the pane mount right now?
 *
 * `showExtensionCustom` clears the editor container without settling what was
 * in it, so mounting over a live permission dialog abandons that ask -- which
 * a forwarding integration may record as a denial. Even with no pending
 * dialogs, a docked pane may still be tearing down after yielding.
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
  /** Tracked open spans on this session, including dialogs still in the queue. */
  private readonly shown = new Set<string>();
  #saturated = false;
  constructor(private readonly handlers: ApprovalHandlers) {}
  get saturated(): boolean {
    return this.#saturated;
  }
  get pending(): number {
    return this.shown.size + (this.saturated ? 1 : 0);
  }
  /** Observe spans for the session that displays the dialog, even when another
   * session requested the action. Spans for any other session are ignored.
   * Restore the same hold even if tracking overflowed before binding. */
  bind(
    bus: ApprovalBus,
    sessionId: () => string | undefined,
    initial?: ApprovalSnapshot,
  ): () => void {
    if (initial) {
      this.#saturated = initial.saturated;
      for (const id of initial.ids) this.shown.add(id);
    }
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
        this.#saturated = false;
      }
    };
  }
  private prompt(requestId: string): void {
    if (this.shown.has(requestId)) return;
    if (this.shown.size < MAX_OPEN_APPROVALS) this.shown.add(requestId);
    else this.#saturated = true;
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
