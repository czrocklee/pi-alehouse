import { AsyncLocalStorage } from "node:async_hooks";

interface Entry {
  wire: string;
  literal: string;
}

interface Delivery extends Entry {
  admitted(): boolean;
}

/** Pi clears queues as text, not message objects. Keep a parallel view of
 * steering occurrences using its synchronous queue updates, so even a literal
 * user input identical to an annotated parent input stays distinguishable.
 * No synthetic IDs or normalization go into the queue or model text. */
export class DiscardedSteering {
  private readonly context = new AsyncLocalStorage<{ input?: Delivery }>();
  private entries: Entry[] = [];

  capture(input: Delivery) {
    const scope: { input?: Delivery } = { input };
    return {
      run: <T>(invoke: () => T): T => this.context.run(scope, invoke),
      seal: () => {
        // An SDK task inheriting this async context can outlive the delivery.
        scope.input = undefined;
      },
    };
  }

  observe(next: readonly string[]): void {
    const prior = this.entries;
    const samePrefix = (length: number) => {
      for (let i = 0; i < length; i++) if (prior[i]?.wire !== next[i]) return false;
      return true;
    };
    if (next.length === prior.length + 1 && samePrefix(prior.length)) {
      const wire = next[prior.length]!;
      const scope = this.context.getStore();
      const input = scope?.input;
      if (scope && input?.wire === wire && input.admitted()) {
        scope.input = undefined;
        prior.push({ wire, literal: input.literal });
      } else {
        prior.push({ wire, literal: wire });
      }
      return;
    }
    if (next.length === prior.length && samePrefix(next.length)) return;
    if (next.length === prior.length - 1) {
      // Pi removes the first matching text when a user message starts. Find
      // the earliest deletion consistent with the new queue, including when
      // several adjacent entries have identical wire text.
      let removed = next.length;
      while (removed > 0 && prior[removed]?.wire === next[removed - 1]) removed--;
      if (samePrefix(removed)) {
        prior.splice(removed, 1);
        return;
      }
    }
    // Unknown transition: keep the SDK strings literal rather than guessing.
    this.entries = next.map((wire) => ({ wire, literal: wire }));
  }

  clear(clearQueue: () => { steering: string[]; followUp: string[] }): string[] {
    // clearQueue itself emits a queue update before returning the removed text.
    const before = this.entries.slice();
    const { steering, followUp } = clearQueue();
    // The last boundary check can clear after the Run listener is detached.
    this.entries = [];
    const mapped =
      before.length === steering.length && before.every(({ wire }, i) => wire === steering[i])
        ? before.map(({ literal }) => literal)
        : steering;
    return [...mapped, ...followUp];
  }
}
