/**
 * One panel attempt, cancellable before its factory has a done handle.
 * A cancelled queued `ui.custom` attempt still dequeues, but settles without building a
 * component. Owns that component from construction, because Pi may close before
 * receiving the object.
 *
 * `beforeSettle` runs once, before the request settles or, for a cancellation
 * that arrives while the attempt is still queued, as soon as it is cancelled.
 * Pi removes the settled overlay by its own handle, so nothing else on screen
 * needs to move.
 */
export class OverlayRequest {
  private cancelled = false;
  private settled = false;
  private notified = false;
  private finish?: () => void;
  private component?: { dispose(): void };

  constructor(private readonly beforeSettle: () => void) {}

  readonly close = (): void => {
    this.cancelled = true;
    try {
      if (this.finish) this.finish();
      else this.notify();
    } finally {
      this.dispose();
    }
  };

  /** Component `dispose` is idempotent: host cleanup and our cleanup can race. */
  own<C extends { dispose(): void }>(component: C): C {
    if (this.cancelled) component.dispose();
    else this.component = component;
    return component;
  }

  private notify(): void {
    if (this.notified) return;
    this.notified = true;
    this.beforeSettle();
  }

  /** Release only the owned component while keeping settlement callbacks live
   * until `done` or `dispose` finishes the request. */
  private disposeComponent(): void {
    const component = this.component;
    this.component = undefined;
    component?.dispose();
  }

  /** Resource cleanup only. Never call a raw UI close after its queue slot was
   * handed on; the queue owns that ordering on failure/timeout. */
  dispose(): void {
    this.cancelled = true;
    this.finish = undefined;
    this.disposeComponent();
  }

  /**
   * Publish the done handle as the factory dequeues. `blocked` asks again, now,
   * the admission question the caller answered before queueing; `onBlocked`
   * runs before the empty settlement so a caller can re-arm whatever it was
   * holding open. Returns false when the caller must return an inert component.
   */
  protected attach(done: () => void, blocked: boolean, onBlocked: () => void): boolean {
    this.finish = () => {
      if (this.settled) return;
      this.settled = true;
      this.notify();
      try {
        this.disposeComponent();
      } finally {
        done();
      }
    };
    if (this.cancelled || blocked) {
      onBlocked();
      this.finish();
      return false;
    }
    return true;
  }
}
