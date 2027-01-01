import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import type { Component, Focusable, TUI } from "@earendil-works/pi-tui";
import { isKeyRelease, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { refreshPanelFrame } from "../../src/shared/ui-prompt-observer.mjs";
import {
  createPanelCloseControl,
  createPanelTextSelection,
  joinDock,
  mountPassiveDock,
  onPanelAppearanceChange,
  panelChrome,
  readPanelKeyboard,
  type ClickTarget,
  type KeyHint,
  type StackMember,
} from "../joinery/controls.ts";

/** Finish teardown without masking its first failure. */
export function runCleanups(...actions: Array<(() => void) | undefined>): void {
  let failure: { error: unknown } | undefined;
  for (const action of actions) {
    try {
      action?.();
    } catch (error) {
      failure ??= { error };
    }
  }
  if (failure) throw failure.error;
}

/** Stats must retire every observer without surfacing renderer failures. */
export function bestEffort(...actions: Parameters<typeof runCleanups>): void {
  try {
    runCleanups(...actions);
  } catch {
    // All actions have run, even when the host has already shut down.
  }
}

export const panelSize = (value: number): number =>
  Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

/** Keep the theme live: Pi can change it between paints. */
export function inspectorFrame<T>(
  component: Pick<Component, "invalidate">,
  options: { tui?: object; theme: Pick<Theme, "fg">; snapshot: () => T },
  requestRender: () => void,
  ellipsis: "" | "…",
) {
  const close = createPanelCloseControl({ host: options.tui, requestRender });
  const selection = createPanelTextSelection({ host: options.tui, component });
  const unwatch = onPanelAppearanceChange(() => component.invalidate());
  const fit = (line: string, width: number): string => {
    const text = truncateToWidth(line, width, ellipsis);
    return text + " ".repeat(Math.max(0, width - visibleWidth(text)));
  };
  return {
    close,
    selection,
    cleanup: [unwatch, () => close.dispose(), () => selection.dispose()],
    resetPointer() {
      close.reset(false);
      selection.reset();
    },
    fit,
    row(content: string, width: number, right?: string): string {
      const side = panelChrome.side(options.theme);
      return `${side} ${fit(content, width - 4)} ${right ?? side}`;
    },
    read(): T | undefined {
      try {
        return options.snapshot();
      } catch {
        // Provider or tool exceptions can contain sensitive text.
        return undefined;
      }
    },
  };
}

export function escapeHint(back: boolean, run: () => void): KeyHint<ClickTarget> {
  const label = back ? "back" : "close";
  return { key: "Esc", label, role: "escape", action: { name: label, leaves: true, run } };
}

/** A captured release can arrive at the old position before the next paint. */
export function dockPlacement(tui: TUI, bottom: number): string {
  return `${bottom}:${tui.terminal.rows}:${tui.terminal.columns}`;
}

export function monitorPointerAllowed(tui: TUI, self?: Component): boolean {
  try {
    const { kind, owner } = readPanelKeyboard(tui);
    return kind === "editor" || kind === "other" || (kind === "popup" && owner === self);
  } catch {
    return false;
  }
}

const interrupted = "Another view took the keyboard. Try again when it closes.";
const refreshFailed = "Could not refresh the panel. Try again.";
const held = "Answer the open dialog to see the full panel.";

function requestKeyboard(tui: TUI, refresh: boolean) {
  const before = readPanelKeyboard(tui);
  // Commands can arrive before Pi repaints the cleared completion menu.
  if (refresh && before.kind === "editor" && refreshPanelFrame(tui)) {
    const after = readPanelKeyboard(tui);
    if (after.kind === "inline" || (after.kind === before.kind && after.owner === before.owner))
      return after;
    return;
  }
  if (before.kind !== "popup" && before.kind !== "unknown") return before;
}

// Pi asks for cell dimensions on startup. Its reply reaches listeners before
// Pi consumes it; unlike typing or pasting, this is not a new user request.
const cellSizeReport = (data: string) =>
  data.startsWith("\x1b[6;") && /^\d+;\d+t$/u.test(data.slice(4));

type DockHandle = Omit<ReturnType<typeof mountPassiveDock>, "onFocusChange">;

export function createPinnedDockSlot<T>(
  tui: TUI,
  isCurrent: () => boolean,
  slot: {
    mount: (member: ReturnType<typeof joinDock>, state: T) => DockHandle;
    beforeHide?: () => void;
    interactionRevision: () => number | undefined;
    cleanup: (state: T) => Array<(() => void) | undefined>;
  },
) {
  const revision = slot.interactionRevision;
  let active: { member: ReturnType<typeof joinDock>; state: T; handle?: DockHandle } | undefined;
  let refreshing: { renderer: object; cancelled: boolean } | undefined;
  const hide = () => {
    if (refreshing) refreshing.cancelled = true;
    const current = active;
    active = undefined;
    if (!current) return;
    runCleanups(
      slot.beforeHide,
      () => current.handle?.hide(),
      ...slot.cleanup(current.state),
      () => current.member.leave(),
      () => tui.requestRender(),
    );
  };
  return {
    get current() {
      return active;
    },
    // Visibility, repaint and native mount can all reenter a command or retire
    // the pin. A new renderer behind the same TUI owns an independent request.
    request(
      report: ((note: string) => void) | undefined,
      open: (inline: boolean, verify: () => boolean) => void,
    ) {
      const existing = active;
      const start = revision();
      let request: typeof refreshing;
      let failure = interrupted;
      try {
        let source;
        try {
          const renderer = tui.valueOf();
          if (refreshing?.renderer === renderer) return;
          refreshing = request = { renderer, cancelled: false };
          source = requestKeyboard(tui, !!report);
          if (tui.valueOf() !== renderer) return;
        } catch {
          // A host exception can contain another widget's private data.
          failure = refreshFailed;
          source = undefined;
        }
        if (request?.cancelled || !isCurrent()) return;
        if (!source) return report?.(failure);
        const { owner, kind } = source;
        const inline = kind === "inline";
        if (!report && inline) return;
        const uninterrupted = () => inline || (start !== undefined && revision() === start);
        if (!uninterrupted())
          return report?.(
            revision() === undefined ? held : "A dialog interrupted the request. Try again.",
          );
        open(inline, () => {
          if (request?.cancelled || !isCurrent()) return false;
          try {
            const after = readPanelKeyboard(tui);
            if (request?.cancelled || !isCurrent() || tui.valueOf() !== request?.renderer)
              return false;
            if (after.owner === owner && after.kind === kind && uninterrupted()) return true;
          } catch {
            failure = refreshFailed;
          }
          if (request?.cancelled || !isCurrent()) return false;
          if (!existing) hide();
          report?.(failure);
          return false;
        });
      } finally {
        if (refreshing === request) refreshing = undefined;
      }
    },
    pin(create: (member: StackMember) => T) {
      if (!active) {
        const member = joinDock(tui);
        try {
          active = { member, state: create(member) };
        } catch (error) {
          member.leave();
          throw error;
        }
      }
      return active;
    },
    mount() {
      if (!isCurrent() || !active || active.handle || tui.mode !== "fullscreen") return;
      const panel = active;
      try {
        const handle = slot.mount(panel.member, panel.state);
        if (active !== panel) return handle.hide();
        panel.handle = handle;
        tui.requestRender();
      } catch (error) {
        // Joinery rolls back an unreturned overlay; we still own the pin,
        // dock membership and view subscriptions. A later command can retry.
        try {
          if (active === panel) hide();
        } catch {
          // Report the mount failure even if the host still cannot render.
        }
        throw error;
      }
    },
    hide,
  };
}

interface InspectorView extends Component, Focusable {
  onFocusChange?: (focused: boolean) => void;
  preferredWidth(max: number): number;
  resetPointer(): void;
  dispose(): void;
}

/** Context and Stats pin passively from the footer. Only a command requests the keyboard. */
export function createInspectorDock<T extends { view: InspectorView }>(options: {
  ctx: ExtensionContext;
  tui: TUI;
  name: string;
  isCurrent: () => boolean;
  minRows: () => number;
  report: (note: string) => void;
  create: (place: StackMember, close: () => void, isFocused: () => boolean) => T;
  interactionRevision: () => number | undefined;
  pinDuringDialog?: boolean;
}) {
  const { ctx, tui, name, isCurrent, minRows, report } = options;
  const revision = options.interactionRevision;
  let pending: ReturnType<StackMember["captureRevealFocus"]> | undefined;
  let unsubscribeInput: (() => void) | undefined;
  const cancelFocus = () => {
    const unsubscribe = unsubscribeInput;
    pending = unsubscribeInput = undefined;
    unsubscribe?.();
  };
  const reveal = (state: T) => {
    const panel = slot.current;
    if (!pending || !panel?.handle || state !== panel.state || !isCurrent()) return;
    if (panel.member.available() < minRows()) return;
    // A reveal is one-shot, even if the renderer fails after taking focus.
    const request = pending;
    try {
      cancelFocus();
      if (slot.current === panel && isCurrent() && revision() !== undefined) request(panel.handle);
    } catch {
      try {
        ctx.ui.notify(`${name} focus failed. Try again.`, "error");
      } catch {
        // The renderer may already be shutting down.
      }
    }
  };
  const slot = createPinnedDockSlot<T>(tui, isCurrent, {
    interactionRevision: revision,
    mount(place, state) {
      const handle = mountPassiveDock(tui, state.view, place, {
        width: () => state.view.preferredWidth(Math.max(1, tui.terminal.columns - 4)),
        minRows,
        fitPainted: true,
        restoreAfterInterruption: false,
        onReveal: () => reveal(state),
        onHide: () => state.view.resetPointer(),
        onMove: () => state.view.resetPointer(),
        onDialog: cancelFocus,
      });
      state.view.onFocusChange = handle.onFocusChange;
      return handle;
    },
    beforeHide: cancelFocus,
    cleanup: (state) => [() => state.view.dispose()],
  });
  const isFocused = () => slot.current?.handle?.isFocused() === true;
  return {
    get current() {
      return slot.current;
    },
    isFocused,
    cancelFocus,
    hide: slot.hide,
    show(focus: boolean) {
      if (!isCurrent() || tui.mode !== "fullscreen") return;
      cancelFocus();
      slot.request(focus ? report : undefined, (inline, verify) => {
        if (inline && !options.pinDuringDialog) return report(held);
        const panel = slot.pin((place) => options.create(place, slot.hide, isFocused));
        const request = focus && !inline ? panel.member.captureRevealFocus() : undefined;
        slot.mount();
        const handle = panel.handle;
        const painted = handle?.getBounds?.()?.height;
        const hasRoom =
          painted === undefined ? panel.member.paintBounds().room >= minRows() : painted > 0;
        if (!verify()) return;
        if (inline) return report(`${name} is pinned and shows once the open dialog is answered.`);
        if (!request || !handle) return;
        if (hasRoom) handle.focus();
        // An already painted dock can be covered during column reflow. It won't
        // receive a reveal, so don't leave a keyboard request behind.
        if (isFocused() || painted || slot.current !== panel) return;

        // A newly stacked panel can have room but still be waiting for the
        // first measurement of its neighbors. Don't report a shortage then.
        pending = request;
        const unsubscribe = ctx.ui.onTerminalInput?.((data) => {
          if (pending === request && data && !isKeyRelease(data) && !cellSizeReport(data))
            cancelFocus();
          return undefined;
        });
        if (pending !== request) return unsubscribe?.();
        unsubscribeInput = unsubscribe;
        if (!unsubscribe) cancelFocus();
        if (hasRoom) return;
        report(
          `${name} is pinned but needs at least ${minRows()} free rows. Close another panel or enlarge the terminal. Later input cancels delayed keyboard focus. To unpin, choose Lantern's ${name} command in Pi's picker and append "close".`,
        );
      });
    },
  };
}
