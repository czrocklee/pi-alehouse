import { types } from "node:util";
import type { EventBus } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { observeDisplay } from "../presentation/observe-display.ts";
import { graphemes } from "../presentation/plain-text.ts";

const channel = "pi-alehouse:steward:run-badge:v1";

function validIcon(icon: unknown): icon is string {
  if (
    typeof icon !== "string" ||
    icon.length > 32 ||
    /[\p{Cc}\p{Cs}\p{Cf}\p{Z}\u2800]|^\p{M}/u.test(icon)
  )
    return false;
  const width = visibleWidth(icon);
  if (width < 1 || width > 4) return false;
  // If the icon joins either gap, Pi can measure the styled row differently
  // when composing the panel and cut off its right border.
  const padded = ` ${icon} `;
  const segments = graphemes.segment(padded);
  return (
    segments.containing(0)?.segment === " " &&
    segments.containing(padded.length - 1)?.segment === " "
  );
}

/** One execution, not one child session. A retained setter must neither
 * update the next Run nor keep its observer or event bus alive. */
export class RunBadges {
  private readonly icons = new Map<string, string>();
  private off?: () => void;
  private changed?: () => void;

  constructor(events: EventBus, sessionId: string, changed: () => void) {
    this.changed = changed;
    // Pi reports listener exceptions as extension errors on the child.
    this.off = events.on(channel, (request) =>
      observeDisplay(() => this.attach(request, sessionId)),
    );
  }

  private attach(request: unknown, sessionId: string): void {
    if (!this.changed || !request || typeof request !== "object" || types.isProxy(request)) return;
    const prototype: unknown = Object.getPrototypeOf(request);
    if (prototype !== Object.prototype && prototype !== null) return;
    if (Object.getOwnPropertyDescriptor(request, "sessionId")?.value !== sessionId) return;
    const key: unknown = Object.getOwnPropertyDescriptor(request, "key")?.value;
    if (typeof key !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/u.test(key)) return;
    if ("setIcon" in request) return;
    Reflect.defineProperty(request, "setIcon", { value: this.set.bind(this, key) });
  }

  private set(key: string, icon: unknown): void {
    if (!this.changed) return;
    if (icon === null) {
      if (!this.icons.delete(key)) return;
    } else {
      if (!validIcon(icon) || this.icons.get(key) === icon) return;
      if (!this.icons.has(key) && this.icons.size >= 4) return;
      this.icons.set(key, icon);
    }
    this.changed();
  }

  snapshot(): string[] | undefined {
    return this.icons.size ? [...this.icons.values()] : undefined;
  }

  freeze(): void {
    this.changed = undefined;
    const off = this.off;
    this.off = undefined;
    if (off) observeDisplay(off);
  }
}
